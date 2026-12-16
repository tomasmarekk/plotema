//! Replay exactly one reading and stop at a paragraph on the final visit.
//! Prior visits to that scene include its entire contents.
use super::{Action, Plan, Reading, places, select};
use crate::{
    Error::Invalid,
    Result,
    graph::guarded::prior_visits,
    model::{MAX_BYTES, Project},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    mode: Reading,
    block_id: String,
    fact_id: Option<String>,
    event_id: Option<String>,
    character_id: Option<String>,
    #[serde(default)]
    path: Vec<String>,
    start: Option<String>,
    #[serde(default)]
    initial: Vec<String>,
    #[serde(default)]
    initial_values: BTreeMap<String, i32>,
}

impl<'a> Plan<'a> {
    fn holders(&self, mask: u128) -> Vec<&'a str> {
        self.cast
            .iter()
            .enumerate()
            .filter_map(|(i, id)| (mask & (1u128 << i) != 0).then_some(*id))
            .collect()
    }
}

// A character can have a different bit position in every fact. Track only
// the last real transition for that person, including losing the fact.
#[derive(Clone, Default)]
struct Trace {
    subject: u128,
    last: Option<(usize, usize)>,
}

impl Trace {
    fn apply(&mut self, action: &Action, mask: &mut u128, step: usize) -> bool {
        let before = *mask;
        let passed = action.apply(mask);
        if (before ^ *mask) & self.subject != 0 {
            self.last = Some((action.index, step));
        }
        passed
    }
}

pub(crate) fn at(request: Request) -> Result<Value> {
    let project = &request.project;
    project.validate()?;
    let places = places(project);
    let &(scene, block) = places
        .get(request.block_id.as_str())
        .ok_or(Invalid("Unknown knowledge paragraph"))?;
    let prior = prior_visits(
        project,
        request.mode,
        scene,
        request.start.as_deref(),
        &request.path,
        &request.initial,
        &request.initial_values,
    )?;
    let facts = select(project, request.fact_id.as_deref())?;
    let plans: Vec<_> = facts
        .iter()
        .map(|f| Plan::new(f, &places, project, request.mode))
        .collect();
    let mut traces = vec![Trace::default(); plans.len()];
    let stop = if let Some(person) = request.character_id.as_deref() {
        if request.event_id.is_some() {
            return Err(Invalid(
                "Select a character or an event for knowledge tracing",
            ));
        }
        if !project.characters.iter().any(|c| c.id == person) {
            return Err(Invalid("Unknown character for knowledge tracing"));
        }
        for (plan, trace) in plans.iter().zip(&mut traces) {
            if let Ok(bit) = plan.cast.binary_search(&person) {
                trace.subject = 1u128 << bit;
            }
        }
        None
    } else if let Some(id) = &request.event_id {
        if request.fact_id.is_none() {
            return Err(Invalid("A knowledge event requires a selected fact"));
        }
        let target = plans[0]
            .actions
            .iter()
            .find(|a| a.scene == scene && a.block == block && facts[0].events[a.index].id == *id)
            .ok_or(Invalid("Unknown event for this fact and paragraph"))?;
        traces[0].subject = target.actor;
        Some(target.index)
    } else {
        None
    };
    let mut masks: Vec<_> = plans.iter().map(|p| p.initial).collect();
    let mut visits = vec![vec![]; project.scenes.len()];
    for (i, plan) in plans.iter().enumerate() {
        for action in &plan.actions {
            visits[action.scene].push((i, action));
        }
    }

    // One dispatch per event, not per (scene, fact) pair. A tight loop
    // through a scene with thousands of events still has a finite cost.
    let mut remaining = 2_000_000usize;
    let step = prior.len();
    for (visit, prior_scene) in prior.into_iter().enumerate() {
        let actions = &visits[prior_scene];
        remaining = remaining
            .checked_sub(actions.len())
            .ok_or(Invalid("Knowledge replay exceeds the event limit"))?;
        for &(i, action) in actions {
            traces[i].apply(action, &mut masks[i], visit);
        }
    }
    let mut rows = Vec::new();
    let mut bytes = 16;
    for (i, plan) in plans.iter().enumerate() {
        let trace = &mut traces[i];
        let mut current = plan.actions.iter().filter(|a| a.scene == scene).peekable();
        while let Some(action) = current.next_if(|a| a.block < block) {
            trace.apply(action, &mut masks[i], step);
        }
        // A character view projects the holders onto one person, but the
        // full cast still participates in every disclosure and assertion.
        let visible = if request.character_id.is_some() {
            trace.subject
        } else {
            u128::MAX
        };
        let before = plan.holders(masks[i] & visible);
        let mut events = Vec::new();
        for action in current.take_while(|a| a.block == block) {
            // A character's source is read before this paragraph. An
            // event's source includes earlier operations on this line.
            if stop.is_none() || stop == Some(action.index) {
                trace.subject = 0;
            }
            let passed = trace.apply(action, &mut masks[i], step);
            events.push(json!({"eventId":facts[i].events[action.index].id,"passed":passed}));
        }
        let after = plan.holders(masks[i] & visible);
        let mut row = json!({"factId":facts[i].id,"before":before,"after":after,"events":events});
        if let Some((index, visit)) = trace.last {
            row["origin"] = json!({"eventId":facts[i].events[index].id,"step":visit});
        }
        bytes += 1 + serde_json::to_vec(&row)
            .map_err(|_| Invalid("Cannot encode character knowledge"))?
            .len();
        if bytes > MAX_BYTES {
            return Err(Invalid(
                "Character knowledge exceeds 8 MiB; select a single fact",
            ));
        }
        rows.push(row);
    }
    Ok(json!({"rows":rows}))
}
