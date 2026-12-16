//! Newline-delimited responses over a local child process pipe. Captures
//! contain no script text. Every complete line is independently readable.
use super::{
    Bank, Line, MAX_TRACE_CANDIDATES, Trace, TraceStep,
    regression::{Digests, Outcome, object, validate_row},
};
use crate::{Error, Error::Invalid, Result, check_id, package, valid_locale};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{self, BufRead, Read, Write},
    path::Path,
};

pub const FORMAT: &str = "plotema-live-1";
pub const CAPTURE_LIMIT: usize = 6 * 1024 * 1024;
const TRACE_LIMIT: usize = 2 * 1024 * 1024;
const FRAME: usize = 256 * 1024;
const MAX_TIME: u64 = (1u64 << 53) - 1;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Header {
    format: String,
    pub project_id: String,
    pub revision: i64,
    pub locale: String,
    pub sha256: String,
    pub seed: u32,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Record {
    step: usize,
    #[serde(deserialize_with = "object")]
    input: TraceStep,
    #[serde(deserialize_with = "object")]
    outcome: Outcome,
}

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Stop {
    Finished,
    Limit,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct End {
    end: usize,
    reason: Stop,
}

pub struct Capture {
    pub header: Header,
    pub trace: Trace,
    pub rows: Vec<Outcome>,
    pub stop: Option<Stop>,
}

impl Capture {
    /// Read a snapshot, ignoring a concurrent write until its terminating LF.
    pub fn parse(bytes: &[u8]) -> Result<Self> {
        if bytes.len() > CAPTURE_LIMIT {
            return Err(Invalid("Capture size exceeded"));
        }
        let bad = || Invalid("Invalid capture");
        let mut lines = bytes.split_inclusive(|b| *b == b'\n');
        let header: Header = package::object(
            lines
                .next()
                .filter(|l| l.ends_with(b"\n"))
                .ok_or_else(bad)?,
        )?;
        check_id(&header.project_id)?;
        if header.format != FORMAT
            || header.revision < 0
            || (!header.locale.is_empty() && !valid_locale(&header.locale))
            || header.sha256.len() != 64
            || !header
                .sha256
                .bytes()
                .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
        {
            return Err(bad());
        }
        let mut trace = Trace {
            seed: header.seed,
            steps: vec![],
        };
        let mut rows = Vec::new();
        let mut stop = None;
        let mut clock = 0;
        for line in lines {
            if stop.is_some() {
                return Err(bad());
            }
            if !line.ends_with(b"\n") {
                break;
            }
            let Ok(record) = package::object::<Record>(line) else {
                let end: End = package::object(line)?;
                if end.end != rows.len() {
                    return Err(bad());
                }
                stop = Some(end.reason);
                continue;
            };
            if record.step != rows.len() || record.step >= 10_000 || record.input.at_ms > MAX_TIME {
                return Err(bad());
            }
            validate_row(&record.input, &record.outcome, clock)?;
            clock = record.input.at_ms;
            trace.steps.push(record.input);
            rows.push(record.outcome);
        }
        if serde_json::to_vec(&trace)?.len() > TRACE_LIMIT {
            return Err(bad());
        }
        Ok(Self {
            header,
            trace,
            rows,
            stop,
        })
    }
}

fn send(mut out: impl Write, value: &impl Serialize) -> io::Result<()> {
    let mut bytes = serde_json::to_vec(value)?;
    bytes.push(b'\n');
    out.write_all(&bytes)?;
    out.flush()
}

struct Recorder {
    file: Option<File>,
    status: &'static str,
    bytes: usize,
    trace_bytes: usize,
    candidates: usize,
}

impl Recorder {
    fn open(path: Option<&Path>, header: &Header) -> io::Result<Self> {
        let mut file = path.map(File::create_new).transpose()?;
        if let Some(f) = &mut file {
            send(f, header)?;
        }
        Ok(Self {
            status: if file.is_some() { "recording" } else { "off" },
            file,
            bytes: serde_json::to_vec(header)?.len() + 1,
            // Reserve space for the trace envelope, including the seed.
            trace_bytes: 64,
            candidates: 0,
        })
    }

    fn close(&mut self, end: usize, reason: Stop) {
        if let Some(f) = self.file.take() {
            self.status = match send(f, &End { end, reason }) {
                Err(_) => "failed",
                Ok(()) if reason == Stop::Limit => "limit",
                Ok(()) => "finished",
            };
        }
    }

    fn append(&mut self, record: &Record, candidates: usize) -> io::Result<()> {
        let Some(f) = &mut self.file else {
            return Ok(());
        };
        let mut bytes = serde_json::to_vec(record)?;
        bytes.push(b'\n');
        self.candidates += candidates;
        self.trace_bytes += serde_json::to_vec(&record.input)?.len() + 1;
        self.bytes += bytes.len();
        if record.step >= 10_000
            || self.candidates > MAX_TRACE_CANDIDATES
            || self.trace_bytes > TRACE_LIMIT
            || self.bytes + 64 > CAPTURE_LIMIT
        {
            self.close(record.step, Stop::Limit);
        } else if f.write_all(&bytes).and_then(|_| f.flush()).is_err() {
            // A failed recording must not stop the host's simulation.
            self.status = "failed";
            self.file = None;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Finish {
    finish: bool,
}

#[derive(Serialize)]
struct Played<'a> {
    #[serde(rename = "type")]
    kind: &'static str,
    step: usize,
    selected: Option<&'a str>,
    lines: Vec<&'a Line>,
    effects: &'a BTreeMap<String, i32>,
    capture: &'static str,
}

/// Run one deterministic session. Flush each reply before waiting for more
/// input. Reject malformed frames without advancing the clock or the RNG.
pub fn serve(
    bank: &Bank,
    seed: u32,
    mut input: impl BufRead,
    mut out: impl Write,
    path: Option<&Path>,
) -> io::Result<()> {
    let header = Header {
        format: FORMAT.into(),
        project_id: bank.project_id().into(),
        revision: bank.revision(),
        locale: bank.locale().into(),
        sha256: bank.fingerprint().into(),
        seed,
    };
    let mut recorder = Recorder::open(path, &header)?;
    let mut session = bank.start(seed);
    let mut digests = Digests::default();
    let mut step = 0;
    let mut buf = Vec::new();
    send(
        &mut out,
        &json!({"type":"ready","bank":header,"capture":recorder.status}),
    )?;
    loop {
        buf.clear();
        let n = input
            .by_ref()
            .take(FRAME as u64 + 1)
            .read_until(b'\n', &mut buf)?;
        if n == 0 {
            break;
        }
        let reject = |out: &mut _, code: &str| {
            send(
                out,
                &json!({"type":"error","code":code,"step":step,"capture":recorder.status}),
            )
        };
        if n > FRAME {
            if buf.last() != Some(&b'\n') {
                input.skip_until(b'\n')?;
            }
            reject(&mut out, "size")?;
            continue;
        }
        let Ok(call) = package::object::<TraceStep>(&buf) else {
            if matches!(package::object::<Finish>(&buf), Ok(Finish { finish: true })) {
                break;
            }
            reject(&mut out, "format")?;
            continue;
        };
        if call.at_ms < session.clock || call.at_ms > MAX_TIME {
            reject(&mut out, "time")?;
            continue;
        }
        let decision = match session.fire(&call.key, call.at_ms, &call.values) {
            Ok(d) => d,
            Err(err) => {
                reject(
                    &mut out,
                    match err {
                        Error::UnknownVariable | Error::InvalidValue => "values",
                        _ => "event",
                    },
                )?;
                continue;
            }
        };
        let event = &bank.events[bank.keys[&call.key.to_ascii_lowercase()]];
        let outcome = digests.outcome(bank, &session, &event.id, decision.selected);
        let record = Record {
            step,
            input: call,
            outcome,
        };
        recorder.append(&record, decision.candidates.len())?;
        let variant = bank.variant(&record.outcome.response);
        let lines = variant
            .into_iter()
            .flat_map(|v| &v.line_ids)
            .map(|id| &bank.lines[id])
            .collect();
        send(
            &mut out,
            &Played {
                kind: "played",
                step,
                selected: variant.map(|v| v.id.as_str()),
                lines,
                effects: &record.outcome.effects,
                capture: recorder.status,
            },
        )?;
        step += 1;
    }
    recorder.close(step, Stop::Finished);
    send(
        out,
        &json!({"type":"finished","count":step,"capture":recorder.status}),
    )
}
