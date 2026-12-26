//! Which beats can a reader miss on the way to an actual ending?
//! Reaching a blocked choice or looping forever never completes a route.
use super::{
    Graph,
    guarded::{self, Node, Step},
};
use crate::{
    Error::Invalid,
    Result,
    bible::{AnchorKind, Beat},
    model::Project,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, VecDeque};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    #[serde(default)]
    ending_ids: Vec<String>,
    beat_id: Option<String>,
}

#[derive(Clone, Copy, Hash, PartialEq, Eq)]
enum Place<'a> {
    Scene(usize),
    Exit(&'a str),
}

fn placement<'a>(beat: &'a Beat, scenes: &HashMap<&str, usize>) -> Option<Place<'a>> {
    let scene = beat.scene_id.as_deref()?;
    Some(match beat.anchored(AnchorKind::Choice) {
        Some(id) => Place::Exit(id),
        None => Place::Scene(scenes[scene]),
    })
}

// Two independent facts per placement. A merge can have both a history
// containing the beat and a history avoiding it. No cross-product is needed.
#[derive(Clone, Copy, Default, PartialEq, Eq)]
struct Visits {
    hit: u64,
    miss: u64,
}

impl Visits {
    fn enter(self, mask: u64) -> Self {
        Self {
            hit: self.hit | (self.miss & mask),
            miss: self.miss & !mask,
        }
    }
    fn merge(&mut self, other: Self) -> bool {
        let old = *self;
        self.hit |= other.hit;
        self.miss |= other.miss;
        *self != old
    }
    fn label(self, bit: u64, complete: bool) -> &'static str {
        match (self.hit & bit != 0, self.miss & bit != 0) {
            (true, true) => "sometimes",
            _ if !complete => "unknown",
            (true, false) => "always",
            (false, true) => "never",
            (false, false) => "noEnding",
        }
    }
}

struct Search<'a> {
    nodes: Vec<Node<'a>>,
    terminals: Vec<bool>,
    complete: bool,
}

impl<'a> Search<'a> {
    fn new(project: &'a Project, ending: Option<usize>) -> Self {
        let graph = Graph::for_analysis(project);
        let nodes = match ending {
            Some(scene) => {
                let choices = super::relevant_choices(project, &graph, scene);
                guarded::reachable(&graph, |source| choices[source].iter().copied())
            }
            None => guarded::reachable(&graph, |source| {
                project.scenes[source].choices.iter().map(|c| c.id.as_str())
            }),
        };
        let complete = nodes.iter().all(|n| n.expanded);
        let terminals = project
            .scenes
            .iter()
            .map(|s| s.choices.is_empty())
            .collect();
        Self {
            nodes,
            terminals,
            complete,
        }
    }

    // Propagate a batch of 64 placements to a fixed point, including returns
    // through cycles. Charge repeated edges as well as first visits.
    fn batch(
        &self,
        places: &[Place],
        endings: &[usize],
        budget: &mut usize,
    ) -> (Vec<Visits>, bool) {
        let mut output = vec![Visits::default(); endings.len() + 1];
        if *budget == 0 {
            return (output, false);
        }
        let bits: HashMap<_, _> = places
            .iter()
            .enumerate()
            .map(|(i, p)| (*p, 1u64 << i))
            .collect();
        let mut reached = vec![Visits::default(); self.nodes.len()];
        let mut queued = vec![false; self.nodes.len()];
        let mut queue = VecDeque::from([0usize]);
        reached[0].miss = u64::MAX >> (64 - places.len());
        while let Some(i) = queue.pop_front() {
            queued[i] = false;
            let node = &self.nodes[i];
            let Some(left) = budget.checked_sub(1 + node.edges.len()) else {
                *budget = 0;
                return (output, false);
            };
            *budget = left;
            let current = reached[i].enter(*bits.get(&Place::Scene(node.scene)).unwrap_or(&0));
            if self.terminals[node.scene] {
                output[0].merge(current);
                if let Some(col) = endings.iter().position(|&s| s == node.scene) {
                    output[col + 1].merge(current);
                }
            }
            for &(next, choice) in &node.edges {
                let arrival = current.enter(*bits.get(&Place::Exit(choice)).unwrap_or(&0));
                if reached[next].merge(arrival) && !queued[next] {
                    queued[next] = true;
                    queue.push_back(next);
                }
            }
        }
        (output, self.complete)
    }

    // Only an inspected cell needs concrete paths. Breadth-first order yields
    // one shortest witness per outcome, with at most two visits per game state.
    fn examples(&self, place: Place, ending: Option<usize>) -> Value {
        let mut visited = vec![[false; 2]; self.nodes.len()];
        let initial = Place::Scene(self.nodes[0].scene) == place;
        let mut steps = vec![Step::first(initial)];
        visited[0][initial as usize] = true;
        let mut paths = [None, None];
        let mut cursor = 0;
        while cursor < steps.len() {
            let node = &self.nodes[steps[cursor].node];
            let hit = steps[cursor].mask;
            let slot = &mut paths[hit as usize];
            if slot.is_none()
                && self.terminals[node.scene]
                && ending.is_none_or(|s| s == node.scene)
            {
                let mut path = Vec::new();
                let mut i = cursor;
                while i != 0 {
                    path.push(steps[i].choice);
                    i = steps[i].parent;
                }
                path.reverse();
                *slot = Some(path);
                if paths.iter().all(Option::is_some) {
                    break;
                }
            }
            for &(next, id) in &node.edges {
                let seen = hit
                    || place == Place::Exit(id)
                    || place == Place::Scene(self.nodes[next].scene);
                if !visited[next][seen as usize] {
                    visited[next][seen as usize] = true;
                    steps.push(Step::next(next, seen, cursor, id));
                }
            }
            cursor += 1;
        }
        let [without, with] = paths;
        let visits = Visits {
            hit: with.is_some() as u64,
            miss: without.is_some() as u64,
        };
        json!({"withBeat":with, "withoutBeat":without, "status":visits.label(1, self.complete), "complete":self.complete})
    }
}

pub(crate) fn report(req: Request) -> Result<Value> {
    req.project.validate()?;
    evaluate(req)
}

// The paged reader has verified every anchor. Scene and line beats both
// count on arrival, so the complete menus suffice without paragraph bodies.
pub(crate) fn paged(project: Project) -> Result<Value> {
    evaluate(Request {
        project,
        ending_ids: Vec::new(),
        beat_id: None,
    })
}

fn evaluate(req: Request) -> Result<Value> {
    let Request {
        project,
        ending_ids,
        beat_id,
    } = req;
    let scenes: HashMap<_, _> = project
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.as_str(), i))
        .collect();
    let mut endings = Vec::new();
    if ending_ids.len() > if beat_id.is_some() { 1 } else { 2 } {
        return Err(Invalid("Too many endings"));
    }
    for id in &ending_ids {
        let &scene = scenes.get(id.as_str()).ok_or(Invalid("Unknown ending"))?;
        if !project.scenes[scene].choices.is_empty() || endings.contains(&scene) {
            return Err(Invalid("Choose distinct ending scenes"));
        }
        endings.push(scene);
    }
    let mut beats = project.storylines.iter().flatten().flat_map(|s| &s.beats);
    if let Some(id) = beat_id {
        let place = beats
            .find(|b| b.id == id)
            .and_then(|b| placement(b, &scenes))
            .ok_or(Invalid("Choose a placed beat"))?;
        let ending = endings.first().copied();
        return Ok(Search::new(&project, ending).examples(place, ending));
    }

    let mut positions = Vec::new();
    let mut index = HashMap::new();
    let rows: Vec<_> = beats
        .map(|b| {
            let position = placement(b, &scenes).map(|place| {
                *index.entry(place).or_insert_with(|| {
                    positions.push(place);
                    positions.len() - 1
                })
            });
            (&b.id, position)
        })
        .collect();
    let search = Search::new(&project, None);
    let mut budget = 12_000_000;
    let mut statuses = Vec::with_capacity(positions.len());
    let mut complete = search.complete;
    for chunk in positions.chunks(64) {
        let (cols, done) = search.batch(chunk, &endings, &mut budget);
        complete &= done;
        for i in 0..chunk.len() {
            statuses.push(
                cols.iter()
                    .map(|v| v.label(1 << i, done))
                    .collect::<Vec<_>>(),
            );
        }
    }
    let unplaced = vec!["unplaced"; endings.len() + 1];
    let results: Vec<_> = rows
        .into_iter()
        .map(|(id, position)| {
            let cells = position.map(|i| &statuses[i]).unwrap_or(&unplaced);
            json!({"beatId":id,"cells":cells})
        })
        .collect();
    let mut report = json!({"complete":complete});
    report["results"] = Value::Array(results);
    Ok(report)
}
