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
#[serde(rename_all = "camelCase")]
enum Scope {
    #[default]
    All,
    Priority,
    Unassigned,
    Assigned(Vec<String>),
    Scene(String),
    Removed,
    Moved,
    Edited,
    Suggestions,
    Imported,
}

#[derive(Default, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub(super) struct Query {
    offset: usize,
    status: Filter,
    scope: Scope,
    query: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Message {
    author: String,
    author_id: Option<String>,
    body: String,
    action: String,
    word_author: Option<String>,
    previous_anchor: Option<Previous>,
}

#[derive(Deserialize)]
struct Previous {
    text: String,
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
        if folded(&post.author).contains(query)
            || folded(&post.body).contains(query)
            || post
                .word_author
                .is_some_and(|name| folded(&name).contains(query))
            || post
                .previous_anchor
                .is_some_and(|a| folded(&a.text).contains(query))
            || post
                .author_id
                .is_some_and(|name| folded(&format!("@{name}")).contains(query))
        {
            // Activity entries have no message body. Preview the opening
            // post for those matches, without exposing the old quote.
            hits.insert(
                thread,
                if matches!(post.action.as_str(), "create" | "reply") {
                    row.get(1)?
                } else {
                    0
                },
            );
        }
    }
    Ok(hits)
}

impl Query {
    pub(super) fn validate(&self) -> Result<()> {
        match &self.scope {
            Scope::Scene(id) => super::valid_id(id)?,
            Scope::Assigned(names)
                if names.is_empty()
                    || names.len() > 3
                    || names
                        .iter()
                        .any(|name| name.trim().is_empty() || name.len() > 1024) =>
            {
                return Err(Invalid("Invalid comment assignment"));
            }
            _ => {}
        }
        if self.offset > super::MAX_THREADS as usize || self.query.chars().count() > 160 {
            return Err(Invalid("Invalid comment search"));
        }
        Ok(())
    }

    pub(super) fn page(
        self,
        store: &super::Store,
        id: &str,
        revision: i64,
        routes: Option<&HashMap<i64, super::ReviewRoute>>,
        mut selected: Option<&mut Vec<i64>>,
    ) -> Result<Value> {
        let db = &store.0;
        let edited = match (&self.scope, routes) {
            (Scope::Edited, Some(routes)) => super::edited::threads(store, id, revision, routes)?,
            _ => Default::default(),
        };
        let query = folded(self.query.trim());
        let posts = event_matches(db, id, &query)?;
        let mut stmt = db.prepare(
            "SELECT thread_id, header FROM review_threads WHERE project_id=?1 ORDER BY updated DESC")?;
        let mut rows = stmt.query([id])?;
        let mut message = db.prepare(
            "SELECT event FROM review_events WHERE project_id=?1 AND thread_id=?2
               AND (?3 IS NULL OR version=?3) ORDER BY version LIMIT 1",
        )?;
        let mut imported = db.prepare(
            "SELECT json_extract(event,'$.wordAuthor') IS NOT NULL FROM review_events
             WHERE project_id=?1 AND thread_id=?2 ORDER BY version LIMIT 1",
        )?;
        let mut matches = 0;
        let mut pending = 0;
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
            let route = routes.and_then(|m| m.get(&thread.id));
            let title = route
                .and_then(|r| r.title.as_deref())
                .unwrap_or(&anchor.scene_title);
            let scene = route.map_or(&anchor.input.scene_id, |r| &r.scene_id);
            let position = route.map_or(anchor.input.position, |r| r.position);
            let in_scope = match &self.scope {
                Scope::All => true,
                Scope::Scene(key) => key == scene,
                Scope::Priority => matches!(thread.priority, Priority::High),
                Scope::Unassigned => thread.assignee.is_empty(),
                Scope::Assigned(names) => names
                    .iter()
                    .any(|name| folded(name.trim()) == folded(thread.assignee.trim())),
                Scope::Edited => edited.contains(&thread.id),
                Scope::Removed => route.is_some_and(|r| r.removed),
                Scope::Moved => {
                    route.is_some_and(|r| !r.removed && scene != &anchor.input.scene_id)
                }
                Scope::Suggestions => thread.suggestion.is_some(),
                Scope::Imported => {
                    imported.query_row(params![id, thread.id], |r| r.get::<_, bool>(0))?
                }
            };
            if !in_scope {
                continue;
            }
            let hit = posts.get(&thread.id);
            if !query.is_empty()
                && hit.is_none()
                && !format!("#{}", thread.id).contains(&query)
                && !folded(title).contains(&query)
                && !thread
                    .suggestion
                    .as_ref()
                    .is_some_and(|s| folded(&s.text).contains(&query))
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
            if matches!(
                thread.suggestion.as_ref().map(|s| &s.status),
                Some(super::Status::Pending)
            ) {
                pending += 1;
                if let Some(ids) = &mut selected {
                    ids.push(thread.id);
                }
            }
            if selected.is_some() || matches <= self.offset || page.len() >= PAGE {
                continue;
            }
            let event: String = message
                .query_row(params![id, thread.id, hit.filter(|v| **v > 0)], |r| {
                    r.get(0)
                })?;
            let post: Message = serde_json::from_str(&event).map_err(|_| CorruptReview)?;
            page.push(json!({"threadId":thread.id,"sceneId":scene,
                "position":position,"sceneTitle":snippet(title),"removed":route.is_some_and(|r| r.removed),
                "author":post.author,"body":snippet(&post.body),"assignee":thread.assignee,
                "priority":thread.priority,"resolved":thread.resolved}));
        }
        Ok(
            json!({"offset":self.offset,"matches":matches,"pending":pending,"pageSize":PAGE,"rows":page}),
        )
    }
}
