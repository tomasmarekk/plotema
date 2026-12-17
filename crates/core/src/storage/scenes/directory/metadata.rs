//! Store revisions that change only the project header. Reuse all authenticated
//! scene versions and update the same validated snapshot used by paged edits.
use super::{Directory, library};
use crate::{
    Caller,
    Error::{Corrupt, NotFound},
    Result, Store, line_history,
    model::{Project, valid_id},
    storage::{Commit, SavedHead},
};

pub(super) struct MetadataChange {
    pub head: SavedHead,
    pub directory: Directory,
    pub previous: Project,
    pub data: Vec<u8>,
    pub next: Project,
}

impl Store {
    pub(super) fn script_metadata(
        &self,
        id: &str,
        revision: i64,
    ) -> Result<(SavedHead, Directory, Project, Vec<u8>)> {
        valid_id(id)?;
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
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
