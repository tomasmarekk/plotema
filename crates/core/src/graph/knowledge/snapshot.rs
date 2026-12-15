//! Replay exactly one reading and stop at a paragraph on the final visit.
//! Prior visits to that scene include its entire contents.
use super::{Action, Plan, Reading, places, select};
use crate::{
    Error::Invalid,
    Result,
    graph::begin,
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
    #[serde(default)]
    path: Vec<String>,
    start: Option<String>,
    #[serde(default)]
    initial: Vec<String>,
    #[serde(default)]
    initial_values: BTreeMap<String, i32>,
}

fn prior_visits(request: &Request, target: usize) -> Result<Vec<usize>> {
    let Request {
        project,
        mode,
        start,
        path,
        initial,
        initial_values,
        ..
    } = request;
    if *mode == Reading::Outline {
        if start.is_some() || !path.is_empty() || !initial.is_empty() || !initial_values.is_empty()
        {
            return Err(Invalid("Script order cannot use playback inputs"));
        }
        if project.scenes[target].omitted {
            return Err(Invalid("An omitted paragraph is not in script order"));
        }
        return Ok((0..target)
            .filter(|&i| !project.scenes[i].omitted)
            .collect());
    }
    let (graph, mut scene, mut state) =
        begin(project, start.as_deref(), path, initial, initial_values)?;
    let mut prior = Vec::with_capacity(path.len());
    for id in path {
        let link = graph.available(id, scene, &state)?;
        prior.push(scene);
        link.apply(&mut state, |_, _, _| {});
        scene = link.target;
    }
    if scene != target {
        return Err(Invalid("Path must end at the selected paragraph's scene"));
    }
    Ok(prior)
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

// Only the selected subject needs provenance. Watch earlier visits in full,
// then stop tracking immediately before this event on the final visit.
struct Trace {
    subject: u128,
    target: usize,
    last: Option<(usize, usize)>,
}

fn apply(action: &Action, mask: &mut u128, step: usize, trace: &mut Option<Trace>) -> bool {
    let before = *mask;
    let passed = action.apply(mask);
    if let Some(trace) = trace
        && (before ^ *mask) & trace.subject != 0
    {
        trace.last = Some((action.index, step));
    }
    passed
}

pub(crate) fn at(request: Request) -> Result<Value> {
    let project = &request.project;
    project.validate()?;
    let places = places(project);
    let &(scene, block) = places
        .get(request.block_id.as_str())
        .ok_or(Invalid("Unknown knowledge paragraph"))?;
    let prior = prior_visits(&request, scene)?;
    let facts = select(project, request.fact_id.as_deref())?;
    let plans: Vec<_> = facts
        .iter()
        .map(|f| Plan::new(f, &places, project, request.mode))
        .collect();
    let mut trace = if let Some(id) = &request.event_id {
        if request.fact_id.is_none() {
            return Err(Invalid("A knowledge event requires a selected fact"));
        }
        let target = plans[0]
            .actions
            .iter()
            .find(|a| a.scene == scene && a.block == block && facts[0].events[a.index].id == *id)
            .ok_or(Invalid("Unknown event for this fact and paragraph"))?;
        Some(Trace {
            subject: target.actor,
            target: target.index,
            last: None,
        })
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
            apply(action, &mut masks[i], visit, &mut trace);
        }
    }
    let mut rows = Vec::new();
    let mut bytes = 16;
    for (i, plan) in plans.iter().enumerate() {
        let mut current = plan.actions.iter().filter(|a| a.scene == scene).peekable();
        while let Some(action) = current.next_if(|a| a.block < block) {
            apply(action, &mut masks[i], step, &mut trace);
        }
        let before = plan.holders(masks[i]);
        let mut events = Vec::new();
        for action in current.take_while(|a| a.block == block) {
            if let Some(trace) = &mut trace
                && action.index == trace.target
            {
                trace.subject = 0;
            }
            let passed = apply(action, &mut masks[i], step, &mut trace);
            events.push(json!({"eventId":facts[i].events[action.index].id,"passed":passed}));
        }
        let after = plan.holders(masks[i]);
        let mut row = json!({"factId":facts[i].id,"before":before,"after":after,"events":events});
        if let Some((index, visit)) = trace.as_ref().and_then(|t| t.last) {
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
