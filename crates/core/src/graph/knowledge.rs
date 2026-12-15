//! Evaluate only author-declared knowledge. A character can learn, forget
//! and encounter the same paragraph again, with different outcomes.
mod snapshot;

use super::{
    MAX_STATES,
    guarded::{Paths, Reading, Step},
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
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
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

type Places<'a> = HashMap<&'a str, (usize, usize)>;

fn places(project: &Project) -> Places<'_> {
    project
        .scenes
        .iter()
        .enumerate()
        .flat_map(|(i, scene)| {
            scene
                .blocks
                .iter()
                .enumerate()
                .map(move |(j, block)| (block.id.as_str(), (i, j)))
        })
        .collect()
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

struct Action {
    scene: usize,
    block: usize,
    index: usize,
    kind: Kind,
    actor: u128,
    recipient: u128,
}

impl Action {
    fn apply(&self, known: &mut u128) -> bool {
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

struct Plan<'a> {
    cast: Vec<&'a str>,
    initial: u128,
    actions: Vec<Action>,
}

impl<'a> Plan<'a> {
    fn new(fact: &'a Fact, places: &Places, project: &Project, mode: Reading) -> Self {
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

fn explore(paths: &mut Paths<'_>, plan: &Plan, results: &mut [ResultRow]) -> bool {
    let mut by_scene: HashMap<usize, Vec<&Action>> = HashMap::new();
    for action in &plan.actions {
        by_scene.entry(action.scene).or_default().push(action);
    }
    let mut seen = HashSet::from([(0usize, plan.initial)]);
    let mut steps = vec![Step::first(plan.initial)];
    let mut cursor = 0;
    while cursor < steps.len() {
        let node = steps[cursor].node;
        let mut known = steps[cursor].mask;
        let actions = by_scene.get(&paths.nodes[node].scene);
        let work = 1 + actions.map_or(0, Vec::len) + paths.nodes[node].edges.len();
        let Some(left) = paths.remaining.checked_sub(work) else {
            return false;
        };
        paths.remaining = left;
        for action in actions.into_iter().flatten() {
            let result = &mut results[action.index];
            let slot = if action.apply(&mut known) {
                &mut result.success
            } else {
                &mut result.failure
            };
            if slot.is_none() {
                *slot = paths.witness(&mut steps, cursor);
                if slot.is_none() {
                    return false;
                }
            }
        }
        // Beyond an unexpanded node a shorter witness could exist. Preserve
        // the evidence already established in BFS order and stop here.
        if !paths.nodes[node].expanded {
            return false;
        }
        for &(next, choice) in &paths.nodes[node].edges {
            if seen.insert((next, known)) {
                if steps.len() >= MAX_STATES {
                    return false;
                }
                steps.push(Step::next(next, known, cursor, choice));
            }
        }
        cursor += 1;
    }
    true
}

pub(crate) fn check(request: Request) -> Result<Value> {
    let Request {
        project,
        mode,
        fact_id,
    } = request;
    project.validate()?;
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
