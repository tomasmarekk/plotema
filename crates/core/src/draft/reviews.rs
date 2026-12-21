//! Explicit editor handoffs. A comparison is a proposal against two immutable
//! revisions. It can be saved after the production script has moved on.
use super::{BAD, LIMIT, Request, apply};
use crate::{
    Caller,
    Error::{Corrupt, DraftReviewConflict, Invalid, NotFound},
    Result, Store,
    model::check_name,
    parse,
};
use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib_with_limit};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

const MAX_REVIEW: usize = 15 * 1024 * 1024;
const MAX_REVIEWS: i64 = 64;

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS draft_reviews (
            project_id TEXT NOT NULL,
            review_key TEXT NOT NULL,
            version INTEGER NOT NULL,
            name TEXT NOT NULL,
            notes TEXT NOT NULL,
            author TEXT NOT NULL,
            revision INTEGER NOT NULL,
            base INTEGER NOT NULL,
            selected INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            content BLOB NOT NULL,
            PRIMARY KEY(project_id,review_key),
            FOREIGN KEY(project_id,revision) REFERENCES revisions(id,revision),
            FOREIGN KEY(project_id,base) REFERENCES revisions(id,revision)
        ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Reference {
    key: String,
    version: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    review: Reference,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Content {
    comparison: Request,
    earlier: Vec<(usize, String)>,
    cursor: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    review: Option<Reference>,
    name: String,
    notes: String,
    content: Content,
}

pub(super) fn check(db: &Connection, id: &str, target: &Reference) -> Result<()> {
    let exists: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM draft_reviews
         WHERE project_id=?1 AND review_key=?2 AND version=?3)",
        params![id, target.key, target.version],
        |r| r.get(0),
    )?;
    if !exists {
        return Err(DraftReviewConflict);
    }
    Ok(())
}

fn summaries(db: &Connection, id: &str, key: Option<&str>) -> Result<Vec<Value>> {
    let mut q = db.prepare_cached(
        "SELECT review_key, version, name, notes, author, revision, base, selected, updated_at
         FROM draft_reviews WHERE project_id=?1 AND (?2 IS NULL OR review_key=?2)
         ORDER BY updated_at DESC, review_key",
    )?;
    let rows=q.query_map(params![id,key],|r| Ok(json!({
        "key":r.get::<_,String>(0)?,"version":r.get::<_,i64>(1)?,
        "name":r.get::<_,String>(2)?,"notes":r.get::<_,String>(3)?,
        "author":r.get::<_,String>(4)?,"revision":r.get::<_,i64>(5)?,
        "fromRevision":r.get::<_,i64>(6)?,"selected":r.get::<_,i64>(7)?,"updatedAt":r.get::<_,i64>(8)?
    })))?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

impl Store {
    pub(crate) fn draft_review(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload.as_object_mut().ok_or(Invalid(BAD))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid(BAD));
        };
        let db = &self.0;
        db.query_row(
            "SELECT 1 FROM projects WHERE id=?1 AND archived=0",
            [&id],
            |_| Ok(()),
        )
        .optional()?
        .ok_or(NotFound)?;
        match action {
            "draftReviewList" if fields.is_empty() => Ok(Value::Array(summaries(db, &id, None)?)),
            "draftReviewGet" | "draftReviewDelete" => {
                let Target { review } = parse(payload)?;
                check(db, &id, &review)?;
                if action == "draftReviewDelete" {
                    db.execute(
                        "DELETE FROM draft_reviews WHERE project_id=?1 AND review_key=?2",
                        params![id, review.key],
                    )?;
                    return Ok(json!({}));
                }
                let bytes: Vec<u8> = db.query_row(
                    "SELECT content FROM draft_reviews WHERE project_id=?1 AND review_key=?2",
                    params![id, review.key],
                    |r| r.get(0),
                )?;
                let data =
                    decompress_to_vec_zlib_with_limit(&bytes, MAX_REVIEW).map_err(|_| Corrupt)?;
                let content: Content = serde_json::from_slice(&data).map_err(|_| Corrupt)?;
                if content.comparison.id != id {
                    return Err(Corrupt);
                }
                Ok(json!(content))
            }
            "draftReviewSave" => self.save_comparison(&id, parse(payload)?, caller),
            _ => Err(Invalid(BAD)),
        }
    }

    fn save_comparison(&self, id: &str, save: Save, caller: Caller<'_>) -> Result<Value> {
        let db = &self.0;
        let content = save.content;
        let req = &content.comparison;
        check_name(&save.name)?;
        if save.name.chars().count() > 120
            || save.notes.len() > 8192
            || save
                .notes
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            || req.id != id
            || req.stamp.is_some()
            || req.review.is_some()
        {
            return Err(Invalid(BAD));
        }
        let (key, version) = if let Some(target) = save.review {
            check(db, id, &target)?;
            (
                target.key,
                target.version.checked_add(1).ok_or(Invalid(BAD))?,
            )
        } else {
            let count: i64 = db.query_row(
                "SELECT count(*) FROM draft_reviews WHERE project_id=?1",
                [id],
                |r| r.get(0),
            )?;
            if count >= MAX_REVIEWS {
                return Err(Invalid(LIMIT));
            }
            (Uuid::new_v4().to_string(), 1)
        };
        let (mut head, base, plan) = self.prepare_comparison(req, true)?;
        let mut seen = HashSet::new();
        if content.cursor.is_some_and(|i| i >= plan.rows.len())
            || content.earlier.iter().any(|(i, text)| {
                !seen.insert(*i)
                    || plan.rows.get(*i).is_none_or(|r| r.incoming != Some(*i))
                    || text.trim().is_empty()
                    || text.len() > 65536
                    || text
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            })
        {
            return Err(Invalid(BAD));
        }
        let data = serde_json::to_vec(&content).map_err(|_| Invalid(BAD))?;
        if data.len() > MAX_REVIEW {
            return Err(Invalid(LIMIT));
        }
        // Reuse the full production validator, but only mutate the in-memory
        // snapshot. Never persist an impact report or a route approval stamp.
        if !req.picks.is_empty() || !req.insertions.is_empty() {
            apply(self, &mut head, base.as_ref(), req, &plan, None)?;
        }
        let selected = (req.picks.len() + req.insertions.len()) as i64;
        let (_, author) = caller.principal();
        db.execute(
            "INSERT INTO draft_reviews
             (project_id,review_key,version,name,notes,author,revision,base,selected,updated_at,content)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,CAST(unixepoch('subsec') * 1000 AS INTEGER),?10)
             ON CONFLICT(project_id,review_key) DO UPDATE SET
                version=excluded.version,name=excluded.name,notes=excluded.notes,author=excluded.author,
                revision=excluded.revision,base=excluded.base,selected=excluded.selected,
                updated_at=excluded.updated_at,content=excluded.content",
            params![id,key,version,save.name.trim(),save.notes.trim(),author,req.revision,req.from_revision,selected,compress_to_vec_zlib(&data,4)]
        )?;
        summaries(db, id, Some(&key))?.pop().ok_or(Corrupt)
    }
}
