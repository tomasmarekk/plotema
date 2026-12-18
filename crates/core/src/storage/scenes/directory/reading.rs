//! Cache one authenticated directory for repeated reads in the same workspace.
//! Access checks and the head lookup still run for each call. The transaction
//! stamp covers other connections as well as local writes and root changes.
use super::{Directory, Manifest};
use crate::{
    Error::Corrupt,
    Result, Store,
    model::Project,
    storage::{decode, incremental::Stamp, scenes::parts},
};
use std::sync::Arc;

pub(in crate::storage) struct Cached {
    id: String,
    revision: i64,
    stamp: Stamp,
    directory: Arc<Directory>,
    project: Option<Arc<Project>>,
    media: Option<super::media::Index>,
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
        if !parts::is_chunked(blob) {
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
        *cache = None;
        let directory = Arc::new(Directory::open(&self.0, id, revision, blob)?);
        *cache = Some(Cached {
            id: id.to_owned(),
            revision,
            stamp,
            directory: directory.clone(),
            project: None,
            media: None,
        });
        Ok(directory)
    }

    // Cache only on the exact directory authenticated for this transaction.
    pub(super) fn with_media_index<T>(
        &self,
        directory: &Arc<Directory>,
        read: impl FnOnce(&mut Option<super::media::Index>) -> Result<T>,
    ) -> Result<T> {
        let mut cache = self.1.directory.borrow_mut();
        if let Some(entry) = cache
            .as_mut()
            .filter(|c| Arc::ptr_eq(&c.directory, directory))
        {
            return read(&mut entry.media);
        }
        read(&mut None)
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
