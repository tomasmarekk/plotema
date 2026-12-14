//! Managed media access follows project permissions and proof of upload.
//! The caller holds the transaction across authorization and the corresponding
//! file read, upload or revision write.
use crate::{
    Account, Error, Result, Role, access,
    assets::{self, Asset},
    model::{MAX_BYTES, Project},
};
use miniz_oxide::inflate::decompress_to_vec_zlib_with_limit;
use rusqlite::{Connection, params};
use serde::Deserialize;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS project_media (
            hash TEXT NOT NULL REFERENCES media(hash),
            project_id TEXT NOT NULL REFERENCES projects(id),
            PRIMARY KEY(hash, project_id)
         ) WITHOUT ROWID;
         CREATE TABLE IF NOT EXISTS media_uploads (
            username TEXT NOT NULL COLLATE BINARY,
            hash TEXT NOT NULL REFERENCES media(hash),
            PRIMARY KEY(username, hash)
         ) WITHOUT ROWID;",
    )?;
    Ok(())
}

// Use a narrow projection during the one-time migration. Older revisions can
// contain large scripts, so keep only one decompressed document at a time.
#[derive(Deserialize)]
struct LegacyMedia {
    id: String,
    revision: i64,
    assets: Option<Vec<Asset>>,
}

pub(super) fn enable(db: &Connection) -> Result<()> {
    if !db.prepare("SELECT 1 FROM media LIMIT 1")?.exists([])? {
        return Ok(());
    }
    let mut query = db.prepare("SELECT id, revision, document FROM revisions")?;
    let mut rows = query.query([])?;
    while let Some(row) = rows.next()? {
        let compressed = row.get_ref(2)?.as_blob().map_err(|_| Error::Corrupt)?;
        let bytes =
            decompress_to_vec_zlib_with_limit(compressed, MAX_BYTES).map_err(|_| Error::Corrupt)?;
        let revision: LegacyMedia = serde_json::from_slice(&bytes).map_err(|_| Error::Corrupt)?;
        if revision.id != row.get::<_, String>(0)? || revision.revision != row.get::<_, i64>(1)? {
            return Err(Error::Corrupt);
        }
        let files = revision.assets.as_deref().unwrap_or_default();
        assets::require_files(db, files)?;
        index(db, &revision.id, files)?;
    }
    Ok(())
}

// Every historical revision is recoverable. Removing a reference from the
// current draft leaves its older revisions readable under the current ACL.
pub(super) fn record(db: &Connection, project: &Project) -> Result<()> {
    index(
        db,
        &project.id,
        project.assets.as_deref().unwrap_or_default(),
    )
}

fn index(db: &Connection, id: &str, files: &[Asset]) -> Result<()> {
    if files.is_empty() {
        return Ok(());
    }
    let mut insert = db.prepare_cached(
        "INSERT INTO project_media(hash, project_id) VALUES (?1, ?2)
         ON CONFLICT(hash, project_id) DO NOTHING",
    )?;
    for file in files {
        insert.execute(params![file.hash, id])?;
    }
    Ok(())
}

// Portable imports supply media before the first project save. The uploader
// has already supplied the actual bytes, including for deduplicated uploads.
pub(super) fn uploaded(db: &Connection, username: &str, hash: &str) -> Result<()> {
    db.execute(
        "INSERT INTO media_uploads(username, hash) VALUES (?1, ?2)
         ON CONFLICT(username, hash) DO NOTHING",
        params![username, hash],
    )?;
    Ok(())
}

pub(super) fn allowed(db: &Connection, actor: &Account, hash: &str) -> Result<bool> {
    if matches!(actor.role, Role::Reviewer) {
        return Ok(false);
    }
    let mut receipts =
        db.prepare_cached("SELECT 1 FROM media_uploads WHERE username = ?1 AND hash = ?2")?;
    if receipts.exists(params![actor.username, hash])? {
        return Ok(true);
    }
    // Re-evaluate the live membership on each request. Multiple projects
    // can legitimately share one blob, including independent copies.
    let mut projects = db.prepare_cached("SELECT project_id FROM project_media WHERE hash = ?1")?;
    let mut rows = projects.query([hash])?;
    while let Some(row) = rows.next()? {
        if access::can_read_media(db, actor, &row.get::<_, String>(0)?)? {
            return Ok(true);
        }
    }
    Ok(false)
}
