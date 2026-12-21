//! A response bank is a separate, explicit export. Only selected events,
// the variables they use, and their linked dialogue cross the boundary.
use super::Variable;
use crate::{
    Budget,
    Error::{Conflict, Invalid},
    Result, Store,
    model::{Kind, Project, Scene, Status, check_locale},
    parse,
    response_model::{Policy, ResponseEvent, ResponseVariant},
    timing::blank,
};
use plotema_runtime::responses::{Bank, FORMAT};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

pub(crate) mod tests;
mod trace;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Options {
    event_ids: Vec<String>,
    locale: String,
    require_final: bool,
    allow_fallback: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Build {
    project: Project,
    options: Options,
    emit: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    options: Options,
    emit: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Step {
    at_ms: u64,
    values: BTreeMap<String, i32>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Rehearsal {
    id: String,
    revision: i64,
    event_id: String,
    steps: Vec<Step>,
    seed: u32,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Event<'a> {
    id: &'a str,
    key: &'a str,
    policy: &'a Policy,
    cooldown_ms: u32,
    variants: &'a [ResponseVariant],
}

#[derive(Serialize)]
struct Line<'a> {
    id: &'a str,
    speaker: &'a str,
    name: &'a str,
    text: &'a str,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Package<'a> {
    format: &'static str,
    project_id: &'a str,
    revision: i64,
    locale: &'a str,
    variables: Vec<Variable<'a>>,
    lines: Vec<Line<'a>>,
    events: Vec<Event<'a>>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Report<'a> {
    events: usize,
    variants: usize,
    lines: usize,
    fallback: usize,
    bytes: usize,
    sha256: String,
    blocked: bool,
    issue_count: usize,
    #[serde(skip)]
    blockers: usize,
    issues: Vec<Issue<'a>>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Issue<'a> {
    event_id: &'a str,
    line_id: &'a str,
    code: &'static str,
    blocked: bool,
}

impl<'a> Report<'a> {
    fn issue(&mut self, event_id: &'a str, line_id: &'a str, code: &'static str, blocked: bool) {
        self.blocked |= blocked;
        self.issue_count += 1;
        let issue = Issue {
            event_id,
            line_id,
            code,
            blocked,
        };
        if blocked && self.blockers < 500 {
            // Keep blockers visible even if a large localization pass has
            // already filled the report with allowed fallbacks.
            if self.issues.len() == 500 {
                self.issues.pop();
            }
            self.issues.insert(self.blockers, issue);
            self.blockers += 1;
        } else if self.issues.len() < 500 {
            self.issues.push(issue);
        }
    }
}

fn project<'a>(project: &'a Project, options: &'a Options) -> Result<(Report<'a>, Package<'a>)> {
    if !options.locale.is_empty() {
        check_locale(&options.locale)?;
    }
    let requested: HashSet<_> = options.event_ids.iter().map(String::as_str).collect();
    if requested.len() != options.event_ids.len() || requested.is_empty() {
        return Err(Invalid("Select distinct response events"));
    }
    let mut report = Report::default();
    let mut needed = HashSet::new();
    let mut seen = HashSet::new();
    let mut events = Vec::new();
    let mut lines = Vec::new();
    let cast: HashMap<_, _> = project
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect();
    let index: HashMap<_, _> = project
        .scenes
        .iter()
        .flat_map(|s| s.blocks.iter().map(move |b| (b.id.as_str(), (s, b))))
        .collect();
    for e in project
        .responses
        .iter()
        .flatten()
        .filter(|e| requested.contains(e.id.as_str()))
    {
        if e.variants.is_empty() {
            report.issue(&e.id, "", "rsIncomplete", true);
        }
        report.variants += e.variants.len();
        events.push(Event {
            id: &e.id,
            key: &e.key,
            policy: &e.policy,
            cooldown_ms: e.cooldown_ms,
            variants: &e.variants,
        });
        for v in &e.variants {
            if let Some(logic) = &v.logic {
                needed.extend(logic.tests.iter().map(|t| t.variable.as_str()));
                needed.extend(logic.effects.iter().map(|t| t.variable.as_str()));
            }
            for id in &v.line_ids {
                if !seen.insert(id) {
                    continue;
                }
                let Some(&(scene, block)) = index.get(id.as_str()) else {
                    report.issue(&e.id, id, "rsGone", true);
                    continue;
                };
                let name = cast
                    .get(block.speaker.as_str())
                    .copied()
                    .unwrap_or_default();
                if let Some(code) = if scene.omitted {
                    Some("rsOmitted")
                } else if block.kind != Kind::Dialogue {
                    Some("rsNotDialogue")
                } else if blank(&block.text) {
                    Some("rsBlank")
                } else if name.is_empty() {
                    Some("rsNoSpeaker")
                } else {
                    None
                } {
                    report.issue(&e.id, id, code, true);
                    continue;
                }
                let meta = block.meta.as_ref();
                let status = meta.and_then(|m| m.status).unwrap_or(scene.status);
                if options.require_final && !matches!(status, Status::Final) {
                    report.issue(&e.id, id, "rsUnapproved", true);
                }
                let mut text = block.text.as_str();
                if !options.locale.is_empty() {
                    let translation = meta
                        .and_then(|m| m.translations.as_ref())
                        .and_then(|ts| {
                            ts.iter()
                                .find(|(k, _)| k.eq_ignore_ascii_case(&options.locale))
                        })
                        .map(|(_, t)| t)
                        .filter(|t| !blank(&t.text));
                    match translation {
                        Some(t) if !options.require_final || matches!(t.status, Status::Final) => {
                            text = &t.text
                        }
                        _ => {
                            let code = if translation.is_some() {
                                "rsUnapprovedTranslation"
                            } else {
                                "rsNoTranslation"
                            };
                            report.issue(&e.id, id, code, !options.allow_fallback);
                            report.fallback += usize::from(options.allow_fallback);
                        }
                    }
                }
                lines.push(Line {
                    id,
                    speaker: &block.speaker,
                    name,
                    text,
                });
            }
        }
    }
    if requested.len() != events.len() {
        return Err(Invalid("Unknown response event"));
    }
    report.events = events.len();
    report.lines = lines.len();
    let variables = project
        .variables
        .iter()
        .flatten()
        .filter(|v| needed.contains(v.id.as_str()))
        .map(Variable::from)
        .collect();
    let package = Package {
        format: FORMAT,
        project_id: &project.id,
        revision: project.revision,
        locale: &options.locale,
        variables,
        lines,
        events,
    };
    Ok((report, package))
}

fn compile(package: &Package<'_>) -> Result<(String, Bank)> {
    // One long name can occur on many lines. Bound the encoded projection
    // before allocating a buffer and use the exact same parser as the host.
    serde_json::to_writer(Budget(plotema_runtime::MAX_BYTES), package)
        .map_err(|_| Invalid("Response package exceeds 16 MiB"))?;
    let data = serde_json::to_string(package).map_err(|_| Invalid("Cannot encode responses"))?;
    let bank = Bank::from_json(data.as_bytes())
        .map_err(|_| Invalid("Runtime rejected the response bank"))?;
    Ok((data, bank))
}

fn build(p: &Project, options: Options, emit: bool) -> Result<Value> {
    let (mut report, package) = project(p, &options)?;
    if report.blocked {
        return Ok(json!({"report":report}));
    }
    let (data, bank) = compile(&package)?;
    report.sha256 = bank.fingerprint().to_string();
    report.bytes = data.len();
    let mut result = json!({"report":report});
    if emit {
        result["content"] = Value::String(data);
    }
    Ok(result)
}

pub(crate) fn anchors(
    project: &Project,
    include: impl Fn(&ResponseEvent) -> bool,
) -> HashSet<&str> {
    project
        .responses
        .iter()
        .flatten()
        .filter(|e| include(e))
        .flat_map(|e| &e.variants)
        .flat_map(|v| v.line_ids.iter().map(String::as_str))
        .collect()
}

/// Select the same source and translations for a stored revision and a
/// verified transfer. An absent anchor must reach the normal build report.
pub(crate) fn selected_scenes(
    scenes: impl Iterator<Item = Result<Scene>>,
    wanted: &HashSet<&str>,
    locale: &str,
) -> Result<Vec<Scene>> {
    let mut seen = HashSet::new();
    let mut projected = Vec::new();
    let mut remaining = plotema_runtime::MAX_BYTES;
    for scene in scenes {
        let mut scene = scene?;
        let mut kept = Vec::new();
        for mut block in scene
            .blocks
            .into_iter()
            .filter(|b| wanted.contains(b.id.as_str()))
        {
            if !seen.insert(block.id.clone()) {
                return Err(crate::Error::Corrupt);
            }
            block.emphasis = vec![];
            block.cue_extension = None;
            block.dual_with = None;
            let mut bytes = block.text.len();
            if let Some(meta) = &mut block.meta {
                let mut translations = meta.translations.take();
                if let Some(map) = &mut translations {
                    map.retain(|tag, _| tag.eq_ignore_ascii_case(locale));
                    if let Some(t) = map.values().next().filter(|t| !blank(&t.text)) {
                        bytes = t.text.len();
                    }
                }
                *meta = crate::model::LineMeta {
                    status: meta.status,
                    translations,
                    ..Default::default()
                };
            }
            remaining = remaining
                .checked_sub(bytes)
                .ok_or(Invalid("Response package exceeds 16 MiB"))?;
            kept.push(block);
        }
        scene.blocks = kept;
        scene.choices = vec![];
        scene.shots = vec![];
        scene.notes = String::new();
        scene.synopsis = String::new();
        scene.storyline_ids = None;
        scene.cast_ids = None;
        scene.asset_ids = None;
        projected.push(scene);
    }
    Ok(projected)
}

pub(crate) fn offline_paged(
    input: impl std::io::BufRead,
    revision: Option<i64>,
    options: Value,
    emit: bool,
) -> Result<Value> {
    let options: Options = parse(options)?;
    let ids: HashSet<_> = options.event_ids.iter().collect();
    let (mut project, mut original) =
        crate::storage::scenes::paged::read_delivery(input, revision)?;
    let wanted = anchors(&project, |e| ids.contains(&e.id));
    let scenes = project
        .scenes
        .iter()
        .enumerate()
        .filter(|(_, s)| s.blocks.iter().any(|b| wanted.contains(b.id.as_str())))
        .map(|(position, scene)| {
            let source = original(position)?;
            if source.id != scene.id {
                return Err(crate::Error::Corrupt);
            }
            Ok(source)
        });
    project.scenes = selected_scenes(scenes, &wanted, &options.locale)?;
    build(&project, options, emit)
}

pub(crate) fn offline(payload: Value) -> Result<Value> {
    let request: Build = parse(payload)?;
    // Stored inputs already come from a verified snapshot. A paged
    // projection contains only the requested lines, not a savable project.
    request.project.validate()?;
    build(&request.project, request.options, request.emit)
}

impl Store {
    pub(crate) fn response_command(&self, action: &str, payload: Value) -> Result<Value> {
        if action == "responseCapture" {
            return trace::capture(self, parse(payload)?);
        }
        if action == "responseTrace" {
            return trace::replay(self, parse(payload)?);
        }
        if action == "responseBuild" {
            let q: Request = parse(payload)?;
            let ids: HashSet<_> = q.options.event_ids.iter().collect();
            let p = self.response_snapshot(&q.id, None, &q.options.locale, |event| {
                ids.contains(&event.id)
            })?;
            if p.revision != q.revision {
                return Err(Conflict);
            }
            return build(&p, q.options, q.emit);
        }
        let q: Rehearsal = parse(payload)?;
        if !(1..=200).contains(&q.steps.len()) {
            return Err(Invalid("Rehearse between 1 and 200 event calls"));
        }
        let p = self.response_snapshot(&q.id, None, "", |event| event.id == q.event_id)?;
        if p.revision != q.revision {
            return Err(Conflict);
        }
        let options = Options {
            event_ids: vec![q.event_id],
            locale: String::new(),
            require_final: false,
            allow_fallback: false,
        };
        let (report, package) = project(&p, &options)?;
        if report.blocked {
            return Ok(json!({"report":report}));
        }
        let (_, bank) = compile(&package)?;
        let mut session = bank.start(q.seed);
        let mut history = Vec::new();
        let mut last = None;
        let mut before = BTreeMap::new();
        let mut steps = q.steps.into_iter().peekable();
        while let Some(step) = steps.next() {
            if step.at_ms > 86_400_000 * 200u64 {
                return Err(Invalid("Rehearsal time exceeds the limit"));
            }
            if steps.peek().is_none() {
                before = session.values().clone();
                before.extend(step.values.clone());
            }
            let decision = session
                .fire(package.events[0].key, step.at_ms, &step.values)
                .map_err(|_| Invalid("Invalid response time or variable override"))?;
            history.push(json!({"atMs":step.at_ms,"selected":decision.selected}));
            last = Some(decision);
        }
        Ok(json!({"history":history,"decision":last,"values":session.values(),"before":before}))
    }
}
