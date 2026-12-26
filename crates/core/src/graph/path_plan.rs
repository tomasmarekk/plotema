//! Find one shortest continuation satisfying a writer's ordered requirements.
//! A scene arrival and a choice departure are distinct events. No leg is
//! committed in isolation: the shortest way to a stop can lock a later one.
use super::{Graph, SearchBudget, State, regression::Route, script_path};
use crate::{
    Error::Invalid,
    Result,
    model::{MAX_LINES, Project},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use std::rc::Rc;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    prefix: Option<Prefix>,
    stops: Vec<Stop>,
    #[serde(default)]
    avoid: Vec<Stop>,
    #[serde(default)]
    ending: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PagedPlan {
    stops: Vec<Stop>,
    #[serde(default)]
    avoid: Vec<Stop>,
    #[serde(default)]
    ending: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Prefix {
    route: Route,
    scenes: Vec<String>,
}

#[derive(Deserialize, Eq, PartialEq, Hash)]
#[serde(rename_all = "camelCase")]
enum Stop {
    Scene(String),
    Choice(String),
}

struct Visit<'a> {
    scene: usize,
    state: Rc<State<'a>>,
    depth: usize,
    progress: usize,
    via: Option<(usize, &'a str)>,
}

// This reverse pass is only a pruning hint. In particular a scene with
// locked exits isn't an ending. All returned choices pass the real guards.
fn leading_to(incoming: &[Vec<usize>], mut pending: Vec<usize>) -> Vec<bool> {
    let mut reaches = vec![false; incoming.len()];
    for &scene in &pending {
        reaches[scene] = true;
    }
    while let Some(at) = pending.pop() {
        for &origin in &incoming[at] {
            if !reaches[origin] {
                reaches[origin] = true;
                pending.push(origin);
            }
        }
    }
    reaches
}

pub(crate) fn plan(req: Request) -> Result<Value> {
    req.project.validate()?;
    search(req)
}

// The verified menu projection has no script bodies and can exceed the
// limits for a Full draft. Always start at the stored entry in this mode.
pub(crate) fn paged(project: Project, plan: PagedPlan) -> Result<Value> {
    search(Request {
        project,
        prefix: None,
        stops: plan.stops,
        avoid: plan.avoid,
        ending: plan.ending,
    })
}

fn search(req: Request) -> Result<Value> {
    let Request {
        project,
        prefix,
        stops,
        avoid,
        ending,
    } = req;
    if stops.len() > 32 || avoid.len() > 32 || (stops.is_empty() && !ending) {
        return Err(Invalid("Invalid path requirements"));
    }
    let scenes = &project.scenes;
    let ids: HashMap<_, _> = scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.as_str(), i))
        .collect();
    let mut graph = Graph::for_analysis(&project);
    for stop in stops.iter().chain(&avoid) {
        match stop {
            Stop::Scene(id) if ids.contains_key(id.as_str()) => (),
            Stop::Choice(id) if graph.links.contains_key(id.as_str()) => (),
            _ => return Err(Invalid("Unknown path requirement")),
        }
    }
    let mut excluded = HashSet::new();
    let mut skipped = HashSet::new();
    for stop in &avoid {
        match stop {
            Stop::Scene(id) => {
                excluded.insert(ids[id.as_str()]);
            }
            Stop::Choice(id) => {
                skipped.insert(id.as_str());
            }
        }
    }
    let mut first = graph.entry;
    let mut state = State::default();
    let mut offset = 0;
    let mut progress = 0;
    if let Some(prefix) = &prefix {
        let route = &prefix.route;
        let trace = script_path::trace(&project, route, &prefix.scenes, None, false)?;
        if trace.stop.is_some() {
            return Err(Invalid("The starting path has changed"));
        }
        // Seed the reduced graph separately: its choice tokens expire in
        // topological order instead of accumulating throughout playback.
        state = graph.initial_state(&route.initial, &route.initial_values)?;
        for id in &route.path {
            graph.links[id.as_str()].apply(&mut state, |_, _, _| {});
        }
        first = *trace.visits.last().expect("a valid path has a start");
        offset = route.path.len();
    } else {
        if excluded.contains(&first) {
            return Ok(json!({"outcome":"unreachable","states":0,"path":[],"steps":[]}));
        }
        if matches!(stops.first(), Some(Stop::Scene(id)) if id == &scenes[first].id) {
            progress = 1;
        }
    }
    let mut incoming = vec![vec![]; scenes.len()];
    let mut links = vec![vec![]; scenes.len()];
    let mut endings = vec![];
    for (i, s) in scenes.iter().enumerate() {
        if s.choices.is_empty() {
            endings.push(i);
        }
        for choice in &s.choices {
            let id = choice.id.as_str();
            let link = &graph.links[id];
            if skipped.contains(id) || excluded.contains(&link.target) {
                continue;
            }
            incoming[link.target].push(i);
            links[i].push((id, link));
        }
    }
    let mut reach: Vec<_> = stops
        .iter()
        .map(|stop| {
            let scene = match stop {
                Stop::Scene(id) => ids[id.as_str()],
                Stop::Choice(id) => graph.links[id.as_str()].source,
            };
            leading_to(&incoming, vec![scene])
        })
        .collect();
    if ending {
        reach.push(leading_to(&incoming, endings));
    }

    let state = Rc::new(state);
    let mut seen = HashSet::from([(first, progress, state.clone())]);
    let mut visits = vec![Visit {
        scene: first,
        state,
        depth: offset,
        progress,
        via: None,
    }];
    let mut budget = SearchBudget::new();
    let mut cursor = 0;
    let mut best = 0;
    let mut outcome = "unreachable";
    'search: while cursor < visits.len() {
        let current = &visits[cursor];
        let source = current.scene;
        let done = current.progress;
        if done == stops.len() && (!ending || scenes[source].choices.is_empty()) {
            best = cursor;
            outcome = "found";
            break;
        }
        if reach[done][source] {
            let state = current.state.clone();
            let depth = current.depth;
            for &(id, link) in &links[source] {
                let next = match budget.follow(link, &state, visits.len()) {
                    Ok(Some(next)) if depth < MAX_LINES => Rc::new(next),
                    Ok(None) => continue,
                    _ => {
                        outcome = "limit";
                        break 'search;
                    }
                };
                let mut progress = done;
                if matches!(stops.get(progress), Some(Stop::Choice(key)) if key == id) {
                    progress += 1;
                }
                if matches!(stops.get(progress), Some(Stop::Scene(key)) if key == &scenes[link.target].id)
                {
                    progress += 1;
                }
                if !seen.insert((link.target, progress, next.clone())) {
                    continue;
                }
                let idx = visits.len();
                visits.push(Visit {
                    scene: link.target,
                    state: next,
                    depth: depth + 1,
                    progress,
                    via: Some((cursor, id)),
                });
                if progress > visits[best].progress {
                    best = idx;
                }
                // A later expansion may hit a budget before dequeuing this
                // answer. FIFO discovery already certifies its minimal length.
                if progress == stops.len() && (!ending || scenes[link.target].choices.is_empty()) {
                    best = idx;
                    outcome = "found";
                    break 'search;
                }
            }
        }
        cursor += 1;
    }

    let mut path = vec![];
    let mut steps = vec![0; visits[best].progress];
    while let Some((parent, id)) = visits[best].via {
        let prev = &visits[parent];
        let node = &visits[best];
        for i in prev.progress..node.progress {
            steps[i] = match stops[i] {
                Stop::Choice(_) => prev.depth,
                Stop::Scene(_) => node.depth,
            };
        }
        path.push(id);
        best = parent;
    }
    path.reverse();
    Ok(json!({"outcome":outcome,"states":visits.len(),"path":path,"steps":steps}))
}
