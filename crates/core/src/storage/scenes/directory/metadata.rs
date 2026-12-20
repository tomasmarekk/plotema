//! Store revisions that change only the project header. Reuse all authenticated
//! scene versions and update the same validated snapshot used by paged edits.
use super::{Directory, library, paged};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store, line_history,
    model::{Project, valid_id},
    storage::{Commit, SavedHead},
};
use std::sync::Arc;

pub(super) struct MetadataChange {
    pub head: SavedHead,
    pub directory: Directory,
    pub previous: Project,
    pub data: Vec<u8>,
    pub next: Project,
}

impl Store {
    // Cast, assets and script text have specialized paged searches. The
    // other reference targets live in the header, including nested beats,
    // turns, objective stages and outline groups. Never send their bodies.
    pub(crate) fn script_reference_page(
        &self,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value> {
        use super::{PAGE, roster::Search};
        use crate::references::{Kind, visit};
        use serde_json::json;
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Page {
            id: String,
            revision: i64,
            query: String,
            offset: usize,
        }
        let Page {
            id,
            revision,
            query,
            offset,
        } = crate::parse(payload)?;
        let search = Search::new(&query, offset)?;
        let (_, _, project) = self.read_script_metadata(&id, revision)?;
        let mut rows = Vec::new();
        let mut matches = 0;
        visit(&project, |kind, target, title| {
            if matches!(
                kind,
                Kind::Asset | Kind::Character | Kind::Scene | Kind::Block | Kind::Choice
            ) || !search.matches_title(target, title)
            {
                return;
            }
            if matches >= offset && rows.len() < PAGE {
                let name = if title.trim().is_empty() {
                    target
                } else {
                    title.trim()
                };
                let title: String = name.chars().take(256).collect();
                rows.push(json!({"kind":kind, "targetId":target,"title":title}));
            }
            matches += 1;
        });
        Ok(
            json!({"revision":revision,"offset":offset,"matches":matches,"pageSize":PAGE,"rows":rows}),
        )
    }

    // Fetch the catalog independently of scenes. No embedded bytes, private
    // studio takes, or local paths belong in the inventory.
    pub(crate) fn script_media_page(
        &self,
        payload: serde_json::Value,
    ) -> Result<serde_json::Value> {
        #[derive(serde::Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Page {
            id: String,
            revision: i64,
            offset: usize,
            #[serde(default, rename = "withCues")]
            with_cues: bool,
        }
        let Page {
            id,
            revision,
            offset,
            with_cues,
        } = crate::parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let assets = project.assets.as_deref().unwrap_or_default();
        let tail = assets.get(offset..).ok_or(Invalid("Invalid media page"))?;
        let mut rows: Vec<_> = tail
            .iter()
            .take(256)
            .map(|a| {
                serde_json::json!({
                    "id":a.id,"name":a.name,"mime":a.mime,"bytes":a.bytes,"hash":a.hash
                })
            })
            .collect();
        if with_cues && tail.iter().take(256).any(|a| a.mime.starts_with("audio/")) {
            self.with_project_media(&directory, &project, |index| {
                for (row, asset) in rows.iter_mut().zip(tail) {
                    if let Some(cue) = index.first_cue(&asset.id) {
                        row["cue"] = cue;
                    }
                }
                Ok(())
            })?;
        }
        Ok(serde_json::json!({"total":assets.len(),"rows":rows}))
    }

    // A workbook or library transfer may cross either storage transition. An old paged
    // revision no longer owns the directory, but its manifest is immutable.
    pub(crate) fn library_snapshot(&self, id: &str, revision: Option<i64>) -> Result<Project> {
        let (rev, blob) = self.revision_bytes(id, revision, true)?;
        if !paged::is_paged(&blob) {
            return self.snapshot(id, Some(rev), true);
        }
        let manifest = super::Manifest::open(&self.0, id, &blob)?
            .filter(|m| m.paged)
            .ok_or(Corrupt)?;
        super::reading::decode_header(id, rev, &manifest)
    }

    fn metadata_head(&self, id: &str, revision: i64) -> Result<SavedHead> {
        valid_id(id)?;
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Expected a paged script"));
        }
        Ok(head)
    }

    pub(super) fn read_script_metadata(
        &self,
        id: &str,
        revision: i64,
    ) -> Result<(SavedHead, Arc<Directory>, Arc<Project>)> {
        let head = self.metadata_head(id, revision)?;
        let directory = self.read_directory(id, revision, &head.blob)?;
        let project = self.read_header(id, revision, &directory)?;
        if project.updated_at != head.updated_at {
            return Err(Corrupt);
        }
        Ok((head, directory, project))
    }

    pub(super) fn script_metadata(
        &self,
        id: &str,
        revision: i64,
    ) -> Result<(SavedHead, Directory, Project, Vec<u8>)> {
        let head = self.metadata_head(id, revision)?;
        let (directory, project, data) = library::metadata(&self.0, id, revision, &head)?;
        Ok((head, directory, project, data))
    }

    pub(super) fn publish_metadata_change(
        &self,
        change: MetadataChange,
        caller: Caller<'_>,
        renamed: Option<String>,
    ) -> Result<Project> {
        let MetadataChange {
            head,
            directory,
            previous,
            data,
            mut next,
        } = change;
        let id = &previous.id;
        let mut verified = self.verified_paged(id, previous.revision, &head)?;
        let cast = next.characters.iter().map(|c| c.id.as_str()).collect();
        let scenes = verified.positions.keys().map(String::as_str).collect();
        next.validate_relationships(&cast, &scenes)?;
        next.validate_character_arcs(
            &cast,
            &scenes,
            &next
                .storylines
                .iter()
                .flatten()
                .map(|s| s.id.as_str())
                .collect(),
        )?;
        self.require_media(&next, caller)?;
        if next.encoded()? == data {
            return Ok(next);
        }
        self.advance(&mut next)?;
        let encoded = next.encoded()?;
        let Directory::Shared {
            manifest, header, ..
        } = directory
        else {
            return Err(Corrupt);
        };
        let db = &self.0;
        let blob = library::rebind(db, id, &encoded, &manifest, &header)?;
        self.publish_head(&next, Commit::Save)?;
        self.record_revision(&next, Some(&previous), Commit::Save, caller, &blob)?;
        if let Some(key) = renamed {
            let affected = verified
                .cast
                .appearances(&key)
                .flat_map(|(_, credit)| credit.ids.iter().map(|line| line.as_ref()));
            line_history::renamed(db, &next, affected)?;
        }
        verified.ordered(self, &blob, &next, data.len(), encoded.len(), 0)?;
        Ok(next)
    }
}
