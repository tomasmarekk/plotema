//! Review saved dialogue and direction without trusting a returned row position.
//! Import reads only visible rows. An omitted row never removes a line.
use super::{Grid, Row, review_write, xlsx};
use crate::{
    Budget, Caller, Commit,
    Error::{Conflict, Invalid},
    Result, Store, emphasis,
    merge::approvals,
    model::{Block, Kind, MAX_BYTES, Project, Scene, Status},
    parse,
    review_copy::{self, Changes, Context, State, normalize},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub(super) const COLUMNS: [(&str, u8); 9] = [
    ("Line ID", 23),
    ("Scene", 26),
    ("Speaker", 21),
    ("Listener", 21),
    ("Text", 46),
    ("New text", 46),
    ("Direction", 32),
    ("New direction", 32),
    ("Review key", 26),
];
pub(super) const MAX_ROWS: usize = 20_000;
const LIMIT: usize = 16 * 1024 * 1024;
const BAD: &str = "Expected a dialogue review workbook from this project";
const BAD_PICK: &str = "Select only available cells and confirm each conflict";

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Export {
    id: String,
    revision: i64,
    line_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Return {
    id: String,
    revision: i64,
    data: String,
    #[serde(default)]
    cells: Vec<String>,
    #[serde(default)]
    overrides: Vec<String>,
}

pub(super) fn lines<'a>(
    project: &'a Project,
    headings: &mut HashMap<&'a str, usize>,
) -> HashMap<&'a str, Context<'a>> {
    let mut lines = HashMap::new();
    for scene in project.scenes.iter().filter(|s| !s.omitted) {
        for ctx in review_copy::contexts(scene, headings) {
            let b = &scene.blocks[ctx.index];
            if b.kind == Kind::Dialogue {
                lines.insert(b.id.as_str(), ctx);
            }
        }
    }
    lines
}

type Cast = HashMap<String, String>;
pub(super) fn cast(project: &Project) -> Cast {
    project
        .characters
        .iter()
        .map(|c| (c.id.clone(), c.name.clone()))
        .collect()
}
fn direction(b: &Block) -> &str {
    b.meta
        .as_ref()
        .and_then(|m| m.direction.as_deref())
        .unwrap_or_default()
}
pub(super) struct Reference<'a> {
    ctx: Context<'a>,
    speaker: &'a str,
    listener: &'a str,
}
impl<'a> Reference<'a> {
    pub(super) fn new(ctx: Context<'a>, cast: &'a Cast) -> Self {
        let b = &ctx.scene.blocks[ctx.index];
        let lookup = |id: &str| cast.get(id).map_or("", String::as_str);
        Self {
            ctx,
            speaker: lookup(&b.speaker),
            listener: lookup(
                b.meta
                    .as_ref()
                    .and_then(|m| m.listener.as_deref())
                    .unwrap_or_default(),
            ),
        }
    }
    fn block(&self) -> &Block {
        &self.ctx.scene.blocks[self.ctx.index]
    }
    pub(super) fn values(&self) -> [&str; 6] {
        let b = self.block();
        [
            &b.id,
            &self.ctx.scene.title,
            self.speaker,
            self.listener,
            &b.text,
            direction(b),
        ]
    }
}

// A key checks accidental mixing of files, snapshots and row IDs.
// Authorization always comes from the current workspace and project.
pub(super) struct Batch {
    revision: i64,
    count: usize,
    prefix: String,
}
impl Batch {
    pub(super) fn new(revision: i64, ids: &[String]) -> Self {
        let mut sha = Sha256::new();
        for id in ids {
            sha.update(id.as_bytes());
            sha.update([0]);
        }
        let group = review_copy::hex(&sha.finalize());
        let prefix = format!("P1.{revision}.{}.{}", ids.len(), &group[..20]);
        Self {
            revision,
            count: ids.len(),
            prefix,
        }
    }
    fn parse(key: &str) -> Result<Self> {
        let (prefix, _) = key.rsplit_once('.').ok_or(Invalid(BAD))?;
        let mut words = prefix.split('.');
        if words.next() != Some("P1") || prefix.len() > 56 {
            return Err(Invalid(BAD));
        }
        let revision = words
            .next()
            .and_then(|v| v.parse::<i64>().ok())
            .filter(|v| *v > 0)
            .ok_or(Invalid(BAD))?;
        let count = words
            .next()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|v| (1..=MAX_ROWS).contains(v))
            .ok_or(Invalid(BAD))?;
        let group = words.next().ok_or(Invalid(BAD))?;
        if words.next().is_some()
            || group.len() != 20
            || !group.bytes().all(|c| c.is_ascii_hexdigit())
        {
            return Err(Invalid(BAD));
        }
        Ok(Self {
            revision,
            count,
            prefix: prefix.into(),
        })
    }
    pub(super) fn key(&self, project: &Project, line: &Reference) -> String {
        let mut sha = Sha256::new();
        sha.update(project.updated_at.to_be_bytes());
        for text in [self.prefix.as_str(), &project.id, &line.ctx.scene.id]
            .into_iter()
            .chain(line.values())
        {
            sha.update((text.len() as u64).to_be_bytes());
            sha.update(text.as_bytes());
        }
        let digest = review_copy::hex(&sha.finalize());
        format!("{}.{}", self.prefix, &digest[..32])
    }
}

#[derive(Copy, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Field {
    Text,
    Direction,
}
impl Field {
    fn value(self, block: &Block) -> &str {
        match self {
            Self::Text => &block.text,
            Self::Direction => direction(block),
        }
    }
    fn column(self) -> usize {
        match self {
            Self::Text => 5,
            Self::Direction => 7,
        }
    }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Cell {
    line_id: String,
    address: String,
    field: Field,
    #[serde(skip_serializing_if = "Option::is_none")]
    invalid: Option<&'static str>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Edit {
    id: String,
    scene_id: String,
    position: usize,
    speaker: String,
    kind: Kind,
    cell: Cell,
    original: String,
    proposed: Option<String>,
    state: State,
    context: Changes,
    recheck: bool,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Stats {
    total: usize,
    returned: usize,
    hidden: usize,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Preview {
    original_revision: i64,
    unchanged: usize,
    workbook: Stats,
    scenes: Vec<(String, String)>,
    speakers: Vec<(String, String)>,
    rows: Vec<Edit>,
}

fn at(row: &Row, index: usize) -> Option<&str> {
    row.cells.get(index).map_or(Some(""), |c| c.as_deref())
}
fn read(data: &str) -> Result<(Batch, Grid)> {
    if data.len() > MAX_BYTES.div_ceil(3) * 4 {
        return Err(Invalid(BAD));
    }
    let bytes = STANDARD.decode(data).map_err(|_| Invalid(BAD))?;
    if bytes.len() > MAX_BYTES {
        return Err(Invalid(BAD));
    }
    let grid = xlsx::review(&bytes)?;
    let header = grid.rows.first().ok_or(Invalid(BAD))?;
    if header.n != 1
        || grid.width != COLUMNS.len()
        || COLUMNS
            .iter()
            .enumerate()
            .any(|(i, c)| at(header, i) != Some(c.0))
    {
        return Err(Invalid(BAD));
    }
    let key = grid
        .rows
        .get(1)
        .and_then(|r| at(r, 8))
        .ok_or(Invalid(BAD))?;
    let batch = Batch::parse(key)?;
    if grid.rows.len() - 1 > batch.count {
        return Err(Invalid(BAD));
    }
    Ok((batch, grid))
}

// Validate reference columns even when a reviewer typed into the wrong cell.
// A changed reference is visible in the report but never a proposed replacement.
fn reference_error(row: &Row, line: &Reference) -> Option<usize> {
    [0, 1, 2, 3, 4, 6]
        .into_iter()
        .zip(line.values())
        .find_map(|(i, value)| {
            (!at(row, i).is_some_and(|s| normalize(s) == normalize(value))).then_some(i)
        })
}

fn cell_edit(row: &Row, line: &Reference, field: Field, bad_column: Option<usize>) -> Option<Edit> {
    let b = line.block();
    let col = field.column();
    let original = normalize(match bad_column {
        Some(1) => &line.ctx.scene.title,
        Some(2) => line.speaker,
        Some(3) => line.listener,
        Some(6) => direction(b),
        _ => field.value(b),
    });
    let proposed = at(row, bad_column.unwrap_or(col)).map(normalize);
    let empty = proposed
        .as_ref()
        .is_some_and(|s| s.is_empty() || s == &original);
    if empty && bad_column.is_none() {
        return None;
    }
    let problem = if bad_column.is_some() {
        Some("reference")
    } else if let Some(value) = &proposed {
        if value.trim().is_empty()
            || value
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            || (field == Field::Direction && value.len() > 16_384)
            || value.encode_utf16().count() > 32767
        {
            Some("invalid")
        } else {
            None
        }
    } else {
        Some("literal")
    };
    let address = format!(
        "{}{}",
        char::from(b'A' + bad_column.unwrap_or(col) as u8),
        row.n
    );
    Some(Edit {
        id: format!("{}:{}", b.id, bad_column.unwrap_or(col)),
        position: row.n,
        scene_id: line.ctx.scene.id.clone(),
        speaker: b.speaker.clone(),
        kind: b.kind,
        cell: Cell {
            line_id: b.id.clone(),
            address,
            field,
            invalid: problem,
        },
        original,
        proposed: if empty { None } else { proposed },
        state: State::Unsupported,
        context: vec![],
        recheck: false,
    })
}
impl Edit {
    fn compare(
        &mut self,
        old: Context,
        current: Option<Context>,
        previous: &Cast,
        active: &Cast,
        budget: &mut Budget,
    ) -> Result<()> {
        if self.cell.invalid.is_some() {
            return Ok(());
        }
        let Some(new) = current else {
            self.state = State::Gone;
            return Ok(());
        };
        let now = &new.scene.blocks[new.index];
        let value = normalize(self.cell.field.value(now));
        if Some(&value) == self.proposed.as_ref() {
            self.state = State::Already;
            return Ok(());
        }
        let before = &old.scene.blocks[old.index];
        let mut ctx = review_copy::changes(old, new, previous, active, budget)?;
        if self.cell.field == Field::Direction {
            ctx.retain(|(field, _, _)| *field != "direction");
            if normalize(&before.text) != normalize(&now.text) {
                ctx.push(("text", before.text.clone(), now.text.clone()));
            }
        }
        self.state = if !ctx.is_empty() {
            State::Context
        } else if value != self.original {
            State::Conflict
        } else {
            State::Ready
        };
        self.recheck = review_copy::approvals(new.scene, new.index);
        self.context = ctx;
        Ok(())
    }
}

fn preview(base: &Project, head: &Project, batch: Batch, grid: Grid) -> Result<Preview> {
    let mut headings = HashMap::new();
    let original = lines(base, &mut headings);
    let live = lines(head, &mut headings);
    let (previous, active) = (cast(base), cast(head));
    let mut seen = HashSet::new();
    let mut scenes = HashSet::new();
    let mut speakers = HashSet::new();
    let mut result = Preview {
        original_revision: base.revision,
        unchanged: 0,
        workbook: Stats {
            total: batch.count,
            returned: grid.rows.len() - 1,
            hidden: grid.hidden_rows,
        },
        scenes: vec![],
        speakers: vec![],
        rows: vec![],
    };
    let mut budget = Budget(LIMIT);
    for row in grid.rows.iter().skip(1) {
        let id = at(row, 0).ok_or(Invalid(BAD))?;
        let &old = original.get(id).ok_or(Invalid(BAD))?;
        let line = Reference::new(old, &previous);
        if !seen.insert(id) || at(row, 8) != Some(&batch.key(base, &line)) {
            return Err(Invalid(BAD));
        }
        let bad = reference_error(row, &line);
        let count = result.rows.len();
        for field in [Field::Text, Field::Direction] {
            // One diagnostic identifies a damaged source row, including when both
            // proposal cells are blank. None of its proposals can be selected.
            if bad.is_some() && field == Field::Direction {
                break;
            }
            let Some(mut edit) = cell_edit(row, &line, field, bad) else {
                continue;
            };
            edit.compare(old, live.get(id).copied(), &previous, &active, &mut budget)?;
            if scenes.insert(old.scene.id.as_str()) {
                result
                    .scenes
                    .push((old.scene.id.clone(), old.scene.title.clone()));
            }
            if speakers.insert(edit.speaker.clone()) && !line.speaker.is_empty() {
                result
                    .speakers
                    .push((edit.speaker.clone(), line.speaker.to_string()));
            }
            result.rows.push(edit);
        }
        if count == result.rows.len() {
            result.unchanged += 1
        }
    }
    serde_json::to_writer(Budget(LIMIT), &result)
        .map_err(|_| Invalid("Review exceeds preview limit"))?;
    Ok(result)
}

#[derive(Default)]
struct Replacements {
    words: HashMap<String, String>,
    directions: HashMap<String, String>,
}

fn select(edits: Vec<Edit>, picks: Vec<String>, overrides: Vec<String>) -> Result<Replacements> {
    let mut chosen = picks.iter().collect::<HashSet<_>>();
    let mut confirmed = overrides.iter().collect::<HashSet<_>>();
    if chosen.is_empty() || chosen.len() != picks.len() || confirmed.len() != overrides.len() {
        return Err(Invalid(BAD_PICK));
    }
    let mut words = HashMap::new();
    let mut directions = HashMap::new();
    for edit in edits {
        if !chosen.remove(&edit.id) {
            continue;
        }
        match edit.state {
            State::Ready => {}
            State::Context | State::Conflict if confirmed.remove(&edit.id) => {}
            _ => return Err(Invalid(BAD_PICK)),
        }
        let changes = if edit.cell.field == Field::Text {
            &mut words
        } else {
            &mut directions
        };
        changes.insert(edit.cell.line_id, edit.proposed.ok_or(Invalid(BAD_PICK))?);
    }
    if !chosen.is_empty() || !confirmed.is_empty() {
        return Err(Invalid(BAD_PICK));
    }
    Ok(Replacements { words, directions })
}

impl Replacements {
    fn apply(&mut self, scene: &mut Scene) {
        let Self { words, directions } = self;
        for block in &mut scene.blocks {
            let text = words.remove(&block.id);
            let note = directions.remove(&block.id);
            if text.is_none() && note.is_none() {
                continue;
            }
            if let Some(text) = text {
                block.emphasis = emphasis::remap(&block.emphasis, &block.text, &text);
                block.text = text;
            }
            if let Some(note) = note {
                block.meta.get_or_insert_default().direction = Some(note)
            }
            approvals::invalidate_words(block, scene.status);
        }
    }
    fn finish(self) -> Result<()> {
        if self.words.is_empty() && self.directions.is_empty() {
            Ok(())
        } else {
            Err(Invalid(BAD_PICK))
        }
    }
}

// This view is used only for comparison and export. Keep the whole chain
// of delivery cues before each requested line and the approval states, but
// never retain unrelated text, scene notes, recording data or translations.
fn projection(mut scene: Scene, wanted: &HashSet<&str>) -> Option<Scene> {
    if scene.omitted {
        return None;
    }
    let mut keep_cues = false;
    let mut blocks: Vec<_> = scene
        .blocks
        .into_iter()
        .rev()
        .filter_map(|mut b| {
            keep_cues =
                wanted.contains(b.id.as_str()) || keep_cues && b.kind == Kind::Parenthetical;
            if !keep_cues {
                return None;
            }
            b.emphasis = vec![];
            b.timing = None;
            if let Some(meta) = b.meta.as_mut() {
                meta.assignee = None;
                meta.tags = None;
                meta.values = None;
                if let Some(translations) = meta.translations.as_mut() {
                    translations.retain(|_, t| t.status == Status::Final);
                    for t in translations.values_mut() {
                        t.text = String::new();
                    }
                }
            }
            Some(b)
        })
        .collect();
    if blocks.is_empty() {
        return None;
    }
    blocks.reverse();
    scene.blocks = blocks;
    scene.shots = vec![];
    scene.choices = vec![];
    scene.notes = String::new();
    scene.synopsis = String::new();
    scene.asset_ids = None;
    scene.storyline_ids = None;
    scene.cast_ids = None;
    Some(scene)
}

// Full callers already have the manuscript in memory. Paged clients only
// need the current wording of rows actually present in the comparison.
fn live_rows(head: &Project, report: &Preview) -> Result<Vec<Value>> {
    let ids: HashSet<_> = report
        .rows
        .iter()
        .map(|r| r.cell.line_id.as_str())
        .collect();
    let names = cast(head);
    let mut budget = Budget(LIMIT);
    let mut current = vec![];
    for scene in &head.scenes {
        for b in &scene.blocks {
            if ids.contains(b.id.as_str()) {
                let row = json!({"scene":{"id":scene.id,"title":scene.title},
                    "name":names.get(&b.speaker).map_or("",String::as_str),
                    "block":{"id":b.id,"speaker":b.speaker,"kind":b.kind,"text":b.text,"meta":{"direction":direction(b)}}});
                serde_json::to_writer(&mut budget, &row)
                    .map_err(|_| Invalid("Review exceeds preview limit"))?;
                current.push(row);
            }
        }
    }
    Ok(current)
}

impl Store {
    pub(crate) fn review_workbook(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if action == "workbookExport" {
            let req: Export = parse(payload)?;
            if req.line_ids.is_empty() || req.line_ids.len() > MAX_ROWS {
                return Err(Invalid("Select distinct, active dialogue lines"));
            }
            let wanted = req.line_ids.iter().map(String::as_str).collect();
            let (head, _) = self.workbook_source(
                &req.id,
                req.revision,
                req.revision,
                &req.line_ids,
                |scene| projection(scene, &wanted),
            )?;
            return review_write::export(&head, &req.line_ids).map(Value::String);
        }
        let req: Return = parse(payload)?;
        if req.cells.len() > 2 * MAX_ROWS
            || req.overrides.len() > req.cells.len()
            || (action == "workbookPreview" && !req.cells.is_empty())
        {
            return Err(Invalid(BAD_PICK));
        }
        let (batch, grid) = read(&req.data)?;
        let ids = grid
            .rows
            .iter()
            .skip(1)
            .map(|row| at(row, 0).map(str::to_owned).ok_or(Invalid(BAD)))
            .collect::<Result<Vec<_>>>()?;
        let wanted = ids.iter().map(String::as_str).collect();
        let source = |revision| {
            self.workbook_source(&req.id, req.revision, revision, &ids, |scene| {
                projection(scene, &wanted)
            })
        };
        let (mut head, paged) = source(req.revision)?;
        if action != "workbookPreview" && (action == "applyScriptWorkbook") != paged {
            return Err(Conflict);
        }
        let report = if batch.revision == head.revision {
            preview(&head, &head, batch, grid)?
        } else {
            let (base, _) = source(batch.revision).map_err(|_| Invalid(BAD))?;
            preview(&base, &head, batch, grid)?
        };
        if action == "workbookPreview" {
            let mut output = serde_json::to_value(&report).map_err(|_| Invalid(BAD))?;
            if paged {
                output["live"] = Value::Array(live_rows(&head, &report)?);
                serde_json::to_writer(Budget(LIMIT), &output)
                    .map_err(|_| Invalid("Review exceeds preview limit"))?;
            }
            return Ok(output);
        }
        let mut changes = select(report.rows, req.cells, req.overrides)?;
        if paged {
            // Fetch fresh, complete scene records for only the accepted IDs.
            // A partial comparison must never become a manuscript revision.
            drop(head);
            let targets = changes
                .words
                .keys()
                .chain(changes.directions.keys())
                .cloned()
                .collect::<Vec<_>>();
            let mut scenes = vec![];
            self.visit_line_scenes(&req.id, req.revision, targets.iter(), |_, mut scene, _| {
                changes.apply(&mut scene);
                scenes.push(scene);
                Ok(())
            })?;
            changes.finish()?;
            return self.save_paged_wording(&req.id, req.revision, scenes, caller);
        }
        for scene in &mut head.scenes {
            changes.apply(scene);
        }
        changes.finish()?;
        head.validate()?;
        self.write(head, Commit::Save, caller)
    }
}
