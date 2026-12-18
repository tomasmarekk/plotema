//! Word is an offline wording review. Scene structure, formatting and role
//! assignments remain authoritative in the workspace.
mod chapters;
mod comments;
mod notes;
mod read;
pub(crate) use notes::Note;
mod write;

use crate::{
    Caller, Commit,
    Error::{Conflict, Invalid},
    Result, Store, emphasis, line_history,
    model::{Block, Kind, MAX_LINES, Project, Scene},
    parse,
    review_copy::{Changes, State, approvals, changes, contexts, hex, normalize},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

const BAD_COPY: &str = "Expected a Word review copy exported from this project";
const BAD_SELECTION: &str = "Select only available edits and confirm each conflict";
const PREVIEW_LIMIT: usize = 16 * 1024 * 1024;

#[derive(Clone, Copy, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
enum Layout {
    #[default]
    Screenplay,
    Manuscript,
}

impl Layout {
    fn from_mark(mark: &str) -> Self {
        if mark.starts_with("PlRM") {
            Self::Manuscript
        } else {
            Self::Screenplay
        }
    }

    fn includes(self, scene: &Scene) -> bool {
        !scene.omitted
            && (self == Self::Screenplay || scene.blocks.iter().any(|b| !b.text.trim().is_empty()))
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    id: String,
    revision: i64,
    first: usize,
    last: usize,
    a4: bool,
    #[serde(default)]
    layout: Layout,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Return {
    id: String,
    revision: i64,
    data: String,
    #[serde(default)]
    line_ids: Vec<String>,
    #[serde(default)]
    override_ids: Vec<String>,
}

// Bookmarks are opaque links, never authorization. The project ID and role
// are verified at the command boundary before accessing either snapshot.
fn line_mark(project: &Project, block: &Block) -> String {
    let mut sha = Sha256::new();
    sha.update(project.id.as_bytes());
    sha.update([0]);
    sha.update(block.id.as_bytes());
    format!("PlB{}", &hex(&sha.finalize())[..32])
}

fn context_mark(index: usize, text: &str) -> String {
    let hash = hex(&Sha256::digest(normalize(text).as_bytes()));
    format!("PlContext{index}_{}", &hash[..16])
}

fn revision_mark(project: &Project, scenes: &[&Scene], layout: Layout) -> String {
    let first = project
        .scenes
        .iter()
        .position(|s| s.id == scenes[0].id)
        .unwrap_or_default();
    let end = first + scenes.len();
    // Retain the exact original mark for existing screenplay copies. The
    // layout is bound to the digest so a returned copy cannot switch modes.
    let tag = if layout == Layout::Manuscript {
        "PlRM"
    } else {
        "PlR"
    };
    let prefix = format!("{tag}{:x}_{first:x}_{end:x}_", project.revision);
    let mut sha = Sha256::new();
    sha.update(&prefix);
    sha.update(project.id.as_bytes());
    sha.update(project.updated_at.to_be_bytes());
    // An older workspace backup can diverge under the same revision number.
    let chapters = chapters::index(layout, project);
    for scene in scenes {
        if layout == Layout::Manuscript {
            sha.update([u8::from(layout.includes(scene))]);
            if let Some(chapter) = chapters.get(scene.id.as_str()) {
                sha.update(chapter.id.as_bytes());
                sha.update([0]);
                sha.update(chapter.title.as_bytes());
            }
            sha.update([0]);
        }
        sha.update(scene.id.as_bytes());
        for b in &scene.blocks {
            sha.update(b.id.as_bytes());
            sha.update((b.text.len() as u64).to_be_bytes());
            sha.update(b.text.as_bytes());
        }
    }
    format!("{prefix}{}", &hex(&sha.finalize())[..14])
}

fn source(mark: &str) -> Result<(i64, usize, usize)> {
    let mut parts = mark
        .strip_prefix("PlRM")
        .or_else(|| mark.strip_prefix("PlR"))
        .ok_or(Invalid(BAD_COPY))?
        .split('_');
    let mut hex =
        || i64::from_str_radix(parts.next().unwrap_or_default(), 16).map_err(|_| Invalid(BAD_COPY));
    let revision = hex()?;
    let first = hex()?;
    let end = hex()?;
    if revision < 1 || first < 0 || first >= end || end > crate::model::MAX_SCENES as i64 {
        return Err(Invalid(BAD_COPY));
    }
    Ok((revision, first as usize, end as usize))
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    original_revision: i64,
    first: usize,
    last: usize,
    comments: bool,
    unlinked: usize,
    other: usize,
    unchanged: usize,
    scenes: Vec<(String, String)>,
    speakers: Vec<(String, String)>,
    rows: Vec<Change>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Change {
    id: String,
    scene_id: String,
    position: usize,
    kind: Kind,
    speaker: String,
    original: String,
    proposed: Option<String>,
    state: State,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<Changes>,
    tracked: bool,
    recheck: bool,
}

fn preview(base: &Project, head: &Project, incoming: &read::Returned) -> Result<Preview> {
    let (revision, start, end) = source(&incoming.revision)?;
    let scenes = base
        .scenes
        .get(start..end)
        .ok_or(Invalid(BAD_COPY))?
        .iter()
        .collect::<Vec<_>>();
    let layout = Layout::from_mark(&incoming.revision);
    if incoming.revision != revision_mark(base, &scenes, layout) {
        return Err(Invalid(BAD_COPY));
    }
    let mut result = Preview {
        original_revision: revision,
        first: start + 1,
        last: end,
        comments: incoming.comments,
        unlinked: incoming.unlinked,
        scenes: scenes
            .iter()
            .map(|s| (s.id.clone(), s.title.clone()))
            .collect(),
        ..Default::default()
    };
    // A surviving bookmark may have been moved across a speaker cue.
    // Check the export order, permitting gaps for deleted paragraphs.
    let marks = write::expected(base, &scenes, start, layout)?;
    let positions: HashMap<_, _> = marks
        .iter()
        .enumerate()
        .map(|(i, m)| (m.as_str(), i))
        .collect();
    let mut missing_contexts = marks.len()
        - scenes
            .iter()
            .filter(|s| layout.includes(s))
            .map(|s| s.blocks.len())
            .sum::<usize>();
    let mut next = 0;
    let mut returns = HashMap::new();
    for line in &incoming.lines {
        let &at = positions.get(line.mark.as_str()).ok_or(Invalid(BAD_COPY))?;
        if at < next {
            result.other += 1;
        }
        next = next.max(at + 1);
        if let Some(context) = line.mark.strip_prefix("PlContext") {
            missing_contexts -= 1;
            let Some(index) = context.split_once('_').and_then(|(i, _)| i.parse().ok()) else {
                return Err(Invalid(BAD_COPY));
            };
            if line.unsupported || context_mark(index, &line.text) != line.mark {
                result.other += 1;
            }
        } else if returns.insert(line.mark.clone(), line).is_some() {
            return Err(Invalid(BAD_COPY));
        }
    }
    result.other += missing_contexts;
    let mut headings = HashMap::new();
    let mut active = HashMap::new();
    for scene in head.scenes.iter().filter(|s| !s.omitted) {
        for entry in contexts(scene, &mut headings) {
            active.insert(scene.blocks[entry.index].id.as_str(), entry);
        }
    }
    let names = |p: &Project| {
        p.characters
            .iter()
            .map(|c| (c.id.clone(), c.name.clone()))
            .collect::<HashMap<_, _>>()
    };
    let old_cast = names(base);
    let new_cast = names(head);
    let mut speakers = HashSet::new();
    let mut budget = crate::Budget(PREVIEW_LIMIT);
    let chapters = chapters::index(layout, base);
    let current_chapters = chapters::index(layout, head);
    for scene in scenes.into_iter().filter(|s| layout.includes(s)) {
        for old in contexts(scene, &mut headings) {
            let i = old.index;
            let b = &scene.blocks[i];
            let line = returns.remove(&line_mark(base, b));
            let original = normalize(&b.text);
            let tracked = line.as_ref().is_some_and(|l| l.tracked);
            let mut recheck = false;
            let mut context = None;
            let state = match &line {
                None => State::Missing,
                Some(l) if l.unsupported => State::Unsupported,
                Some(l) if l.text == original => {
                    result.unchanged += 1;
                    continue;
                }
                Some(l) if l.text.trim().is_empty() => State::Empty,
                Some(l)
                    if l.text
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\n' | '\t')) =>
                {
                    State::Unsupported
                }
                Some(l) => match active.get(b.id.as_str()) {
                    None => State::Gone,
                    Some(&new) => {
                        let (s, j) = (new.scene, new.index);
                        let current = &s.blocks[j];
                        recheck = approvals(s, j)
                            || (current.kind == Kind::Parenthetical
                                && s.blocks
                                    .get(j + 1)
                                    .is_some_and(|next| next.kind == Kind::Dialogue)
                                && approvals(s, j + 1));
                        if normalize(&current.text) == l.text {
                            State::Already
                        } else {
                            let mut local = changes(old, new, &old_cast, &new_cast, &mut budget)?;
                            chapters::compare(
                                chapters.get(scene.id.as_str()),
                                current_chapters.get(s.id.as_str()),
                                &mut local,
                                &mut budget,
                            )?;
                            if result.other != 0 || !local.is_empty() {
                                context = Some(local);
                                State::Context
                            } else if current.text != b.text {
                                State::Conflict
                            } else {
                                State::Ready
                            }
                        }
                    }
                },
            };
            if let Some(name) = old_cast.get(&b.speaker)
                && speakers.insert(b.speaker.as_str())
            {
                result.speakers.push((b.speaker.clone(), name.clone()));
            }
            result.rows.push(Change {
                id: b.id.clone(),
                scene_id: scene.id.clone(),
                position: i + 1,
                kind: b.kind,
                speaker: b.speaker.clone(),
                original,
                proposed: line.map(|l| l.text.clone()),
                state,
                context,
                tracked,
                recheck,
            });
        }
    }
    if !returns.is_empty() {
        return Err(Invalid(BAD_COPY));
    }
    Ok(result)
}

fn apply(
    project: &mut Project,
    rows: Vec<Change>,
    ids: Vec<String>,
    overrides: Vec<String>,
) -> Result<()> {
    let count = ids.len();
    let mut selected: HashSet<_> = ids.into_iter().collect();
    let mut confirmed: HashSet<_> = overrides.iter().collect();
    if count == 0 || count != selected.len() || overrides.len() != confirmed.len() {
        return Err(Invalid(BAD_SELECTION));
    }
    let mut replacements = HashMap::new();
    for row in rows {
        if !selected.remove(&row.id) {
            continue;
        }
        match row.state {
            State::Ready => {}
            State::Context | State::Conflict if confirmed.remove(&row.id) => {}
            _ => return Err(Invalid(BAD_SELECTION)),
        }
        replacements.insert(row.id, row.proposed.ok_or(Invalid(BAD_SELECTION))?);
    }
    if !selected.is_empty() || !confirmed.is_empty() {
        return Err(Invalid(BAD_SELECTION));
    }
    for scene in &mut project.scenes {
        for i in 0..scene.blocks.len() {
            let b = &scene.blocks[i];
            if let Some(text) = replacements.remove(&b.id) {
                let emphasis = emphasis::remap(&b.emphasis, &b.text, &text);
                line_history::revise_block(scene, i, text, emphasis);
            }
        }
    }
    if !replacements.is_empty() {
        return Err(Invalid(BAD_SELECTION));
    }
    project.validate()
}

impl Store {
    pub(super) fn word_review(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if action == "wordExport" {
            let q: Export = parse(payload)?;
            let project = self.snapshot(&q.id, None, true)?;
            if project.revision != q.revision {
                return Err(Conflict);
            }
            if q.first == 0 || q.last < q.first || q.last > project.scenes.len() {
                return Err(Invalid("Select a valid scene range"));
            }
            let scenes = project.scenes[q.first - 1..q.last]
                .iter()
                .collect::<Vec<_>>();
            return write::document(&project, &scenes, q.a4, q.layout).map(Value::String);
        }
        let q: Return = parse(payload)?;
        if q.line_ids.len() > MAX_LINES
            || q.override_ids.len() > q.line_ids.len()
            || (action == "wordPreview" && !q.line_ids.is_empty())
        {
            return Err(Invalid(BAD_SELECTION));
        }
        let mut head = self.snapshot(&q.id, None, true)?;
        if q.revision != head.revision {
            return Err(Conflict);
        }
        let incoming = read::document(&q.data)?;
        let (revision, _, _) = source(&incoming.revision)?;
        let historical = if revision == head.revision {
            None
        } else {
            Some(
                self.snapshot(&q.id, Some(revision), true)
                    .map_err(|_| Invalid(BAD_COPY))?,
            )
        };
        let report = preview(historical.as_ref().unwrap_or(&head), &head, &incoming)?;
        // Apply accepts only documents which can also be previewed safely.
        serde_json::to_writer(crate::Budget(PREVIEW_LIMIT), &report)
            .map_err(|_| Invalid(BAD_COPY))?;
        if action == "wordPreview" {
            return serde_json::to_value(report).map_err(|_| Invalid(BAD_COPY));
        }
        apply(&mut head, report.rows, q.line_ids, q.override_ids)?;
        self.write(head, Commit::Save, caller)
    }
}
