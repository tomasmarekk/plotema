//! Text handoff for a deliberately selected span. It never includes headings,
//! title pages, choices, production fields or other surrounding material.
use super::{Names, cast, fountain, parenthetical, paste, screenplay};
use crate::{
    Error::Invalid,
    Result,
    model::{Kind, MAX_BYTES, Project, Scene},
    script_range::selection,
};
use serde_json::{Value, json};
use std::{collections::HashMap, fmt::Write, ops::Range};

pub(crate) fn export(
    project: &Project,
    scene_id: &str,
    block_ids: &[String],
    format: &str,
) -> Result<Value> {
    let (index, range) = selection(project, scene_id, block_ids)?;
    let scene = &project.scenes[index];
    let names = cast(project);
    let mut text = String::new();
    match format {
        "fountain" => fountain::write_blocks(&mut text, scene, &names, Some(range.clone()))?,
        "plain" => transcript(&mut text, scene, &names, range.clone())?,
        _ => return Err(Invalid("Expected Fountain or plain text")),
    }
    if !paste::valid_text(&text) {
        return Err(Invalid("Unexpected control character in passage"));
    }
    let pasteable = round_trips(&text, format, scene, range, &names);
    Ok(json!({"text":text,"pasteable":pasteable}))
}

// A short speaker ID can expand to a long name on every line of a transcript.
pub(super) fn check_output(text: &str) -> Result<()> {
    if text.len() > MAX_BYTES {
        return Err(Invalid("Passage exceeds 8 MiB"));
    }
    Ok(())
}

fn transcript(out: &mut String, scene: &Scene, names: &Names, range: Range<usize>) -> Result<()> {
    let end = range.end;
    for index in range {
        let b = &scene.blocks[index];
        if matches!(b.kind, Kind::Dialogue | Kind::Parenthetical)
            && let Some(name) = names.get(fountain::block_cue(scene, index, end))
        {
            write!(out, "{name}: ").unwrap();
        }
        if b.kind == Kind::Parenthetical {
            writeln!(out, "{}", parenthetical(&b.text)).unwrap();
        } else {
            writeln!(out, "{}", b.text).unwrap();
        }
        check_output(out)?;
    }
    Ok(())
}

// Run the actual Insert script reader, including its limits. A successful parse
// alone is insufficient: markup can silently absorb words, split paragraphs or
// collapse different actors into one cue. Destination cast and space checks
// still belong to pastePreview.
fn round_trips(
    text: &str,
    format: &str,
    scene: &Scene,
    range: Range<usize>,
    names: &Names,
) -> bool {
    if text.len() > paste::INPUT_BYTES || range.len() > paste::BLOCKS {
        return false;
    }
    let input = text
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let Ok(parsed) = screenplay(&input, format, String::new(), true) else {
        return false;
    };
    let [incoming] = parsed.project.scenes.as_slice() else {
        return false;
    };
    if parsed.has_heading || incoming.blocks.len() != range.len() {
        return false;
    }
    let cues = cast(&parsed.project);
    let mut actors = HashMap::new();
    let end = range.end;
    for (index, result) in range.zip(&incoming.blocks) {
        let original = &scene.blocks[index];
        if original.kind != result.kind || original.page_break_before != result.page_break_before {
            return false;
        }
        let matches = if original.kind == Kind::Parenthetical {
            parenthetical(&original.text) == result.text
        } else {
            original.text == result.text
        };
        if !matches {
            return false;
        }
        if matches!(original.kind, Kind::Dialogue | Kind::Parenthetical) {
            let id = fountain::block_cue(scene, index, end);
            if names.get(id) != cues.get(result.speaker.as_str())
                || actors
                    .insert(&result.speaker, id)
                    .is_some_and(|prior| prior != id)
            {
                return false;
            }
        }
    }
    true
}
