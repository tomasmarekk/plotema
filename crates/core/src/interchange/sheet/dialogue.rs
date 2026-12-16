//! Paste a tab-separated range into an explicit set of dialogue lines.
//! Match against the saved revision again at commit time, never against a
//! new sort order or a set of client-supplied "before" values.
use super::{record, review::MAX_ROWS};
use crate::{
    Budget, Caller, Commit,
    Error::{Conflict, Invalid},
    Result, Store, emphasis,
    merge::approvals,
    model::{Block, Kind, Project, Status, Translation, Voice, check_locale},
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

fn preview(project: &Project, req: &Request) -> std::result::Result<Report, Issue> {
    let bad = |row, code| Issue { row, code };
    let mut fields = HashSet::new();
    if req.line_ids.len() > MAX_ROWS || req.text.len() > LIMIT || req.columns.len() > 12 {
        return Err(bad(0, "limit"));
    }
    if req.line_ids.is_empty()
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
    let live = lines(project);
    let mut scope = HashSet::new();
    for id in &req.line_ids {
        if !scope.insert(id.as_str()) || !live.contains_key(id.as_str()) {
            return Err(bad(0, "scope"));
        }
    }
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
        if !scope.remove(id) {
            let code = if req.line_ids.iter().any(|s| s == id) {
                "duplicate"
            } else {
                "unknown"
            };
            return Err(bad(n, code));
        }
        let (block, status) = live[id];
        let mut changes = vec![];
        let mut source = false;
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
            let before = field.before(block, &req.locale);
            if before != after {
                source |= matches!(field, Field::Text | Field::Direction);
                changes.push(Change {
                    field,
                    before,
                    after,
                })
            }
        }
        if changes.is_empty() {
            report.unchanged += 1;
            continue;
        }
        let meta = block.meta.as_ref();
        let pickup = source && matches!(meta.and_then(|m| m.voice), Some(Voice::Recorded));
        let review = source
            && (matches!(meta.and_then(|m| m.status).unwrap_or(status), Status::Final)
                || meta
                    .and_then(|m| m.translations.as_ref())
                    .is_some_and(|map| map.values().any(|t| matches!(t.status, Status::Final))));
        report.rows.push(Row {
            row: n,
            line_id: id.to_owned(),
            changes,
            pickup,
            review,
        });
    }
    if n <= usize::from(req.header)
        || (req.ordered && n - usize::from(req.header) != req.line_ids.len())
    {
        return Err(bad(n, "count"));
    }
    Ok(report)
}

fn apply(project: &mut Project, report: Report, req: &Request) -> Result<()> {
    let picks = req.picks.iter().collect::<HashSet<_>>();
    if picks.is_empty() || picks.len() != req.picks.len() {
        return Err(Invalid(BAD));
    }
    let mut selected = report
        .rows
        .into_iter()
        .filter(|r| picks.contains(&r.line_id))
        .map(|r| (r.line_id, r.changes))
        .collect::<HashMap<_, _>>();
    if selected.len() != picks.len() {
        return Err(Invalid(BAD));
    }
    for scene in &mut project.scenes {
        for block in &mut scene.blocks {
            let Some(changes) = selected.remove(&block.id) else {
                continue;
            };
            let mut source = false;
            for Change { field, after, .. } in changes {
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
                        let key = translation_key(block, &req.locale).to_owned();
                        block
                            .meta
                            .get_or_insert_default()
                            .translations
                            .get_or_insert_default()
                            .insert(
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
                approvals::invalidate_words(block, scene.status);
            }
        }
    }
    project.validate()
}

impl Store {
    pub(crate) fn paste_dialogue(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let req: Request = parse(payload)?;
        let dry = action == "gridPastePreview";
        if req.picks.len() > MAX_ROWS || (dry && !req.picks.is_empty()) {
            return Err(Invalid(BAD));
        }
        let mut head = self.snapshot(&req.id, None, true)?;
        if head.revision != req.revision {
            return Err(Conflict);
        }
        let report = match preview(&head, &req) {
            Ok(report) => report,
            Err(issue) if dry => return Ok(json!({"issue":issue})),
            Err(_) => return Err(Invalid(BAD)),
        };
        if dry {
            serde_json::to_writer(Budget(16 * 1024 * 1024), &report).map_err(|_| Invalid(BAD))?;
            return serde_json::to_value(report).map_err(|_| Invalid(BAD));
        }
        apply(&mut head, report, &req)?;
        self.write(head, Commit::Save, caller)
    }
}
