//! A paragraph range is addressed by all its ordered IDs, never by unchecked
//! array offsets. The scene and insertion point belong to the same snapshot.
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    merge::approvals::invalidate_words,
    model::{Block, Kind, MAX_LINES, Project, Scene, Status, Voice},
    storage::Commit,
    timing::Timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};
use uuid::Uuid;

pub(crate) fn selection(
    project: &Project,
    scene_id: &str,
    block_ids: &[String],
) -> Result<(usize, Range<usize>)> {
    if !(1..=MAX_LINES).contains(&block_ids.len()) {
        return Err(Invalid("Select a nonempty paragraph range"));
    }
    let scene = scene_index(project, scene_id)?;
    let blocks = &project.scenes[scene].blocks;
    let invalid = Invalid("Select consecutive paragraphs in script order");
    let Some(start) = blocks.iter().position(|b| b.id == block_ids[0]) else {
        return Err(invalid);
    };
    let range = start..start + block_ids.len();
    if !blocks
        .get(range.clone())
        .is_some_and(|slice| slice.iter().map(|b| &b.id).eq(block_ids))
    {
        return Err(invalid);
    }
    Ok((scene, range))
}

// Named cuts and direct deletes must detach the same links and invalidate
// the same approvals. The caller owns authorization, confirmation and commit.
pub(super) fn remove_selection(
    project: &mut Project,
    scene_id: String,
    block_ids: Vec<String>,
) -> Result<()> {
    Request {
        id: project.id.clone(),
        revision: project.revision,
        scene_id,
        block_ids,
        action: Action::Delete,
        destination: None,
        acknowledge: true,
    }
    .edit(project)?;
    project.validate()
}

fn scene_index(project: &Project, id: &str) -> Result<usize> {
    project
        .scenes
        .iter()
        .position(|s| s.id == id)
        .ok_or(Invalid("Unknown scene"))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    id: String,
    revision: i64,
    scene_id: String,
    block_ids: Vec<String>,
    action: Action,
    destination: Option<Destination>,
    #[serde(default)]
    acknowledge: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Export {
    id: String,
    revision: i64,
    scene_id: String,
    block_ids: Vec<String>,
    format: String,
}

#[derive(Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Action {
    Move,
    Duplicate,
    Delete,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Destination {
    scene_id: String,
    before_id: Option<String>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Impact {
    dialogue: usize,
    translations: usize,
    audio: usize,
    recorded: usize,
    pub(crate) panels: usize,
    pub(crate) breakdown: usize,
    pub(crate) knowledge: usize,
    #[serde(skip_serializing_if = "crate::world_tracks::is_zero")]
    pub(crate) world_events: usize,
    #[serde(skip_serializing_if = "crate::world_tracks::is_zero")]
    pub(crate) beats: usize,
    reviews: usize,
    pub(crate) pickups: usize,
    translation_reviews: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    index: usize,
    impact: Impact,
    affected_ids: Vec<String>,
    requires_confirmation: bool,
}

impl Destination {
    // Both scene IDs and beforeId refer to the unmodified snapshot. Resolve
    // the boundary before removing anything, then translate it exactly once.
    pub(crate) fn target(&self, project: &Project) -> Result<(usize, usize)> {
        let scene = scene_index(project, &self.scene_id)?;
        let blocks = &project.scenes[scene].blocks;
        let index = match &self.before_id {
            None => blocks.len(),
            Some(id) => blocks
                .iter()
                .position(|b| b.id == *id)
                .ok_or(Invalid("Select a paragraph in the destination scene"))?,
        };
        Ok((scene, index))
    }
}

impl Request {
    fn edit(&self, project: &mut Project) -> Result<Preview> {
        let (source, range) = selection(project, &self.scene_id, &self.block_ids)?;
        let mut cues = HashMap::new();
        let scene = &project.scenes[source];
        if self.action != Action::Duplicate {
            remember_cue(scene, range.end, &mut cues);
        }
        let (target, index) = match self.action {
            Action::Delete => {
                if self.destination.is_some() {
                    return Err(Invalid("Deletion has no destination"));
                }
                (source, range.start)
            }
            Action::Duplicate | Action::Move => {
                let (target, mut index) = self
                    .destination
                    .as_ref()
                    .ok_or(Invalid("Select a destination scene"))?
                    .target(project)?;
                remember_cue(&project.scenes[target], index, &mut cues);
                if self.action == Action::Move {
                    remember_cue(scene, range.start, &mut cues);
                    if source == target {
                        if (range.start..=range.end).contains(&index) {
                            return Err(Invalid("Select a position outside the paragraph range"));
                        }
                        if index > range.end {
                            index -= range.len();
                        }
                    }
                }
                (target, index)
            }
        };
        let mut impact = Impact::default();
        impact.count(&scene.blocks[range.clone()]);
        let selected = self.block_ids.iter().map(String::as_str).collect();
        impact.links(project, &selected, source, target, self.action);
        let from = project.scenes[source].status;
        let to = project.scenes[target].status;
        match self.action {
            Action::Delete => {
                project.scenes[source].blocks.drain(range);
            }
            Action::Move => {
                let mut blocks: Vec<_> = project.scenes[source].blocks.drain(range).collect();
                // Inherited approvals belong to the original scene. Never
                // promote a draft merely because it moved into a final scene.
                if from.label() != to.label() {
                    for block in &mut blocks {
                        block
                            .meta
                            .get_or_insert_default()
                            .status
                            .get_or_insert(from);
                    }
                }
                project.scenes[target].blocks.splice(index..index, blocks);
            }
            Action::Duplicate => {
                let mut blocks = project.scenes[source].blocks[range].to_vec();
                duplicate(&mut blocks);
                project.scenes[target].blocks.splice(index..index, blocks);
            }
        }
        let mut affected_ids = Vec::new();
        for (i, scene) in project.scenes.iter_mut().enumerate() {
            if (i == source || i == target) && !cues.is_empty() {
                impact.recheck(scene, &mut cues, &mut affected_ids);
            }
        }
        let requires_confirmation = self.action == Action::Delete
            || project.scenes[source].omitted != project.scenes[target].omitted
            || (self.action == Action::Move
                && source != target
                && (impact.panels != 0 || impact.beats != 0))
            || impact.reviews + impact.pickups + impact.translation_reviews != 0;
        Ok(Preview {
            index,
            impact,
            affected_ids,
            requires_confirmation,
        })
    }
}

// Allocate all identities first. A copied right speech must never reach back
// into the original script when its left partner was outside the selection.
pub(crate) fn duplicate(blocks: &mut [Block]) {
    let mut ids = HashMap::new();
    for block in &mut *blocks {
        let next = Uuid::new_v4().to_string();
        let old = std::mem::replace(&mut block.id, next.clone());
        ids.insert(old, next);
    }
    for block in blocks {
        block.dual_with = block.dual_with.as_ref().and_then(|id| ids.get(id).cloned());
        draft(block);
    }
}

fn draft(block: &mut Block) {
    let meta = block.meta.get_or_insert_default();
    meta.assignee = None;
    meta.status = Some(Status::Draft);
    if block.kind == Kind::Dialogue || meta.voice.is_some() {
        meta.voice = Some(Voice::Pending);
    }
    if let Some(targets) = &mut meta.translations {
        for target in targets.values_mut() {
            target.status = Status::Draft;
        }
    }
    if let Some(timing) = &mut block.timing {
        timing.audio_id = None;
        timing.offset_ms = None;
        if *timing == Timing::default() {
            block.timing = None;
        }
    }
}

// Only the first moved paragraph and the first survivors after the cut
// and insertion can have a new preceding parenthetical. Compare the final
// neighbors, never the transient state of a half-completed move.
pub(crate) fn cue(previous: Option<&Block>) -> &str {
    previous
        .filter(|b| b.kind == Kind::Parenthetical)
        .map_or("", |b| b.text.trim())
}

fn remember_cue(scene: &Scene, index: usize, cues: &mut HashMap<String, String>) {
    if let Some(b) = scene.blocks.get(index)
        && b.kind == Kind::Dialogue
    {
        cues.insert(b.id.clone(), cue(scene.blocks[..index].last()).to_owned());
    }
}

impl Impact {
    pub(crate) fn count(&mut self, blocks: &[Block]) {
        for b in blocks {
            self.dialogue += usize::from(b.kind == Kind::Dialogue);
            self.audio += usize::from(b.timing.as_ref().is_some_and(|t| t.audio_id.is_some()));
            if let Some(meta) = &b.meta {
                self.translations += meta.translations.as_ref().map_or(0, |t| t.len());
                self.recorded += usize::from(matches!(meta.voice, Some(Voice::Recorded)));
            }
        }
    }

    fn links(
        &mut self,
        project: &mut Project,
        selected: &HashSet<&str>,
        source: usize,
        target: usize,
        action: Action,
    ) {
        let linked = |id: &Option<String>| id.as_deref().is_some_and(|id| selected.contains(id));
        // Shots belong to scenes. Retain the original panel anchor even if
        // the passage leaves this scene so a later move back can reconnect it.
        self.panels = project.scenes[source]
            .shots
            .iter()
            .flat_map(|s| &s.panels)
            .filter(|p| linked(&p.line_id))
            .count();
        for tag in project.breakdown.iter_mut().flatten() {
            if linked(&tag.anchor.block_id) {
                self.breakdown += 1;
                if action == Action::Move && source != target {
                    tag.anchor.scene_id.clone_from(&project.scenes[target].id);
                }
            }
        }
        for beat in project
            .storylines
            .iter_mut()
            .flatten()
            .flat_map(|s| &mut s.beats)
        {
            if beat
                .anchored(crate::bible::AnchorKind::Line)
                .is_some_and(|id| selected.contains(id))
            {
                if action == Action::Delete {
                    beat.anchor = None;
                    beat.scene_id = None;
                    self.beats += 1;
                } else if action == Action::Move {
                    beat.scene_id = Some(project.scenes[target].id.clone());
                    self.beats += 1;
                }
            }
        }
        for fact in project.facts.iter_mut().flatten() {
            for event in &mut fact.events {
                if linked(&event.block_id) {
                    self.knowledge += 1;
                    if action == Action::Delete {
                        event.block_id = None;
                    }
                }
            }
        }
        for track in project.world_tracks.iter_mut().flatten() {
            for event in &mut track.events {
                if linked(&event.block_id) {
                    self.world_events += 1;
                    if action == Action::Delete {
                        event.block_id = None;
                    }
                }
            }
        }
    }

    pub(crate) fn invalidate(&mut self, b: &mut Block, status: Status) {
        let meta = b.meta.as_ref();
        self.reviews += usize::from(matches!(
            meta.and_then(|m| m.status).unwrap_or(status),
            Status::Final
        ));
        self.pickups += usize::from(matches!(meta.and_then(|m| m.voice), Some(Voice::Recorded)));
        if let Some(targets) = meta.and_then(|m| m.translations.as_ref()) {
            self.translation_reviews += targets
                .values()
                .filter(|t| matches!(t.status, Status::Final))
                .count();
        }
        invalidate_words(b, status);
    }

    fn recheck(
        &mut self,
        scene: &mut Scene,
        cues: &mut HashMap<String, String>,
        affected: &mut Vec<String>,
    ) {
        let mut previous = None;
        for block in &mut scene.blocks {
            if let Some(old) = cues.remove(&block.id)
                && old != cue(previous)
            {
                affected.push(block.id.clone());
                self.invalidate(block, scene.status);
            }
            if cues.is_empty() {
                break;
            }
            previous = Some(&*block);
        }
    }
}

impl Store {
    pub(super) fn passage_export(&self, request: Export) -> Result<Value> {
        let project = self.range_head(&request.id, request.revision)?;
        crate::interchange::passage::export(
            &project,
            &request.scene_id,
            &request.block_ids,
            &request.format,
        )
    }

    pub(super) fn range_head(&self, id: &str, revision: i64) -> Result<Project> {
        let project = self.snapshot(id, None, true)?;
        if project.revision != revision {
            return Err(Conflict);
        }
        Ok(project)
    }

    pub(super) fn script_range(
        &self,
        request: Request,
        apply: bool,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let mut project = self.range_head(&request.id, request.revision)?;
        let preview = request.edit(&mut project)?;
        project.validate()?;
        if !apply {
            return Ok(json!(preview));
        }
        if preview.requires_confirmation && !request.acknowledge {
            return Err(Invalid("Confirm the changes to the selected paragraphs"));
        }
        self.write(project, Commit::Save, caller)
    }
}
