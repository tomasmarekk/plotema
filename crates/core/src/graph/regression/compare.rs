use super::{
    Baseline, Cursor, Engine, HashSet, Invalid, Menu, Project, Result, SUITE_CASES,
    SUITE_OBSERVATIONS, SUITE_STEPS, Serialize, Value, json,
};
use super::{
    Observed, TurnCheck,
    turn::{Levels, Watch},
};
use plotema_runtime::journal::{Journal, Timeline};

#[derive(Serialize)]
pub(super) struct Difference {
    at: usize,
    pub(super) code: &'static str,
    key: String,
    expected: String,
    actual: String,
    #[serde(rename = "objectiveId", skip_serializing_if = "Option::is_none")]
    objective_id: Option<Box<str>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<Box<TurnCheck>>,
}

pub(super) fn difference(
    at: usize,
    code: &'static str,
    key: &str,
    expected: impl ToString,
    actual: impl ToString,
) -> Difference {
    Difference {
        at,
        code,
        key: key.into(),
        expected: expected.to_string(),
        actual: actual.to_string(),
        objective_id: None,
        turn: None,
    }
}

fn turn_difference(check: &TurnCheck, levels: Option<&Levels>) -> Option<Difference> {
    let mut change = match levels {
        None => difference(
            check.step,
            "arcTurn",
            &check.arc_id,
            &check.point_id,
            "missing",
        ),
        Some(actual) if check.arrival != actual.arrival => difference(
            check.step,
            "arcArrival",
            &check.arc_id,
            check.arrival,
            actual.arrival,
        ),
        Some(actual) if check.after != actual.after => difference(
            check.step,
            "arcAfter",
            &check.arc_id,
            check.after,
            actual.after,
        ),
        _ => return None,
    };
    change.turn = Some(Box::new(check.clone()));
    Some(change)
}

fn journal_difference(
    at: usize,
    trace: &[Observed],
    route: &Timeline<'_>,
    offset: &mut usize,
) -> Option<Difference> {
    // Until the first difference the two offsets are equal. Read only new
    // events, retaining step order even for repeated entries into a scene.
    let expected = &trace[*offset..];
    let expected = &expected[..expected.partition_point(|e| e.step == at)];
    let actual = route.entries("").skip(*offset).collect::<Vec<_>>();
    *offset += expected.len();
    for i in 0..expected.len().max(actual.len()) {
        let before = expected.get(i);
        let after = actual.get(i);
        let (mut change, objective) = match (before, after) {
            (Some(old), Some(new))
                if old.stage_id == new.stage_id && old.objective_id == new.objective_id =>
            {
                if old.outcome == new.outcome {
                    continue;
                }
                (
                    difference(
                        at,
                        "journal",
                        &old.stage_id,
                        old.outcome.as_str(),
                        new.outcome.as_str(),
                    ),
                    old.objective_id.as_str(),
                )
            }
            (Some(old), Some(new))
                if actual[i..]
                    .iter()
                    .any(|e| e.stage_id == old.stage_id && e.objective_id == old.objective_id) =>
            {
                if expected[i..]
                    .iter()
                    .any(|e| e.stage_id == new.stage_id && e.objective_id == new.objective_id)
                {
                    (
                        difference(
                            at,
                            "journalOrder",
                            &old.stage_id,
                            &old.stage_id,
                            new.stage_id,
                        ),
                        old.objective_id.as_str(),
                    )
                } else {
                    (
                        difference(at, "journal", new.stage_id, "missing", new.outcome.as_str()),
                        new.objective_id,
                    )
                }
            }
            (Some(old), _) => (
                difference(
                    at,
                    "journal",
                    &old.stage_id,
                    old.outcome.as_str(),
                    "missing",
                ),
                old.objective_id.as_str(),
            ),
            (None, Some(new)) => (
                difference(at, "journal", new.stage_id, "missing", new.outcome.as_str()),
                new.objective_id,
            ),
            (None, None) => unreachable!(),
        };
        change.objective_id = Some(objective.into());
        return Some(change);
    }
    None
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Outcome<'a> {
    pub(super) passed: bool,
    steps: usize,
    scene_id: &'a str,
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    first: Option<Difference>,
    #[serde(skip_serializing_if = "Option::is_none")]
    turn: Option<Levels>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    turns: Vec<Option<Levels>>,
}

#[derive(Default)]
pub(super) struct Coverage<'a> {
    pub(super) scenes: HashSet<&'a str>,
    pub(super) taken: HashSet<&'a str>,
    pub(super) allowed: HashSet<&'a str>,
    pub(super) denied: HashSet<&'a str>,
}

impl Coverage<'_> {
    fn ordered(&self, project: &Project) -> Value {
        let scenes = project
            .scenes
            .iter()
            .filter(|s| self.scenes.contains(s.id.as_str()))
            .map(|s| &s.id)
            .collect::<Vec<_>>();
        let choices = |set: &HashSet<&str>| {
            project
                .scenes
                .iter()
                .flat_map(|s| &s.choices)
                .filter(|c| set.contains(c.id.as_str()))
                .map(|c| &c.id)
                .collect::<Vec<_>>()
        };
        json!({"scenes":scenes,"taken":choices(&self.taken),"allowed":choices(&self.allowed),"denied":choices(&self.denied)})
    }
}

fn menu_difference(at: usize, expected: &Menu<String>, actual: &Menu<&str>) -> Option<Difference> {
    if expected.status() != actual.status() {
        return Some(difference(
            at,
            "status",
            "",
            expected.status(),
            actual.status(),
        ));
    }
    for (state, before, now) in [
        ("available", &expected.available, &actual.available),
        ("blocked", &expected.blocked, &actual.blocked),
    ] {
        if before == now {
            continue;
        }
        for id in before {
            let current = actual.outcome(id);
            if current != state {
                return Some(difference(at, state, id, state, current));
            }
        }
        for id in now {
            let old = expected.outcome(id);
            if old != state {
                return Some(difference(at, state, id, old, state));
            }
        }
    }
    None
}

impl Engine<'_> {
    // Compare the entire original variable domain once. Until a mismatch
    // occurs, a later difference must be in the union of the two deltas.
    // Fresh variables do not affect a test unless they change its behavior.
    fn state_difference(
        &self,
        at: usize,
        baseline: &Baseline,
        cursor: &Cursor<'_>,
    ) -> Option<Difference> {
        let expected = &baseline.frames[at];
        let tracked = &baseline.frames[0].values;
        if at == 0 {
            for (id, &value) in tracked {
                let Some(variable) = self.graph.variables.get(id.as_str()) else {
                    return Some(difference(0, "variable", id, value, "missing"));
                };
                let actual = cursor.state.value(variable);
                if actual != value {
                    return Some(difference(0, "variable", id, value, actual));
                }
            }
            return None;
        }
        for (id, &value) in &expected.values {
            let actual = cursor.state.value(self.graph.variables[id.as_str()]);
            if value != actual {
                return Some(difference(at, "variable", id, value, actual));
            }
        }
        for (&key, &(before, after)) in &cursor.delta.values {
            if tracked.contains_key(key) && !expected.values.contains_key(key) {
                return Some(difference(at, "variable", key, before, after));
            }
        }
        let flag = expected
            .flag
            .as_deref()
            .map(|s| s.strip_prefix('!').map_or((s, true), |k| (k, false)));
        if flag != cursor.delta.flag {
            if let Some((key, value)) = flag {
                return Some(difference(at, "flag", key, value, !value));
            }
            if let Some((key, value)) = cursor.delta.flag {
                return Some(difference(at, "flag", key, !value, value));
            }
        }
        None
    }

    fn compare(
        &self,
        at: usize,
        baseline: &Baseline,
        cursor: &Cursor<'_>,
        actual: &Menu<&str>,
    ) -> Option<Difference> {
        let expected = &baseline.frames[at];
        let scene = &self.project.scenes[cursor.scene].id;
        if scene != &expected.scene_id {
            return Some(difference(
                at,
                if at == 0 { "start" } else { "scene" },
                "",
                &expected.scene_id,
                scene,
            ));
        }
        if let Some(id) = baseline.route.path.get(at) {
            let outcome = actual.outcome(id);
            if outcome != "available" {
                return Some(difference(
                    at,
                    if outcome == "blocked" {
                        "locked"
                    } else {
                        "choice"
                    },
                    id,
                    "available",
                    outcome,
                ));
            }
        }
        self.state_difference(at, baseline, cursor)
            .or_else(|| menu_difference(at, &baseline.menus[expected.menu], actual))
    }
}

impl<'a> Engine<'a> {
    fn run(
        &self,
        baseline: &Baseline,
        journal: &Journal,
        coverage: &mut Coverage<'a>,
        remaining: &mut usize,
        mut visit: impl FnMut(usize),
    ) -> Result<Outcome<'a>> {
        let route = &baseline.route;
        let mut cursor = match self.start(route) {
            Ok(c) => c,
            Err(error) => {
                let scene_id = if error.code == "start" {
                    ""
                } else {
                    let index = if route.start.is_empty() {
                        self.graph.entry
                    } else {
                        self.scenes[route.start.as_str()]
                    };
                    &self.project.scenes[index].id
                };
                return Ok(Outcome {
                    passed: false,
                    steps: 0,
                    scene_id,
                    status: "invalid",
                    first: Some(error),
                    turn: None,
                    turns: baseline.turns.iter().map(|_| None).collect(),
                });
            }
        };
        let mut first = None;
        let mut steps = 0;
        let mut offset = 0;
        let checks = baseline.checks();
        let mut watch = Watch::new(self.project, checks.iter().map(|c| c.arc_id.as_str()));
        let mut turns = Vec::with_capacity(checks.len());
        let mut progress = baseline
            .journal
            .as_ref()
            .map(|trace| (trace, journal.start(&self.project.scenes[cursor.scene].id)));
        loop {
            let scene = &self.project.scenes[cursor.scene];
            let menu = self.menu(&mut cursor, remaining)?;
            visit(cursor.scene);
            coverage.scenes.insert(&scene.id);
            coverage.allowed.extend(menu.available.iter().copied());
            coverage.denied.extend(menu.blocked.iter().copied());
            if first.is_none() {
                first = self.compare(steps, baseline, &cursor, &menu);
                if first.is_none()
                    && let Some((trace, timeline)) = &progress
                {
                    first = journal_difference(steps, trace, timeline, &mut offset);
                }
            }
            // Keep observing after an earlier difference. Writers must be
            // able to see what a full recapture would actually accept.
            while let Some(check) = checks.get(turns.len()).filter(|c| c.step == steps) {
                let reading = (baseline.frames[steps].scene_id == scene.id)
                    .then(|| watch.read(check, &scene.id))
                    .flatten();
                if first.is_none() {
                    first = turn_difference(check, reading.as_ref());
                }
                turns.push(reading);
            }
            if turns.len() < checks.len() {
                watch.leave(steps, &scene.id);
            }
            // A mismatch is not a stop condition. Still count every choice
            // and scene that can actually be exercised on the current draft.
            if let Some(id) = route.path.get(steps)
                && let Ok(index) = menu.available.binary_search(&id.as_str())
            {
                coverage.taken.insert(menu.available[index]);
                self.advance(&mut cursor, id)?;
                if first.is_none()
                    && let Some((_, timeline)) = &mut progress
                {
                    timeline.advance(id, &self.project.scenes[cursor.scene].id);
                }
                steps += 1;
            } else {
                // Preserve a slot for each unreached check, even if an
                // earlier choice was removed and replay ended early.
                turns.resize_with(checks.len(), || None);
                let turn = if turns.len() == 1 {
                    turns.pop().flatten()
                } else {
                    None
                };
                return Ok(Outcome {
                    passed: first.is_none(),
                    steps,
                    scene_id: &scene.id,
                    status: menu.status(),
                    first,
                    turn,
                    turns,
                });
            }
        }
    }
}

/// Return the visits made on the current draft. The recorded frames describe
/// the old draft, and the suite's coverage sets discard order and repetitions.
pub(crate) fn trace(project: &Project, baseline: &Baseline) -> Result<(Vec<usize>, Value)> {
    baseline.validate()?;
    let mut visits = Vec::with_capacity(baseline.route.path.len() + 1);
    let mut remaining = super::CASE_OBSERVATIONS;
    let outcome = Engine::new(project).run(
        baseline,
        &super::draft(project.objectives.iter().flatten())?,
        &mut Coverage::default(),
        &mut remaining,
        |index| visits.push(index),
    )?;
    Ok((visits, json!(outcome)))
}

pub(super) fn evaluate<'a>(
    project: &'a Project,
    baselines: &[&Baseline],
) -> Result<(Vec<Outcome<'a>>, Coverage<'a>)> {
    evaluate_with(project, baselines, |_, _| {})
}

// Indices refer to the supplied edition of the script. Keep every visit,
// including returns to the same scene after a different decision.
pub(crate) fn journeys(project: &Project, baselines: &[&Baseline]) -> Result<Vec<Value>> {
    let mut visits = vec![Vec::new(); baselines.len()];
    let (results, _) = evaluate_with(project, baselines, |test, scene| visits[test].push(scene))?;
    Ok(results
        .iter()
        .zip(visits)
        .map(|(outcome, path)| {
            let mut result = json!(outcome);
            result["visits"] = json!(path);
            result
        })
        .collect())
}

/// Keep the order and multiplicity of visits, but do not serialize unrelated
/// differences, character checks or choice history to the arc editor.
pub(crate) fn visits(project: &Project, baselines: &[&Baseline]) -> Result<Vec<Vec<usize>>> {
    let mut paths = vec![Vec::new(); baselines.len()];
    evaluate_with(project, baselines, |test, scene| paths[test].push(scene))?;
    Ok(paths)
}

fn evaluate_with<'a>(
    project: &'a Project,
    baselines: &[&Baseline],
    mut visit: impl FnMut(usize, usize),
) -> Result<(Vec<Outcome<'a>>, Coverage<'a>)> {
    if baselines.len() > SUITE_CASES
        || baselines.iter().map(|b| b.route.path.len()).sum::<usize>() > SUITE_STEPS
    {
        return Err(Invalid(
            "A suite supports up to 128 tests and 100,000 steps",
        ));
    }
    let mut total = 0;
    for baseline in baselines {
        baseline.validate()?;
        total += baseline.observations();
        if total > SUITE_OBSERVATIONS {
            return Err(Invalid("Story tests exceed one million recorded choices"));
        }
    }
    let engine = Engine::new(project);
    let journal = super::draft(project.objectives.iter().flatten())?;
    let mut coverage = Coverage::default();
    let mut remaining = SUITE_OBSERVATIONS;
    let mut results = Vec::with_capacity(baselines.len());
    for (index, baseline) in baselines.iter().enumerate() {
        results.push(
            engine.run(baseline, &journal, &mut coverage, &mut remaining, |scene| {
                visit(index, scene)
            })?,
        );
    }
    Ok((results, coverage))
}

// A regression run may exercise a new destination after a redirect.
// Only the matching prefix can be opened on the recorded path.
pub(super) struct Recorded<'a> {
    pub results: Vec<Outcome<'a>>,
    pub coverage: Coverage<'a>,
    pub visits: Vec<Vec<usize>>,
}

pub(super) fn recorded<'a>(project: &'a Project, baselines: &[&Baseline]) -> Result<Recorded<'a>> {
    let mut visits = vec![Vec::new(); baselines.len()];
    let mut stopped = vec![false; baselines.len()];
    let (results, coverage) = evaluate_with(project, baselines, |test, scene| {
        if stopped[test] {
            return;
        }
        let path = &mut visits[test];
        if baselines[test].frames[path.len()].scene_id == project.scenes[scene].id {
            path.push(scene);
        } else {
            stopped[test] = true;
        }
    })?;
    Ok(Recorded {
        results,
        coverage,
        visits,
    })
}

pub(crate) fn audit(project: &Project, baselines: &[&Baseline]) -> Result<Value> {
    let Recorded {
        results,
        coverage,
        visits,
    } = recorded(project, baselines)?;
    let complete = visits
        .iter()
        .zip(baselines)
        .all(|(v, b)| v.len() == b.frames.len());
    let continuity = crate::graph::continuity_suite::report(project, &visits, complete);
    Ok(json!({"results":results,"coverage":coverage.ordered(project),"continuity":continuity}))
}

pub(super) fn replay(project: &Project, baselines: &[&Baseline]) -> Result<Value> {
    let (results, coverage) = evaluate(project, baselines)?;
    Ok(json!({"results":results,"coverage":coverage.ordered(project)}))
}
