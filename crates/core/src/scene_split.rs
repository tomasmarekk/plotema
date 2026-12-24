//! Full and paged scripts share the same boundary checks and panel placement.
//! A paged write recomputes that plan from the authenticated source scene.
use crate::{
    Error::Invalid,
    Result, Store,
    bible::{AnchorKind, Beat},
    model::{Kind, MAX_SCENES, Project, Scene},
    scene_insert, screenplay,
    script_range::Impact,
    story_tests,
    storyboard::Shot,
    timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    pub(crate) id: String,
    pub(crate) revision: i64,
    pub(crate) scene_id: String,
    pub(crate) after: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct Split {
    pub(crate) id: String,
    pub(crate) revision: i64,
    pub(crate) scene_id: String,
    after: String,
    title: String,
    number: String,
    copy_cast: bool,
    copy_assets: bool,
    beats: Vec<String>,
    free_shots: Vec<String>,
}

fn boundary(scene: &Scene, after: &str) -> Result<usize> {
    let cut = scene
        .blocks
        .iter()
        .position(|b| b.id == after)
        .ok_or(Invalid("Unknown paragraph"))?
        + 1;
    if cut == scene.blocks.len()
        || (scene.blocks[cut - 1].kind == Kind::Parenthetical
            && matches!(scene.blocks[cut].kind, Kind::Dialogue | Kind::Parenthetical))
        || screenplay::runs(scene)
            .windows(2)
            .any(|pair| pair[1].right && pair[0].range.start < cut && cut < pair[1].range.end)
    {
        return Err(Invalid(
            "Choose a boundary outside a direction or dual dialogue",
        ));
    }
    Ok(cut)
}

fn follows_cut(beat: &Beat, moving: &HashSet<&str>) -> bool {
    beat.anchored(AnchorKind::Choice).is_some()
        || beat
            .anchored(AnchorKind::Line)
            .is_some_and(|id| moving.contains(id))
}

fn clock(scene: &Scene) -> Value {
    let timeline = timing::timeline(scene, None);
    json!({
        "durationMs": timeline.duration_ms,
        "estimated": timeline.cues.iter().any(|cue| cue.estimated)
    })
}

#[derive(Serialize)]
struct ShotPlan {
    id: String,
    panels: Vec<String>,
    free: bool,
}

// A panel without a live line link stays with the preceding anchored panel.
// Leading frames follow the first anchor. A shot without anchors stays intact
// and can be assigned manually. Compare IDs only within this scene.
fn storyboard(scene: &Scene, cut: usize) -> Vec<ShotPlan> {
    let sides: HashMap<_, _> = scene
        .blocks
        .iter()
        .enumerate()
        .map(|(i, b)| (b.id.as_str(), i >= cut))
        .collect();
    let mut plans = Vec::new();
    for shot in &scene.shots {
        let side = |panel: &crate::storyboard::Panel| {
            panel
                .line_id
                .as_deref()
                .and_then(|id| sides.get(id))
                .copied()
        };
        let mut current = shot.panels.iter().find_map(side);
        let free = current.is_none();
        let mut moving = Vec::new();
        for panel in &shot.panels {
            current = side(panel).or(current);
            if current == Some(true) {
                moving.push(panel.id.clone());
            }
        }
        if free || !moving.is_empty() {
            plans.push(ShotPlan {
                id: shot.id.clone(),
                panels: moving,
                free,
            });
        }
    }
    plans
}

impl Store {
    pub(super) fn scene_split_preview(&self, req: Request) -> Result<Value> {
        let mut project = self.range_head(&req.id, req.revision)?;
        if project.scenes.len() >= MAX_SCENES {
            return Err(Invalid("Scene limit reached"));
        }
        let scene = std::mem::take(&mut project.scenes)
            .into_iter()
            .find(|s| s.id == req.scene_id)
            .ok_or(Invalid("Unknown scene"))?;
        self.split_report(&project, scene, &req.after)
    }

    pub(crate) fn split_report(
        &self,
        project: &Project,
        mut scene: Scene,
        after: &str,
    ) -> Result<Value> {
        let cut = boundary(&scene, after)?;
        let shots = storyboard(&scene, cut);
        let before = clock(&scene);
        let tail = scene.blocks.split_off(cut);
        let first = clock(&scene);
        scene.blocks = tail;
        let second = clock(&scene);
        let mut impact = Impact::default();
        impact.count(&scene.blocks);
        let moving: HashSet<_> = scene.blocks.iter().map(|b| b.id.as_str()).collect();
        let linked = |id: &Option<String>| id.as_deref().is_some_and(|id| moving.contains(id));
        impact.breakdown = project
            .breakdown
            .iter()
            .flatten()
            .filter(|t| linked(&t.anchor.block_id))
            .count();
        impact.beats = project
            .storylines
            .iter()
            .flatten()
            .flat_map(|s| &s.beats)
            .filter(|beat| {
                beat.scene_id.as_deref() == Some(&scene.id) && follows_cut(beat, &moving)
            })
            .count();
        impact.knowledge = project
            .facts
            .iter()
            .flatten()
            .flat_map(|f| &f.events)
            .filter(|e| linked(&e.block_id))
            .count();
        impact.world_events = project
            .world_tracks
            .iter()
            .flatten()
            .flat_map(|t| &t.events)
            .filter(|e| linked(&e.block_id))
            .count();
        let tests = story_tests::visiting(&self.0, &project.id, &scene.id)?;
        Ok(json!({
            "before":before, "first":first, "second":second, "impact":impact,
            "shots":shots, "tests":tests
        }))
    }
}

impl Split {
    pub(crate) fn apply(&self, project: &mut Project, at: usize) -> Result<()> {
        let scene = &mut project.scenes[at];
        let cut = boundary(scene, &self.after)?;
        let mut tail = scene_insert::blank_scene(self.title.clone(), String::new())?;
        if !self.number.is_empty() {
            tail.production_number = Some(self.number.clone());
        }
        tail.omitted = scene.omitted;
        tail.heading.clone_from(&scene.heading);
        tail.status = scene.status;
        tail.location_id.clone_from(&scene.location_id);
        tail.floor_id.clone_from(&scene.floor_id);
        tail.storyline_ids.clone_from(&scene.storyline_ids);
        if self.copy_cast {
            tail.cast_ids.clone_from(&scene.cast_ids);
        }
        if self.copy_assets {
            tail.asset_ids.clone_from(&scene.asset_ids);
        }
        let plans = storyboard(scene, cut);
        tail.blocks = scene.blocks.split_off(cut);
        tail.choices = std::mem::take(&mut scene.choices);
        scene.choices.push(scene_insert::continuation(
            Uuid::new_v4().to_string(),
            tail.id.clone(),
        ));
        self.divide_shots(scene, &mut tail, plans)?;

        let moving: HashSet<_> = tail.blocks.iter().map(|b| b.id.as_str()).collect();
        for tag in project.breakdown.iter_mut().flatten() {
            if tag
                .anchor
                .block_id
                .as_deref()
                .is_some_and(|id| moving.contains(id))
            {
                tag.anchor.scene_id.clone_from(&tail.id);
            }
        }
        let selected: HashSet<_> = self.beats.iter().collect();
        let mut matched = 0;
        for beat in project
            .storylines
            .iter_mut()
            .flatten()
            .flat_map(|s| &mut s.beats)
        {
            if beat.scene_id.as_deref() != Some(&scene.id) {
                continue;
            }
            let manual = beat.anchor.is_none() && selected.contains(&beat.id);
            matched += usize::from(manual);
            if manual || follows_cut(beat, &moving) {
                beat.scene_id = Some(tail.id.clone());
            }
        }
        if matched != self.beats.len() {
            return Err(Invalid("Select only unanchored beats of this scene"));
        }
        project.insert_scenes(at, false, vec![tail])
    }

    fn divide_shots(
        &self,
        scene: &mut Scene,
        tail: &mut Scene,
        plans: Vec<ShotPlan>,
    ) -> Result<()> {
        let mut plans = plans.into_iter().peekable();
        let selected: HashSet<_> = self.free_shots.iter().collect();
        let mut matched = 0;
        for mut shot in std::mem::take(&mut scene.shots) {
            let Some(plan) = plans.next_if(|item| item.id == shot.id) else {
                scene.shots.push(shot);
                continue;
            };
            if plan.free && !selected.contains(&shot.id) {
                scene.shots.push(shot);
            } else if plan.free || plan.panels.len() == shot.panels.len() {
                matched += usize::from(plan.free);
                tail.shots.push(shot);
            } else {
                // Preserve both panel sequences. Charge a shared setup only once.
                let moving: HashSet<_> = plan.panels.into_iter().collect();
                let (second, first) = std::mem::take(&mut shot.panels)
                    .into_iter()
                    .partition(|p| moving.contains(&p.id));
                tail.shots.push(Shot {
                    id: Uuid::new_v4().to_string(),
                    minutes: 0,
                    panels: second,
                    ..shot.clone()
                });
                shot.panels = first;
                scene.shots.push(shot);
            }
        }
        if matched != self.free_shots.len() {
            return Err(Invalid("Select only shots without a linked paragraph"));
        }
        Ok(())
    }
}
