//! A recording can span scenes far apart in the script. Keep the source
//! numbering and immediate context of the requested reads at a single
//! revision. This projection is never used as input to a project write.
use super::{Manifest, SceneRequest, paged, reading};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{MAX_BYTES, Project, check_locale, valid_id},
    packet::{self, Plan},
};
use serde_json::{Value, json};
use std::collections::HashSet;

pub(super) type Selection = (Project, Vec<usize>, Vec<Vec<usize>>);

impl Store {
    pub(crate) fn recording_queue(
        &self,
        id: &str,
        revision: i64,
        selection: &crate::recording::Queue,
    ) -> Result<Value> {
        valid_id(&selection.speaker)?;
        if let Some(scene) = &selection.scene_id {
            valid_id(scene)?;
        }
        if !selection.locale.is_empty() {
            check_locale(&selection.locale)?;
        }
        if selection.query.chars().count() > 160
            || selection.offset >= crate::model::PAGED_LINES
            || !(1..=packet::MAX_READS).contains(&selection.limit)
        {
            return Err(Invalid("Invalid recording range or query"));
        }
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        let manifest = Manifest::open(&self.0, id, &blob)?
            .filter(|m| m.paged)
            .ok_or(Invalid("Expected a paged script"))?;
        self.1
            .text
            .borrow_mut()
            .recording_queue(self, &manifest, id, revision, selection)
    }

    pub(crate) fn recording_script(
        &self,
        id: &str,
        revision: i64,
        plan: &Plan,
    ) -> Result<(Project, Vec<usize>)> {
        let (project, positions, _) = self.recording_plan(id, revision, plan)?;
        Ok((project, positions))
    }

    pub(super) fn recording_plan(&self, id: &str, revision: i64, plan: &Plan) -> Result<Selection> {
        packet::check_plan(plan)?;
        let ids = plan
            .reads
            .iter()
            .flat_map(|r| [r.line_id.as_str(), r.cue_id.as_str()])
            .filter(|id| !id.is_empty())
            .collect();
        self.recording_selection(id, revision, ids, &plan.locale, false)
    }

    pub(crate) fn recording_source(
        &self,
        id: &str,
        revision: i64,
        lines: &[String],
        locale: &str,
        speaker: Option<&str>,
    ) -> Result<Value> {
        if lines.len() > packet::MAX_READS * 2 {
            return Err(Invalid("Select up to 2,000 reads and their cues"));
        }
        for key in lines {
            valid_id(key)?;
        }
        if let Some(key) = speaker {
            valid_id(key)?;
        }
        if !locale.is_empty() {
            check_locale(locale)?;
        }
        let ids = lines.iter().map(String::as_str).collect();
        let (project, positions, ordinals) =
            self.recording_selection(id, revision, ids, locale, true)?;
        Self::recording_view(&project, &positions, &ordinals, speaker)
    }

    pub(super) fn recording_view(
        project: &Project,
        positions: &[usize],
        ordinals: &[Vec<usize>],
        speaker: Option<&str>,
    ) -> Result<Value> {
        let mut clips = HashSet::new();
        let mut cast = HashSet::new();
        cast.extend(speaker);
        for b in project.scenes.iter().flat_map(|scene| &scene.blocks) {
            clips.extend(b.audio_ids());
            cast.insert(&b.speaker);
            cast.extend(b.meta.as_ref().and_then(|m| m.listener.as_deref()));
        }
        let characters: Vec<_> = project.characters.iter().filter(|c| cast.contains(c.id.as_str()))
            .map(|c| json!({"id":c.id,"name":c.name,"color":c.color,"description":"",
                "profile":{"voice":c.profile.as_ref().and_then(|p|p.voice.as_deref()).unwrap_or_default(),
                           "pronunciation":c.profile.as_ref().and_then(|p|p.pronunciation.as_deref()).unwrap_or_default()}}))
            .collect();
        let assets: Vec<_> = project
            .assets
            .iter()
            .flatten()
            .filter(|a| clips.contains(a.id.as_str()))
            .collect();
        let source = json!({"id":project.id,"revision":project.revision,"updatedAt":project.updated_at,
            "scenes":project.scenes,"positions":positions, "ordinals":ordinals,
            "characters":characters,"assets":assets});
        if serde_json::to_vec(&source).map_err(|_| Corrupt)?.len() > MAX_BYTES {
            return Err(Invalid("Recording source exceeds 8 MiB"));
        }
        Ok(source)
    }

    fn recording_selection(
        &self,
        id: &str,
        revision: i64,
        wanted: HashSet<&str>,
        locale: &str,
        for_editor: bool,
    ) -> Result<Selection> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            if for_editor {
                return Err(Invalid("Expected a paged script"));
            }
            return Ok((self.snapshot(id, Some(revision), true)?, vec![], vec![]));
        }
        let manifest = Manifest::open(&self.0, id, &blob)?
            .filter(|m| m.paged)
            .ok_or(Corrupt)?;
        let mut project = reading::decode_header(id, revision, &manifest)?;
        let mut remaining = MAX_BYTES;
        let mut positions = Vec::new();
        let mut ordinals = Vec::new();
        if !wanted.is_empty() {
            let locations = self
                .1
                .text
                .borrow_mut()
                .line_positions(self, &manifest, id, revision, &wanted, false)?;
            let mut seen = HashSet::new();
            for (position, scene_id) in locations {
                let req = SceneRequest {
                    id: id.to_owned(),
                    revision,
                    position,
                    scene_id,
                };
                let mut scene = self.read_member(&req, &manifest, position, 0)?;
                if scene.omitted {
                    return Err(Corrupt);
                }
                // Include the immediate predecessor even if it is not a cue.
                // Otherwise two non-adjacent rows could appear to share a direction.
                let mut kept = Vec::new();
                let mut indexes = Vec::new();
                let mut blocks = scene.blocks.into_iter().enumerate().peekable();
                while let Some((index, mut b)) = blocks.next() {
                    let requested = wanted.contains(b.id.as_str());
                    if !requested
                        && !blocks
                            .peek()
                            .is_some_and(|(_, next)| wanted.contains(next.id.as_str()))
                    {
                        continue;
                    }
                    if requested && !seen.insert(b.id.clone()) {
                        return Err(Corrupt);
                    }
                    // Keep the shared cue duration and gap, but never offer a
                    // source clip as the current clip of a translated read.
                    if !locale.is_empty()
                        && let Some(timing) = &mut b.timing
                    {
                        timing.audio_id = None;
                        timing.offset_ms = None;
                    }
                    if let Some(meta) = &mut b.meta {
                        meta.values = None;
                        meta.assignee = None;
                        if !locale.is_empty() {
                            meta.voice = None;
                        }
                        if let Some(map) = &mut meta.voice_tracks {
                            map.retain(|tag, _| tag.eq_ignore_ascii_case(locale));
                            if map.is_empty() {
                                meta.voice_tracks = None;
                            }
                        }
                        if let Some(map) = &mut meta.translations {
                            map.retain(|tag, _| tag.eq_ignore_ascii_case(locale));
                        }
                    }
                    indexes.push(index);
                    kept.push(b);
                }
                scene.blocks = kept;
                scene.choices = vec![];
                scene.shots = vec![];
                scene.notes = String::new();
                scene.synopsis = String::new();
                scene.storyline_ids = None;
                scene.cast_ids = None;
                scene.asset_ids = None;
                scene.floor_id = None;
                scene.location_id = None;
                scene.pin = None;
                remaining = remaining
                    .checked_sub(serde_json::to_vec(&scene).map_err(|_| Corrupt)?.len())
                    .ok_or(Invalid("Recording source exceeds 8 MiB"))?;
                positions.push(position);
                ordinals.push(indexes);
                project.scenes.push(scene);
            }
        }
        Ok((project, positions, ordinals))
    }
}
