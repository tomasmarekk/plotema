//! Preview only. Source text and identity columns are evidence for review,
//! never instructions to update another part of the project.
use super::{CSV_HEADER, TRANSLATION_HEADER, cast, csv_guard, direction, translation};
use crate::{Error::Invalid, Result, model::*};
use serde_json::{Value, json};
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

pub fn preview(project: &Project, text: &str) -> Result<Value> {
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
        if !known.contains(label.as_str()) || columns.insert(label.as_str(), i).is_some() {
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

    let names = cast(project);
    let mut lines = HashMap::new();
    for scene in &project.scenes {
        for (index, block) in scene.blocks.iter().enumerate() {
            if block.kind == Kind::Dialogue {
                lines.insert(block.id.as_str(), (scene, index));
            }
        }
    }
    let empty = LineMeta::default();
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    let mut locale = String::new();
    while !input.is_empty() {
        if rows.len() == MAX_LINES {
            return Err(Invalid("Too many CSV rows"));
        }
        let row = record(&mut input, header.len())?;
        if row.len() != header.len() {
            return Err(Invalid("Incomplete CSV row"));
        }
        let get = |key: &str| row[columns[key]].as_str();
        let matches =
            |key: &str, expected: &str| columns.get(key).is_none_or(|&i| row[i] == expected);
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
        let mut before = "";
        let status = if let Some(&(scene, index)) = lines.get(id)
            && get("type") == "dialogue"
        {
            let block = &scene.blocks[index];
            let meta = block.meta.as_ref().unwrap_or(&empty);
            before = translation(meta, &locale).map_or("", |t| t.text.as_str());
            let listener = meta.listener.as_deref().unwrap_or_default();
            if get("scene_id") != scene.id
                || get("speaker_id") != block.speaker
                || get("text") != block.text
                || !matches("scene", &scene.title)
                || !matches(
                    "speaker",
                    names
                        .get(block.speaker.as_str())
                        .copied()
                        .unwrap_or_default(),
                )
                || !matches("listener_id", listener)
                || !matches("listener", names.get(listener).copied().unwrap_or_default())
                || !matches("direction", &direction(scene, index, meta))
            {
                "stale"
            } else if after.trim().is_empty() {
                "empty"
            } else if before == after {
                "unchanged"
            } else if !before.is_empty() {
                "conflict"
            } else {
                "ready"
            }
        } else {
            "unknown"
        };
        rows.push(json!({"id":id,"before":before,"after":after,"status":status}));
    }
    if rows.is_empty() {
        return Err(Invalid("No translation rows in CSV"));
    }
    let mut preview = json!({"locale":locale});
    preview["rows"] = Value::Array(rows);
    Ok(preview)
}
