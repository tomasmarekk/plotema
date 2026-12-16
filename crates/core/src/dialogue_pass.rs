//! A dialogue pass changes only source wording on the selected speaker's
//! saved lines. Recompute the same proposal for preview and commit.
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store, dialogue_patterns, emphasis, line_history,
    model::{Kind, MAX_BYTES, MAX_ID_BYTES, Project},
    parse,
    storage::Commit,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

const MAX_EDITS: usize = 1_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Edit {
    line_id: String,
    text: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Pass {
    id: String,
    revision: i64,
    character_id: String,
    edits: Vec<Edit>,
}

pub(super) fn revise(project: &mut Project, speaker: &str, edits: Vec<Edit>) -> Result<()> {
    let mut pending = HashMap::with_capacity(edits.len());
    let mut remaining = MAX_BYTES;
    for edit in edits {
        remaining = remaining
            .checked_sub(edit.text.len())
            .ok_or(Invalid("Dialogue changes exceed 8 MiB"))?;
        if edit.text.trim().is_empty()
            || edit
                .text
                .chars()
                .any(|c| c.is_control() && !matches!(c, '\t' | '\r' | '\n'))
        {
            return Err(Invalid("Expected nonblank dialogue text"));
        }
        if edit.line_id.is_empty()
            || edit.line_id.len() > MAX_ID_BYTES
            || pending.insert(edit.line_id, edit.text).is_some()
        {
            return Err(Invalid("Select distinct dialogue lines"));
        }
    }

    // Visit the script once in its original order, independent of request
    // order. A bad final selection discards this entire in-memory snapshot.
    for scene in &mut project.scenes {
        for i in 0..scene.blocks.len() {
            let block = &scene.blocks[i];
            let Some(text) = pending.remove(&block.id) else {
                continue;
            };
            if block.kind != Kind::Dialogue
                || block.speaker != speaker
                || block.text.trim().is_empty()
                || block.text == text
            {
                return Err(Invalid(
                    "Each edit must change a spoken line by the selected character",
                ));
            }
            let marks = emphasis::remap(&block.emphasis, &block.text, &text);
            line_history::revise_block(scene, i, text, marks);
        }
    }
    if !pending.is_empty() {
        return Err(Invalid("Unknown dialogue line"));
    }
    project.validate()
}

impl Store {
    fn dialogue_project(&self, id: &str, revision: i64, speaker: &str) -> Result<Project> {
        let project = self.snapshot(id, None, true)?;
        if project.revision != revision {
            return Err(Conflict);
        }
        if !project.characters.iter().any(|c| c.id == speaker) {
            return Err(Invalid("Unknown dialogue speaker"));
        }
        Ok(project)
    }

    pub(super) fn dialogue_pass(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if action == "dialoguePatterns" {
            let project = self.dialogue_project(
                payload["id"]
                    .as_str()
                    .ok_or(Invalid("Missing project ID"))?,
                payload["revision"]
                    .as_i64()
                    .ok_or(Invalid("Missing revision"))?,
                payload["characterId"]
                    .as_str()
                    .ok_or(Invalid("Missing dialogue speaker"))?,
            )?;
            return dialogue_patterns::analyze(&project, payload);
        }
        if payload["edits"].as_array().is_none_or(|edits| {
            !(1..=MAX_EDITS).contains(&edits.len()) || edits.iter().any(|edit| !edit.is_object())
        }) {
            return Err(Invalid("Expected 1 to 1,000 dialogue edits"));
        }
        let pass: Pass = parse(payload)?;
        let mut project = self.dialogue_project(&pass.id, pass.revision, &pass.character_id)?;
        revise(&mut project, &pass.character_id, pass.edits)?;
        match action {
            "dialoguePassPreview" => Ok(json!(project)),
            "dialoguePassApply" => self.write(project, Commit::Save, caller),
            _ => Err(Invalid("Unknown dialogue action")),
        }
    }
}
