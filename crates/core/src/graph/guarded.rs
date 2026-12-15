//! Guarded scene reachability and compact, replayable evidence shared by
//! editorial checks. Explore each rule independently over this state graph.
use super::{Graph, MAX_STATES, SearchBudget, State};
use crate::model::Project;
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Reading {
    Outline,
    Paths,
}

#[derive(Default)]
pub(super) struct Node<'a> {
    pub scene: usize,
    pub edges: Vec<(usize, &'a str)>,
    pub expanded: bool,
}

// A cutoff leaves the unexpanded frontier explicitly unknown.
fn reachable(project: &Project) -> Vec<Node<'_>> {
    let graph = Graph::for_analysis(project);
    let mut budget = SearchBudget::new();
    let mut states = vec![(graph.entry, State::default())];
    let mut seen = HashMap::from([(states[0].clone(), 0)]);
    let mut nodes = vec![Node {
        scene: graph.entry,
        ..Default::default()
    }];
    let mut cursor = 0;
    'search: while cursor < states.len() {
        let (source, current) = states[cursor].clone();
        for choice in &project.scenes[source].choices {
            let link = &graph.links[choice.id.as_str()];
            let next = match budget.follow(link, &current, states.len()) {
                Ok(Some(next)) => next,
                Ok(None) => continue,
                Err(()) => break 'search,
            };
            let state = (link.target, next);
            let index = *seen.entry(state.clone()).or_insert_with(|| {
                let index = states.len();
                states.push(state);
                nodes.push(Node {
                    scene: link.target,
                    ..Default::default()
                });
                index
            });
            nodes[cursor].edges.push((index, &choice.id));
        }
        nodes[cursor].expanded = true;
        cursor += 1;
    }
    nodes
}

pub(super) struct Step<'a, T> {
    pub node: usize,
    pub mask: T,
    pub parent: usize,
    pub choice: &'a str,
    published: Option<usize>,
}

impl<'a, T> Step<'a, T> {
    pub fn first(mask: T) -> Self {
        Self {
            node: 0,
            mask,
            parent: 0,
            choice: "",
            published: Some(0),
        }
    }
    pub fn next(node: usize, mask: T, parent: usize, choice: &'a str) -> Self {
        Self {
            node,
            mask,
            parent,
            choice,
            published: None,
        }
    }
}

pub(super) struct Paths<'a> {
    pub nodes: Vec<Node<'a>>,
    pub slots: Vec<Value>,
    prefixes: HashMap<(usize, &'a str), usize>,
    pub remaining: usize,
}

impl<'a> Paths<'a> {
    pub fn new() -> Self {
        Self {
            nodes: Vec::new(),
            slots: vec![Value::Null],
            prefixes: HashMap::new(),
            remaining: 2_000_000,
        }
    }
    pub fn prepare(&mut self, project: &'a Project) {
        if self.nodes.is_empty() {
            self.nodes = reachable(project);
        }
    }

    // Reconstruct each search edge at most once even when thousands of
    // events share a scene or successive scenes need long, overlapping paths.
    // Share route prefixes across rules. Slot zero is the entry scene.
    pub fn witness<T>(&mut self, steps: &mut [Step<'a, T>], mut i: usize) -> Option<usize> {
        let mut path = Vec::new();
        let mut parent = loop {
            if let Some(slot) = steps[i].published {
                break slot;
            }
            path.push(i);
            i = steps[i].parent;
        };
        for index in path.into_iter().rev() {
            let choice = steps[index].choice;
            if let Some(&known) = self.prefixes.get(&(parent, choice)) {
                parent = known;
            } else {
                if self.slots.len() >= MAX_STATES {
                    return None;
                }
                let slot = self.slots.len();
                self.slots.push(json!({"parent":parent,"choice":choice}));
                self.prefixes.insert((parent, choice), slot);
                parent = slot;
            }
            steps[index].published = Some(parent);
        }
        Some(parent)
    }
}
