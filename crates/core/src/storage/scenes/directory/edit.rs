//! Rebuild just the affected compression groups and directory pages. The
//! ordering of the groups does not change on a patch.
use super::super::{
    INSERT, LOOKUP, Manifest, Parts, encode_manifest, paged, put_group, read_scene,
};
use super::{
    Directory, Entry, Header, Key, PAGE, TABLE, binding, decode_group, header, upsert, write_page,
};
use crate::{
    Error::Corrupt,
    Result,
    model::{MAX_BYTES, Project, Scene},
    storage::decode,
};
use rusqlite::{Connection, params};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};

pub(in crate::storage) struct Batch {
    manifest: Manifest,
    header: Header,
    pages: BTreeMap<usize, Vec<Entry>>,
    // Manifest group number and its exclusive end in the partial scene list.
    groups: Vec<(usize, usize)>,
}

impl Batch {
    pub(in crate::storage) fn load(
        db: &Connection,
        id: &str,
        revision: i64,
        blob: &[u8],
        positions: &HashMap<String, usize>,
        changes: &HashMap<String, Scene>,
    ) -> Result<Option<(Self, Project, Project)>> {
        if !db
            .prepare_cached("SELECT 1 FROM main.sqlite_schema WHERE name='script_directory'")?
            .exists([])?
        {
            return Ok(None);
        }
        let Some(header) = header(db, TABLE, id, blob)? else {
            return Ok(None);
        };
        if header.count != positions.len() {
            return Err(Corrupt);
        }
        let manifest = Manifest::open(db, id, blob)?.ok_or(Corrupt)?;
        let directory = Directory::Shared {
            table: TABLE,
            header,
            manifest,
        };
        let mut pages = BTreeMap::new();
        let mut selected: BTreeMap<usize, Vec<(usize, &Scene)>> = BTreeMap::new();
        for change in changes.values() {
            let pos = *positions.get(&change.id).ok_or(Corrupt)?;
            let page = pos / PAGE;
            let entries = match pages.entry(page) {
                std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
                std::collections::btree_map::Entry::Vacant(e) => {
                    e.insert(directory.page(db, id, page)?)
                }
            };
            let item = entries.get(pos % PAGE).ok_or(Corrupt)?;
            if item.id != change.id {
                return Err(Corrupt);
            }
            selected
                .entry(item.group)
                .or_default()
                .push((item.member, change));
        }
        let Directory::Shared {
            manifest, header, ..
        } = directory
        else {
            return Err(Corrupt);
        };
        let (prefix, suffix) = manifest.metadata();
        let metadata = [prefix, suffix].concat();
        let mut before = decode(id, revision, &metadata)?;
        let mut after = decode(id, revision, &metadata)?;
        if !before.scenes.is_empty() {
            return Err(Corrupt);
        }
        let mut query = db.prepare_cached(LOOKUP)?;
        let mut groups = Vec::with_capacity(selected.len());
        // Each paged group has its own scene budget, separate from metadata.
        let mut remaining = if manifest.paged {
            paged::SCENE
        } else {
            MAX_BYTES.checked_sub(metadata.len()).ok_or(Corrupt)?
        };
        for (group, edits) in selected {
            let key = manifest.keys().nth(group).ok_or(Corrupt)?;
            let data = read_scene(&mut query, id, key, remaining)?.ok_or(Corrupt)?;
            if !manifest.paged {
                remaining -= data.len();
            }
            let mut scenes = decode_group(&data)?;
            before.scenes.extend_from_slice(&scenes);
            for (member, scene) in edits {
                let old = scenes.get_mut(member).ok_or(Corrupt)?;
                if old.id != scene.id {
                    return Err(Corrupt);
                }
                *old = scene.clone();
            }
            after.scenes.extend(scenes);
            groups.push((group, after.scenes.len()));
        }
        Ok(Some((
            Self {
                manifest,
                header,
                pages,
                groups,
            },
            before,
            after,
        )))
    }

    pub(in crate::storage) fn publish(
        mut self,
        db: &Connection,
        project: &Project,
        data: &[u8],
    ) -> Result<Vec<u8>> {
        let id = &project.id;
        let parts: Parts<'_> = serde_json::from_slice(data).map_err(|_| Corrupt)?;
        let offset = |i: usize| -> Result<usize> {
            parts
                .scenes
                .get(i)
                .ok_or(Corrupt)?
                .get()
                .as_ptr()
                .addr()
                .checked_sub(data.as_ptr().addr())
                .ok_or(Corrupt)
        };
        let prefix = offset(0)?;
        let mut query = db.prepare_cached(LOOKUP)?;
        let mut insert = db.prepare_cached(INSERT)?;
        let mut start = 0;
        let mut end = prefix;
        let mut updated = HashMap::new();
        for (group, stop) in self.groups {
            end = offset(stop - 1)? + parts.scenes[stop - 1].get().len();
            let bytes = data.get(offset(start)?..end).ok_or(Corrupt)?;
            let digest: Key = Sha256::digest(bytes).into();
            let key = &mut self.manifest.bytes[8 + group * 32..8 + (group + 1) * 32];
            if key != digest {
                put_group(&mut query, &mut insert, id, &digest, bytes)?;
                key.copy_from_slice(&digest);
            }
            for (member, scene) in project.scenes[start..stop].iter().enumerate() {
                updated.insert((group, member), scene);
            }
            start = stop;
        }
        if start != parts.scenes.len() {
            return Err(Corrupt);
        }
        let mut body = self.manifest.bytes;
        body.truncate(8 + self.manifest.count * 32);
        body[..4].copy_from_slice(&(prefix as u32).to_le_bytes());
        body.extend_from_slice(&data[..prefix]);
        body.extend_from_slice(&data[end..]);
        if self.manifest.paged && prefix + data.len() - end > paged::METADATA {
            return Err(crate::Error::Invalid(
                "Paged script metadata exceeds 32 MiB",
            ));
        }
        let blob = encode_manifest(db, id, &body, self.manifest.paged)?;
        let mut put = upsert(db, TABLE)?;
        for (page, mut entries) in self.pages {
            for item in &mut entries {
                if let Some(scene) = updated.get(&(item.group, item.member)) {
                    if scene.id != item.id {
                        return Err(Corrupt);
                    }
                    *item = Entry::new(scene, item.group, item.member);
                }
            }
            self.header.pages[page] = write_page(&mut put, id, page, &entries)?;
        }
        let header = serde_json::to_vec(&self.header).map_err(|_| Corrupt)?;
        put.execute(params![id, -1, binding(id, &blob, &header), header])?;
        Ok(blob)
    }
}
