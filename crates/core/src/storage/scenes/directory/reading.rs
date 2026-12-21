//! Cache one authenticated directory for repeated reads in the same workspace.
//! Access checks and the head lookup still run for each call. The transaction
//! stamp covers other connections as well as local writes and root changes.
use super::{Directory, Manifest};
use crate::{
    Error::Corrupt,
    Result, Store,
    model::{PAGED_LINES, Project, valid_id},
    storage::{
        decode,
        incremental::Stamp,
        scenes::{StoredPrefix, parts},
    },
};
use std::{collections::HashMap, sync::Arc};

pub(in crate::storage) struct Cached {
    id: String,
    revision: i64,
    stamp: Stamp,
    pub(super) directory: Arc<Directory>,
    pub(super) runtime: Option<Arc<crate::runtime::Prepared>>,
    pub(super) actor_lines: Option<Arc<super::actor_brief::Index>>,
    pub(super) production_view: Option<super::production_view::Index>,
    project: Option<Arc<Project>>,
    proof: StoredPrefix,
    media: super::media::Cache,
    positions: Option<HashMap<Box<str>, usize>>,
    lines: Option<HashMap<Box<str>, usize>>,
}

impl Cached {
    fn check_indexes(&mut self, store: &Store) -> Result<()> {
        if self.proof.stale {
            let Directory::Shared { manifest, .. } = self.directory.as_ref() else {
                return Err(Corrupt);
            };
            if !self.proof.recheck(&store.0, &self.id, manifest.keys())? {
                self.media = super::media::Cache::default();
                self.lines = None;
                self.proof = StoredPrefix::default();
            }
        }
        Ok(())
    }
}

pub(super) fn decode_header(id: &str, revision: i64, manifest: &Manifest) -> Result<Project> {
    let (before, after) = manifest.metadata();
    let project = decode(id, revision, &[before, after].concat())?;
    if !project.scenes.is_empty() {
        return Err(Corrupt);
    }
    Ok(project)
}

impl Store {
    pub(super) fn read_directory(
        &self,
        id: &str,
        revision: i64,
        blob: &[u8],
    ) -> Result<Arc<Directory>> {
        let mut cache = self.1.directory.borrow_mut();
        // Scene count and paragraph volume are independent of metadata size.
        // Both shared manifest versions authenticate their scene key pages.
        if !parts::is_shared(blob) {
            *cache = None;
            return Directory::open(&self.0, id, revision, blob).map(Arc::new);
        }
        let stamp = Stamp::read(self, blob)?;
        if let Some(hit) = cache.as_ref()
            && hit.revision == revision
            && hit.id == id
            && hit.stamp == stamp
        {
            return Ok(hit.directory.clone());
        }
        // A commit on a different connection may also change a manifest
        // part. Always reopen it before carrying over derived indexes. Defer
        // checking scene bytes until an operation actually needs an index.
        let prior = cache.take();
        let directory = Arc::new(Directory::open(&self.0, id, revision, blob)?);
        let mut next = Cached {
            id: id.to_owned(),
            revision,
            stamp,
            directory: directory.clone(),
            runtime: None,
            actor_lines: None,
            production_view: None,
            project: None,
            proof: StoredPrefix::default(),
            media: super::media::Cache::default(),
            positions: None,
            lines: None,
        };
        if let Some(old) = prior.filter(|old| old.id == id) {
            next.media = old.media;
            if old.revision == revision
                && old.stamp.same_manifest(&next.stamp)
                && old.directory.count() == directory.count()
            {
                next.lines = old.lines;
                next.proof = old.proof;
                next.proof.stale = true;
            } else {
                // Keep only candidates. A new manifest must authenticate
                // the stored bytes and rebuild ordering and header labels.
                next.media.index = None;
            }
        }
        *cache = Some(next);
        Ok(directory)
    }

    // Scene positions depend only on authenticated directory pages. Keep
    // them on this exact transaction stamp and discard on any directory
    // change. Reading destinations must not decode every dialogue page or
    // create a write proof.
    pub(super) fn with_scene_positions<T>(
        &self,
        directory: &Arc<Directory>,
        id: &str,
        read: impl FnOnce(&HashMap<Box<str>, usize>) -> Result<T>,
    ) -> Result<T> {
        let mut cache = self.1.directory.borrow_mut();
        let entry = cache
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.directory, directory));
        if let Some(positions) = entry.as_ref().and_then(|c| c.positions.as_ref()) {
            return read(positions);
        }
        let mut positions = HashMap::with_capacity(directory.count());
        for page in 0..directory.count().div_ceil(super::PAGE) {
            for row in directory.page(&self.0, id, page)? {
                let position = positions.len();
                if valid_id(&row.id).is_err()
                    || positions
                        .insert(row.id.into_boxed_str(), position)
                        .is_some()
                {
                    return Err(Corrupt);
                }
            }
        }
        let result = read(&positions)?;
        if let Some(c) = entry {
            c.positions = Some(positions);
        }
        Ok(result)
    }

    // Cache only on the exact directory authenticated for this transaction.
    pub(super) fn with_media_index<T>(
        &self,
        directory: &Arc<Directory>,
        read: impl FnOnce(&mut super::media::Cache, &mut StoredPrefix) -> Result<T>,
    ) -> Result<T> {
        let mut cache = self.1.directory.borrow_mut();
        if let Some(entry) = cache
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.directory, directory))
        {
            if entry.media.index.is_some() {
                entry.check_indexes(self)?;
            }
            return read(&mut entry.media, &mut entry.proof);
        }
        read(
            &mut super::media::Cache::default(),
            &mut StoredPrefix::default(),
        )
    }

    // The server's read-only connection has no prepared editor snapshot.
    // Index IDs only on a missed scene hint. Bind the result to the same
    // transaction stamp and manifest as the directory, never just a revision.
    pub(super) fn paged_line_position(
        &self,
        directory: &Arc<Directory>,
        id: &str,
        revision: i64,
        blob: &[u8],
        line: &str,
    ) -> Result<Option<usize>> {
        self.with_line_positions(directory, id, revision, blob, |position| position(line))
    }

    // Hash and authenticate the manifest once for the whole set of anchors.
    pub(super) fn with_line_positions<T>(
        &self,
        directory: &Arc<Directory>,
        id: &str,
        revision: i64,
        blob: &[u8],
        read: impl Fn(&dyn Fn(&str) -> Option<usize>) -> T,
    ) -> Result<T> {
        if let Some(value) = self.with_verified_positions(id, revision, blob, &read)? {
            return Ok(value);
        }
        let mut cache = self.1.directory.borrow_mut();
        let mut entry = cache
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.directory, directory));
        if let Some(hit) = entry.as_mut()
            && hit.lines.is_some()
        {
            hit.check_indexes(self)?;
            if let Some(index) = hit.lines.as_ref() {
                return Ok(read(&|line| index.get(line).copied()));
            }
        }
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        #[derive(serde::Deserialize)]
        struct Line {
            id: Box<str>,
        }
        #[derive(serde::Deserialize)]
        struct SceneLines {
            blocks: Vec<Line>,
            choices: Vec<Line>,
        }
        let mut index = HashMap::new();
        let mut position = 0;
        let proof = manifest.index_scenes(&self.0, id, |bytes| {
            let scene: SceneLines = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
            for item in scene.blocks.into_iter().chain(scene.choices) {
                if index.len() >= PAGED_LINES
                    || valid_id(&item.id).is_err()
                    || index.insert(item.id, position).is_some()
                {
                    return Err(Corrupt);
                }
            }
            position += 1;
            Ok(())
        })?;
        if position != directory.count() {
            return Err(Corrupt);
        }
        let found = read(&|line| index.get(line).copied());
        if let Some(entry) = entry {
            entry.proof = proof;
            entry.lines = Some(index);
        }
        Ok(found)
    }

    pub(super) fn with_directory_header<T>(
        &self,
        id: &str,
        revision: i64,
        directory: &Arc<Directory>,
        read: impl FnOnce(&Project) -> Result<T>,
    ) -> Result<T> {
        match directory.as_ref() {
            Directory::Inline(project) => read(project),
            Directory::Shared { .. } => read(self.read_header(id, revision, directory)?.as_ref()),
        }
    }

    // Listing scenes only needs the directory. Decode the cast and outline
    // lazily, and only share them with this exact authenticated directory.
    pub(super) fn read_header(
        &self,
        id: &str,
        revision: i64,
        directory: &Arc<Directory>,
    ) -> Result<Arc<Project>> {
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let mut cache = self.1.directory.borrow_mut();
        let hit = cache
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.directory, directory));
        if let Some(project) = hit.as_ref().and_then(|c| c.project.as_ref()) {
            if project.id != id || project.revision != revision {
                return Err(Corrupt);
            }
            return Ok(project.clone());
        }
        let project = Arc::new(decode_header(id, revision, manifest)?);
        if let Some(entry) = hit {
            entry.project = Some(project.clone());
        }
        Ok(project)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn choice_destinations_read_the_directory_without_preparing_a_write() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("routes.db");
        let mut writer = Store::open(&path).unwrap();
        let scenes: Vec<_> = (0..43).map(|i|json!({
            "id":format!("s{i}"),"title":format!("Stop {i}"),"heading":"","notes":"","synopsis":"","status":"draft",
            "blocks":[{"id":format!("b{i}"),"kind":"action","speaker":"","text":"Wait."}],
            "choices":[{"id":format!("c{i}"),"target":"s42","label":"Return","condition":"","effect":""}]
        })).collect();
        writer.call("createPagedScript", json!({"project":{
            "id":"port","title":"Pilot","revision":0,"updatedAt":0,"characters":[],"scenes":scenes
        }})).unwrap();
        let mut reader = Store::open(&path).unwrap();
        let targets = |reader: &mut Store, revision| {
            reader.call("scriptChoiceContext",
            json!({"id":"port","revision":revision,"position":0,"sceneId":"s0","targetOffset":0}))
        };
        for _ in 0..2 {
            assert_eq!(
                targets(&mut reader, 1).unwrap()["targets"][0]["position"],
                42
            );
            let (_, blob) = reader.revision_bytes("port", Some(1), true).unwrap();
            assert!(
                reader
                    .with_verified_positions("port", 1, &blob, |_| ())
                    .unwrap()
                    .is_none()
            );
        }
        writer
            .call(
                "placeScriptScene",
                json!({"id":"port","revision":1,"before":true,
            "anchorId":"s41","change":{"move":"s42"}}),
            )
            .unwrap();
        assert!(matches!(
            targets(&mut reader, 1),
            Err(crate::Error::Conflict)
        ));
        assert_eq!(
            targets(&mut reader, 2).unwrap()["targets"][0]["position"],
            41
        );
        assert_eq!(
            writer
                .0
                .execute(
                    "UPDATE script_directory SET contents=x'00' WHERE project_id='port' AND page=1",
                    []
                )
                .unwrap(),
            1
        );
        assert!(matches!(targets(&mut reader, 2), Err(Corrupt)));
    }

    #[test]
    fn relocated_paragraphs_share_one_reader_index_until_an_external_commit() {
        for size in [0, 300_000] {
            check_reader_index(size);
        }
    }

    fn check_reader_index(description_bytes: usize) {
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Store::open(dir.path().join("writing.db")).unwrap();
        let mut reader = writer.script_reader().unwrap().unwrap();
        let scenes: Vec<_> = (0..43).map(|i|json!({
            "id":format!("s{i}"),"title":"Dock","heading":"","notes":"","synopsis":"","status":"draft",
            "blocks":[{"id":format!("b{i}"),"kind":"action","speaker":"","text":"Wait."}],
            "choices":[{"id":format!("c{i}"),"target":"s0","label":"Return","condition":"","effect":""}]
        })).collect();
        writer.call("createPagedScript", json!({"project":{
            "id":"port","title":"Pilot","revision":0,"updatedAt":0,
            "characters":[{"id":"a","name":"Pilot","color":"#123456","description":"a".repeat(description_bytes)}],
            "scenes":scenes
        }})).unwrap();
        let request = |revision, line: &str| json!({"id":"port","revision":revision,"locate":"s0","locateBlock":line});
        let page = |reader: &mut Store, revision, line: &str| {
            reader.call("scriptPage", request(revision, line)).unwrap()
        };
        assert_eq!(page(&mut reader, 1, "b0")["located"], "s0");
        assert!(
            reader
                .1
                .directory
                .borrow()
                .as_ref()
                .unwrap()
                .lines
                .is_none()
        );
        assert_eq!(page(&mut reader, 1, "b42")["offset"], 40);
        let original = {
            let cache = reader.1.directory.borrow();
            let entry = cache.as_ref().unwrap();
            assert_eq!(entry.lines.as_ref().unwrap().len(), 86);
            entry.directory.clone()
        };
        assert_eq!(page(&mut reader, 1, "b41")["located"], "s41");
        assert_eq!(page(&mut reader, 1, "c41")["located"], "s0");
        assert_eq!(page(&mut reader, 1, "removed")["located"], "s0");
        assert!(Arc::ptr_eq(
            &original,
            &reader.1.directory.borrow().as_ref().unwrap().directory
        ));
        writer
            .call(
                "placeScriptScene",
                json!({"id":"port","revision":1,"before":true,
            "anchorId":"s0","change":{"move":"s42"}}),
            )
            .unwrap();
        assert!(matches!(
            reader.call("scriptPage", request(1, "b42")),
            Err(crate::Error::Conflict)
        ));
        let latest = page(&mut reader, 2, "b42");
        assert_eq!(latest["located"], "s42");
        assert_eq!(latest["offset"], 0);
        assert_eq!(latest["rows"][0]["id"], "s42");
        let cache = reader.1.directory.borrow();
        let entry = cache.as_ref().unwrap();
        assert!(!Arc::ptr_eq(&original, &entry.directory));
        assert_eq!(entry.lines.as_ref().unwrap()["b42"], 0);
        drop(cache);
        // Same head number and blob, but another connection changed backing data.
        writer
            .0
            .execute(
                "UPDATE script_manifest_parts SET contents=x'00' WHERE project_id='port'",
                [],
            )
            .unwrap();
        assert!(matches!(
            reader.call("scriptPage", request(2, "b42")),
            Err(Corrupt)
        ));
        assert!(reader.1.directory.borrow().is_none());
    }

    #[test]
    fn different_asset_tabs_share_one_verified_pass_until_the_database_changes() {
        use crate::storage::scenes::GROUP_DECODES;
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Store::open(dir.path().join("writing.db")).unwrap();
        let mut reader = writer.script_reader().unwrap().unwrap();
        let file = writer
            .call(
                "putAsset",
                json!({"mime":"audio/wav","base64":"UklGRgAAAABXQVZF"}),
            )
            .unwrap();
        let assets: Vec<_> = (0..24)
            .map(|i| {
                json!({
                    "id":format!("a{i}"),"name":format!("Take {i}"),"description":"",
                    "hash":file["hash"],"bytes":file["bytes"],"mime":file["mime"]
                })
            })
            .collect();
        let head = json!({"format":"plotema-script/1","sceneCount":48,
            "project":{"id":"port","title":"Pilot","revision":0,"updatedAt":0,
                "assets":assets,"scenes":[],"characters":[]}});
        let mut input = format!("{head}\n");
        for i in 0..48 {
            let scene = json!({"id":format!("s{i}"),"title":format!("Scene {i}"),"heading":"",
                "notes":"","synopsis":"","status":"draft","blocks":[],"choices":[],
                "assetIds":[format!("a{}",i%24)]});
            input.push_str(&format!("{scene}\n"));
        }
        writer.import_paged(input.as_bytes()).unwrap();
        let read = |db: &mut Store, n: usize| {
            db.call(
                "referenceRead",
                json!({"id":"port","kind":"asset","targetId":format!("a{n}")}),
            )
        };
        let before = GROUP_DECODES.get();
        let first = read(&mut reader, 0).unwrap();
        let once = GROUP_DECODES.get();
        assert_eq!(once - before, 48);
        for n in 1..24 {
            let result = read(&mut reader, n).unwrap();
            assert_eq!(
                result["context"]["labels"],
                json!([
                    {"kind":"scene","targetId":format!("s{n}"),"title":format!("Scene {n}")},
                    {"kind":"scene","targetId":format!("s{}",n+24),"title":format!("Scene {}",n+24)}
                ])
            );
        }
        // Exceed the small per-tab projection cache and reopen an evicted item.
        assert_eq!(read(&mut reader, 0).unwrap(), first);
        assert_eq!(GROUP_DECODES.get(), once);
        writer
            .0
            .execute(
                "UPDATE scene_versions SET content=x'00' WHERE project_id='port'",
                [],
            )
            .unwrap();
        assert!(matches!(read(&mut reader, 0), Err(Corrupt)));
    }

    #[test]
    fn reference_tabs_reuse_only_small_results_from_an_unchanged_revision() {
        use crate::storage::scenes::GROUP_DECODES;
        let dir = tempfile::tempdir().unwrap();
        let mut writer = Store::open(dir.path().join("writing.db")).unwrap();
        let mut reader = writer.script_reader().unwrap().unwrap();
        let head = json!({"format":"plotema-script/1","sceneCount":2,
            "project":{"id":"port","title":"Pilot","revision":0,"updatedAt":0,"scenes":[],
                "characters":[{"id":"a","name":"Pilot","color":"#123456","description":""}]}});
        let make = |id: &str, notes: &str| {
            json!({"id":id,"title":"Fog","heading":"","notes":notes,"synopsis":"",
            "status":"draft","blocks":[],"choices":[],"castIds":["a"]})
        };
        let first = make("a", "");
        let second = make("b", &"x".repeat(75_000));
        writer
            .import_paged(format!("{head}\n{first}\n{second}").as_bytes())
            .unwrap();
        let read = |db: &mut Store, kind: &str, target: &str| {
            db.call(
                "referenceRead",
                json!({"id":"port","kind":kind,"targetId":target}),
            )
        };
        let cast = read(&mut reader, "character", "a").unwrap();
        assert_eq!(cast["context"]["labels"].as_array().unwrap().len(), 2);
        let scene = read(&mut reader, "scene", "a").unwrap();
        assert_eq!(scene["record"]["title"], "Fog");
        let before = GROUP_DECODES.get();
        assert_eq!(cast, read(&mut reader, "character", "a").unwrap());
        assert_eq!(scene, read(&mut reader, "scene", "a").unwrap());
        assert_eq!(GROUP_DECODES.get(), before);
        for _ in 0..2 {
            let count = GROUP_DECODES.get();
            let large = read(&mut reader, "scene", "b").unwrap();
            assert_eq!(large["record"]["notes"].as_str().unwrap().len(), 75_000);
            assert!(GROUP_DECODES.get() > count);
        }
        writer
            .0
            .execute(
                "UPDATE scene_versions SET content=x'00' WHERE project_id='port'",
                [],
            )
            .unwrap();
        assert!(matches!(read(&mut reader, "character", "a"), Err(Corrupt)));
    }

    #[test]
    fn listing_defers_decoding_and_reads_share_only_an_unchanged_snapshot() {
        let mut store = Store::open(":memory:").unwrap();
        let head = json!({"format":"plotema-script/1","sceneCount":1,
            "project":{"id":"port","title":"Pilot","revision":0,"updatedAt":0,"scenes":[],
                "characters":[{"id":"a","name":"Pilot","color":"#123456",
                    "description":"a".repeat(300_000)}]}});
        let scene = json!({"id":"s","title":"Fog","heading":"","notes":"","synopsis":"",
            "status":"draft","blocks":[],"choices":[]});
        store
            .import_paged(format!("{head}\n{scene}").as_bytes())
            .unwrap();
        let request = json!({"id":"port","revision":1});
        store.call("scriptPage", request.clone()).unwrap();
        let dir = {
            let cache = store.1.directory.borrow();
            let hit = cache.as_ref().unwrap();
            assert!(hit.project.is_none());
            hit.directory.clone()
        };
        let read = |store: &mut Store| {
            store
                .call(
                    "scriptScene",
                    json!({"id":"port","revision":1,"position":0,"sceneId":"s"}),
                )
                .unwrap();
            let cache = store.1.directory.borrow();
            let hit = cache.as_ref().unwrap();
            assert!(Arc::ptr_eq(&dir, &hit.directory));
            hit.project.as_ref().unwrap().clone()
        };
        let first = read(&mut store);
        assert!(Arc::ptr_eq(&first, &read(&mut store)));
        // Same connection and unchanged revision, but a local write to a
        // backing page must invalidate even the directory-only fast path.
        store
            .0
            .execute(
                "UPDATE script_manifest_parts SET contents=x'00' WHERE length(contents)>8192",
                [],
            )
            .unwrap();
        assert!(matches!(store.call("scriptPage", request), Err(Corrupt)));
        assert!(store.1.directory.borrow().is_none());
    }
}
