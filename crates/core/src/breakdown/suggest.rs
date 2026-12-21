//! Suggestions are fresh selections, never an implicit retagging operation.
use super::{MAX_QUOTE, Project, anchors};
use crate::{
    Error::{Corrupt, Invalid},
    Result,
    model::Scene,
};
use regex::{Regex, RegexBuilder};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Request {
    pub(super) project: Project,
    pub(super) element_id: String,
    pub(super) scene_ids: Option<Vec<String>>,
    pub(super) phrase: Option<String>,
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
    request.project.validate()?;
    scan(request, None, None)
}

pub(super) fn scan(
    request: Request,
    hits: Option<&anchors::Hits>,
    mut read: Option<&mut dyn FnMut(usize) -> Result<Scene>>,
) -> Result<Value> {
    let Request {
        project,
        element_id,
        scene_ids,
        phrase,
    } = request;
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
    for row in anchors::resolve(&project, |tag| tag.element_id == element_id, hits) {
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
    let mut contexts = Vec::new();
    'script: for (position, scene) in project.scenes.iter().enumerate() {
        if scene_ids.is_some() && !selected.contains(&scene.id) {
            continue;
        }
        let loaded;
        let scene = if let Some(load) = &mut read {
            loaded = load(position)?;
            if loaded.id != scene.id {
                return Err(Corrupt);
            }
            &loaded
        } else {
            scene
        };
        for (line, block) in scene.blocks.iter().enumerate() {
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
                if read.is_some() {
                    let before: String = block.text[..found.start()]
                        .chars()
                        .rev()
                        .take(55)
                        .collect::<Vec<_>>()
                        .into_iter()
                        .rev()
                        .collect();
                    let after: String = block.text[found.end()..].chars().take(65).collect();
                    contexts.push(json!({"line":line + 1, "before":before, "after":after}));
                }
                matches.push(
                    json!({"sceneId":scene.id,"blockId":block.id,"start":start,"quote":quote}),
                );
            }
        }
    }
    let mut result = json!({"matches":matches,"truncated":truncated});
    if read.is_some() {
        result["contexts"] = Value::Array(contexts);
    }
    Ok(result)
}
