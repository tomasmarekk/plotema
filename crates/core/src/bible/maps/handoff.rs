//! A handoff is an explicit selection on one saved revision. Its numbers are
//! local to this packet. Never serialize whole source records or their IDs.
use super::Mark;
use crate::{
    Error::{CorruptMedia, Invalid, MissingAsset},
    Result, Store,
    bible::Location,
    model::{Project, Scene},
    parse,
    world::{Target, World},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

const ITEMS: usize = 2_000;
const PER_FLOOR: usize = 250;
const EDGES: usize = 5_000;
const ART_BYTES: usize = 48 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    location_id: String,
    floor_ids: Vec<String>,
    mark_ids: Vec<String>,
    scene_ids: Vec<String>,
    artwork: bool,
    links: bool,
    choices: bool,
    notes: bool,
}

#[derive(Default)]
struct Sheet<'a> {
    name: &'a str,
    image: Option<&'a str>,
    scenes: Vec<(usize, &'a Scene)>,
    marks: Vec<&'a Mark>,
}

fn select<'a>(
    project: &'a Project,
    location: &'a Location,
    request: &Request,
    positions: &[usize],
) -> Result<Vec<Sheet<'a>>> {
    let floors: HashMap<_, _> = project
        .floors
        .iter()
        .flatten()
        .filter(|f| f.location_id == location.id)
        .map(|f| (f.id.as_str(), f))
        .collect();
    let mut slots = HashMap::new();
    let mut sheets = Vec::new();
    for id in &request.floor_ids {
        if slots.insert(id.as_str(), sheets.len()).is_some() {
            return Err(Invalid("Duplicate floor"));
        }
        let (name, image) = if id.is_empty() {
            ("", location.map_id.as_deref())
        } else {
            let floor = floors
                .get(id.as_str())
                .ok_or(Invalid("Unknown location floor"))?;
            (floor.name.as_str(), floor.asset_id.as_deref())
        };
        sheets.push(Sheet {
            name,
            image: image.filter(|id| !id.is_empty()),
            ..Sheet::default()
        });
    }

    // Visit each source collection once. Unmatched IDs also catch omitted
    // scenes, rows from other locations and rows on unselected floors.
    let mut scenes: HashSet<_> = request.scene_ids.iter().collect();
    let mut marks: HashSet<_> = request.mark_ids.iter().collect();
    if scenes.len() != request.scene_ids.len() || marks.len() != request.mark_ids.len() {
        return Err(Invalid("Duplicate map selection"));
    }
    for (index, scene) in project.scenes.iter().enumerate() {
        if !scene.omitted
            && scene.location_id.as_ref() == Some(&location.id)
            && let Some(&slot) = slots.get(scene.floor_id.as_deref().unwrap_or_default())
            && scenes.remove(&scene.id)
        {
            sheets[slot]
                .scenes
                .push((positions.get(index).copied().unwrap_or(index), scene));
        }
    }
    for mark in project.map_marks.iter().flatten() {
        if mark.location_id == location.id
            && let Some(&slot) = slots.get(mark.floor_id.as_deref().unwrap_or_default())
            && marks.remove(&mark.id)
        {
            sheets[slot].marks.push(mark);
        }
    }
    if !scenes.is_empty() || !marks.is_empty() {
        return Err(Invalid("Select scenes and marks on the requested floors"));
    }
    if sheets
        .iter()
        .any(|s| s.scenes.len() + s.marks.len() > PER_FLOOR)
    {
        return Err(Invalid("Atlas handoff exceeds 250 items on a floor"));
    }
    Ok(sheets)
}

fn connections(sheets: &[Sheet<'_>], keys: &HashMap<&str, usize>) -> Result<Vec<Value>> {
    let mut edges = Vec::new();
    let mut seen = HashSet::new();
    for (_, scene) in sheets.iter().flat_map(|sheet| &sheet.scenes) {
        let from = keys[scene.id.as_str()];
        for choice in &scene.choices {
            let Some(&to) = keys.get(choice.target.as_str()) else {
                continue;
            };
            let conditional = !choice.condition.is_empty()
                || choice.once
                || choice.prior.is_some()
                || choice
                    .logic
                    .as_ref()
                    .is_some_and(|logic| !logic.tests.is_empty());
            if seen.insert((from, to, conditional)) {
                if edges.len() == EDGES {
                    return Err(Invalid("Atlas handoff exceeds 5000 connections"));
                }
                edges.push(json!({"from":from,"to":to,"conditional":conditional}));
            }
        }
    }
    Ok(edges)
}

fn project_sheets(
    project: &Project,
    location: &Location,
    request: &Request,
    sheets: &[Sheet<'_>],
) -> Result<Value> {
    let world = World::default();
    let names = request
        .links
        .then(|| project.world.as_ref().unwrap_or(&world).targets(project));
    let mut keys = HashMap::new();
    let mut key = 0;
    for sheet in sheets {
        for (_, scene) in &sheet.scenes {
            key += 1;
            keys.insert(scene.id.as_str(), key);
        }
        key += sheet.marks.len();
    }
    let edges = if request.choices {
        connections(sheets, &keys)?
    } else {
        Vec::new()
    };
    let mut result = json!({"revision":project.revision,"location":location.name,"choices":edges});
    let mut plans = Vec::new();
    let mut next = 0;
    for sheet in sheets {
        let mut plan = json!({"name":sheet.name});
        let mut scenes = Vec::new();
        for (index, scene) in &sheet.scenes {
            next += 1;
            let number = match &scene.production_number {
                Some(n) => format!("#{n}"),
                None => format!("{:02}", index + 1),
            };
            let mut item = json!({"key":next,"number":number,"title":scene.title});
            if let Some(pin) = &scene.pin {
                item["pin"] = json!(pin);
            }
            scenes.push(item);
        }
        let mut marks = Vec::new();
        for mark in &sheet.marks {
            next += 1;
            let mut item = json!({"key":next,"kind":mark.kind,"label":mark.label,"color":mark.color,"points":mark.points});
            if request.notes {
                item["notes"] = json!(mark.notes);
            }
            if let (Some(names), Some(link)) = (&names, &mark.link) {
                let expose = match link.kind {
                    Target::Scene => keys.contains_key(link.target.as_str()),
                    Target::Location => link.target == location.id,
                    Target::Entry | Target::Character => true,
                    _ => false,
                };
                if expose && let Some(name) = names.get(&(link.kind, link.target.as_str())) {
                    item["link"] = json!({"kind":link.kind,"name":name});
                }
            }
            marks.push(item);
        }
        plan["scenes"] = Value::Array(scenes);
        plan["marks"] = Value::Array(marks);
        plans.push(plan);
    }
    result["floors"] = Value::Array(plans);
    Ok(result)
}

impl Store {
    pub(crate) fn atlas_handoff(&self, payload: Value) -> Result<Value> {
        let rows = |key: &str| {
            payload[key]
                .as_array()
                .map(Vec::len)
                .ok_or(Invalid("Expected a map selection"))
        };
        if !(1..=65).contains(&rows("floorIds")?) {
            return Err(Invalid("Select one to 65 floors"));
        }
        if rows("sceneIds")? + rows("markIds")? > ITEMS {
            return Err(Invalid("Atlas handoff exceeds 2000 items"));
        }
        let request: Request = parse(payload)?;
        let (project, positions) =
            self.atlas_source(&request.id, request.revision, &request.scene_ids)?;
        let location = project
            .locations
            .iter()
            .flatten()
            .find(|l| l.id == request.location_id)
            .ok_or(Invalid("Unknown location"))?;
        let sheets = select(&project, location, &request, &positions)?;
        let mut plan = project_sheets(&project, location, &request, &sheets)?;
        if request.artwork {
            let assets: HashMap<_, _> = project
                .assets
                .iter()
                .flatten()
                .map(|a| (a.id.as_str(), a))
                .collect();
            let mut remaining = ART_BYTES;
            let mut checked = HashSet::new();
            for (index, sheet) in sheets.iter().enumerate() {
                if let Some(id) = sheet.image {
                    let a = assets.get(id).ok_or(MissingAsset)?;
                    // Count every placement, but verify each distinct source file only once.
                    remaining = remaining
                        .checked_sub(a.bytes)
                        .ok_or(Invalid("Atlas handoff exceeds 48 MiB of artwork"))?;
                    if checked.insert((&a.hash, &a.mime, a.bytes)) {
                        let (mime, bytes) = self.verified_media(&a.hash)?;
                        if mime != a.mime || bytes.len() != a.bytes {
                            return Err(CorruptMedia);
                        }
                    }
                    plan["floors"][index]["artwork"] =
                        json!({"kind":"asset","hash":a.hash,"mime":a.mime,"bytes":a.bytes});
                } else if sheet.name.is_empty() && location.id == "north-point" {
                    plan["floors"][index]["artwork"] = json!({"kind":"sample"});
                }
            }
        }
        Ok(plan)
    }
}
