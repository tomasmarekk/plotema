pub(crate) mod arc_paths;
pub(crate) mod beat_coverage;
pub(crate) mod choice_paths;
pub(crate) mod continuity;
mod continuity_suite;
mod guarded;
pub(crate) mod knowledge;
pub(crate) mod lead_ins;
pub(crate) mod paged;
pub(crate) mod path_plan;
pub(crate) mod regression;
pub(crate) mod relationship;
pub(crate) mod script_path;
mod topics;
mod visit_state;
pub(crate) mod world_continuity;

use crate::{
    Error::Invalid,
    Result,
    logic::{Effect, Mode, Test, Variable, Variables},
    model::{Choice, Kind, MAX_BYTES, MAX_ID_BYTES, MAX_LINES, Project, Scene},
};
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use unicode_segmentation::UnicodeSegmentation;

// Full editor checks accept a complete draft. Paged checks supply their
// own resolver bound to a verified revision and sparse editorial changes.
pub(crate) fn draft(project: Project) -> Result<Project> {
    project.validate()?;
    Ok(project)
}

const MAX_STATES: usize = 50_000;
// Each first visit adds at most one step. IDs are unescaped ASCII, so even
// the largest compact route table fits in 8 MiB including keys and punctuation.
const _: () = assert!(MAX_STATES - 1 <= MAX_LINES);
const _: () = assert!(MAX_STATES * (MAX_ID_BYTES + 32) <= MAX_BYTES);

// Intern flag names and scene IDs once. Replaying a long path then costs one
// lookup per choice, even when it returns through a high-degree hub.
type Flags = BTreeSet<usize>;
#[derive(Clone, Copy, PartialEq, Eq)]
enum Rule {
    Empty,
    Invalid,
    Flag(usize, bool),
}

pub(super) fn valid_flag(input: &str) -> bool {
    !matches!(Rule::parse(input, &mut HashMap::new()), Rule::Invalid)
}

impl Rule {
    fn parse<'a>(input: &'a str, names: &mut HashMap<&'a str, usize>) -> Self {
        let input = input.trim();
        if input.is_empty() {
            return Self::Empty;
        }
        let name = input.strip_prefix('!').unwrap_or(input);
        if name.is_empty()
            || !name
                .chars()
                .all(|c| c.is_alphanumeric() || "._-".contains(c))
        {
            return Self::Invalid;
        }
        let next = names.len();
        Self::Flag(*names.entry(name).or_insert(next), name == input)
    }

    fn matches(self, flags: &Flags) -> bool {
        match self {
            Self::Flag(id, value) => flags.contains(&id) == value,
            Self::Empty => true,
            Self::Invalid => false,
        }
    }

    fn apply(self, flags: &mut Flags) {
        match self {
            Self::Flag(id, true) => {
                flags.insert(id);
            }
            Self::Flag(id, false) => {
                flags.remove(&id);
            }
            _ => {}
        }
    }
}

// Store only deviations from project defaults. Setting a variable back to its
// initial value restores the same state key, including on cyclic paths.
#[derive(Clone, Default, PartialEq, Eq, Hash)]
struct State<'a> {
    flags: Flags,
    values: BTreeMap<&'a str, i32>,
    taken: topics::Taken<'a>,
}

impl<'a> State<'a> {
    fn value(&self, variable: &Variable) -> i32 {
        self.values
            .get(variable.id.as_str())
            .copied()
            .unwrap_or(variable.initial)
    }

    fn set(&mut self, variable: &'a Variable, value: i32) {
        if value == variable.initial {
            self.values.remove(variable.id.as_str());
        } else {
            self.values.insert(&variable.id, value);
        }
    }

    fn width(&self) -> usize {
        self.flags.len() + self.values.len() + self.taken.len()
    }
}

struct Link<'a> {
    source: usize,
    target: usize,
    target_id: &'a str,
    condition: Rule,
    effect: Rule,
    mode: Option<Mode>,
    tests: Vec<(&'a Test, &'a Variable)>,
    effects: Vec<(&'a Effect, &'a Variable)>,
    gate: topics::Gate<'a>,
}

impl<'a> Link<'a> {
    fn compile(
        choice: &'a Choice,
        source: usize,
        target: usize,
        gate: topics::Gate<'a>,
        names: &mut HashMap<&'a str, usize>,
        variables: &Variables<'a>,
    ) -> Self {
        let logic = choice.logic.as_ref();
        let tests = logic
            .into_iter()
            .flat_map(|l| &l.tests)
            .map(|test| (test, variables[test.variable.as_str()]))
            .collect();
        let effects = logic
            .into_iter()
            .flat_map(|l| &l.effects)
            .map(|effect| (effect, variables[effect.variable.as_str()]))
            .collect();
        Self {
            source,
            target,
            target_id: &choice.target,
            gate,
            condition: Rule::parse(&choice.condition, names),
            effect: Rule::parse(&choice.effect, names),
            mode: logic.map(|l| l.mode),
            tests,
            effects,
        }
    }

    fn allowed(&self, state: &State) -> bool {
        self.condition.matches(&state.flags)
            && !self.gate.consumed(&state.taken)
            && self.gate.passes(&state.taken)
            && self.variables_pass(state)
    }

    fn variables_pass(&self, state: &State) -> bool {
        let mut results = self
            .tests
            .iter()
            .map(|(test, variable)| test.matches(state.value(variable)));
        match self.mode {
            Some(Mode::Any) if !self.tests.is_empty() => results.any(|ok| ok),
            _ => results.all(|ok| ok),
        }
    }

    fn apply(&self, state: &mut State<'a>, mut changed: impl FnMut(&'a str, i32, i32)) {
        self.gate.record(&mut state.taken);
        self.effect.apply(&mut state.flags);
        for &(effect, variable) in &self.effects {
            let before = state.value(variable);
            let after = effect.apply(variable, before);
            if before != after {
                state.set(variable, after);
                changed(&variable.id, before, after);
            }
        }
    }
}

struct Graph<'a> {
    entry: usize,
    names: HashMap<&'a str, usize>,
    links: HashMap<&'a str, Link<'a>>,
    variables: Variables<'a>,
}

impl<'a> Graph<'a> {
    fn new(project: &'a Project) -> Self {
        Self::compile(project, false)
    }

    fn compile(project: &'a Project, analysis: bool) -> Self {
        let topics = topics::Index::new(project, analysis);
        let scenes: HashMap<_, _> = project
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (&s.id, i))
            .collect();
        let mut names = HashMap::new();
        let mut links = HashMap::new();
        let variables = project.variables();
        for (source, scene) in project.scenes.iter().enumerate() {
            for choice in &scene.choices {
                let target = scenes[&choice.target];
                links.insert(
                    choice.id.as_str(),
                    Link::compile(
                        choice,
                        source,
                        target,
                        topics.gate(choice, target),
                        &mut names,
                        &variables,
                    ),
                );
            }
        }
        Self {
            entry: project.start_scene_id.as_ref().map_or(0, |id| scenes[id]),
            names,
            links,
            variables,
        }
    }

    // Effects only write their own variable or flag. Writes to values never
    // read by a guard cannot affect reachability, even through later effects.
    fn for_analysis(project: &'a Project) -> Self {
        let mut graph = Self::compile(project, true);
        let mut flags = HashSet::new();
        let mut variables = HashSet::new();
        for link in graph.links.values() {
            if let Rule::Flag(id, _) = link.condition {
                flags.insert(id);
            }
            variables.extend(link.tests.iter().map(|(_, v)| v.id.as_str()));
        }
        for link in graph.links.values_mut() {
            if let Rule::Flag(id, _) = link.effect
                && !flags.contains(&id)
            {
                link.effect = Rule::Empty;
            }
            link.effects
                .retain(|(_, v)| variables.contains(v.id.as_str()));
        }
        graph
    }

    fn available(&self, id: &str, scene: usize, state: &State) -> Result<&Link<'a>> {
        let link = self.links.get(id).ok_or(Invalid("Unknown choice"))?;
        if link.source != scene || !link.allowed(state) {
            return Err(Invalid("Choice unavailable on this path"));
        }
        Ok(link)
    }
}

fn begin<'a>(
    project: &'a Project,
    start: Option<&str>,
    path: &[String],
    initial: &'a [String],
    initial_values: &BTreeMap<String, i32>,
) -> Result<(Graph<'a>, usize, State<'a>)> {
    if path.len() > MAX_LINES || initial.len() > MAX_LINES {
        return Err(Invalid("Playback exceeds the step or flag limit"));
    }
    let mut graph = Graph::new(project);
    let scene = match start {
        Some(id) => project
            .scenes
            .iter()
            .position(|s| s.id == id)
            .ok_or(Invalid("Unknown start"))?,
        None => graph.entry,
    };
    let state = graph.initial_state(initial, initial_values)?;
    Ok((graph, scene, state))
}

impl<'a> Graph<'a> {
    fn initial_state(
        &mut self,
        initial: &'a [String],
        initial_values: &BTreeMap<String, i32>,
    ) -> Result<State<'a>> {
        let mut state = State::default();
        for name in initial {
            let Rule::Flag(id, true) = Rule::parse(name, &mut self.names) else {
                return Err(Invalid("Expected a positive initial flag name"));
            };
            state.flags.insert(id);
        }
        for (id, &value) in initial_values {
            let variable = self
                .variables
                .get(id.as_str())
                .ok_or(Invalid("Unknown initial variable"))?;
            if !variable.contains(value) {
                return Err(Invalid("Invalid initial variable override"));
            }
            state.set(variable, value);
        }
        Ok(state)
    }
}

pub fn play(
    project: &Project,
    start: Option<&str>,
    path: &[String],
    initial: &[String],
    initial_values: &BTreeMap<String, i32>,
) -> Result<Value> {
    let (graph, scene, state) = begin(project, start, path, initial, initial_values)?;
    replay(
        project,
        &graph,
        state,
        path,
        (scene, &project.scenes[scene].id),
        |i| Ok(&project.scenes[i]),
    )
}

fn replay<'a>(
    project: &Project,
    graph: &Graph<'a>,
    mut state: State<'a>,
    path: &[String],
    (mut scene, start): (usize, &'a str),
    resolve: impl Fn(usize) -> Result<&'a Scene>,
) -> Result<Value> {
    let mut trail = vec![start];
    let journal = crate::runtime::journal::draft(project.objectives.iter().flatten())?;
    let mut progress = journal.start(trail[0]);
    let mut last_changes = Vec::new();
    for (index, id) in path.iter().enumerate() {
        let link = graph.available(id, scene, &state)?;
        link.apply(&mut state, |variable, before, after| {
            if index + 1 == path.len() {
                last_changes.push(json!({"variable":variable, "before":before, "after":after}));
            }
        });
        scene = link.target;
        progress.advance(id, link.target_id);
        trail.push(link.target_id);
    }
    let scene = resolve(scene)?;
    let (available, blocked) = choice_menu(graph, scene, &state);
    let mut names: Vec<_> = graph
        .names
        .iter()
        .filter(|(_, id)| state.flags.contains(id))
        .map(|(&name, _)| name)
        .collect();
    names.sort_unstable();
    let values: BTreeMap<_, _> = graph
        .variables
        .iter()
        .map(|(&id, variable)| (id, state.value(variable)))
        .collect();
    let mut result = json!({"sceneId": scene.id, "flags": names, "available": available,
        "blocked": blocked, "trail": trail, "values":values, "lastChanges":last_changes});
    if !state.taken.is_empty() {
        result["taken"] = json!(state.taken.iter().map(|(_, id)| id).collect::<Vec<_>>());
    }
    if !journal.objectives().is_empty() {
        result["journal"] = json!(progress.entries("").collect::<Vec<_>>());
    }
    Ok(result)
}

fn choice_menu<'a>(
    graph: &Graph<'_>,
    scene: &'a Scene,
    state: &State<'_>,
) -> (Vec<&'a String>, Vec<Value>) {
    let mut available = Vec::new();
    let mut blocked = Vec::new();
    for c in &scene.choices {
        let link = &graph.links[c.id.as_str()];
        if link.allowed(state) {
            available.push(&c.id);
            continue;
        }
        let mut row = json!({"id":c.id, "condition":c.condition});
        if link.mode.is_some() {
            let failed: Vec<_> = if link.variables_pass(state) {
                vec![]
            } else {
                link.tests
                    .iter()
                    .enumerate()
                    .filter_map(|(i, (test, variable))| {
                        (!test.matches(state.value(variable))).then_some(i)
                    })
                    .collect()
            };
            row["failed"] = json!(failed);
        }
        if link.mode.is_some() || c.once || c.prior.is_some() {
            row["flagBlocked"] = json!(!link.condition.matches(&state.flags));
        }
        if link.gate.consumed(&state.taken) {
            row["consumed"] = json!(true);
        }
        let prior = link.gate.failed(&state.taken);
        if !prior.is_empty() {
            row["priorFailed"] = json!(prior);
        }
        blocked.push(row);
    }
    (available, blocked)
}

fn issue(scene: &Scene, code: &str, message: &str) -> Value {
    json!({"code": code, "sceneId": scene.id, "message": message})
}

fn lint(scene: &Scene, graph: &Graph<'_>, issues: &mut Vec<Value>) {
    if scene.blocks.iter().all(|b| b.text.trim().is_empty()) {
        issues.push(issue(scene, "emptyScene", "This scene has no text."));
    } else if scene.blocks.iter().any(|b| b.text.trim().is_empty()) {
        issues.push(issue(scene, "emptyBlock", "A block has no text."));
    }
    if scene
        .blocks
        .iter()
        .any(|b| b.kind == Kind::Dialogue && b.speaker.is_empty())
    {
        issues.push(issue(scene, "missingSpeaker", "Dialogue has no speaker."));
    }
    let mut labels = HashSet::new();
    if scene
        .choices
        .iter()
        .any(|c| !labels.insert(c.label.trim().to_lowercase()))
    {
        issues.push(issue(
            scene,
            "duplicateChoice",
            "Multiple choices have the same label.",
        ));
    }
    if scene.choices.iter().any(|c| {
        let link = &graph.links[c.id.as_str()];
        [link.condition, link.effect].contains(&Rule::Invalid)
    }) {
        issues.push(issue(
            scene,
            "invalidFlag",
            "Use a flag name or a negated name such as !key.",
        ));
    }
}

#[derive(Clone, Copy, Default)]
struct SceneVisits {
    first: Option<usize>,
    blocked: Option<usize>,
    trapped: Option<usize>,
}

enum Arrival<'a> {
    Via { parent: usize, choice: &'a str },
    Published(usize),
}

struct Routes<'a> {
    arrivals: Vec<Arrival<'a>>,
    slots: Vec<Value>,
}

impl Routes<'_> {
    // Publish only paths needed for diagnostics. A previously emitted prefix
    // ends the walk, so each tree edge is copied once across the entire report.
    fn witness(&mut self, mut state: usize) -> Value {
        if self.slots.is_empty() {
            self.slots.push(Value::Null);
        }
        let mut path = Vec::new();
        let mut slot = loop {
            match self.arrivals[state] {
                Arrival::Published(slot) => break slot,
                Arrival::Via { parent, choice } => {
                    path.push((state, choice));
                    state = parent;
                }
            }
        };
        for (state, choice) in path.into_iter().rev() {
            self.slots.push(json!({"parent":slot,"choice":choice}));
            slot = self.slots.len() - 1;
            self.arrivals[state] = Arrival::Published(slot);
        }
        json!(slot)
    }
}

// Exclude branches with no way back to the requested scene. This pass only
// prunes edges. Every edge used in a witness still goes through the player.
fn relevant_choices<'a>(project: &'a Project, graph: &Graph, target: usize) -> Vec<Vec<&'a str>> {
    let mut incoming = vec![vec![]; project.scenes.len()];
    for link in graph.links.values() {
        incoming[link.target].push(link.source);
    }
    let mut reaches = vec![false; project.scenes.len()];
    let mut pending = vec![target];
    reaches[target] = true;
    while let Some(scene) = pending.pop() {
        for &source in &incoming[scene] {
            if !reaches[source] {
                reaches[source] = true;
                pending.push(source);
            }
        }
    }
    project
        .scenes
        .iter()
        .map(|scene| {
            scene
                .choices
                .iter()
                .map(|choice| choice.id.as_str())
                .filter(|&id| reaches[graph.links[id].target])
                .collect()
        })
        .collect()
}

// Diagnostics and suggested test paths use the same search limits. Count
// failed guards as work and charge state width even for a repeated visit.
struct SearchBudget {
    transitions: usize,
    copies: usize,
}

impl SearchBudget {
    fn new() -> Self {
        Self {
            transitions: 250_000,
            copies: 2_000_000,
        }
    }

    fn follow<'a>(
        &mut self,
        link: &Link<'a>,
        current: &State<'a>,
        states: usize,
    ) -> std::result::Result<Option<State<'a>>, ()> {
        self.transitions = self.transitions.checked_sub(1).ok_or(())?;
        if !link.allowed(current) {
            return Ok(None);
        }
        if self.copies < current.width() || states >= MAX_STATES {
            return Err(());
        }
        let mut next = current.clone();
        link.apply(&mut next, |_, _, _| {});
        self.copies = self
            .copies
            .checked_sub(current.width().max(next.width()))
            .ok_or(())?;
        Ok(Some(next))
    }
}

pub fn analyze(project: &Project) -> Value {
    let graph = Graph::for_analysis(project);
    let mut issues = Vec::new();
    let mut words = 0;
    for scene in &project.scenes {
        lint(scene, &graph, &mut issues);
        words += scene
            .blocks
            .iter()
            .map(|b| b.text.unicode_words().count())
            .sum::<usize>();
    }

    // Breadth-first traversal of (scene, relevant flags and variable values).
    // Bound wide graphs, deep paths and the cost of copying large states.
    // Never infer absence on cutoff.
    let mut states = vec![(graph.entry, State::default())];
    let mut indices = HashMap::from([(states[0].clone(), 0)]);
    let mut parents: Vec<Vec<usize>> = vec![vec![]];
    let mut terminals = Vec::new();
    let mut available = HashSet::new();
    let mut visits = vec![SceneVisits::default(); project.scenes.len()];
    let mut routes = Routes {
        arrivals: vec![Arrival::Published(0)],
        slots: Vec::new(),
    };
    let mut budget = SearchBudget::new();
    let mut cursor = 0;
    'explore: while cursor < states.len() {
        let (source, current) = states[cursor].clone();
        let scene = &project.scenes[source];
        let mut entered = false;
        for choice in &scene.choices {
            let link = &graph.links[choice.id.as_str()];
            let next = match budget.follow(link, &current, states.len()) {
                Ok(Some(next)) => next,
                Ok(None) => continue,
                Err(()) => break 'explore,
            };
            entered = true;
            available.insert(&choice.id);
            let state = (link.target, next);
            let index = indices.entry(state.clone()).or_insert_with(|| {
                let index = states.len();
                states.push(state);
                parents.push(vec![]);
                // BFS discovers the shortest route first. Keep it even if a
                // later choice revisits this exact state through a loop.
                routes.arrivals.push(Arrival::Via {
                    parent: cursor,
                    choice: &choice.id,
                });
                index
            });
            parents[*index].push(cursor);
        }
        if scene.choices.is_empty() {
            terminals.push(cursor);
        } else if !entered {
            visits[source].blocked.get_or_insert(cursor);
        }
        cursor += 1;
    }
    let complete = cursor == states.len();
    if !complete {
        issues.push(issue(
            &project.scenes[states[cursor].0],
            "capacity",
            "Analysis reached the exploration limit. Some paths were not checked.",
        ));
    }
    // Walk the reverse state graph from actual endings. A loop with an exit
    // is playable, while a loop whose exit needs an impossible flag is not.
    let mut can_finish = vec![false; states.len()];
    while let Some(node) = terminals.pop() {
        if !can_finish[node] {
            can_finish[node] = true;
            terminals.extend(&parents[node]);
        }
    }
    for (index, ((scene, _), exit)) in states.iter().zip(can_finish).enumerate() {
        visits[*scene].first.get_or_insert(index);
        if complete && !exit {
            visits[*scene].trapped.get_or_insert(index);
        }
    }
    let mut reachable = 0;
    let mut endings = 0;
    for (visit, scene) in visits.iter().zip(&project.scenes) {
        let Some(first) = visit.first else {
            if complete {
                issues.push(issue(
                    scene,
                    "unreachable",
                    "No path reaches this scene from the start.",
                ));
            }
            continue;
        };
        reachable += 1;
        if scene.choices.is_empty() {
            endings += 1;
        }
        if let Some(state) = visit.blocked {
            let mut finding = issue(
                scene,
                "blocked",
                "A reachable state has no available choice.",
            );
            finding["witness"] = routes.witness(state);
            issues.push(finding);
        } else if let Some(state) = visit.trapped {
            let mut finding = issue(
                scene,
                "noExit",
                "At least one path here has no way to an ending.",
            );
            finding["witness"] = routes.witness(state);
            issues.push(finding);
        }
        if !complete {
            continue;
        }
        let never: Vec<_> = scene
            .choices
            .iter()
            .filter(|c| !available.contains(&c.id))
            .map(|c| &c.id)
            .collect();
        if !never.is_empty() {
            let mut finding = issue(
                scene,
                "neverAvailable",
                "At least one choice is never available.",
            );
            finding["witness"] = routes.witness(first);
            finding["choiceIds"] = json!(never);
            issues.push(finding);
        }
    }
    let mut report = json!({"reachable": reachable, "endings": endings,
                            "words": words, "complete": complete});
    report["issues"] = Value::Array(issues);
    if !routes.slots.is_empty() {
        report["routes"] = Value::Array(routes.slots);
    }
    report
}
