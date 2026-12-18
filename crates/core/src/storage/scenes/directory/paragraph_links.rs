//! Paragraph placements are part of the project header. A cut can unplace
//! a record, never remove it. Only a verified source supplies a placement
//! when the writer undoes a saved cut.
use super::{Manifest, paged, reading::decode_header};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    bible::{AnchorKind, BeatAnchor},
    model::{PAGED_LINES, Project, valid_id},
    parse,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Query {
    id: String,
    revision: i64,
    block_ids: Vec<String>,
}

impl Store {
    pub(crate) fn script_cut_impact(&self, payload: Value) -> Result<Value> {
        let Query {
            id,
            revision,
            block_ids,
        } = parse(payload)?;
        valid_id(&id)?;
        if revision < 1 || block_ids.is_empty() || block_ids.len() > PAGED_LINES {
            return Err(Invalid("Expected paragraphs from a script revision"));
        }
        let mut ids = HashSet::new();
        for block in block_ids {
            valid_id(&block)?;
            if !ids.insert(block) {
                return Err(Invalid("Duplicate paragraph in cut"));
            }
        }
        // Read the same immutable header as the draft. The write transaction
        // independently checks every ID and reconciles the base revision.
        let (_, blob) = self.revision_bytes(&id, Some(revision), true)?;
        let project = if paged::is_paged(&blob) {
            let manifest = Manifest::open(&self.0, &id, &blob)?.ok_or(Corrupt)?;
            decode_header(&id, revision, &manifest)?
        } else {
            self.snapshot(&id, Some(revision), true)?
        };
        let hit = |id: Option<&str>| id.is_some_and(|id| ids.contains(id));
        let beats: Vec<_> = project
            .storylines
            .iter()
            .flatten()
            .flat_map(|s| &s.beats)
            .filter(|b| hit(b.anchored(AnchorKind::Line)))
            .collect();
        let knowledge = project
            .facts
            .iter()
            .flatten()
            .flat_map(|f| &f.events)
            .filter(|e| hit(e.block_id.as_deref()))
            .count();
        let tracks = project
            .world_tracks
            .iter()
            .flatten()
            .flat_map(|t| &t.events)
            .filter(|e| hit(e.block_id.as_deref()))
            .count();
        Ok(
            json!({"beats":beats.len(),"titles":beats.iter().take(8).map(|b| &b.title).collect::<Vec<_>>(),
            "knowledge":knowledge,"tracks":tracks}),
        )
    }
}

#[derive(Default)]
pub(in crate::storage) struct Links {
    pub(super) detach: HashSet<String>,
    // Key by record contents as well as identity. Do not silently place
    // an event another editor has revised or relocated since the cut.
    restore: HashMap<[u8; 32], (String, String)>,
}

fn key(kind: &str, owner: &str, record: &impl Serialize) -> Result<[u8; 32]> {
    let bytes = serde_json::to_vec(&(kind, owner, record)).map_err(|_| Corrupt)?;
    Ok(Sha256::digest(bytes).into())
}

impl Links {
    // Drop the exact fields a cut removes before matching on undo.
    pub(super) fn remember(
        &mut self,
        mut project: Project,
        scene: &str,
        ids: &HashSet<&str>,
    ) -> Result<()> {
        let mut remember = |key, block: String| {
            if self
                .restore
                .insert(key, (scene.to_owned(), block))
                .is_some()
            {
                return Err(Invalid("Conflicting paragraph placements"));
            }
            Ok(())
        };
        for story in project.storylines.iter_mut().flatten() {
            for b in &mut story.beats {
                if b.scene_id.as_deref() == Some(scene)
                    && b.anchored(AnchorKind::Line)
                        .is_some_and(|id| ids.contains(id))
                {
                    b.scene_id = None;
                    let anchor = b.anchor.take().ok_or(Corrupt)?;
                    remember(key("beat", &story.id, b)?, anchor.id)?;
                }
            }
        }
        for f in project.facts.iter_mut().flatten() {
            for e in &mut f.events {
                if let Some(id) = e.block_id.take().filter(|id| ids.contains(id.as_str())) {
                    remember(key("fact", &f.id, e)?, id)?;
                }
            }
        }
        for t in project.world_tracks.iter_mut().flatten() {
            for e in &mut t.events {
                if let Some(id) = e.block_id.take().filter(|id| ids.contains(id.as_str())) {
                    remember(key("track", &t.id, e)?, id)?;
                }
            }
        }
        Ok(())
    }

    pub(in crate::storage) fn apply(&self, next: &mut Project) -> Result<()> {
        if self.detach.is_empty() && self.restore.is_empty() {
            return Ok(());
        }
        let restoring = !self.restore.is_empty();
        for story in next.storylines.iter_mut().flatten() {
            for beat in &mut story.beats {
                if beat
                    .anchored(AnchorKind::Line)
                    .is_some_and(|id| self.detach.contains(id))
                {
                    beat.anchor = None;
                    beat.scene_id = None;
                } else if restoring
                    && beat.scene_id.is_none()
                    && beat.anchor.is_none()
                    && let Some((scene, id)) = self.restore.get(&key("beat", &story.id, beat)?)
                {
                    beat.scene_id = Some(scene.clone());
                    beat.anchor = Some(BeatAnchor {
                        kind: AnchorKind::Line,
                        id: id.clone(),
                    });
                }
            }
        }
        let cut = |id: &Option<String>| id.as_ref().is_some_and(|id| self.detach.contains(id));
        for f in next.facts.iter_mut().flatten() {
            for e in &mut f.events {
                if cut(&e.block_id) {
                    e.block_id = None;
                } else if restoring && e.block_id.is_none() {
                    e.block_id = self
                        .restore
                        .get(&key("fact", &f.id, e)?)
                        .map(|(_, id)| id.clone());
                }
            }
        }
        for t in next.world_tracks.iter_mut().flatten() {
            for e in &mut t.events {
                if cut(&e.block_id) {
                    e.block_id = None;
                } else if restoring && e.block_id.is_none() {
                    e.block_id = self
                        .restore
                        .get(&key("track", &t.id, e)?)
                        .map(|(_, id)| id.clone());
                }
            }
        }
        Ok(())
    }
}
