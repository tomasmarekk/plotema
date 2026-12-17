//! Submit one paragraph from a revision-pinned script page. Never accept a
//! client copy of the scene, its metadata or any neighbouring paragraphs.
use super::SceneRequest;
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store, emphasis,
    merge::approvals::invalidate_words,
    model::{Kind, valid_id},
    parse,
    storage::SceneSave,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    scene_id: String,
    position: usize,
    line_id: String,
    text: String,
}

impl Store {
    pub(crate) fn save_paragraph(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Edit {
            id,
            revision,
            position,
            scene_id,
            line_id,
            text,
        } = parse(payload)?;
        valid_id(&line_id)?;
        let mut request = SceneRequest {
            id,
            revision,
            position,
            scene_id,
        };
        let mut scene = self.at_scene(&request, |s, _| s.clone())?;
        if scene.omitted {
            return Err(Invalid("Cannot edit an omitted paragraph"));
        }
        let index = scene
            .blocks
            .iter()
            .position(|b| b.id == line_id)
            .ok_or(NotFound)?;
        let block = &mut scene.blocks[index];
        if text != block.text {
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
        let mut saved = self.save_scenes(
            SceneSave {
                id: request.id.clone(),
                revision,
                scenes: vec![scene],
                reconcile: false,
            },
            caller,
        )?;
        // Return the committed scene with authoritative translation and voice
        // states, still under this write transaction.
        request.revision = saved["revision"].as_i64().ok_or(Corrupt)?;
        saved["scene"] = self.at_scene(&request, |s, _| json!(s))?;
        Ok(saved)
    }
}
