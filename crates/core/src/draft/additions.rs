//! A revision may add a run of paragraphs or entire scenes. All positions
//! refer to the saved head. Rebuild from the checked source at commit time.
use super::{BAD, Document, Plan, Request, State};
use crate::{
    Error::{Conflict, Invalid},
    Result, Store,
    bible::{aliases, cast_key},
    model::{
        Block, Character, Choice, Kind, LineMeta, MAX_LINES, MAX_SCENES, Project, Scene, Status,
        check_name,
    },
    story_tests,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap, HashSet};
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "lowercase", deny_unknown_fields)]
pub(super) enum Insertion {
    Blocks {
        source: usize,
        start: usize,
        end: usize,
        destination: String,
        at: usize,
    },
    Scene {
        source: usize,
        destination: String,
        before: bool,
        number: Option<String>,
        path: Option<String>,
    },
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Binding {
    source: String,
    existing: Option<String>,
    name: Option<String>,
}

#[derive(Default)]
pub(super) struct Changes {
    pub cues: HashSet<String>,
    pub inserted: HashSet<String>,
    pub paths: HashSet<String>,
    pub report: Option<Value>,
}

fn cast(head: &mut Project, req: &Request) -> Result<HashMap<String, String>> {
    let current: HashSet<_> = head.characters.iter().map(|c| c.id.clone()).collect();
    let mut names: HashSet<_> = head
        .characters
        .iter()
        .flat_map(|c| {
            let other = c
                .profile
                .as_ref()
                .and_then(|p| p.aliases.as_deref())
                .unwrap_or_default();
            std::iter::once(c.name.as_str())
                .chain(aliases(other))
                .map(cast_key)
        })
        .collect();
    let available: HashMap<_, _> = req
        .draft
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c))
        .collect();
    let mut map = HashMap::new();
    for binding in &req.cast {
        let c = available.get(binding.source.as_str()).ok_or(Invalid(BAD))?;
        let id = match (&binding.existing, &binding.name) {
            (Some(id), None) if current.contains(id) => id.clone(),
            (None, Some(name)) => {
                let name = name.trim();
                check_name(name)?;
                if !names.insert(cast_key(name)) {
                    return Err(Invalid(BAD));
                }
                let id = Uuid::new_v4().to_string();
                head.characters.push(Character {
                    id: id.clone(),
                    name: name.into(),
                    color: c.color.clone(),
                    description: String::new(),
                    profile: None,
                });
                id
            }
            _ => return Err(Invalid(BAD)),
        };
        if map.insert(binding.source.clone(), id).is_some() {
            return Err(Invalid(BAD));
        }
    }
    Ok(map)
}

fn cue(block: Option<&Block>) -> &str {
    block
        .filter(|b| b.kind == Kind::Parenthetical)
        .map_or("", |b| b.text.trim())
}

// Gather all runs at a boundary before deciding whether the first existing
// performance after them has acquired or lost a direction.
fn splice(scene: &mut Scene, mut gaps: BTreeMap<usize, Vec<Block>>, changed: &mut Changes) {
    let old = std::mem::take(&mut scene.blocks);
    let mut result = Vec::with_capacity(old.len() + gaps.values().map(Vec::len).sum::<usize>());
    for (i, b) in old.into_iter().enumerate() {
        if let Some(mut run) = gaps.remove(&i) {
            if b.kind == Kind::Dialogue && cue(result.last()) != cue(run.last()) {
                changed.cues.insert(b.id.clone());
            }
            result.append(&mut run);
        }
        result.push(b);
    }
    if let Some((_, mut end)) = gaps.pop_first() {
        result.append(&mut end);
    }
    scene.blocks = result;
}

fn onward(target: String) -> Choice {
    Choice {
        id: Uuid::new_v4().to_string(),
        label: String::new(),
        target,
        condition: String::new(),
        effect: String::new(),
        once: false,
        prior: None,
        logic: None,
        translations: None,
    }
}

fn scene(source: &Scene, blocks: Vec<Block>, number: Option<String>) -> Scene {
    Scene {
        id: source.id.clone(),
        title: source.title.clone(),
        production_number: number,
        omitted: false,
        page_break_before: source.page_break_before,
        section: None,
        heading: source.heading.clone(),
        synopsis: source.synopsis.clone(),
        notes: source.notes.clone(),
        status: Status::Draft,
        blocks,
        choices: Vec::new(),
        shots: Vec::new(),
        storyline_ids: None,
        cast_ids: None,
        location_id: None,
        floor_id: None,
        asset_ids: None,
        pin: None,
    }
}

pub(super) fn insert(
    db: &Store,
    head: &mut Project,
    req: &Request,
    plan: &Plan,
    incoming: &Document<'_>,
    preview: bool,
) -> Result<Changes> {
    let mut changed = Changes::default();
    if req.insertions.is_empty() {
        return Ok(changed);
    }
    let before = head.characters.len();
    let cast = cast(head, req)?;
    let mut used = HashSet::new();
    let destinations: HashMap<_, _> = head
        .scenes
        .iter()
        .enumerate()
        .map(|(i, s)| (s.id.clone(), i))
        .collect();
    let mut lines: HashSet<_> = head
        .scenes
        .iter()
        .flat_map(|s| {
            s.blocks
                .iter()
                .map(|b| b.id.as_str())
                .chain(s.choices.iter().map(|c| c.id.as_str()))
        })
        .collect();
    let mut batches: BTreeMap<usize, BTreeMap<usize, Vec<Block>>> = BTreeMap::new();
    let mut scenes: BTreeMap<usize, Scene> = BTreeMap::new();
    let mut placements: BTreeMap<(usize, bool), Vec<usize>> = BTreeMap::new();
    let mut paths: BTreeMap<&str, Vec<usize>> = BTreeMap::new();
    let mut paragraphs = 0;
    let mut insertions = req.insertions.iter().collect::<Vec<_>>();
    insertions.sort_by_key(|entry| match entry {
        Insertion::Blocks { source, start, .. } => (*source, *start),
        Insertion::Scene { source, .. } => (*source, 0),
    });
    for entry in insertions {
        let (source, destination) = match entry {
            Insertion::Blocks {
                source,
                destination,
                ..
            }
            | Insertion::Scene {
                source,
                destination,
                ..
            } => (*source, destination),
        };
        let input = req
            .draft
            .scenes
            .get(source)
            .filter(|s| !s.omitted)
            .ok_or(Invalid(BAD))?;
        let dest = *destinations.get(destination).ok_or(Invalid(BAD))?;
        let anchor = &head.scenes[dest];
        let (range, status) = match entry {
            Insertion::Blocks { start, end, at, .. }
                if start < end
                    && *end <= input.blocks.len()
                    && *at <= anchor.blocks.len()
                    && !anchor.omitted =>
            {
                (*start..*end, anchor.status)
            }
            Insertion::Scene { .. }
                if plan.scenes.found[source].is_none()
                    && !destinations.contains_key(&input.id)
                    && !scenes.contains_key(&source) =>
            {
                (0..input.blocks.len(), Status::Draft)
            }
            _ => return Err(Invalid(BAD)),
        };
        paragraphs += range.len();
        if paragraphs > MAX_LINES || scenes.len() > MAX_SCENES {
            return Err(Invalid(BAD));
        }
        let offset = incoming.spans[source].blocks.start;
        let mut blocks = Vec::with_capacity(range.len());
        for index in range {
            let b = &input.blocks[index];
            if plan.rows[offset + index].state != State::Added
                || !lines.insert(&b.id)
                || b.text.len() > 65_536
                || b.text
                    .chars()
                    .any(|c| c.is_control() && !matches!(c, '\n' | '\t'))
            {
                return Err(Invalid(BAD));
            }
            changed.inserted.insert(b.id.clone());
            let speaker = if b.speaker.is_empty() {
                String::new()
            } else {
                used.insert(b.speaker.as_str());
                cast.get(&b.speaker).ok_or(Invalid(BAD))?.clone()
            };
            blocks.push(Block {
                id: b.id.clone(),
                kind: b.kind,
                speaker,
                text: b.text.clone(),
                emphasis: b.emphasis.clone(),
                page_break_before: b.page_break_before,
                cue_extension: b.cue_extension.clone(),
                dual_with: b.dual_with.clone(),
                timing: None,
                meta: (!matches!(status, Status::Draft)).then(|| LineMeta {
                    status: Some(Status::Draft),
                    ..LineMeta::default()
                }),
            });
        }
        // A reference outside the copied passage must never pair a new voice
        // with an unrelated performance in the receiving script.
        if blocks.iter().any(|b| b.dual_with.is_some()) {
            let ids: HashSet<_> = blocks.iter().map(|b| b.id.clone()).collect();
            for b in &mut blocks {
                b.dual_with = b.dual_with.take().filter(|id| ids.contains(id));
            }
        }
        match entry {
            Insertion::Blocks { at, .. } => batches
                .entry(dest)
                .or_default()
                .entry(*at)
                .or_default()
                .extend(blocks),
            Insertion::Scene {
                before,
                number,
                path,
                ..
            } => {
                if let Some(path) = path {
                    paths.entry(path).or_default().push(source)
                }
                scenes.insert(source, scene(input, blocks, number.clone()));
                placements.entry((dest, !before)).or_default().push(source);
            }
        }
    }
    if used.len() != cast.len() {
        return Err(Invalid(BAD));
    }
    drop(lines);
    for (index, gaps) in batches {
        splice(&mut head.scenes[index], gaps, &mut changed)
    }
    if !paths.is_empty() {
        // Keep the existing choice, including conditions and effects. The last
        // new scene always continues to its former destination.
        for s in &mut head.scenes {
            for c in &mut s.choices {
                if let Some(chain) = paths.remove(c.id.as_str()) {
                    if s.omitted {
                        return Err(Invalid(BAD));
                    }
                    changed.paths.insert(c.id.clone());
                    for index in chain.into_iter().rev() {
                        let new = scenes.get_mut(&index).ok_or(Invalid(BAD))?;
                        new.choices
                            .push(onward(std::mem::replace(&mut c.target, new.id.clone())));
                    }
                }
            }
        }
        if !paths.is_empty() {
            return Err(Invalid(BAD));
        }
    }
    let count = scenes.len();
    // At one anchor insert "after" before "before". Descending positions
    // preserve every index and the outline branch of its chosen anchor.
    for ((index, after), group) in placements.into_iter().rev() {
        let additions = group
            .into_iter()
            .map(|i| scenes.remove(&i).ok_or(Invalid(BAD)))
            .collect::<Result<Vec<_>>>()?;
        head.insert_scenes(index, !after, additions)?;
    }
    let routes = changed.paths.iter().map(String::as_str).collect();
    let tests = if changed.paths.is_empty() {
        json!([])
    } else {
        story_tests::crossings(&db.0, &head.id, &routes)?
    };
    // Tests have their own versions. A reviewer must see updated crossing
    // counts even if no one has edited the script since the previous preview.
    let stamp = STANDARD.encode(Sha256::digest(
        serde_json::to_vec(&(req, &tests)).map_err(|_| Invalid(BAD))?,
    ));
    if !preview && req.stamp.as_ref() != Some(&stamp) {
        return Err(Conflict);
    }
    let mut cues = changed.cues.iter().collect::<Vec<_>>();
    cues.sort();
    changed.report = Some(
        json!({"stamp":stamp,"tests":tests,"blocks":paragraphs,"scenes":count,"characters":head.characters.len()-before,"paths":changed.paths.len(),"cues":cues}),
    );
    Ok(changed)
}
