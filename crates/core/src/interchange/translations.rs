//! Source text and identity columns are evidence for review,
//! never instructions to update another part of the project.
use super::{CSV_HEADER, TRANSLATION_HEADER, cast, csv_guard, direction, translation};
use crate::{Error::Invalid, Result, model::*};
use serde::Serialize;
use serde_json::Value;
use std::collections::{HashMap, HashSet};

// Plotema CSV allows commas and line breaks inside quotes. Reject broken
// quoting instead of silently consuming subsequent records as dialogue.
fn record(input: &mut &str, width: usize) -> Result<Vec<String>> {
    let mut fields = Vec::with_capacity(width);
    loop {
        if fields.len() == width {
            return Err(Invalid("Too many CSV fields"));
        }
        let mut field = String::new();
        if let Some(mut tail) = input.strip_prefix('"') {
            loop {
                let (part, rest) = tail.split_once('"').ok_or(Invalid("Unclosed CSV quote"))?;
                field.push_str(part);
                if let Some(next) = rest.strip_prefix('"') {
                    field.push('"');
                    tail = next;
                } else {
                    *input = rest;
                    break;
                }
            }
        } else {
            let end = input.find([',', '\r', '\n', '"']).unwrap_or(input.len());
            field.push_str(&input[..end]);
            *input = &input[end..];
        }
        // Reverse exactly one tab inserted by the CSV writer. Retain all
        // other whitespace, including leading and embedded newlines.
        if field.strip_prefix('\t').is_some_and(csv_guard) {
            field.remove(0);
        }
        fields.push(field);
        if let Some(next) = input.strip_prefix(',') {
            *input = next;
        } else if input.is_empty() || input.starts_with(['\r', '\n']) {
            *input = input.trim_start_matches(['\r', '\n']);
            return Ok(fields);
        } else {
            return Err(Invalid("Invalid CSV quoting"));
        }
    }
}

#[derive(Serialize)]
pub(crate) struct Row {
    pub id: String,
    before: String,
    pub after: String,
    pub status: &'static str,
    #[serde(skip)]
    fields: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    context: Option<Context>,
}

#[derive(Serialize)]
struct Context {
    scene: String,
    speaker: String,
    source: String,
}

#[derive(Serialize)]
pub(crate) struct Review {
    pub locale: String,
    pub rows: Vec<Row>,
    #[serde(skip)]
    columns: HashMap<String, usize>,
    #[serde(skip)]
    lines: HashMap<String, usize>,
    #[serde(skip)]
    remaining: usize,
}

pub(crate) fn read(text: &str) -> Result<Review> {
    if text.len() > MAX_BYTES || text.contains('\0') {
        return Err(Invalid("Expected a UTF-8 CSV up to 8 MiB"));
    }
    let mut input = text.strip_prefix('\u{feff}').unwrap_or(text);
    let known: HashSet<_> = CSV_HEADER
        .split(',')
        .chain(TRANSLATION_HEADER.split(','))
        .collect();
    let header = record(&mut input, known.len())?;
    let mut columns = HashMap::new();
    for (i, label) in header.iter().enumerate() {
        if !known.contains(label.as_str()) || columns.insert(label.clone(), i).is_some() {
            return Err(Invalid("Unexpected or duplicate CSV column"));
        }
    }
    for key in [
        "line_id",
        "scene_id",
        "type",
        "speaker_id",
        "text",
        "locale",
        "translation",
    ] {
        if !columns.contains_key(key) {
            return Err(Invalid("Missing Plotema translation column"));
        }
    }

    let mut lines = HashMap::new();
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    let mut locale = String::new();
    while !input.is_empty() {
        if rows.len() == MAX_LINES {
            return Err(Invalid("Too many CSV rows"));
        }
        let mut row = record(&mut input, header.len())?;
        if row.len() != header.len() {
            return Err(Invalid("Incomplete CSV row"));
        }
        let get = |key: &str| row[columns[key]].as_str();
        let tag = get("locale");
        check_locale(tag)?;
        if locale.is_empty() {
            locale = tag.to_owned();
        } else if !locale.eq_ignore_ascii_case(tag) {
            return Err(Invalid("Expected one language per CSV"));
        }
        let id = get("line_id");
        if id.len() > 128
            || !id
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
        {
            return Err(Invalid("Invalid CSV line ID"));
        }
        if !id.is_empty() && !seen.insert(id.to_owned()) {
            return Err(Invalid("Duplicate CSV line ID"));
        }
        let after = get("translation");
        if after.len() > 65_536 {
            return Err(Invalid("Translation exceeds 64 KiB"));
        }
        if !matches!(get("type"), "dialogue" | "choice") {
            return Err(Invalid("Unknown CSV row type"));
        }
        if !id.is_empty() && get("type") == "dialogue" {
            lines.insert(id.to_owned(), rows.len());
        }
        rows.push(Row {
            id: std::mem::take(&mut row[columns["line_id"]]),
            after: std::mem::take(&mut row[columns["translation"]]),
            before: String::new(),
            fields: row,
            status: "unknown",
            context: None,
        });
    }
    if rows.is_empty() {
        return Err(Invalid("No translation rows in CSV"));
    }
    Ok(Review {
        locale,
        rows,
        columns,
        lines,
        remaining: 16 * 1024 * 1024,
    })
}

impl Review {
    pub(crate) fn lines(&self) -> Vec<String> {
        self.lines.keys().cloned().collect()
    }

    pub(crate) fn compare(
        &mut self,
        scene: &Scene,
        names: &super::Names<'_>,
        context: bool,
    ) -> Result<()> {
        let empty = LineMeta::default();
        for (index, block) in scene.blocks.iter().enumerate() {
            if block.kind != Kind::Dialogue {
                continue;
            }
            let Some(&position) = self.lines.get(&block.id) else {
                continue;
            };
            let row = &mut self.rows[position];
            let matches = |key: &str, expected: &str| {
                self.columns
                    .get(key)
                    .is_none_or(|&i| row.fields[i] == expected)
            };
            let meta = block.meta.as_ref().unwrap_or(&empty);
            let before = translation(meta, &self.locale).map_or("", |t| t.text.as_str());
            let listener = meta.listener.as_deref().unwrap_or_default();
            let speaker = names
                .get(block.speaker.as_str())
                .copied()
                .unwrap_or_default();
            // The returned CSV may be a tiny set of IDs with large existing
            // translations or repeated scene titles. Bound the added data.
            let extra = if context {
                scene.title.len() + speaker.len() + block.text.len()
            } else {
                0
            };
            self.remaining = self
                .remaining
                .checked_sub(before.len() + extra)
                .ok_or(Invalid(
                    "Translation context exceeds the preview limit. Review a smaller file.",
                ))?;
            row.status = if !matches("scene_id", &scene.id)
                || !matches("speaker_id", &block.speaker)
                || !matches("text", &block.text)
                || !matches("scene", &scene.title)
                || !matches("speaker", speaker)
                || !matches("listener_id", listener)
                || !matches("listener", names.get(listener).copied().unwrap_or_default())
                || !matches("direction", &direction(scene, index, meta))
            {
                "stale"
            } else if row.after.trim().is_empty() {
                "empty"
            } else if before == row.after {
                "unchanged"
            } else if !before.is_empty() {
                "conflict"
            } else {
                "ready"
            };
            row.before = before.to_owned();
            if context {
                row.context = Some(Context {
                    scene: scene.title.clone(),
                    speaker: speaker.to_owned(),
                    source: block.text.clone(),
                });
            }
        }
        Ok(())
    }

    pub(crate) fn value(&self) -> Result<Value> {
        serde_json::to_value(self).map_err(|_| Invalid("Invalid translation preview"))
    }
}

pub fn preview(project: &Project, text: &str) -> Result<Value> {
    let names = cast(project);
    let mut review = read(text)?;
    for scene in &project.scenes {
        review.compare(scene, &names, false)?;
    }
    review.value()
}
