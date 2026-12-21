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
    model::{Block, Kind, Project, Scene, Status},
    parse,
    screenplay::valid_number,
    storage::Commit,
};
pub(super) use cast::normalize;
pub(super) use plain::{plain, speech};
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
    keep_cue_extensions: bool,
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
        let applying = matches!(action, "pasteApply" | "applyScriptInsert");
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
        if matches!(action, "scriptInsertPreview" | "applyScriptInsert") {
            return self.insert_script_fragment(
                &request.id,
                request.revision,
                &request.scene_id,
                caller,
                applying,
                |project, numbers| request.stage(project, applying, numbers),
            );
        }
        let mut project = self.snapshot(&request.id, None, true)?;
        if project.revision != request.revision {
            return Err(Error::Conflict);
        }
        let mut preview = request.stage(&mut project, applying, &|| Ok(Vec::new()))?;
        if preview["canApply"] == true {
            // Validate at the would-be revision, including a change in digit count.
            project.revision += 1;
            let validation = project.validate();
            project.revision -= 1;
            if let Err(error) = validation {
                if applying {
                    return Err(error);
                }
                preview["canApply"] = json!(false);
                preview["issues"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"code":"limit"}));
            }
        }
        if applying {
            self.write(project, Commit::Save, caller)
        } else {
            Ok(preview)
        }
    }
}

impl Request {
    // Both storage modes reparse the original text and resolve the same
    // corrections and bindings. The store owns validation and publication.
    fn stage(
        &self,
        project: &mut Project,
        applying: bool,
        other_numbers: &dyn Fn() -> Result<Vec<String>>,
    ) -> Result<Value> {
        let index = project
            .scenes
            .iter()
            .position(|s| s.id == self.scene_id)
            .ok_or(Invalid("Unknown destination scene"))?;
        if self.text.len() > INPUT_BYTES || !valid_text(&self.text) {
            return Err(Invalid("Paste up to 1 MiB of screenplay text"));
        }
        let input = self
            .text
            .trim_start_matches('\u{feff}')
            .replace("\r\n", "\n")
            .replace('\r', "\n");
        let script = screenplay(
            &input,
            &self.format,
            String::new(),
            Some(self.keep_cue_extensions),
        )?;
        let mut incoming = script.project;
        let headed = script.has_heading || incoming.scenes.len() > 1;
        let mode = self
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
                let numbers =
                    if incoming.scenes.iter().any(|s| {
                        s.production_number.is_some() && (!self.strip_numbers || s.omitted)
                    }) {
                        other_numbers()?
                    } else {
                        Vec::new()
                    };
                check_numbers(
                    project,
                    numbers,
                    &mut incoming.scenes,
                    self.strip_numbers,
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
        let (cast, scenes) = cast::reconcile(project, &mut incoming, self, applying, &mut issues)?;
        let mut affected = Vec::new();
        if !incoming.scenes.is_empty() {
            match mode {
                Mode::Scenes => project.insert_scenes(index, false, incoming.scenes)?,
                Mode::Blocks if !headed && script.lines > 0 && !project.scenes[index].omitted => {
                    let blocks = incoming.scenes.remove(0).blocks;
                    if let Some(id) = add_blocks(&mut project.scenes[index], blocks, self)? {
                        affected.push(id);
                        issues.warn("approvals");
                    }
                }
                _ => {}
            }
        }
        if applying && issues.blocked {
            return Err(Invalid("Resolve paste issues before applying"));
        }
        Ok(
            json!({"head":project.revision,"mode":mode,"scenes":scenes,"cast":cast,
            "issues":issues.entries,"affectedIds":affected,"canApply":!issues.blocked}),
        )
    }
}

fn check_numbers(
    project: &Project,
    numbers: Vec<String>,
    incoming: &mut [Scene],
    strip: bool,
    issues: &mut Issues,
) {
    let mut seen: HashSet<_> = project
        .scenes
        .iter()
        .filter_map(|s| s.production_number.as_deref().map(str::to_ascii_lowercase))
        .chain(numbers.iter().map(|n| n.to_ascii_lowercase()))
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
