//! A reply variant makes one independent scene. Shared destinations beyond
//! that scene, the cast and library files keep their original identities.
use super::{Draft, new_id};
use crate::{
    Error::Invalid,
    Result,
    breakdown::Tag,
    emphasis,
    model::{Project, Scene, Status},
    runtime, script_range,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Extras {
    shots: bool,
    breakdown: bool,
    #[serde(default)]
    edits: Vec<Edit>,
    #[serde(default)]
    transitions: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    id: String,
    text: String,
}

#[derive(Serialize)]
pub(super) struct Plan {
    // Empty for the starting scene. Otherwise at least one of these
    // incoming choices must continue to lead to the original reply.
    pub retain: Vec<String>,
    tags: usize,
    #[serde(skip)]
    tag_indices: HashMap<usize, Vec<usize>>,
}

pub(super) fn plan(p: &Project, targets: &[usize]) -> Result<Plan> {
    let reply = &p.scenes[targets[0]];
    let start = p.start_scene_id.as_ref().unwrap_or(&p.scenes[0].id);
    let mut retain = Vec::new();
    if targets.len() == 1 && start != &reply.id {
        let scenes: Vec<_> = p.scenes.iter().collect();
        let reached = runtime::reachable(start, &scenes)?;
        // Both versions have the same exits to other scenes. Retaining
        // an outside arrival from a reachable source preserves structural
        // access to the original. A self-loop cannot provide that arrival.
        let connected = reached.contains(reply.id.as_str());
        for s in &p.scenes {
            if s.id != reply.id && (!connected || reached.contains(s.id.as_str())) {
                retain.extend(
                    s.choices
                        .iter()
                        .filter(|c| c.target == reply.id)
                        .map(|c| c.id.clone()),
                );
            }
        }
    }
    // A paragraph tag follows its line even if that paragraph moved.
    let mut blocks = HashMap::new();
    let mut scenes = HashMap::new();
    for &index in targets {
        let scene = &p.scenes[index];
        scenes.insert(&scene.id, index);
        for b in &scene.blocks {
            blocks.insert(&b.id, index);
        }
    }
    let mut tag_indices: HashMap<_, Vec<_>> = HashMap::new();
    let mut tags = 0;
    for (i, tag) in p.breakdown.iter().flatten().enumerate() {
        let a = &tag.anchor;
        let owner = match &a.block_id {
            Some(line) => blocks.get(line),
            None => scenes.get(&a.scene_id),
        };
        if let Some(&index) = owner {
            tag_indices.entry(index).or_default().push(i);
            tags += 1;
        }
    }
    Ok(Plan {
        retain,
        tags,
        tag_indices,
    })
}

fn copy_tags(tags: &mut Vec<Tag>, indices: &[usize], id: &str, blocks: &HashMap<&str, &str>) {
    for &i in indices {
        let mut tag = tags[i].clone();
        tag.id = new_id();
        tag.anchor.scene_id = id.to_owned();
        if let Some(line) = &mut tag.anchor.block_id {
            *line = blocks[line.as_str()].to_owned();
        }
        tags.push(tag);
    }
}

pub(super) fn create(
    p: &mut Project,
    targets: &[usize],
    plan: Plan,
    draft: Draft,
    extras: Extras,
    simulation: bool,
) -> Result<Vec<Scene>> {
    if draft.speaker.is_some() || draft.beat_id.is_some() || !draft.text.is_empty() {
        return Err(Invalid("A reply variant already has its own script"));
    }
    if extras.transitions.len() + 1 != targets.len() {
        return Err(Invalid("Name each copied transition"));
    }
    // Prior-choice rules can cross the boundary between copied scenes.
    // Allocate all exit IDs before translating those references.
    let stamp = simulation.then_some(draft.stamp.as_str());
    let exits: HashMap<_, _> = targets
        .iter()
        .flat_map(|&i| &p.scenes[i].choices)
        .map(|c| {
            Ok((
                c.id.as_str(),
                super::route_id(stamp, &format!("exit-{}", c.id))?,
            ))
        })
        .collect::<Result<_>>()?;
    if simulation {
        let ids: std::collections::HashSet<_> = exits.values().collect();
        if ids.len() != exits.len()
            || p.scenes
                .iter()
                .flat_map(|s| &s.choices)
                .any(|c| ids.contains(&c.id))
        {
            return Err(Invalid("Ambiguous draft identity"));
        }
    }
    // Edits name the old paragraphs, but only mutate the new scene.
    let mut edits = HashMap::new();
    for edit in extras.edits {
        if edit.text.len() > 65536
            || edit
                .text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
            || edits.insert(edit.id, edit.text).is_some()
        {
            return Err(Invalid("Invalid reply edit or duplicate paragraph"));
        }
    }
    let mut scenes = Vec::with_capacity(targets.len());
    let titles = extras
        .transitions
        .iter()
        .chain(std::iter::once(&draft.title));
    for (&target, title) in targets.iter().zip(titles) {
        let original = &p.scenes[target];
        let mut scene = original.clone();
        scene.id = super::route_id(stamp, &format!("reply-{}", original.id))?;
        if simulation && p.scenes.iter().any(|s| s.id == scene.id) {
            return Err(Invalid("Ambiguous draft identity"));
        }
        scene.title = title.trim().to_owned();
        scene.production_number = None;
        scene.status = Status::Draft;
        scene.omitted = false;
        scene.page_break_before = false;
        scene.pin = None;
        if target == targets[targets.len() - 1] {
            scene.heading = draft.heading.trim().to_owned();
            scene.production_number = draft.production_number.clone();
            for line in &mut scene.blocks {
                if let Some(text) = edits.remove(&line.id) {
                    line.emphasis = emphasis::remap(&line.emphasis, &line.text, &text);
                    line.text = text;
                }
            }
            if !edits.is_empty() {
                return Err(Invalid("Unknown reply paragraph"));
            }
        }
        // Use the same metadata, voice, audio and dual-dialogue rules as
        // duplicating a passage in the screenplay editor.
        script_range::duplicate(&mut scene.blocks);
        let blocks: HashMap<_, _> = original
            .blocks
            .iter()
            .zip(&scene.blocks)
            .map(|(a, b)| (a.id.as_str(), b.id.as_str()))
            .collect();
        if extras.breakdown
            && let Some(indices) = plan.tag_indices.get(&target)
            && let Some(tags) = &mut p.breakdown
        {
            copy_tags(tags, indices, &scene.id, &blocks);
        }
        if !extras.shots {
            scene.shots.clear();
        }
        for shot in &mut scene.shots {
            shot.id = new_id();
            for panel in &mut shot.panels {
                panel.id = new_id();
                panel.line_id = panel
                    .line_id
                    .as_deref()
                    .and_then(|id| blocks.get(id).map(|s| s.to_string()));
            }
        }

        for c in &mut scene.choices {
            c.id = exits[c.id.as_str()].clone();
            if c.target == original.id {
                c.target.clone_from(&scene.id);
            }
            if let Some(prior) = &mut c.prior {
                for test in &mut prior.tests {
                    if let Some(local) = exits.get(test.choice.as_str()) {
                        test.choice.clone_from(local);
                    }
                }
            }
            if let Some(translations) = &mut c.translations {
                for tr in translations.values_mut() {
                    tr.status = Status::Draft;
                }
            }
        }
        scenes.push(scene);
    }
    Ok(scenes)
}
