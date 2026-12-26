//! Edit an ordered sequence of script paragraphs without accepting any
//! client-supplied production data. A missing row is never an implicit delete.
use super::{
    Manifest, SceneRequest, SceneSave, paged, paragraph_links::Links, reading::decode_header,
    receipts::Attempt, result,
};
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
    #[serde(default)]
    choice_labels: Vec<ChoiceLabel>,
    removed: Vec<String>,
    #[serde(default)]
    update_links: bool,
}

// Only wording belongs to the scene draft. Branch targets, conditions,
// order and translated text remain owned by the stored choice.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChoiceLabel {
    id: String,
    label: String,
}

fn relabel(scene: &mut Scene, edits: Vec<ChoiceLabel>) -> Result<()> {
    if edits.is_empty() {
        return Ok(());
    }
    let invalid = Invalid("Unknown or repeated choice in scene");
    if edits.len() > scene.choices.len() {
        return Err(invalid);
    }
    let mut pending = HashMap::with_capacity(edits.len());
    for edit in edits {
        if pending.insert(edit.id, edit.label).is_some() {
            return Err(invalid);
        }
    }
    for choice in &mut scene.choices {
        if let Some(label) = pending.remove(&choice.id) {
            choice.label = label;
        }
    }
    if !pending.is_empty() {
        return Err(invalid);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Paragraph {
    id: String,
    #[serde(default)]
    insert: bool,
    restore: Option<Origin>,
    kind: Kind,
    speaker: String,
    text: String,
    #[serde(default, deserialize_with = "present")]
    text_edits: Option<Vec<emphasis::TextEdit>>,
    #[serde(default)]
    emphasis: Vec<emphasis::Emphasis>,
    cue_extension: Option<String>,
}

// Only absence selects the legacy remap. A supplied null is not an edit list.
fn present<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    input: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(input).map(Some)
}

// Restore production fields only from a prior immutable scene of this
// project. The ordinary save path still checks the current cast, assets,
// paragraph identities, story references and write reservation.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Origin {
    revision: i64,
    position: usize,
    #[serde(default, deserialize_with = "present")]
    text_edits: Option<Vec<emphasis::TextEdit>>,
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
        mut links: Option<&mut Links>,
    ) -> Result<HashMap<String, Removed>> {
        let mut sources = HashMap::<(i64, usize), HashSet<&str>>::new();
        let invalid = || Invalid("Invalid paragraph recovery source");
        for edit in edits {
            if let Some(origin) = &edit.restore {
                valid_id(&edit.id)?;
                let source = (origin.revision, origin.position);
                if !edit.insert
                    || !(1..req.revision).contains(&origin.revision)
                    || !sources.entry(source).or_default().insert(&edit.id)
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
        for ((revision, position), mut wanted) in sources {
            let (_, blob) = self.revision_bytes(&req.id, Some(revision), true)?;
            let previous = if paged::is_paged(&blob) {
                let manifest = Manifest::open(&self.0, &req.id, &blob)?.ok_or(Corrupt)?;
                if position >= manifest.count {
                    return Err(invalid());
                }
                if let Some(links) = &mut links {
                    links.remember(
                        decode_header(&req.id, revision, &manifest)?,
                        &req.scene_id,
                        &wanted,
                    )?;
                }
                self.read_member_at(&req.id, &manifest, position, 0)?
            } else {
                let mut project = self.snapshot(&req.id, Some(revision), true)?;
                let scenes = std::mem::take(&mut project.scenes);
                if let Some(links) = &mut links {
                    links.remember(project, &req.scene_id, &wanted)?;
                }
                scenes.into_iter().nth(position).ok_or_else(invalid)?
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
        mut text_edits,
        emphasis,
        cue_extension,
    } in edits
    {
        valid_id(&id)?;
        if insert && originals.contains_key(id.as_str()) {
            return Err(Invalid("Expected a new paragraph ID"));
        }
        if insert && text_edits.is_some() {
            return Err(Invalid("Text edits require an existing paragraph"));
        }
        // Only a new paragraph owns its initial formatting. Existing and
        // restored cues keep their server-side marks and delivery notation.
        if (!insert || restore.is_some()) && (!emphasis.is_empty() || cue_extension.is_some()) {
            return Err(Invalid("Formatting requires a new paragraph"));
        }
        let (mut block, changed_direction) = if let Some(origin) = restore {
            let prior = recovered.remove(&id).ok_or(Corrupt)?;
            // These offsets refer to this immutable block before the cut.
            text_edits = origin.text_edits;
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
                emphasis,
                page_break_before: false,
                cue_extension,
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
        if let Some(edits) = text_edits {
            block.emphasis = emphasis::remap_edits(&block.emphasis, &block.text, &text, &edits)?;
        } else if block.text != text {
            block.emphasis = emphasis::remap(&block.emphasis, &block.text, &text);
        }
        if changed {
            block.text = text;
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

    pub(crate) fn save_script_scene(
        &self,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        // Parse exactly one optional companion. A generic saveScenes call
        // still cannot supply two arbitrary paged scene snapshots.
        let other: Option<Edit> = payload
            .as_object_mut()
            .and_then(|object| object.remove("companion"))
            .map(parse)
            .transpose()?;
        let edit: Edit = parse(payload)?;
        if let Some(other) = &other {
            if other.id != edit.id
                || other.revision != edit.revision
                || other.scene_id == edit.scene_id
                || other.position == edit.position
                || other.reconcile != edit.reconcile
                || other.attempt.is_some() != edit.attempt.is_some()
                || other
                    .attempt
                    .as_ref()
                    .zip(edit.attempt.as_ref())
                    .is_some_and(|(a, b)| a.same_editor(b))
            {
                return Err(Invalid("Invalid companion scene"));
            }
            // Removing a line in one pane cannot authorize an insert with
            // its ID but without its original production data in the other.
            let removed: HashSet<_> = edit.removed.iter().chain(&other.removed).collect();
            if edit
                .blocks
                .iter()
                .chain(&other.blocks)
                .any(|b| removed.contains(&b.id))
            {
                return Err(Invalid("Cannot transfer paragraph IDs between drafts"));
            }
        }
        let revision = edit.revision;
        let mut links = Links::default();
        let (first, scene) = self.prepare_writing(edit, caller, &mut links)?;
        let mut scenes = vec![scene];
        let second = if let Some(other) = other {
            let (second, scene) = self.prepare_writing(other, caller, &mut links)?;
            if first.req.revision != second.req.revision {
                return Err(crate::Error::Conflict);
            }
            scenes.push(scene);
            Some(second)
        } else {
            None
        };
        let saved = self.save_scene_batch(
            SceneSave {
                id: first.req.id.clone(),
                revision: first.req.revision,
                scenes,
                reconcile: false,
            },
            caller,
            Some(&links),
        )?;
        let head = saved["revision"].as_i64().ok_or(Corrupt)?;
        let mut result = self.writing_receipt(first, revision, head, caller)?;
        if let Some(second) = second {
            result["companion"] = self.writing_receipt(second, revision, head, caller)?;
        }
        Ok(result)
    }

    fn prepare_writing(
        &self,
        edit: Edit,
        caller: Caller<'_>,
        links: &mut Links,
    ) -> Result<(Writing, Scene)> {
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
            choice_labels,
            removed,
            update_links,
        } = edit;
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
        if update_links {
            links.detach.extend(removed.iter().cloned());
        }
        let recovered = self.removed_paragraphs(&req, &blocks, update_links.then_some(links))?;
        let mut scene = rewrite(current, blocks, removed, recovered)?;
        relabel(&mut scene, choice_labels)?;
        scene.title = title;
        scene.heading = heading;
        scene.synopsis = synopsis;
        scene.notes = notes;
        Ok((
            Writing {
                req,
                position,
                attempt,
            },
            scene,
        ))
    }

    fn writing_receipt(
        &self,
        writing: Writing,
        revision: i64,
        head: i64,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Writing {
            mut req,
            position,
            attempt,
        } = writing;
        let reconciled = req.revision != revision;
        req.revision = head;
        if let Some(attempt) = attempt {
            self.record_scene_save(&req, caller, attempt, revision, position, reconciled)?;
        }
        let saved_position = req.position;
        let mut saved = self.at_scene(req, |scene, project| {
            let mut saved = result(scene, project);
            saved["id"] = json!(project.id);
            saved
        })?;
        if reconciled {
            saved["reconciledFrom"] = json!(revision);
            saved["position"] = json!(saved_position);
        }
        Ok(saved)
    }
}

struct Writing {
    req: SceneRequest,
    position: usize,
    attempt: Option<Attempt>,
}
