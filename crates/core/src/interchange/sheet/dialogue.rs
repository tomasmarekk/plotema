//! Paste a tab-separated range into an explicit set of dialogue lines.
//! Match against the saved revision again at commit time, never against a
//! new sort order or a set of client-supplied "before" values.
use super::{record, review::MAX_ROWS};
use crate::{
    Budget, Caller, Commit,
    Error::{Conflict, Invalid},
    Result, Store, emphasis,
    merge::approvals,
    model::{Block, Kind, Project, Status, Translation, Voice, check_locale, valid_id},
    parse,
    review_copy::normalize,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const BAD: &str = "Invalid dialogue paste";
const LIMIT: usize = 4 * 1024 * 1024;

#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
enum Field {
    Id,
    Text,
    Direction,
    Translation,
    Tags,
    Assignee,
    Ignore,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    revision: i64,
    line_ids: Vec<String>,
    columns: Vec<Field>,
    ordered: bool,
    header: bool,
    locale: String,
    text: String,
    #[serde(default)]
    picks: Vec<String>,
    view: Option<View>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct View {
    query: String,
    omitted: bool,
    line_filter: Option<Value>,
    production: Option<Value>,
}

#[derive(Serialize)]
struct Context {
    speaker: String,
    scene: String,
    text: String,
}

#[derive(Serialize)]
struct Change {
    field: Field,
    before: String,
    after: String,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Row {
    row: usize,
    line_id: String,
    changes: Vec<Change>,
    pickup: bool,
    review: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<Context>,
}
#[derive(Serialize, Default)]
struct Report {
    rows: Vec<Row>,
    unchanged: usize,
    blanks: usize,
}

#[derive(Serialize)]
struct Issue {
    row: usize,
    code: &'static str,
}

fn translation_key<'a>(block: &'a Block, locale: &'a str) -> &'a str {
    block
        .meta
        .as_ref()
        .and_then(|m| m.translations.as_ref())
        .and_then(|map| map.keys().find(|k| k.eq_ignore_ascii_case(locale)))
        .map_or(locale, String::as_str)
}

impl Field {
    fn before(self, b: &Block, locale: &str) -> String {
        let m = b.meta.as_ref();
        normalize(match self {
            Self::Text => &b.text,
            Self::Direction => m.and_then(|m| m.direction.as_deref()).unwrap_or_default(),
            Self::Tags => m.and_then(|m| m.tags.as_deref()).unwrap_or_default(),
            Self::Assignee => m.and_then(|m| m.assignee.as_deref()).unwrap_or_default(),
            Self::Translation => m
                .and_then(|m| m.translations.as_ref())
                .and_then(|map| map.get(translation_key(b, locale)))
                .map_or("", |t| &t.text),
            Self::Ignore | Self::Id => unreachable!(),
        })
    }

    fn accepts(self, text: &str) -> bool {
        let max = match self {
            Self::Tags => 4096,
            Self::Assignee => 512,
            Self::Direction => 16_384,
            _ => 65_536,
        };
        text.len() <= max
            && !text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
    }
}

fn lines(project: &Project) -> HashMap<&str, (&Block, Status)> {
    project
        .scenes
        .iter()
        .filter(|s| !s.omitted)
        .flat_map(|s| {
            s.blocks
                .iter()
                .filter(|b| b.kind == Kind::Dialogue)
                .map(move |b| (b.id.as_str(), (b, s.status)))
        })
        .collect()
}

fn read_range(req: &Request) -> std::result::Result<Report, Issue> {
    let bad = |row, code| Issue { row, code };
    let mut fields = HashSet::new();
    if req.line_ids.len() > MAX_ROWS || req.text.len() > LIMIT || req.columns.len() > 12 {
        return Err(bad(0, "limit"));
    }
    let unrestricted = req.view.is_some() && req.line_ids.is_empty() && !req.ordered;
    if (!unrestricted && req.line_ids.is_empty())
        || req
            .columns
            .iter()
            .any(|&f| f != Field::Ignore && !fields.insert(f))
        || fields.contains(&Field::Id) == req.ordered
        || fields.len() <= usize::from(!req.ordered)
        || fields.contains(&Field::Translation) == req.locale.is_empty()
        || (!req.locale.is_empty() && check_locale(&req.locale).is_err())
    {
        return Err(bad(0, "setup"));
    }
    let mut scope = HashSet::new();
    for id in &req.line_ids {
        if !scope.insert(id.as_str()) || valid_id(id).is_err() {
            return Err(bad(0, "scope"));
        }
    }
    let mut seen = HashSet::new();
    let id_col = req.columns.iter().position(|f| *f == Field::Id);
    let mut input = req.text.strip_prefix('\u{feff}').unwrap_or(&req.text);
    let mut report = Report::default();
    let mut n = 0;
    while !input.is_empty() {
        n += 1;
        if n > MAX_ROWS + usize::from(req.header) {
            return Err(bad(n, "limit"));
        }
        let cells = record(&mut input, '\t').map_err(|_| bad(n, "quotes"))?;
        let header = req.header && n == 1;
        let blank = cells
            .iter()
            .all(|c| c.as_deref().is_none_or(|s| s.trim().is_empty()));
        if cells.len() != req.columns.len() && (!blank || header) {
            return Err(bad(n, "width"));
        }
        if header {
            continue;
        }
        let offset = n - usize::from(req.header) - 1;
        if req.ordered && offset >= req.line_ids.len() {
            return Err(bad(n, "count"));
        }
        // Even a completely blank row occupies one position in ordered mode.
        if blank {
            report.blanks += 1;
            continue;
        }
        let id = if let Some(col) = id_col {
            cells[col].as_deref().unwrap_or_default()
        } else {
            &req.line_ids[offset]
        };
        if (!unrestricted && !scope.contains(id)) || valid_id(id).is_err() {
            return Err(bad(n, "unknown"));
        }
        if !seen.insert(id.to_owned()) {
            return Err(bad(n, "duplicate"));
        }
        let mut changes = vec![];
        for (&field, raw) in req.columns.iter().zip(&cells) {
            if matches!(field, Field::Id | Field::Ignore) {
                continue;
            }
            let after = normalize(raw.as_deref().unwrap_or_default());
            if after.trim().is_empty() {
                continue;
            }
            if !field.accepts(&after) {
                return Err(bad(n, "value"));
            }
            changes.push(Change {
                field,
                before: String::new(),
                after,
            });
        }
        report.rows.push(Row {
            row: n,
            line_id: id.to_owned(),
            changes,
            pickup: false,
            review: false,
            context: None,
        });
    }
    if n <= usize::from(req.header)
        || (req.ordered && n - usize::from(req.header) != req.line_ids.len())
    {
        return Err(bad(n, "count"));
    }
    Ok(report)
}

impl Row {
    fn compare(&mut self, block: &Block, status: Status, locale: &str, preview: bool) -> bool {
        let mut source = false;
        let mut translated = false;
        self.changes.retain_mut(|change| {
            let before = change.field.before(block, locale);
            if before == change.after {
                return false;
            }
            // An apply request can address very large originals. Only retain
            // source text in the byte-bounded review, never across an apply.
            if preview {
                change.before = before;
            }
            source |= matches!(change.field, Field::Text | Field::Direction);
            translated |= change.field == Field::Translation;
            true
        });
        let meta = block.meta.as_ref();
        self.pickup = (source && block.recorded_tracks() > 0)
            || (translated && block.recording_voice(locale) == Some(Voice::Recorded));
        self.review = source
            && (matches!(meta.and_then(|m| m.status).unwrap_or(status), Status::Final)
                || meta
                    .and_then(|m| m.translations.as_ref())
                    .is_some_and(|map| map.values().any(|t| matches!(t.status, Status::Final))));
        !self.changes.is_empty()
    }

    fn update(&self, block: &mut Block, status: Status, locale: &str) -> Result<()> {
        let mut source = false;
        for change in &self.changes {
            let field = change.field;
            let after = change.after.clone();
            source |= matches!(field, Field::Text | Field::Direction);
            match field {
                Field::Text => {
                    block.emphasis = emphasis::remap(&block.emphasis, &block.text, &after);
                    block.text = after;
                }
                Field::Direction => block.meta.get_or_insert_default().direction = Some(after),
                Field::Tags => block.meta.get_or_insert_default().tags = Some(after),
                Field::Assignee => block.meta.get_or_insert_default().assignee = Some(after),
                Field::Translation => {
                    let key = translation_key(block, locale).to_owned();
                    let meta = block.meta.get_or_insert_default();
                    meta.review_track(locale);
                    meta.translations.get_or_insert_default().insert(
                        key,
                        Translation {
                            text: after,
                            status: Status::Draft,
                        },
                    );
                }
                Field::Ignore | Field::Id => return Err(Invalid(BAD)),
            }
        }
        if source {
            approvals::invalidate_words(block, status);
        }
        Ok(())
    }
}

fn issue(dry: bool, issue: Issue) -> Result<Value> {
    if dry {
        Ok(json!({"issue":issue}))
    } else {
        Err(Invalid(BAD))
    }
}

fn preview(mut report: Report) -> Result<Value> {
    let count = report.rows.len();
    report.rows.retain(|row| !row.changes.is_empty());
    report.unchanged = count - report.rows.len();
    serde_json::to_writer(Budget(16 * 1024 * 1024), &report).map_err(|_| Invalid(BAD))?;
    serde_json::to_value(report).map_err(|_| Invalid(BAD))
}

impl Store {
    pub(crate) fn paste_dialogue(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let mut req: Request = parse(payload)?;
        let dry = matches!(action, "gridPastePreview" | "previewScriptPaste");
        let paged = matches!(action, "previewScriptPaste" | "applyScriptPaste");
        let picks = req.picks.iter().map(String::as_str).collect::<HashSet<_>>();
        if req.view.is_some() != paged
            || picks.len() > MAX_ROWS
            || picks.len() != req.picks.len()
            || picks.is_empty() != dry
        {
            return Err(Invalid(BAD));
        }
        let mut report = match read_range(&req) {
            Ok(report) => report,
            Err(error) => return issue(dry, error),
        };
        if let Some(view) = req.view.take() {
            return self.paste_paged(&req, view, report, picks, caller);
        }
        let mut head = self.snapshot(&req.id, None, true)?;
        if head.revision != req.revision {
            return Err(Conflict);
        }
        let live = lines(&head);
        if req
            .line_ids
            .iter()
            .any(|id| !live.contains_key(id.as_str()))
        {
            return issue(
                dry,
                Issue {
                    row: 0,
                    code: "scope",
                },
            );
        }
        for row in &mut report.rows {
            let (block, status) = live[row.line_id.as_str()];
            row.compare(block, status, &req.locale, dry);
        }
        if dry {
            return preview(report);
        }
        let mut selected = report
            .rows
            .into_iter()
            .filter(|r| !r.changes.is_empty() && picks.contains(r.line_id.as_str()))
            .map(|r| (r.line_id.clone(), r))
            .collect::<HashMap<_, _>>();
        if selected.len() != picks.len() {
            return Err(Invalid(BAD));
        }
        for scene in &mut head.scenes {
            for block in &mut scene.blocks {
                if let Some(row) = selected.remove(&block.id) {
                    row.update(block, scene.status, &req.locale)?;
                }
            }
        }
        head.validate()?;
        self.write(head, Commit::Save, caller)
    }

    // Recheck the live grid filter at both preview and commit. A keyed
    // paste with no selection can target a handful of IDs in a huge view.
    // The browser never has to materialize every ID or every source line.
    fn paste_paged(
        &self,
        req: &Request,
        view: View,
        mut report: Report,
        mut picks: HashSet<&str>,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let dry = picks.is_empty();
        let incoming = report
            .rows
            .iter()
            .map(|r| r.line_id.clone())
            .collect::<Vec<_>>();
        let scope = if req.line_ids.is_empty() {
            &incoming
        } else {
            &req.line_ids
        };
        let filter = view.line_filter.unwrap_or_else(|| json!({}));
        if !req.locale.is_empty()
            && !filter["locale"]
                .as_str()
                .is_some_and(|tag| tag.eq_ignore_ascii_case(&req.locale))
        {
            return issue(
                dry,
                Issue {
                    row: 0,
                    code: "setup",
                },
            );
        }
        let checked = self.script_dialogue(json!({
            "id":req.id, "revision":req.revision, "query":view.query, "omitted":view.omitted,
            "lineFilter":filter,"production":view.production, "pasteScope":scope
        }))?;
        let ids = checked["lineIds"].as_array().ok_or(Invalid(BAD))?;
        if ids.len() != scope.len()
            || (req.ordered && !ids.iter().zip(scope).all(|(id, expected)| id == expected))
        {
            let allowed = ids.iter().filter_map(Value::as_str).collect::<HashSet<_>>();
            let row = report
                .rows
                .iter()
                .find(|r| !allowed.contains(r.line_id.as_str()));
            return issue(
                dry,
                Issue {
                    row: row.map_or(0, |r| r.row),
                    code: if row.is_some() { "unknown" } else { "scope" },
                },
            );
        }

        // Match in manuscript order, keep the preview in clipboard order.
        // Bound both the expanded preview and the retained scene batch.
        let mut pending = incoming
            .iter()
            .enumerate()
            .map(|(i, id)| (id.as_str(), i))
            .collect::<HashMap<_, _>>();
        let mut scenes = Vec::new();
        let mut bytes = 0;
        let mut budget = Budget(16 * 1024 * 1024);
        let mut limited = false;
        let mut names = None;
        self.visit_line_scenes(
            &req.id,
            req.revision,
            incoming.iter(),
            |_, mut scene, project| {
                if limited {
                    return Ok(());
                }
                let mut changed = false;
                for block in &mut scene.blocks {
                    let Some(index) = pending.remove(block.id.as_str()) else {
                        continue;
                    };
                    if scene.omitted || block.kind != Kind::Dialogue {
                        return Err(Invalid(BAD));
                    }
                    if !dry && !picks.contains(block.id.as_str()) {
                        continue;
                    }
                    let row = &mut report.rows[index];
                    if !row.compare(block, scene.status, &req.locale, dry) {
                        continue;
                    }
                    if dry {
                        let cast = names.get_or_insert_with(|| {
                            project
                                .characters
                                .iter()
                                .map(|c| (c.id.clone(), c.name.clone()))
                                .collect::<HashMap<_, _>>()
                        });
                        row.context = Some(Context {
                            speaker: cast.get(&block.speaker).cloned().unwrap_or_default(),
                            scene: scene.title.clone(),
                            text: if row.changes.iter().any(|c| c.field == Field::Text) {
                                String::new()
                            } else {
                                block.text.clone()
                            },
                        });
                        if serde_json::to_writer(&mut budget, &row).is_err() {
                            limited = true;
                            break;
                        }
                    } else {
                        picks.remove(block.id.as_str());
                    }
                    row.update(block, scene.status, &req.locale)?;
                    changed = true;
                }
                if changed && !limited {
                    self.check_scene_writer(&req.id, &scene.id, caller)?;
                    limited = !Self::fits_dialogue_change(&scene, &mut bytes)?;
                    if !dry && !limited {
                        scenes.push(scene);
                    }
                }
                Ok(())
            },
        )?;
        if limited {
            return issue(
                dry,
                Issue {
                    row: 0,
                    code: "sceneLimit",
                },
            );
        }
        if !pending.is_empty() || !picks.is_empty() {
            return Err(Invalid(BAD));
        }
        if dry {
            return preview(report);
        }
        self.save_paged_wording(&req.id, req.revision, scenes, caller)
    }
}
