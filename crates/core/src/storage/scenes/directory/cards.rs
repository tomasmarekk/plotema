//! Scene cards share the same plans and reports as a Full project. A client
//! receives only the fields used on the board, never the source document.
mod conversation;
use super::super::{INSERT, LOOKUP, encode_manifest, paged, put_group, read_scene};
use super::{Directory, Entry, TABLE, continuity, decode_group, write};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    assets::Asset,
    card_order::{self, Order},
    card_report,
    model::{OutlineItem, Project, Scene, Status, valid_id},
    parse, scene_insert,
    storage::Commit,
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    id: String,
    revision: i64,
    offset: usize,
    #[serde(default)]
    structure: bool,
    #[serde(default)]
    conversation: bool,
    #[serde(default)]
    delivery: bool,
    #[serde(default)]
    planning: bool,
    #[serde(default)]
    comparison: bool,
}

// Histories index into the saved arrays, including unplaced events. Keep
// their order and the labels the comparison needs, without editorial text.
fn comparison_catalog(project: &Project, catalog: &mut Value) {
    let characters: Vec<_> = project
        .characters
        .iter()
        .map(|c| json!({"id":c.id,"name":c.name}))
        .collect();
    let objectives: Vec<_> = project
        .objectives
        .iter()
        .flatten()
        .map(|o| {
            let stages: Vec<_> = o
                .stages
                .iter()
                .map(|s| json!({"id":s.id,"title":s.title}))
                .collect();
            json!({"id":o.id,"title":o.title,"stages":stages})
        })
        .collect();
    let mut arcs = Vec::new();
    for arc in project.character_arcs.iter().flatten() {
        let points: Vec<_> = arc
            .points
            .iter()
            .map(|p| json!({"id":p.id,"title":p.title,"value":p.value,"expected":p.expected}))
            .collect();
        arcs.push(json!({
            "id":arc.id,"characterId":arc.character_id,"title":arc.title,
            "initial":arc.initial,"points":points
        }));
    }
    let relationships: Vec<_> = project
        .relationships
        .iter()
        .flatten()
        .map(|r| {
            let turns: Vec<_> = r
                .turns
                .iter()
                .flatten()
                .map(|t| json!({"label":t.label,"tone":t.tone}))
                .collect();
            json!({"id":r.id,"from":r.from,"to":r.to,"label":r.label,"tone":r.tone,"turns":turns})
        })
        .collect();
    let facts: Vec<_> = project
        .facts
        .iter()
        .flatten()
        .map(|f| json!({"id":f.id,"title":f.title,"initial":f.initial,"events":f.events}))
        .collect();
    let mut tracks = Vec::new();
    let mut used = HashSet::new();
    for track in project.world_tracks.iter().flatten() {
        used.insert(&track.entry_id);
        let states: Vec<_> = track
            .states
            .iter()
            .map(|s| json!({"id":s.id,"label":s.label}))
            .collect();
        let events: Vec<_> = track
            .events
            .iter()
            .map(|e| json!({"id":e.id,"blockId":e.block_id,"expected":e.expected,"next":e.next}))
            .collect();
        tracks.push(json!({
            "id":track.id,"entryId":track.entry_id,"title":track.title,
            "initial":track.initial,"states":states,"events":events
        }));
    }
    let entries: Vec<_> = project
        .world
        .iter()
        .flat_map(|w| &w.entries)
        .filter(|e| used.contains(&e.id))
        .map(|e| json!({"id":e.id,"name":e.name}))
        .collect();
    catalog["characters"] = Value::Array(characters);
    catalog["objectives"] = Value::Array(objectives);
    catalog["characterArcs"] = Value::Array(arcs);
    catalog["relationships"] = Value::Array(relationships);
    catalog["facts"] = Value::Array(facts);
    catalog["worldTracks"] = Value::Array(tracks);
    catalog["world"] = json!({"entries":entries});
}

fn row(scene: &Scene, read: &Read, anchors: Option<&HashSet<&str>>) -> Value {
    let structure = read.structure || read.conversation || read.delivery || read.planning;
    let choices: Vec<_> = scene
        .choices
        .iter()
        .map(|c| {
            let mut item = json!({"id":c.id,"target":c.target,"label":c.label});
            if structure {
                // Rule labels depend on the language and locally edited scene
                // names. Send just the inputs to the shared formatter.
                item["condition"] = json!(c.condition);
                item["effect"] = json!(c.effect);
                if c.once {
                    item["once"] = json!(true);
                }
                if let Some(logic) = &c.logic {
                    item["logic"] = json!(logic);
                }
                if let Some(prior) = &c.prior {
                    item["prior"] = json!(prior);
                }
            }
            item
        })
        .collect();
    if read.delivery || read.planning {
        let mut result = json!({"stats":{"id":scene.id},"scene":{
            "id":scene.id, "title":scene.title,"heading":scene.heading,
            "productionNumber":scene.production_number,"blocks":[],"choices":choices
        }});
        if read.planning {
            if let Some(anchors) = anchors {
                let blocks = scene
                    .blocks
                    .iter()
                    .enumerate()
                    .filter(|(_, b)| anchors.contains(b.id.as_str()))
                    .map(|(i, b)| json!({"id":b.id,"lineIndex":i}))
                    .collect();
                result["scene"]["blocks"] = Value::Array(blocks);
            }
            return result;
        }
        let locales = scene
            .blocks
            .iter()
            .filter_map(|b| b.meta.as_ref()?.translations.as_ref())
            .chain(scene.choices.iter().filter_map(|c| c.translations.as_ref()))
            .flat_map(|t| t.keys())
            .collect::<std::collections::BTreeSet<_>>();
        result["locales"] = json!(locales);
        result["scene"]["omitted"] = json!(scene.omitted);
        return result;
    }
    if read.conversation {
        // Only a short sample is needed in the topic list. The inspector
        // reads the chosen destination at the same revision.
        let sample = scene.blocks.iter().find(|b| !b.text.trim().is_empty());
        let first = scene.blocks.iter().find(|b| !b.speaker.is_empty());
        let blocks: Vec<_> = sample
            .into_iter()
            .map(|b| {
                json!({
                    "id":b.id,"kind":b.kind,"speaker":b.speaker,
                    "text":b.text.chars().take(420).collect::<String>()
                })
            })
            .collect();
        return json!({"stats":card_report::measure(scene),"scene":{
            "id":scene.id, "title":scene.title,"heading":scene.heading,
            "status":scene.status,"section":scene.section, "omitted":scene.omitted,
            "productionNumber":scene.production_number,"blocks":blocks,"choices":choices,
            "sourceBlockCount":scene.blocks.len(), "firstSpeaker":first.map(|b| &b.speaker)
        }});
    }
    // Match the three-line preview on the wall. Participants must include
    // speakers and listeners from later lines, even in a very long scene.
    let mut seen = HashSet::new();
    let cast: Vec<_> = scene
        .cast_ids
        .iter()
        .flatten()
        .chain(scene.blocks.iter().flat_map(|b| {
            std::iter::once(&b.speaker).chain(b.meta.as_ref().and_then(|m| m.listener.as_ref()))
        }))
        .filter(|id| !id.is_empty() && seen.insert(*id))
        .collect();
    let preview: Vec<_> = scene.blocks.iter().filter(|b|!b.text.is_empty()).take(3)
        .map(|b|json!({"id":b.id,"kind":b.kind,"speaker":b.speaker,"text":b.text.chars().take(420).collect::<String>()})).collect();
    let mut result = json!({"stats":card_report::measure(scene),"scene":{
        "id":scene.id, "title":scene.title,"heading":scene.heading, "synopsis":scene.synopsis,
        "status":scene.status,"section":scene.section, "omitted":scene.omitted,
        "productionNumber":scene.production_number,"locationId":scene.location_id,
        "castIds":cast,"assetIds":scene.asset_ids,"storylineIds":scene.storyline_ids,
        "blocks":preview,"choices":choices
    }});
    if structure {
        result["scene"]["notes"] = json!(scene.notes);
        // Full Structure counts whitespace-delimited tokens, while the
        // card report uses Unicode word boundaries for production estimates.
        let boundary = |c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}';
        let words = scene
            .blocks
            .iter()
            .map(|b| b.text.split(boundary).filter(|w| !w.is_empty()).count())
            .sum::<usize>();
        result["stats"]["words"] = json!(words);
    }
    result
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    id: String,
    revision: i64,
    order: Option<Order>,
    conversation: Option<conversation::Plan>,
    outline: Option<Vec<OutlineItem>>,
    #[serde(default)]
    edits: Vec<Edit>,
    #[serde(default)]
    assets: Vec<Asset>,
    #[serde(default)]
    placements: Vec<Placement>,
    start_scene_id: Option<String>,
    #[serde(default)]
    notes: Vec<Note>,
    #[serde(default)]
    continuations: Vec<Continuation>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Edit {
    id: String,
    new_line_id: Option<String>,
    title: Option<String>,
    heading: Option<String>,
    synopsis: Option<String>,
    status: Option<Status>,
    asset_ids: Option<Vec<String>>,
    storyline_ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Placement {
    story_id: String,
    beat_id: String,
    scene_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Note {
    id: String,
    before: String,
    after: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Continuation {
    source: String,
    id: String,
    target: String,
}

fn chapters(
    items: &[OutlineItem],
    section: Option<&str>,
    scenes: &mut HashMap<String, Scene>,
    output: &mut Vec<Scene>,
) -> Result<()> {
    for node in items {
        match node {
            OutlineItem::Scene { id } => {
                let mut scene = scenes
                    .remove(id)
                    .ok_or(Invalid("Unknown or repeated scene in outline"))?;
                scene.section = section.map(str::to_owned);
                output.push(scene);
            }
            OutlineItem::Group {
                title, children, ..
            } => chapters(children, Some(title), scenes, output)?,
        }
    }
    Ok(())
}

impl Save {
    fn prepare(self, mut project: Project, touched: &mut HashSet<String>) -> Result<Project> {
        if self.order.is_some() || self.conversation.is_some() {
            if self.outline.is_some()
                || !self.edits.is_empty()
                || !self.assets.is_empty()
                || !self.placements.is_empty()
                || self.start_scene_id.is_some()
                || !self.notes.is_empty()
                || !self.continuations.is_empty()
            {
                return Err(Invalid("Apply a card plan separately from edits"));
            }
            return match (self.order, self.conversation) {
                (Some(order), None) => card_order::arranged(project, order, true),
                (None, Some(plan)) => plan.apply(project, touched),
                _ => Err(Invalid("Apply a conversation separately from card order")),
            };
        }
        let first = project.scenes[0].id.clone();
        let mut positions: HashMap<_, _> = project
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id.clone(), i))
            .collect();
        let existing = project.scenes.len();
        for edit in self.edits {
            if !touched.insert(edit.id.clone()) {
                return Err(Invalid("Duplicate scene card"));
            }
            if let Some(line) = edit.new_line_id {
                if self.outline.is_none()
                    || positions
                        .insert(edit.id.clone(), project.scenes.len())
                        .is_some()
                {
                    return Err(Invalid(
                        "New cards need a unique scene and outline position",
                    ));
                }
                valid_id(&line)?;
                let mut scene = scene_insert::blank_scene(String::new(), String::new())?;
                scene.id = edit.id.clone();
                scene.blocks[0].id = line;
                project.scenes.push(scene);
            }
            let scene = &mut project.scenes[*positions.get(&edit.id).ok_or(NotFound)?];
            if let Some(title) = edit.title {
                scene.title = title;
            }
            if let Some(heading) = edit.heading {
                scene.heading = heading;
            }
            if let Some(synopsis) = edit.synopsis {
                scene.synopsis = synopsis;
            }
            if let Some(status) = edit.status {
                scene.status = status;
            }
            if let Some(files) = edit.asset_ids {
                scene.asset_ids = Some(files);
            }
            if let Some(stories) = edit.storyline_ids {
                scene.storyline_ids = Some(stories);
            }
        }
        let mut noted = HashSet::new();
        for note in self.notes {
            let at = *positions.get(&note.id).ok_or(NotFound)?;
            let scene = &mut project.scenes[at];
            if !noted.insert(at) || scene.notes != note.before {
                return Err(Conflict);
            }
            touched.insert(note.id);
            scene.notes = note.after;
        }
        for link in self.continuations {
            let at = *positions.get(&link.source).ok_or(NotFound)?;
            let target = *positions.get(&link.target).ok_or(NotFound)?;
            if target < existing || at == target || !project.scenes[at].choices.is_empty() {
                return Err(Invalid("Only link an open end to a newly inserted scene"));
            }
            touched.insert(link.source);
            project.scenes[at]
                .choices
                .push(scene_insert::continuation(link.id, link.target));
        }
        if let Some(start) = self.start_scene_id {
            project.start_scene_id = Some(start);
        }
        for link in self.placements {
            let at = *positions.get(&link.scene_id).ok_or(NotFound)?;
            if at < existing
                || !project.scenes[at]
                    .storyline_ids
                    .iter()
                    .flatten()
                    .any(|id| *id == link.story_id)
            {
                return Err(Invalid(
                    "Only attach a loose beat to a new card in its storyline",
                ));
            }
            let beat = project
                .storylines
                .iter_mut()
                .flatten()
                .find(|s| s.id == link.story_id)
                .and_then(|s| s.beats.iter_mut().find(|b| b.id == link.beat_id))
                .ok_or(NotFound)?;
            if beat.scene_id.is_some() || beat.anchor.is_some() {
                return Err(Conflict);
            }
            beat.scene_id = Some(link.scene_id);
        }
        if !self.assets.is_empty() {
            project.assets.get_or_insert_default().extend(self.assets);
        }
        if let Some(tree) = self.outline {
            let mut remaining = project
                .scenes
                .drain(..)
                .map(|s| (s.id.clone(), s))
                .collect();
            chapters(&tree, None, &mut remaining, &mut project.scenes)?;
            if !remaining.is_empty() {
                return Err(Invalid("Include every scene in the outline"));
            }
            if project.start_scene_id.is_none() && project.scenes[0].id != first {
                project.start_scene_id = Some(first);
            }
            project.outline = Some(tree);
        }
        Ok(project)
    }
}

impl Store {
    pub(crate) fn script_cards(&self, payload: Value) -> Result<Value> {
        let mut read: Read = parse(payload)?;
        let Read {
            ref id,
            revision,
            offset,
            ..
        } = read;
        if read.comparison && read.planning {
            return Err(Invalid("Choose one card projection for comparison"));
        }
        read.planning |= read.comparison;
        if read.planning && (read.structure || read.conversation || read.delivery) {
            return Err(Invalid("Choose one card projection for planning"));
        }
        let (_, directory, project) = self.read_script_metadata(id, revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let total = directory.count();
        if offset >= total {
            return Err(NotFound);
        }
        let mut bytes = 0;
        let mut rows = Vec::new();
        let anchors = read
            .comparison
            .then(|| continuity::anchors(&project).collect());
        for at in offset..total.min(offset + 256) {
            let card = row(
                &self.read_member_at(id, manifest, at, 0)?,
                &read,
                anchors.as_ref(),
            );
            bytes += serde_json::to_vec(&card).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > 1024 * 1024 {
                break;
            }
            rows.push(card);
        }
        let mut page =
            json!({"id":id,"revision":revision,"offset":offset,"total":total,"rows":rows});
        if offset == 0 {
            if read.planning || read.delivery {
                let variables = project
                    .variables
                    .iter()
                    .flatten()
                    .map(crate::runtime::Variable::from)
                    .collect::<Vec<_>>();
                page["catalog"] = json!({"id":id,"revision":revision,"paged":true,"title":project.title,
                    "updatedAt":project.updated_at,"startSceneId":project.start_scene_id,
                    "variables":variables
                });
                if read.planning {
                    if read.comparison {
                        comparison_catalog(&project, &mut page["catalog"]);
                    }
                    return Ok(page);
                }
            }
            let characters: Vec<_> = project
                .characters
                .iter()
                .map(|p| json!({"id":p.id,"name":p.name,"color":p.color}))
                .collect();
            if read.delivery {
                let mut tags = std::collections::BTreeSet::new();
                let objectives = project.objectives.iter().flatten().map(|o| {
                    tags.extend(o.translations.iter().flat_map(|m|m.keys()));
                    let stages = o.stages.iter().map(|s| {
                        tags.extend(s.translations.iter().flat_map(|m|m.keys()));
                        json!({"id":s.id,"title":s.title,"text":s.text.chars().take(420).collect::<String>()})
                    }).collect::<Vec<_>>();
                    json!({"id":o.id,"title":o.title,"stages":stages})
                }).collect::<Vec<_>>();
                page["locales"] = json!(tags);
                page["catalog"]["characters"] = json!(characters);
                page["catalog"]["objectives"] = json!(objectives);
                return Ok(page);
            }
            if read.conversation {
                page["catalog"] = json!({"id":id,"revision":revision,"paged":true,"title":project.title,
                    "updatedAt":project.updated_at,"startSceneId":project.start_scene_id,
                    "outline":project.outline,"characters":characters,"variables":project.variables.as_deref().unwrap_or_default()
                });
                return Ok(page);
            }
            let locations: Vec<_> = project
                .locations
                .iter()
                .flatten()
                .map(|l| json!({"id":l.id,"name":l.name}))
                .collect();
            page["catalog"] = json!({"id":id,"revision":revision,"paged":true,"title":project.title,
                "updatedAt":project.updated_at,"startSceneId":project.start_scene_id,
                "outline":project.outline,"characters":characters,"locations":locations,
                "assets":project.assets.as_deref().unwrap_or_default(),"storylines":project.storylines.as_deref().unwrap_or_default()
            });
            if read.structure {
                let variables: Vec<_> = project
                    .variables
                    .iter()
                    .flatten()
                    .map(|v| json!({"id":v.id,"name":v.name,"kind":v.kind,"options":v.options}))
                    .collect();
                page["catalog"]["variables"] = json!(variables);
            }
        }
        Ok(page)
    }

    pub(crate) fn save_script_cards(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let input: Save = parse(payload)?;
        self.revise_scene_headers(input.id.clone(), input.revision, caller, |p, touched| {
            input.prepare(p, touched)
        })
    }

    // Cards, atlas, presence and screenplay setup share one authenticated revision. Only patch
    // approved scene fields on original records, including translations.
    pub(crate) fn revise_scene_headers(
        &self,
        id: String,
        revision: i64,
        caller: Caller<'_>,
        prepare: impl FnOnce(Project, &mut HashSet<String>) -> Result<Project>,
    ) -> Result<Value> {
        let (head, directory, mut previous, metadata) = self.script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let db = &self.0;
        let checked = paged::verify(db, &id, revision, &head.blob, |_| Ok(()))?;
        let original: HashMap<_, _> = checked
            .project
            .scenes
            .iter()
            .zip(manifest.keys())
            .map(|(scene, key)| (scene.id.clone(), (*key, scene.section.clone())))
            .collect();
        let mut touched = HashSet::new();
        let mut production_lines = Vec::new();
        let mut next = prepare(checked.project, &mut touched)?;
        next.validate_paged()?;
        self.require_media(&next, caller)?;
        let scenes = std::mem::take(&mut next.scenes);
        let mut changed = next.encoded()? != metadata;
        let mut size = checked.size.checked_sub(metadata.len()).ok_or(Corrupt)?;
        let mut source = checked.source;
        let mut entries = Vec::with_capacity(scenes.len());
        let mut keys = Vec::with_capacity(scenes.len());
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let mut insert = db.prepare_cached(INSERT)?;
        for (i, card) in scenes.into_iter().enumerate() {
            entries.push(Entry::new(&card, i, 0));
            let original_scene = original.get(&card.id);
            let mut record_menu = false;
            let scene = if let Some((key, section)) = original_scene {
                if *section == card.section && !touched.contains(&card.id) {
                    keys.push(*key);
                    continue;
                }
                // The verified projection omits translations. Patch only the
                // approved fields on the original authenticated scene.
                let old = read_scene(&mut lookup, &id, key, paged::SCENE)?.ok_or(Corrupt)?;
                let mut scene = decode_group(&old)?.pop().ok_or(Corrupt)?;
                if scene.id != card.id {
                    return Err(Corrupt);
                }
                size = size.checked_sub(old.len()).ok_or(Corrupt)?;
                source = source
                    .checked_sub(paged::source_size(&scene)?)
                    .ok_or(Corrupt)?;
                if scene.production_number != card.production_number
                    || scene.omitted != card.omitted
                    || scene.page_break_before != card.page_break_before
                {
                    production_lines.extend(scene.blocks.iter().map(|b| b.id.clone()));
                    production_lines.extend(scene.choices.iter().map(|c| c.id.clone()));
                }
                // The verified projection omits translations. Recover them
                // by choice ID, even when a new topic precedes an old one.
                if scene.choices.len() != card.choices.len()
                    || scene
                        .choices
                        .iter()
                        .zip(&card.choices)
                        .any(|(a, b)| a.id != b.id || a.once != b.once || a.target != b.target)
                {
                    record_menu = true;
                    // Keep the old header without decoding or copying the manuscript again.
                    let blocks = std::mem::take(&mut scene.blocks);
                    previous.scenes.push(scene.clone());
                    scene.blocks = blocks;
                    let mut stored: HashMap<_, _> =
                        scene.choices.drain(..).map(|c| (c.id.clone(), c)).collect();
                    for mut c in card.choices {
                        if let Some(original) = stored.remove(&c.id) {
                            c.translations = original.translations;
                            if c.target != original.target {
                                crate::line_history::review_choice_translations(&mut c);
                            }
                        }
                        scene.choices.push(c);
                    }
                    if !stored.is_empty() {
                        return Err(Corrupt);
                    }
                }
                scene.cast_ids = card.cast_ids;
                scene.production_number = card.production_number;
                scene.omitted = card.omitted;
                scene.page_break_before = card.page_break_before;
                scene.section = card.section;
                scene.title = card.title;
                scene.heading = card.heading;
                scene.synopsis = card.synopsis;
                scene.notes = card.notes;
                scene.location_id = card.location_id;
                scene.floor_id = card.floor_id;
                scene.pin = card.pin;
                scene.status = card.status;
                scene.asset_ids = card.asset_ids;
                scene.storyline_ids = card.storyline_ids;
                scene
            } else {
                size += 1; // separator between scene records
                card
            };
            let data = serde_json::to_vec(&scene).map_err(|_| Corrupt)?;
            if data.len() > paged::SCENE {
                return Err(Invalid("A scene exceeds 4 MiB"));
            }
            size += data.len();
            source += paged::source_size(&scene)?;
            let key = Sha256::digest(&data).into();
            if original_scene.is_none_or(|(before, _)| *before != key) {
                self.check_scene_writer(&id, &scene.id, caller)?;
                put_group(&mut lookup, &mut insert, &id, &key, &data)?;
                changed = true;
            }
            keys.push(key);
            if original_scene.is_none() {
                next.scenes.push(scene);
            } else if record_menu {
                let mut after = scene;
                after.blocks.clear();
                next.scenes.push(after);
            }
        }
        if changed {
            self.advance(&mut next)?;
            let inserted = std::mem::take(&mut next.scenes);
            let encoded = next.encoded()?;
            if encoded.len() > paged::METADATA
                || size + encoded.len() > paged::TOTAL
                || source > paged::SOURCE
            {
                return Err(Invalid("Scene changes exceed the paged script limits"));
            }
            let mut body = paged::start_manifest(&encoded, keys.len())?;
            for key in keys {
                body.extend_from_slice(&key);
            }
            body.extend_from_slice(&encoded);
            let blob = encode_manifest(db, &id, &body, true)?;
            write(db, TABLE, &id, &blob, &entries)?;
            next.scenes = inserted;
            self.publish_head(&next, Commit::Save)?;
            self.record_revision(&next, Some(&previous), Commit::Save, caller, &blob)?;
            if !production_lines.is_empty() {
                crate::line_history::production(db, &next, &production_lines)?;
            }
        }
        Ok(json!({"id":id,"revision":next.revision,"updatedAt":next.updated_at}))
    }
}
