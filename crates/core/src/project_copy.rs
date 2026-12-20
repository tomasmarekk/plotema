//! Shared cross-project reads, writes and verified media remapping. The caller
//! has already checked access to both active projects inside this transaction.
use crate::{
    Caller,
    Error::{Conflict, CorruptMedia, Invalid},
    Result, Store,
    assets::{self, Asset},
    model::{MAX_BYTES, Project},
    storage::Commit,
};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

const MAX_MEDIA_BYTES: usize = 128 * 1024 * 1024;

pub(super) fn key(name: &str) -> String {
    name.trim().nfc().collect::<String>().to_lowercase()
}

impl Store {
    pub(super) fn copy_head(&self, id: &str, revision: i64) -> Result<Project> {
        let project = self.library_snapshot(id, None)?;
        if project.revision != revision {
            return Err(Conflict);
        }
        Ok(project)
    }

    pub(super) fn copy_projects(
        &self,
        id: &str,
        revision: i64,
        source_id: &str,
        source_revision: i64,
        paged: bool,
    ) -> Result<(Project, Project)> {
        if id == source_id {
            return Err(Invalid("Select a different source project"));
        }
        let project = self.copy_head(id, revision)?;
        // A Full project always contains at least one scene. Only a paged
        // header has an empty list. Never return one to a Full save path.
        if project.scenes.is_empty() != paged {
            return Err(Conflict);
        }
        Ok((project, self.copy_head(source_id, source_revision)?))
    }

    pub(super) fn finish_copy(
        &self,
        project: Project,
        before: Vec<u8>,
        action: &str,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if project.encoded()? == before {
            return Err(Invalid("No changes selected"));
        }
        if project.scenes.is_empty() {
            return self.finish_script_copy(project, action, caller);
        }
        project.validate()?;
        let apply = matches!(action, "castCopyApply" | "worldCopyApply");
        if apply {
            self.write(project, Commit::Save, caller)
        } else {
            assets::require_files(&self.0, project.assets.as_deref().unwrap_or_default())?;
            Ok(json!(project))
        }
    }
}

type AssetKey<'a> = (&'a str, &'a str, &'a str, &'a str, usize);

fn metadata(asset: &Asset) -> AssetKey<'_> {
    (
        &asset.hash,
        &asset.name,
        &asset.description,
        &asset.mime,
        asset.bytes,
    )
}

// Different captions on the same bytes are distinct library items. Use one
// destination ID for identical items, without changing any existing references.
pub(super) struct Media<'a> {
    store: &'a Store,
    source: HashMap<&'a str, &'a Asset>,
    library: HashMap<AssetKey<'a>, String>,
    canonical: HashMap<&'a str, String>,
    originals: HashMap<&'a str, (&'a str, usize)>,
    bytes: usize,
    attachment_budget: usize,
    mapped: HashMap<&'a str, String>,
    added: Vec<Asset>,
}

impl<'a> Media<'a> {
    pub(super) fn new(store: &'a Store, source: &'a Project, target: &'a [Asset]) -> Self {
        let mut library = HashMap::new();
        let mut canonical = HashMap::new();
        for asset in target {
            let id = library
                .entry(metadata(asset))
                .or_insert_with(|| asset.id.clone());
            canonical.insert(asset.id.as_str(), id.clone());
        }
        Self {
            store,
            source: source
                .assets
                .iter()
                .flatten()
                .map(|a| (a.id.as_str(), a))
                .collect(),
            library,
            canonical,
            originals: HashMap::new(),
            bytes: 0,
            attachment_budget: MAX_BYTES,
            mapped: HashMap::new(),
            added: Vec::new(),
        }
    }

    fn copy(&mut self, id: &str) -> Result<String> {
        if let Some(local) = self.mapped.get(id) {
            return Ok(local.clone());
        }
        let &asset = self.source.get(id).ok_or(Invalid("Unknown source asset"))?;
        // Bound total work before reading any blobs, charging each hash once
        // even if it is selected under multiple names or on multiple profiles.
        let expected = (asset.mime.as_str(), asset.bytes);
        match self.originals.insert(&asset.hash, expected) {
            None => {
                self.bytes += asset.bytes;
                if self.bytes > MAX_MEDIA_BYTES {
                    return Err(Invalid("Selected media exceeds 128 MiB"));
                }
            }
            Some(prior) if prior != expected => return Err(CorruptMedia),
            Some(_) => {}
        }
        let local = self.library.entry(metadata(asset)).or_insert_with(|| {
            let mut item = asset.clone();
            item.id = Uuid::new_v4().to_string();
            let id = item.id.clone();
            self.added.push(item);
            id
        });
        self.mapped.insert(&asset.id, local.clone());
        Ok(local.clone())
    }

    // Do not redirect an existing reference to an equivalent library item.
    pub(super) fn image(&mut self, source: &str, local: &mut Option<String>) -> Result<()> {
        let id = self.copy(source)?;
        if local.as_deref().and_then(|id| self.canonical.get(id)) != Some(&id) {
            *local = Some(id);
        }
        Ok(())
    }

    pub(super) fn attach(
        &mut self,
        available: &[String],
        selected: &[String],
        local: &mut Vec<String>,
    ) -> Result<()> {
        if selected.is_empty() {
            return Ok(());
        }
        let mut available: HashSet<_> = available.iter().collect();
        let mut seen: HashSet<_> = local
            .iter()
            .map(|id| self.canonical[id.as_str()].clone())
            .collect();
        for id in selected {
            if !available.remove(id) {
                return Err(Invalid("Select distinct attachments from this record"));
            }
            let id = self.copy(id)?;
            if seen.insert(id.clone()) {
                // Many short source IDs can expand to full UUIDs on transfer.
                self.attachment_budget = self
                    .attachment_budget
                    .checked_sub(id.len() + 2)
                    .ok_or(Invalid("Project exceeds 8 MiB"))?;
                local.push(id);
            }
        }
        Ok(())
    }

    // A cover must also be an attachment. Prefer an equivalent attached
    // item when the destination library already contains duplicates.
    pub(super) fn cover(
        &mut self,
        source: &str,
        local: &mut Option<String>,
        attachments: &mut Vec<String>,
    ) -> Result<()> {
        self.image(source, local)?;
        let id = local.as_ref().expect("assigned image");
        if !attachments.contains(id) {
            if let Some(attached) = attachments
                .iter()
                .find(|other| self.canonical.get(other.as_str()) == Some(id))
            {
                *local = Some(attached.clone());
            } else {
                attachments.push(id.clone());
            }
        }
        Ok(())
    }

    pub(super) fn finish(self) -> Result<Vec<Asset>> {
        // Recheck the originals on apply. No uploader receipts are created.
        for (hash, expected) in self.originals {
            let (mime, data) = self.store.verified_media(hash)?;
            if (mime.as_str(), data.len()) != expected {
                return Err(CorruptMedia);
            }
        }
        Ok(self.added)
    }
}
