//! Resolve the exact production impact of a cut without changing the saved
//! revision. The writer applies the plan as one ordinary undoable script edit.
use crate::{
    Error::Invalid,
    Result, Store,
    model::{Kind, MAX_SCENES, Scene},
    screenplay,
    script_range::Impact,
    story_tests, timing,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    id: String,
    revision: i64,
    scene_id: String,
    after: String,
}

fn clock(scene: &Scene) -> Value {
    let timeline = timing::timeline(scene, None);
    json!({
        "durationMs": timeline.duration_ms,
        "estimated": timeline.cues.iter().any(|cue| cue.estimated)
    })
}

// A panel without a live line link stays with the preceding anchored panel.
// Leading frames follow the first anchor. A shot without anchors stays intact
// and can be assigned manually. Compare IDs only within this scene.
fn storyboard(scene: &Scene, cut: usize) -> Vec<Value> {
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
                moving.push(&panel.id);
            }
        }
        if free || !moving.is_empty() {
            plans.push(json!({"id":shot.id, "panels":moving, "free":free}));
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
        let scene = project
            .scenes
            .iter_mut()
            .find(|s| s.id == req.scene_id)
            .ok_or(Invalid("Unknown scene"))?;
        let cut = scene
            .blocks
            .iter()
            .position(|b| b.id == req.after)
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
        let shots = storyboard(scene, cut);
        let before = clock(scene);
        let tail = scene.blocks.split_off(cut);
        let first = clock(scene);
        scene.blocks = tail;
        let second = clock(scene);
        let mut impact = Impact::default();
        impact.count(&scene.blocks);
        let moving: std::collections::HashSet<_> =
            scene.blocks.iter().map(|b| b.id.as_str()).collect();
        let linked = |id: &Option<String>| id.as_deref().is_some_and(|id| moving.contains(id));
        impact.breakdown = project
            .breakdown
            .iter()
            .flatten()
            .filter(|t| linked(&t.anchor.block_id))
            .count();
        use crate::bible::AnchorKind;
        impact.beats = project
            .storylines
            .iter()
            .flatten()
            .flat_map(|s| &s.beats)
            .filter(|beat| {
                beat.scene_id.as_deref() == Some(&req.scene_id)
                    && (beat.anchored(AnchorKind::Choice).is_some()
                        || beat
                            .anchored(AnchorKind::Line)
                            .is_some_and(|id| moving.contains(id)))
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
        let tests = story_tests::visiting(&self.0, &req.id, &req.scene_id)?;
        Ok(json!({
            "before":before, "first":first, "second":second, "impact":impact,
            "shots":shots, "tests":tests
        }))
    }
}
