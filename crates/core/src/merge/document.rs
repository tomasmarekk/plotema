//! Flatten only the collections whose members can change parents. Global
//! line identity survives a scene split. Outline order determines scene order.
use super::{Invalid, Project, Result, Value, json};
use std::collections::{BTreeMap, HashMap};

pub(super) const COLLECTIONS: [&str; 21] = [
    "characters",
    "storylines",
    "locations",
    "floors",
    "mapMarks",
    "assets",
    "relationships",
    "characterArcs",
    "objectives",
    "glossary",
    "writingTerms",
    "facts",
    "worldTracks",
    "elements",
    "breakdown",
    "variables",
    "responses",
    "lineFields",
    "events",
    "templates",
    "entries",
];

#[derive(Clone, Debug, Eq, PartialEq, Hash, Ord, PartialOrd)]
pub(super) struct Key {
    pub area: &'static str,
    pub id: String,
}

impl Key {
    pub fn new(area: &'static str, id: &str) -> Self {
        Self {
            area,
            id: id.to_owned(),
        }
    }
    pub fn project() -> Self {
        Self::new("project", "")
    }
    pub fn path(&self, item: &Value) -> Vec<String> {
        match self.area {
            "project" => vec![],
            "variants" => vec![
                "responses".into(),
                item["$response"].as_str().unwrap_or_default().into(),
                "variants".into(),
                self.id.clone(),
            ],
            "knowledge" => vec![
                "facts".into(),
                item["$fact"].as_str().unwrap_or_default().into(),
                "events".into(),
                self.id.clone(),
            ],
            "worldStates" | "worldEvents" => vec![
                "worldTracks".into(),
                item["$track"].as_str().unwrap_or_default().into(),
                if self.area == "worldStates" {
                    "states"
                } else {
                    "events"
                }
                .into(),
                self.id.clone(),
            ],
            "stages" => vec![
                "objectives".into(),
                item["$objective"].as_str().unwrap_or_default().into(),
                "stages".into(),
                self.id.clone(),
            ],
            "blocks" | "choices" => vec![
                "scenes".into(),
                item["$scene"].as_str().unwrap_or_default().into(),
                self.area.into(),
                self.id.clone(),
            ],
            "templates" | "entries" => vec!["world".into(), self.area.into(), self.id.clone()],
            _ => vec![self.area.into(), self.id.clone()],
        }
    }
    pub fn order_path(&self, nested: bool) -> Vec<String> {
        match self.area {
            "outline" if !nested => vec!["scenes".into()],
            "outline" if self.id.is_empty() => vec!["outline".into()],
            "outline" => vec!["outline".into(), self.id.clone(), "children".into()],
            "blocks" | "choices" => vec!["scenes".into(), self.id.clone(), self.area.into()],
            "stages" => vec!["objectives".into(), self.id.clone(), "stages".into()],
            "knowledge" => vec!["facts".into(), self.id.clone(), "events".into()],
            "worldStates" => vec!["worldTracks".into(), self.id.clone(), "states".into()],
            "worldEvents" => vec!["worldTracks".into(), self.id.clone(), "events".into()],
            "variants" => vec!["responses".into(), self.id.clone(), "variants".into()],
            "templates" | "entries" => vec!["world".into(), self.area.into()],
            _ => vec![self.area.into()],
        }
    }
    pub fn member(&self, token: &str) -> Self {
        if self.area == "outline" {
            if let Some(id) = token.strip_prefix("scene:") {
                return Self::new("scenes", id);
            }
            if let Some(id) = token.strip_prefix("group:") {
                return Self::new("outline", id);
            }
        }
        Self::new(self.area, token)
    }
}

#[derive(Default)]
pub(super) struct Doc {
    pub rows: BTreeMap<Key, Value>,
    pub order: BTreeMap<Key, Vec<String>>,
}

fn take_list(object: &mut Value, field: &str) -> Vec<Value> {
    object
        .get_mut(field)
        .and_then(Value::as_array_mut)
        .map(std::mem::take)
        .unwrap_or_default()
}

type LocaleKeys = HashMap<(String, String), String>;

fn normalize_translations(keys: &mut LocaleKeys, row: &mut Value, path: &str, namespace: &str) {
    let id = format!("{namespace}{}", row["id"].as_str().unwrap());
    if let Some(translations) = row.pointer_mut(path).and_then(Value::as_object_mut) {
        for (name, target) in std::mem::take(translations) {
            let key = keys
                .entry((id.clone(), name.to_ascii_lowercase()))
                .or_insert(name);
            translations.insert(key.clone(), target);
        }
    }
}

impl Doc {
    pub fn split(project: &Project, locale_keys: &mut LocaleKeys) -> Result<Self> {
        let mut root =
            serde_json::to_value(project).map_err(|_| Invalid("Cannot encode merge input"))?;
        // Server timestamps cannot be edited or resolved as screenplay data.
        root.as_object_mut().unwrap().remove("revision");
        root.as_object_mut().unwrap().remove("updatedAt");
        let mut doc = Self::default();
        for area in COLLECTIONS {
            let owner = if matches!(area, "templates" | "entries") {
                let Some(world) = root.get_mut("world") else {
                    continue;
                };
                world
            } else {
                &mut root
            };
            for mut row in take_list(owner, area) {
                if area == "responses" {
                    let event = row["id"].as_str().unwrap().to_owned();
                    for mut variant in take_list(&mut row, "variants") {
                        variant["$response"] = json!(event);
                        doc.insert("variants", &event, variant)?;
                    }
                }
                // An anchored beat follows its target. A move of the target
                // can merge independently of edits to the beat itself.
                if area == "storylines" {
                    for beat in row["beats"].as_array_mut().into_iter().flatten() {
                        if beat.get("anchor").is_some() {
                            beat.as_object_mut().unwrap().remove("sceneId");
                        }
                    }
                }
                if area == "facts" {
                    let fact = row["id"].as_str().unwrap().to_owned();
                    for mut event in take_list(&mut row, "events") {
                        event["$fact"] = json!(fact);
                        doc.insert("knowledge", &fact, event)?;
                    }
                }
                if area == "worldTracks" {
                    let track = row["id"].as_str().unwrap().to_owned();
                    for (field, child) in [("states", "worldStates"), ("events", "worldEvents")] {
                        for mut item in take_list(&mut row, field) {
                            item["$track"] = json!(track);
                            doc.insert(child, &track, item)?;
                        }
                    }
                }
                if area == "objectives" {
                    let objective = row["id"].as_str().unwrap().to_owned();
                    normalize_translations(locale_keys, &mut row, "/translations", "objective:");
                    for mut stage in take_list(&mut row, "stages") {
                        stage["$objective"] = json!(objective);
                        normalize_translations(locale_keys, &mut stage, "/translations", "stage:");
                        doc.insert("stages", &objective, stage)?;
                    }
                }
                doc.insert(area, "", row)?;
            }
        }
        for mut scene in take_list(&mut root, "scenes") {
            let scene_id = scene["id"].as_str().unwrap().to_string();
            for area in ["blocks", "choices"] {
                for mut row in take_list(&mut scene, area) {
                    row["$scene"] = json!(scene_id);
                    let path = if area == "blocks" {
                        "/meta/translations"
                    } else {
                        "/translations"
                    };
                    normalize_translations(locale_keys, &mut row, path, "");
                    doc.insert(area, &scene_id, row)?;
                }
            }
            scene["$parent"] = json!("");
            if project.outline.is_none() {
                doc.order
                    .entry(Key::new("outline", ""))
                    .or_default()
                    .push(format!("scene:{scene_id}"));
            }
            doc.rows.insert(Key::new("scenes", &scene_id), scene);
        }
        let outline = take_list(&mut root, "outline");
        doc.flatten(outline, "")?;
        doc.rows.insert(Key::project(), root);
        Ok(doc)
    }

    fn insert(&mut self, area: &'static str, parent: &str, row: Value) -> Result<()> {
        let id = row["id"]
            .as_str()
            .ok_or(Invalid("Missing object identity"))?;
        self.order
            .entry(Key::new(area, parent))
            .or_default()
            .push(id.into());
        self.rows.insert(Key::new(area, id), row);
        Ok(())
    }

    fn flatten(&mut self, items: Vec<Value>, parent: &str) -> Result<()> {
        let slot = Key::new("outline", parent);
        for mut node in items {
            let id = node["id"].as_str().unwrap().to_owned();
            let kind = node["type"].as_str().unwrap();
            self.order
                .entry(slot.clone())
                .or_default()
                .push(format!("{kind}:{id}"));
            if kind == "scene" {
                self.rows
                    .get_mut(&Key::new("scenes", &id))
                    .ok_or(Invalid("Unknown outline scene"))?["$parent"] = json!(parent);
            } else {
                node["$parent"] = json!(parent);
                self.flatten(take_list(&mut node, "children"), &id)?;
                self.rows.insert(Key::new("outline", &id), node);
            }
        }
        Ok(())
    }

    fn sequence(&mut self, area: &'static str, parent: &str) -> Vec<Value> {
        let mut rows = Vec::new();
        let container = match area {
            "stages" => "$objective",
            "knowledge" => "$fact",
            "worldStates" | "worldEvents" => "$track",
            "variants" => "$response",
            _ => "$scene",
        };
        for id in self
            .order
            .remove(&Key::new(area, parent))
            .unwrap_or_default()
        {
            let key = Key { area, id };
            if self
                .rows
                .get(&key)
                .is_some_and(|v| v.get(container).is_some_and(|p| p != parent))
            {
                continue;
            }
            if let Some(mut item) = self.rows.remove(&key) {
                item.as_object_mut().unwrap().remove(container);
                if area == "objectives" {
                    item["stages"] = Value::Array(self.sequence("stages", &key.id));
                }
                if area == "facts" {
                    item["events"] = Value::Array(self.sequence("knowledge", &key.id));
                }
                if area == "worldTracks" {
                    item["states"] = Value::Array(self.sequence("worldStates", &key.id));
                    item["events"] = Value::Array(self.sequence("worldEvents", &key.id));
                }
                if area == "responses" {
                    item["variants"] = Value::Array(self.sequence("variants", &key.id));
                }
                rows.push(item);
            }
        }
        rows
    }

    fn assemble(
        &mut self,
        parent: &str,
        depth: usize,
        scenes: &mut Vec<Value>,
    ) -> Result<Vec<Value>> {
        let slot = Key::new("outline", parent);
        let mut result = Vec::new();
        for token in self.order.remove(&slot).unwrap_or_default() {
            let key = slot.member(&token);
            if self.rows.get(&key).is_none_or(|v| v["$parent"] != parent) {
                continue;
            }
            let mut item = self.rows.remove(&key).unwrap();
            item.as_object_mut().unwrap().remove("$parent");
            if key.area == "scenes" {
                item["blocks"] = Value::Array(self.sequence("blocks", &key.id));
                item["choices"] = Value::Array(self.sequence("choices", &key.id));
                scenes.push(item);
                result.push(json!({"type":"scene","id":key.id}));
            } else {
                if depth >= 12 {
                    return Err(Invalid("Merged outline exceeds 12 nested groups"));
                }
                item["children"] = Value::Array(self.assemble(&key.id, depth + 1, scenes)?);
                result.push(item);
            }
        }
        Ok(result)
    }

    pub fn finish(mut self) -> Result<Project> {
        let mut project = self
            .rows
            .remove(&Key::project())
            .ok_or(Invalid("Missing project"))?;
        for area in COLLECTIONS {
            let rows = self.sequence(area, "");
            if matches!(area, "templates" | "entries") {
                if !rows.is_empty() && project.get("world").is_none() {
                    project["world"] = json!({"templates":[],"entries":[]});
                }
                if let Some(world) = project.get_mut("world") {
                    world[area] = Value::Array(rows);
                }
            } else if !rows.is_empty() || project.get(area).is_some() {
                project[area] = Value::Array(rows);
            }
        }
        let mut scenes = Vec::new();
        let outline = self.assemble("", 0, &mut scenes)?;
        if !self.rows.is_empty() {
            return Err(Invalid(
                "Merged outline contains a cycle or a missing parent",
            ));
        }
        if project.get("outline").is_some() || outline.iter().any(|node| node["type"] == "group") {
            project["outline"] = Value::Array(outline);
        }
        project["scenes"] = Value::Array(scenes);
        let mut project: Project =
            serde_json::from_value(project).map_err(|_| Invalid("Incompatible project fields"))?;
        if project
            .storylines
            .iter()
            .flatten()
            .flat_map(|s| &s.beats)
            .any(|b| b.anchor.is_some())
        {
            use crate::bible::AnchorKind;
            let mut owners = HashMap::new();
            for scene in &project.scenes {
                for b in &scene.blocks {
                    owners.insert((AnchorKind::Line, b.id.as_str()), &scene.id);
                }
                for c in &scene.choices {
                    owners.insert((AnchorKind::Choice, c.id.as_str()), &scene.id);
                }
            }
            for beat in project
                .storylines
                .iter_mut()
                .flatten()
                .flat_map(|s| &mut s.beats)
            {
                if let Some(anchor) = &beat.anchor {
                    beat.scene_id = Some(
                        (*owners
                            .get(&(anchor.kind, anchor.id.as_str()))
                            .ok_or(Invalid("Missing beat anchor"))?)
                        .clone(),
                    );
                }
            }
        }
        Ok(project)
    }
}
