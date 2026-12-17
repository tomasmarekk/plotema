//! Guarded scene reachability and compact, replayable evidence shared by
//! editorial checks. Explore each rule independently over this state graph.
use super::{Graph, MAX_STATES, SearchBudget, State, begin};
use crate::{Error::Invalid, Result, model::Project};
use serde::{Deserialize, Serialize};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    hash::Hash,
};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub(super) enum Reading {
    Outline,
    Paths,
}

pub(super) type Places<'a> = HashMap<&'a str, (usize, usize)>;

pub(super) fn places(project: &Project) -> Places<'_> {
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

// Each earlier visit runs to its end, even on a return to the same scene.
pub(super) fn prior_visits(
    project: &Project,
    mode: Reading,
    target: usize,
    start: Option<&str>,
    path: &[String],
    initial: &[String],
    initial_values: &BTreeMap<String, i32>,
) -> Result<Vec<usize>> {
    if mode == Reading::Outline {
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
    let (graph, mut scene, mut state) = begin(project, start, path, initial, initial_values)?;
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

#[derive(Default)]
pub(super) struct Node<'a> {
    pub scene: usize,
    pub edges: Vec<(usize, &'a str)>,
    pub expanded: bool,
}

// A cutoff leaves the unexpanded frontier explicitly unknown.
pub(super) fn reachable<'a, I: Iterator<Item = &'a str>>(
    graph: &Graph<'a>,
    choices: impl Fn(usize) -> I,
) -> Vec<Node<'a>> {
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
        for id in choices(source) {
            let link = &graph.links[id];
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
            nodes[cursor].edges.push((index, id));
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

#[derive(Serialize)]
pub(super) struct Prefix<'a> {
    pub parent: usize,
    pub choice: &'a str,
}

pub(super) struct Paths<'a> {
    pub nodes: Vec<Node<'a>>,
    pub slots: Vec<Option<Prefix<'a>>>,
    prefixes: HashMap<(usize, &'a str), usize>,
    pub remaining: usize,
}

impl<'a> Paths<'a> {
    pub fn new() -> Self {
        Self {
            nodes: Vec::new(),
            slots: vec![None],
            prefixes: HashMap::new(),
            remaining: 2_000_000,
        }
    }
    pub fn prepare(&mut self, project: &'a Project) {
        if self.nodes.is_empty() {
            self.nodes = reachable(&Graph::for_analysis(project), |source| {
                project.scenes[source].choices.iter().map(|c| c.id.as_str())
            });
        }
    }

    // Explore a single independent editorial state alongside the guarded
    // player. Actions arrive in script order as (scene, result index, action).
    // Each observation selects the success or failure slot for its first proof.
    pub fn explore<T: Copy + Eq + Hash, A: Copy, R>(
        &mut self,
        initial: T,
        actions: impl Iterator<Item = (usize, usize, A)>,
        rows: &mut [R],
        observe: impl for<'r> Fn(A, &mut T, &'r mut R) -> &'r mut Option<usize>,
    ) -> bool {
        let mut by_scene: HashMap<usize, Vec<_>> = HashMap::new();
        for (scene, index, action) in actions {
            by_scene.entry(scene).or_default().push((index, action));
        }
        let mut seen = HashSet::from([(0usize, initial)]);
        let mut steps = vec![Step::first(initial)];
        let mut cursor = 0;
        while cursor < steps.len() {
            let node = steps[cursor].node;
            let mut value = steps[cursor].mask;
            let actions = by_scene.get(&self.nodes[node].scene);
            let work = 1 + actions.map_or(0, Vec::len) + self.nodes[node].edges.len();
            let Some(left) = self.remaining.checked_sub(work) else {
                return false;
            };
            self.remaining = left;
            for &(index, action) in actions.into_iter().flatten() {
                let slot = observe(action, &mut value, &mut rows[index]);
                if slot.is_none() {
                    *slot = self.witness(&mut steps, cursor);
                    if slot.is_none() {
                        return false;
                    }
                }
            }
            // Beyond an unexpanded node a shorter witness could exist.
            if !self.nodes[node].expanded {
                return false;
            }
            for &(next, choice) in &self.nodes[node].edges {
                if seen.insert((next, value)) {
                    if steps.len() >= MAX_STATES {
                        return false;
                    }
                    steps.push(Step::next(next, value, cursor, choice));
                }
            }
            cursor += 1;
        }
        true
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
                self.slots.push(Some(Prefix { parent, choice }));
                self.prefixes.insert((parent, choice), slot);
                parent = slot;
            }
            steps[index].published = Some(parent);
        }
        Some(parent)
    }
}
