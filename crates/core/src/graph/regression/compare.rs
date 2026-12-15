use super::{
    Baseline, Cursor, Engine, HashSet, Invalid, Menu, Project, Result, SUITE_CASES,
    SUITE_OBSERVATIONS, SUITE_STEPS, Serialize, Value, json,
};

#[derive(Serialize)]
pub(super) struct Difference {
    at: usize,
    pub(super) code: &'static str,
    key: String,
    expected: String,
    actual: String,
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
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Outcome<'a> {
    passed: bool,
    steps: usize,
    scene_id: &'a str,
    status: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    first: Option<Difference>,
}

#[derive(Default)]
struct Coverage<'a> {
    scenes: HashSet<&'a str>,
    taken: HashSet<&'a str>,
    allowed: HashSet<&'a str>,
    denied: HashSet<&'a str>,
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
        coverage: &mut Coverage<'a>,
        remaining: &mut usize,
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
                });
            }
        };
        let mut first = None;
        let mut steps = 0;
        loop {
            let scene = &self.project.scenes[cursor.scene];
            let menu = self.menu(&mut cursor, remaining)?;
            coverage.scenes.insert(&scene.id);
            coverage.allowed.extend(menu.available.iter().copied());
            coverage.denied.extend(menu.blocked.iter().copied());
            if first.is_none() {
                first = self.compare(steps, baseline, &cursor, &menu);
            }
            // A mismatch is not a stop condition. Still count every choice
            // and scene that can actually be exercised on the current draft.
            if let Some(id) = route.path.get(steps)
                && let Ok(index) = menu.available.binary_search(&id.as_str())
            {
                coverage.taken.insert(menu.available[index]);
                self.advance(&mut cursor, id)?;
                steps += 1;
            } else {
                return Ok(Outcome {
                    passed: first.is_none(),
                    steps,
                    scene_id: &scene.id,
                    status: menu.status(),
                    first,
                });
            }
        }
    }
}

pub(super) fn replay(project: &Project, baselines: &[&Baseline]) -> Result<Value> {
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
    let mut coverage = Coverage::default();
    let mut remaining = SUITE_OBSERVATIONS;
    let mut results = Vec::with_capacity(baselines.len());
    for baseline in baselines {
        results.push(engine.run(baseline, &mut coverage, &mut remaining)?);
    }
    Ok(json!({"results":results,"coverage":coverage.ordered(project)}))
}
