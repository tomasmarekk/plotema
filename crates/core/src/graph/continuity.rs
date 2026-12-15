//! Continuity is editorial. A payoff never enables or prevents a choice.
//! First evaluate the guarded graph, then replay each rule over that graph.
//! This avoids multiplying unrelated setup histories together.
use super::{Graph, MAX_STATES, SearchBudget, State};
use crate::{
    Error::Invalid,
    Result,
    bible::{Beat, Payoff},
    logic::Mode,
    model::Project,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    mode: Reading,
    beat_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Reading {
    Outline,
    Paths,
}

#[derive(Default)]
struct Node<'a> {
    scene: usize,
    edges: Vec<(usize, &'a str)>,
    expanded: bool,
}

// Once the full state graph is known, each rule can track its own 16 bits
// independently. A cutoff leaves the unexpanded frontier explicitly unknown.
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

struct Rule<'a> {
    payoff: &'a Payoff,
    scene: usize,
    before: u16,
    setups: HashMap<usize, u16>,
    all: u16,
}

impl Rule<'_> {
    fn ready(&self, seen: u16) -> bool {
        match self.payoff.mode {
            Mode::All => seen == self.all,
            Mode::Any => seen != 0,
        }
    }

    fn missing(&self, seen: u16) -> Vec<&str> {
        self.payoff
            .setups
            .iter()
            .enumerate()
            .filter(|(i, _)| seen & (1 << i) == 0)
            .map(|(_, id)| id.as_str())
            .collect()
    }
}

struct Step<'a> {
    node: usize,
    mask: u16,
    parent: usize,
    choice: &'a str,
}

// Share route prefixes across rules, including a playable zero-choice
// witness at index 0. No partial paths are ever returned as evidence.
struct Paths<'a> {
    nodes: Vec<Node<'a>>,
    slots: Vec<Value>,
    prefixes: HashMap<(usize, &'a str), usize>,
    remaining: usize,
}

impl<'a> Paths<'a> {
    fn witness(&mut self, steps: &[Step<'a>], mut i: usize) -> Option<usize> {
        let mut path = Vec::new();
        while i != 0 {
            path.push(steps[i].choice);
            i = steps[i].parent;
        }
        let mut parent = 0;
        for choice in path.into_iter().rev() {
            if let Some(&known) = self.prefixes.get(&(parent, choice)) {
                parent = known;
                continue;
            }
            if self.slots.len() >= MAX_STATES {
                return None;
            }
            let slot = self.slots.len();
            self.slots.push(json!({"parent":parent,"choice":choice}));
            self.prefixes.insert((parent, choice), slot);
            parent = slot;
        }
        Some(parent)
    }

    fn check(&mut self, project: &'a Project, rule: &Rule<'_>, report: &mut Report) {
        let mut steps = vec![Step {
            node: 0,
            mask: 0,
            parent: 0,
            choice: "",
        }];
        let mut visited = HashSet::from([(0usize, 0u16)]);
        let mut cursor = 0;
        let mut early = false;
        let mut skipped = false;
        let mut incomplete = false;
        'search: while cursor < steps.len() {
            let Some(left) = self.remaining.checked_sub(1) else {
                break;
            };
            self.remaining = left;
            let source = steps[cursor].node;
            let scene = self.nodes[source].scene;
            let mut mask = steps[cursor].mask;
            let id = &project.scenes[scene].id;
            if scene == rule.scene {
                mask |= rule.before;
                if rule.ready(mask) {
                    if report.success.is_none() {
                        report.success = self.witness(&steps, cursor);
                        if report.success.is_none() {
                            break;
                        }
                    }
                    // One payoff fulfils this rule permanently on this route.
                    cursor += 1;
                    continue;
                }
                if !early {
                    let Some(witness) = self.witness(&steps, cursor) else {
                        break;
                    };
                    report.issues.push(json!({"code":"early","sceneId":id,"missing":rule.missing(mask),"witness":witness}));
                    early = true;
                }
            }
            mask |= rule.setups.get(&scene).copied().unwrap_or_default();
            if rule.ready(mask) {
                // In any-mode all satisfied masks have equal futures.
                mask = rule.all;
                if rule.payoff.required && !skipped && project.scenes[scene].choices.is_empty() {
                    let Some(witness) = self.witness(&steps, cursor) else {
                        break;
                    };
                    report
                        .issues
                        .push(json!({"code":"skipped","sceneId":id,"witness":witness}));
                    skipped = true;
                }
            }
            let node = &self.nodes[source];
            incomplete |= !node.expanded;
            for &(target, choice) in &node.edges {
                let Some(left) = self.remaining.checked_sub(1) else {
                    break 'search;
                };
                self.remaining = left;
                if visited.insert((target, mask)) {
                    if steps.len() >= MAX_STATES {
                        break 'search;
                    }
                    steps.push(Step {
                        node: target,
                        mask,
                        parent: cursor,
                        choice,
                    });
                }
            }
            cursor += 1;
        }
        report.complete = !incomplete && cursor == steps.len();
        if report.complete && report.success.is_none() {
            report
                .issues
                .push(json!({"code":if early {"neverReady"}else{"unreachable"},
                "sceneId":project.scenes[rule.scene].id}));
        }
    }
}

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    storyline_id: &'a str,
    beat_id: &'a str,
    complete: bool,
    issues: Vec<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    success: Option<usize>,
}

fn outline(project: &Project, rule: &Rule<'_>, last: &str, report: &mut Report) {
    let mut seen = rule.before;
    for (&scene, &setups) in &rule.setups {
        if scene < rule.scene {
            seen |= setups;
        }
    }
    if rule.ready(seen) {
        report.success = Some(0);
    } else {
        let scene = &project.scenes[rule.scene].id;
        report
            .issues
            .push(json!({"code":"early","sceneId":scene,"missing":rule.missing(seen)}));
        if rule.payoff.required {
            report.issues.push(json!({"code":"skipped","sceneId":last}));
        }
        report
            .issues
            .push(json!({"code":"neverReady","sceneId":scene}));
    }
}

pub(crate) fn check(request: Request) -> Result<Value> {
    let Request {
        project,
        mode,
        beat_id,
    } = request;
    project.validate()?;
    let scenes: HashMap<_, _> = project
        .scenes
        .iter()
        .enumerate()
        .filter(|(_, scene)| matches!(mode, Reading::Paths) || !scene.omitted)
        .map(|(i, scene)| (scene.id.as_str(), i))
        .collect();
    let last = project
        .scenes
        .iter()
        .rev()
        .find(|s| !s.omitted)
        .map_or("", |s| s.id.as_str());
    let place = |beat: &Beat| {
        beat.scene_id
            .as_deref()
            .and_then(|id| scenes.get(id).copied())
    };
    let mut paths = Paths {
        nodes: Vec::new(),
        slots: vec![Value::Null],
        prefixes: HashMap::new(),
        remaining: 2_000_000,
    };
    let mut results = Vec::new();
    for story in project.storylines.iter().flatten() {
        if !story.beats.iter().any(|b| b.payoff.is_some()) {
            continue;
        }
        let places: HashMap<_, _> = story
            .beats
            .iter()
            .enumerate()
            .map(|(i, b)| (b.id.as_str(), (i, place(b))))
            .collect();
        for (index, beat) in story.beats.iter().enumerate() {
            let Some(payoff) = &beat.payoff else { continue };
            if beat_id.as_ref().is_some_and(|id| id != &beat.id) {
                continue;
            }
            let mut report = Report {
                storyline_id: &story.id,
                beat_id: &beat.id,
                complete: true,
                issues: Vec::new(),
                success: None,
            };
            let target = place(beat);
            let mut missing = Vec::new();
            let mut before = 0;
            let mut setups = HashMap::new();
            for (i, id) in payoff.setups.iter().enumerate() {
                let (order, scene) = places[id.as_str()];
                if let Some(scene) = scene {
                    *setups.entry(scene).or_insert(0_u16) |= 1 << i;
                    if Some(scene) == target && order < index {
                        before |= 1 << i;
                    }
                } else {
                    missing.push(id);
                }
            }
            if target.is_none() {
                missing.push(&beat.id);
            }
            if let Some(scene) = target
                && missing.is_empty()
            {
                let rule = Rule {
                    scene,
                    payoff,
                    before,
                    setups,
                    all: u16::MAX >> (16 - payoff.setups.len()),
                };
                match mode {
                    Reading::Outline => outline(&project, &rule, last, &mut report),
                    Reading::Paths => {
                        if paths.nodes.is_empty() {
                            paths.nodes = reachable(&project);
                        }
                        paths.check(&project, &rule, &mut report);
                    }
                }
            } else {
                report.issues.push(json!({"code":"unplaced","sceneId":beat.scene_id.as_deref().unwrap_or_default(),"missing":missing}));
            }
            results.push(report);
        }
    }
    if beat_id.is_some() && results.is_empty() {
        return Err(Invalid("Unknown payoff beat"));
    }
    Ok(json!({"complete":results.iter().all(|r|r.complete),"results":results,"routes":paths.slots}))
}
