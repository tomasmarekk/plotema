//! Portable checks for recorded event sequences. The suite contains host
//! inputs and observations, never line text, character names or editor notes.
use super::{Bank, MAX_TRACE_CANDIDATES, Trace, assignments, valid_key};
use crate::{Error::Invalid, MAX_BYTES, Result, check_id, check_name, fingerprint, package};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

pub const FORMAT: &str = "plotema-response-tests-1";
pub const MAX_TESTS: usize = 100;
pub const MAX_CALLS: usize = 50_000;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Suite {
    pub format: String,
    pub project_id: String,
    #[serde(deserialize_with = "package::objects::<_, _, MAX_TESTS>")]
    pub tests: Vec<Case>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Case {
    pub test_id: String,
    pub name: String,
    pub revision: i64,
    #[serde(deserialize_with = "object")]
    pub trace: Trace,
    #[serde(deserialize_with = "object")]
    pub expected: Observations,
}

pub(super) fn object<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    data: D,
) -> Result<T, D::Error> {
    Ok(package::Named::deserialize(data)?.0)
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Observations {
    #[serde(deserialize_with = "assignments")]
    pub initial: BTreeMap<String, i32>,
    #[serde(deserialize_with = "package::objects::<_, _, 10000>")]
    pub rows: Vec<Outcome>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Outcome {
    pub event: String,
    // An empty ID represents an observed silence. A missing field is invalid.
    pub response: String,
    pub dialogue: String,
    #[serde(deserialize_with = "assignments")]
    pub effects: BTreeMap<String, i32>,
}

#[derive(Debug, Serialize)]
pub struct Blocked {
    pub issue: &'static str,
    pub step: usize,
}

#[derive(Debug, Serialize)]
pub struct Change {
    pub step: usize,
    pub selection: bool,
    pub dialogue: bool,
    pub effects: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub initial_changed: bool,
    pub changes: Vec<Change>,
}

impl Comparison {
    pub fn passed(&self) -> bool {
        !self.initial_changed && self.changes.is_empty()
    }
}

impl Observations {
    pub fn compare(&self, actual: &Self) -> Result<Comparison> {
        if self.rows.len() != actual.rows.len() {
            return Err(Invalid("Response test length mismatch"));
        }
        let mut changes = Vec::new();
        for (step, (a, b)) in self.rows.iter().zip(&actual.rows).enumerate() {
            let selection = a.event != b.event || a.response != b.response;
            let dialogue = a.dialogue != b.dialogue;
            let effects = a.effects != b.effects;
            if selection || dialogue || effects {
                changes.push(Change {
                    step,
                    selection,
                    dialogue,
                    effects,
                });
            }
        }
        Ok(Comparison {
            initial_changed: self.initial != actual.initial,
            changes,
        })
    }
}

#[derive(Default)]
pub(super) struct Digests<'a> {
    hashes: HashMap<&'a String, String>,
    exchanges: HashMap<&'a String, String>,
}

impl<'a> Digests<'a> {
    pub(super) fn outcome(
        &mut self,
        bank: &'a Bank,
        session: &super::Session<'_>,
        event_id: &str,
        selected: Option<String>,
    ) -> Outcome {
        let response = selected.unwrap_or_default();
        let mut effects = BTreeMap::new();
        let mut dialogue = String::new();
        if let Some(v) = bank.variant(&response) {
            // Hash each line once. The digest includes speaker identity,
            // display name, text and line identity in performance order.
            dialogue = self
                .exchanges
                .entry(&v.id)
                .or_insert_with(|| {
                    let mut chain = String::new();
                    for id in &v.line_ids {
                        let hash = self.hashes.entry(id).or_insert_with(|| {
                            fingerprint(
                                &serde_json::to_vec(&bank.lines[id]).expect("serializable line"),
                            )
                        });
                        chain.push_str(hash);
                    }
                    fingerprint(chain.as_bytes())
                })
                .clone();
            if let Some(logic) = &v.logic {
                for effect in &logic.effects {
                    effects.insert(effect.variable.clone(), session.values()[&effect.variable]);
                }
            }
        }
        Outcome {
            event: event_id.to_owned(),
            response,
            dialogue,
            effects,
        }
    }
}

pub(super) fn validate_row(step: &super::TraceStep, row: &Outcome, clock: u64) -> Result<()> {
    check_id(&row.event)?;
    if !valid_key(&step.key)
        || step.at_ms < clock
        || step.values.len() > 1000
        || row.effects.len() > 32
    {
        return Err(Invalid("Invalid recorded call"));
    }
    for id in step.values.keys().chain(row.effects.keys()) {
        check_id(id)?;
    }
    if row.response.is_empty() {
        if !row.dialogue.is_empty() || !row.effects.is_empty() {
            return Err(Invalid("Unexpected dialogue or effects on silence"));
        }
    } else {
        check_id(&row.response)?;
        if row.dialogue.len() != 64
            || !row
                .dialogue
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return Err(Invalid("Invalid dialogue digest"));
        }
    }
    Ok(())
}

impl Bank {
    /// Capture consequences at the call that produced them, even if a later
    /// host input overwrites the variable before the end of the recording.
    pub fn observe(&self, trace: &Trace) -> Result<Observations, Blocked> {
        if trace.steps.is_empty() || trace.steps.len() > 10_000 {
            return Err(Blocked {
                issue: "rtFormat",
                step: 0,
            });
        }
        let mut session = self.start(trace.seed);
        let mut initial = BTreeMap::new();
        let mut rows = Vec::with_capacity(trace.steps.len());
        let mut events = HashSet::new();
        let mut digests = Digests::default();
        let mut candidates = 0;
        let mut bytes = 0;
        for (step, call) in trace.steps.iter().enumerate() {
            let fail = |issue| Blocked { issue, step };
            let index = self
                .keys
                .get(&call.key.to_ascii_lowercase())
                .ok_or_else(|| fail("rtUnknown"))?;
            let event = &self.events[*index];
            candidates += event.variants.len();
            if candidates > MAX_TRACE_CANDIDATES {
                return Err(fail("rtLimit"));
            }
            // Ignore unrelated events, including variables used exclusively by them.
            if events.insert(index) {
                for logic in event.variants.iter().filter_map(|v| v.logic.as_ref()) {
                    for id in logic
                        .tests
                        .iter()
                        .map(|t| &t.variable)
                        .chain(logic.effects.iter().map(|e| &e.variable))
                    {
                        initial.insert(id.clone(), self.variables[id].initial);
                    }
                }
            }
            if call.at_ms < session.clock {
                return Err(fail("rtTime"));
            }
            let decision = session
                .fire(&call.key, call.at_ms, &call.values)
                .map_err(|_| fail("rtValues"))?;
            let row = digests.outcome(self, &session, &event.id, decision.selected);
            bytes += serde_json::to_vec(&row)
                .expect("serializable observation")
                .len();
            if bytes > MAX_BYTES {
                return Err(fail("rtLimit"));
            }
            rows.push(row);
        }
        Ok(Observations { initial, rows })
    }
}

impl Case {
    pub fn validate(&self) -> Result<()> {
        check_id(&self.test_id)?;
        check_name(&self.name)?;
        if self.revision < 1
            || self.trace.steps.is_empty()
            || self.trace.steps.len() > 10_000
            || self.trace.steps.len() != self.expected.rows.len()
            || self.expected.initial.len() > 1000
        {
            return Err(Invalid("Invalid response test baseline"));
        }
        for id in self.expected.initial.keys() {
            check_id(id)?;
        }
        let mut clock = 0;
        for (step, row) in self.trace.steps.iter().zip(&self.expected.rows) {
            validate_row(step, row, clock)?;
            clock = step.at_ms;
        }
        Ok(())
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestResult<'a> {
    pub test_id: &'a str,
    pub name: &'a str,
    pub baseline_revision: i64,
    pub passed: bool,
    pub blocked: Option<Blocked>,
    pub comparison: Option<Comparison>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report<'a> {
    pub project_id: &'a str,
    pub revision: i64,
    pub sha256: &'a str,
    pub passed: bool,
    pub tests: Vec<TestResult<'a>>,
}

impl Suite {
    pub fn from_json(input: &[u8]) -> Result<Self> {
        if input.len() > MAX_BYTES {
            return Err(Invalid("Response tests exceed 16 MiB"));
        }
        let suite: Self = package::object(input)?;
        suite.validate()?;
        Ok(suite)
    }

    fn validate(&self) -> Result<()> {
        check_id(&self.project_id)?;
        if self.format != FORMAT
            || self.tests.is_empty()
            || self.tests.len() > MAX_TESTS
            || self
                .tests
                .iter()
                .map(|case| case.trace.steps.len())
                .sum::<usize>()
                > MAX_CALLS
        {
            return Err(Invalid("Invalid response test suite"));
        }
        let mut seen = HashSet::new();
        for case in &self.tests {
            case.validate()?;
            if !seen.insert(&case.test_id) {
                return Err(Invalid("Repeated response test"));
            }
        }
        Ok(())
    }

    /// Run each recording in a fresh session, continuing after a blocked test.
    pub fn run<'a>(&'a self, bank: &'a Bank) -> Result<Report<'a>> {
        self.validate()?;
        if self.project_id != bank.project_id() || !bank.locale().is_empty() {
            return Err(Invalid(
                "Expected this project's source-language response bank",
            ));
        }
        let mut tests = Vec::with_capacity(self.tests.len());
        for case in &self.tests {
            let (comparison, blocked) = match bank.observe(&case.trace) {
                Ok(actual) => (Some(case.expected.compare(&actual)?), None),
                Err(issue) => (None, Some(issue)),
            };
            tests.push(TestResult {
                test_id: &case.test_id,
                name: &case.name,
                baseline_revision: case.revision,
                passed: comparison.as_ref().is_some_and(Comparison::passed),
                blocked,
                comparison,
            });
        }
        Ok(Report {
            project_id: bank.project_id(),
            revision: bank.revision(),
            sha256: bank.fingerprint(),
            passed: tests.iter().all(|test| test.passed),
            tests,
        })
    }
}
