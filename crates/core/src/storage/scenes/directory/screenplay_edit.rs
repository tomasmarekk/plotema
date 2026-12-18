//! Edit an ordered sequence of script paragraphs without accepting any
//! client-supplied production data. A missing row is never an implicit delete.
use super::{SceneRequest, receipts::Attempt, result};
use crate::{
    Caller,
    Error::Invalid,
    Result, Store, emphasis,
    merge::approvals::invalidate_words,
    model::{Block, Kind, Scene, Status, valid_id},
    parse, screenplay,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    #[serde(default)]
    reconcile: bool,
    attempt: Option<Attempt>,
    position: usize,
    scene_id: String,
    title: String,
    heading: String,
    synopsis: String,
    notes: String,
    blocks: Vec<Paragraph>,
    removed: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Paragraph {
    id: String,
    #[serde(default)]
    insert: bool,
    kind: Kind,
    speaker: String,
    text: String,
}

fn direction(blocks: &[Block]) -> &str {
    blocks
        .last()
        .filter(|b| b.kind == Kind::Parenthetical)
        .map_or("", |b| b.text.trim())
}

fn rewrite(mut scene: Scene, edits: Vec<Paragraph>, removed: Vec<String>) -> Result<Scene> {
    if scene.omitted {
        return Err(Invalid("Cannot edit an omitted scene"));
    }
    let originals: HashMap<_, _> = scene
        .blocks
        .iter()
        .enumerate()
        .map(|(i, b)| (b.id.as_str(), i))
        .collect();
    let unknown = Invalid("Missing, unknown or repeated paragraph");
    let mut seen = std::collections::HashSet::new();
    let mut next = Vec::with_capacity(edits.len());
    for Paragraph {
        id,
        insert,
        kind,
        speaker,
        text,
    } in edits
    {
        valid_id(&id)?;
        if insert {
            // An insert must never
            // replace an original block and strip its metadata.
            if originals.contains_key(id.as_str()) {
                return Err(Invalid("Expected a new paragraph ID"));
            }
            let mut block = Block {
                id,
                kind,
                text,
                speaker,
                emphasis: vec![],
                page_break_before: false,
                cue_extension: None,
                dual_with: None,
                timing: None,
                meta: None,
            };
            if scene.status == Status::Final {
                block.meta.get_or_insert_default().status = Some(Status::Draft);
            }
            next.push(block);
            continue;
        }
        let Some(&i) = originals.get(id.as_str()) else {
            return Err(unknown);
        };
        if !seen.insert(i) {
            return Err(unknown);
        }
        let mut block = scene.blocks[i].clone();
        let recast = kind != block.kind || speaker != block.speaker;
        if kind != block.kind
            && (block.timing.is_some()
                || block.cue_extension.is_some()
                || block.dual_with.is_some())
        {
            return Err(Invalid(
                "Cannot change the type of a timed, paired or extended cue",
            ));
        }
        let changed = block.text != text
            || recast
            || (kind == Kind::Dialogue && direction(&scene.blocks[..i]) != direction(&next));
        if changed {
            if block.text != text {
                block.emphasis = emphasis::remap(&block.emphasis, &block.text, &text);
                block.text = text;
            }
            block.kind = kind;
            block.speaker = speaker;
            invalidate_words(&mut block, scene.status);
        }
        next.push(block);
    }
    for id in removed {
        if !originals.get(id.as_str()).is_some_and(|&i| seen.insert(i)) {
            return Err(unknown);
        }
    }
    if seen.len() != originals.len() {
        return Err(unknown);
    }
    let partners = screenplay::partners(&scene);
    if !partners.is_empty() {
        let old: HashMap<_, _> = scene
            .blocks
            .iter()
            .zip(partners)
            .filter_map(|(b, partner)| partner.map(|p| (b.id.clone(), p.to_owned())))
            .collect();
        scene.blocks = next;
        let now = screenplay::partners(&scene);
        if scene.blocks.iter().enumerate().any(|(i, b)| {
            old.get(&b.id)
                .is_some_and(|p| now.get(i).copied().flatten() != Some(p.as_str()))
        }) {
            return Err(Invalid("Cannot separate paired dialogue"));
        }
    } else {
        scene.blocks = next;
    }
    Ok(scene)
}

impl Store {
    pub(crate) fn script_cast(&self, payload: Value) -> Result<Value> {
        self.at_scene(parse(payload)?, |_, project| {
            Value::Array(project.characters.iter().map(|c| {
                json!({"id":c.id, "name":c.name, "color":c.color,
                    "aliases":c.profile.as_ref().and_then(|p| p.aliases.as_deref()).unwrap_or_default()})
            }).collect())
        })
    }

    pub(crate) fn save_script_scene(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Edit {
            id,
            revision,
            reconcile,
            attempt,
            position,
            scene_id,
            title,
            heading,
            synopsis,
            notes,
            blocks,
            removed,
        } = parse(payload)?;
        if let Some(attempt) = &attempt {
            attempt.check_new(self, &id, caller)?;
        }
        let mut req = SceneRequest {
            id,
            revision,
            position,
            scene_id,
        };
        let mut scene = rewrite(
            self.select_scene(&mut req, reconcile, |scene, _| scene.clone())?,
            blocks,
            removed,
        )?;
        scene.title = title;
        scene.heading = heading;
        scene.synopsis = synopsis;
        scene.notes = notes;
        let mut saved = self.save_selected_scene(&mut req, revision, scene, caller)?;
        if let Some(attempt) = attempt {
            self.record_scene_save(
                &req,
                caller,
                attempt,
                revision,
                position,
                saved.get("reconciledFrom").is_some(),
            )?;
        }
        let mut content = self.at_scene(req, result)?;
        saved["scene"] = content["scene"].take();
        saved["speakers"] = content["speakers"].take();
        Ok(saved)
    }
}
