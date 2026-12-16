//! Play an independent, single-language bank of responses to game events.
//! The caller supplies simulation time. No clock, global RNG or story player
//! is accessed, so a recorded sequence of inputs is reproducible.

use crate::{
    Error::{self, Invalid},
    Logic, MAX_BYTES, Result, Variable, blank, check_id, check_name, fingerprint,
    package::{self, Unique},
    valid_locale,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};

pub mod live;
pub mod regression;

pub const FORMAT: &str = "plotema-responses-1";
/// Shared replay limit for the CLI and authoring tools.
pub const MAX_TRACE_CANDIDATES: usize = 100_000;
const SAVE: &str = "plotema-responses-save-1";
const MAX_COOLDOWN: u64 = 86_400_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Package {
    format: String,
    project_id: String,
    revision: i64,
    locale: String,
    #[serde(deserialize_with = "package::objects::<_, _, 1000>")]
    variables: Vec<Variable>,
    #[serde(deserialize_with = "package::objects::<_, _, 100000>")]
    lines: Vec<Line>,
    #[serde(deserialize_with = "package::objects::<_, _, 1000>")]
    events: Vec<Event>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Line {
    pub id: String,
    pub speaker: String,
    pub name: String,
    pub text: String,
}

#[derive(Debug, Deserialize, Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Policy {
    Ordered,
    Rotate,
    Shuffle,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Event {
    pub id: String,
    pub key: String,
    #[serde(deserialize_with = "package::tag")]
    pub policy: Policy,
    pub cooldown_ms: u64,
    #[serde(deserialize_with = "package::objects::<_, _, 500>")]
    pub variants: Vec<Variant>,
}

#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Variant {
    pub id: String,
    #[serde(deserialize_with = "package::bounded::<_, _, 16>")]
    pub line_ids: Vec<String>,
    pub priority: u16,
    pub once: bool,
    pub cooldown_ms: u64,
    #[serde(
        default,
        deserialize_with = "present_logic",
        skip_serializing_if = "Option::is_none"
    )]
    pub logic: Option<Logic>,
}

fn present_logic<'de, D: serde::Deserializer<'de>>(data: D) -> Result<Option<Logic>, D::Error> {
    package::Named::deserialize(data).map(|named| Some(named.0))
}

/// A checked response package and its immutable indexes.
#[derive(Debug)]
pub struct Bank {
    project_id: String,
    revision: i64,
    locale: String,
    fingerprint: String,
    variables: HashMap<String, Variable>,
    lines: HashMap<String, Line>,
    events: Vec<Event>,
    keys: HashMap<String, usize>,
    variants: HashMap<String, (usize, usize)>,
}

fn valid_key(key: &str) -> bool {
    (1..=96).contains(&key.len())
        && key.as_bytes()[0].is_ascii_alphabetic()
        && key
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
}

impl Bank {
    pub fn from_json(input: &[u8]) -> Result<Self> {
        if input.len() > MAX_BYTES {
            return Err(Invalid("Response package exceeds 16 MiB"));
        }
        let package: Package = package::object(input)?;
        if package.format != FORMAT || package.revision < 0 {
            return Err(Invalid("Unsupported response format or revision"));
        }
        check_id(&package.project_id)?;
        if !package.locale.is_empty() && !valid_locale(&package.locale) {
            return Err(Error::InvalidLocale);
        }
        if package.events.is_empty()
            || package
                .events
                .iter()
                .map(|e| e.variants.len())
                .sum::<usize>()
                > 10_000
        {
            return Err(Invalid("Expected events with at most 10,000 variants"));
        }
        let mut variables = HashMap::new();
        let mut names = HashSet::new();
        for variable in package.variables {
            check_id(&variable.id)?;
            variable.validate()?;
            if !names.insert(variable.name.trim().to_lowercase())
                || variables.insert(variable.id.clone(), variable).is_some()
            {
                return Err(Invalid("Duplicate variable name or ID"));
            }
        }
        let mut lines = HashMap::new();
        for line in package.lines {
            check_id(&line.id)?;
            check_id(&line.speaker)?;
            check_name(&line.name)?;
            if blank(&line.text) || lines.insert(line.id.clone(), line).is_some() {
                return Err(Invalid("Blank or duplicate response line"));
            }
        }
        let mut names = HashMap::new();
        for line in lines.values() {
            if names
                .insert(&line.speaker, &line.name)
                .is_some_and(|name| name != &line.name)
            {
                return Err(Invalid("Inconsistent response speaker names"));
            }
        }
        let mut keys = HashMap::new();
        let mut event_ids = HashSet::new();
        let mut variants = HashMap::new();
        let mut used = HashSet::new();
        for (i, event) in package.events.iter().enumerate() {
            check_id(&event.id)?;
            if !event_ids.insert(&event.id)
                || !valid_key(&event.key)
                || keys.insert(event.key.to_ascii_lowercase(), i).is_some()
                || event.cooldown_ms > MAX_COOLDOWN
                || event.variants.is_empty()
            {
                return Err(Invalid("Invalid or duplicate response event"));
            }
            for (j, variant) in event.variants.iter().enumerate() {
                check_id(&variant.id)?;
                if variants.insert(variant.id.clone(), (i, j)).is_some()
                    || variant.priority > 999
                    || variant.cooldown_ms > MAX_COOLDOWN
                    || variant.line_ids.is_empty()
                {
                    return Err(Invalid("Invalid or duplicate response variant"));
                }
                for (n, id) in variant.line_ids.iter().enumerate() {
                    if !lines.contains_key(id) || variant.line_ids[..n].contains(id) {
                        return Err(Invalid("Unknown or repeated response line"));
                    }
                    used.insert(id);
                }
                if let Some(logic) = &variant.logic {
                    logic.validate(&variables)?;
                }
            }
        }
        if used.len() != lines.len() {
            return Err(Invalid("Unexpected unused response line"));
        }
        Ok(Self {
            project_id: package.project_id,
            revision: package.revision,
            locale: package.locale,
            fingerprint: fingerprint(input),
            variables,
            lines,
            events: package.events,
            keys,
            variants,
        })
    }

    pub fn project_id(&self) -> &str {
        &self.project_id
    }
    pub fn revision(&self) -> i64 {
        self.revision
    }
    pub fn locale(&self) -> &str {
        &self.locale
    }
    pub fn fingerprint(&self) -> &str {
        &self.fingerprint
    }
    pub fn events(&self) -> &[Event] {
        &self.events
    }
    pub fn variant(&self, id: &str) -> Option<&Variant> {
        let &(event, variant) = self.variants.get(id)?;
        Some(&self.events[event].variants[variant])
    }
    pub fn line(&self, id: &str) -> Option<&Line> {
        self.lines.get(id)
    }
    pub fn start(&self, seed: u32) -> Session<'_> {
        Session {
            bank: self,
            clock: 0,
            random: seed,
            values: self
                .variables
                .iter()
                .map(|(id, v)| (id.clone(), v.initial))
                .collect(),
            history: self
                .events
                .iter()
                .map(|event| History {
                    last: None,
                    variants: vec![Usage::default(); event.variants.len()],
                })
                .collect(),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Reason {
    Selected,
    EventCooldown,
    Cooldown,
    Once,
    Condition,
    Priority,
    Tie,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Candidate {
    pub id: String,
    pub reason: Reason,
    pub remaining_ms: u64,
    pub uses: u64,
    pub failed: Vec<usize>,
}

#[derive(Debug, Serialize)]
pub struct Decision {
    pub selected: Option<String>,
    pub candidates: Vec<Candidate>,
}

#[derive(Debug, Default, Clone, Copy, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Usage {
    at_ms: u64,
    uses: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct History {
    last: Option<usize>,
    #[serde(deserialize_with = "package::objects::<_, _, 500>")]
    variants: Vec<Usage>,
}

#[derive(Debug, Clone)]
pub struct Session<'a> {
    bank: &'a Bank,
    clock: u64,
    random: u32,
    values: BTreeMap<String, i32>,
    history: Vec<History>,
}

// A 32-bit Weyl sequence with MurmurHash3's avalanche finalizer. Wrapping
// arithmetic and multiply-high selection give the same result on every host.
fn draw(random: &mut u32, length: usize) -> usize {
    *random = random.wrapping_add(0x9e37_79b9);
    let mut x = *random;
    x = (x ^ (x >> 16)).wrapping_mul(0x85eb_ca6b);
    x = (x ^ (x >> 13)).wrapping_mul(0xc2b2_ae35);
    x ^= x >> 16;
    ((u64::from(x) * length as u64) >> 32) as usize
}

impl Session<'_> {
    pub fn values(&self) -> &BTreeMap<String, i32> {
        &self.values
    }

    /// Validate the complete input before changing time or variables. A valid
    /// event that cannot select a variant still commits its host overrides.
    pub fn fire(
        &mut self,
        key: &str,
        at_ms: u64,
        overrides: &BTreeMap<String, i32>,
    ) -> Result<Decision> {
        if at_ms < self.clock {
            return Err(Invalid("Response time cannot go backwards"));
        }
        let index = valid_key(key)
            .then(|| self.bank.keys.get(&key.to_ascii_lowercase()))
            .flatten()
            .ok_or(Invalid("Unknown response event"))?;
        for (id, value) in overrides {
            let variable = self.bank.variables.get(id).ok_or(Error::UnknownVariable)?;
            if !variable.contains(*value) {
                return Err(Error::InvalidValue);
            }
        }
        self.clock = at_ms;
        for (id, value) in overrides {
            self.values.insert(id.clone(), *value);
        }
        let event = &self.bank.events[*index];
        let history = &mut self.history[*index];
        let remaining = history.last.map_or(0, |j| {
            event
                .cooldown_ms
                .saturating_sub(at_ms - history.variants[j].at_ms)
        });
        let mut candidates = Vec::with_capacity(event.variants.len());
        let mut eligible = Vec::new();
        for (i, v) in event.variants.iter().enumerate() {
            let previous = history.variants[i];
            let wait = v.cooldown_ms.saturating_sub(at_ms - previous.at_ms);
            let mut failed = Vec::new();
            let (reason, remaining_ms) = if remaining > 0 {
                (Reason::EventCooldown, remaining)
            } else if v.once && previous.uses != 0 {
                (Reason::Once, 0)
            } else if previous.uses != 0 && wait > 0 {
                (Reason::Cooldown, wait)
            } else if let Some(logic) = &v.logic
                && !logic.allowed(&self.values)
            {
                failed.extend(
                    logic
                        .tests
                        .iter()
                        .enumerate()
                        .filter_map(|(n, test)| (!test.passes(&self.values)).then_some(n)),
                );
                (Reason::Condition, 0)
            } else {
                eligible.push(i);
                (Reason::Tie, 0)
            };
            candidates.push(Candidate {
                id: v.id.clone(),
                reason,
                remaining_ms,
                uses: previous.uses,
                failed,
            });
        }
        let Some(priority) = eligible.iter().map(|&i| event.variants[i].priority).max() else {
            return Ok(Decision {
                selected: None,
                candidates,
            });
        };
        eligible.retain(|&i| {
            if event.variants[i].priority == priority {
                true
            } else {
                candidates[i].reason = Reason::Priority;
                false
            }
        });
        if event.policy != Policy::Ordered {
            let min = eligible.iter().map(|&i| candidates[i].uses).min().unwrap();
            eligible.retain(|&i| candidates[i].uses == min);
        }
        if event.policy == Policy::Shuffle && eligible.len() > 1 {
            eligible.retain(|&i| Some(i) != history.last);
        }
        let i = if event.policy == Policy::Shuffle && eligible.len() > 1 {
            eligible[draw(&mut self.random, eligible.len())]
        } else {
            eligible[0]
        };
        let winner = &mut candidates[i];
        winner.reason = Reason::Selected;
        winner.uses = winner.uses.saturating_add(1);
        history.last = Some(i);
        history.variants[i] = Usage {
            at_ms,
            uses: winner.uses,
        };
        if let Some(logic) = &event.variants[i].logic {
            logic.apply(&self.bank.variables, &mut self.values);
        }
        Ok(Decision {
            selected: Some(winner.id.clone()),
            candidates,
        })
    }

    /// Store variable values, simulation time, shuffle position and use counts.
    /// Array positions are valid only with these exact response package bytes.
    pub fn save(&self) -> Result<Vec<u8>> {
        let output = serde_json::to_vec(&serde_json::json!({
            "format": SAVE, "fingerprint": self.bank.fingerprint,
            "clock": self.clock, "random": self.random,
            "values": self.values, "history": self.history,
        }))?;
        if output.len() > MAX_BYTES {
            return Err(Error::InvalidState);
        }
        Ok(output)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    format: String,
    fingerprint: String,
    clock: u64,
    random: u32,
    values: Unique<i32>,
    #[serde(deserialize_with = "package::objects::<_, _, 1000>")]
    history: Vec<History>,
}

impl History {
    fn valid(&self, event: &Event, clock: u64) -> bool {
        if self.variants.len() != event.variants.len() {
            return false;
        }
        let Some(last) = self.last else {
            return self.variants.iter().all(|u| u.uses == 0 && u.at_ms == 0);
        };
        let Some(latest) = self.variants.get(last) else {
            return false;
        };
        if latest.uses == 0 || latest.at_ms > clock {
            return false;
        }
        for (i, (u, v)) in self.variants.iter().zip(&event.variants).enumerate() {
            if u.uses == 0 {
                if u.at_ms != 0 {
                    return false;
                }
                continue;
            }
            if u.at_ms > latest.at_ms
                || (i != last && latest.at_ms - u.at_ms < event.cooldown_ms)
                || (v.once && u.uses != 1)
                || (u.uses - 1)
                    .checked_mul(v.cooldown_ms.max(event.cooldown_ms))
                    .is_none_or(|earliest| earliest > u.at_ms)
            {
                return false;
            }
        }
        true
    }
}

impl Bank {
    pub fn resume(&self, input: &[u8]) -> Result<Session<'_>> {
        if input.len() > MAX_BYTES {
            return Err(Error::InvalidState);
        }
        let state: Save = package::object(input)?;
        if state.format != SAVE {
            return Err(Error::InvalidState);
        }
        if state.fingerprint != self.fingerprint {
            return Err(Error::WrongPackage);
        }
        let values = state.values.0;
        if values.len() != self.variables.len()
            || values
                .iter()
                .any(|(id, value)| self.variables.get(id).is_none_or(|v| !v.contains(*value)))
            || state.history.len() != self.events.len()
            || state
                .history
                .iter()
                .zip(&self.events)
                .any(|(h, e)| !h.valid(e, state.clock))
        {
            return Err(Error::InvalidState);
        }
        Ok(Session {
            bank: self,
            clock: state.clock,
            random: state.random,
            values,
            history: state.history,
        })
    }

    /// Replay a bounded JSON trace. Buffer the result so an invalid later
    /// step or an output limit never produces a partial stream of decisions.
    pub fn trace_json(&self, input: &[u8]) -> Result<Vec<u8>> {
        let trace = Trace::from_json(input)?;
        let mut session = self.start(trace.seed);
        let mut output = br#"{"sha256":"#.to_vec();
        serde_json::to_writer(&mut output, self.fingerprint())?;
        output.extend_from_slice(br#","decisions":["#);
        let mut observations = 0;
        for (step, request) in trace.steps.iter().enumerate() {
            let decision = session.fire(&request.key, request.at_ms, &request.values)?;
            observations += decision.candidates.len();
            if observations > MAX_TRACE_CANDIDATES {
                return Err(Invalid(
                    "Response trace exceeds 100,000 candidate evaluations",
                ));
            }
            if step != 0 {
                output.push(b',');
            }
            serde_json::to_writer(&mut output, &decision)?;
            if output.len() > MAX_BYTES {
                return Err(Invalid("Response result exceeds 16 MiB"));
            }
        }
        output.extend_from_slice(br#"],"values":"#);
        serde_json::to_writer(&mut output, session.values())?;
        output.push(b'}');
        if output.len() > MAX_BYTES {
            return Err(Invalid("Response result exceeds 16 MiB"));
        }
        Ok(output)
    }
}

/// Recorded inputs to one response session, in call order.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Trace {
    pub seed: u32,
    #[serde(deserialize_with = "package::objects::<_, _, 10000>")]
    pub steps: Vec<TraceStep>,
}

impl Trace {
    /// Parse the wire format without losing duplicate keys to a generic JSON map.
    pub fn from_json(input: &[u8]) -> Result<Self> {
        if input.len() > MAX_BYTES {
            return Err(Invalid("Response trace exceeds 16 MiB"));
        }
        package::object(input)
    }
}

/// One event with an absolute timestamp and the host's overrides.
#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct TraceStep {
    pub key: String,
    pub at_ms: u64,
    #[serde(deserialize_with = "assignments")]
    pub values: BTreeMap<String, i32>,
}

fn assignments<'de, D: serde::Deserializer<'de>>(
    data: D,
) -> Result<BTreeMap<String, i32>, D::Error> {
    Ok(Unique::deserialize(data)?.0)
}
