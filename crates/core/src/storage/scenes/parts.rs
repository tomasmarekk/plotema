//! Each revision is independent. No previous root is needed for reads.
//!   magic | SHA-256(root) | root
//!   root = v2 header | scene key page digests in scene order | metadata
//!   v3 metadata = suffix digest | inline JSON prefix
//!   v4 metadata = total JSON metadata length (u32 LE) | page digests
//!
//! The v2 header gives the JSON prefix length and the scene count. Start a
//! new page at the suffix so a change to the revision counter never moves
//! the cast, outlines or production records.
use super::{Key, Manifest, paged};
use crate::{Error::Corrupt, Result};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::ops::RangeInclusive;

mod chunks;

const V3: &[u8; 8] = b"PLTSCN\0\x03";
const V4: &[u8; 8] = b"PLTSCN\0\x04";
// Keep the simple v3 representation for small scripts.
const SPLIT_AT: usize = 256 * 1024;
// A scene key page and its row header fit comfortably on a 4 KiB SQLite leaf.
const PAGE: usize = 112;
const WIDTH: usize = size_of::<Key>();
const LOOKUP: &str = "SELECT contents FROM script_manifest_parts WHERE project_id=?1 AND digest=?2";

pub(super) fn is_shared(blob: &[u8]) -> bool {
    blob.starts_with(V3) || is_chunked(blob)
}

pub(super) fn is_chunked(blob: &[u8]) -> bool {
    blob.starts_with(V4)
}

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
    if metadata.len() > paged::METADATA || prefix.is_empty() || suffix.is_empty() {
        return Err(Corrupt);
    }
    create_table(db)?;
    let mut find = db.prepare_cached(LOOKUP)?;
    let mut insert = db.prepare_cached(
        "INSERT INTO script_manifest_parts(project_id,digest,contents) VALUES(?1,?2,?3)",
    )?;
    let mut put = |part: &[u8]| -> Result<Key> {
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
        Ok(digest)
    };
    let chunked = metadata.len() >= SPLIT_AT;
    let mut blob = Vec::from(if chunked { V4 } else { V3 }.as_slice());
    blob.extend_from_slice(&[0; WIDTH]);
    blob.extend_from_slice(&bytes[..8]);
    for part in keys.chunks(PAGE * WIDTH) {
        blob.extend_from_slice(&put(part)?);
    }
    if chunked {
        blob.extend_from_slice(&(metadata.len() as u32).to_le_bytes());
        for part in [prefix, suffix].into_iter().flat_map(chunks::split) {
            blob.extend_from_slice(&put(part)?);
        }
    } else {
        blob.extend_from_slice(&put(suffix)?);
        blob.extend_from_slice(prefix);
    }
    let (header, root) = blob.split_at_mut(8 + WIDTH);
    header[8..].copy_from_slice(&Sha256::digest(root));
    Ok(blob)
}

pub(super) fn open(db: &Connection, id: &str, blob: &[u8]) -> Result<Manifest> {
    let (magic, payload) = blob.split_at_checked(8).ok_or(Corrupt)?;
    let (checksum, root) = payload.split_at_checked(WIDTH).ok_or(Corrupt)?;
    let (prefix, count) = Manifest::header(root, true)?;
    let (digests, metadata) = root[8..]
        .split_at_checked(count.div_ceil(PAGE) * WIDTH)
        .ok_or(Corrupt)?;
    if Sha256::digest(root).as_slice() != checksum {
        return Err(Corrupt);
    }
    let mut find = db.prepare_cached(LOOKUP)?;
    let mut append =
        |out: &mut Vec<u8>, key: &[u8], allowed: RangeInclusive<usize>| -> Result<()> {
            let mut rows = find.query(params![id, key])?;
            let row = rows.next()?.ok_or(Corrupt)?;
            let part = row.get_ref(0)?.as_blob().map_err(|_| Corrupt)?;
            if !allowed.contains(&part.len()) || Sha256::digest(part).as_slice() != key {
                return Err(Corrupt);
            }
            out.extend_from_slice(part);
            Ok(())
        };
    let mut bytes = Vec::with_capacity(8 + count * WIDTH);
    bytes.extend_from_slice(&root[..8]);
    for (i, key) in digests.as_chunks::<WIDTH>().0.iter().enumerate() {
        let len = (count - i * PAGE).min(PAGE) * WIDTH;
        append(&mut bytes, key, len..=len)?;
    }
    if magic == V3 {
        let (key, json) = metadata.split_at_checked(WIDTH).ok_or(Corrupt)?;
        if prefix != json.len() || prefix >= paged::LEGACY_METADATA {
            return Err(Corrupt);
        }
        bytes.extend_from_slice(json);
        append(&mut bytes, key, 1..=paged::LEGACY_METADATA - prefix)?;
    } else if magic == V4 {
        let size = u32::from_le_bytes(*metadata.first_chunk().ok_or(Corrupt)?) as usize;
        if size > paged::METADATA || prefix == 0 || prefix >= size {
            return Err(Corrupt);
        }
        let (pages, remainder) = metadata[4..].as_chunks::<WIDTH>();
        let sections = [prefix, size - prefix];
        let page_count = |chunk| sections.iter().map(|n| n.div_ceil(chunk)).sum::<usize>();
        if !remainder.is_empty()
            || !(page_count(chunks::MAX)..=page_count(chunks::MIN)).contains(&pages.len())
        {
            return Err(Corrupt);
        }
        let mut pages = pages.iter();
        bytes.reserve_exact(size);
        for len in sections {
            let end = bytes.len() + len;
            while bytes.len() < end {
                let left = end - bytes.len();
                // A short page is legal only at the end of a section.
                let range = left.min(chunks::MIN)..=left.min(chunks::MAX);
                append(&mut bytes, pages.next().ok_or(Corrupt)?, range)?;
            }
        }
        if pages.len() != 0 {
            return Err(Corrupt);
        }
    } else {
        return Err(Corrupt);
    }
    Manifest::from_bytes(bytes, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chunked_roots_require_complete_bounded_sections_and_exact_page_digests() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            "CREATE TABLE projects(id TEXT PRIMARY KEY); INSERT INTO projects VALUES ('p'),('q');",
        )
        .unwrap();
        let prefix = chunks::MAX + 1;
        let mut bytes = (prefix as u32).to_le_bytes().to_vec();
        bytes.extend_from_slice(&1u32.to_le_bytes());
        bytes.extend_from_slice(&[7; WIDTH]);
        bytes.extend_from_slice(&vec![b'x'; prefix - 1]);
        bytes.extend_from_slice(b"[]");
        bytes.resize(40 + SPLIT_AT, b'y');
        let root = encode(&db, "p", &bytes).unwrap();
        assert_eq!(open(&db, "p", &root).unwrap().bytes, bytes);
        assert!(matches!(open(&db, "q", &root), Err(Corrupt)));
        let mut damaged = root.clone();
        damaged[8] ^= 1;
        assert!(matches!(open(&db, "p", &damaged), Err(Corrupt)));

        // Check framing independently of the checksum. The metadata length
        // follows one scene key page and is followed by the metadata keys.
        let reject = |mut candidate: Vec<u8>| {
            let checksum = Sha256::digest(&candidate[40..]);
            candidate[8..40].copy_from_slice(&checksum);
            assert!(matches!(open(&db, "p", &candidate), Err(Corrupt)));
        };
        for (index, n) in [
            (40, 0),
            (40, prefix + 1),
            (80, SPLIT_AT - 1),
            (80, SPLIT_AT + 1),
            (80, paged::METADATA + 1),
        ] {
            let mut other = root.clone();
            other[index..index + 4].copy_from_slice(&(n as u32).to_le_bytes());
            reject(other);
        }
        reject(root[..root.len() - 1].to_vec());
        reject(root[..root.len() - WIDTH].to_vec());
        reject([root.as_slice(), &root[84..84 + WIDTH]].concat());
        let mut short = root.clone();
        short[84..84 + WIDTH].copy_from_slice(&root[48..80]);
        reject(short);
        db.execute(
            "UPDATE script_manifest_parts SET contents=zeroblob(length(contents)) WHERE digest=?1",
            [&root[84..84 + WIDTH]],
        )
        .unwrap();
        assert!(matches!(open(&db, "p", &root), Err(Corrupt)));
        assert!(matches!(encode(&db, "p", &bytes), Err(Corrupt)));
    }
}
