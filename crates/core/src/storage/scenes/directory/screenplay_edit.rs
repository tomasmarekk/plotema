//! Edit an ordered sequence of script paragraphs without accepting any
//! client-supplied production data. A missing row is never an implicit delete.
use super::{Manifest, SceneRequest, paged, receipts::Attempt, result};
use crate::{
    Caller,
    Error::{Corrupt, Invalid},
    Result, Store, emphasis,
    merge::approvals::invalidate_words,
    model::{Block, Kind, Scene, Status, valid_id},
    parse, screenplay,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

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
    restore: Option<Origin>,
    kind: Kind,
    speaker: String,
    text: String,
}

// Restore production fields only from a prior immutable scene of this
// project. The ordinary save path still checks the current cast, assets,
// paragraph identities, story references and write reservation.
#[derive(Clone, Copy, Deserialize, Eq, Hash, PartialEq)]
#[serde(deny_unknown_fields)]
struct Origin {
    revision: i64,
    position: usize,
}

struct Removed {
    block: Block,
    direction: String,
    partner: Option<String>,
}

impl Store {
    fn removed_paragraphs(
        &self,
        req: &SceneRequest,
        edits: &[Paragraph],
    ) -> Result<HashMap<String, Removed>> {
        let mut sources = HashMap::<Origin, HashSet<&str>>::new();
        let invalid = || Invalid("Invalid paragraph recovery source");
        for edit in edits {
            if let Some(origin) = edit.restore {
                valid_id(&edit.id)?;
                if !edit.insert
                    || !(1..req.revision).contains(&origin.revision)
                    || !sources.entry(origin).or_default().insert(&edit.id)
                {
                    return Err(invalid());
                }
            }
        }
        // One undo stack holds at most 80 steps. Process one source at a
        // time and retain at most a scene's worth of recovered content.
        if sources.len() > 80 {
            return Err(invalid());
        }
        let mut remaining = paged::SCENE;
        let mut recovered = HashMap::new();
        for (origin, mut wanted) in sources {
            let (_, blob) = self.revision_bytes(&req.id, Some(origin.revision), true)?;
            let previous = if paged::is_paged(&blob) {
                let manifest = Manifest::open(&self.0, &req.id, &blob)?.ok_or(Corrupt)?;
                if origin.position >= manifest.count {
                    return Err(invalid());
                }
                self.read_member_at(&req.id, &manifest, origin.position, 0)?
            } else {
                self.snapshot(&req.id, Some(origin.revision), true)?
                    .scenes
                    .into_iter()
                    .nth(origin.position)
                    .ok_or_else(invalid)?
            };
            if previous.id != req.scene_id || previous.omitted {
                return Err(invalid());
            }
            let partners = screenplay::partners(&previous);
            for (i, block) in previous.blocks.iter().enumerate() {
                if !wanted.remove(block.id.as_str()) {
                    continue;
                }
                let cue = direction(&previous.blocks[..i]);
                remaining = remaining
                    .checked_sub(serde_json::to_vec(block).map_err(|_| Corrupt)?.len())
                    .ok_or(Invalid("Recovered paragraphs exceed the scene size limit"))?;
                let row = Removed {
                    block: block.clone(),
                    direction: cue.to_owned(),
                    partner: partners.get(i).copied().flatten().map(str::to_owned),
                };
                if recovered.insert(block.id.clone(), row).is_some() {
                    return Err(invalid());
                }
            }
            if !wanted.is_empty() {
                return Err(invalid());
            }
        }
        Ok(recovered)
    }
}

fn direction(blocks: &[Block]) -> &str {
    blocks
        .last()
        .filter(|b| b.kind == Kind::Parenthetical)
        .map_or("", |b| b.text.trim())
}

fn rewrite(
    mut scene: Scene,
    edits: Vec<Paragraph>,
    removed: Vec<String>,
    mut recovered: HashMap<String, Removed>,
) -> Result<Scene> {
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
    let mut seen = HashSet::new();
    let mut restored_partners = HashMap::new();
    let mut next = Vec::with_capacity(edits.len());
    for Paragraph {
        id,
        insert,
        restore,
        kind,
        speaker,
        text,
    } in edits
    {
        valid_id(&id)?;
        if insert && originals.contains_key(id.as_str()) {
            return Err(Invalid("Expected a new paragraph ID"));
        }
        let (mut block, changed_direction) = if restore.is_some() {
            let prior = recovered.remove(&id).ok_or(Corrupt)?;
            if let Some(partner) = prior.partner {
                restored_partners.insert(id, partner);
            }
            (
                prior.block,
                kind == Kind::Dialogue && prior.direction != direction(&next),
            )
        } else if insert {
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
        } else {
            let Some(&i) = originals.get(id.as_str()) else {
                return Err(unknown);
            };
            if !seen.insert(i) {
                return Err(unknown);
            }
            (
                scene.blocks[i].clone(),
                kind == Kind::Dialogue && direction(&scene.blocks[..i]) != direction(&next),
            )
        };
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
        let changed = block.text != text || recast || changed_direction;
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
    if !partners.is_empty() || !restored_partners.is_empty() {
        let mut old: HashMap<_, _> = scene
            .blocks
            .iter()
            .zip(partners)
            .filter_map(|(b, partner)| partner.map(|p| (b.id.clone(), p.to_owned())))
            .collect();
        old.extend(restored_partners);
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
        let current = self.select_scene(&mut req, reconcile, |scene, _| scene.clone())?;
        let recovered = self.removed_paragraphs(&req, &blocks)?;
        let mut scene = rewrite(current, blocks, removed, recovered)?;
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
