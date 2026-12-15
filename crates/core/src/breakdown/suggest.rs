//! Suggestions are fresh selections, never an implicit retagging operation.
use super::{MAX_QUOTE, Project, anchors};
use crate::{Error::Invalid, Result};
use regex::{Regex, RegexBuilder};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    project: Project,
    element_id: String,
    scene_ids: Option<Vec<String>>,
    phrase: Option<String>,
}

fn pattern(project: &Project, id: &str, phrase: Option<&str>) -> Result<Regex> {
    let element = project
        .elements
        .iter()
        .flatten()
        .find(|e| e.id == id)
        .ok_or(Invalid("Unknown production element"))?;
    let mut names = Vec::new();
    if let Some(phrase) = phrase {
        if phrase.len() > MAX_QUOTE || phrase.trim().is_empty() {
            return Err(Invalid("Expected a nonblank phrase up to 4,096 bytes"));
        }
        names.push(phrase.trim());
    } else {
        names.push(element.name.trim());
        if let Some(link) = &element.entry_id
            && let Some(entry) = project
                .world
                .iter()
                .flat_map(|w| &w.entries)
                .find(|e| e.id == *link)
        {
            names.push(entry.name.trim());
            names.extend(
                entry
                    .aliases
                    .split([',', ';', '，', '、', '\n'])
                    .map(str::trim)
                    .filter(|s| !s.is_empty()),
            );
        }
    }
    // Longest phrase wins at a common start. Require a word boundary only
    // on word edges, allowing punctuation in names and unspaced CJK text.
    names.sort_by_key(|s| (std::cmp::Reverse(s.chars().count()), *s));
    names.dedup();
    let boundary = Regex::new(r"[\pL\pM\pN--[\p{Han}\p{Hiragana}\p{Katakana}\p{Hangul}]]").unwrap();
    let edge = |c: char| {
        if boundary.is_match(c.encode_utf8(&mut [0; 4])) {
            r"\b"
        } else {
            ""
        }
    };
    let patterns = names
        .iter()
        .map(|name| {
            format!(
                "{}{}{}",
                edge(name.chars().next().unwrap()),
                regex::escape(name),
                edge(name.chars().next_back().unwrap()),
            )
        })
        .collect::<Vec<_>>()
        .join("|");
    RegexBuilder::new(&patterns)
        .case_insensitive(true)
        .size_limit(2 * 1024 * 1024)
        .dfa_size_limit(2 * 1024 * 1024)
        .build()
        .map_err(|_| Invalid("Production name or phrase is too complex"))
}

pub(super) fn run(request: Request) -> Result<Value> {
    let Request {
        project,
        element_id,
        scene_ids,
        phrase,
    } = request;
    project.validate()?;
    let regex = pattern(&project, &element_id, phrase.as_deref())?;
    let mut selected = HashSet::new();
    if let Some(ids) = &scene_ids
        && (ids.is_empty()
            || ids.len() > project.scenes.len()
            || !ids.iter().all(|id| selected.insert(id))
            || project
                .scenes
                .iter()
                .filter(|s| selected.contains(&s.id))
                .count()
                != ids.len())
    {
        return Err(Invalid("Select distinct, existing scenes"));
    }
    let mut anchored = HashSet::new();
    let mut truncated = false;
    for row in anchors::resolve(&project, |tag| tag.element_id == element_id) {
        let anchor = &row.tag.anchor;
        if let (Some(block), Some(start), Some(quote)) =
            (&anchor.block_id, row.start, &anchor.quote)
        {
            anchored.insert((block, start, quote.as_str()));
        }
        if row.state == anchors::State::Unchecked {
            truncated = true;
        }
    }
    let mut matches = Vec::new();
    'script: for scene in &project.scenes {
        if scene_ids.is_some() && !selected.contains(&scene.id) {
            continue;
        }
        for block in &scene.blocks {
            let (mut cursor, mut start) = (0, 0);
            for found in regex.find_iter(&block.text) {
                start += block.text[cursor..found.start()].encode_utf16().count();
                cursor = found.start();
                let quote = found.as_str();
                if anchored.contains(&(&block.id, start, quote)) {
                    continue;
                }
                if matches.len() == 1000 {
                    truncated = true;
                    break 'script;
                }
                // Case folding can change the number of bytes in the match.
                if quote.len() > MAX_QUOTE {
                    truncated = true;
                    continue;
                }
                matches.push(
                    json!({"sceneId":scene.id,"blockId":block.id,"start":start,"quote":quote}),
                );
            }
        }
    }
    Ok(json!({"matches":matches,"truncated":truncated}))
}
