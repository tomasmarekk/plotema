//! Explain which combinations of requirements can occur at a choice.
//! Search the draft with the same guards and writes used during playback.
mod diagnosis;
use super::{Arrival, Graph, Link, Routes, SearchBudget, State, relevant_choices};
use crate::{Error::Invalid, Result, model::Project};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{collections::HashSet, rc::Rc};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    choice_id: String,
    #[serde(default)]
    keep: Vec<String>,
}

// A large number of early locked examples must not crowd out the first
// available one. Every discovered pattern still contributes to the counts.
const PER_OUTCOME: usize = 64;

#[derive(Clone, Hash, PartialEq, Eq, Serialize)]
struct Checks {
    flag: bool,
    unused: bool,
    prior: Vec<bool>,
    tests: Vec<bool>,
}

impl Checks {
    fn at(link: &Link, state: &State) -> Self {
        Self {
            flag: link.condition.matches(&state.flags),
            unused: !link.gate.consumed(&state.taken),
            prior: link.gate.outcomes(&state.taken).collect(),
            tests: link
                .tests
                .iter()
                .map(|(test, v)| test.matches(state.value(v)))
                .collect(),
        }
    }

    fn include(&mut self, other: &Self) {
        self.flag |= other.flag;
        self.unused |= other.unused;
        for (ever, now) in self
            .prior
            .iter_mut()
            .zip(&other.prior)
            .chain(self.tests.iter_mut().zip(&other.tests))
        {
            *ever |= *now;
        }
    }
}

pub(crate) fn analyze(request: Request) -> Result<Value> {
    let project = &request.project;
    project.validate()?;
    let graph = Graph::for_analysis(project);
    let link = graph
        .links
        .get(request.choice_id.as_str())
        .ok_or(Invalid("Unknown choice"))?;
    let choice = project.scenes[link.source]
        .choices
        .iter()
        .find(|c| c.id == request.choice_id)
        .ok_or(Invalid("Unknown choice"))?;
    let mut diagnosis = diagnosis::Analysis::new(choice, &request.keep)?;
    let edges = relevant_choices(project, &graph, link.source);
    let mut budget = SearchBudget::new();
    let mut visits = vec![(graph.entry, Rc::new(State::default()))];
    let mut seen = HashSet::from([visits[0].clone()]);
    let mut routes = Routes {
        arrivals: vec![Arrival::Published(0)],
        slots: vec![],
    };
    let mut cursor = 0;
    let mut complete = true;
    'explore: while cursor < visits.len() {
        let (source, current) = visits[cursor].clone();
        for &id in &edges[source] {
            let edge = &graph.links[id];
            let next = match budget.follow(edge, &current, visits.len()) {
                Ok(Some(next)) => next,
                Ok(None) => continue,
                Err(()) => {
                    complete = false;
                    break 'explore;
                }
            };
            let visit = (edge.target, Rc::new(next));
            if seen.insert(visit.clone()) {
                visits.push(visit);
                routes.arrivals.push(Arrival::Via {
                    parent: cursor,
                    choice: id,
                });
            }
        }
        cursor += 1;
    }

    // Include states on the unexpanded frontier, even after a cutoff. Only
    // collapse equivalent answers here. Two matching answers can still lead
    // to different answers on a later trip around a loop.
    let mut patterns = HashSet::new();
    let mut examples = vec![];
    let (mut available, mut locked) = (0usize, 0usize);
    let mut possible: Option<Checks> = None;
    for (index, (scene, state)) in visits.iter().enumerate() {
        if *scene != link.source {
            continue;
        }
        let checks = Checks::at(link, state);
        if !patterns.insert(checks.clone()) {
            continue;
        }
        if let Some(known) = &mut possible {
            known.include(&checks);
        } else {
            possible = Some(checks.clone());
        }
        let allowed = link.allowed(state);
        if complete && !allowed && available == 0 {
            diagnosis.observe(index, &checks);
        }
        let count = if allowed { &mut available } else { &mut locked };
        *count += 1;
        if *count > PER_OUTCOME {
            continue;
        }
        let values: Vec<_> = link.tests.iter().map(|(_, v)| state.value(v)).collect();
        examples.push(json!({
            "witness":routes.witness(index),
            "allowed":allowed,
            "checks":checks,
            "values":values,
            "priorPass":link.gate.passes(&state.taken),
            "variablesPass":link.variables_pass(state)
        }));
    }
    let diagnosis = (complete && available == 0 && locked > 0)
        .then(|| diagnosis.explain(|i| routes.witness(i)));
    Ok(json!({
        "complete":complete, "states":visits.len(), "available":available, "locked":locked,
        "possible":possible, "examples":examples, "routes":routes.slots, "diagnosis":diagnosis
    }))
}
