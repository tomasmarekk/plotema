//! Check the author's current rules on recorded paths. A test can still
//! match its baseline when two branches disagree about an object or fact.
use super::{
    guarded::{Reading, places},
    knowledge, world_continuity,
};
use crate::{facts::Kind, model::Project};
use serde::Serialize;
use serde_json::{Value, json};
use std::collections::HashMap;

// All three kinds share one suite budget, including events that only set
// state. Never return a partial set of counts on exhaustion.
const MAX_WORK: usize = 2_000_000;
const MAX_REPORT: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(untagged)]
enum ReadingValue<'a> {
    Level(i8),
    Known(bool),
    State(&'a str),
}

#[derive(Clone, Copy, Serialize)]
struct Origin<'a> {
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

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Check<'a> {
    kind: &'static str,
    id: &'a str,
    event_id: &'a str,
    expected: ReadingValue<'a>,
    passed: usize,
    failed: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    success: Option<Example<'a>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure: Option<Example<'a>>,
}

impl<'a> Check<'a> {
    fn new(kind: &'static str, id: &'a str, event_id: &'a str, expected: ReadingValue<'a>) -> Self {
        Self {
            kind,
            id,
            event_id,
            expected,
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
        let (count, first) = if actual == self.expected {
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

enum Event<'a> {
    Arc(usize, usize),
    Fact(usize, &'a knowledge::Action),
    Track(usize, usize),
}

pub(super) fn report(project: &Project, visits: &[Vec<usize>], complete: bool) -> Value {
    let places = places(project);
    let scene_index: HashMap<_, _> = project
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.as_str(), i))
        .collect();
    let arcs = project.character_arcs.as_deref().unwrap_or_default();
    let facts = project.facts.as_deref().unwrap_or_default();
    let tracks = project.world_tracks.as_deref().unwrap_or_default();
    let plans: Vec<_> = facts
        .iter()
        .map(|f| knowledge::Plan::new(f, &places, project, Reading::Paths))
        .collect();
    let mut by_scene: Vec<Vec<(Event, Option<usize>)>> =
        (0..project.scenes.len()).map(|_| vec![]).collect();
    let mut checks = Vec::new();
    let mut register = |check| {
        let index = checks.len();
        checks.push(check);
        index
    };
    // Register unplaced checks as well. They have no dispatch entry and
    // therefore stay untested even when the containing path is exercised.
    for (i, arc) in arcs.iter().enumerate() {
        for (j, point) in arc.points.iter().enumerate() {
            let check = point.expected.map(|v| {
                register(Check::new(
                    "arc",
                    &arc.id,
                    &point.id,
                    ReadingValue::Level(v),
                ))
            });
            if let Some(scene) = point.scene_id.as_deref().and_then(|id| scene_index.get(id)) {
                by_scene[*scene].push((Event::Arc(i, j), check));
            }
        }
    }
    for (i, fact) in facts.iter().enumerate() {
        let keys: Vec<_> = fact
            .events
            .iter()
            .map(|event| {
                let known = match event.kind {
                    Kind::Tell | Kind::Knows => true,
                    Kind::Unaware => false,
                    Kind::Learn | Kind::Forget => return None,
                };
                Some(register(Check::new(
                    "fact",
                    &fact.id,
                    &event.id,
                    ReadingValue::Known(known),
                )))
            })
            .collect();
        for action in &plans[i].actions {
            by_scene[action.scene].push((Event::Fact(i, action), keys[action.index]));
        }
    }
    for (i, track) in tracks.iter().enumerate() {
        let keys: Vec<_> = track
            .events
            .iter()
            .map(|e| {
                e.expected.as_deref().map(|id| {
                    register(Check::new(
                        "track",
                        &track.id,
                        &e.id,
                        ReadingValue::State(id),
                    ))
                })
            })
            .collect();
        for action in world_continuity::ordered(track, project, &places, Reading::Paths) {
            by_scene[action.scene].push((Event::Track(i, action.index), keys[action.index]));
        }
    }

    let limited = || json!({"limited":true,"complete":false});
    let mut remaining = MAX_WORK;
    for (test, path) in visits.iter().enumerate() {
        let mut levels: Vec<_> = arcs.iter().map(|a| (a.initial, None)).collect();
        let mut masks: Vec<_> = plans.iter().map(|plan| plan.initial).collect();
        let mut learned = HashMap::new();
        let mut states: Vec<_> = tracks.iter().map(|t| (t.initial.as_str(), None)).collect();
        for (step, &scene) in path.iter().enumerate() {
            let actions = &by_scene[scene];
            if actions.len() > remaining {
                return limited();
            }
            remaining -= actions.len();
            for (action, key) in actions {
                let (actual, origin) = match *action {
                    Event::Arc(i, j) => {
                        let point = &arcs[i].points[j];
                        let (before, prior) = levels[i];
                        levels[i] = (
                            point.value,
                            Some(Origin {
                                id: &point.id,
                                step,
                            }),
                        );
                        (ReadingValue::Level(before), prior)
                    }
                    Event::Fact(i, event) => {
                        let before = masks[i];
                        let prior = learned.get(&(i, event.actor)).copied();
                        event.apply(&mut masks[i]);
                        let changed = before ^ masks[i];
                        if changed != 0 {
                            let id = &facts[i].events[event.index].id;
                            learned.insert((i, changed), Origin { id, step });
                        }
                        (ReadingValue::Known(before & event.actor != 0), prior)
                    }
                    Event::Track(i, j) => {
                        let event = &tracks[i].events[j];
                        let (before, prior) = states[i];
                        world_continuity::apply(event, &mut states[i].0);
                        if states[i].0 != before {
                            states[i].1 = Some(Origin {
                                id: &event.id,
                                step,
                            });
                        }
                        (ReadingValue::State(before), prior)
                    }
                };
                if let Some(index) = key {
                    checks[*index].observe(test, step, actual, origin);
                }
            }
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
