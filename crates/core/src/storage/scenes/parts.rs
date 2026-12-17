//! Paged manifest version 3. Every revision has an independent root. Keep
//! the JSON prefix (including revision and timestamp) in the root, group
//! adjacent scene keys into immutable pages, and share the JSON suffix
//! (including cast and production metadata) across revisions.
//!
//!   magic | SHA-256(root) | root
//!   root = v2 header | page digests in scene order | suffix digest | prefix
//!
//! There is no pointer to an earlier revision or chain of edits to replay.
use super::{Key, Manifest, paged};
use crate::{Error::Corrupt, Result};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};

pub(super) const MAGIC: &[u8; 8] = b"PLTSCN\0\x03";
// A page and its row header fit comfortably on a 4 KiB SQLite leaf.
const PAGE: usize = 112;
const WIDTH: usize = size_of::<Key>();
const LOOKUP: &str = "SELECT contents FROM script_manifest_parts WHERE project_id=?1 AND digest=?2";

pub(crate) fn create_table(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS script_manifest_parts (
             project_id TEXT NOT NULL REFERENCES projects(id),
             digest BLOB NOT NULL CHECK(length(digest)=32),
             contents BLOB NOT NULL,
             PRIMARY KEY(project_id, digest)
         );",
    )?;
    Ok(())
}

pub(super) fn encode(db: &Connection, id: &str, bytes: &[u8]) -> Result<Vec<u8>> {
    let (prefix, count) = Manifest::header(bytes, true)?;
    let (keys, metadata) = bytes[8..].split_at_checked(count * WIDTH).ok_or(Corrupt)?;
    let (prefix, suffix) = metadata.split_at_checked(prefix).ok_or(Corrupt)?;
    if metadata.len() > paged::METADATA {
        return Err(Corrupt);
    }
    create_table(db)?;
    let mut find = db.prepare_cached(LOOKUP)?;
    let mut insert = db.prepare_cached(
        "INSERT INTO script_manifest_parts(project_id,digest,contents) VALUES(?1,?2,?3)",
    )?;
    let mut blob = Vec::with_capacity(48 + (count.div_ceil(PAGE) + 1) * WIDTH + prefix.len());
    blob.extend_from_slice(MAGIC);
    blob.extend_from_slice(&[0; WIDTH]);
    blob.extend_from_slice(&bytes[..8]);
    for part in keys.chunks(PAGE * WIDTH).chain([suffix]) {
        let digest: Key = Sha256::digest(part).into();
        // A revert can reuse a historical page absent from the current head.
        // Verify the stored bytes even on that path. Never repair old history
        // by silently overwriting a damaged page.
        let mut rows = find.query(params![id, digest])?;
        if let Some(row) = rows.next()? {
            if row.get_ref(0)?.as_blob().map_err(|_| Corrupt)? != part {
                return Err(Corrupt);
            }
        } else {
            insert.execute(params![id, digest, part])?;
        }
        blob.extend_from_slice(&digest);
    }
    blob.extend_from_slice(prefix);
    let (header, root) = blob.split_at_mut(8 + WIDTH);
    header[8..].copy_from_slice(&Sha256::digest(root));
    Ok(blob)
}

pub(super) fn open(db: &Connection, id: &str, payload: &[u8]) -> Result<Manifest> {
    let (checksum, root) = payload.split_at_checked(WIDTH).ok_or(Corrupt)?;
    let (prefix, count) = Manifest::header(root, true)?;
    let pages = count.div_ceil(PAGE);
    let (digests, json) = root[8..]
        .split_at_checked((pages + 1) * WIDTH)
        .ok_or(Corrupt)?;
    if prefix != json.len()
        || prefix > paged::METADATA
        || Sha256::digest(root).as_slice() != checksum
    {
        return Err(Corrupt);
    }
    let mut bytes = Vec::with_capacity(8 + count * WIDTH + prefix);
    bytes.extend_from_slice(&root[..8]);
    let mut find = db.prepare_cached(LOOKUP)?;
    for (i, key) in digests.chunks_exact(WIDTH).enumerate() {
        let mut rows = find.query(params![id, key])?;
        let row = rows.next()?.ok_or(Corrupt)?;
        let part = row.get_ref(0)?.as_blob().map_err(|_| Corrupt)?;
        if i == pages {
            if part.len() > paged::METADATA - prefix {
                return Err(Corrupt);
            }
            bytes.extend_from_slice(json);
        } else if part.len() != (count - i * PAGE).min(PAGE) * WIDTH {
            return Err(Corrupt);
        }
        if Sha256::digest(part).as_slice() != key {
            return Err(Corrupt);
        }
        bytes.extend_from_slice(part);
    }
    Manifest::from_bytes(bytes, true)
}
