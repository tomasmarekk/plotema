//! Check the author's current rules on recorded paths. A test can still
//! match its baseline when two branches disagree about an object or fact.
use super::{
    guarded::{Paths, Reading, places},
    knowledge, world_continuity,
};
use crate::{facts::Kind, model::Project};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;

// All three kinds share one suite budget, including events that only set
// state. Never return a partial set of counts on exhaustion.
pub(super) const MAX_WORK: usize = 2_000_000;
const MAX_REPORT: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(untagged)]
pub(super) enum ReadingValue<'a> {
    Level(i8),
    Known(bool),
    State(&'a str),
}

#[derive(Clone, Copy, Serialize)]
pub(super) struct Origin<'a> {
    id: &'a str,
    step: usize,
}

#[derive(Serialize)]
struct Example<'a> {
    test: usize,
    step: usize,
    actual: ReadingValue<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    origin: Option<Origin<'a>>,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Rule<'a> {
    pub kind: &'static str,
    pub id: &'a str,
    pub event_id: &'a str,
    pub expected: ReadingValue<'a>,
}

#[derive(Serialize)]
struct Check<'a> {
    #[serde(flatten)]
    rule: Rule<'a>,
    passed: usize,
    failed: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    success: Option<Example<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<Example<'a>>,
}

impl<'a> Check<'a> {
    fn new(rule: Rule<'a>) -> Self {
        Self {
            rule,
            passed: 0,
            failed: 0,
            success: None,
            failure: None,
        }
    }

    // One witness for each outcome is sufficient for a side-by-side
    // comparison. Counts include every visit, even repeated ones.
    fn observe(
        &mut self,
        test: usize,
        step: usize,
        actual: ReadingValue<'a>,
        origin: Option<Origin<'a>>,
    ) {
        let (count, first) = if actual == self.rule.expected {
            (&mut self.passed, &mut self.success)
        } else {
            (&mut self.failed, &mut self.failure)
        };
        *count += 1;
        first.get_or_insert(Example {
            test,
            step,
            actual,
            origin,
        });
    }
}

// Guarded search keeps only one owner's state at a time. Replaying
// a real path runs the same operations for every owner in scene order.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Memory<'a> {
    Arc(i8),
    Fact(u128),
    Track(&'a str),
}

#[derive(Clone, Copy)]
enum Op<'a> {
    Turn(i8),
    Knowledge(knowledge::Action),
    World(&'a crate::world_tracks::Event),
}

impl<'a> Op<'a> {
    fn apply(self, memory: &mut Memory<'a>) -> ReadingValue<'a> {
        match (self, memory) {
            (Self::Turn(next), Memory::Arc(value)) => {
                ReadingValue::Level(std::mem::replace(value, next))
            }
            (Self::Knowledge(event), Memory::Fact(mask)) => {
                let knew = *mask & event.actor != 0;
                event.apply(mask);
                ReadingValue::Known(knew)
            }
            (Self::World(event), Memory::Track(state)) => {
                let before = *state;
                world_continuity::apply(event, state);
                ReadingValue::State(before)
            }
            _ => unreachable!("operation belongs to a different continuity owner"),
        }
    }
}

struct Action<'a> {
    scene: usize,
    event: &'a str,
    op: Op<'a>,
    rule: Option<usize>,
}
struct Owner<'a> {
    initial: Memory<'a>,
    actions: Vec<Action<'a>>,
}

pub(super) struct Book<'a> {
    pub rules: Vec<Rule<'a>>,
    owners: Vec<Owner<'a>>,
    by_scene: Vec<Vec<(usize, usize)>>,
}

#[derive(Default)]
pub(super) struct Proof {
    pub success: Option<usize>,
    pub failure: Option<usize>,
}

impl<'a> Book<'a> {
    pub fn new(project: &'a Project) -> Self {
        let places = places(project);
        let scenes: HashMap<_, _> = project
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id.as_str(), i))
            .collect();
        let mut rules = Vec::new();
        let mut register = |kind, id, event_id, expected| {
            let slot = rules.len();
            rules.push(Rule {
                kind,
                id,
                event_id,
                expected,
            });
            slot
        };
        let mut owners = Vec::new();
        // Register detached checks too. They stay untested and cannot
        // create a proposed path until the author attaches them.
        for arc in project.character_arcs.iter().flatten() {
            let mut actions = Vec::new();
            for point in &arc.points {
                let rule = point.expected.map(|value| {
                    register(
                        "arc",
                        arc.id.as_str(),
                        point.id.as_str(),
                        ReadingValue::Level(value),
                    )
                });
                if let Some(&scene) = point.scene_id.as_deref().and_then(|id| scenes.get(id)) {
                    actions.push(Action {
                        scene,
                        event: &point.id,
                        op: Op::Turn(point.value),
                        rule,
                    });
                }
            }
            owners.push(Owner {
                initial: Memory::Arc(arc.initial),
                actions,
            });
        }
        for fact in project.facts.iter().flatten() {
            let keys: Vec<_> = fact
                .events
                .iter()
                .map(|e| {
                    let known = match e.kind {
                        Kind::Knows | Kind::Tell => true,
                        Kind::Unaware => false,
                        Kind::Learn | Kind::Forget => return None,
                    };
                    Some(register(
                        "fact",
                        fact.id.as_str(),
                        e.id.as_str(),
                        ReadingValue::Known(known),
                    ))
                })
                .collect();
            let plan = knowledge::Plan::new(fact, &places, project, Reading::Paths);
            let actions = plan
                .actions
                .into_iter()
                .map(|a| Action {
                    scene: a.scene,
                    event: &fact.events[a.index].id,
                    op: Op::Knowledge(a),
                    rule: keys[a.index],
                })
                .collect();
            owners.push(Owner {
                initial: Memory::Fact(plan.initial),
                actions,
            });
        }
        for track in project.world_tracks.iter().flatten() {
            let keys: Vec<_> = track
                .events
                .iter()
                .map(|e| {
                    e.expected.as_deref().map(|state| {
                        register(
                            "track",
                            track.id.as_str(),
                            e.id.as_str(),
                            ReadingValue::State(state),
                        )
                    })
                })
                .collect();
            let actions = world_continuity::ordered(track, project, &places, Reading::Paths)
                .into_iter()
                .map(|a| {
                    let event = &track.events[a.index];
                    Action {
                        scene: a.scene,
                        event: &event.id,
                        op: Op::World(event),
                        rule: keys[a.index],
                    }
                })
                .collect();
            owners.push(Owner {
                initial: Memory::Track(&track.initial),
                actions,
            });
        }
        let mut by_scene = vec![vec![]; project.scenes.len()];
        for (i, owner) in owners.iter().enumerate() {
            for (j, action) in owner.actions.iter().enumerate() {
                by_scene[action.scene].push((i, j));
            }
        }
        Self {
            rules,
            owners,
            by_scene,
        }
    }

    pub fn witnesses(&self, project: &'a Project) -> (Paths<'a>, Vec<Proof>, bool) {
        let mut paths = Paths::new();
        let setters = self.rules.len();
        let mut proofs: Vec<_> = self.rules.iter().map(|_| Proof::default()).collect();
        // A setter must run, but has no outcome that needs a path.
        proofs.push(Proof {
            success: Some(0),
            failure: Some(0),
        });
        let mut complete = true;
        for owner in &self.owners {
            if !owner.actions.iter().any(|a| a.rule.is_some()) {
                continue;
            }
            paths.prepare(project);
            complete &= paths.explore(
                owner.initial,
                owner
                    .actions
                    .iter()
                    .map(|a| (a.scene, a.rule.unwrap_or(setters), a)),
                &mut proofs,
                |action, memory, proof| {
                    let actual = action.op.apply(memory);
                    if action.rule.is_none_or(|i| self.rules[i].expected == actual) {
                        &mut proof.success
                    } else {
                        &mut proof.failure
                    }
                },
            );
            if paths.remaining == 0 && !complete {
                break;
            }
        }
        proofs.pop();
        (paths, proofs, complete)
    }

    pub fn read(
        &self,
        path: &[usize],
        remaining: &mut usize,
        mut observe: impl FnMut(usize, usize, ReadingValue<'a>, Option<Origin<'a>>),
    ) -> Option<()> {
        let mut values: Vec<_> = self.owners.iter().map(|o| o.initial).collect();
        let mut origins = HashMap::new();
        for (step, &scene) in path.iter().enumerate() {
            let actions = &self.by_scene[scene];
            *remaining = remaining.checked_sub(actions.len())?;
            for &(i, j) in actions {
                let action = &self.owners[i].actions[j];
                let before = values[i];
                let actual = action.op.apply(&mut values[i]);
                if let Some(slot) = action.rule {
                    let actor = match action.op {
                        Op::Knowledge(event) => event.actor,
                        _ => 0,
                    };
                    observe(slot, step, actual, origins.get(&(i, actor)).copied());
                }
                // Turns always set a level. For objects and knowledge only
                // actual changes establish a new origin, including transfers
                // where the recipient differs from the checked speaker.
                let changed = match (before, values[i]) {
                    (Memory::Fact(a), Memory::Fact(b)) if a != b => a ^ b,
                    (Memory::Arc(_), _) => 0,
                    (Memory::Track(a), Memory::Track(b)) if a != b => 0,
                    _ => continue,
                };
                origins.insert(
                    (i, changed),
                    Origin {
                        id: action.event,
                        step,
                    },
                );
            }
        }
        Some(())
    }
}

pub(super) fn report(project: &Project, visits: &[Vec<usize>], complete: bool) -> Value {
    let book = Book::new(project);
    let mut checks: Vec<_> = book.rules.iter().copied().map(Check::new).collect();
    let limited = || json!({"limited":true,"complete":false});
    let mut remaining = MAX_WORK;
    for (test, path) in visits.iter().enumerate() {
        if book
            .read(path, &mut remaining, |index, step, actual, origin| {
                checks[index].observe(test, step, actual, origin);
            })
            .is_none()
        {
            return limited();
        }
    }
    let passed = checks.iter().map(|r| r.passed).sum::<usize>();
    let failed = checks.iter().map(|r| r.failed).sum::<usize>();
    let untested = checks.iter().filter(|r| r.passed + r.failed == 0).count();
    let through: Vec<_> = visits.iter().map(|path| path.len() as i64 - 1).collect();
    if serde_json::to_writer(crate::Budget(MAX_REPORT - 4096), &checks).is_err() {
        return limited();
    }
    json!({"complete":complete,"through":through,"passed":passed,"failed":failed,"untested":untested,"checks":checks})
}
