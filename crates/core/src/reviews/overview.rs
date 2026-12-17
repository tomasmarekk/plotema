//! Project-wide navigation for scripts too large to open in the full editor.
//! Keep only the displayed summaries and matching event IDs during a search.
use super::{CorruptReview, Invalid, Priority, Result, Thread};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use unicode_normalization::UnicodeNormalization;

const PAGE: usize = 40;

#[derive(Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Filter {
    #[default]
    Open,
    High,
    Resolved,
    All,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Query {
    offset: usize,
    status: Filter,
    query: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    author: String,
    author_id: Option<String>,
    body: String,
    action: String,
}

fn folded(text: &str) -> String {
    text.nfc().collect::<String>().to_lowercase()
}

fn snippet(text: &str) -> String {
    let mut chars = text.chars();
    let mut preview: String = chars.by_ref().take(180).collect();
    if chars.next().is_some() {
        preview.push('…');
    }
    preview
}

fn event_matches(db: &Connection, id: &str, query: &str) -> Result<HashMap<i64, i64>> {
    let mut hits = HashMap::new();
    if query.is_empty() {
        return Ok(hits);
    }
    // Keep the most recent matching post so a search for a reply can show
    // that reply, without retaining complete threads or previous anchors.
    let mut stmt=db.prepare("SELECT thread_id, version, event FROM review_events WHERE project_id=?1 ORDER BY version DESC")?;
    let mut rows = stmt.query([id])?;
    while let Some(row) = rows.next()? {
        let thread = row.get::<_, i64>(0)?;
        if hits.contains_key(&thread) {
            continue;
        }
        let post: Message =
            serde_json::from_str(row.get_ref(2)?.as_str().map_err(|_| CorruptReview)?)
                .map_err(|_| CorruptReview)?;
        if matches!(post.action.as_str(), "create" | "reply")
            && (folded(&post.author).contains(query)
                || folded(&post.body).contains(query)
                || post
                    .author_id
                    .is_some_and(|name| folded(&format!("@{name}")).contains(query)))
        {
            hits.insert(thread, row.get(1)?);
        }
    }
    Ok(hits)
}

impl Query {
    pub(super) fn validate(&self) -> Result<()> {
        if self.offset > super::MAX_THREADS as usize || self.query.chars().count() > 160 {
            return Err(Invalid("Invalid comment search"));
        }
        Ok(())
    }

    pub(super) fn page(self, db: &Connection, id: &str) -> Result<Value> {
        let query = folded(self.query.trim());
        let posts = event_matches(db, id, &query)?;
        let mut stmt = db.prepare(
            "SELECT thread_id, header FROM review_threads WHERE project_id=?1 ORDER BY updated DESC")?;
        let mut rows = stmt.query([id])?;
        let mut message = db.prepare(
            "SELECT event FROM review_events WHERE project_id=?1 AND thread_id=?2
               AND (?3 IS NULL OR version=?3) ORDER BY version LIMIT 1",
        )?;
        let mut matches = 0;
        let mut page = Vec::with_capacity(PAGE);
        while let Some(row) = rows.next()? {
            let thread: Thread =
                serde_json::from_str(row.get_ref(1)?.as_str().map_err(|_| CorruptReview)?)
                    .map_err(|_| CorruptReview)?;
            if thread.id != row.get::<_, i64>(0)? {
                return Err(CorruptReview);
            }
            let include = match self.status {
                Filter::Open => !thread.resolved,
                Filter::High => !thread.resolved && matches!(thread.priority, Priority::High),
                Filter::Resolved => thread.resolved,
                Filter::All => true,
            };
            if !include {
                continue;
            }
            let anchor = &thread.anchor;
            let hit = posts.get(&thread.id);
            if !query.is_empty()
                && hit.is_none()
                && ![
                    &anchor.scene_title,
                    &anchor.text,
                    &anchor.speaker,
                    &thread.assignee,
                ]
                .iter()
                .any(|text| folded(text).contains(&query))
            {
                continue;
            }
            matches += 1;
            if matches <= self.offset || page.len() >= PAGE {
                continue;
            }
            let event: String = message.query_row(params![id, thread.id, hit], |r| r.get(0))?;
            let post: Message = serde_json::from_str(&event).map_err(|_| CorruptReview)?;
            page.push(json!({"threadId":thread.id,"sceneId":anchor.input.scene_id,
                "position":anchor.input.position,"sceneTitle":snippet(&anchor.scene_title),
                "author":post.author,"body":snippet(&post.body),"assignee":thread.assignee,
                "priority":thread.priority,"resolved":thread.resolved}));
        }
        Ok(json!({"offset":self.offset,"matches":matches,"pageSize":PAGE,"rows":page}))
    }
}
