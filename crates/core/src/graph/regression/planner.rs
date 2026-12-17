//! Plan additional default-start tests against coverage on the current draft.
//! Keep one shortest prefix to each guarded state. An edge back to a known
//! state can still be the only way to exercise that decision.
mod continuity;

use super::{
    Baseline, CASE_OBSERVATIONS, CASE_STEPS, Engine, Graph, Project, Result, Route, SearchBudget,
    State, compare, draft, try_capture,
};
use crate::graph::continuity_suite::{Origin, ReadingValue};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};

const BATCH: usize = 16;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Focus {
    Choices,
    Scenes,
    Endings,
    Guards,
    Continuity,
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Scene,
    Taken,
    Allowed,
    Denied,
    Met,
    Mismatch,
}

#[derive(Serialize)]
pub(crate) struct Target<'a> {
    kind: Kind,
    #[serde(skip_serializing_if = "str::is_empty")]
    id: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    rule: Option<crate::graph::continuity_suite::Rule<'a>>,
    covered: bool,
    found: bool,
}

struct Goals<'a> {
    targets: Vec<Target<'a>>,
    slots: HashMap<(Kind, &'a str), usize>,
}

impl<'a> Goals<'a> {
    fn new(project: &'a Project, focus: Focus, coverage: &compare::Coverage<'_>) -> Self {
        let mut slots = HashMap::new();
        let mut targets = Vec::new();
        let mut add = |kind, id: &'a str, covered: bool| {
            slots.insert((kind, id), targets.len());
            targets.push(Target {
                kind,
                id,
                rule: None,
                covered,
                found: covered,
            });
        };
        for s in &project.scenes {
            if focus == Focus::Scenes || (focus == Focus::Endings && s.choices.is_empty()) {
                add(Kind::Scene, &s.id, coverage.scenes.contains(s.id.as_str()));
            }
            for c in &s.choices {
                if focus == Focus::Choices {
                    add(Kind::Taken, &c.id, coverage.taken.contains(c.id.as_str()));
                } else if focus == Focus::Guards
                    && (c.once
                        || c.prior.is_some()
                        || !c.condition.trim().is_empty()
                        || c.logic.as_ref().is_some_and(|l| !l.tests.is_empty()))
                {
                    add(
                        Kind::Allowed,
                        &c.id,
                        coverage.allowed.contains(c.id.as_str()),
                    );
                    add(Kind::Denied, &c.id, coverage.denied.contains(c.id.as_str()));
                }
            }
        }
        Self { slots, targets }
    }
    // The same guarded menu may occur on multiple visits with different
    // outcomes. Point to the first actual visit for each outcome, including
    // the final menu if the search stopped partway through enumerating it.
    fn witnesses(&mut self, baseline: &Baseline, focus: Focus) -> (Vec<usize>, Vec<usize>) {
        let mut first = std::collections::BTreeMap::new();
        let mut record = |kind, id: &str, at| {
            if let Some(&slot) = self.slots.get(&(kind, id))
                && !self.targets[slot].covered
            {
                self.targets[slot].found = true;
                first.entry(slot).or_insert(at);
            }
        };
        for (at, frame) in baseline.frames.iter().enumerate() {
            match focus {
                Focus::Continuity => unreachable!("continuity uses editorial state"),
                Focus::Guards => {
                    let menu = &baseline.menus[frame.menu];
                    for id in &menu.available {
                        record(Kind::Allowed, id, at)
                    }
                    for id in &menu.blocked {
                        record(Kind::Denied, id, at)
                    }
                }
                Focus::Choices => {
                    if let Some(id) = baseline.route.path.get(at) {
                        record(Kind::Taken, id, at)
                    }
                }
                Focus::Scenes | Focus::Endings => record(Kind::Scene, &frame.scene_id, at),
            }
        }
        first.into_iter().unzip()
    }
    fn observe(&mut self, step: &mut Step<'_>, kind: Kind, id: &str) {
        if let Some(&slot) = self.slots.get(&(kind, id)) {
            let target = &mut self.targets[slot];
            target.found = true;
            if !target.covered {
                step.hits.push(slot)
            }
        }
    }
}

struct Step<'a> {
    parent: usize,
    via: &'a str,
    children: Vec<usize>,
    hits: Vec<usize>,
    depth: usize,
    observations: usize,
}

fn explore<'a>(
    project: &'a Project,
    focus: Focus,
    goals: &mut Goals<'a>,
    mut budget: SearchBudget,
) -> (Vec<Step<'a>>, bool) {
    let graph = Graph::for_analysis(project);
    let first = &project.scenes[graph.entry];
    let mut root = Step {
        parent: 0,
        via: "",
        children: vec![],
        hits: vec![],
        depth: 0,
        observations: first.choices.len(),
    };
    goals.observe(&mut root, Kind::Scene, &first.id);
    let mut tree = vec![root];
    let mut queue = VecDeque::from([(0, graph.entry, State::default())]);
    let mut seen = HashSet::from([(graph.entry, State::default())]);
    while let Some((at, scene, state)) = queue.pop_front() {
        for c in &project.scenes[scene].choices {
            let link = &graph.links[c.id.as_str()];
            let Ok(next) = budget.follow(link, &state, seen.len()) else {
                return (tree, false);
            };
            if focus == Focus::Guards {
                let kind = if next.is_some() {
                    Kind::Allowed
                } else {
                    Kind::Denied
                };
                goals.observe(&mut tree[at], kind, &c.id);
            }
            let Some(state) = next else { continue };
            let fresh = seen.insert((link.target, state.clone()));
            if !fresh && focus != Focus::Choices {
                continue;
            }
            let dest = &project.scenes[link.target];
            let mut step = Step {
                parent: at,
                via: &c.id,
                children: vec![],
                hits: vec![],
                depth: tree[at].depth + 1,
                observations: tree[at].observations + dest.choices.len(),
            };
            goals.observe(&mut step, Kind::Taken, &c.id);
            goals.observe(&mut step, Kind::Scene, &dest.id);
            if !fresh && step.hits.is_empty() {
                continue;
            }
            let index = tree.len();
            tree[at].children.push(index);
            tree.push(step);
            if fresh {
                queue.push_back((index, link.target, state));
            }
        }
    }
    (tree, true)
}

// A depth-first pass scores every available prefix without materializing
// all paths. Repeated visits to a hub count the same outcome only once.
// For equal gains prefer fewer steps, then the original choice order.
fn best(tree: &[Step<'_>], included: &[bool], pruned: &[bool]) -> Option<usize> {
    let mut active = vec![0usize; included.len()];
    let mut stack = vec![(0, false)];
    let mut count = 0;
    let mut high = 0;
    let mut shortest = usize::MAX;
    let mut winner = None;
    while let Some((at, leaving)) = stack.pop() {
        let step = &tree[at];
        if leaving {
            for &slot in &step.hits {
                active[slot] -= 1;
                if !included[slot] && active[slot] == 0 {
                    count -= 1
                }
            }
            continue;
        }
        if pruned[at] || step.depth > CASE_STEPS || step.observations > CASE_OBSERVATIONS {
            continue;
        }
        for &slot in &step.hits {
            if !included[slot] && active[slot] == 0 {
                count += 1
            }
            active[slot] += 1;
        }
        if count > high || (count > 0 && count == high && step.depth < shortest) {
            high = count;
            shortest = step.depth;
            winner = Some(at);
        }
        stack.push((at, true));
        stack.extend(step.children.iter().rev().map(|&i| (i, false)));
    }
    winner
}

#[derive(Serialize)]
pub(crate) struct Mismatch<'a> {
    actual: ReadingValue<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<Origin<'a>>,
}

pub(crate) struct Candidate<'a> {
    pub(crate) mismatches: BTreeMap<usize, Mismatch<'a>>,
    pub(crate) baseline: Baseline,
    pub(crate) hits: Vec<usize>,
    pub(crate) visits: Vec<usize>,
}

pub(crate) struct Plan<'a> {
    pub(crate) complete: bool,
    pub(crate) targets: Vec<Target<'a>>,
    pub(crate) candidates: Vec<Candidate<'a>>,
    pub(crate) failed: usize,
    pub(crate) custom: usize,
}

pub(crate) fn plan<'a>(
    project: &'a Project,
    focus: Focus,
    baselines: &[&Baseline],
) -> Result<Plan<'a>> {
    let normal = baselines
        .iter()
        .copied()
        .filter(|b| {
            let r = b.route();
            r.start.is_empty() && r.initial.is_empty() && r.initial_values.is_empty()
        })
        .collect::<Vec<_>>();
    if focus == Focus::Continuity {
        return continuity::plan(project, &normal, baselines.len() - normal.len());
    }
    let (results, coverage) = compare::evaluate(project, &normal)?;
    let mut goals = Goals::new(project, focus, &coverage);
    let mut candidates = Vec::new();
    let mut complete = true;
    if goals.targets.iter().any(|t| !t.covered) {
        let (tree, exhaustive) = explore(project, focus, &mut goals, SearchBudget::new());
        complete = exhaustive;
        candidates = choose(project, &tree, goals.targets.len(), |baseline, _| {
            Ok(goals.witnesses(baseline, focus))
        })?;
    }
    Ok(Plan {
        complete,
        targets: goals.targets,
        candidates,
        failed: results.iter().filter(|r| !r.passed).count(),
        custom: baselines.len() - normal.len(),
    })
}

fn choose<'a>(
    project: &'a Project,
    tree: &[Step<'_>],
    targets: usize,
    mut witnesses: impl FnMut(
        &Baseline,
        &mut BTreeMap<usize, Mismatch<'a>>,
    ) -> Result<(Vec<usize>, Vec<usize>)>,
) -> Result<Vec<Candidate<'a>>> {
    let mut candidates = Vec::new();
    let mut included = vec![false; targets];
    let engine = Engine::new(project);
    let journal = draft(project.objectives.iter().flatten())?;
    // Oversized routes must not prevent a smaller branch from being offered.
    let mut pruned = vec![false; tree.len()];
    for _ in 0..(2 * BATCH) {
        if candidates.len() == BATCH {
            break;
        }
        let Some(end) = best(tree, &included, &pruned) else {
            break;
        };
        let mut at = end;
        let mut path = Vec::with_capacity(tree[at].depth);
        while at != 0 {
            path.push(tree[at].via.to_owned());
            at = tree[at].parent;
        }
        path.reverse();
        // The search projects out irrelevant state. Capture on the full
        // engine, including objective history, exactly like a manual test.
        let route = Route {
            start: String::new(),
            initial: vec![],
            initial_values: Default::default(),
            path,
        };
        let length = route.path.len();
        let Some(baseline) = try_capture(&engine, &journal, route)? else {
            if length == 0 {
                break;
            }
            let mut cut = end;
            while tree[cut].depth > length / 2 + 1 {
                cut = tree[cut].parent;
            }
            pruned[cut] = true;
            continue;
        };
        let mut mismatches = BTreeMap::new();
        let (hits, visits) = witnesses(&baseline, &mut mismatches)?;
        for &slot in &hits {
            included[slot] = true;
        }
        candidates.push(Candidate {
            mismatches,
            baseline,
            hits,
            visits,
        });
    }

    Ok(candidates)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn budget_stop_keeps_proven_decisions_and_repeated_visits_count_once() {
        let p: Project = serde_json::from_value(super::super::tests::data()).unwrap();
        let mut goals = Goals::new(&p, Focus::Choices, &compare::Coverage::default());
        let (tree, complete) = explore(
            &p,
            Focus::Choices,
            &mut goals,
            SearchBudget {
                transitions: 1,
                copies: 50,
            },
        );
        assert!(!complete);
        assert_eq!(tree.len(), 2);
        assert!(goals.targets[0].found);
        assert!(!goals.targets[1].found);
        let full = plan(&p, Focus::Choices, &[]).unwrap();
        assert!(full.complete);
        assert_eq!(full.candidates.len(), 1);
        assert_eq!(full.candidates[0].hits, vec![0, 1, 3]);
        assert_eq!(
            full.candidates[0].baseline.route().path,
            ["loop", "loop", "go", "finish"]
        );
        assert!(!full.targets[2].found);
    }
}
