//! Parse and reconcile the fragment against the same saved head in both
//! commands. No preview identifier, computed scene or character is trusted.
mod cast;
mod plain;

use super::screenplay;
use crate::{
    Caller, Error,
    Error::Invalid,
    Result, Store,
    merge::approvals::invalidate_words,
    model::{Block, Kind, OutlineItem, Project, Scene, Status, check_name},
    parse,
    screenplay::valid_number,
    storage::Commit,
};
pub(super) use cast::normalize;
pub(super) use plain::{cue_parts, plain};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

pub(super) const SCENES: usize = 1_000;
pub(super) const CUES: usize = 500;
pub(super) const BLOCKS: usize = 10_000;
pub(super) const INPUT_BYTES: usize = 1024 * 1024;

#[derive(Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Scenes,
    Blocks,
}

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Position {
    Before,
    After,
    Append,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    scene_id: String,
    mode: Option<Mode>,
    position: Position,
    block_id: Option<String>,
    format: String,
    text: String,
    #[serde(default)]
    strip_numbers: bool,
    #[serde(default)]
    cast: Vec<cast::Binding>,
    #[serde(default)]
    edits: Vec<cast::Edit>,
}

#[derive(Default)]
struct Issues {
    blocked: bool,
    entries: Vec<Value>,
}

impl Issues {
    fn block(&mut self, issue: Value) {
        self.blocked = true;
        self.entries.push(issue);
    }

    fn warn(&mut self, code: &str) {
        self.entries.push(json!({"code":code}));
    }
}

pub(super) fn valid_text(text: &str) -> bool {
    !text
        .chars()
        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
}

impl Store {
    pub(crate) fn paste(&self, action: &str, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let applying = action == "pasteApply";
        if !payload.is_object()
            || ["cast", "edits"].iter().any(|key| {
                payload[*key]
                    .as_array()
                    .is_some_and(|items| items.iter().any(|item| !item.is_object()))
            })
        {
            return Err(Invalid(
                "Expected a paste request with structured corrections",
            ));
        }
        let request: Request = parse(payload)?;
        if applying && request.mode.is_none() {
            return Err(Invalid("Select a paste mode"));
        }
        let mut project = self.snapshot(&request.id, None, true)?;
        if project.revision != request.revision {
            return Err(Error::Conflict);
        }
        let index = project
            .scenes
            .iter()
            .position(|s| s.id == request.scene_id)
            .ok_or(Invalid("Unknown destination scene"))?;
        if request.text.len() > INPUT_BYTES || !valid_text(&request.text) {
            return Err(Invalid("Paste up to 1 MiB of screenplay text"));
        }
        let input = request
            .text
            .trim_start_matches('\u{feff}')
            .replace("\r\n", "\n")
            .replace('\r', "\n");
        let script = screenplay(&input, &request.format, String::new(), true)?;
        let mut incoming = script.project;
        let headed = script.has_heading || incoming.scenes.len() > 1;
        let mode = request
            .mode
            .unwrap_or(if headed { Mode::Scenes } else { Mode::Blocks });
        let mut issues = Issues::default();
        if incoming.scenes.is_empty() || (mode == Mode::Blocks && script.lines == 0) {
            issues.block(json!({"code":"empty"}));
        }
        if incoming.title_page.is_some() || !incoming.title.is_empty() {
            issues.warn("titlePage");
        }
        match mode {
            Mode::Scenes => {
                if !incoming.scenes.is_empty() {
                    issues.warn("detached");
                }
                check_numbers(
                    &project,
                    &mut incoming.scenes,
                    request.strip_numbers,
                    &mut issues,
                );
            }
            Mode::Blocks => {
                if headed {
                    issues.block(json!({"code":"headed"}));
                }
                if project.scenes[index].omitted {
                    issues.block(json!({"code":"omittedTarget"}));
                }
                if incoming
                    .scenes
                    .iter()
                    .any(|s| !s.synopsis.is_empty() || !s.notes.is_empty())
                {
                    issues.warn("metadata");
                }
            }
        }
        let (cast, scenes) =
            cast::reconcile(&mut project, &mut incoming, &request, applying, &mut issues)?;
        let mut affected = Vec::new();
        if !incoming.scenes.is_empty() {
            match mode {
                Mode::Scenes => add_scenes(&mut project, index, incoming.scenes)?,
                Mode::Blocks if !headed && script.lines > 0 && !project.scenes[index].omitted => {
                    let blocks = incoming.scenes.remove(0).blocks;
                    if let Some(id) = add_blocks(&mut project.scenes[index], blocks, &request)? {
                        affected.push(id);
                        issues.warn("approvals");
                    }
                }
                _ => {}
            }
        }
        if !issues.blocked {
            // Validate at the would-be revision so the serialized size check
            // also accounts for the head gaining a decimal digit.
            project.revision += 1;
            let validation = project.validate();
            project.revision -= 1;
            if let Err(error) = validation {
                if applying {
                    return Err(error);
                }
                issues.block(json!({"code":"limit"}));
            }
        }
        if applying {
            if issues.blocked {
                return Err(Invalid("Resolve paste issues before applying"));
            }
            self.write(project, Commit::Save, caller)
        } else {
            Ok(
                json!({"head":project.revision,"mode":mode,"scenes":scenes,"cast":cast,
                "issues":issues.entries,"affectedIds":affected,"canApply":!issues.blocked}),
            )
        }
    }
}

fn check_numbers(project: &Project, incoming: &mut [Scene], strip: bool, issues: &mut Issues) {
    let mut seen: HashSet<_> = project
        .scenes
        .iter()
        .filter_map(|s| s.production_number.as_deref().map(str::to_ascii_lowercase))
        .collect();
    let mut stripped = false;
    for (i, s) in incoming.iter_mut().enumerate() {
        // An omitted placeholder must keep its production number.
        if strip && !s.omitted {
            stripped |= s.production_number.take().is_some();
        }
        match s.production_number.as_deref() {
            None if !s.omitted => continue,
            Some(n) if valid_number(n) && seen.insert(n.to_ascii_lowercase()) => continue,
            _ => issues.block(json!({"code":"number","scene":i})),
        }
    }
    if stripped {
        issues.warn("stripped");
    }
}

fn insert_outline(items: &mut Vec<OutlineItem>, after: &str, scenes: &[Scene]) -> bool {
    for (index, item) in items.iter_mut().enumerate() {
        match item {
            OutlineItem::Scene { id } if id == after => {
                items.splice(
                    index + 1..index + 1,
                    scenes
                        .iter()
                        .map(|s| OutlineItem::Scene { id: s.id.clone() }),
                );
                return true;
            }
            OutlineItem::Group { children, .. } => {
                if insert_outline(children, after, scenes) {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}

fn add_scenes(project: &mut Project, index: usize, mut scenes: Vec<Scene>) -> Result<()> {
    let after = &project.scenes[index];
    for scene in &mut scenes {
        check_name(&scene.title)?;
        scene.section = after.section.clone();
    }
    if let Some(items) = &mut project.outline
        && !insert_outline(items, &after.id, &scenes)
    {
        return Err(Invalid("Destination missing from outline"));
    }
    project.scenes.splice(index + 1..index + 1, scenes);
    Ok(())
}

fn direction(block: Option<&Block>) -> &str {
    block
        .filter(|b| b.kind == Kind::Parenthetical)
        .map_or("", |b| b.text.trim())
}

fn add_blocks(
    scene: &mut Scene,
    mut incoming: Vec<Block>,
    request: &Request,
) -> Result<Option<String>> {
    let index = match request.position {
        Position::Append => scene.blocks.len(),
        Position::Before | Position::After => {
            let at = scene
                .blocks
                .iter()
                .position(|b| Some(&b.id) == request.block_id.as_ref())
                .ok_or(Invalid("Select a paragraph in the destination scene"))?;
            at + usize::from(matches!(request.position, Position::After))
        }
    };
    if !matches!(scene.status, Status::Draft) {
        for block in &mut incoming {
            block.meta.get_or_insert_default().status = Some(Status::Draft);
        }
    }
    let mut affected = None;
    // Only the existing dialogue immediately after the splice can gain
    // or lose a preceding direction. Do not disturb surrounding approvals.
    if direction(scene.blocks[..index].last()) != direction(incoming.last())
        && let Some(next) = scene.blocks.get_mut(index)
        && next.kind == Kind::Dialogue
        && invalidate_words(next, scene.status)
    {
        affected = Some(next.id.clone());
    }
    scene.blocks.splice(index..index, incoming);
    Ok(affected)
}
