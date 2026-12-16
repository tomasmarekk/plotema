//! Deletions and domain edits can affect otherwise independent records. Group
//! each such decision with the fields whose meaning depends on that decision.
pub(super) mod maps;
mod production;
mod publication;
use super::{Context, Doc, Key, Result, Side, Sides, Value, fields, order};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

// The membership of a list is resolved per reference. Choosing a scene
// must not discard a second writer's edits to other beats in that arc.
type Reference = (Key, &'static str, String);
type Edges<'a> = BTreeMap<Key, BTreeMap<Reference, Option<&'a Value>>>;
type Picks = BTreeMap<String, usize>;

#[derive(Default)]
pub(super) struct Rules {
    fields: BTreeMap<Key, BTreeMap<&'static str, usize>>,
    members: BTreeMap<Key, BTreeMap<&'static str, Picks>>,
    payoffs: BTreeMap<Key, Picks>,
    pub incompatible: bool,
}

fn assign(target: &mut Value, source: &Value, path: &str) {
    if let Some((parent, child)) = path.split_once('/') {
        if target.get(parent).is_some() || source.get(parent).is_some() {
            assign(&mut target[parent], &source[parent], child);
        }
    } else if let Some(value) = source.get(path) {
        target[path] = value.clone();
    } else if let Some(object) = target.as_object_mut() {
        object.remove(path);
    }
}

fn member_id(field: &str, item: &Value) -> String {
    match field {
        "beats" | "turns" | "points" | "fields" | "options" => item["id"].as_str().unwrap().into(),
        "after" => item["eventId"].as_str().unwrap().into(),
        "links" => format!(
            "{}:{}",
            item["kind"].as_str().unwrap(),
            item["target"].as_str().unwrap()
        ),
        _ => item.as_str().unwrap().into(),
    }
}

fn assign_members(values: &mut [Option<Value>; 3], field: &str, picks: &Picks) {
    if field == "values" || field == "meta/values" {
        let path = format!("/{field}");
        for (id, &index) in picks {
            let donor = values[index]
                .as_ref()
                .and_then(|v| v.pointer(&path)?.get(id))
                .cloned();
            for row in values.iter_mut().flatten() {
                if let Some(value) = &donor {
                    if field == "meta/values" {
                        row["meta"]["values"][id] = value.clone();
                    } else {
                        row[field][id] = value.clone();
                    }
                } else if let Some(object) = row.pointer_mut(&path).and_then(Value::as_object_mut) {
                    object.remove(id);
                }
            }
        }
        return;
    }
    let path = format!("/{field}");
    let orders = values.each_ref().map(|value| {
        value
            .as_ref()
            .and_then(|v| v.pointer(&path))
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(|item| member_id(field, item))
            .collect::<Vec<_>>()
    });
    let selected: HashMap<_, _> = values
        .iter()
        .enumerate()
        .flat_map(|(i, row)| {
            let items = row
                .as_ref()
                .and_then(|v| v.pointer(&path))
                .and_then(Value::as_array);
            orders[i]
                .iter()
                .zip(items.into_iter().flatten())
                .filter(move |(id, _)| picks.get(*id) == Some(&i))
        })
        .map(|(id, v)| (id, v.clone()))
        .collect();
    let original: HashSet<_> = orders[0].iter().collect();
    for (i, row) in values.iter_mut().enumerate() {
        let Some(row) = row else { continue };
        if row.pointer(&path).is_none() && selected.is_empty() {
            continue;
        }
        let (parent, name) = if let Some((parent, name)) = field.split_once('/') {
            (&mut row[parent], name)
        } else {
            (row, field)
        };
        let items = parent
            .get_mut(name)
            .and_then(Value::as_array_mut)
            .map(std::mem::take)
            .unwrap_or_default();
        let mut current: HashMap<_, _> = orders[i].iter().zip(items).collect();
        let mut order = orders[i].clone();
        for other in &orders[1..] {
            let donor = other
                .iter()
                .filter(|id| selected.contains_key(*id) || current.contains_key(*id))
                .cloned()
                .collect::<Vec<_>>();
            order = order::weave(&order, &donor);
        }
        let mut out = Vec::new();
        for id in order {
            let mut item = current.remove(&id);
            if picks.contains_key(&id) {
                let Some(source) = selected.get(&id) else {
                    // A scene can disappear before a new turn or arc point
                    // has ever been saved on the other side. Keep its draft.
                    if (matches!(field, "turns" | "points")
                        || (field == "beats"
                            && item.as_ref().is_some_and(|b| b.get("anchor").is_some())))
                        && !original.contains(&id)
                        && let Some(mut draft) = item
                    {
                        assign(&mut draft, &Value::Null, "sceneId");
                        if field == "beats" {
                            assign(&mut draft, &Value::Null, "anchor");
                        }
                        out.push(draft);
                    }
                    continue;
                };
                if let Some(v) = &mut item
                    && matches!(field, "beats" | "turns" | "points")
                {
                    assign(v, source, "sceneId");
                    if field == "beats" {
                        assign(v, source, "anchor");
                    }
                } else if let Some(v) = &mut item
                    && field == "fields"
                {
                    assign(v, source, "kind");
                    assign(v, source, "options");
                } else {
                    item = Some(source.clone());
                }
            }
            if let Some(v) = item {
                out.push(v);
            }
        }
        parent[name] = Value::Array(out);
    }
}

impl Rules {
    fn reference(&mut self, reference: &Reference, chosen: usize) {
        let (owner, field, member) = reference;
        if !member.is_empty() {
            let picks = self
                .members
                .entry(owner.clone())
                .or_default()
                .entry(field)
                .or_default();
            if picks
                .insert(member.clone(), chosen)
                .is_some_and(|other| other != chosen)
            {
                self.incompatible = true;
            }
        } else {
            self.choose(owner, field, chosen);
            match (owner.area, *field) {
                ("blocks", "timing/audioId") => self.choose(owner, "timing/offsetMs", chosen),
                ("scenes" | "mapMarks", "locationId" | "floorId") => {
                    for field in maps::placement(owner.area) {
                        self.choose(owner, field, chosen);
                    }
                }
                ("entries", "templateId") => self.choose(owner, "values", chosen),
                ("worldEvents", "expected" | "next") => {
                    self.choose(owner, "expected", chosen);
                    self.choose(owner, "next", chosen);
                }
                ("knowledge", "characterId" | "recipientId") => {
                    for field in ["kind", "characterId", "recipientId"] {
                        self.choose(owner, field, chosen);
                    }
                }
                _ => {}
            }
        }
    }

    fn choose(&mut self, key: &Key, field: &'static str, index: usize) {
        let map = self.fields.entry(key.clone()).or_default();
        if map.get("").is_some_and(|other| *other != index)
            || field.is_empty() && map.values().any(|&v| v != index)
            || map.insert(field, index).is_some_and(|other| other != index)
        {
            self.incompatible = true;
        }
    }

    pub fn merge(
        &self,
        ctx: &mut Context,
        key: &Key,
        sides: Sides,
        path: &mut Vec<String>,
        moved: bool,
    ) -> Result<Option<Value>> {
        let picks = self.fields.get(key);
        let members = self.members.get(key);
        let payoffs = self.payoffs.get(key);
        if picks.is_none() && members.is_none() && payoffs.is_none() {
            return fields::entity(ctx, path, sides, moved);
        };
        // If a related row exists on only one side, membership itself is
        // part of the decision (for example a new choice to a deleted scene).
        if let Some(i) = picks.and_then(|m| m.get("")) {
            return Ok(sides[*i].cloned());
        }
        let mut values = sides.map(|s| s.cloned());
        for (&field, &i) in picks.into_iter().flatten() {
            let donor = sides[i].unwrap_or(&Value::Null);
            for row in values.iter_mut().flatten() {
                assign(row, donor, field);
            }
        }
        for (field, entries) in members.into_iter().flatten() {
            assign_members(&mut values, field, entries);
        }
        if let Some(payoffs) = payoffs {
            let donors = sides.map(|side| {
                side.and_then(|s| s["beats"].as_array())
                    .into_iter()
                    .flatten()
                    .map(|b| (b["id"].as_str().unwrap(), b))
                    .collect::<HashMap<_, _>>()
            });
            for row in values.iter_mut().flatten() {
                for beat in row["beats"].as_array_mut().into_iter().flatten() {
                    let id = beat["id"].as_str().unwrap();
                    if let Some(&i) = payoffs.get(id) {
                        let source = donors[i].get(id).copied().unwrap_or(&Value::Null);
                        assign(beat, source, "payoff");
                    }
                }
            }
        }
        fields::entity(ctx, path, values.each_ref().map(Option::as_ref), moved)
    }
}

fn collect<'a>(doc: &'a Doc, watch: &BTreeSet<Key>) -> Edges<'a> {
    let mut edges = Edges::new();
    if watch.is_empty() {
        return edges;
    }
    for (owner, row) in &doc.rows {
        let mut reference =
            |area: &'static str, id: &Value, field: &'static str, item: Option<&'a Value>| {
                let Some(id) = id.as_str().filter(|s| !s.is_empty()) else {
                    return;
                };
                let target = Key::new(area, id);
                if watch.contains(&target) {
                    edges.entry(target).or_default().insert(
                        (
                            owner.clone(),
                            field,
                            item.map(|v| member_id(field, v)).unwrap_or_default(),
                        ),
                        item,
                    );
                }
            };
        let mut link =
            |area: &'static str, id: &Value, field: &'static str| reference(area, id, field, None);
        match owner.area {
            "project" => link("scenes", &row["startSceneId"], "startSceneId"),
            // Scene and paragraph IDs on a tag are historical anchors, not
            // required references. Deleted passages remain available to repair.
            "breakdown" => link("elements", &row["elementId"], "elementId"),
            "elements" => link("entries", &row["entryId"], "entryId"),
            "scenes" | "outline" => {
                link("outline", &row["$parent"], "$parent");
                link("locations", &row["locationId"], "locationId");
                link("floors", &row["floorId"], "floorId");
                for (field, area) in [("castIds", "characters"), ("storylineIds", "storylines")] {
                    for id in row[field].as_array().into_iter().flatten() {
                        reference(area, id, field, Some(id));
                    }
                }
            }
            "blocks" => {
                link("scenes", &row["$scene"], "$scene");
                link("characters", &row["speaker"], "speaker");
                link("characters", &row["meta"]["listener"], "meta/listener");
                link("assets", &row["timing"]["audioId"], "timing/audioId");
            }
            "choices" | "variants" => {
                if owner.area == "choices" {
                    link("scenes", &row["$scene"], "$scene");
                    link("scenes", &row["target"], "target");
                    for clause in row["prior"]["tests"].as_array().into_iter().flatten() {
                        link("choices", &clause["choice"], "prior");
                    }
                } else {
                    // A missing script line is repairable. The event and the
                    // variable domains used by its rules must still exist.
                    link("responses", &row["$response"], "$response");
                }
                for kind in ["tests", "effects"] {
                    for clause in row["logic"][kind].as_array().into_iter().flatten() {
                        link("variables", &clause["variable"], "logic");
                    }
                }
            }
            "relationships" => {
                for field in ["from", "to"] {
                    link("characters", &row[field], field);
                }
                for turn in row["turns"].as_array().into_iter().flatten() {
                    reference("scenes", &turn["sceneId"], "turns", Some(turn));
                }
            }
            "characterArcs" => {
                link("characters", &row["characterId"], "characterId");
                link("storylines", &row["storylineId"], "storylineId");
                for point in row["points"].as_array().into_iter().flatten() {
                    reference("scenes", &point["sceneId"], "points", Some(point));
                }
            }
            "facts" => {
                for id in row["initial"].as_array().into_iter().flatten() {
                    reference("characters", id, "initial", Some(id));
                }
            }
            "knowledge" => {
                link("facts", &row["$fact"], "$fact");
                link("blocks", &row["blockId"], "blockId");
                link("characters", &row["characterId"], "characterId");
                link("characters", &row["recipientId"], "recipientId");
            }
            "worldTracks" => {
                link("entries", &row["entryId"], "entryId");
                link("worldStates", &row["initial"], "initial");
            }
            "worldStates" | "mapMarks" => {
                if owner.area == "worldStates" {
                    link("worldTracks", &row["$track"], "$track");
                    link("assets", &row["assetId"], "assetId");
                } else {
                    link("locations", &row["locationId"], "locationId");
                    link("floors", &row["floorId"], "floorId");
                }
                if let Some(target) = row.get("link") {
                    let area = match target["kind"].as_str() {
                        Some("scene") => "scenes",
                        Some("character") => "characters",
                        Some("location") => "locations",
                        Some("entry") => "entries",
                        _ => continue,
                    };
                    link(area, &target["target"], "link");
                }
            }
            "worldEvents" => {
                link("worldTracks", &row["$track"], "$track");
                link("blocks", &row["blockId"], "blockId");
                link("worldStates", &row["expected"], "expected");
                link("worldStates", &row["next"], "next");
            }
            "objectives" => {
                link("characters", &row["characterId"], "characterId");
                link("locations", &row["locationId"], "locationId");
                link("storylines", &row["storylineId"], "storylineId");
            }
            "stages" => {
                link("objectives", &row["$objective"], "$objective");
                if let Some(trigger) = row.get("trigger") {
                    let area = if trigger["kind"] == "scene" {
                        "scenes"
                    } else {
                        "choices"
                    };
                    link(area, &trigger["target"], "trigger");
                }
                for id in row["requires"].as_array().into_iter().flatten() {
                    reference("stages", id, "requires", Some(id));
                }
            }
            "characters" => {
                link("assets", &row["profile"]["portrait"], "profile/portrait");
                for id in row["profile"]["assetIds"].as_array().into_iter().flatten() {
                    reference("assets", id, "profile/assetIds", Some(id));
                }
            }
            "locations" => link("assets", &row["mapId"], "mapId"),
            "floors" => {
                link("locations", &row["locationId"], "locationId");
                link("assets", &row["assetId"], "assetId");
            }
            "events" => {
                link("scenes", &row["sceneId"], "sceneId");
                link("locations", &row["locationId"], "locationId");
                for (field, area) in [
                    ("characterIds", "characters"),
                    ("storylineIds", "storylines"),
                ] {
                    for id in row[field].as_array().into_iter().flatten() {
                        reference(area, id, field, Some(id));
                    }
                }
                for link in row["after"].as_array().into_iter().flatten() {
                    reference("events", &link["eventId"], "after", Some(link));
                }
            }
            "storylines" => {
                for beat in row["beats"].as_array().into_iter().flatten() {
                    if let Some(anchor) = beat.get("anchor") {
                        let area = if anchor["kind"] == "line" {
                            "blocks"
                        } else {
                            "choices"
                        };
                        reference(area, &anchor["id"], "beats", Some(beat));
                    } else {
                        reference("scenes", &beat["sceneId"], "beats", Some(beat));
                    }
                }
            }
            "entries" => {
                link("templates", &row["templateId"], "templateId");
                link("assets", &row["cover"], "cover");
                for item in row["links"].as_array().into_iter().flatten() {
                    let area = match item["kind"].as_str() {
                        Some("scene") => "scenes",
                        Some("character") => "characters",
                        Some("entry") => "entries",
                        Some("location") => "locations",
                        Some("storyline") => "storylines",
                        Some("variable") => "variables",
                        _ => continue,
                    };
                    reference(area, &item["target"], "links", Some(item));
                }
            }
            _ => {}
        }
        for id in row["assetIds"].as_array().into_iter().flatten() {
            reference("assets", id, "assetIds", Some(id));
        }
    }
    edges
}

fn differs(a: &Value, b: &Value, fields: &[&str]) -> bool {
    fields.iter().any(|field| a[*field] != b[*field])
}

fn dependent_fields(area: &str) -> (&'static [&'static str], &'static [&'static str]) {
    match area {
        "assets" => (&["hash", "mime", "bytes"], &[]),
        "variables" => (&["kind", "min", "max", "options"], &["initial"]),
        "locations" => (&["mapId"], &[]),
        "floors" => (&["assetId", "locationId"], &[]),
        "templates" => (&["fields"], &[]),
        _ => (&[], &[]),
    }
}

fn decision(ctx: &mut Context, target: &Key, values: Sides, field: &str) -> Result<usize> {
    let mut path = target.path(values[0].unwrap());
    path.push(field.into());
    Ok(
        if ctx.decide("dependency", &path, values, false)?.side == Side::Local {
            1
        } else {
            2
        },
    )
}

// New drafts can remain useful after their optional attachment disappears.
// A stage itself still requires a surviving parent objective.
fn detachable(base: &Doc, (owner, field, _): &Reference) -> bool {
    matches!(
        (owner.area, *field),
        ("relationships", "turns")
            | ("characterArcs", "points" | "storylineId")
            | ("elements", "entryId")
            | ("knowledge", "blockId")
            | ("worldEvents", "blockId")
            | ("worldStates", "link" | "assetId")
            | ("floors", "assetId")
            | ("mapMarks", "link")
            | ("scenes", "floorId" | "locationId")
            | ("facts", "initial")
            | ("objectives", "characterId" | "locationId" | "storylineId")
            | ("stages", "trigger" | "requires")
    ) && !base.rows.contains_key(owner)
}

// A deleted parent and its deleted descendants have to survive or disappear
// together. Include the same-side chain through removed outline ancestors,
// scene content and references. A surviving owner only needs the reference
// restored; its other edits still merge normally.
fn deletions(
    ctx: &mut Context,
    rules: &mut Rules,
    docs: &[Doc; 3],
    edges: &[Edges; 3],
    moved: &HashSet<Key>,
) -> Result<()> {
    for retained in [1, 2] {
        let deleted = 3 - retained;
        let mut neighbors = BTreeMap::<&Key, BTreeSet<&Key>>::new();
        let mut changed = BTreeSet::new();
        for (target, incoming) in &edges[retained] {
            if docs[deleted].rows.contains_key(target) {
                continue;
            }
            neighbors.entry(target).or_default();
            if docs[0].rows.get(target) != docs[retained].rows.get(target) || moved.contains(target)
            {
                changed.insert(target);
            }
            for (reference, item) in incoming {
                let (owner, field, member) = reference;
                if !docs[deleted].rows.contains_key(owner) && !detachable(&docs[0], reference) {
                    neighbors.entry(target).or_default().insert(owner);
                    neighbors.entry(owner).or_default().insert(target);
                }
                let edited = if !member.is_empty() && *field != "requires" {
                    edges[0].get(target).and_then(|m| m.get(reference)) != Some(item)
                } else if owner.area == "project" {
                    docs[0].rows[owner][*field] != docs[retained].rows[owner][*field]
                } else {
                    moved.contains(owner)
                        || docs[0].rows.get(owner) != docs[retained].rows.get(owner)
                };
                if edited {
                    changed.insert(target);
                }
            }
        }
        let mut seen = BTreeSet::new();
        for key in changed {
            if seen.contains(key) {
                continue;
            }
            let values = docs.each_ref().map(|d| d.rows.get(key));
            let chosen = decision(ctx, key, values, "$references")?;
            let mut queue = vec![key];
            while let Some(target) = queue.pop() {
                if !seen.insert(target) {
                    continue;
                }
                rules.choose(target, "", chosen);
                queue.extend(neighbors[target].iter().copied());
                if let Some(incoming) = edges[retained].get(target) {
                    for reference in incoming.keys() {
                        if reference.0.area == "scenes"
                            && reference.1 == "floorId"
                            && !docs[deleted].rows.contains_key(&reference.0)
                            && !docs[0].rows.contains_key(&reference.0)
                        {
                            // A new scene still owns its words and its location
                            // if the other author removed only its floor.
                            rules.choose(&reference.0, "floorId", chosen);
                            rules.choose(&reference.0, "pin", chosen);
                        } else if docs[deleted].rows.contains_key(&reference.0)
                            || detachable(&docs[0], reference)
                        {
                            rules.reference(reference, chosen);
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

// Label and order edits preserve world field identity. Only changed
// domains can reinterpret stored values or invalidate an option ID.
fn changed_fields(before: &Value, after: &Value) -> BTreeSet<String> {
    let current: HashMap<_, _> = after["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .map(|field| (field["id"].as_str().unwrap(), field))
        .collect();
    before["fields"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|field| {
            let id = field["id"].as_str().unwrap();
            let changed = current.get(id).is_none_or(|other| {
                other["kind"] != field["kind"]
                    || field["options"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|option| {
                            !other["options"]
                                .as_array()
                                .into_iter()
                                .flatten()
                                .any(|o| o["id"] == option["id"])
                        })
            });
            changed.then(|| id.to_owned())
        })
        .collect()
}

// A per-story merge cannot see a cycle closed by a different storyline.
// Use the same graph analysis before shortcuts for unchanged or deleted rows.
fn cross_story(ctx: &mut Context, docs: &[Doc; 3], rules: &mut Rules) -> Result<()> {
    let stories = docs
        .each_ref()
        .map(|doc| doc.rows.iter().filter(|(k, _)| k.area == "storylines"));
    if !stories.iter().any(|rows| {
        rows.clone().any(|(_, row)| {
            row["beats"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|beat| beat["payoff"]["origins"].is_object())
        })
    }) {
        return Ok(());
    }

    // Doc rows are sorted by storyline ID, so rearranging storylines
    // cannot count as moving a beat inside a storyline.
    let beats = stories.map(|rows| {
        rows.flat_map(|(key, row)| {
            row["beats"]
                .as_array()
                .into_iter()
                .flatten()
                .map(move |b| (key, b))
        })
        .collect::<Vec<_>>()
    });
    let ids = beats.each_ref().map(|list| {
        list.iter()
            .map(|(_, b)| b["id"].as_str().unwrap().to_string())
            .collect::<Vec<_>>()
    });
    let mut owners = BTreeMap::new();
    let maps = std::array::from_fn(|i| {
        ids[i]
            .iter()
            .zip(&beats[i])
            .map(|(id, &(key, b))| {
                owners.insert(id.as_str(), key);
                (id, b)
            })
            .collect::<HashMap<_, _>>()
    });
    let moved = order::moved(&ids[0], &ids[1])
        .into_iter()
        .chain(order::moved(&ids[0], &ids[2]))
        .collect();
    let order = owners.keys().map(|id| id.to_string()).collect::<Vec<_>>();
    let mut path = vec!["storylines".to_owned()];
    let choices = fields::payoffs::resolve(ctx, &mut path, &maps, &order, &moved)?;
    for (id, donor) in choices {
        let key = owners[id.as_str()];
        if docs[0].rows.contains_key(key) && docs[1..].iter().any(|d| !d.rows.contains_key(key)) {
            rules.choose(key, "", donor);
            continue;
        }
        if maps[0].contains_key(&id) && maps[1..].iter().any(|m| !m.contains_key(&id)) {
            rules.reference(&(key.clone(), "beats", id.clone()), donor);
        }
        rules
            .payoffs
            .entry(key.clone())
            .or_default()
            .insert(id, donor);
    }
    Ok(())
}

pub(super) fn plan(ctx: &mut Context, docs: &[Doc; 3], moved: &HashSet<Key>) -> Result<Rules> {
    let mut rules = Rules::default();
    cross_story(ctx, docs, &mut rules)?;
    production::plan(ctx, docs, moved, &mut rules)?;
    publication::plan(ctx, docs, &mut rules)?;
    let mut watch = BTreeSet::new();
    let has_anchors = docs.iter().any(|doc| {
        let root = &doc.rows[&Key::project()];
        root.get("facts").is_some()
            || root.get("worldTracks").is_some()
            || doc.rows.iter().any(|(key, row)| {
                key.area == "storylines"
                    && row["beats"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .any(|b| b.get("anchor").is_some())
            })
    });
    for key in docs[0].rows.keys() {
        match (docs[1].rows.get(key), docs[2].rows.get(key)) {
            (Some(l), Some(r)) => {
                if differs(l, r, dependent_fields(key.area).0) {
                    watch.insert(key.clone());
                }
            }
            (Some(_), None) | (None, Some(_))
                if key.area != "lineFields" && (key.area != "blocks" || has_anchors) =>
            {
                watch.insert(key.clone());
            }
            _ => {}
        }
    }
    // Independently created definitions may share an ID but assign different
    // meanings to the same numeric literal. Resolve their uses together.
    for (key, left) in &docs[1].rows {
        if matches!(
            key.area,
            "templates" | "variables" | "locations" | "floors" | "assets"
        ) && !docs[0].rows.contains_key(key)
            && let Some(right) = docs[2].rows.get(key)
            && differs(left, right, dependent_fields(key.area).0)
        {
            watch.insert(key.clone());
        }
    }
    let edges = docs.each_ref().map(|d| collect(d, &watch));
    deletions(ctx, &mut rules, docs, &edges, moved)?;
    let placements = maps::changes(docs, &watch);
    for target in watch {
        let values = docs.each_ref().map(|d| d.rows.get(&target));
        let base = values[0].unwrap_or(&Value::Null);
        let both = |key: &Key| docs[1].rows.contains_key(key) && docs[2].rows.contains_key(key);
        if values[1].is_none() || values[2].is_none() {
            continue;
        }
        let (domain, related) = dependent_fields(target.area);
        let incoming: BTreeSet<_> = edges
            .iter()
            .flat_map(|table| table.get(&target).into_iter().flat_map(|m| m.keys()))
            .collect();
        let mut owners = BTreeSet::new();
        let mut image_owners = BTreeSet::new();
        let mut trigger = values[0].is_none()
            || placements.contains_key(&target)
            || target.area == "assets"
                && values[1..]
                    .iter()
                    .all(|v| differs(v.unwrap(), base, domain));
        let mut affected = BTreeSet::new();
        for (one, other) in [(1, 2), (2, 1)] {
            if !differs(base, values[one].unwrap(), domain) {
                continue;
            }
            let changed = if target.area == "templates" && values[0].is_some() {
                let set = changed_fields(base, values[one].unwrap());
                if set.is_empty() {
                    continue;
                }
                for id in &set {
                    let field = |i: usize| {
                        values[i].unwrap()["fields"]
                            .as_array()
                            .unwrap()
                            .iter()
                            .find(|f| f["id"] == *id)
                    };
                    if field(one).is_none() && field(other).is_some() && field(0) != field(other) {
                        trigger = true;
                    }
                }
                affected.extend(set.iter().cloned());
                set
            } else {
                BTreeSet::new()
            };
            let opposite = values[other].unwrap();
            trigger |= differs(base, opposite, related);
            for (owner, field, _) in &incoming {
                if target.area == "assets" && owner.area == "worldStates" && *field == "assetId" {
                    // A fresh visual reference points to the file the writer saw.
                    let old = docs[0].rows.get(owner).unwrap_or(&Value::Null);
                    let row = docs[other].rows.get(owner).unwrap_or(&Value::Null);
                    if row["assetId"] == target.id && old["assetId"] != row["assetId"] {
                        trigger = true;
                        image_owners.insert(owner);
                    }
                    continue;
                }
                if target.area == "assets" && *field == "timing/audioId" {
                    // A new trim or assignment cannot silently target different
                    // bytes. Keep independent duration, gap and text changes.
                    let old = docs[0].rows.get(owner).unwrap_or(&Value::Null);
                    let row = docs[other].rows.get(owner).unwrap_or(&Value::Null);
                    if row["timing"]["audioId"] == target.id
                        && differs(&old["timing"], &row["timing"], &["audioId", "offsetMs"])
                    {
                        trigger = true;
                        owners.insert((owner, *field, "timing/offsetMs"));
                    }
                    continue;
                }
                let linked = match (target.area, *field) {
                    ("variables", "logic") => "logic",
                    ("templates", "templateId") => "values",
                    _ => continue,
                };
                owners.insert((owner, *field, linked));
                let Some(row) = docs[other].rows.get(owner) else {
                    continue;
                };
                let old = docs[0].rows.get(owner).unwrap_or(&Value::Null);
                trigger |= if target.area == "templates" {
                    changed.iter().any(|id| old[linked][id] != row[linked][id])
                } else {
                    old[linked] != row[linked] || old[*field] != row[*field]
                };
            }
        }
        if !trigger {
            continue;
        }
        let marker = match target.area {
            "assets" => "$file",
            "variables" => "$logic",
            "locations" | "floors" => "$pins",
            _ => "$values",
        };
        let chosen = if values[0].is_none() {
            let path = target.path(values[1].unwrap());
            let side = ctx.decide("add", &path, values, false)?.side;
            let chosen = if side == Side::Local { 1 } else { 2 };
            rules.choose(&target, "", chosen);
            chosen
        } else {
            let chosen = decision(ctx, &target, values, marker)?;
            if target.area == "templates" {
                for id in &affected {
                    rules.reference(&(target.clone(), "fields", id.clone()), chosen);
                }
            } else {
                for field in domain.iter().chain(related) {
                    rules.choose(&target, field, chosen);
                }
            }
            chosen
        };
        if let Some(field) = maps::image_field(target.area)
            && let Some(map) = values[chosen].unwrap()[field]
                .as_str()
                .filter(|s| !s.is_empty())
        {
            let file = Key::new("assets", map);
            if !both(&file) {
                rules.choose(&file, "", chosen);
            }
        }
        if let Some(owners) = placements.get(&target) {
            maps::resolve(&mut rules, docs, owners, chosen);
        }
        for owner in image_owners {
            rules.choose(owner, "assetId", chosen);
        }
        for (owner, field, linked) in owners {
            if target.area == "templates"
                && !affected.is_empty()
                && docs[1..]
                    .iter()
                    .filter_map(|d| d.rows.get(owner))
                    .all(|v| v[field] == target.id)
            {
                for id in &affected {
                    if docs.iter().any(|d| {
                        d.rows
                            .get(owner)
                            .is_some_and(|row| row[linked].get(id).is_some())
                    }) {
                        rules.reference(&(owner.clone(), linked, id.clone()), chosen);
                    }
                }
            } else if !both(owner) {
                rules.choose(owner, "", chosen);
            } else {
                rules.choose(owner, field, chosen);
                rules.choose(owner, linked, chosen);
            }
        }
    }
    Ok(rules)
}
