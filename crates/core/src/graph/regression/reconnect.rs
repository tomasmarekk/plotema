//! Insert only plain continuations. A normal recapture would silently bless
//! today's menus, effects, and journal. Instead move the original assertions
//! along the extended route, then let the ordinary replay engine verify them.
use super::{Baseline, CASE_STEPS, Frame, Invalid, Menu, Project, Result};
use crate::model::{Choice, Scene};
use crate::objectives::{Trigger, TriggerKind};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::rc::Rc;

#[derive(Serialize)]
pub(crate) struct Insertion {
    at: usize,
    link: String,
    // A detour starts before a recorded arrival. Plain scene splits add
    // links after the visit and keep their original response shape.
    #[serde(skip_serializing_if = "Option::is_none")]
    before: Option<String>,
}

pub(crate) struct Planner<'a> {
    scenes: HashMap<&'a str, &'a Scene>,
    targets: HashMap<&'a str, &'a str>,
    objectives: bool,
    triggers: HashMap<&'a str, &'a Trigger>,
}

fn triggers(project: &Project) -> HashMap<&str, &Trigger> {
    project
        .objectives
        .iter()
        .flatten()
        .flat_map(|o| &o.stages)
        .filter_map(|s| Some((s.id.as_str(), s.trigger.as_ref()?)))
        .collect()
}

fn continuation(choice: &Choice) -> bool {
    choice.label.is_empty()
        && choice.condition.is_empty()
        && choice.effect.is_empty()
        && !choice.once
        && choice.prior.is_none()
        && choice.logic.is_none()
        && choice.translations.as_ref().is_none_or(|t| t.is_empty())
}

impl<'a> Planner<'a> {
    pub(crate) fn new(project: &'a Project) -> Self {
        Self {
            triggers: triggers(project),
            targets: project
                .scenes
                .iter()
                .flat_map(|s| &s.choices)
                .map(|c| (c.id.as_str(), c.target.as_str()))
                .collect(),
            objectives: project.objectives.as_ref().is_some_and(|o| !o.is_empty()),
            scenes: project.scenes.iter().map(|s| (s.id.as_str(), s)).collect(),
        }
    }

    pub(crate) fn extend(
        &self,
        baseline: &mut Baseline,
        remaining: &mut usize,
        original: impl FnOnce() -> Result<Option<Rc<Project>>>,
    ) -> Result<Vec<Insertion>> {
        let old_scenes: HashSet<_> = baseline
            .frames
            .iter()
            .map(|f| f.scene_id.as_str())
            .collect();
        let known: HashSet<_> = baseline
            .menus
            .iter()
            .flat_map(|m| m.available.iter().chain(&m.blocked))
            .map(String::as_str)
            .collect();
        let mut frames = Vec::new();
        let mut path = Vec::new();
        let mut insertions = Vec::new();
        let mut offsets = Vec::new();
        let mut menus = Vec::new();
        let mut originals = HashMap::new();
        let mut added = HashMap::new();
        let mut seen = HashSet::new();
        for (at, frame) in baseline.frames.iter().enumerate() {
            let departure = frames.len();
            let mut arrival = None;
            let mut here = frame.clone();
            // Follow only the same recorded choice. Never search for an
            // alternate way around a decision, even if it would pass.
            if at > 0
                && let Some(target) = self.targets.get(baseline.route.path[at - 1].as_str())
            {
                here.scene_id = target.to_string();
            }
            seen.clear();
            while let Some(scene) = self.scenes.get(here.scene_id.as_str()) {
                if here.scene_id == frame.scene_id {
                    arrival = Some(frames.len());
                }
                let before = arrival.is_none();
                let [link] = scene.choices.as_slice() else {
                    break;
                };
                // On an approach the one permitted old scene is the
                // promised arrival. After it, only new scenes may follow.
                if (before && old_scenes.contains(scene.id.as_str()))
                    || known.contains(link.id.as_str())
                    || !continuation(link)
                    || (!before && old_scenes.contains(link.target.as_str()))
                    || !seen.insert(scene.id.as_str())
                    || !self.scenes.contains_key(link.target.as_str())
                {
                    break;
                }
                if baseline.route.path.len() + insertions.len() >= CASE_STEPS {
                    return Err(Invalid("Extended route exceeds 10,000 choices"));
                }
                *remaining = remaining.checked_sub(1).ok_or(Invalid(
                    "Extended routes exceed 100,000 steps. Select fewer tests",
                ))?;
                here.menu = *added.entry(&link.id).or_insert_with(|| {
                    menus.push(Menu {
                        available: vec![link.id.clone()],
                        blocked: Vec::new(),
                    });
                    menus.len() - 1
                });
                frames.push(here);
                path.push(link.id.clone());
                insertions.push(Insertion {
                    at,
                    link: link.id.clone(),
                    before: before.then(|| scene.id.clone()),
                });
                // The original choice still makes all the changes. Each
                // additional Continue must leave flags and values alone.
                here = Frame {
                    scene_id: link.target.clone(),
                    menu: frame.menu,
                    values: BTreeMap::new(),
                    flag: None,
                };
            }
            // A missing scene, fork or cycle on the approach is a real
            // mismatch. Keep the saved test intact for ordinary replay.
            let Some(arrival) = arrival else {
                return Ok(Vec::new());
            };
            offsets.push((departure, arrival));
            here.menu = *originals.entry(frame.menu).or_insert_with(|| {
                menus.push(baseline.menus[frame.menu].clone());
                menus.len() - 1
            });
            frames.push(here);
            if let Some(next) = baseline.route.path.get(at) {
                path.push(next.clone());
            }
        }
        if !insertions.is_empty() {
            // Legacy captures do not assert journal progress. Never approve
            // new objective events on their behalf while reconnecting.
            if self.objectives {
                baseline.journal.get_or_insert_default();
            }
            if !self.retime(baseline, &offsets, original)? {
                return Ok(Vec::new());
            }
            for turn in baseline.turn.iter_mut().chain(&mut baseline.turns) {
                turn.step = offsets[turn.step].1;
            }
            baseline.frames = frames;
            baseline.menus = menus;
            baseline.route.path = path;
        }
        Ok(insertions)
    }

    fn retime(
        &self,
        baseline: &mut Baseline,
        offsets: &[(usize, usize)],
        original: impl FnOnce() -> Result<Option<Rc<Project>>>,
    ) -> Result<bool> {
        let Some(events) = &mut baseline.journal else {
            return Ok(true);
        };
        // A step can include both an action and the destination's entry
        // events. Only the recorded revision can tell us which was which.
        let split = events.iter().any(|e| {
            let (choice, scene) = offsets[e.step];
            choice != scene
        });
        let snapshot = if split { original()? } else { None };
        let recorded = snapshot.as_deref().map(triggers).unwrap_or_default();
        for event in events {
            let (choice, scene) = offsets[event.step];
            if choice == scene {
                event.step = scene;
                continue;
            }
            let key = event.stage_id.as_str();
            let Some(trigger) = recorded.get(key) else {
                return Ok(false);
            };
            // A new trigger can fire on the same step by coincidence.
            if self.triggers.get(key) != Some(trigger) {
                return Ok(false);
            }
            event.step = match trigger.kind {
                TriggerKind::Choice if trigger.target == baseline.route.path[event.step - 1] => {
                    choice
                }
                TriggerKind::Scene if trigger.target == baseline.frames[event.step].scene_id => {
                    scene
                }
                _ => return Ok(false),
            };
        }
        Ok(true)
    }
}
