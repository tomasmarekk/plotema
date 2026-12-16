//! Insert only plain continuations. A normal recapture would silently bless
//! today's menus, effects, and journal. Instead move the original assertions
//! along the extended route, then let the ordinary replay engine verify them.
use super::{Baseline, CASE_STEPS, Frame, Invalid, Menu, Project, Result};
use crate::model::{Choice, Scene};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Serialize)]
pub(crate) struct Insertion {
    at: usize,
    link: String,
}

pub(crate) struct Planner<'a> {
    scenes: HashMap<&'a str, &'a Scene>,
    objectives: bool,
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
            objectives: project.objectives.as_ref().is_some_and(|o| !o.is_empty()),
            scenes: project.scenes.iter().map(|s| (s.id.as_str(), s)).collect(),
        }
    }

    pub(crate) fn extend(
        &self,
        baseline: &mut Baseline,
        remaining: &mut usize,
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
            offsets.push(frames.len());
            let mut here = frame.clone();
            seen.clear();
            // Always start at the expected scene, even after a prior edit.
            // If that scene is no longer reached, replay reports the mismatch.
            while let Some(scene) = self.scenes.get(here.scene_id.as_str()) {
                let [link] = scene.choices.as_slice() else {
                    break;
                };
                if known.contains(link.id.as_str())
                    || !continuation(link)
                    || old_scenes.contains(link.target.as_str())
                    || !seen.insert(link.target.as_str())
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
                });
                // Keep state transitions on the original arrival, including
                // initial overrides. An inserted link may not change state.
                here = Frame {
                    scene_id: link.target.clone(),
                    menu: frame.menu,
                    values: BTreeMap::new(),
                    flag: None,
                };
            }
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
            if let Some(events) = &mut baseline.journal {
                for event in events {
                    event.step = offsets[event.step];
                }
            }
            baseline.frames = frames;
            baseline.menus = menus;
            baseline.route.path = path;
        }
        Ok(insertions)
    }
}
