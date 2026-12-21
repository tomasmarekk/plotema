//! Production workload compares *sets of lines*, not the rows of two grouped
//! reports. Moving a line between roles moves work without creating new words.
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    bible::cast_key,
    model::{
        Block, Kind, OutlineItem, PAGED_LINES, Project, Status, Translation, Voice, check_locale,
    },
    parse,
    production::{Field, Kind as FieldKind},
    storage::scenes::directory::workload::Source,
    timing, workload_xlsx,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
mod detail;
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use unicode_segmentation::UnicodeSegmentation;

const MAX_REPORT_BYTES: usize = 16 * 1024 * 1024;

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    pub(crate) id: String,
    pub(crate) revision: i64,
    pub(crate) baseline: Option<i64>,
    #[serde(default)]
    locale: String,
    group_by: String,
    include_omitted: bool,
    line_ids: Option<Vec<String>>,
    view: Option<Value>,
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

impl Store {
    pub(super) fn workload(&self, action: &str, mut payload: Value) -> Result<Value> {
        if !payload.is_object() || payload.get("baseline").is_some_and(Value::is_null) {
            return Err(Invalid("Expected workload options"));
        }
        if let Some(ids) = payload.get("lineIds")
            && ids.as_array().is_none_or(|items| items.len() > PAGED_LINES)
        {
            return Err(Invalid("Expected up to 400,000 dialogue IDs"));
        }
        let summary = payload
            .as_object_mut()
            .and_then(|v| v.remove("summary"))
            .map(parse::<bool>)
            .transpose()?
            .unwrap_or(false);
        let detail = payload
            .as_object_mut()
            .and_then(|v| v.remove("detail"))
            .map(parse::<detail::Detail>)
            .transpose()?;
        if (summary && detail.is_some())
            || (action == "workloadWorkbook" && (summary || detail.is_some()))
            || payload
                .get("view")
                .is_some_and(|v| !v.is_object() || payload.get("lineIds").is_some())
        {
            return Err(Invalid("Invalid workload scope or page"));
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
        self.with_workload(request, |index| {
            if action == "workloadWorkbook" {
                return workload_xlsx::export(&index.report).map(Value::String);
            }
            if summary {
                return index.summary();
            }
            if let Some(detail) = detail {
                return index.detail(self, detail);
            }
            bounded(&index.report)
        })
    }
}

fn bounded(value: &impl Serialize) -> Result<Value> {
    serde_json::to_writer(crate::Budget(MAX_REPORT_BYTES), value)
        .map_err(|_| Invalid("Workload exceeds 16 MiB. Select fewer lines"))?;
    serde_json::to_value(value).map_err(|_| Invalid("Cannot encode workload"))
}

fn target<'a>(block: &'a Block, locale: &str) -> Option<&'a Translation> {
    if locale.is_empty() {
        return None;
    }
    block
        .meta
        .as_ref()?
        .translations
        .as_ref()?
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(locale))
        .map(|(_, v)| v)
        .filter(|t| !timing::blank(&t.text))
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

    fn collect(
        &mut self,
        db: &Store,
        source: &Source,
        request: &Request,
        scope: Option<&HashSet<&str>>,
        field: Option<&Field>,
        mut locales: Option<&mut Vec<String>>,
    ) -> Result<Vec<Credit>> {
        let project = &source.project;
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
        if by == "chapter"
            && let Some(tree) = &project.outline
        {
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
        let mut section = String::new();
        let mut section_group = empty;
        let mut found = 0;
        let mut known = HashSet::new();
        source.visit(db, |position, scene| {
            if let Some(codes) = locales.as_deref_mut() {
                for block in &scene.blocks {
                    if block.kind == Kind::Dialogue
                        && scope.is_some_and(|ids| ids.contains(block.id.as_str()))
                    {
                        found += 1
                    }
                    if let Some(items) = block.meta.as_ref().and_then(|m| m.translations.as_ref()) {
                        for locale in items.keys() {
                            if known.insert(locale.to_ascii_lowercase()) {
                                codes.push(locale.clone())
                            }
                        }
                    }
                }
            }
            let scene_group = match by {
                "chapter" if project.outline.is_none() => {
                    // Legacy chapter IDs use the first scene of each contiguous section,
                    // including omitted scenes and those outside the selected rows.
                    let title = scene
                        .section
                        .as_deref()
                        .unwrap_or_default()
                        .trim_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
                    if title != section {
                        section = title.into();
                        section_group = if title.is_empty() {
                            empty
                        } else {
                            self.code(&format!("section-{position}"), title)
                        };
                    }
                    section_group
                }
                "chapter" => chapters.get(&scene.id).copied().unwrap_or(empty),
                "scene" => self.code(&scene.id, &scene.title),
                "location" => *self
                    .codes
                    .get(scene.location_id.as_deref().unwrap_or_default())
                    .ok_or(Corrupt)?,
                _ => empty,
            };
            if (scene.omitted && !request.include_omitted)
                || scope
                    .is_some_and(|ids| !scene.blocks.iter().any(|b| ids.contains(b.id.as_str())))
            {
                return Ok(());
            }
            let timeline = timing::timeline(scene, None);
            for (offset, (block, cue)) in scene.blocks.iter().zip(timeline.cues).enumerate() {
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
                    "speaker" => *self.codes.get(block.speaker.as_str()).ok_or(Corrupt)?,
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
                let target = target(block, &request.locale);
                let status = if request.locale.is_empty() {
                    Some(meta.and_then(|m| m.status).unwrap_or(scene.status))
                } else {
                    target.map(|t| t.status)
                };
                // Keep no source or translated dialogue in the comparison index.
                // Length-prefix the source to distinguish different split points.
                let wording = if request.baseline.is_some() {
                    let mut digest = Sha256::new();
                    digest.update((block.text.len() as u64).to_le_bytes());
                    digest.update(block.text.as_bytes());
                    if let Some(t) = target {
                        digest.update(t.text.as_bytes())
                    }
                    digest.finalize().into()
                } else {
                    [0; 32]
                };
                rows.push(Credit {
                    id: block.id.clone(),
                    scene: scene.id.clone(),
                    speaker: block.speaker.clone(),
                    actor,
                    group: self.index(code),
                    wording,
                    location: Location {
                        position,
                        offset,
                        status,
                        voice: meta.and_then(|m| m.voice).unwrap_or(Voice::Pending),
                    },
                    target_words: target.map_or(0, |t| t.text.unicode_words().count()),
                    words: block.text.unicode_words().count(),
                    speech_ms: cue.end_ms - cue.start_ms,
                    estimated: cue.estimated,
                });
            }
            Ok(())
        })?;
        if locales.is_some() && scope.is_some_and(|ids| found != ids.len()) {
            return Err(Invalid("Expected distinct current dialogue IDs"));
        }
        Ok(rows)
    }
}

#[derive(Clone, Copy)]
struct Location {
    position: usize,
    offset: usize,
    status: Option<Status>,
    voice: Voice,
}
struct Credit {
    id: String,
    scene: String,
    speaker: String,
    actor: Option<usize>,
    group: usize,
    wording: [u8; 32],
    location: Location,
    target_words: usize,
    words: usize,
    speech_ms: i64,
    estimated: bool,
}
impl Credit {
    fn line(&self, before: Option<&Self>, current: bool) -> Line {
        Line {
            id: self.id.clone(),
            group: current.then_some(self.group),
            prior_group: before.map(|row| row.group),
            words: self.words,
            target_words: self.target_words,
            speech_ms: self.speech_ms,
            estimated: self.estimated,
            edited: before.is_some_and(|p| p.wording != self.wording),
            recast: before.is_some_and(|p| p.speaker != self.speaker || p.actor != self.actor),
            moved: before.is_some_and(|p| p.scene != self.scene),
        }
    }
}

impl Counts {
    fn current(&mut self, line: &Line, credit: &Credit, request: &Request) {
        self.lines += 1;
        self.words += line.words;
        self.target_words += line.target_words;
        self.speech_ms += line.speech_ms;
        self.estimated += usize::from(line.estimated);
        match credit.location.status {
            Some(Status::Draft) => self.draft += 1,
            Some(Status::Review) => self.review += 1,
            Some(Status::Final) => self.r#final += 1,
            None => self.missing += 1,
        }
        match credit.location.voice {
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

struct Pair {
    current: Option<Location>,
    prior: Option<Location>,
}
pub(crate) struct Index {
    head: Source,
    prior: Option<Source>,
    locales: Vec<String>,
    report: Report,
    positions: Vec<Pair>,
    search: std::cell::RefCell<detail::Search>,
}

fn field<'a>(project: &'a Project, id: &str) -> Option<&'a Field> {
    project.line_fields.iter().flatten().find(|f| f.id == id)
}

impl Index {
    pub(crate) fn build(
        db: &Store,
        request: &Request,
        current: Source,
        previous: Option<Source>,
    ) -> Result<Self> {
        let head = &current.project;
        let column = match request.group_by.as_str() {
            "speaker" | "actor" | "scene" | "location" | "chapter" | "assignee" => None,
            by => Some(
                by.strip_prefix("field/")
                    .and_then(|id| field(head, id))
                    .ok_or(Invalid("Unknown workload grouping"))?,
            ),
        };
        let view = request
            .view
            .as_ref()
            .map(|view| db.workload_scope(&request.id, request.revision, view.clone()))
            .transpose()?;
        let scope = request
            .line_ids
            .as_ref()
            .or(view.as_ref())
            .map(|ids| {
                let set: HashSet<_> = ids.iter().map(String::as_str).collect();
                if set.len() != ids.len() {
                    return Err(Invalid("Expected distinct current dialogue IDs"));
                }
                Ok(set)
            })
            .transpose()?;
        let mut groups = Groups::default();
        let mut locales = vec![];
        let now = groups.collect(
            db,
            &current,
            request,
            scope.as_ref(),
            column,
            Some(&mut locales),
        )?;
        let earlier_rows = if let Some(source) = &previous {
            let prior_field =
                column.and_then(|f| field(&source.project, &f.id).filter(|old| old.kind == f.kind));
            groups.collect(db, source, request, scope.as_ref(), prior_field, None)?
        } else {
            vec![]
        };
        let prior = if request.baseline == Some(request.revision) {
            &now
        } else {
            &earlier_rows
        };
        let mut positions = Vec::with_capacity(now.len().max(prior.len()));
        let mut totals = Counts::default();
        let mut earlier = HashMap::with_capacity(prior.len());
        for row in prior {
            earlier.insert(row.id.as_str(), row);
            for sum in [&mut totals, &mut groups.rows[row.group].counts] {
                sum.before_lines += 1;
                sum.before_words += row.words;
            }
        }
        let mut lines = Vec::with_capacity(now.len().max(prior.len()));
        for row in &now {
            let before = earlier.remove(row.id.as_str());
            positions.push(Pair {
                current: Some(row.location),
                prior: before.map(|r| r.location),
            });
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
        for row in prior {
            if earlier.contains_key(row.id.as_str()) {
                totals.removed += 1;
                groups.rows[row.group].counts.removed += 1;
                positions.push(Pair {
                    current: None,
                    prior: Some(row.location),
                });
                lines.push(row.line(Some(row), false));
            }
        }
        let report = Report {
            revision: head.revision,
            baseline: request.baseline,
            locale: request.locale.clone(),
            group_by: request.group_by.clone(),
            include_omitted: request.include_omitted,
            scoped: scope.is_some(),
            totals,
            groups: groups.rows,
            lines,
        };
        Ok(Self {
            head: current,
            prior: previous,
            locales,
            report,
            positions,
            search: Default::default(),
        })
    }
}
