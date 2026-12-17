//! Verify structural arrivals with the same requirements and effects as play.
//! A locked shortcut is evidence about one route, never about the whole draft.
use super::{
    Graph, MAX_STATES, State,
    guarded::{self, Node, Step},
    relevant_choices,
};
use crate::model::Project;
use serde::Serialize;
use std::collections::{HashMap, HashSet};

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Status {
    Playable,
    Locked,
    Unknown,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Arrival<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub turn_id: Option<&'a str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<Vec<&'a str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    status: Option<Status>,
    #[serde(skip_serializing_if = "Option::is_none")]
    blocked_at: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    alternative: Option<Vec<&'a str>>,
}

impl<'a> Arrival<'a> {
    pub fn new(turn_id: Option<&'a str>, path: Option<Vec<&'a str>>) -> Self {
        Self {
            turn_id,
            path,
            status: None,
            blocked_at: None,
            alternative: None,
        }
    }
}

pub(crate) struct Check<'a> {
    project: &'a Project,
    target: usize,
    graph: Graph<'a>,
    nodes: Vec<Node<'a>>,
    work: usize,
}

impl<'a> Check<'a> {
    pub fn new(project: &'a Project, target: usize) -> Self {
        Self {
            project,
            target,
            graph: Graph::for_analysis(project),
            nodes: Vec::new(),
            work: 2_000_000,
        }
    }

    fn blocked_at(&self, path: &[&str]) -> Option<usize> {
        let mut state = State::default();
        for (i, &id) in path.iter().enumerate() {
            let link = &self.graph.links[id];
            if !link.allowed(&state) {
                return Some(i);
            }
            link.apply(&mut state, |_, _, _| {});
        }
        None
    }

    // Direct checks cost at most the shared output budget. Explore the guarded
    // graph once, only if a shortest structural path actually fails to replay.
    pub fn verify(
        &mut self,
        turns: &HashMap<usize, &'a str>,
        arrivals: &mut [Arrival<'a>],
        remaining: &mut usize,
    ) -> bool {
        let mut pending = HashMap::new();
        let mut complete = true;
        for (i, arrival) in arrivals.iter_mut().enumerate() {
            arrival.status = Some(Status::Unknown);
            if let Some(path) = &arrival.path {
                arrival.blocked_at = self.blocked_at(path);
                if arrival.blocked_at.is_some() {
                    pending.insert(arrival.turn_id, i);
                } else {
                    arrival.status = Some(Status::Playable);
                }
            } else {
                complete = false;
            }
        }
        if pending.is_empty() {
            return complete;
        }
        if self.nodes.is_empty() {
            let choices = relevant_choices(self.project, &self.graph, self.target);
            self.nodes = guarded::reachable(&self.graph, |source| choices[source].iter().copied());
        }

        // The same game state can have different histories. Track just the
        // current relationship's last turn, including a return to the target.
        let mut seen = HashSet::from([(0, None)]);
        let mut steps = vec![Step::first(None)];
        let mut cursor = 0;
        while cursor < steps.len() {
            let node = &self.nodes[steps[cursor].node];
            let incoming = steps[cursor].mask;
            if node.scene == self.target
                && let Some(index) = pending.remove(&incoming)
            {
                let arrival = &mut arrivals[index];
                arrival.status = Some(Status::Playable);
                let mut path = Vec::new();
                let mut i = cursor;
                while i != 0 && path.len() < *remaining {
                    path.push(steps[i].choice);
                    i = steps[i].parent;
                }
                if i == 0 {
                    path.reverse();
                    *remaining -= path.len();
                    arrival.alternative = Some(path);
                } else {
                    complete = false;
                }
                if pending.is_empty() {
                    return complete;
                }
            }
            if !node.expanded {
                return false;
            }
            let Some(work) = self.work.checked_sub(1 + node.edges.len()) else {
                return false;
            };
            self.work = work;
            let outgoing = turns.get(&node.scene).copied().or(incoming);
            for &(next, choice) in &node.edges {
                if seen.insert((next, outgoing)) {
                    if steps.len() >= MAX_STATES {
                        return false;
                    }
                    steps.push(Step::next(next, outgoing, cursor, choice));
                }
            }
            cursor += 1;
        }
        for index in pending.into_values() {
            arrivals[index].status = Some(Status::Locked);
        }
        complete
    }
}
