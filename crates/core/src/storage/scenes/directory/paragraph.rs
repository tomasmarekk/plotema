//! Submit one paragraph from a revision-pinned script page. Never accept a
//! client copy of the scene, its metadata or any neighbouring paragraphs.
use super::SceneRequest;
use crate::{
    Caller,
    Error::{Invalid, NotFound},
    Result, Store, emphasis,
    merge::approvals::invalidate_words,
    model::{Kind, Voice, valid_id},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    #[serde(default)]
    reconcile: bool,
    scene_id: String,
    position: usize,
    line_id: String,
    text: String,
    recording: Option<Voice>,
}

impl Store {
    pub(crate) fn save_paragraph(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Edit {
            id,
            revision,
            reconcile,
            position,
            scene_id,
            line_id,
            text,
            recording,
        } = parse(payload)?;
        valid_id(&line_id)?;
        let mut request = SceneRequest {
            id,
            revision,
            position,
            scene_id,
        };
        let mut scene = self.select_scene(&mut request, reconcile, |s, _| s.clone())?;
        if scene.omitted {
            return Err(Invalid("Cannot edit an omitted paragraph"));
        }
        let index = scene
            .blocks
            .iter()
            .position(|b| b.id == line_id)
            .ok_or(NotFound)?;
        let block = &mut scene.blocks[index];
        if let Some(voice) = recording {
            // Confirm the exact saved take. Never allow the same request to
            // change its wording and bypass the automatic pickup review.
            if block.kind != Kind::Dialogue || block.text.trim().is_empty() {
                return Err(Invalid("Recording requires a spoken line"));
            }
            if text != block.text {
                return Err(crate::Error::Conflict);
            }
            let current = block
                .meta
                .as_ref()
                .and_then(|m| m.voice)
                .unwrap_or(Voice::Pending);
            if current.label() != voice.label() {
                block.meta.get_or_insert_default().voice = Some(voice);
            }
        } else if text != block.text {
            let cue = block.kind == Kind::Parenthetical && text.trim() != block.text.trim();
            block.emphasis = emphasis::remap(&block.emphasis, &block.text, &text);
            block.text = text;
            if block.kind == Kind::Dialogue {
                invalidate_words(block, scene.status);
            }
            if cue
                && let Some(next) = scene.blocks.get_mut(index + 1)
                && next.kind == Kind::Dialogue
            {
                invalidate_words(next, scene.status);
            }
        }
        let mut saved = self.save_selected_scene(&mut request, revision, scene, caller)?;
        saved["scene"] = self.at_scene(request, |s, _| json!(s))?;
        Ok(saved)
    }
}
