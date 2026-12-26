//! Reinstate original identities only inside the original gap. Independent
//! copies use the same production reset as Duplicate passage.
use crate::{
    Error::Invalid,
    Result,
    model::{Block, Kind, Project, Scene, Voice},
    production::Field,
    script_range::{Destination, Impact, cue, duplicate, selection},
    timing::Timing,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Options {
    mode: Mode,
    destination: Option<Destination>,
    #[serde(default)]
    bindings: Vec<Binding>,
}

#[derive(Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Copy,
    Restore,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Binding {
    source_id: String,
    target_id: String,
}

#[derive(Serialize)]
struct Missing {
    id: String,
    name: String,
    speakers: usize,
    listeners: usize,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Changes {
    #[serde(flatten)]
    script: Impact,
    dropped_fields: usize,
    dropped_audio: usize,
    unassigned: usize,
    removed_listeners: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Preview {
    pub(super) can_apply: bool,
    pub(super) requires_confirmation: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    restore_issue: Option<&'static str>,
    scene_id: String,
    index: usize,
    missing: Vec<Missing>,
    impact: Changes,
    affected_ids: Vec<String>,
}

fn original_gap(
    project: &Project,
    source: &Scene,
    range: std::ops::Range<usize>,
    ids: &HashSet<&str>,
    was_cut: bool,
) -> std::result::Result<(usize, usize), &'static str> {
    if !was_cut {
        return Err("copy");
    }
    let Some((target, scene)) = project
        .scenes
        .iter()
        .enumerate()
        .find(|(_, s)| s.id == source.id)
    else {
        return Err("scene");
    };
    if project.scenes.iter().any(|s| {
        s.blocks.iter().any(|b| ids.contains(b.id.as_str()))
            || s.choices.iter().any(|c| ids.contains(c.id.as_str()))
    }) {
        return Err("inUse");
    }
    // A missing neighbor at capture means an actual scene boundary. When
    // both are missing, the current scene must still be empty.
    let index = match source.blocks[..range.start].last() {
        Some(left) => {
            scene
                .blocks
                .iter()
                .position(|b| b.id == left.id)
                .ok_or("gap")?
                + 1
        }
        None => 0,
    };
    if scene.blocks.get(index).map(|b| &b.id) != source.blocks.get(range.end).map(|b| &b.id) {
        return Err("gap");
    }
    Ok((target, index))
}

fn resolve_cast(
    project: &Project,
    source: &Project,
    blocks: &[Block],
    bindings: Vec<Binding>,
) -> Result<(Vec<Missing>, HashMap<String, String>)> {
    let cast: HashSet<_> = project.characters.iter().map(|c| c.id.as_str()).collect();
    let names: HashMap<_, _> = source
        .characters
        .iter()
        .map(|c| (c.id.as_str(), &c.name))
        .collect();
    let mut missing = Vec::new();
    let mut positions = HashMap::new();
    for b in blocks {
        let listener = b
            .meta
            .as_ref()
            .and_then(|m| m.listener.as_deref())
            .unwrap_or_default();
        for (id, speaking) in [(b.speaker.as_str(), true), (listener, false)] {
            if id.is_empty() || cast.contains(id) {
                continue;
            }
            let pos = *positions.entry(id).or_insert_with(|| {
                missing.push(Missing {
                    id: id.to_owned(),
                    name: names[id].clone(),
                    speakers: 0,
                    listeners: 0,
                });
                missing.len() - 1
            });
            if speaking {
                missing[pos].speakers += 1;
            } else {
                missing[pos].listeners += 1;
            }
        }
    }
    let mut map = HashMap::new();
    for binding in bindings {
        if !positions.contains_key(binding.source_id.as_str())
            || (!binding.target_id.is_empty() && !cast.contains(binding.target_id.as_str()))
            || map.insert(binding.source_id, binding.target_id).is_some()
        {
            return Err(Invalid("Invalid cut character mapping"));
        }
    }
    Ok((missing, map))
}

fn matching_fields<'a>(project: &'a Project, source: &Project) -> HashMap<&'a str, &'a Field> {
    let old: HashMap<_, _> = source
        .line_fields
        .iter()
        .flatten()
        .map(|f| (f.id.as_str(), f.kind))
        .collect();
    project
        .line_fields
        .iter()
        .flatten()
        .filter(|f| old.get(f.id.as_str()) == Some(&f.kind))
        .map(|f| (f.id.as_str(), f))
        .collect()
}

fn matching_audio<'a>(project: &'a Project, source: &Project) -> HashSet<&'a str> {
    let old: HashSet<_> = source
        .assets
        .iter()
        .flatten()
        .map(|a| (&a.id, &a.mime, &a.hash))
        .collect();
    project
        .assets
        .iter()
        .flatten()
        .filter(|a| old.contains(&(&a.id, &a.mime, &a.hash)))
        .map(|a| a.id.as_str())
        .collect()
}

impl Changes {
    fn links(&mut self, project: &Project, source: &Project, scene: &Scene, ids: &HashSet<&str>) {
        let linked = |id: &Option<String>| id.as_deref().is_some_and(|id| ids.contains(id));
        self.script.panels = project
            .scenes
            .iter()
            .filter(|s| s.id == scene.id)
            .flat_map(|s| &s.shots)
            .flat_map(|s| &s.panels)
            .filter(|p| linked(&p.line_id))
            .count();
        self.script.breakdown = project
            .breakdown
            .iter()
            .flatten()
            .filter(|tag| linked(&tag.anchor.block_id))
            .count();
        // A cut detaches events. Never steal one that an author has placed
        // elsewhere, even if an old cut carries the same event ID.
        let unplaced: HashSet<_> = project
            .facts
            .iter()
            .flatten()
            .flat_map(|f| {
                f.events
                    .iter()
                    .filter(|e| e.block_id.as_deref().unwrap_or_default().is_empty())
                    .map(|e| (&f.id, &e.id))
            })
            .collect();
        for fact in source.facts.iter().flatten() {
            self.script.knowledge += fact
                .events
                .iter()
                .filter(|e| linked(&e.block_id) && unplaced.contains(&(&fact.id, &e.id)))
                .count();
        }
        let unplaced: HashSet<_> = project
            .world_tracks
            .iter()
            .flatten()
            .flat_map(|t| {
                t.events
                    .iter()
                    .filter(|e| e.block_id.is_none())
                    .map(|e| (&t.id, &e.id))
            })
            .collect();
        for track in source.world_tracks.iter().flatten() {
            self.script.world_events += track
                .events
                .iter()
                .filter(|e| linked(&e.block_id) && unplaced.contains(&(&track.id, &e.id)))
                .count();
        }
    }

    fn reconcile(
        &mut self,
        block: &mut Block,
        map: &HashMap<String, String>,
        fields: &HashMap<&str, &Field>,
    ) -> bool {
        let listener = block
            .meta
            .as_ref()
            .and_then(|m| m.listener.as_ref())
            .filter(|id| !id.is_empty());
        let distinct = listener.is_some_and(|id| *id != block.speaker);
        let had_listener = listener.is_some();
        let mut changed = false;
        if let Some(next) = map.get(&block.speaker) {
            self.unassigned += usize::from(next.is_empty());
            block.speaker.clone_from(next);
            changed = true;
        }
        let Some(meta) = block.meta.as_mut() else {
            return changed;
        };
        if let Some(id) = &mut meta.listener {
            if let Some(next) = map.get(id) {
                id.clone_from(next);
                changed = true;
            }
            if (distinct && *id == block.speaker) || (id.is_empty() && had_listener) {
                meta.listener = None;
                self.removed_listeners += 1;
            }
        }
        if let Some(values) = &mut meta.values {
            let count = values.len();
            values.retain(|id, value| fields.get(id.as_str()).is_some_and(|f| f.accepts(value)));
            self.dropped_fields += count - values.len();
            if values.is_empty() {
                meta.values = None
            }
        }
        changed
    }

    fn unlink_audio(
        &mut self,
        block: &mut Block,
        valid: &HashSet<&str>,
        new_speaker: bool,
    ) -> bool {
        let mut detached = false;
        if let Some(tracks) = block
            .meta
            .as_mut()
            .and_then(|meta| meta.voice_tracks.as_mut())
        {
            for track in tracks.values_mut() {
                if track
                    .audio_id
                    .as_deref()
                    .is_some_and(|id| new_speaker || !valid.contains(id))
                {
                    track.audio_id = None;
                    self.dropped_audio += 1;
                    detached = true;
                    self.script.pickups += usize::from(track.review());
                }
            }
        }
        let Some(timing) = &mut block.timing else {
            return detached;
        };
        if !timing
            .audio_id
            .as_deref()
            .is_some_and(|id| new_speaker || !valid.contains(id))
        {
            return detached;
        }
        timing.audio_id = None;
        timing.offset_ms = None;
        if *timing == Timing::default() {
            block.timing = None;
        }
        self.dropped_audio += 1;
        if let Some(meta) = &mut block.meta
            && matches!(meta.voice, Some(Voice::Recorded))
        {
            meta.voice = Some(Voice::Pickup);
            self.script.pickups += 1;
        }
        true
    }
}

pub(super) fn prepare(
    project: &mut Project,
    source: &Project,
    source_scene_id: &str,
    block_ids: &[String],
    was_cut: bool,
    options: Options,
) -> Result<Preview> {
    let (from, range) = selection(source, source_scene_id, block_ids)?;
    let scene = &source.scenes[from];
    let blocks = &scene.blocks[range.clone()];
    let ids = block_ids.iter().map(String::as_str).collect();
    let gap = original_gap(project, scene, range.clone(), &ids, was_cut);
    let (missing, map) = resolve_cast(project, source, blocks, options.bindings)?;
    let mut preview = Preview {
        can_apply: missing.len() == map.len(),
        requires_confirmation: true,
        restore_issue: gap.err(),
        scene_id: scene.id.clone(),
        index: 0,
        missing,
        impact: Changes::default(),
        affected_ids: Vec::new(),
    };
    let impact = &mut preview.impact;
    impact.script.count(blocks);
    impact.links(project, source, scene, &ids);
    let (target, index) = match (&options.mode, options.destination) {
        (Mode::Copy, Some(destination)) => destination.target(project)?,
        (Mode::Restore, None) => match gap {
            Ok(position) => position,
            Err(_) => {
                preview.can_apply = false;
                return Ok(preview);
            }
        },
        _ => return Err(Invalid("Choose a destination only for independent copies")),
    };
    let dest = &project.scenes[target];
    preview.scene_id.clone_from(&dest.id);
    preview.index = index;
    let fields = matching_fields(project, source);
    let audio = matching_audio(project, source);
    let previous = cue(dest.blocks[..index].last());
    let changed_cue = cue(scene.blocks[..range.start].last()) != previous;
    let mut inserted = blocks.to_vec();
    for (i, b) in inserted.iter_mut().enumerate() {
        let speaker_changed = map.contains_key(&b.speaker);
        let recast = impact.reconcile(b, &map, &fields);
        if options.mode == Mode::Copy {
            impact.dropped_audio += b.audio_ids().count();
            continue;
        }
        if scene.status.label() != dest.status.label() {
            b.meta
                .get_or_insert_default()
                .status
                .get_or_insert(scene.status);
        }
        let changed = recast || (i == 0 && b.kind == Kind::Dialogue && changed_cue);
        if changed {
            impact.script.invalidate(b, scene.status);
        }
        let unlinked = impact.unlink_audio(b, &audio, speaker_changed);
        if changed || unlinked {
            preview.affected_ids.push(b.id.clone());
        }
    }
    if options.mode == Mode::Copy {
        duplicate(&mut inserted);
    }
    let boundary = previous != cue(inserted.last());
    if !preview.can_apply {
        return Ok(preview);
    }
    let dest = &mut project.scenes[target];
    if boundary
        && let Some(b) = dest
            .blocks
            .get_mut(index)
            .filter(|b| b.kind == Kind::Dialogue)
    {
        preview.affected_ids.push(b.id.clone());
        impact.script.invalidate(b, dest.status);
    }
    dest.blocks.splice(index..index, inserted);
    project.validate()?;
    Ok(preview)
}
