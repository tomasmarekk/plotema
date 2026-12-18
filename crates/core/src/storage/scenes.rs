//! Immutable groups of complete scenes for large revision snapshots.
//! Each revision binds the JSON on either side of the scene list to
//! ordered SHA-256 keys. Each revision can be read independently.
//! Existing compressed JSON rows remain readable and are never rewritten.
use crate::{
    Error::Corrupt,
    Result,
    assets::Asset,
    model::{Character, MAX_BYTES, MAX_SCENES, PAGED_SCENES, Scene},
};
use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib_with_limit};
use rusqlite::{Connection, params};
use serde::Deserialize;
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub(crate) mod directory;
pub(crate) mod paged;
pub(crate) mod parts;
pub(super) mod reconcile;

type Key = [u8; 32];
const MAGIC: &[u8; 8] = b"PLTSCN\0\x01";
pub(super) const THRESHOLD: usize = 256 * 1024;
// A graph can have thousands of short nodes. Give neighboring small
// scenes one digest and compression window to keep the manifest small.
const SHORT_SCENE: usize = 1024;
const GROUP_LIMIT: usize = 16;
const COMPRESSED_LIMIT: usize = MAX_BYTES + 128 * 1024;

pub(crate) fn create_table(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS scene_versions (
            project_id TEXT NOT NULL REFERENCES projects(id),
            digest BLOB NOT NULL CHECK(length(digest)=32),
            content BLOB NOT NULL,
            PRIMARY KEY(project_id, digest)
         );",
    )?;
    Ok(())
}

pub(crate) struct Document {
    pub(crate) data: Vec<u8>,
    // These keys have been verified for this project inside the current transaction.
    pub(super) keys: HashSet<Key>,
}

fn inflate(bytes: &[u8], limit: usize) -> Result<Vec<u8>> {
    if bytes.len() > COMPRESSED_LIMIT || limit == 0 {
        return Err(Corrupt);
    }
    decompress_to_vec_zlib_with_limit(bytes, limit).map_err(|_| Corrupt)
}

#[cfg(test)]
thread_local! {
    pub(super) static GROUP_READS: std::cell::Cell<usize> = const {std::cell::Cell::new(0)};
    pub(super) static GROUP_DECODES: std::cell::Cell<usize> = const {std::cell::Cell::new(0)};
}

// A read projection can outlive a SQLite data_version change. Preserve it
// only after checking all backing rows again in the current transaction.
// Include keys and byte lengths so neither reordered nor re-framed rows
// can inherit this in-memory digest. Never use it to authorize an edit.
#[derive(Default)]
struct StoredPrefix {
    digest: Sha256,
    count: usize,
    stale: bool,
}

impl StoredPrefix {
    fn push(&mut self, key: &Key, stored: &[u8]) {
        self.digest.update(key);
        self.digest.update(stored.len().to_le_bytes());
        self.digest.update(stored);
        self.count += 1;
    }

    fn recheck<'a>(
        &mut self,
        db: &Connection,
        id: &str,
        keys: impl Iterator<Item = &'a Key>,
    ) -> Result<bool> {
        if !self.stale {
            return Ok(true);
        }
        let mut current = Self::default();
        let mut lookup = db.prepare_cached(LOOKUP)?;
        for key in keys.take(self.count) {
            with_group(&mut lookup, id, key, |bytes| {
                current.push(key, bytes);
                Ok(())
            })?
            .ok_or(Corrupt)?;
        }
        // A valid scene may have been recompressed. Let the usual decoder
        // authenticate a replacement and apply all size and format checks.
        if current.count != self.count
            || current.digest.finalize() != self.digest.clone().finalize()
        {
            return Ok(false);
        }
        self.stale = false;
        Ok(true)
    }
}

fn read_scene(
    stmt: &mut rusqlite::Statement<'_>,
    id: &str,
    key: &Key,
    limit: usize,
) -> Result<Option<Vec<u8>>> {
    with_group(stmt, id, key, |bytes| decode_scene(bytes, key, limit))
}

fn with_group<T>(
    stmt: &mut rusqlite::Statement<'_>,
    id: &str,
    key: &Key,
    read: impl FnOnce(&[u8]) -> Result<T>,
) -> Result<Option<T>> {
    let mut rows = stmt.query(params![id, key])?;
    let Some(row) = rows.next()? else {
        return Ok(None);
    };
    let bytes = row.get_ref(0)?.as_blob().map_err(|_| Corrupt)?;
    #[cfg(test)]
    GROUP_READS.with(|reads| reads.set(reads.get() + 1));
    if bytes.len() > COMPRESSED_LIMIT {
        return Err(Corrupt);
    }
    read(bytes).map(Some)
}

fn decode_scene(bytes: &[u8], key: &Key, limit: usize) -> Result<Vec<u8>> {
    #[cfg(test)]
    GROUP_DECODES.with(|n| n.set(n.get() + 1));
    let data = inflate(bytes, limit)?;
    if Sha256::digest(&data).as_slice() != key {
        return Err(Corrupt);
    }
    Ok(data)
}

const LOOKUP: &str = "SELECT content FROM scene_versions WHERE project_id=?1 AND digest=?2";

// Version 1 has a digest of the compressed manifest, then the manifest.
// Its first two little-endian u32s are the JSON prefix length and
// group count, followed by the keys, the JSON prefix and the JSON suffix.
struct Manifest {
    paged: bool,
    prefix: usize,
    count: usize,
    bytes: Vec<u8>,
}

impl Manifest {
    fn open(db: &Connection, id: &str, blob: &[u8]) -> Result<Option<Self>> {
        if parts::is_shared(blob) {
            return parts::open(db, id, blob).map(Some);
        }
        if let Some(payload) = blob.strip_prefix(paged::MAGIC) {
            return Self::parse(payload, true).map(Some);
        }
        blob.strip_prefix(MAGIC).map(Self::read).transpose()
    }

    fn read(blob: &[u8]) -> Result<Self> {
        Self::parse(blob, false)
    }

    fn parse(blob: &[u8], paged: bool) -> Result<Self> {
        let (checksum, compressed) = blob.split_at_checked(32).ok_or(Corrupt)?;
        if compressed.len() > COMPRESSED_LIMIT || Sha256::digest(compressed).as_slice() != checksum
        {
            return Err(Corrupt);
        }
        let manifest = Self::from_bytes(inflate(compressed, MAX_BYTES)?, paged)?;
        if paged && manifest.bytes.len() - 8 - manifest.count * 32 > paged::LEGACY_METADATA {
            return Err(Corrupt);
        }
        Ok(manifest)
    }

    fn header(bytes: &[u8], paged: bool) -> Result<(usize, usize)> {
        let header = bytes.first_chunk::<8>().ok_or(Corrupt)?;
        let prefix = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
        let count = u32::from_le_bytes(header[4..].try_into().unwrap()) as usize;
        if !(1..=if paged { PAGED_SCENES } else { MAX_SCENES }).contains(&count) {
            return Err(Corrupt);
        }
        Ok((prefix, count))
    }

    fn from_bytes(bytes: Vec<u8>, paged: bool) -> Result<Self> {
        let (prefix, count) = Self::header(&bytes, paged)?;
        let metadata = bytes.get(8 + count * 32..).ok_or(Corrupt)?;
        let (left, right) = metadata.split_at_checked(prefix).ok_or(Corrupt)?;
        if !left.ends_with(b"[")
            || !right.starts_with(b"]")
            || (paged && metadata.len() > paged::METADATA)
        {
            return Err(Corrupt);
        }
        Ok(Self {
            paged,
            prefix,
            count,
            bytes,
        })
    }

    // Build a disposable proof only for complete, successfully authenticated
    // scans. Keep the existing per-scene and aggregate size checks.
    fn index_scenes(
        &self,
        db: &Connection,
        id: &str,
        mut inspect: impl FnMut(&[u8]) -> Result<()>,
    ) -> Result<StoredPrefix> {
        let mut proof = StoredPrefix::default();
        self.visit_stored(db, id, &mut HashMap::new(), |key, stored, limit| {
            let bytes = decode_scene(stored, key, limit)?;
            inspect(&bytes)?;
            proof.push(key, stored);
            Ok((bytes.len(), false))
        })?;
        Ok(proof)
    }

    // A caller can mark a group fully examined for the rest of this
    // traversal. Its verified length still counts toward every snapshot.
    fn visit(
        &self,
        db: &Connection,
        id: &str,
        cache: &mut HashMap<Key, usize>,
        mut inspect: impl FnMut(&Key, &[u8]) -> Result<bool>,
    ) -> Result<()> {
        self.visit_stored(db, id, cache, |key, stored, limit| {
            let bytes = decode_scene(stored, key, limit)?;
            Ok((bytes.len(), inspect(key, &bytes)?))
        })
    }

    // A projection with its own verified compressed digest can check a
    // backing row before decoding. The same per-scene and aggregate limits
    // apply to reused and newly decoded groups.
    fn visit_stored(
        &self,
        db: &Connection,
        id: &str,
        cache: &mut HashMap<Key, usize>,
        mut inspect: impl FnMut(&Key, &[u8], usize) -> Result<(usize, bool)>,
    ) -> Result<()> {
        let mut seen = HashSet::with_capacity(self.count);
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let (prefix, suffix) = self.metadata();
        let mut remaining = (if self.paged { paged::TOTAL } else { MAX_BYTES })
            .checked_sub(prefix.len() + suffix.len() + self.count - 1)
            .ok_or(Corrupt)?;
        for key in self.keys() {
            if !seen.insert(key) {
                return Err(Corrupt);
            }
            let size = if let Some(size) = cache.get(key) {
                *size
            } else {
                let limit = if self.paged {
                    remaining.min(paged::SCENE)
                } else {
                    remaining
                };
                let (size, keep) =
                    with_group(&mut lookup, id, key, |bytes| inspect(key, bytes, limit))?
                        .ok_or(Corrupt)?;
                if keep {
                    if cache.len() >= 2 * MAX_SCENES {
                        cache.clear();
                    }
                    cache.insert(*key, size);
                }
                size
            };
            if self.paged && size > paged::SCENE {
                return Err(Corrupt);
            }
            remaining = remaining.checked_sub(size).ok_or(Corrupt)?;
        }
        Ok(())
    }

    fn metadata(&self) -> (&[u8], &[u8]) {
        self.bytes[8 + self.count * 32..].split_at(self.prefix)
    }

    fn keys(&self) -> impl Iterator<Item = &Key> {
        self.bytes[8..8 + self.count * 32]
            .as_chunks::<32>()
            .0
            .iter()
    }
}

pub(crate) fn unpack(db: &Connection, id: &str, blob: &[u8]) -> Result<Document> {
    if paged::is_paged(blob) {
        return Err(crate::Error::Invalid(
            "Open this project in the paged script reader",
        ));
    }
    let Some(payload) = blob.strip_prefix(MAGIC) else {
        return Ok(Document {
            data: inflate(blob, MAX_BYTES)?,
            keys: HashSet::new(),
        });
    };
    let manifest = Manifest::read(payload)?;
    let (prefix, suffix) = manifest.metadata();
    let mut data = prefix.to_vec();
    let mut keys = HashSet::with_capacity(manifest.count);
    let mut remaining = MAX_BYTES
        .checked_sub(prefix.len() + suffix.len() + manifest.count - 1)
        .ok_or(Corrupt)?;
    let mut query = db.prepare_cached(LOOKUP)?;
    for (position, key) in manifest.keys().enumerate() {
        // Scene IDs are unique. The same serialized scene cannot occur twice.
        if !keys.insert(*key) {
            return Err(Corrupt);
        }
        let scene = read_scene(&mut query, id, key, remaining)?.ok_or(Corrupt)?;
        remaining -= scene.len();
        if position > 0 {
            data.push(b',');
        }
        data.extend_from_slice(&scene);
    }
    data.extend_from_slice(suffix);
    Ok(Document { data, keys })
}

#[derive(Deserialize)]
struct Parts<'a> {
    #[serde(borrow)]
    scenes: Vec<&'a RawValue>,
}

pub(super) fn grouped(blob: &[u8]) -> bool {
    blob.starts_with(MAGIC)
}

fn encode_manifest(db: &Connection, id: &str, body: &[u8], paged: bool) -> Result<Vec<u8>> {
    if paged {
        return parts::encode(db, id, body);
    }
    let compressed = compress_to_vec_zlib(body, 3);
    let mut blob = Vec::with_capacity(40 + compressed.len());
    blob.extend_from_slice(MAGIC);
    blob.extend_from_slice(&Sha256::digest(&compressed));
    blob.extend_from_slice(&compressed);
    Ok(blob)
}

fn put_group(
    query: &mut rusqlite::Statement<'_>,
    insert: &mut rusqlite::Statement<'_>,
    id: &str,
    key: &Key,
    scene: &[u8],
) -> Result<()> {
    // A revert can reuse an older version absent from the current head.
    if read_scene(query, id, key, scene.len())?.is_none() {
        insert.execute(params![id, key, compress_to_vec_zlib(scene, 3)])?;
    }
    Ok(())
}

const INSERT: &str = "INSERT INTO scene_versions(project_id,digest,content) VALUES (?1,?2,?3)";

pub(super) fn pack(
    db: &Connection,
    project: &crate::model::Project,
    data: &[u8],
    verified: &HashSet<Key>,
) -> Result<Vec<u8>> {
    let id = project.id.as_str();
    if data.len() < THRESHOLD {
        return Ok(compress_to_vec_zlib(data, 3));
    }
    let parts: Parts<'_> = serde_json::from_slice(data).map_err(|_| Corrupt)?;
    if parts.scenes.len() < 2 {
        return Ok(compress_to_vec_zlib(data, 3));
    }
    // RawValue borrows the exact ranges of the canonical JSON. No search
    // for field names in screenplay text, no parsing into an extra JSON tree.
    let first = parts.scenes[0].get();
    let prefix = first
        .as_ptr()
        .addr()
        .checked_sub(data.as_ptr().addr())
        .ok_or(Corrupt)?;
    let mut end = prefix;
    let mut body = Vec::from((prefix as u32).to_le_bytes());
    body.extend_from_slice(&[0; 4]);
    create_table(db)?;
    let mut query = db.prepare_cached(LOOKUP)?;
    let mut insert = db.prepare_cached(INSERT)?;
    let mut scenes = parts.scenes.as_slice();
    let mut groups = 0u32;
    let mut lengths = Vec::new();
    while !scenes.is_empty() {
        let n = scenes
            .iter()
            .take(GROUP_LIMIT)
            .take_while(|s| s.get().len() < SHORT_SCENE)
            .count()
            .max(1);
        let (group, rest) = scenes.split_at(n);
        scenes = rest;
        let start = end + usize::from(groups > 0);
        end = start + group.iter().map(|s| s.get().len()).sum::<usize>() + n - 1;
        let scene = data.get(start..end).ok_or(Corrupt)?;
        if scene.as_ptr() != group[0].get().as_ptr()
            || !scene.ends_with(group[n - 1].get().as_bytes())
        {
            return Err(Corrupt);
        }
        groups += 1;
        lengths.push(n);
        let key: Key = Sha256::digest(scene).into();
        body.extend_from_slice(&key);
        if verified.contains(&key) {
            continue;
        }
        put_group(&mut query, &mut insert, id, &key, scene)?;
    }
    body[4..8].copy_from_slice(&groups.to_le_bytes());
    body.extend_from_slice(&data[..prefix]);
    body.extend_from_slice(&data[end..]);
    let blob = encode_manifest(db, id, &body, false)?;
    directory::publish(db, project, &blob, &lengths)?;
    Ok(blob)
}

// A past revision can be the last reference to a scene or file. Read just
// the metadata and authenticate each shared scene once per bounded cache.
// Backup inspection validates heads separately. Enrollment needs every row.
pub(crate) fn visit_verified_revisions(
    db: &Connection,
    include_heads: bool,
    mut visit: impl FnMut(&str, &[Asset]) -> Result<()>,
) -> Result<()> {
    #[derive(Deserialize)]
    struct Identity {
        id: String,
        revision: i64,
        assets: Option<Vec<Asset>>,
    }
    let mut query = db.prepare(
        "SELECT r.id, r.revision, r.document FROM revisions r
         JOIN projects p ON p.id=r.id WHERE ?1 OR r.revision<>p.revision
         ORDER BY r.id, r.revision",
    )?;
    let mut rows = query.query([include_heads])?;
    let mut project = String::new();
    let mut cache = HashMap::new();
    while let Some(row) = rows.next()? {
        let id = row.get_ref(0)?.as_str().map_err(|_| Corrupt)?;
        if id != project {
            cache.clear();
            id.clone_into(&mut project);
        }
        let blob = row.get_ref(2)?.as_blob().map_err(|_| Corrupt)?;
        let manifest = Manifest::open(db, id, blob)?;
        let metadata = if let Some(m) = &manifest {
            let (prefix, suffix) = m.metadata();
            [prefix, suffix].concat()
        } else {
            // This also rejects a damaged format tag on an older manifest.
            inflate(blob, MAX_BYTES)?
        };
        let identity: Identity = serde_json::from_slice(&metadata).map_err(|_| Corrupt)?;
        if identity.id != id || identity.revision != row.get::<_, i64>(1)? {
            return Err(Corrupt);
        }
        if let Some(manifest) = manifest {
            manifest.visit(db, id, &mut cache, |_, _| Ok(true))?;
        }
        visit(id, identity.assets.as_deref().unwrap_or_default())?;
    }
    Ok(())
}

// One read transaction, one project, one line. A group that does not
// contain this ID can be skipped even when scenes move between revisions.
// Never cache names or text. They must come from the requested revision.
pub(crate) struct LineReader<'a> {
    store: &'a super::Store,
    id: &'a str,
    line: &'a str,
    absent: HashMap<Key, usize>,
}

pub(crate) struct LineContext {
    pub(crate) characters: Vec<Character>,
    pub(crate) fields: Option<Vec<crate::production::Field>>,
    pub(crate) assets: Option<Vec<Asset>>,
    pub(crate) scene: Scene,
    pub(crate) examined: usize,
}

impl<'a> LineReader<'a> {
    pub(crate) fn new(store: &'a super::Store, id: &'a str, line: &'a str) -> Self {
        Self {
            store,
            id,
            line,
            absent: HashMap::new(),
        }
    }

    pub(crate) fn read(&mut self, revision: i64) -> Result<LineContext> {
        self.find(revision)?.ok_or(Corrupt)
    }

    pub(crate) fn find(&mut self, revision: i64) -> Result<Option<LineContext>> {
        let (_, blob) = self.store.revision_bytes(self.id, Some(revision), true)?;
        let mut selected = None;
        let mut examined = 0;
        let mut inspect = |scenes: Vec<Scene>| -> Result<bool> {
            let mut absent = true;
            for scene in scenes {
                examined += scene.blocks.len() + scene.choices.len();
                if scene.blocks.iter().any(|b| b.id == self.line)
                    || scene.choices.iter().any(|c| c.id == self.line)
                {
                    if selected.replace(scene).is_some() {
                        return Err(Corrupt);
                    }
                    absent = false;
                }
            }
            Ok(absent)
        };
        let (characters, fields, assets) = if let Some(manifest) =
            Manifest::open(&self.store.0, self.id, &blob)?
        {
            let (prefix, suffix) = manifest.metadata();
            let metadata = super::decode(self.id, revision, &[prefix, suffix].concat())?;
            if !metadata.scenes.is_empty() {
                return Err(Corrupt);
            }
            if manifest.paged
                && let Some(position) = self
                    .store
                    .verified_line_position(self.id, revision, &blob, self.line)?
            {
                let key = manifest.keys().nth(position).ok_or(Corrupt)?;
                let mut query = self.store.0.prepare_cached(LOOKUP)?;
                let bytes = read_scene(&mut query, self.id, key, paged::SCENE)?.ok_or(Corrupt)?;
                let scene = serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
                if inspect(vec![scene])? {
                    return Err(Corrupt);
                }
            } else {
                manifest.visit(&self.store.0, self.id, &mut self.absent, |_, bytes| {
                    let group = [b"[".as_slice(), bytes, b"]"].concat();
                    let scenes: Vec<Scene> = serde_json::from_slice(&group).map_err(|_| Corrupt)?;
                    if !(1..=GROUP_LIMIT).contains(&scenes.len()) {
                        return Err(Corrupt);
                    }
                    inspect(scenes)
                })?;
            }
            (metadata.characters, metadata.line_fields, metadata.assets)
        } else {
            let project = super::decode(self.id, revision, &inflate(&blob, MAX_BYTES)?)?;
            project.validate().map_err(|_| Corrupt)?;
            inspect(project.scenes)?;
            (project.characters, project.line_fields, project.assets)
        };
        Ok(selected.map(|scene| LineContext {
            fields,
            assets,
            characters,
            scene,
            examined,
        }))
    }
}
