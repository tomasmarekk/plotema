//! A writer can compare two visits without saving a second copy of the draft.
//! Return indices into that exact draft, never the text of private notes.
use super::{guarded::places, knowledge, world_continuity};
use crate::model::Project;
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Default, Serialize)]
pub(super) struct History {
    // The last earlier change, as (event index, visit).
    #[serde(skip_serializing_if = "Option::is_none")]
    prior: Option<(usize, usize)>,
    // Only the selected scene can contribute more than one entry.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    changes: Vec<usize>,
    // Keep the source of the actual value immediately before each failed
    // check. This can be an earlier event on the very same paragraph.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    failed: Vec<(usize, Option<usize>)>,
}

impl History {
    pub(super) fn observe(
        &mut self,
        step: usize,
        here: bool,
        index: usize,
        changed: bool,
        passed: bool,
    ) {
        if here {
            if !passed {
                let source = self.changes.last().copied().or(self.prior.map(|(i, _)| i));
                self.failed.push((index, source));
            }
            if changed {
                self.changes.push(index);
            }
        } else if changed {
            self.prior = Some((index, step));
        }
    }
}

// Charge visits by the number of actual events. Never expand a repeated
// scene into a separate event list for every trip through a loop.
pub(super) fn replay<T>(
    visits: &[usize],
    by_scene: &[Vec<T>],
    mut update: impl FnMut(&T, usize, bool),
) -> Option<()> {
    let mut budget = 2_000_000usize;
    for (step, &scene) in visits.iter().enumerate() {
        let actions = &by_scene[scene];
        budget = budget.checked_sub(actions.len())?;
        for action in actions {
            update(action, step, step + 1 == visits.len());
        }
    }
    Some(())
}

// A relationship or character arc can have only one turn per scene. The
// latest earlier visit decides which turn supplied its current value.
fn turns<'a>(
    previous: &HashMap<&str, usize>,
    scene: &str,
    points: impl Iterator<Item = Option<&'a str>>,
) -> History {
    let mut history = History::default();
    for (index, place) in points.enumerate() {
        let Some(id) = place else { continue };
        if id == scene {
            history.changes.push(index);
        }
        if let Some(&step) = previous.get(id)
            && history.prior.is_none_or(|(_, last)| step > last)
        {
            history.prior = Some((index, step));
        }
    }
    history
}

pub(super) fn inspect(project: &Project, visits: &[usize]) -> Option<Value> {
    let (&selected, earlier) = visits.split_last()?;
    let scene = &project.scenes[selected].id;
    let previous = earlier
        .iter()
        .enumerate()
        .map(|(step, &i)| (project.scenes[i].id.as_str(), step))
        .collect();
    let arcs: Vec<_> = project
        .character_arcs
        .iter()
        .flatten()
        .map(|arc| {
            let mut state = turns(
                &previous,
                scene,
                arc.points.iter().map(|p| p.scene_id.as_deref()),
            );
            if let Some(&i) = state.changes.first()
                && let Some(expected) = arc.points[i].expected
            {
                let source = state.prior.map(|(j, _)| j);
                if expected != source.map_or(arc.initial, |j| arc.points[j].value) {
                    state.failed.push((i, source));
                }
            }
            state
        })
        .collect();
    let relationships: Vec<_> = project
        .relationships
        .iter()
        .flatten()
        .map(|link| {
            turns(
                &previous,
                scene,
                link.turns.iter().flatten().map(|p| p.scene_id.as_deref()),
            )
        })
        .collect();
    let places = places(project);
    let Some(facts) = knowledge::histories(project, &places, visits) else {
        return Some(json!({"limited":true}));
    };
    let Some(tracks) = world_continuity::histories(project, &places, visits) else {
        return Some(json!({"limited":true}));
    };
    Some(json!({"arcs":arcs, "relationships":relationships,"facts":facts,"tracks":tracks}))
}
