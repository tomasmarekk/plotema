//! Journal projection is explicit. Internal stage headings, profile links,
//! notes, publication switches and review state never reach the package.
use super::{Catalog, Invalid, Project, Result, RuntimeScene, timing};
use crate::{
    logic::Mode,
    objectives::{Objective as Source, ObjectiveStage, Outcome, TriggerKind},
};
use plotema_runtime::{
    Objective, Stage, Trigger,
    journal::{Journal, titles_fit},
};
use std::collections::{BTreeMap, HashMap, HashSet};

fn stage(source: &ObjectiveStage) -> Stage {
    Stage {
        id: source.id.clone(),
        text: source.text.clone(),
        translations: BTreeMap::new(),
        outcome: match source.outcome {
            Outcome::Active => plotema_runtime::Outcome::Active,
            Outcome::Completed => plotema_runtime::Outcome::Completed,
            Outcome::Failed => plotema_runtime::Outcome::Failed,
        },
        trigger: source.trigger.as_ref().map(|t| Trigger {
            kind: match t.kind {
                TriggerKind::Choice => plotema_runtime::TriggerKind::Choice,
                TriggerKind::Scene => plotema_runtime::TriggerKind::Scene,
            },
            target: t.target.clone(),
        }),
        mode: match source.mode {
            Mode::All => plotema_runtime::Mode::All,
            Mode::Any => plotema_runtime::Mode::Any,
        },
        requires: source.requires.clone(),
    }
}

fn objective(source: &Source) -> Objective {
    Objective {
        id: source.id.clone(),
        title: source.title.clone(),
        translations: BTreeMap::new(),
        stages: Vec::new(),
    }
}

pub(crate) fn draft<'a>(objectives: impl IntoIterator<Item = &'a Source>) -> Result<Journal> {
    let goals = objectives
        .into_iter()
        .map(|o| {
            let mut goal = objective(o);
            goal.stages = o.stages.iter().map(stage).collect();
            goal
        })
        .collect();
    Journal::draft(goals).map_err(|_| Invalid("Invalid objective dependency graph"))
}

pub(super) fn project<'a>(
    project: &'a Project,
    scenes: &[RuntimeScene<'a>],
    catalog: &mut Catalog<'a>,
) -> Vec<Objective> {
    let sources = project.objectives.iter().flatten().filter(|o| o.published);
    if sources.clone().next().is_none() {
        return vec![];
    }
    let included = scenes.iter().map(|s| s.id).collect::<HashSet<_>>();
    let choices = scenes
        .iter()
        .flat_map(|s| s.choices.iter().map(move |c| (c.id, s.id)))
        .collect::<HashMap<_, _>>();
    let mut objectives = Vec::new();
    for o in sources {
        if o.stages.is_empty() {
            catalog
                .report
                .objective_issue("objectiveTrigger", "", &o.id, None);
            continue;
        }
        let mut current = objective(o);
        let mut retained = HashSet::new();
        for s in &o.stages {
            let Some(trigger) = &s.trigger else {
                catalog
                    .report
                    .objective_issue("objectiveTrigger", "", &o.id, Some(&s.id));
                continue;
            };
            let id = trigger.target.as_str();
            let scene = match trigger.kind {
                TriggerKind::Scene => included.get(id),
                TriggerKind::Choice => choices.get(id),
            };
            let Some(&scene) = scene else { continue };
            let mut item = stage(s);
            // Dropping a missing dependency from an all-group would make a
            // previously impossible stage fire. Propagate pruning forwards.
            item.requires.retain(|r| retained.contains(r.as_str()));
            if (matches!(s.mode, Mode::All) && item.requires.len() != s.requires.len())
                || (!s.requires.is_empty() && item.requires.is_empty())
            {
                continue;
            }
            if timing::blank(&s.text) {
                catalog
                    .report
                    .objective_issue("objectiveText", scene, &o.id, Some(&s.id));
            }
            if current.stages.is_empty() {
                current.translations = catalog.resolve(
                    scene,
                    None,
                    Some(&o.id),
                    None,
                    &o.title,
                    o.translations.as_ref(),
                );
            }
            item.translations = catalog.resolve(
                scene,
                None,
                Some(&o.id),
                Some(&s.id),
                &s.text,
                s.translations.as_ref(),
            );
            retained.insert(s.id.as_str());
            current.stages.push(item);
        }
        if !current.stages.is_empty() {
            catalog.report.stages += current.stages.len();
            objectives.push(current);
        }
    }
    catalog.report.objectives = objectives.len();
    for tag in std::iter::once("").chain(catalog.translations.keys().map(String::as_str)) {
        if !titles_fit(&objectives, tag) {
            if let Some(biggest) = objectives
                .iter()
                .max_by_key(|o| o.translations.get(tag).unwrap_or(&o.title).len() * o.stages.len())
            {
                catalog
                    .report
                    .objective_issue("objectiveLimit", "", &biggest.id, None);
            }
            break;
        }
    }
    objectives
}
