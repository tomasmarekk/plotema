use super::Save;
use crate::{
    Error::{Conflict, Forbidden, Invalid, NotFound},
    Result, Store,
    model::Scene,
};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::ops::Range;

const LIMIT: i64 = 500;
const MAX_INDEX: i64 = 64 * 1024 * 1024;

pub(crate) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS cuts (
            project_id TEXT NOT NULL,
            cut_id TEXT NOT NULL,
            owner TEXT NOT NULL,
            author TEXT NOT NULL,
            title TEXT NOT NULL,
            note TEXT NOT NULL,
            shared INTEGER NOT NULL,
            archived INTEGER NOT NULL DEFAULT 0,
            version INTEGER NOT NULL DEFAULT 1,
            created_at INTEGER NOT NULL,
            updated_at INTEGER NOT NULL,
            revision INTEGER NOT NULL,
            scene_id TEXT NOT NULL,
            scene_title TEXT NOT NULL,
            start_index INTEGER NOT NULL,
            line_count INTEGER NOT NULL,
            excerpt TEXT NOT NULL,
            removed INTEGER NOT NULL,
            signature BLOB NOT NULL,
            indexed_bytes INTEGER NOT NULL,
            wording TEXT NOT NULL,
            PRIMARY KEY(project_id,cut_id),
            FOREIGN KEY(project_id,revision) REFERENCES revisions(id,revision)
         ) WITHOUT ROWID;
         CREATE INDEX IF NOT EXISTS cuts_order ON cuts(project_id,archived,updated_at DESC,cut_id);",
    )?;
    Ok(())
}

pub(super) struct Library<'a> {
    pub store: &'a Store,
    pub id: &'a str,
    pub owner: &'a str,
    pub author: &'a str,
    pub head: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct List {
    #[serde(default)]
    query: String,
    #[serde(default)]
    archived: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Update {
    version: i64,
    title: String,
    note: String,
    shared: bool,
    archived: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Delete {
    version: i64,
    acknowledge: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Summary {
    cut_id: String,
    pub title: String,
    pub note: String,
    author: String,
    pub owned: bool,
    pub shared: bool,
    pub archived: bool,
    pub version: i64,
    created_at: i64,
    updated_at: i64,
    pub revision: i64,
    pub scene_id: String,
    scene_title: String,
    pub index: usize,
    pub count: usize,
    excerpt: String,
    pub remove: bool,
}

const COLUMNS: &str = "cut_id,title,note,author,owner=?2,shared,archived,version,created_at,
    updated_at,revision,scene_id,scene_title,start_index,line_count,excerpt,removed,signature";

fn summary(r: &Row<'_>) -> rusqlite::Result<Summary> {
    Ok(Summary {
        cut_id: r.get(0)?,
        title: r.get(1)?,
        note: r.get(2)?,
        author: r.get(3)?,
        owned: r.get(4)?,
        shared: r.get(5)?,
        archived: r.get(6)?,
        version: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
        revision: r.get(10)?,
        scene_id: r.get(11)?,
        scene_title: r.get(12)?,
        index: r.get::<_, u32>(13)? as usize,
        count: r.get::<_, u32>(14)? as usize,
        excerpt: r.get(15)?,
        remove: r.get(16)?,
    })
}

pub(super) fn title(title: &str, note: &str) -> Result<String> {
    if title.chars().any(char::is_control) || !(1..=120).contains(&title.trim().chars().count()) {
        return Err(Invalid("Use a cut title of 1 to 120 characters"));
    }
    if note.chars().count() > 2048
        || note
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
    {
        return Err(Invalid("Invalid cut note or more than 2048 characters"));
    }
    Ok(title.trim().to_owned())
}

impl Library<'_> {
    fn capacity(&self, delta: i64, creating: bool) -> Result<()> {
        let (count, bytes): (i64, i64) = self.store.0.query_row(
            "SELECT count(*),coalesce(sum(indexed_bytes),0) FROM cuts WHERE project_id=?1",
            [self.id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if (creating && count >= LIMIT) || bytes + delta > MAX_INDEX {
            return Err(Invalid("Cuts exceed 500 entries or 64 MiB per project"));
        }
        Ok(())
    }

    pub(super) fn capture(
        &self,
        key: &str,
        input: &Save,
        scene: &Scene,
        range: Range<usize>,
        signature: &[u8],
    ) -> Result<()> {
        let mut wording = String::new();
        for b in &scene.blocks[range.clone()] {
            if !wording.is_empty() {
                wording.push('\n');
            }
            wording.push_str(&b.text);
        }
        let excerpt: String = wording
            .split_whitespace()
            .flat_map(|w| w.chars().chain([' ']))
            .take(160)
            .collect();
        let folded = wording.to_lowercase();
        let bytes = (folded.len()
            + input.title.len()
            + input.note.len()
            + self.author.len()
            + scene.title.len()
            + excerpt.trim_end().len()) as i64;
        self.capacity(bytes, true)?;
        let changed = self.store.0.execute(
            "INSERT INTO cuts(project_id,cut_id,owner,author,title,note,shared,created_at,
             updated_at,revision,scene_id,scene_title,start_index,line_count,excerpt,removed,
             signature,indexed_bytes,wording)
             VALUES(?1,?2,?3,?4,?5,?6,?7,CAST(unixepoch('subsec')*1000 AS INTEGER),
             CAST(unixepoch('subsec')*1000 AS INTEGER),?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)
             ON CONFLICT(project_id,cut_id) DO NOTHING",
            params![
                self.id,
                key,
                self.owner,
                self.author,
                input.title,
                input.note,
                input.shared,
                input.revision,
                scene.id,
                scene.title,
                range.start as i64,
                range.len() as i64,
                excerpt.trim_end(),
                input.remove,
                signature,
                bytes,
                folded
            ],
        )?;
        if changed != 1 {
            return Err(Conflict);
        }
        Ok(())
    }

    pub(super) fn lookup(&self, key: &str) -> Result<Option<(Summary, Vec<u8>)>> {
        Ok(self
            .store
            .0
            .query_row(
                &format!(
                    "SELECT {COLUMNS} FROM cuts WHERE project_id=?1 AND (owner=?2 OR shared=1)
                    AND cut_id=?3"
                ),
                params![self.id, self.owner, key],
                |r| Ok((summary(r)?, r.get(17)?)),
            )
            .optional()?)
    }

    pub(super) fn list(&self, request: List) -> Result<Value> {
        if request.query.chars().count() > 256 {
            return Err(Invalid("Use up to 256 characters for a cut search"));
        }
        let query = request.query.trim().to_lowercase();
        // The large, folded source-text column is never selected on ordinary
        // lists. A search streams only visible rows without opening revisions.
        let search = if query.is_empty() { "" } else { ",wording" };
        let mut statement = self.store.0.prepare(&format!(
            "SELECT {COLUMNS}{search} FROM cuts WHERE project_id=?1
                AND (owner=?2 OR shared=1) AND archived=?3 ORDER BY updated_at DESC,cut_id"
        ))?;
        let mut rows = statement.query(params![self.id, self.owner, request.archived])?;
        let mut items = Vec::new();
        while let Some(row) = rows.next()? {
            let entry = summary(row)?;
            if query.is_empty()
                || [&entry.title, &entry.note, &entry.author, &entry.scene_title]
                    .iter()
                    .any(|f| f.to_lowercase().contains(&query))
                || row.get::<_, String>(18)?.contains(&query)
            {
                items.push(entry);
            }
        }
        Ok(json!(items))
    }

    fn owned(&self, key: &str, version: i64) -> Result<Summary> {
        let (item, _) = self.lookup(key)?.ok_or(NotFound)?;
        if !item.owned {
            return Err(Forbidden);
        }
        if version != item.version || version == i64::MAX {
            return Err(Conflict);
        }
        Ok(item)
    }

    pub(super) fn update(&self, key: &str, input: Update) -> Result<Value> {
        let previous = self.owned(key, input.version)?;
        let title = title(&input.title, &input.note)?;
        let delta = (title.len() + input.note.len()) as i64
            - (previous.title.len() + previous.note.len()) as i64;
        self.capacity(delta, false)?;
        self.store.0.execute(
            "UPDATE cuts SET title=?3,note=?4,shared=?5,archived=?6,version=version+1,
             updated_at=CAST(unixepoch('subsec')*1000 AS INTEGER),indexed_bytes=indexed_bytes+?7
             WHERE project_id=?1 AND cut_id=?2",
            params![
                self.id,
                key,
                title,
                input.note,
                input.shared,
                input.archived,
                delta
            ],
        )?;
        Ok(json!(self.lookup(key)?.ok_or(NotFound)?.0))
    }

    pub(super) fn delete(&self, key: &str, input: Delete) -> Result<Value> {
        let entry = self.owned(key, input.version)?;
        if !entry.archived || !input.acknowledge {
            return Err(Invalid("Confirm deleting an archived cut"));
        }
        self.store.0.execute(
            "DELETE FROM cuts WHERE project_id=?1 AND cut_id=?2",
            params![self.id, key],
        )?;
        Ok(Value::Null)
    }
}
