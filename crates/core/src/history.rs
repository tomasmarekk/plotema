//! Revision metadata belongs to the workspace, never to the editable script.
//! Old snapshots without a provenance row remain readable and unattributed.
use crate::{Caller, Error, Result, Store, model::Project, storage::Commit};
use rusqlite::{Connection, Row, params};
use serde::Deserialize;
use serde_json::{Value, json};

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS revision_provenance (
            project_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            operation TEXT NOT NULL,
            source_revision INTEGER,
            author_kind TEXT NOT NULL,
            username TEXT,
            display_name TEXT,
            PRIMARY KEY (project_id, revision),
            FOREIGN KEY (project_id,revision) REFERENCES revisions(id,revision),
            FOREIGN KEY (project_id,source_revision) REFERENCES revisions(id,revision)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS checkpoints (
            project_id TEXT NOT NULL,
            revision INTEGER NOT NULL,
            name TEXT NOT NULL,
            note TEXT NOT NULL,
            color TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            author_kind TEXT NOT NULL,
            username TEXT,
            display_name TEXT,
            PRIMARY KEY (project_id,revision),
            FOREIGN KEY (project_id,revision) REFERENCES revisions(id,revision)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

pub(super) fn attribution(caller: Caller<'_>) -> (&'static str, Option<&str>, Option<&str>) {
    match caller {
        Caller::Desktop => ("desktop", None, None),
        Caller::Shared => ("shared", None, None),
        Caller::Named(user) | Caller::Managed(user) => {
            ("account", Some(&user.username), Some(&user.display_name))
        }
    }
}

pub(super) fn record(
    db: &Connection,
    project: &Project,
    commit: Commit,
    caller: Caller<'_>,
) -> Result<()> {
    let (operation, source) = match commit {
        Commit::Save if project.revision == 1 => ("create", None),
        Commit::Save => ("save", None),
        Commit::Archive => ("archive", None),
        Commit::Unarchive => ("unarchive", None),
        Commit::Restore(source) => ("restore", Some(source)),
        Commit::RestoreText(source) => ("restoreText", Some(source)),
        Commit::Suggestion(source) => ("suggestion", Some(source)),
        Commit::Merge(source) => ("merge", Some(source)),
        Commit::Recording(source) => ("recording", Some(source)),
    };
    let (kind, username, display_name) = attribution(caller);
    db.execute(
        "INSERT INTO revision_provenance
         (project_id,revision,operation,source_revision,author_kind,username,display_name)
         VALUES (?1,?2,?3,?4,?5,?6,?7)",
        params![
            project.id,
            project.revision,
            operation,
            source,
            kind,
            username,
            display_name
        ],
    )?;
    Ok(())
}

pub(super) fn author(row: &Row<'_>, column: usize) -> rusqlite::Result<Value> {
    let kind: String = row.get(column)?;
    if kind == "account" {
        Ok(json!({
            "kind":kind,
            "username":row.get::<_,String>(column + 1)?,
            "displayName":row.get::<_,String>(column + 2)?,
        }))
    } else {
        Ok(json!({"kind":kind}))
    }
}

fn revision(row: &Row<'_>) -> rusqlite::Result<Value> {
    let mut entry = json!({
        "revision":row.get::<_,i64>(0)?,
        "title":row.get::<_,String>(1)?,
        "updatedAt":row.get::<_,i64>(2)?,
        "operation":row.get::<_,String>(3)?,
        "author":author(row,5)?,
    });
    if let Some(source) = row.get::<_, Option<i64>>(4)? {
        entry["sourceRevision"] = json!(source);
    }
    if let Some(name) = row.get::<_, Option<String>>(8)? {
        entry["checkpoint"] = json!({
            "name":name,
            "note":row.get::<_,String>(9)?,
            "color":row.get::<_,String>(10)?,
            "createdAt":row.get::<_,i64>(11)?,
            "author":author(row,12)?,
        });
    }
    Ok(entry)
}

const REVISIONS: &str =
    "SELECT r.revision,r.title,r.updated_at,coalesce(p.operation,'unknown'),p.source_revision,
            coalesce(p.author_kind,'unknown'),p.username,p.display_name,
            c.name,c.note,c.color,c.created_at,c.author_kind,c.username,c.display_name
     FROM revisions r
     LEFT JOIN revision_provenance p ON p.project_id=r.id AND p.revision=r.revision
     LEFT JOIN checkpoints c ON c.project_id=r.id AND c.revision=r.revision
     WHERE r.id=?1";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Checkpoint {
    id: String,
    revision: i64,
    name: String,
    #[serde(default)]
    note: String,
    color: String,
}

impl Store {
    pub(super) fn revision_info(&self, id: &str, number: i64) -> Result<Value> {
        Ok(self
            .0
            .prepare_cached(&format!("{REVISIONS} AND r.revision=?2"))?
            .query_row(params![id, number], revision)?)
    }

    // Page only the metadata. The reference picker never needs to inflate
    // any revision documents until the writer selects a specific version.
    pub(super) fn revision_page(
        &self,
        id: &str,
        before: Option<i64>,
        checkpoints_only: bool,
    ) -> Result<Value> {
        const PAGE: usize = 50;
        let join = if checkpoints_only {
            " AND c.revision IS NOT NULL"
        } else {
            ""
        };
        let mut query = self.0.prepare_cached(&format!(
            "{REVISIONS} AND r.revision<?2{join} ORDER BY r.revision DESC LIMIT ?3"
        ))?;
        let mut entries = query
            .query_map(
                params![id, before.unwrap_or(i64::MAX), (PAGE + 1) as i64],
                revision,
            )?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut page = json!({});
        if entries.len() > PAGE {
            entries.truncate(PAGE);
            page["nextBefore"] = entries[PAGE - 1]["revision"].clone();
        }
        page["entries"] = Value::Array(entries);
        Ok(page)
    }

    pub(super) fn history(&self, id: &str) -> Result<Value> {
        let mut query = self
            .0
            .prepare_cached(&format!("{REVISIONS} ORDER BY r.revision DESC"))?;
        let rows = query
            .query_map([id], revision)?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        if rows.is_empty() {
            return Err(Error::NotFound);
        }
        Ok(Value::Array(rows))
    }

    pub(super) fn checkpoint_create(&self, input: Checkpoint, caller: Caller<'_>) -> Result<Value> {
        let name = input.name.trim();
        let note = input.note.trim();
        if name.is_empty()
            || name.chars().count() > 80
            || name.contains(char::is_control)
            || note.chars().count() > 500
            || note
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            || !matches!(
                input.color.as_str(),
                "blue" | "mint" | "gold" | "rose" | "violet"
            )
        {
            return Err(Error::Invalid("Invalid checkpoint name, note or color"));
        }
        let db = &self.0;
        if !db
            .prepare_cached(
                "SELECT 1 FROM revisions r JOIN projects p ON p.id=r.id
             WHERE p.archived=0 AND r.id=?1 AND r.revision=?2",
            )?
            .exists(params![input.id, input.revision])?
        {
            return Err(Error::NotFound);
        }
        let (kind, username, display_name) = attribution(caller);
        if db.execute(
            "INSERT INTO checkpoints
             (project_id,revision,name,note,color,created_at,author_kind,username,display_name)
             VALUES (?1,?2,?3,?4,?5,CAST(unixepoch('subsec') * 1000 AS INTEGER),?6,?7,?8)
             ON CONFLICT(project_id,revision) DO NOTHING",
            params![
                input.id,
                input.revision,
                name,
                note,
                input.color,
                kind,
                username,
                display_name
            ],
        )? == 0
        {
            return Err(Error::Conflict);
        }
        self.revision_info(&input.id, input.revision)
    }
}
