//! Evaluate only author-declared knowledge. A character can learn, forget
//! and encounter the same paragraph again, with different outcomes.
mod snapshot;

use super::{
    guarded::{Paths, Places, Reading, places},
    visit_state::{History, replay},
};
use crate::{
    Error::Invalid,
    Result,
    facts::{Fact, Kind},
    model::Project,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub(crate) use snapshot::at;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request<P> {
    project: P,
    mode: Reading,
    fact_id: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ResultRow<'a> {
    fact_id: &'a str,
    event_id: &'a str,
    scene_id: &'a str,
    complete: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    success: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    issue: Option<&'static str>,
}

fn select<'a>(project: &'a Project, filter: Option<&str>) -> Result<&'a [Fact]> {
    let facts = project.facts.as_deref().unwrap_or_default();
    if let Some(id) = filter {
        let fact = facts
            .iter()
            .find(|f| f.id == id)
            .ok_or(Invalid("Unknown fact"))?;
        Ok(std::slice::from_ref(fact))
    } else {
        Ok(facts)
    }
}

#[derive(Clone, Copy)]
pub(super) struct Action {
    pub(super) scene: usize,
    block: usize,
    pub(super) index: usize,
    kind: Kind,
    pub(super) actor: u128,
    recipient: u128,
}

impl Action {
    pub(super) fn apply(&self, known: &mut u128) -> bool {
        let knows = *known & self.actor != 0;
        match self.kind {
            Kind::Knows => return knows,
            Kind::Unaware => return !knows,
            Kind::Learn => *known |= self.actor,
            Kind::Forget => *known &= !self.actor,
            Kind::Tell if !knows => return false,
            Kind::Tell => *known |= self.recipient,
        }
        true
    }
}

pub(super) struct Plan<'a> {
    cast: Vec<&'a str>,
    pub(super) initial: u128,
    pub(super) actions: Vec<Action>,
}

impl<'a> Plan<'a> {
    pub(super) fn new(fact: &'a Fact, places: &Places, project: &Project, mode: Reading) -> Self {
        let mut cast: Vec<_> = fact.initial.iter().map(String::as_str).collect();
        for event in &fact.events {
            cast.push(&event.character_id);
            if let Some(other) = event.recipient_id.as_deref().filter(|id| !id.is_empty()) {
                cast.push(other);
            }
        }
        cast.sort_unstable();
        cast.dedup();
        let mask = |id: &str| {
            1u128
                << cast
                    .binary_search(&id)
                    .expect("validated knowledge participant")
        };
        let initial = fact.initial.iter().fold(0, |bits, id| bits | mask(id));
        let mut actions = Vec::new();
        for (index, event) in fact.events.iter().enumerate() {
            let Some(&(scene, block)) = event.block_id.as_deref().and_then(|id| places.get(id))
            else {
                continue;
            };
            if mode == Reading::Outline && project.scenes[scene].omitted {
                continue;
            }
            actions.push(Action {
                scene,
                block,
                index,
                kind: event.kind,
                actor: mask(&event.character_id),
                recipient: event
                    .recipient_id
                    .as_deref()
                    .filter(|id| !id.is_empty())
                    .map_or(0, mask),
            });
        }
        // Paragraph order wins over authoring order, except within one paragraph.
        actions.sort_unstable_by_key(|a| (a.scene, a.block, a.index));
        Self {
            cast,
            initial,
            actions,
        }
    }
}

// Keep one origin for each participant whose knowledge actually changed.
// On a failed disclosure the speaker, not the recipient, fails the check.
pub(super) fn histories<'a>(
    project: &'a Project,
    places: &Places,
    visits: &[usize],
) -> Option<Vec<BTreeMap<&'a str, History>>> {
    let plans: Vec<_> = project
        .facts
        .iter()
        .flatten()
        .map(|fact| Plan::new(fact, places, project, Reading::Paths))
        .collect();
    let mut masks: Vec<_> = plans.iter().map(|plan| plan.initial).collect();
    let mut result = Vec::with_capacity(plans.len());
    let mut by_scene = vec![vec![]; project.scenes.len()];
    for (i, plan) in plans.iter().enumerate() {
        result.push(BTreeMap::<_, History>::new());
        for action in &plan.actions {
            by_scene[action.scene].push((i, action));
        }
    }
    replay(visits, &by_scene, |&(i, action), step, here| {
        let before = masks[i];
        let passed = action.apply(&mut masks[i]);
        let changed = before ^ masks[i];
        if changed != 0 || (here && !passed) {
            let bit = if passed { changed } else { action.actor };
            let id = plans[i].cast[bit.trailing_zeros() as usize];
            result[i].entry(id).or_default().observe(
                step,
                here,
                action.index,
                changed != 0,
                passed,
            );
        }
    })?;
    Some(result)
}

fn explore(paths: &mut Paths<'_>, plan: &Plan, results: &mut [ResultRow]) -> bool {
    paths.explore(
        plan.initial,
        plan.actions.iter().map(|a| (a.scene, a.index, a)),
        results,
        |action, known, row| {
            if action.apply(known) {
                &mut row.success
            } else {
                &mut row.failure
            }
        },
    )
}

pub(crate) fn check<P>(
    request: Request<P>,
    resolve: impl FnOnce(P) -> Result<Project>,
) -> Result<Value> {
    let Request {
        project,
        mode,
        fact_id,
    } = request;
    let project = resolve(project)?;
    let places = places(&project);
    let mut paths = Paths::new();
    let mut results = Vec::new();
    for fact in select(&project, fact_id.as_deref())? {
        let start = results.len();
        results.extend(fact.events.iter().map(|event| {
            ResultRow {
                fact_id: &fact.id,
                event_id: &event.id,
                scene_id: event
                    .block_id
                    .as_deref()
                    .and_then(|id| places.get(id))
                    .map_or("", |(i, _)| project.scenes[*i].id.as_str()),
                complete: true,
                issue: Some("unplaced"),
                success: None,
                failure: None,
            }
        }));
        let plan = Plan::new(fact, &places, &project, mode);
        if plan.actions.is_empty() {
            continue;
        }
        let rows = &mut results[start..];
        let complete = match mode {
            Reading::Outline => {
                let mut known = plan.initial;
                for action in &plan.actions {
                    let row = &mut rows[action.index];
                    if action.apply(&mut known) {
                        row.success = Some(0);
                    } else {
                        row.failure = Some(0);
                    }
                }
                true
            }
            Reading::Paths => {
                paths.prepare(&project);
                explore(&mut paths, &plan, rows)
            }
        };
        for action in &plan.actions {
            let row = &mut rows[action.index];
            row.complete = complete;
            row.issue = if row.failure.is_some() {
                Some(if action.kind == Kind::Unaware {
                    "alreadyKnown"
                } else {
                    "unknown"
                })
            } else if complete && row.success.is_none() {
                Some("unreachable")
            } else {
                None
            };
        }
    }
    Ok(
        json!({"complete":results.iter().all(|r| r.complete),"results":results,"routes":paths.slots}),
    )
}
