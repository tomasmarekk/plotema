//! Commit selected take links or voice decisions in a single revision.
//! A recording view omits most of the script. Apply only the fields owned by
//! the recording desk to each complete stored scene, one scene at a time.
use super::{Directory, Key, SceneRequest, library, paged};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{Block, Kind, Project, VoiceTrack, check_id},
    packet::Plan,
    project_media,
    storage::{
        Commit,
        scenes::{INSERT, LOOKUP, put_group},
    },
};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::HashSet;

fn track<'a>(block: &'a Block, locale: &str) -> Option<&'a VoiceTrack> {
    block.meta.as_ref()?.voice_tracks.as_ref()?.get(locale)
}

impl Store {
    pub(crate) fn edit_recording(
        &self,
        id: &str,
        revision: i64,
        plan: &Plan,
        mode: Commit,
        caller: Caller<'_>,
        edit: impl FnOnce(&mut Project, &[usize]) -> Result<()>,
    ) -> Result<Value> {
        let head = self.load_head(id, revision, mode)?.ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            let mut project = self.snapshot(id, Some(revision), true)?;
            edit(&mut project, &[])?;
            project.validate()?;
            if matches!(caller, Caller::Managed(_)) {
                project_media::record(&self.0, &project)?;
            }
            return self.write(project, mode, caller);
        }
        let db = &self.0;
        let mut verified = self.verified_paged(id, revision, &head)?;
        let (directory, mut before, metadata) = library::metadata(db, id, revision, &head)?;
        let Directory::Shared {
            mut manifest,
            header,
            ..
        } = directory
        else {
            return Err(Corrupt);
        };
        let (mut after, positions, ordinals) = self.recording_plan(id, revision, plan)?;
        let locale = plan.locale.to_ascii_lowercase();
        let changed_recording = |a: &Block, b: &Block| {
            if locale.is_empty() {
                a.timing != b.timing || a.recording_voice("") != b.recording_voice("")
            } else {
                track(a, &locale) != track(b, &locale)
            }
        };
        before.scenes = after.scenes.clone();
        edit(&mut after, &positions)?;

        // The edit may only append cleaned WAVs produced by this store. No
        // caller-supplied asset IDs, metadata or hashes are accepted.
        let mut ids = HashSet::new();
        let mut audio = HashSet::new();
        for asset in after.assets.iter().flatten() {
            check_id(&mut ids, &asset.id)?;
            asset.validate()?;
            if asset.mime.starts_with("audio/") {
                audio.insert(asset.id.as_str());
            }
        }
        let mut bytes = (metadata.len(), 0);
        let mut sources = (0, 0);
        let mut changed = false;
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let mut insert = db.prepare_cached(INSERT)?;
        for (i, &position) in positions.iter().enumerate() {
            let old = before.scenes.get(i).ok_or(Corrupt)?;
            let next = after.scenes.get(i).ok_or(Corrupt)?;
            let indexes = ordinals.get(i).ok_or(Corrupt)?;
            if old.id != next.id
                || old.blocks.len() != next.blocks.len()
                || next.blocks.len() != indexes.len()
                || verified.positions.get(&old.id) != Some(&position)
            {
                return Err(Corrupt);
            }
            let mut edits = old
                .blocks
                .iter()
                .zip(&next.blocks)
                .zip(indexes)
                .filter(|((a, b), _)| changed_recording(a, b))
                .peekable();
            if edits.peek().is_none() {
                continue;
            }
            self.check_scene_writer(id, &old.id, caller)?;
            let req = SceneRequest {
                id: id.to_owned(),
                revision,
                position,
                scene_id: old.id.clone(),
            };
            let mut scene = self.read_member(&req, &manifest, position, 0)?;
            bytes.0 += serde_json::to_vec(&scene).map_err(|_| Corrupt)?.len();
            sources.0 += paged::source_size(&scene)?;
            for ((a, b), &index) in edits {
                let line = scene.blocks.get_mut(index).ok_or(Corrupt)?;
                if line.kind != Kind::Dialogue
                    || line.id != a.id
                    || a.id != b.id
                    || changed_recording(line, a)
                {
                    return Err(Corrupt);
                }
                if locale.is_empty() {
                    if a.timing != b.timing {
                        line.timing = Some(b.timing.clone().ok_or(Corrupt)?);
                    }
                    if a.recording_voice("") != b.recording_voice("") {
                        let decision = b.recording_voice("").ok_or(Corrupt)?;
                        line.meta.get_or_insert_default().voice = Some(decision);
                    }
                } else {
                    // Only the issued locale was loaded into the projection.
                    // Check the limit on the complete, stored line.
                    *line.voice_track_mut(&locale) = track(b, &locale).ok_or(Corrupt)?.clone();
                }
                line.validate_audio(&audio)?;
            }
            let data = serde_json::to_vec(&scene).map_err(|_| Corrupt)?;
            if data.len() > paged::SCENE {
                return Err(Invalid("A scene exceeds 4 MiB"));
            }
            sources.1 += paged::source_size(&scene)?;
            bytes.1 += data.len();
            let key: Key = Sha256::digest(&data).into();
            put_group(&mut lookup, &mut insert, id, &key, &data)?;
            let start = 8 + position * 32;
            manifest
                .bytes
                .get_mut(start..start + 32)
                .ok_or(Corrupt)?
                .copy_from_slice(&key);
            changed = true;
        }
        if changed {
            if matches!(caller, Caller::Managed(_)) {
                project_media::record(db, &after)?;
            }
            self.require_media(&after, caller)?;
            self.advance(&mut after)?;
            // Scene IDs, order, counts and headings have not changed. Keep
            // the directory pages and bind their header to the new manifest.
            let scenes = std::mem::take(&mut after.scenes);
            let encoded = after.encoded()?;
            after.scenes = scenes;
            bytes.1 += encoded.len();
            let blob = library::rebind(db, id, &encoded, &manifest, &header)?;
            self.publish_head(&after, mode)?;
            self.record_revision(&after, Some(&before), mode, caller, &blob)?;
            verified.recorded(self, &blob, after.revision, bytes, sources)?;
        }
        Self::recording_view(&after, &positions, &ordinals, None)
    }
}
