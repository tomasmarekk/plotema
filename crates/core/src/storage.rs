use crate::{
    Account, Error, Result, access, assets,
    model::{MAX_BYTES, Project},
    project_media, recording, reviews,
};
use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib_with_limit};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::{path::Path, time::Duration};

pub struct Store(pub(super) Connection);

#[derive(PartialEq, Eq)]
pub(super) enum Commit {
    Save,
    Restore,
    Archive,
    Unarchive,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                revision INTEGER NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS revisions (
                id TEXT REFERENCES projects(id),
                revision INTEGER NOT NULL,
                title TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                document BLOB NOT NULL,
                PRIMARY KEY (id, revision)
             );
             CREATE TABLE IF NOT EXISTS media (
                hash TEXT PRIMARY KEY NOT NULL,
                mime TEXT NOT NULL,
                data BLOB NOT NULL
             );",
        )?;
        reviews::init(&db)?;
        recording::init(&db)?;
        access::init(&db)?;
        project_media::init(&db)?;
        Ok(Self(db))
    }

    pub(super) fn list(&self, archived: bool) -> Result<Value> {
        let mut query = self.0.prepare(
            "SELECT id, revision, title, updated_at
             FROM projects JOIN revisions USING (id, revision)
             WHERE archived = ?1 ORDER BY updated_at DESC, title, id",
        )?;
        let rows = query.query_map([archived], |row| {
            Ok(json!({
                "id": row.get::<_, String>(0)?,
                "revision": row.get::<_, i64>(1)?,
                "title": row.get::<_, String>(2)?,
                "updatedAt": row.get::<_, i64>(3)?,
            }))
        })?;
        Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
    }

    pub(super) fn history(&self, id: &str) -> Result<Value> {
        let mut query = self.0.prepare(
            "SELECT revision, title, updated_at FROM revisions WHERE id = ?1 ORDER BY revision DESC"
        )?;
        let rows = query.query_map([id], |row| {
            Ok(json!({
                "revision": row.get::<_, i64>(0)?,
                "title": row.get::<_, String>(1)?,
                "updatedAt": row.get::<_, i64>(2)?,
            }))
        })?;
        let rows: Vec<_> = rows.collect::<rusqlite::Result<_>>()?;
        if rows.is_empty() {
            return Err(Error::NotFound);
        }
        Ok(Value::Array(rows))
    }

    pub(super) fn read(&self, id: &str, revision: Option<i64>) -> Result<Project> {
        self.snapshot(id, revision, false)
    }

    /// Only expose the active head to reviewers, even during an archive operation.
    pub fn review_project(&self, id: &str) -> Result<Value> {
        let tx = self.begin("get")?;
        self.require_unmanaged()?;
        let project = self.snapshot(id, None, true)?;
        tx.commit()?;
        Ok(json!(project))
    }

    pub(super) fn snapshot(
        &self,
        id: &str,
        revision: Option<i64>,
        active_only: bool,
    ) -> Result<Project> {
        let (stored_revision, bytes): (i64, Vec<u8>) = self
            .0
            .query_row(
                "SELECT r.revision, r.document FROM projects p JOIN revisions r
                 ON r.id = p.id AND r.revision = COALESCE(?2, p.revision)
                 WHERE p.id = ?1 AND (NOT ?3 OR p.archived = 0)",
                params![id, revision, active_only],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)?;
        let data =
            decompress_to_vec_zlib_with_limit(&bytes, MAX_BYTES).map_err(|_| Error::Corrupt)?;
        let project: Project = serde_json::from_slice(&data).map_err(|_| Error::Corrupt)?;
        // Authorization is scoped to the requested row. A mismatched backup
        // or damaged revision must never redirect a read or a restore.
        if project.id != id || project.revision != stored_revision {
            return Err(Error::Corrupt);
        }
        project.validate().map_err(|_| Error::Corrupt)?;
        Ok(project)
    }

    pub(super) fn write(
        &self,
        mut project: Project,
        mode: Commit,
        actor: Option<&Account>,
    ) -> Result<Value> {
        // Check the head under the SQLite write lock, even with multiple app processes.
        let tx = &self.0;
        if let Some(actor) = actor {
            for asset in project.assets.as_deref().unwrap_or_default() {
                if !project_media::allowed(tx, actor, &asset.hash)? {
                    return Err(Error::Invalid(
                        "Media is missing or does not match the project",
                    ));
                }
            }
        }
        assets::require_files(tx, project.assets.as_deref().unwrap_or_default())?;
        let current: Option<(i64, bool, i64, Vec<u8>)> = tx
            .query_row(
                "SELECT revision, archived, updated_at, document
             FROM projects JOIN revisions USING (id, revision) WHERE id = ?1",
                [&project.id],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?)),
            )
            .optional()?;
        if let Some((revision, archived, updated_at, bytes)) = current {
            if project.revision != revision || archived != (mode == Commit::Unarchive) {
                return Err(Error::Conflict);
            }
            project.updated_at = updated_at;
            if mode == Commit::Save
                && project.encoded()?
                    == decompress_to_vec_zlib_with_limit(&bytes, MAX_BYTES)
                        .map_err(|_| Error::Corrupt)?
            {
                return Ok(json!(project));
            }
        } else if project.revision != 0 || mode != Commit::Save {
            return Err(Error::NotFound);
        }
        project.revision += 1;
        project.updated_at = tx.query_row(
            "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
            [],
            |r| r.get(0),
        )?;
        let data = project.encoded()?;
        if data.len() > MAX_BYTES {
            return Err(Error::Invalid("Project exceeds 8 MiB"));
        }
        let bytes = compress_to_vec_zlib(&data, 3);
        tx.execute(
            "INSERT INTO projects(id, revision, archived) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, archived = excluded.archived",
            params![project.id, project.revision, mode == Commit::Archive]
        )?;
        tx.execute(
            "INSERT INTO revisions(id, revision, title, updated_at, document)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                project.id,
                project.revision,
                project.title,
                project.updated_at,
                bytes
            ],
        )?;
        if let Some(actor) = actor {
            if project.revision == 1 {
                access::create_owner(tx, actor, &project.id)?;
            }
            project_media::record(tx, &project)?;
        }
        Ok(json!(project))
    }
}
