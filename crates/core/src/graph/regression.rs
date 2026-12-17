//! Recorded routes are behavior checks. Store no dialogue, character names,
//! choice labels or project documents. A menu can be shared by many visits.
//! Only the initial variable snapshot is complete. Subsequent frames carry
//! changes made by the preceding choice and at most one flag transition.
mod compare;
pub(crate) mod planner;
pub(crate) mod reconnect;
#[cfg(test)]
mod tests;
mod turn;
mod validate;

pub(crate) use compare::{audit, journeys, trace, visits};
pub(crate) use turn::{TurnCheck, TurnTarget};

use super::{Graph, Invalid, Project, Result, Rule, SearchBudget, State};
use crate::model::MAX_ID_BYTES;
use crate::runtime::journal::draft;
use plotema_runtime::journal::{Outcome as StageOutcome, Timeline};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

const CASE_STEPS: usize = 10_000;
const CASE_OBSERVATIONS: usize = 100_000;
const CASE_BYTES: usize = 1024 * 1024;
const FLAG_BYTES: usize = 256;
const SUITE_CASES: usize = 128;
const SUITE_STEPS: usize = 100_000;
const SUITE_OBSERVATIONS: usize = 1_000_000;

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Route {
    pub(crate) start: String,
    pub(crate) initial: Vec<String>,
    #[serde(deserialize_with = "values")]
    pub(crate) initial_values: BTreeMap<String, i32>,
    pub(crate) path: Vec<String>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Baseline {
    route: Route,
    frames: Vec<Frame>,
    menus: Vec<Menu<String>>,
    // Absent on old captures. An empty trace explicitly tracks that nothing fired.
    #[serde(skip_serializing_if = "Option::is_none")]
    journal: Option<Vec<Observed>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<TurnCheck>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    turns: Vec<TurnCheck>,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Observed {
    step: usize,
    objective_id: String,
    stage_id: String,
    outcome: StageOutcome,
}

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Frame {
    scene_id: String,
    menu: usize,
    #[serde(
        default,
        deserialize_with = "values",
        skip_serializing_if = "BTreeMap::is_empty"
    )]
    values: BTreeMap<String, i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    flag: Option<String>,
}

// Struct fields already reject duplicate names. Recorded variable maps must
// also be unambiguous when reading an external suite directly from JSON.
fn values<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<BTreeMap<String, i32>, D::Error> {
    struct Variables;
    impl<'de> serde::de::Visitor<'de> for Variables {
        type Value = BTreeMap<String, i32>;

        fn expecting(&self, out: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
            out.write_str("distinct variable IDs and values")
        }

        fn visit_map<M: serde::de::MapAccess<'de>>(
            self,
            mut map: M,
        ) -> std::result::Result<Self::Value, M::Error> {
            let mut values = BTreeMap::new();
            while let Some((id, value)) = map.next_entry()? {
                if values.insert(id, value).is_some() {
                    return Err(serde::de::Error::custom("Repeated variable ID"));
                }
            }
            Ok(values)
        }
    }
    input.deserialize_map(Variables)
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(deny_unknown_fields)]
struct Menu<S> {
    available: Vec<S>,
    blocked: Vec<S>,
}

impl<S: AsRef<str>> Menu<S> {
    fn status(&self) -> &'static str {
        if !self.available.is_empty() {
            "playing"
        } else if self.blocked.is_empty() {
            "ending"
        } else {
            "blocked"
        }
    }

    fn outcome(&self, id: &str) -> &'static str {
        if self
            .available
            .binary_search_by(|s| s.as_ref().cmp(id))
            .is_ok()
        {
            "available"
        } else if self
            .blocked
            .binary_search_by(|s| s.as_ref().cmp(id))
            .is_ok()
        {
            "blocked"
        } else {
            "missing"
        }
    }

    fn len(&self) -> usize {
        self.available.len() + self.blocked.len()
    }
}

impl Baseline {
    pub(crate) fn route(&self) -> &Route {
        &self.route
    }

    pub(crate) fn scene_ids(&self) -> impl DoubleEndedIterator<Item = &str> {
        self.frames.iter().map(|frame| frame.scene_id.as_str())
    }

    pub(crate) fn scenes(&self) -> Vec<String> {
        self.scene_ids().map(str::to_owned).collect()
    }

    pub(crate) fn status(&self) -> &'static str {
        self.frames
            .last()
            .and_then(|f| self.menus.get(f.menu))
            .map_or("invalid", Menu::status)
    }

    pub(crate) fn observations(&self) -> usize {
        self.frames
            .iter()
            .map(|f| self.menus.get(f.menu).map_or(0, Menu::len))
            .sum()
    }
}

struct Engine<'a> {
    project: &'a Project,
    graph: Graph<'a>,
    scenes: HashMap<&'a str, usize>,
    flags: Vec<&'a str>,
}

#[derive(Default)]
struct Delta<'a> {
    values: BTreeMap<&'a str, (i32, i32)>,
    flag: Option<(&'a str, bool)>,
}

struct Cursor<'a> {
    scene: usize,
    state: State<'a>,
    delta: Delta<'a>,
    observations: usize,
}

impl<'a> Engine<'a> {
    fn new(project: &'a Project) -> Self {
        let graph = Graph::new(project);
        let mut flags = vec![""; graph.names.len()];
        for (&name, &index) in &graph.names {
            flags[index] = name;
        }
        let scenes = project
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id.as_str(), i))
            .collect();
        Self {
            project,
            graph,
            scenes,
            flags,
        }
    }

    fn start(&self, route: &Route) -> std::result::Result<Cursor<'a>, compare::Difference> {
        let scene = if route.start.is_empty() {
            self.graph.entry
        } else {
            *self
                .scenes
                .get(route.start.as_str())
                .ok_or_else(|| compare::difference(0, "start", "", &route.start, ""))?
        };
        let mut state = State::default();
        for flag in &route.initial {
            // An unmentioned initial flag remains true throughout the test.
            // No current choice can read or write it, so it needs no slot.
            if let Some(&id) = self.graph.names.get(flag.trim()) {
                state.flags.insert(id);
            }
        }
        for (id, &value) in &route.initial_values {
            let Some(&variable) = self.graph.variables.get(id.as_str()) else {
                return Err(compare::difference(0, "initial", id, value, "missing"));
            };
            if !variable.contains(value) {
                return Err(compare::difference(0, "initial", id, value, "invalid"));
            }
            state.set(variable, value);
        }
        Ok(Cursor {
            scene,
            state,
            delta: Delta::default(),
            observations: 0,
        })
    }

    fn menu(&self, cursor: &mut Cursor, remaining: &mut usize) -> Result<Menu<&'a str>> {
        let scene = &self.project.scenes[cursor.scene];
        let count = scene.choices.len();
        cursor.observations += count;
        if cursor.observations > CASE_OBSERVATIONS {
            return Err(Invalid("A story test may observe up to 100,000 choices"));
        }
        *remaining = remaining
            .checked_sub(count)
            .ok_or(Invalid("Story tests exceed one million observed choices"))?;
        let mut menu = Menu {
            available: Vec::new(),
            blocked: Vec::new(),
        };
        for choice in &scene.choices {
            let list = if self.graph.links[choice.id.as_str()].allowed(&cursor.state) {
                &mut menu.available
            } else {
                &mut menu.blocked
            };
            list.push(choice.id.as_str());
        }
        // Cosmetic presentation order has no bearing on the choices a
        // player can actually take.
        menu.available.sort_unstable();
        menu.blocked.sort_unstable();
        Ok(menu)
    }

    // Called only for a choice that appeared in this frame's available set.
    fn advance(&self, cursor: &mut Cursor<'a>, id: &str) -> Result<()> {
        let link = &self.graph.links[id];
        let mut delta = Delta::default();
        if let Rule::Flag(index, value) = link.effect
            && cursor.state.flags.contains(&index) != value
        {
            let name = self.flags[index];
            if name.len() > FLAG_BYTES {
                return Err(Invalid("A recorded flag name exceeds 256 bytes"));
            }
            delta.flag = Some((name, value));
        }
        link.apply(&mut cursor.state, |id, before, after| {
            delta.values.insert(id, (before, after));
        });
        cursor.delta = delta;
        cursor.scene = link.target;
        Ok(())
    }
}

pub(crate) fn capture(project: &Project, route: Route) -> Result<Baseline> {
    let journal = draft(project.objectives.iter().flatten())?;
    try_capture(&Engine::new(project), &journal, route)?
        .ok_or(Invalid("A story test baseline cannot exceed 1 MiB"))
}

fn try_capture(
    engine: &Engine<'_>,
    journal: &plotema_runtime::journal::Journal,
    route: Route,
) -> Result<Option<Baseline>> {
    route.validate()?;
    let project = engine.project;
    let mut cursor = engine.start(&route).map_err(|d| {
        if d.code == "start" {
            Invalid("Unknown story test start scene")
        } else {
            Invalid("Unknown or invalid initial variable")
        }
    })?;
    let mut menus = Vec::new();
    let mut timeline = journal.start(&project.scenes[cursor.scene].id);
    let mut slots = HashMap::new();
    let mut frames = Vec::with_capacity(route.path.len() + 1);
    let mut remaining = CASE_OBSERVATIONS;
    // Bound growth while capturing repeated wide variable deltas. Count
    // string bytes here and check exact encoded size when complete.
    let mut bytes = route.path.iter().map(String::len).sum::<usize>();
    for at in 0..=route.path.len() {
        let choices = engine.menu(&mut cursor, &mut remaining)?;
        let next = route.path.get(at);
        if let Some(id) = next
            && choices.outcome(id) != "available"
        {
            return Err(Invalid("Choice unavailable on this story test route"));
        }
        let menu = *slots.entry(choices).or_insert_with_key(|choices| {
            let index = menus.len();
            bytes += choices
                .available
                .iter()
                .chain(&choices.blocked)
                .map(|id| id.len())
                .sum::<usize>();
            menus.push(Menu {
                available: choices
                    .available
                    .iter()
                    .copied()
                    .map(String::from)
                    .collect(),
                blocked: choices.blocked.iter().copied().map(String::from).collect(),
            });
            index
        });
        let values = if at == 0 {
            engine
                .graph
                .variables
                .iter()
                .map(|(&id, v)| (id.to_owned(), cursor.state.value(v)))
                .collect()
        } else {
            cursor
                .delta
                .values
                .iter()
                .map(|(&id, &(_, value))| (id.to_owned(), value))
                .collect()
        };
        let flag = cursor.delta.flag.map(|(name, on)| {
            if on {
                name.to_owned()
            } else {
                format!("!{name}")
            }
        });
        let frame = Frame {
            scene_id: project.scenes[cursor.scene].id.clone(),
            menu,
            values,
            flag,
        };
        bytes += frame.scene_id.len()
            + frame.values.keys().map(String::len).sum::<usize>()
            + frame.flag.as_ref().map_or(0, String::len);
        if bytes > CASE_BYTES {
            return Ok(None);
        }
        frames.push(frame);
        if let Some(id) = next {
            engine.advance(&mut cursor, id)?;
            timeline.advance(id, &project.scenes[cursor.scene].id);
        }
    }
    let baseline = Baseline {
        route,
        frames,
        menus,
        turn: None,
        turns: Vec::new(),
        journal: (!journal.objectives().is_empty()).then(|| {
            timeline
                .entries("")
                .map(|event| Observed {
                    step: event.step,
                    objective_id: event.objective_id.into(),
                    stage_id: event.stage_id.into(),
                    outcome: event.outcome,
                })
                .collect()
        }),
    };
    Ok(baseline.fits()?.then_some(baseline))
}

pub(crate) fn replay(project: &Project, baselines: &[&Baseline]) -> Result<Value> {
    compare::replay(project, baselines)
}

/// Search actual (scene, guard-relevant state) pairs. The goal can be
/// taking an edge that returns to a state already in the search tree.
pub(crate) fn suggest(project: &Project, scene_id: &str, choice_id: Option<&str>) -> Result<Value> {
    let target = project
        .scenes
        .iter()
        .position(|s| s.id == scene_id)
        .ok_or(Invalid("Unknown story test scene"))?;
    let graph = Graph::for_analysis(project);
    if let Some(id) = choice_id {
        if graph.links.get(id).is_none_or(|link| link.source != target) {
            return Err(Invalid("Choice does not belong to this story test scene"));
        }
    } else if target == graph.entry {
        return Ok(json!({"path":[],"complete":true}));
    }
    search(project, &graph, None, |link, id, _| {
        choice_id.map_or(link.target == target, |wanted| id == wanted)
    })
}

pub(crate) fn suggest_stage(project: &Project, stage_id: &str) -> Result<Value> {
    let (objective, target) = project
        .objectives
        .iter()
        .flatten()
        .find_map(|o| {
            o.stages
                .iter()
                .position(|s| s.id == stage_id)
                .map(|pos| (o, pos))
        })
        .ok_or(Invalid("Unknown objective stage"))?;
    if objective.stages[target].trigger.is_none() {
        return Ok(json!({"path":null,"complete":true}));
    }
    // Unrelated objectives cannot affect guards or satisfy this stage.
    let journal = draft([objective])?;
    let graph = Graph::for_analysis(project);
    let start = journal.start(&project.scenes[graph.entry].id);
    if start.fired()[target] {
        return Ok(json!({"path":[],"complete":true}));
    }
    search(project, &graph, Some(start), |_, _, fired| fired[target])
}

fn search(
    project: &Project,
    graph: &Graph<'_>,
    timeline: Option<Timeline<'_>>,
    reached: impl Fn(&super::Link<'_>, &str, &[bool]) -> bool,
) -> Result<Value> {
    let first = timeline
        .as_ref()
        .map(|t| t.fired().to_vec())
        .unwrap_or_default();
    let mut seen = HashSet::from([(graph.entry, State::default(), first)]);
    let mut states = vec![(graph.entry, State::default(), timeline)];
    let mut parents = vec![(0usize, "")];
    let mut budget = SearchBudget::new();
    let mut cursor = 0;
    while cursor < states.len() {
        let (source, current, progress) = states[cursor].clone();
        for choice in &project.scenes[source].choices {
            let link = &graph.links[choice.id.as_str()];
            let next = match budget.follow(link, &current, states.len()) {
                Ok(Some(next)) => next,
                Ok(None) => continue,
                Err(()) => return Ok(json!({"path":null,"complete":false})),
            };
            let mut fired = vec![];
            let mut advanced = None;
            if let Some(previous) = &progress {
                let Some(left) = budget.copies.checked_sub(previous.fired().len()) else {
                    return Ok(json!({"path":null,"complete":false}));
                };
                budget.copies = left;
                let mut route = previous.clone();
                route.advance(&choice.id, &project.scenes[link.target].id);
                fired.extend(route.fired());
                advanced = Some(route);
            }
            if reached(link, &choice.id, &fired) {
                let mut path = vec![choice.id.as_str()];
                let mut index = cursor;
                while index != 0 {
                    let (parent, via) = parents[index];
                    path.push(via);
                    index = parent;
                }
                path.reverse();
                return Ok(json!({"path":path,"complete":true}));
            }
            if seen.insert((link.target, next.clone(), fired)) {
                states.push((link.target, next, advanced));
                parents.push((cursor, &choice.id));
            }
        }
        cursor += 1;
    }
    Ok(json!({"path":null,"complete":true}))
}
