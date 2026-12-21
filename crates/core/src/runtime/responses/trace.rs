//! Reconstruct one session from host inputs. A trace contains no script
//! data or saved decisions. Resolve it anew against one saved revision.
use super::{Bank, Budget, Conflict, Options, Project, Result, Store, Variable, compile, project};
use plotema_runtime::responses::{
    live::{CAPTURE_LIMIT, Capture, Header},
    regression::{Change, Observations, Outcome},
};
use plotema_runtime::{
    MAX_BYTES,
    responses::{Decision, MAX_TRACE_CANDIDATES, Trace},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

pub(super) const INPUT_LIMIT: usize = 2 * 1024 * 1024;
// The editor round-trips millisecond timestamps through JavaScript numbers.
const MAX_TIME: u64 = (1u64 << 53) - 1;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    id: String,
    revision: i64,
    trace: String,
}

#[derive(Serialize)]
struct Row<'a> {
    decision: Decision,
    effects: BTreeMap<&'a str, i32>,
}

pub(super) enum Prepared {
    Ready(Box<Bank>),
    Blocked(Value),
}

pub(super) fn prepare(p: &Project, trace: &Trace) -> Result<Prepared> {
    prepare_locale(p, trace, "")
}

fn prepare_locale(p: &Project, trace: &Trace, locale: &str) -> Result<Prepared> {
    use Prepared::Blocked;
    if trace.steps.is_empty() {
        return Ok(Blocked(json!({"issue":"rtFormat"})));
    }

    let events: HashMap<_, _> = p
        .responses
        .iter()
        .flatten()
        .map(|e| (e.key.to_ascii_lowercase(), e))
        .collect();
    let mut requested = HashSet::new();
    let mut keys = Vec::with_capacity(trace.steps.len());
    let mut count = 0;
    let mut clock = 0;
    for (index, step) in trace.steps.iter().enumerate() {
        let Some(event) = events.get(&step.key.to_ascii_lowercase()) else {
            return Ok(Blocked(json!({"issue":"rtUnknown","step":index})));
        };
        if step.at_ms < clock || step.at_ms > MAX_TIME {
            return Ok(Blocked(json!({"issue":"rtTime","step":index})));
        }
        clock = step.at_ms;
        count += event.variants.len();
        if count > MAX_TRACE_CANDIDATES {
            return Ok(Blocked(json!({"issue":"rtLimit","step":index})));
        }
        requested.insert(event.id.as_str());
        keys.push(event.id.as_str());
    }

    // A separate, unfinished event must not block this run. A host can send
    // a variable before the first event that tests it, even if that event is
    // outside the portion of a recording currently under review.
    let options = Options {
        event_ids: requested.into_iter().map(str::to_owned).collect(),
        locale: locale.to_owned(),
        require_final: false,
        allow_fallback: !locale.is_empty(),
    };
    let (report, mut package) = project(p, &options)?;
    if report.blocked {
        let step = report
            .issues
            .first()
            .and_then(|issue| keys.iter().position(|id| *id == issue.event_id));
        return Ok(Blocked(
            json!({"issue":"rsMissing","step":step,"report":report}),
        ));
    }
    let mut used = HashSet::new();
    for logic in events
        .values()
        .flat_map(|e| &e.variants)
        .filter_map(|v| v.logic.as_ref())
    {
        used.extend(logic.tests.iter().map(|t| t.variable.as_str()));
        used.extend(logic.effects.iter().map(|e| e.variable.as_str()));
    }
    package.variables = p
        .variables
        .iter()
        .flatten()
        .filter(|v| used.contains(v.id.as_str()))
        .map(Variable::from)
        .collect();
    let (_, bank) = compile(&package)?;
    Ok(Prepared::Ready(Box::new(bank)))
}

pub(super) fn snapshot(
    store: &Store,
    id: &str,
    revision: Option<i64>,
    trace: &Trace,
    locale: &str,
) -> Result<Project> {
    let keys: HashSet<_> = trace
        .steps
        .iter()
        .map(|s| s.key.to_ascii_lowercase())
        .collect();
    store.response_snapshot(id, revision, locale, |event| {
        keys.contains(&event.key.to_ascii_lowercase())
    })
}

pub(super) fn replay(store: &Store, q: Request) -> Result<Value> {
    store.check_response_revision(&q.id, q.revision)?;
    if q.trace.len() > INPUT_LIMIT {
        return Ok(json!({"issue":"rtLimit"}));
    }
    let Ok(trace) = Trace::from_json(q.trace.as_bytes()) else {
        return Ok(json!({"issue":"rtFormat"}));
    };
    let p = snapshot(store, &q.id, None, &trace, "")?;
    if p.revision != q.revision {
        return Err(Conflict);
    }
    let bank = match prepare(&p, &trace)? {
        Prepared::Ready(bank) => bank,
        Prepared::Blocked(issue) => return Ok(issue),
    };
    let mut session = bank.start(trace.seed);
    let mut budget = Budget(MAX_BYTES);
    let mut rows = Vec::with_capacity(trace.steps.len());
    for (index, step) in trace.steps.iter().enumerate() {
        let Ok(decision) = session.fire(&step.key, step.at_ms, &step.values) else {
            return Ok(json!({"issue":"rtValues","step":index}));
        };
        // Keep only the effect targets, so the inspector can reconstruct
        // earlier state without copying all 1,000 variables on every call.
        let mut effects = BTreeMap::new();
        if let Some(logic) = decision
            .selected
            .as_deref()
            .and_then(|id| bank.variant(id))
            .and_then(|v| v.logic.as_ref())
        {
            for effect in &logic.effects {
                effects.insert(effect.variable.as_str(), session.values()[&effect.variable]);
            }
        }
        let row = Row { decision, effects };
        if serde_json::to_writer(&mut budget, &row).is_err() {
            return Ok(json!({"issue":"rtLimit","step":index}));
        }
        rows.push(row);
    }
    let output = json!({"trace":trace, "rows":rows, "values":session.values()});
    if serde_json::to_writer(Budget(MAX_BYTES), &output).is_err() {
        return Ok(json!({"issue":"rtLimit"}));
    }
    Ok(output)
}

// The normal event stream needs only identities and sparse effects.
#[derive(Serialize)]
struct Selection<'a> {
    response: &'a str,
    effects: &'a BTreeMap<String, i32>,
}

fn selections(rows: &[Outcome]) -> Vec<Selection<'_>> {
    rows.iter()
        .map(|r| Selection {
            response: &r.response,
            effects: &r.effects,
        })
        .collect()
}

pub(super) fn capture(store: &Store, q: Request) -> Result<Value> {
    store.check_response_revision(&q.id, q.revision)?;
    if q.trace.len() > CAPTURE_LIMIT {
        return Ok(json!({"issue":"rtLimit"}));
    }
    let Ok(capture) = Capture::parse(q.trace.as_bytes()) else {
        return Ok(json!({"issue":"glInvalid"}));
    };
    if capture.header.project_id != q.id {
        return Ok(json!({"issue":"glProject"}));
    }
    let mut result = json!({"header":capture.header, "stop":capture.stop, "trace":capture.trace,
        "recorded":selections(&capture.rows),"changes":[]});
    if capture.rows.is_empty() {
        return Ok(result);
    }
    let p = snapshot(store, &q.id, None, &capture.trace, &capture.header.locale)?;
    if p.revision != q.revision {
        return Err(Conflict);
    }
    let bank = match prepare_locale(&p, &capture.trace, &capture.header.locale)? {
        Prepared::Ready(bank) => bank,
        Prepared::Blocked(issue) => {
            result["blocked"] = issue;
            return Ok(result);
        }
    };
    match bank.observe(&capture.trace) {
        Ok(current) => {
            // Recordings describe observable outputs only. Initial values for
            // other events and unpublished variables are intentionally absent.
            let baseline = Observations {
                initial: BTreeMap::new(),
                rows: capture.rows,
            };
            let comparison = baseline
                .compare(&current)
                .map_err(|_| super::Invalid("Invalid capture length"))?;
            if comparison.changes.iter().any(|c| c.dialogue) {
                result["previous"] = previous_lines(
                    store,
                    &p,
                    &capture.header,
                    &capture.trace,
                    &baseline.rows,
                    &comparison.changes,
                )?;
            }
            result["changes"] = json!(comparison.changes);
            result["current"] = json!(selections(&current.rows));
        }
        Err(issue) => result["blocked"] = json!(issue),
    }
    Ok(result)
}

// Recover old wording only when the project's historical replay agrees with
// the actual event, speaker, line order and wording recorded by the host.
// Deduplicate repeated dialogue and bound the optional text independently.
fn previous_lines(
    store: &Store,
    current: &Project,
    header: &Header,
    trace: &Trace,
    recorded: &[Outcome],
    changes: &[Change],
) -> Result<Value> {
    if header.revision < 1 || header.revision >= current.revision {
        return Ok(Value::Null);
    }
    let earlier = match snapshot(
        store,
        &current.id,
        Some(header.revision),
        trace,
        &header.locale,
    ) {
        Ok(p) => p,
        Err(crate::Error::NotFound) => return Ok(Value::Null),
        Err(e) => return Err(e),
    };
    let Ok(Prepared::Ready(bank)) = prepare_locale(&earlier, trace, &header.locale) else {
        return Ok(Value::Null);
    };
    let Ok(history) = bank.observe(trace) else {
        return Ok(Value::Null);
    };
    let mut lines = Vec::new();
    let mut by_response = HashMap::new();
    let mut steps = BTreeMap::new();
    let mut budget = Budget(INPUT_LIMIT);
    for change in changes.iter().filter(|c| c.dialogue) {
        let row = &recorded[change.step];
        let past = &history.rows[change.step];
        if row.response.is_empty()
            || row.event != past.event
            || row.response != past.response
            || row.dialogue != past.dialogue
        {
            continue;
        }
        let index = if let Some(index) = by_response.get(&row.response) {
            *index
        } else {
            let Some(variant) = bank.variant(&row.response) else {
                continue;
            };
            let reading: Vec<_> = variant
                .line_ids
                .iter()
                .filter_map(|id| bank.line(id))
                .collect();
            if serde_json::to_writer(&mut budget, &reading).is_err() {
                break;
            }
            let index = lines.len();
            lines.push(reading);
            by_response.insert(&row.response, index);
            index
        };
        steps.insert(change.step, index);
    }
    Ok(json!({"steps":steps,"lines":lines}))
}
