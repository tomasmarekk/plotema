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
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Extras {
    shots: bool,
    breakdown: bool,
    #[serde(default)]
    edits: Vec<Edit>,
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
    tag_indices: Vec<usize>,
}

pub(super) fn plan(p: &Project, reply: &Scene) -> Result<Plan> {
    let start = p.start_scene_id.as_ref().unwrap_or(&p.scenes[0].id);
    let mut retain = Vec::new();
    if start != &reply.id {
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
    let blocks: HashSet<_> = reply.blocks.iter().map(|b| &b.id).collect();
    let tag_indices: Vec<_> = p
        .breakdown
        .iter()
        .flatten()
        .enumerate()
        .filter_map(|(i, tag)| {
            let a = &tag.anchor;
            let inside = a
                .block_id
                .as_ref()
                .map_or(a.scene_id == reply.id, |id| blocks.contains(id));
            inside.then_some(i)
        })
        .collect();
    Ok(Plan {
        retain,
        tags: tag_indices.len(),
        tag_indices,
    })
}

fn copy_tags(tags: &mut Vec<Tag>, plan: Plan, id: &str, blocks: &HashMap<&str, &str>) {
    for i in plan.tag_indices {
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
    target: usize,
    plan: Plan,
    draft: Draft,
    extras: Extras,
) -> Result<Scene> {
    if draft.speaker.is_some() || draft.beat_id.is_some() || !draft.text.is_empty() {
        return Err(Invalid("A reply variant already has its own script"));
    }
    let original = &p.scenes[target];
    let mut scene = original.clone();
    scene.id = new_id();
    scene.title = draft.title.trim().to_owned();
    scene.heading = draft.heading.trim().to_owned();
    scene.production_number = draft.production_number;
    scene.status = Status::Draft;
    scene.omitted = false;
    scene.page_break_before = false;
    scene.pin = None;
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
    for line in &mut scene.blocks {
        if let Some(text) = edits.remove(&line.id) {
            line.emphasis = emphasis::remap(&line.emphasis, &line.text, &text);
            line.text = text;
        }
    }
    if !edits.is_empty() {
        return Err(Invalid("Unknown reply paragraph"));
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
        && let Some(tags) = &mut p.breakdown
    {
        copy_tags(tags, plan, &scene.id, &blocks);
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

    // Allocate every new exit before mapping prior-choice checks. A
    // requirement may refer to a later exit, including through a loop.
    let exits: HashMap<_, _> = original
        .choices
        .iter()
        .map(|c| (c.id.as_str(), new_id()))
        .collect();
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
    Ok(scene)
}
