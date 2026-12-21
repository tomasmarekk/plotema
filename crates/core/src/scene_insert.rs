//! Insert one scene on one or more existing paths. Placement in the screenplay
//! and traversal in the story are independent. Never rebuild a writer's choice.
mod fork;
mod route;
mod sequence;
mod variant;
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    model::{
        Block, Choice, Kind, MAX_LINES, MAX_SCENES, OutlineItem, Project, Scene, Status, check_name,
    },
    storage::Commit,
    story_tests,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    id: String,
    revision: i64,
    choice_id: String,
    target_id: String,
    #[serde(default)]
    variant: bool,
    fork: Option<fork::Fork>,
    insert: Option<Draft>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Draft {
    stamp: String,
    choices: Vec<String>,
    before_target: bool,
    title: String,
    production_number: Option<String>,
    heading: String,
    text: String,
    speaker: Option<String>,
    beat_id: Option<String>,
    copy: Option<variant::Extras>,
}

pub(crate) fn place<'a>(
    items: &mut Vec<OutlineItem>,
    anchor: &str,
    before: bool,
    ids: impl Iterator<Item = &'a str> + Clone,
) -> bool {
    for (index, item) in items.iter_mut().enumerate() {
        match item {
            OutlineItem::Scene { id } if id == anchor => {
                let at = index + usize::from(!before);
                items.splice(
                    at..at,
                    ids.map(|id| OutlineItem::Scene { id: id.to_owned() }),
                );
                return true;
            }
            OutlineItem::Group { children, .. } => {
                if place(children, anchor, before, ids.clone()) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

impl Project {
    // Shared with screenplay paste. Keep the outline and flat scene order
    // in lockstep even when the anchor is the first leaf of a nested group.
    pub(crate) fn insert_scenes(
        &mut self,
        index: usize,
        before: bool,
        mut scenes: Vec<Scene>,
    ) -> Result<()> {
        let anchor = self.scenes.get(index).ok_or(Invalid("Unknown scene"))?;
        for scene in &mut scenes {
            check_name(&scene.title)?;
            scene.section = anchor.section.clone();
        }
        if let Some(tree) = &mut self.outline
            && !place(
                tree,
                &anchor.id,
                before,
                scenes.iter().map(|s| s.id.as_str()),
            )
        {
            return Err(Invalid("Destination missing from outline"));
        }
        let at = index + usize::from(!before);
        if at == 0 && self.start_scene_id.is_none() {
            self.start_scene_id = Some(anchor.id.clone());
        }
        self.scenes.splice(at..at, scenes);
        Ok(())
    }
}

fn new_id() -> String {
    Uuid::new_v4().to_string()
}

// Stateless playback needs stable destinations and menu IDs between steps.
// Only a simulation supplies a stamp. Saved scenes always get new identities.
fn route_id(stamp: Option<&str>, kind: &str) -> Result<String> {
    let Some(stamp) = stamp else {
        return Ok(new_id());
    };
    let hash = Sha256::digest(format!("{stamp}-{kind}"));
    Ok(Uuid::from_slice(&hash[..16])
        .map_err(|_| crate::Error::Corrupt)?
        .to_string())
}

fn create(p: &mut Project, target: String, draft: Draft, simulation: bool) -> Result<Scene> {
    let stamp = simulation.then_some(draft.stamp.as_str());
    let id = route_id(stamp, "scene")?;
    let link = route_id(stamp, "continue")?;
    if simulation
        && p.scenes
            .iter()
            .any(|s| s.id == id || s.choices.iter().any(|c| c.id == link))
    {
        return Err(Invalid("Ambiguous draft identity"));
    }
    let mut synopsis = String::new();
    let mut storyline_ids = None;
    if let Some(beat) = draft.beat_id {
        let mut found = false;
        for story in p.storylines.iter_mut().flatten() {
            if let Some(b) = story
                .beats
                .iter_mut()
                .find(|b| b.id == beat && b.scene_id.is_none())
            {
                synopsis = b.description.clone();
                b.scene_id = Some(id.clone());
                storyline_ids = Some(vec![story.id.clone()]);
                found = true;
                break;
            }
        }
        if !found {
            return Err(Invalid("Expected an unplaced beat"));
        }
    }
    let opening = opening(
        draft.speaker.unwrap_or_default(),
        &draft.heading,
        draft.text,
    )?;
    let mut scene = draft_scene(id, draft.title, draft.heading, opening);
    scene.production_number = draft.production_number;
    scene.storyline_ids = storyline_ids;
    scene.synopsis = synopsis;
    scene.choices.push(continuation(link, target));
    Ok(scene)
}

pub(crate) fn blank_scene(title: String, heading: String) -> Result<Scene> {
    let first = opening(String::new(), &heading, String::new())?;
    Ok(draft_scene(new_id(), title, heading, first))
}

fn draft_scene(id: String, title: String, heading: String, opening: Block) -> Scene {
    Scene {
        id,
        title: title.trim().to_owned(),
        production_number: None,
        omitted: false,
        page_break_before: false,
        section: None,
        heading: heading.trim().to_owned(),
        synopsis: String::new(),
        notes: String::new(),
        status: Status::Draft,
        blocks: vec![opening],
        choices: vec![],
        storyline_ids: None,
        shots: Vec::new(),
        cast_ids: None,
        location_id: None,
        floor_id: None,
        asset_ids: None,
        pin: None,
    }
}

fn opening(speaker: String, heading: &str, text: String) -> Result<Block> {
    if heading.contains(char::is_control)
        || heading.len() > 1024
        || text.len() > 65536
        || text.contains(|c: char| c.is_control() && !matches!(c, '\n' | '\t'))
    {
        return Err(Invalid("Invalid scene heading or opening paragraph"));
    }
    Ok(Block {
        id: new_id(),
        kind: if speaker.is_empty() {
            Kind::Action
        } else {
            Kind::Dialogue
        },
        speaker,
        text,
        emphasis: Vec::new(),
        page_break_before: false,
        cue_extension: None,
        dual_with: None,
        timing: None,
        meta: None,
    })
}

fn onward(target: String) -> Choice {
    continuation(new_id(), target)
}

pub(crate) fn continuation(id: String, target: String) -> Choice {
    Choice {
        id,
        target,
        label: String::new(),
        effect: String::new(),
        condition: String::new(),
        once: false,
        prior: None,
        logic: None,
        translations: None,
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Scope {
    Full,
    Simulation,
    PagedWrite,
}

enum Insertion {
    Preview(Value),
    Change {
        created: String,
        route: Option<Vec<String>>,
    },
}

impl Store {
    pub(super) fn scene_insert(
        &self,
        request: Request,
        action: &str,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let id = request.id.clone();
        let revision = request.revision;
        if (action == "sceneInsertPreview") != request.insert.is_none() {
            return Err(Invalid("Review the insertion before saving"));
        }
        let mut project = self.range_head(&id, revision)?;
        let route = match self.prepare_insertion(request, &mut project, Scope::Full)? {
            Insertion::Preview(plan) => return Ok(plan),
            Insertion::Change { route, .. } => route,
        };
        if action == "sceneInsertImpact" {
            let original = self.range_head(&id, revision)?;
            let tests = story_tests::impact(&self.0, &original, &project)?;
            if let Some(path) = route {
                return Ok(json!({"tests":tests, "draft":project, "path":path}));
            }
            return Ok(json!({"tests":tests, "draft":project}));
        }
        self.write(project, Commit::Save, caller)
    }

    fn prepare_insertion(
        &self,
        request: Request,
        project: &mut Project,
        scope: Scope,
    ) -> Result<Insertion> {
        let paged = scope != Scope::Full;
        let Request {
            id,
            revision,
            choice_id,
            target_id,
            variant,
            fork,
            insert,
        } = request;
        let (scene_limit, line_limit) = if paged {
            (crate::model::PAGED_SCENES, crate::model::PAGED_LINES)
        } else {
            (MAX_SCENES, MAX_LINES)
        };
        let target = project
            .scenes
            .iter()
            .position(|s| s.id == target_id)
            .ok_or(Invalid("Unknown destination"))?;
        let targets = match &fork {
            Some(pair) if variant => pair.targets(project, &choice_id, target)?,
            Some(_) => return Err(Invalid("A path fork needs a reply variant")),
            None => vec![target],
        };
        let entrance = &project.scenes[targets[0]].id;
        let extra = if variant {
            targets
                .iter()
                .map(|&index| {
                    let scene = &project.scenes[index];
                    scene.blocks.len() + scene.choices.len()
                })
                .sum()
        } else {
            2
        };
        if project.scenes.len() + targets.len() > scene_limit
            || project
                .scenes
                .iter()
                .map(|s| s.choices.len() + s.blocks.len())
                .sum::<usize>()
                + extra
                > line_limit
        {
            return Err(Invalid("Not enough room for a new scene"));
        }
        let mut source = None;
        let mut incoming = HashSet::new();
        for (index, scene) in project.scenes.iter().enumerate() {
            if variant && index == targets[0] {
                continue;
            }
            for c in &scene.choices {
                if c.target == *entrance && (fork.is_none() || c.id == choice_id) {
                    incoming.insert(c.id.as_str());
                    if c.id == choice_id {
                        source = Some(index)
                    }
                }
            }
        }
        let source = source.ok_or(Invalid("Unknown choice or destination"))?;
        let plan = variant
            .then(|| variant::plan(project, &targets))
            .transpose()?;
        let tests = story_tests::crossings(&self.0, &id, &incoming)?;
        // Tests can change without incrementing the script revision.
        let stamp = STANDARD.encode(Sha256::digest(
            serde_json::to_vec(&(
                &id, revision, &choice_id, &target_id, variant, &fork, &tests,
            ))
            .map_err(|_| Invalid("Cannot encode route changes"))?,
        ));
        let Some(mut draft) = insert else {
            let mut view = json!({"stamp":stamp,"tests":tests});
            if let Some(plan) = plan {
                view["variant"] = json!(plan);
            }
            return Ok(Insertion::Preview(view));
        };
        if draft.stamp != stamp {
            return Err(Conflict);
        }
        let selected = std::mem::take(&mut draft.choices);
        let choices = selected.iter().map(String::as_str).collect::<HashSet<_>>();
        if !choices.contains(choice_id.as_str())
            || choices.len() != selected.len()
            || !choices.is_subset(&incoming)
        {
            return Err(Invalid(
                "Select distinct choices leading to this destination",
            ));
        }
        let before = draft.before_target;
        let anchor = if before { target } else { source };
        let mut scenes = match (plan, draft.copy.take()) {
            (Some(plan), Some(extras)) => {
                if !plan.retain.is_empty()
                    && plan.retain.iter().all(|id| choices.contains(id.as_str()))
                {
                    return Err(Invalid("Leave a path to the original reply"));
                }
                variant::create(
                    project,
                    &targets,
                    plan,
                    draft,
                    extras,
                    scope == Scope::Simulation,
                )?
            }
            (None, None) => vec![create(
                project,
                target_id.clone(),
                draft,
                scope == Scope::Simulation,
            )?],
            _ => return Err(Invalid("Unexpected reply copy options")),
        };
        let route = fork
            .as_ref()
            .map(|pair| pair.connect(project, &targets, &mut scenes))
            .transpose()?;
        let created = scenes.last().ok_or(Invalid("Missing reply"))?.id.clone();
        for choice in project.scenes.iter_mut().flat_map(|s| &mut s.choices) {
            if choices.contains(choice.id.as_str()) {
                choice.target.clone_from(&scenes[0].id);
            }
        }
        project.insert_scenes(anchor, before, scenes)?;
        if paged {
            // Menus alone are sufficient for impact. The paged writer validates
            // the complete source again before publishing any scene changes.
            project.validate_screenplay()?;
        } else {
            project.validate()?;
        }
        if let (Some(pair), Some(path)) = (&fork, &route) {
            pair.verify(project, path, &created, &target_id)?;
        }
        Ok(Insertion::Change { created, route })
    }
}
