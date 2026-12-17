//! A choice is remembered only if a guard reads it. During proof search a
//! token also expires after the last component that can observe it. This
//! keeps sequential conversations independent without dropping callbacks.
use super::{Mode, Project};
use crate::model::Choice;
use std::collections::{BTreeSet, HashMap};

// Sorted by expiry first. Ordinary replay uses zero as the sole component
// and keeps the full run in deterministic choice-ID order.
type Token<'a> = (usize, &'a str);
pub(super) type Taken<'a> = BTreeSet<Token<'a>>;

pub(super) struct Index<'a> {
    readers: HashMap<&'a str, usize>,
    component: Vec<usize>,
}

impl<'a> Index<'a> {
    pub fn new(project: &'a Project, analysis: bool) -> Self {
        let component = if analysis
            && project
                .scenes
                .iter()
                .flat_map(|s| &s.choices)
                .any(|c| c.once || c.prior.is_some())
        {
            components(project)
        } else {
            vec![0; project.scenes.len()]
        };
        let mut readers = HashMap::<&str, usize>::new();
        for (i, scene) in project.scenes.iter().enumerate() {
            let mut observe = |key: &'a str| {
                let last = readers.entry(key).or_default();
                *last = (*last).max(component[i]);
            };
            for c in &scene.choices {
                if c.once {
                    observe(&c.id);
                }
                if let Some(prior) = &c.prior {
                    for test in &prior.tests {
                        observe(&test.choice);
                    }
                }
            }
        }
        Self { readers, component }
    }

    pub fn gate(&self, c: &'a Choice, target: usize) -> Gate<'a> {
        Gate::build(
            c,
            self.component[target],
            self.readers.get(c.id.as_str()).copied(),
            |id| self.readers[id],
        )
    }
}

pub(super) struct Gate<'a> {
    remember: Option<Token<'a>>,
    once: bool,
    mode: Mode,
    tests: Vec<(Token<'a>, bool)>,
    destination: usize,
}

impl<'a> Gate<'a> {
    pub(super) fn build(
        c: &'a Choice,
        destination: usize,
        remember: Option<usize>,
        last: impl Fn(&str) -> usize,
    ) -> Self {
        let mut tests = Vec::new();
        if let Some(prior) = &c.prior {
            for test in &prior.tests {
                let token = (last(&test.choice), test.choice.as_str());
                tests.push((token, test.taken));
            }
        }
        Gate {
            remember: remember.map(|last| (last, c.id.as_str())),
            once: c.once,
            mode: c.prior.as_ref().map_or(Mode::All, |p| p.mode),
            tests,
            destination,
        }
    }

    pub fn consumed(&self, taken: &Taken<'a>) -> bool {
        self.once && self.remember.is_some_and(|id| taken.contains(&id))
    }

    pub fn outcomes(&self, taken: &Taken<'a>) -> impl Iterator<Item = bool> {
        self.tests
            .iter()
            .map(|(id, expected)| taken.contains(id) == *expected)
    }

    pub fn passes(&self, taken: &Taken<'a>) -> bool {
        let mut tests = self.outcomes(taken);
        match self.mode {
            Mode::All => tests.all(|v| v),
            Mode::Any => tests.any(|v| v),
        }
    }

    pub fn failed(&self, taken: &Taken<'a>) -> Vec<usize> {
        if self.passes(taken) {
            return vec![];
        }
        self.tests
            .iter()
            .enumerate()
            .filter_map(|(i, (id, expected))| (taken.contains(id) != *expected).then_some(i))
            .collect()
    }

    pub fn record(&self, taken: &mut Taken<'a>) {
        if let Some(token) = self.remember
            && token.0 >= self.destination
        {
            taken.insert(token);
        }
        while taken
            .first()
            .is_some_and(|(last, _)| *last < self.destination)
        {
            taken.pop_first();
        }
    }
}

// Iterative Kosaraju. Ignoring guards is conservative: a guarded path can
// only stay within a component or advance in this topological order.
fn components(project: &Project) -> Vec<usize> {
    let scenes = &project.scenes;
    let ids: HashMap<_, _> = scenes.iter().enumerate().map(|(i, s)| (&s.id, i)).collect();
    let mut incoming = vec![vec![]; scenes.len()];
    let mut seen = vec![false; scenes.len()];
    let mut finish = Vec::with_capacity(scenes.len());
    let mut stack = Vec::new();
    for i in 0..scenes.len() {
        if seen[i] {
            continue;
        }
        seen[i] = true;
        stack.push((i, 0));
        while let Some((source, next)) = stack.pop() {
            if let Some(c) = scenes[source].choices.get(next) {
                let target = ids[&c.target];
                incoming[target].push(source);
                stack.push((source, next + 1));
                if !seen[target] {
                    seen[target] = true;
                    stack.push((target, 0));
                }
            } else {
                finish.push(source);
            }
        }
    }
    let mut component = vec![usize::MAX; scenes.len()];
    let mut pending = Vec::new();
    for (rank, scene) in finish.into_iter().rev().enumerate() {
        if component[scene] != usize::MAX {
            continue;
        }
        component[scene] = rank;
        pending.push(scene);
        while let Some(scene) = pending.pop() {
            for &source in &incoming[scene] {
                if component[source] == usize::MAX {
                    component[source] = rank;
                    pending.push(source);
                }
            }
        }
    }
    component
}
