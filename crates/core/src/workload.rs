//! Production workload compares *sets of lines*, not the rows of two grouped
//! reports. Moving a line between roles moves work without creating new words.
use crate::{
    Error::{Conflict, Invalid},
    Result, Store,
    bible::cast_key,
    card_order::legacy_outline,
    model::{
        Block, Kind, MAX_LINES, OutlineItem, Project, Scene, Status, Translation, Voice,
        check_locale,
    },
    parse,
    production::{Field, Kind as FieldKind},
    timing, workload_xlsx,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

const MAX_REPORT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    baseline: Option<i64>,
    #[serde(default)]
    locale: String,
    group_by: String,
    include_omitted: bool,
    line_ids: Option<Vec<String>>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Counts {
    pub(crate) lines: usize,
    pub(crate) words: usize,
    pub(crate) target_words: usize,
    pub(crate) speech_ms: i64,
    pub(crate) estimated: usize,
    pub(crate) draft: usize,
    pub(crate) review: usize,
    pub(crate) r#final: usize,
    pub(crate) missing: usize,
    pub(crate) pending: usize,
    pub(crate) recorded: usize,
    pub(crate) pickup: usize,
    pub(crate) before_lines: usize,
    pub(crate) before_words: usize,
    pub(crate) added: usize,
    pub(crate) removed: usize,
    pub(crate) edited: usize,
    pub(crate) recast: usize,
    pub(crate) moved: usize,
    pub(crate) entered: usize,
    pub(crate) left: usize,
}

#[derive(Serialize)]
pub(crate) struct Group {
    pub(crate) key: String,
    pub(crate) label: String,
    pub(crate) counts: Counts,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Line {
    pub(crate) id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) group: Option<usize>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) prior_group: Option<usize>,
    pub(crate) words: usize,
    pub(crate) target_words: usize,
    pub(crate) speech_ms: i64,
    pub(crate) estimated: bool,
    pub(crate) edited: bool,
    pub(crate) recast: bool,
    pub(crate) moved: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Report {
    pub(crate) revision: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(crate) baseline: Option<i64>,
    pub(crate) locale: String,
    pub(crate) group_by: String,
    pub(crate) include_omitted: bool,
    pub(crate) scoped: bool,
    pub(crate) totals: Counts,
    pub(crate) groups: Vec<Group>,
    pub(crate) lines: Vec<Line>,
}

struct Budget(usize);

impl std::io::Write for Budget {
    fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
        self.0 = self
            .0
            .checked_sub(data.len())
            .ok_or(std::io::ErrorKind::FileTooLarge)?;
        Ok(data.len())
    }
    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Store {
    pub(super) fn workload(&self, action: &str, payload: Value) -> Result<Value> {
        if !payload.is_object() || payload.get("baseline").is_some_and(Value::is_null) {
            return Err(Invalid("Expected workload options"));
        }
        if let Some(ids) = payload.get("lineIds")
            && ids.as_array().is_none_or(|items| items.len() > MAX_LINES)
        {
            return Err(Invalid("Expected up to 100,000 dialogue IDs"));
        }
        let request: Request = parse(payload)?;
        if request.revision < 1
            || request
                .baseline
                .is_some_and(|r| r < 1 || r > request.revision)
        {
            return Err(Invalid(
                "Expected a saved revision and a baseline at or before it",
            ));
        }
        if !request.locale.is_empty() {
            check_locale(&request.locale)?;
        }
        let current = self.snapshot(&request.id, None, true)?;
        if current.revision != request.revision {
            return Err(Conflict);
        }
        // Both snapshots share the read transaction that checked project access.
        let prior = request
            .baseline
            .filter(|&r| r != request.revision)
            .map(|r| self.snapshot(&request.id, Some(r), true))
            .transpose()?;
        let baseline = request.baseline.map(|_| prior.as_ref().unwrap_or(&current));
        let report = compare(&request, &current, baseline)?;
        drop((prior, current, request));
        if action == "workloadWorkbook" {
            return workload_xlsx::export(&report).map(Value::String);
        }
        // Check the wire size before building the more expensive JSON tree.
        serde_json::to_writer(Budget(MAX_REPORT_BYTES), &report)
            .map_err(|_| Invalid("Workload exceeds 16 MiB. Select fewer lines"))?;
        serde_json::to_value(report).map_err(|_| Invalid("Cannot encode workload"))
    }
}

// Intern potentially long actor names once per character, never per speech.
// Assign public indices only on first appearance in the selected dialogue.
// Registering the current labels first also covers a renamed group now empty.
#[derive(Default)]
struct Groups {
    codes: HashMap<String, usize>,
    names: Vec<(String, String)>,
    indices: HashMap<usize, usize>,
    rows: Vec<Group>,
    actors: HashMap<String, usize>,
}

impl Groups {
    fn code(&mut self, key: &str, label: &str) -> usize {
        if let Some(&code) = self.codes.get(key) {
            return code;
        }
        let code = self.names.len();
        self.codes.insert(key.into(), code);
        self.names.push((key.into(), label.into()));
        code
    }

    fn index(&mut self, code: usize) -> usize {
        *self.indices.entry(code).or_insert_with(|| {
            let (key, label) = std::mem::take(&mut self.names[code]);
            self.rows.push(Group {
                key,
                label,
                counts: Counts::default(),
            });
            self.rows.len() - 1
        })
    }

    fn chapter(index: &mut HashMap<String, usize>, tree: &[OutlineItem], parent: usize) {
        for node in tree {
            match node {
                OutlineItem::Scene { id } => {
                    index.insert(id.clone(), parent);
                }
                OutlineItem::Group { children, .. } => Self::chapter(index, children, parent),
            }
        }
    }

    fn collect<'a>(
        &mut self,
        project: &'a Project,
        request: &Request,
        scope: Option<&HashSet<&str>>,
        field: Option<&Field>,
    ) -> Vec<Credit<'a>> {
        let by = request.group_by.as_str();
        let empty = self.code("", "");
        let mut people = HashMap::new();
        for c in &project.characters {
            let name = c
                .profile
                .as_ref()
                .and_then(|p| p.actor.as_deref())
                .unwrap_or_default();
            let key = cast_key(name);
            let actor = if key.is_empty() {
                None
            } else if by == "actor" {
                Some(self.code(&key, name.trim()))
            } else {
                let next = self.actors.len();
                Some(*self.actors.entry(key).or_insert(next))
            };
            people.insert(c.id.as_str(), actor);
            if by == "speaker" {
                self.code(&c.id, &c.name);
            }
        }
        let mut chapters = HashMap::new();
        if by == "chapter" {
            let legacy;
            let tree = match &project.outline {
                Some(outline) => outline,
                None => {
                    legacy = legacy_outline(&project.scenes);
                    &legacy
                }
            };
            for node in tree {
                if let OutlineItem::Group {
                    id,
                    title,
                    children,
                    ..
                } = node
                {
                    let code = self.code(id, title);
                    Self::chapter(&mut chapters, children, code);
                }
            }
        } else if by == "location" {
            for location in project.locations.iter().flatten() {
                self.code(&location.id, &location.name);
            }
        }
        if let Some(field) = field {
            for option in field.options.iter().flatten() {
                self.code(&option.id, &option.name);
            }
        }
        let mut rows = Vec::new();
        for scene in &project.scenes {
            let scene_group = match by {
                "chapter" => chapters.get(&scene.id).copied().unwrap_or(empty),
                "scene" => self.code(&scene.id, &scene.title),
                "location" => self.codes[scene.location_id.as_deref().unwrap_or_default()],
                _ => empty,
            };
            if (scene.omitted && !request.include_omitted)
                || scope
                    .is_some_and(|ids| !scene.blocks.iter().any(|b| ids.contains(b.id.as_str())))
            {
                continue;
            }
            let timeline = timing::timeline(scene, None);
            for (block, cue) in scene.blocks.iter().zip(timeline.cues) {
                if block.kind != Kind::Dialogue
                    || timing::blank(&block.text)
                    || scope.is_some_and(|ids| !ids.contains(block.id.as_str()))
                {
                    continue;
                }
                let actor = people.get(block.speaker.as_str()).copied().flatten();
                let meta = block.meta.as_ref();
                let code = match by {
                    "actor" => actor.unwrap_or(empty),
                    "speaker" => self.codes[block.speaker.as_str()],
                    "assignee" => {
                        let name = meta
                            .and_then(|m| m.assignee.as_deref())
                            .unwrap_or_default()
                            .trim();
                        self.code(name, name)
                    }
                    _ => {
                        if let Some(f) = field
                            && let Some(value) = meta.and_then(|m| m.values.as_ref()?.get(&f.id))
                        {
                            let key = match f.kind {
                                FieldKind::Text => {
                                    value.as_str().unwrap_or_default().trim().nfc().collect()
                                }
                                FieldKind::List => value.as_str().unwrap_or_default().to_owned(),
                                FieldKind::Switch | FieldKind::Number => value.to_string(),
                            };
                            self.code(&key, &key)
                        } else {
                            scene_group
                        }
                    }
                };
                let target = if request.locale.is_empty() {
                    None
                } else {
                    meta.and_then(|m| m.translations.as_ref())
                        .and_then(|t| {
                            t.iter()
                                .find(|(k, _)| k.eq_ignore_ascii_case(&request.locale))
                        })
                        .map(|(_, v)| v)
                        .filter(|t| !timing::blank(&t.text))
                };
                rows.push(Credit {
                    block,
                    scene,
                    actor,
                    group: self.index(code),
                    target,
                    words: block.text.unicode_words().count(),
                    speech_ms: cue.end_ms - cue.start_ms,
                    estimated: cue.estimated,
                });
            }
        }
        rows
    }
}

struct Credit<'a> {
    block: &'a Block,
    scene: &'a Scene,
    actor: Option<usize>,
    group: usize,
    target: Option<&'a Translation>,
    words: usize,
    speech_ms: i64,
    estimated: bool,
}

impl Credit<'_> {
    fn line(&self, before: Option<&Self>, current: bool) -> Line {
        Line {
            id: self.block.id.clone(),
            group: current.then_some(self.group),
            prior_group: before.map(|row| row.group),
            words: self.words,
            target_words: self.target.map_or(0, |t| t.text.unicode_words().count()),
            speech_ms: self.speech_ms,
            estimated: self.estimated,
            edited: before.is_some_and(|p| {
                p.block.text != self.block.text
                    || p.target.map(|t| &t.text) != self.target.map(|t| &t.text)
            }),
            recast: before
                .is_some_and(|p| p.block.speaker != self.block.speaker || p.actor != self.actor),
            moved: before.is_some_and(|p| p.scene.id != self.scene.id),
        }
    }
}

impl Counts {
    fn current(&mut self, line: &Line, credit: &Credit<'_>, request: &Request) {
        self.lines += 1;
        self.words += line.words;
        self.target_words += line.target_words;
        self.speech_ms += line.speech_ms;
        self.estimated += usize::from(line.estimated);
        let meta = credit.block.meta.as_ref();
        let status = if request.locale.is_empty() {
            Some(meta.and_then(|m| m.status).unwrap_or(credit.scene.status))
        } else {
            credit.target.map(|t| t.status)
        };
        match status {
            Some(Status::Draft) => self.draft += 1,
            Some(Status::Review) => self.review += 1,
            Some(Status::Final) => self.r#final += 1,
            None => self.missing += 1,
        }
        match meta.and_then(|m| m.voice).unwrap_or(Voice::Pending) {
            Voice::Pending => self.pending += 1,
            Voice::Recorded => self.recorded += 1,
            Voice::Pickup => self.pickup += 1,
        }
        self.added += usize::from(request.baseline.is_some() && line.prior_group.is_none());
        self.edited += usize::from(line.edited);
        self.recast += usize::from(line.recast);
        self.moved += usize::from(line.moved);
    }
}

fn scope<'a>(request: &'a Request, project: &Project) -> Result<Option<HashSet<&'a str>>> {
    let Some(ids) = &request.line_ids else {
        return Ok(None);
    };
    let ids_set: HashSet<_> = ids.iter().map(String::as_str).collect();
    let found = project
        .scenes
        .iter()
        .flat_map(|s| &s.blocks)
        .filter(|b| b.kind == Kind::Dialogue && ids_set.contains(b.id.as_str()))
        .count();
    if found != ids.len() {
        return Err(Invalid("Expected distinct current dialogue IDs"));
    }
    Ok(Some(ids_set))
}

fn field<'a>(project: &'a Project, id: &str) -> Option<&'a Field> {
    project.line_fields.iter().flatten().find(|f| f.id == id)
}

fn compare(request: &Request, head: &Project, baseline: Option<&Project>) -> Result<Report> {
    let column = match request.group_by.as_str() {
        "speaker" | "actor" | "scene" | "location" | "chapter" | "assignee" => None,
        by => Some(
            by.strip_prefix("field/")
                .and_then(|id| field(head, id))
                .ok_or(Invalid("Unknown workload grouping"))?,
        ),
    };
    let scope = scope(request, head)?;
    let mut groups = Groups::default();
    let now = groups.collect(head, request, scope.as_ref(), column);
    let prior = baseline.map_or_else(Vec::new, |p| {
        // An older schema without this dimension has no assignment. Never
        // interpret a free-text value as the ID of a current list option.
        let prior_field = column.and_then(|f| field(p, &f.id).filter(|old| old.kind == f.kind));
        groups.collect(p, request, scope.as_ref(), prior_field)
    });
    let mut totals = Counts::default();
    let mut earlier = HashMap::with_capacity(prior.len());
    for row in &prior {
        earlier.insert(row.block.id.as_str(), row);
        for sum in [&mut totals, &mut groups.rows[row.group].counts] {
            sum.before_lines += 1;
            sum.before_words += row.words;
        }
    }
    let mut lines = Vec::with_capacity(now.len().max(prior.len()));
    for row in &now {
        let before = earlier.remove(row.block.id.as_str());
        let line = row.line(before, true);
        if let Some(from) = line.prior_group
            && from != row.group
        {
            groups.rows[from].counts.left += 1;
            groups.rows[row.group].counts.entered += 1;
            totals.entered += 1;
            totals.left += 1;
        }
        totals.current(&line, row, request);
        groups.rows[row.group].counts.current(&line, row, request);
        lines.push(line);
    }
    // Preserve script order on each side, even for groups or lines that
    // have entirely disappeared since the selected revision.
    for row in &prior {
        if earlier.contains_key(row.block.id.as_str()) {
            totals.removed += 1;
            groups.rows[row.group].counts.removed += 1;
            lines.push(row.line(Some(row), false));
        }
    }
    Ok(Report {
        revision: head.revision,
        baseline: request.baseline,
        locale: request.locale.clone(),
        group_by: request.group_by.clone(),
        include_omitted: request.include_omitted,
        scoped: scope.is_some(),
        totals,
        groups: groups.rows,
        lines,
    })
}
