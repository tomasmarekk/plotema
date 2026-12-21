//! A workload can compare a paged head to a full checkpoint, or the reverse.
//! Historical positions must come from their own immutable manifest.
use super::{Manifest, paged, reading};
use crate::{
    Error::{Conflict, Corrupt},
    Result, Store,
    model::{Project, Scene, valid_id},
    storage::incremental::Stamp,
    workload::{Index, Request},
};
use std::collections::HashMap;

pub(crate) struct Source {
    pub(crate) project: Project,
    manifest: Option<Manifest>,
}
impl Source {
    pub(super) fn load(db: &Store, id: &str, revision: i64, bytes: &[u8]) -> Result<Self> {
        if !paged::is_paged(bytes) {
            return Ok(Self {
                project: db.snapshot(id, Some(revision), true)?,
                manifest: None,
            });
        }
        let manifest = Manifest::open(&db.0, id, bytes)?.ok_or(Corrupt)?;
        let project = reading::decode_header(id, revision, &manifest)?;
        Ok(Self {
            project,
            manifest: Some(manifest),
        })
    }
    pub(crate) fn visit(
        &self,
        db: &Store,
        mut inspect: impl FnMut(usize, &Scene) -> Result<()>,
    ) -> Result<()> {
        if let Some(manifest) = &self.manifest {
            let mut position = 0;
            manifest.visit(&db.0, &self.project.id, &mut HashMap::new(), |_, bytes| {
                let scene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
                inspect(position, &scene)?;
                position += 1;
                Ok(false)
            })?;
        } else {
            for (position, scene) in self.project.scenes.iter().enumerate() {
                inspect(position, scene)?;
            }
        }
        Ok(())
    }
    pub(crate) fn scene<'a>(
        &'a self,
        db: &Store,
        position: usize,
        loaded: &'a mut Option<(usize, Scene)>,
    ) -> Result<&'a Scene> {
        if let Some(manifest) = &self.manifest {
            if loaded.as_ref().is_none_or(|(n, _)| *n != position) {
                *loaded = Some((
                    position,
                    db.read_member_at(&self.project.id, manifest, position, 0)?,
                ));
            }
            return Ok(&loaded.as_ref().ok_or(Corrupt)?.1);
        }
        self.project.scenes.get(position).ok_or(Corrupt)
    }
}

pub(in crate::storage) struct Cache {
    stamp: Stamp,
    request: Request,
    index: Index,
}

impl Store {
    // Retain one report across table, search, export and detail requests. Each
    // invocation has already checked membership and must still match the head.
    pub(crate) fn with_workload<T>(
        &self,
        request: Request,
        read: impl FnOnce(&Index) -> Result<T>,
    ) -> Result<T> {
        let id = &request.id;
        valid_id(id)?;
        let (version, bytes) = self.revision_bytes(id, None, true)?;
        if version != request.revision {
            return Err(Conflict);
        }
        let stamp = Stamp::read(self, &bytes)?;
        let mut slot = self.1.workload.borrow_mut();
        if let Some(entry) = slot.as_ref()
            && entry.stamp == stamp
            && entry.request == request
        {
            return read(&entry.index);
        }
        *slot = None;
        let head = Source::load(self, id, version, &bytes)?;
        let prior = if let Some(rev) = request.baseline.filter(|r| *r != version) {
            let (_, base) = self.revision_bytes(id, Some(rev), true)?;
            Some(Source::load(self, id, rev, &base)?)
        } else {
            None
        };
        let index = Index::build(self, &request, head, prior)?;
        *slot = Some(Cache {
            request,
            stamp,
            index,
        });
        read(&slot.as_ref().ok_or(Corrupt)?.index)
    }
}
