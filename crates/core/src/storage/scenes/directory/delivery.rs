//! Reconstruct the selected runtime input from an authenticated, immutable
//! revision. The validation projection must never become exported content.
use super::{Manifest, paged};
use crate::{
    Error::{Conflict, Corrupt},
    Result, Store,
    model::valid_id,
    runtime::{Options, Prepared},
};
use std::sync::Arc;

impl Store {
    pub(crate) fn saved_runtime(
        &self,
        id: &str,
        revision: i64,
        options: &Options,
        historical: bool,
    ) -> Result<Arc<Prepared>> {
        valid_id(id)?;
        let (version, blob) = self.revision_bytes(id, historical.then_some(revision), true)?;
        if version != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            let source = self.snapshot(id, Some(version), true)?;
            return Prepared::new(&source, options).map(Arc::new);
        }

        // A past revision has no live directory. Never overwrite the active
        // player's cache while comparing an update against a historical build.
        let current = if historical {
            None
        } else {
            let directory = self.read_directory(id, version, &blob)?;
            if let Some(hit) = self
                .1
                .directory
                .borrow()
                .as_ref()
                .filter(|entry| Arc::ptr_eq(&entry.directory, &directory))
                .and_then(|entry| entry.runtime.as_ref())
                .filter(|prepared| &prepared.options == options)
            {
                return Ok(hit.clone());
            }
            Some(directory)
        };
        let checked = if historical {
            paged::verify_contents(&self.0, id, version, &blob, |_| Ok(()))?
        } else {
            paged::verify(&self.0, id, version, &blob, |_| Ok(()))?
        };
        let mut input = checked.project;
        let scope = options.delivery_scope(&input)?;
        let manifest = Manifest::open(&self.0, id, &blob)?
            .filter(|m| m.paged)
            .ok_or(Corrupt)?;
        let mut remaining = plotema_runtime::MAX_BYTES;
        for (position, (scene, included)) in input.scenes.iter_mut().zip(scope).enumerate() {
            if !included {
                scene.blocks.clear();
                continue;
            }
            let mut original = self.read_member_at(id, &manifest, position, 0)?;
            if original.id != scene.id {
                return Err(Corrupt);
            }
            options.select_translations(&mut original, &mut remaining)?;
            *scene = original;
        }
        let prepared = Arc::new(Prepared::new(&input, options)?);
        if let Some(directory) = current
            && let Some(cache) = self
                .1
                .directory
                .borrow_mut()
                .as_mut()
                .filter(|entry| Arc::ptr_eq(&entry.directory, &directory))
        {
            cache.runtime = Some(prepared.clone());
        }
        Ok(prepared)
    }
}
