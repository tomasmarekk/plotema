//! Structural relationship arrivals with optional playable route checks.
//! Every reachable turn is a possible origin until the next turn on a path.
//! Walk backwards from the queried scene and stop each branch at the first
//! such origin. The queried scene's own turn applies only on a return visit.
use super::{Invalid, Project, Result};
use crate::graph::relationship::{Arrival, Check};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet, VecDeque};

const WORK: usize = 4_000_000;
const STATES: usize = 512;
const PATH_STEPS: usize = 32_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    scene_id: String,
    #[serde(default)]
    playable: bool,
    relationship_id: Option<String>,
}

#[derive(Clone, Copy)]
struct Edge<'a> {
    scene: usize,
    choice: &'a str,
}

struct Routes<'a> {
    indices: HashMap<&'a str, usize>,
    entry: usize,
    incoming: Vec<Vec<Edge<'a>>>,
    prefix: Vec<Option<Edge<'a>>>,
    suffix: Vec<Option<Edge<'a>>>,
}

impl<'a> Routes<'a> {
    fn new(project: &'a Project) -> Self {
        let scenes = &project.scenes;
        let indices: HashMap<_, _> = scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id.as_str(), i))
            .collect();
        let entry = project
            .start_scene_id
            .as_deref()
            .map_or(0, |id| indices[id]);
        let mut incoming = vec![vec![]; scenes.len()];
        let mut prefix = vec![None; scenes.len()];
        let mut queue = VecDeque::from([entry]);
        // Only add reverse edges from reachable sources. The forward BFS
        // also records one shortest path from the start to each turn.
        while let Some(scene) = queue.pop_front() {
            for choice in &scenes[scene].choices {
                let target = indices[choice.target.as_str()];
                let edge = Edge {
                    scene,
                    choice: &choice.id,
                };
                incoming[target].push(edge);
                if target != entry && prefix[target].is_none() {
                    prefix[target] = Some(edge);
                    queue.push_back(target);
                }
            }
        }
        Self {
            indices,
            entry,
            incoming,
            prefix,
            suffix: vec![None; scenes.len()],
        }
    }

    fn reachable(&self, scene: usize) -> bool {
        scene == self.entry || self.prefix[scene].is_some()
    }

    fn witness(&self, origin: usize, target: usize, available: usize) -> Option<Vec<&'a str>> {
        let mut path = Vec::new();
        let mut at = origin;
        while let Some(edge) = self.prefix[at] {
            if path.len() == available {
                return None;
            }
            path.push(edge.choice);
            at = edge.scene;
        }
        path.reverse();
        at = origin;
        // The last turn can be in the queried scene itself; the suffix in
        // that case is a nonempty cycle. A direct initial arrival is handled
        // separately and has no suffix.
        loop {
            let edge = self.suffix[at]?;
            if path.len() == available {
                return None;
            }
            path.push(edge.choice);
            at = edge.scene;
            if at == target {
                return Some(path);
            }
        }
    }

    fn origins(
        &mut self,
        target: usize,
        turns: &HashMap<usize, &'a str>,
        limits: &mut Limits,
        minimum: usize,
    ) -> Vec<Arrival<'a>> {
        let mut queue = VecDeque::from([target]);
        let mut seen = HashSet::new();
        if !turns.contains_key(&target) {
            seen.insert(target);
        }
        let mut found = Vec::new();
        if target == self.entry {
            found.push((None, target));
        }
        'search: while let Some(scene) = queue.pop_front() {
            for edge in &self.incoming[scene] {
                if limits.work == 0 {
                    limits.truncated = true;
                    break 'search;
                }
                limits.work -= 1;
                let previous = edge.scene;
                if !seen.insert(previous) {
                    continue;
                }
                self.suffix[previous] = Some(Edge {
                    scene,
                    choice: edge.choice,
                });
                if let Some(&turn) = turns.get(&previous) {
                    found.push((Some(turn), previous));
                } else {
                    if previous == self.entry {
                        found.push((None, previous));
                    }
                    // Incoming loops through the entry may have passed a
                    // turn. Do not stop at the initial state.
                    queue.push_back(previous);
                }
                if found.len() > limits.states && found.len() >= minimum {
                    limits.truncated = true;
                    break 'search;
                }
            }
        }
        if found.len() < minimum || limits.states < minimum {
            return Vec::new();
        }
        found.sort_by_key(|(id, _)| id.is_some());
        found.truncate(limits.states);
        limits.states -= found.len();
        found
            .into_iter()
            .map(|(id, origin)| {
                let path = if id.is_none() && origin == target {
                    Some(vec![])
                } else {
                    self.witness(origin, target, limits.steps)
                };
                if let Some(path) = &path {
                    limits.steps -= path.len();
                } else {
                    limits.truncated = true;
                }
                Arrival::new(id, path)
            })
            .collect()
    }
}

struct Limits {
    work: usize,
    states: usize,
    steps: usize,
    truncated: bool,
}

pub(crate) fn analyze(
    Request {
        project,
        scene_id,
        playable,
        relationship_id,
    }: Request,
) -> Result<Value> {
    project.validate()?;
    let mut routes = Routes::new(&project);
    let &target = routes
        .indices
        .get(scene_id.as_str())
        .ok_or(Invalid("Unknown relationship scene"))?;
    let mut variants = Vec::new();
    let mut limits = Limits {
        work: WORK,
        states: STATES,
        steps: PATH_STEPS,
        truncated: false,
    };
    let all = project.relationships.as_deref().unwrap_or_default();
    let (relationships, minimum) = if let Some(id) = relationship_id {
        let link = all
            .iter()
            .find(|r| r.id == id)
            .ok_or(Invalid("Unknown relationship"))?;
        (std::slice::from_ref(link), 1)
    } else {
        (all, 2)
    };
    if routes.reachable(target) {
        let mut check = None;
        for relationship in relationships {
            let mut turns = HashMap::new();
            for turn in relationship.turns.as_deref().unwrap_or_default() {
                if let Some(&scene) = turn
                    .scene_id
                    .as_deref()
                    .and_then(|id| routes.indices.get(id))
                    && routes.reachable(scene)
                {
                    turns.insert(scene, turn.id.as_str());
                }
            }
            if minimum == 2 && turns.is_empty() {
                continue;
            }
            if limits.states < minimum || limits.work == 0 {
                limits.truncated = true;
                break;
            }
            let mut states = routes.origins(target, &turns, &mut limits, minimum);
            if !states.is_empty() {
                if playable
                    && !check
                        .get_or_insert_with(|| Check::new(&project, target))
                        .verify(&turns, &mut states, &mut limits.steps)
                {
                    limits.truncated = true;
                }
                variants.push(json!({"relationshipId":relationship.id,"states":states}));
            }
        }
    }
    Ok(json!({"variants":variants,"truncated":limits.truncated}))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::hash_map::Entry;

    fn project(mask: usize) -> Project {
        let scenes=(0..3).map(|from|{
            let choices=(0..3).filter(|to|mask & (1usize << (from*3+to))!=0)
                .map(|to|json!({"id":format!("{from}-{to}"),"target":to.to_string(),"condition":"","effect":"","label":""}))
                .collect::<Vec<_>>();
            json!({"title":"Test","id":from.to_string(),"heading":"","notes":"","status":"draft",
                "synopsis":"","blocks":[],"choices":choices})
        }).collect::<Vec<_>>();
        serde_json::from_value(json!({"title":"Test","id":"p","scenes":scenes,
            "characters":[],"revision":0,"updatedAt":0}))
        .unwrap()
    }

    #[test]
    fn reverse_witnesses_match_forward_state_search_on_every_three_scene_graph() {
        // Includes all combinations of loops, returns to entry, disconnected
        // regions and conflicting origins. Use an independent full state BFS.
        for mask in 0..512 {
            let project = project(mask);
            let mut routes = Routes::new(&project);
            for assignment in 0..8 {
                let turns = HashMap::from([(0, "a"), (1, "b"), (2, "c")])
                    .into_iter()
                    .filter(|(i, _)| assignment & (1usize << i) != 0)
                    .collect::<HashMap<_, _>>();
                let mut distances = HashMap::from([((0, None), 0usize)]);
                let mut queue = VecDeque::from([(0usize, None)]);
                while let Some((from, origin)) = queue.pop_front() {
                    let length = distances[&(from, origin)];
                    let after = turns.get(&from).copied().or(origin);
                    for choice in &project.scenes[from].choices {
                        let next = (choice.target.parse::<usize>().unwrap(), after);
                        if let Entry::Vacant(slot) = distances.entry(next) {
                            slot.insert(length + 1);
                            queue.push_back(next);
                        }
                    }
                }
                for target in 0..3 {
                    let mut limits = Limits {
                        work: 100,
                        states: 100,
                        steps: 100,
                        truncated: false,
                    };
                    let states = routes.origins(target, &turns, &mut limits, 2);
                    assert!(!limits.truncated);
                    let mut expected = distances
                        .iter()
                        .filter(|((scene, _), _)| *scene == target)
                        .map(|((_, turn), &distance)| (*turn, distance))
                        .collect::<HashMap<_, _>>();
                    if expected.len() <= 1 {
                        assert!(states.is_empty());
                        continue;
                    }
                    for state in states {
                        let path = state.path.unwrap();
                        let mut scene = 0usize;
                        let mut origin = None;
                        for &step in &path {
                            origin = turns.get(&scene).copied().or(origin);
                            let choice = project.scenes[scene]
                                .choices
                                .iter()
                                .find(|c| c.id == step)
                                .unwrap();
                            scene = choice.target.parse().unwrap();
                        }
                        assert_eq!(scene, target);
                        assert_eq!(origin, state.turn_id);
                        assert_eq!(expected.remove(&origin), Some(path.len()));
                    }
                    assert!(expected.is_empty());
                }
            }
        }
    }
}
