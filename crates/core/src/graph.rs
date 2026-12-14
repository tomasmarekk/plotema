use crate::{
    Error::Invalid,
    Result,
    model::{Kind, MAX_LINES, Project, Scene},
};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};
use unicode_segmentation::UnicodeSegmentation;

// Intern flag names and scene IDs once. Replaying a long path then costs one
// lookup per choice, even when it returns through a high-degree hub.
type Flags = BTreeSet<usize>;
#[derive(Clone, Copy, PartialEq, Eq)]
enum Rule {
    Empty,
    Invalid,
    Flag(usize, bool),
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

struct Link {
    source: usize,
    target: usize,
    condition: Rule,
    effect: Rule,
}

struct Graph<'a> {
    entry: usize,
    names: HashMap<&'a str, usize>,
    links: HashMap<&'a str, Link>,
    guards: HashSet<usize>,
}

impl<'a> Graph<'a> {
    fn new(project: &'a Project) -> Self {
        let scenes: HashMap<_, _> = project
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (&s.id, i))
            .collect();
        let mut names = HashMap::new();
        let mut links = HashMap::new();
        let mut guards = HashSet::new();
        for (source, scene) in project.scenes.iter().enumerate() {
            for choice in &scene.choices {
                let condition = Rule::parse(&choice.condition, &mut names);
                if let Rule::Flag(id, _) = condition {
                    guards.insert(id);
                }
                links.insert(
                    choice.id.as_str(),
                    Link {
                        source,
                        target: scenes[&choice.target],
                        condition,
                        effect: Rule::parse(&choice.effect, &mut names),
                    },
                );
            }
        }
        Self {
            entry: project.start_scene_id.as_ref().map_or(0, |id| scenes[id]),
            names,
            links,
            guards,
        }
    }
}

pub fn play(
    project: &Project,
    start: Option<&str>,
    path: &[String],
    initial: &[String],
) -> Result<Value> {
    if path.len() > MAX_LINES || initial.len() > MAX_LINES {
        return Err(Invalid("Playback exceeds the step or flag limit"));
    }
    let mut graph = Graph::new(project);
    let mut scene = match start {
        Some(id) => project
            .scenes
            .iter()
            .position(|s| s.id == id)
            .ok_or(Invalid("Unknown start"))?,
        None => graph.entry,
    };
    let mut flags = Flags::new();
    for name in initial {
        let Rule::Flag(id, true) = Rule::parse(name, &mut graph.names) else {
            return Err(Invalid("Expected a positive initial flag name"));
        };
        flags.insert(id);
    }
    let mut trail = vec![&project.scenes[scene].id];
    for id in path {
        let link = graph
            .links
            .get(id.as_str())
            .ok_or(Invalid("Unknown choice"))?;
        if link.source != scene || !link.condition.matches(&flags) {
            return Err(Invalid("Choice unavailable on this path"));
        }
        link.effect.apply(&mut flags);
        scene = link.target;
        trail.push(&project.scenes[scene].id);
    }
    let scene = &project.scenes[scene];
    let mut available = Vec::new();
    let mut blocked = Vec::new();
    for c in &scene.choices {
        if graph.links[c.id.as_str()].condition.matches(&flags) {
            available.push(&c.id);
        } else {
            blocked.push(json!({"id": c.id, "condition": c.condition}));
        }
    }
    let mut names: Vec<_> = graph
        .names
        .iter()
        .filter(|(_, id)| flags.contains(id))
        .map(|(&name, _)| name)
        .collect();
    names.sort_unstable();
    Ok(
        json!({"sceneId": scene.id, "flags": names, "available": available,
        "blocked": blocked, "trail": trail}),
    )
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

pub fn analyze(project: &Project) -> Value {
    let graph = Graph::new(project);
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

    // Breadth-first traversal of (scene, relevant flags). Only flags that can
    // change a guard affect reachability. Budgets cover wide and deep graphs,
    // plus the cost of copying large sets. Never infer absence on cutoff.
    let mut states = vec![(graph.entry, Flags::new())];
    let mut indices = HashMap::from([(states[0].clone(), 0)]);
    let mut parents: Vec<Vec<usize>> = vec![vec![]];
    let mut terminals = Vec::new();
    let mut available = HashSet::new();
    let mut blocked = HashSet::new();
    let mut transitions = 250_000usize;
    let mut copies = 2_000_000usize;
    let mut cursor = 0;
    'explore: while cursor < states.len() {
        let (source, flags) = states[cursor].clone();
        let scene = &project.scenes[source];
        let mut entered = false;
        for choice in &scene.choices {
            if transitions == 0 {
                break 'explore;
            }
            transitions -= 1;
            let link = &graph.links[choice.id.as_str()];
            if !link.condition.matches(&flags) {
                continue;
            }
            if copies < flags.len() || states.len() >= 50_000 {
                break 'explore;
            }
            copies -= flags.len();
            entered = true;
            available.insert(&choice.id);
            let mut next = flags.clone();
            if let Rule::Flag(id, _) = link.effect
                && graph.guards.contains(&id)
            {
                link.effect.apply(&mut next);
            }
            let state = (link.target, next);
            let index = indices.entry(state.clone()).or_insert_with(|| {
                let index = states.len();
                states.push(state);
                parents.push(vec![]);
                index
            });
            parents[*index].push(cursor);
        }
        if scene.choices.is_empty() {
            terminals.push(cursor);
        } else if !entered {
            blocked.insert(source);
        }
        cursor += 1;
    }
    let complete = cursor == states.len();
    let reached: HashSet<_> = states.iter().map(|(s, _)| *s).collect();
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
    let trapped: HashSet<_> = states
        .iter()
        .zip(can_finish)
        .filter_map(|((scene, _), exit)| (!exit).then_some(*scene))
        .collect();
    for (i, scene) in project.scenes.iter().enumerate() {
        if blocked.contains(&i) {
            issues.push(issue(
                scene,
                "blocked",
                "A reachable state has no available choice.",
            ));
        }
        if !complete {
            continue;
        }
        if !reached.contains(&i) {
            issues.push(issue(
                scene,
                "unreachable",
                "No path reaches this scene from the start.",
            ));
            continue;
        }
        if !blocked.contains(&i) && trapped.contains(&i) {
            issues.push(issue(
                scene,
                "noExit",
                "At least one path here has no way to an ending.",
            ));
        }
        if scene.choices.iter().any(|c| !available.contains(&c.id)) {
            issues.push(issue(
                scene,
                "neverAvailable",
                "At least one choice is never available.",
            ));
        }
    }
    let endings = reached
        .iter()
        .filter(|&&i| project.scenes[i].choices.is_empty())
        .count();
    json!({"issues": issues, "reachable": reached.len(), "endings": endings,
           "words": words, "complete": complete})
}
