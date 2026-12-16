//! Reconcile selected wording and explicitly placed passages against a saved
//! production revision. Always recompute pairings from the original sources.
mod additions;
mod matching;
mod reviews;
pub(crate) use reviews::init;

use crate::{
    Budget, Caller, Commit,
    Error::{Conflict, Invalid},
    Result, Store, emphasis,
    line_history::{revise_block, revise_choice},
    model::{Kind, MAX_LINES, MAX_SCENES, Project, Status, Voice},
    parse,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};

const BAD: &str = "Invalid draft comparison";
const LIMIT: &str = "Draft comparison too large";

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    from_revision: i64,
    draft: Project,
    #[serde(default)]
    scenes: Vec<[usize; 2]>,
    #[serde(default)]
    lines: Vec<[usize; 2]>,
    #[serde(default)]
    picks: Vec<Pick>,
    #[serde(default)]
    insertions: Vec<additions::Insertion>,
    #[serde(default)]
    cast: Vec<additions::Binding>,
    #[serde(skip_serializing)]
    stamp: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    review: Option<reviews::Reference>,
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Pick {
    incoming: usize,
    base: usize,
    #[serde(default)]
    confirm: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    text: Option<String>,
}
#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Method {
    Manual,
    Id,
    Number,
    Heading,
    Title,
    Words,
    Cue,
    Position,
}

struct Span {
    blocks: Range<usize>,
    choices: Range<usize>,
}
struct Document<'a> {
    spans: Vec<Span>,
    lines: Vec<Line<'a>>,
}
struct Line<'a> {
    id: &'a str,
    scene: usize,
    kind: Option<Kind>,
    context: Option<usize>,
    identity: &'a str,
    text: &'a str,
    omitted: bool,
}
impl Line<'_> {
    fn channel(&self) -> (Option<u8>, Option<usize>) {
        (self.kind.map(|k| k as u8), self.context)
    }
}

impl<'a> Document<'a> {
    fn read(project: &'a Project, base: &Project, pairs: Option<&matching::Pairs>) -> Self {
        let mut roles = HashMap::new();
        let mut by_id = HashMap::new();
        for (i, c) in base.characters.iter().enumerate() {
            roles
                .entry(matching::key(&c.name))
                .and_modify(|v| *v = None)
                .or_insert(Some(i));
            by_id.insert(c.id.as_str(), i);
        }
        let mut seen = HashSet::new();
        let mut duplicates = HashSet::new();
        for c in &project.characters {
            let name = matching::key(&c.name);
            if !seen.insert(name.clone()) {
                duplicates.insert(name);
            }
        }
        let speakers: HashMap<_, _> = project
            .characters
            .iter()
            .map(|c| {
                let name = matching::key(&c.name);
                let mapped = by_id.get(c.id.as_str()).copied().or_else(|| {
                    roles
                        .get(&name)
                        .copied()
                        .flatten()
                        .filter(|_| !duplicates.contains(&name))
                });
                (c.id.as_str(), mapped)
            })
            .collect();
        let targets: HashMap<_, _> = project
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| {
                (
                    s.id.as_str(),
                    pairs.map_or(Some(i), |p| p.found[i].map(|f| f.0)),
                )
            })
            .collect();
        let mut spans = vec![];
        let mut lines = vec![];
        for (scene, s) in project.scenes.iter().enumerate() {
            let start = lines.len();
            for b in &s.blocks {
                lines.push(Line {
                    id: &b.id,
                    scene,
                    kind: Some(b.kind),
                    identity: &b.speaker,
                    text: &b.text,
                    context: if b.speaker.is_empty() {
                        Some(usize::MAX)
                    } else {
                        speakers[b.speaker.as_str()]
                    },
                    omitted: s.omitted,
                });
            }
            let mid = lines.len();
            for c in &s.choices {
                lines.push(Line {
                    id: &c.id,
                    scene,
                    kind: None,
                    identity: &c.target,
                    text: &c.label,
                    context: targets[c.target.as_str()],
                    omitted: s.omitted,
                });
            }
            spans.push(Span {
                blocks: start..mid,
                choices: mid..lines.len(),
            });
        }
        Self { spans, lines }
    }
}

#[derive(Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum State {
    Same,
    Local,
    Edit,
    Conflict,
    Check,
    Context,
    Unavailable,
    Added,
    Removed,
}
fn status(old: &Line<'_>, next: &Line<'_>, now: Option<&Line<'_>>, method: Method) -> State {
    let Some(now) = now else {
        return State::Unavailable;
    };
    if now.omitted || old.omitted || next.omitted || now.kind != old.kind || next.kind != old.kind {
        return State::Unavailable;
    }
    if old.identity != now.identity || old.context.is_none() || old.context != next.context {
        return State::Context;
    }
    if next.text == now.text {
        return State::Same;
    }
    if next.text == old.text {
        return State::Local;
    }
    if now.text != old.text {
        return State::Conflict;
    }
    if matches!(method, Method::Position | Method::Manual) || next.text.trim().is_empty() {
        return State::Check;
    }
    State::Edit
}

#[derive(Serialize)]
struct Row {
    base: Option<usize>,
    incoming: Option<usize>,
    method: Option<Method>,
    state: State,
}

struct Plan {
    scenes: matching::Pairs,
    rows: Vec<Row>,
}

fn compare(base: &Project, head: &Project, req: &Request) -> Result<Plan> {
    let scenes = matching::scenes(base, &req.draft, &req.scenes)?;
    let old = Document::read(base, base, None);
    let incoming = Document::read(&req.draft, base, Some(&scenes));
    let current = Document::read(head, head, None);
    let now = current
        .lines
        .iter()
        .map(|l| (l.id, l))
        .collect::<HashMap<_, _>>();
    let links = matching::lines(&old, &incoming, &scenes, &req.lines)?;
    let mut rows = Vec::with_capacity(incoming.lines.len());
    for (i, pair) in links.found.into_iter().enumerate() {
        let (base, method, state) = if let Some((b, method)) = pair {
            let original = &old.lines[b];
            let next = &incoming.lines[i];
            let state = status(original, next, now.get(original.id).copied(), method);
            (Some(b), Some(method), state)
        } else {
            (None, None, State::Added)
        };
        rows.push(Row {
            base,
            incoming: Some(i),
            method,
            state,
        });
    }
    for (i, taken) in links.taken.into_iter().enumerate() {
        if !taken {
            rows.push(Row {
                base: Some(i),
                incoming: None,
                method: None,
                state: State::Removed,
            })
        }
    }
    Ok(Plan { scenes, rows })
}

#[derive(Default, Serialize)]
struct Impact {
    pickups: usize,
    reviews: usize,
    translations: usize,
    affected: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    additions: Option<Value>,
}

fn apply(
    db: &Store,
    head: &mut Project,
    base: &Project,
    req: &Request,
    plan: &Plan,
    preview: bool,
) -> Result<Impact> {
    let old = Document::read(base, base, None);
    let incoming = Document::read(&req.draft, base, Some(&plan.scenes));
    let mut selected = HashMap::new();
    for pick in &req.picks {
        let n = pick.incoming;
        let row = plan.rows.get(n).ok_or(Invalid(BAD))?;
        if row.incoming != Some(n)
            || row.base != Some(pick.base)
            || match row.state {
                State::Edit => false,
                State::Conflict | State::Check => !pick.confirm,
                _ => true,
            }
        {
            return Err(Invalid(BAD));
        }
        let text = pick.text.as_deref().unwrap_or(incoming.lines[n].text);
        if text.trim().is_empty()
            || text.len() > 65_536
            || text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            || selected.insert(old.lines[pick.base].id, text).is_some()
        {
            return Err(Invalid(BAD));
        }
    }
    let added = additions::insert(db, head, req, plan, &incoming, preview)?;
    let mut impact = Impact {
        additions: added.report,
        ..Impact::default()
    };
    for s in &mut head.scenes {
        let mut cue = false;
        let mut changes = vec![];
        for (i, b) in s.blocks.iter().enumerate() {
            let edit = selected.remove(b.id.as_str());
            if edit.is_some()
                || (cue && b.kind == Kind::Dialogue && !added.inserted.contains(&b.id))
                || added.cues.contains(&b.id)
            {
                impact.affected += 1;
                let meta = b.meta.as_ref();
                impact.pickups +=
                    usize::from(matches!(meta.and_then(|m| m.voice), Some(Voice::Recorded)));
                impact.reviews += usize::from(matches!(
                    meta.and_then(|m| m.status).unwrap_or(s.status),
                    Status::Final
                ));
                impact.translations += meta
                    .and_then(|m| m.translations.as_ref())
                    .iter()
                    .flat_map(|v| v.values())
                    .filter(|t| matches!(t.status, Status::Final))
                    .count();
            }
            cue = false;
            if let Some(text) = edit {
                if text == b.text {
                    return Err(Invalid(BAD));
                }
                cue = b.kind == Kind::Parenthetical && b.text.trim() != text.trim();
                changes.push((i, text));
            }
        }
        for (i, text) in changes {
            let b = &s.blocks[i];
            let marks = emphasis::remap(&b.emphasis, &b.text, text);
            revise_block(s, i, text.into(), marks)
        }
        if !added.cues.is_empty() {
            for b in &mut s.blocks {
                if added.cues.contains(&b.id) {
                    crate::merge::approvals::invalidate_words(b, s.status);
                }
            }
        }
        for c in &mut s.choices {
            let edit = selected.remove(c.id.as_str());
            if edit.is_some() || added.paths.contains(&c.id) {
                impact.affected += 1;
                impact.translations += c
                    .translations
                    .iter()
                    .flat_map(|v| v.values())
                    .filter(|t| matches!(t.status, Status::Final))
                    .count();
                if let Some(label) = edit {
                    if c.label == label {
                        return Err(Invalid(BAD));
                    }
                    revise_choice(c, label.into())
                }
            }
        }
    }
    if !selected.is_empty() {
        return Err(Invalid(BAD));
    }
    head.validate()?;
    Ok(impact)
}

impl Store {
    fn prepare_comparison(
        &self,
        req: &Request,
        historical: bool,
    ) -> Result<(Project, Project, Plan)> {
        if req.from_revision < 1
            || req.from_revision > req.revision
            || req.scenes.len() > MAX_SCENES
            || req.lines.len() > MAX_LINES
            || req.picks.len() > MAX_LINES
            || req.insertions.len() > MAX_LINES + MAX_SCENES
            || req.cast.len() > req.draft.characters.len()
            || (req.insertions.is_empty() && (req.stamp.is_some() || !req.cast.is_empty()))
        {
            return Err(Invalid(BAD));
        }
        let head = self.snapshot(&req.id, historical.then_some(req.revision), true)?;
        if head.revision != req.revision {
            return Err(Conflict);
        }
        let base = self.snapshot(&req.id, Some(req.from_revision), true)?;
        req.draft.validate()?;
        let plan = compare(&base, &head, req)?;
        Ok((head, base, plan))
    }

    pub(crate) fn compare_draft(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let req: Request = parse(payload)?;
        let preview = action == "draftPreview";
        if !preview && req.picks.is_empty() && req.insertions.is_empty() {
            return Err(Invalid(BAD));
        }
        if let Some(saved) = &req.review {
            reviews::check(&self.0, &req.id, saved)?;
        }
        let (mut head, base, plan) = self.prepare_comparison(&req, false)?;
        if preview && req.picks.is_empty() && req.insertions.is_empty() {
            serde_json::to_writer(Budget(24 * 1024 * 1024), &plan.rows)
                .map_err(|_| Invalid(LIMIT))?;
            return Ok(json!({"scenes":plan.scenes.found,"rows":plan.rows}));
        }
        let impact = apply(self, &mut head, &base, &req, &plan, preview)?;
        if preview {
            return Ok(json!(impact));
        }
        self.write(head, Commit::Save, caller)
    }
}
