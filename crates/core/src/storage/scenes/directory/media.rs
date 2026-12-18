//! Project media only. Build a reverse index from one authenticated paged
//! revision. Never consult studio originals or send whole scenes to the client.
mod links;

use super::{Directory, PAGE, library::summary, metadata::MetadataChange};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    asset_links::Kind,
    model::{Project, SceneData, check_name, valid_id},
    parse,
    storage::decode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc};
use unicode_normalization::UnicodeNormalization;

// Only the source cue describes a linked recording. Skip translation maps
// while decoding each authenticated scene, including translated choices.
type MediaScene = SceneData<serde::de::IgnoredAny>;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    revision: i64,
    #[serde(default)]
    query: String,
    filter: Option<String>,
    asset_id: Option<String>,
    exclude_id: Option<String>,
    hashes: Option<Vec<String>>,
    #[serde(default)]
    offset: usize,
}

fn fold(value: &str) -> String {
    value.nfc().collect::<String>().to_lowercase()
}

fn excerpt(value: &str, limit: usize) -> String {
    match value.char_indices().nth(limit) {
        Some((end, _)) => format!("{}…", &value[..end]),
        None => value.to_owned(),
    }
}

#[derive(Default)]
struct Usage {
    kind: Kind,
    id: String,
    owner: Option<Arc<str>>,
    context: Option<Arc<str>>,
    primary: Option<&'static str>,
    scene_title: Option<Arc<str>>,
    label: String,
    detail: String,
    offset: Option<i64>,
    duration: Option<i64>,
    search: Option<Box<str>>,
}

impl Usage {
    fn record(kind: Kind, id: &str, label: &str, detail: Option<&str>) -> Self {
        Self {
            kind,
            id: id.into(),
            label: label.into(),
            detail: detail.unwrap_or_default().into(),
            ..Self::default()
        }
    }

    fn label(&self) -> String {
        match &self.scene_title {
            Some(title) => format!("{title} · {}", self.label),
            None => self.label.clone(),
        }
    }

    fn search_text(&self) -> String {
        fold(&format!(
            "{} {} {} {}",
            self.label(),
            self.detail,
            self.id,
            self.owner.as_deref().unwrap_or_default()
        ))
    }

    fn matches(&self, query: &str) -> bool {
        query.is_empty()
            || match &self.search {
                Some(text) => text.contains(query),
                None => self.search_text().contains(query),
            }
    }

    // Center a late match rather than presenting an unrelated first sentence.
    fn context_excerpt(&self, query: &str) -> String {
        if query.is_empty() || self.detail.chars().nth(320).is_none() {
            return excerpt(&self.detail, 320);
        }
        let source = self.detail.nfc().collect::<String>();
        let key = source.to_lowercase();
        if let Some(at) = key.find(query) {
            let start = key[..at].chars().count().saturating_sub(48);
            if start > 0 {
                let text: String = source.chars().skip(start).take(320).collect();
                return format!("…{}", excerpt(&text, 319));
            }
        }
        excerpt(&self.detail, 320)
    }

    fn row(&self, query: &str) -> Value {
        json!({
            "ref":{"kind":self.kind,"id":self.id,"owner":self.owner.as_deref()},
            "label":self.label(),"detail":self.context_excerpt(query),
            "primary":self.primary,"context":self.context.as_deref(),
            "offset":self.offset,"duration":self.duration
        })
    }
}

#[derive(Default)]
pub(super) struct Index {
    // IDs, not content hashes. Two records can point at the same file.
    uses: HashMap<String, Vec<Arc<Usage>>>,
    records: Vec<Arc<Usage>>,
    search_bytes: usize,
}

impl Index {
    fn add(&mut self, asset: &str, mut row: Arc<Usage>) {
        // A repetitive cue can have thousands of different IDs. Normalize its
        // text once, but cap the extra memory independently of script size.
        // Shared gallery rows and overflow still participate in every search.
        const LIMIT: usize = 48 * 1024 * 1024;
        if self.search_bytes < LIMIT
            && let Some(item) = Arc::get_mut(&mut row)
        {
            let text = item.search_text();
            if text.len() <= LIMIT - self.search_bytes {
                self.search_bytes += text.len();
                item.search = Some(text.into_boxed_str());
            }
        }
        self.uses.entry(asset.to_owned()).or_default().push(row);
    }

    fn gallery(&mut self, row: Usage, ids: Option<&[String]>, cover: Option<&str>) {
        // The cover can also be a gallery member. Count it once.
        if let Some(key) = cover {
            let primary = match row.kind {
                Kind::Character => "cmPortrait",
                Kind::Entry => "arCover",
                _ => "arMap",
            };
            self.add(
                key,
                Arc::new(Usage {
                    primary: Some(primary),
                    ..Usage::record(row.kind, &row.id, &row.label, Some(&row.detail))
                }),
            );
        }
        let row = Arc::new(row);
        self.records.push(row.clone());
        for id in ids.unwrap_or_default() {
            if Some(id.as_str()) != cover {
                self.add(id, row.clone());
            }
        }
    }

    fn header(&mut self, project: &Project) {
        for c in &project.characters {
            let profile = c.profile.as_ref();
            self.gallery(
                Usage::record(
                    Kind::Character,
                    &c.id,
                    &c.name,
                    profile.and_then(|p| p.role.as_deref()),
                ),
                profile.and_then(|p| p.asset_ids.as_deref()),
                profile.and_then(|p| p.portrait.as_deref()),
            );
        }
        let mut places = HashMap::new();
        for place in project.locations.iter().flatten() {
            places.insert(&place.id, &place.name);
            self.gallery(
                Usage::record(Kind::Location, &place.id, &place.name, None),
                place.asset_ids.as_deref(),
                place.map_id.as_deref(),
            );
        }
        for floor in project.floors.iter().flatten() {
            if let Some(id) = &floor.asset_id {
                let name = places.get(&floor.location_id).map_or("", |s| s.as_str());
                self.add(
                    id,
                    Arc::new(Usage {
                        context: Some(floor.location_id.as_str().into()),
                        ..Usage::record(
                            Kind::Floor,
                            &floor.id,
                            &format!("{name} · {}", floor.name),
                            None,
                        )
                    }),
                );
            }
        }
        if let Some(world) = &project.world {
            let templates: HashMap<_, _> = world
                .templates
                .iter()
                .map(|t| (&t.id, t.name.as_str()))
                .collect();
            let mut entries = HashMap::new();
            for entry in &world.entries {
                entries.insert(&entry.id, entry.name.as_str());
                self.gallery(
                    Usage::record(
                        Kind::Entry,
                        &entry.id,
                        &entry.name,
                        templates.get(&entry.template_id).copied(),
                    ),
                    Some(&entry.asset_ids),
                    entry.cover.as_deref(),
                );
            }
            for track in project.world_tracks.iter().flatten() {
                for state in &track.states {
                    if let Some(id) = &state.asset_id {
                        self.add(
                            id,
                            Arc::new(Usage {
                                owner: Some(track.id.as_str().into()),
                                context: Some(track.entry_id.as_str().into()),
                                ..Usage::record(
                                    Kind::State,
                                    &state.id,
                                    &format!("{} · {}", track.title, state.label),
                                    entries.get(&track.entry_id).copied(),
                                )
                            }),
                        );
                    }
                }
            }
        }
    }

    fn scene(&mut self, scene: MediaScene, position: usize, cast: &HashMap<&str, &str>) {
        let number = scene
            .production_number
            .as_ref()
            .map_or_else(|| format!("{:02}", position + 1), |n| format!("#{n}"));
        {
            let heading = if scene.heading.is_empty() {
                number.clone()
            } else {
                format!("{number} · {}", scene.heading)
            };
            self.gallery(
                Usage::record(Kind::Scene, &scene.id, &scene.title, Some(&heading)),
                scene.asset_ids.as_deref(),
                None,
            );
        }
        let owner: Arc<str> = scene.id.into();
        let title: Arc<str> = scene.title.into();
        for (i, b) in scene.blocks.into_iter().enumerate() {
            let Some(timing) = b.timing else { continue };
            let Some(id) = timing.audio_id else { continue };
            let mut label = format!("{:02}", i + 1);
            if let Some(name) = cast.get(b.speaker.as_str()) {
                label.push_str(" · ");
                label.push_str(name);
            }
            self.add(
                &id,
                Arc::new(Usage {
                    kind: Kind::Cue,
                    id: b.id,
                    owner: Some(owner.clone()),
                    scene_title: Some(title.clone()),
                    label,
                    detail: b.text,
                    offset: Some(timing.offset_ms.unwrap_or_default()),
                    duration: timing.duration_ms,
                    ..Usage::default()
                }),
            );
        }
        for (j, shot) in scene.shots.into_iter().enumerate() {
            let context: Arc<str> = shot.id.into();
            for (k, panel) in shot.panels.into_iter().enumerate() {
                if let Some(id) = panel.image_id {
                    let mut label = format!("{:02}.{:02} · {number} · {title}", j + 1, k + 1);
                    if !shot.title.is_empty() {
                        label.push_str(" · ");
                        label.push_str(&shot.title);
                    }
                    self.add(
                        &id,
                        Arc::new(Usage {
                            kind: Kind::Panel,
                            id: panel.id,
                            owner: Some(owner.clone()),
                            context: Some(context.clone()),
                            label,
                            detail: panel.action,
                            ..Usage::default()
                        }),
                    );
                }
            }
        }
    }

    pub(super) fn first_cue(&self, id: &str) -> Option<Value> {
        let cue = self
            .uses
            .get(id)?
            .iter()
            .find(|row| row.kind == Kind::Cue)?;
        Some(json!({"label":cue.label(),"detail":excerpt(&cue.detail,160)}))
    }

    fn page(&self, project: &Project, input: Request) -> Result<Value> {
        let assets = project.assets.as_deref().unwrap_or_default();
        let query = fold(input.query.trim());
        let filter = input.filter.as_deref().unwrap_or("all");
        let mut rows = Vec::new();
        let mut matches = 0;
        if let Some(id) = input.asset_id {
            valid_id(&id)?;
            let asset = assets.iter().find(|a| a.id == id).ok_or(NotFound)?;
            let uses = self.uses.get(&id).map_or(&[][..], Vec::as_slice);
            for row in uses {
                if !row.matches(&query) {
                    continue;
                }
                if matches >= input.offset && rows.len() < PAGE {
                    rows.push(row.row(&query));
                }
                matches += 1;
            }
            return Ok(
                json!({"rows":rows,"pageSize":PAGE,"total":uses.len(),"matches":matches,
                "description":excerpt(&asset.description,2048)}),
            );
        }
        let exclude = input
            .exclude_id
            .as_ref()
            .map(|id| assets.iter().find(|a| &a.id == id).ok_or(NotFound))
            .transpose()?;
        for asset in assets {
            if exclude.is_some_and(|a| {
                a.id == asset.id || a.mime.starts_with("image/") != asset.mime.starts_with("image/")
            }) {
                continue;
            }
            let uses = self.uses.get(&asset.id).map_or(&[][..], Vec::as_slice);
            let include = match filter {
                "all" => true,
                "image" => asset.mime.starts_with("image/"),
                "audio" => asset.mime.starts_with("audio/"),
                "unused" => uses.is_empty(),
                kind => uses.iter().any(|u| u.kind.name() == kind),
            };
            if !include {
                continue;
            }
            let named = query.is_empty()
                || [
                    &asset.name,
                    &asset.description,
                    &asset.mime,
                    &asset.id,
                    &asset.hash,
                ]
                .iter()
                .any(|v| fold(v).contains(&query));
            let hit = if named {
                None
            } else {
                uses.iter().find(|u| u.matches(&query))
            };
            if !named && hit.is_none() {
                continue;
            }
            if matches >= input.offset && rows.len() < PAGE {
                let sample = hit
                    .or_else(|| uses.iter().find(|u| u.kind.name() == filter))
                    .or_else(|| uses.first());
                rows.push(json!({"id":asset.id,"name":asset.name,"mime":asset.mime,"bytes":asset.bytes,"hash":asset.hash,
                    "usage":uses.len(),"example":sample.map(|u|u.row(&query)),"matchedUse":hit.is_some()}));
            }
            matches += 1;
        }
        Ok(json!({"rows":rows,"pageSize":PAGE,"total":assets.len(),"matches":matches}))
    }
}

impl Store {
    // A usage page carries only a short excerpt. An editor needs the full
    // description for exactly one record, even when two files share bytes.
    pub(crate) fn script_asset(&self, payload: Value) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Read {
            id: String,
            revision: i64,
            asset_id: String,
        }
        let Read {
            id,
            revision,
            asset_id,
        } = parse(payload)?;
        valid_id(&asset_id)?;
        let (_, _, project) = self.read_script_metadata(&id, revision)?;
        let asset = project
            .assets
            .iter()
            .flatten()
            .find(|a| a.id == asset_id)
            .ok_or(NotFound)?;
        Ok(json!({"name":asset.name,"description":asset.description}))
    }

    pub(super) fn add_script_assets(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Add {
            id: String,
            revision: i64,
            assets: Vec<crate::assets::Asset>,
        }
        let Add {
            id,
            revision,
            assets,
        } = parse(payload)?;
        if assets.is_empty() {
            return Err(Invalid("Expected new media"));
        }
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        let mut next = decode(&id, revision, &data)?;
        let files = next.assets.get_or_insert_default();
        let mut ids = files
            .iter()
            .map(|a| a.id.as_str())
            .collect::<std::collections::HashSet<_>>();
        let mut hashes = files
            .iter()
            .map(|a| a.hash.as_str())
            .collect::<std::collections::HashSet<_>>();
        for file in &assets {
            crate::model::check_id(&mut ids, &file.id)?;
            file.validate()?;
            if !hashes.insert(&file.hash) {
                return Err(Invalid("Media is already in this project"));
            }
        }
        files.extend(assets);
        let saved = self.publish_metadata_change(
            MetadataChange {
                head,
                directory,
                previous,
                data,
                next,
            },
            caller,
            None,
        )?;
        Ok(summary(&saved, true))
    }

    pub(super) fn save_script_asset(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Edit {
            id: String,
            revision: i64,
            asset_id: String,
            name: String,
            description: String,
        }
        let Edit {
            id,
            revision,
            asset_id,
            name,
            description,
        } = parse(payload)?;
        valid_id(&asset_id)?;
        check_name(&name)?;
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        let mut next = decode(&id, revision, &data)?;
        let asset = next
            .assets
            .iter_mut()
            .flatten()
            .find(|a| a.id == asset_id)
            .ok_or(NotFound)?;
        asset.name = name;
        asset.description = description;
        let saved = self.publish_metadata_change(
            MetadataChange {
                head,
                directory,
                previous,
                data,
                next,
            },
            caller,
            None,
        )?;
        Ok(summary(&saved, true))
    }

    pub(crate) fn script_assets(&self, payload: Value) -> Result<Value> {
        let input: Request = crate::parse(payload)?;
        // Import checks only the catalog, without opening scenes or returning
        // descriptions and usage records for thousands of unrelated files.
        if let Some(hashes) = input.hashes {
            if hashes.is_empty()
                || hashes.len() > 256
                || hashes
                    .iter()
                    .any(|h| h.len() != 64 || !h.bytes().all(|b| b.is_ascii_hexdigit()))
                || input.asset_id.is_some()
                || input.exclude_id.is_some()
                || input.offset != 0
                || !input.query.is_empty()
                || input.filter.is_some()
            {
                return Err(Invalid("Invalid media lookup"));
            }
            let (_, _, project) = self.read_script_metadata(&input.id, input.revision)?;
            let assets = project.assets.as_deref().unwrap_or_default();
            let mut wanted: std::collections::HashSet<_> = hashes.into_iter().collect();
            let mut found = Vec::new();
            for (position, file) in assets.iter().enumerate() {
                if wanted.remove(&file.hash) {
                    found.push(json!({"hash":file.hash, "id":file.id, "position":position}));
                }
            }
            return Ok(json!({"rows":found, "total":assets.len(), "pageSize":PAGE}));
        }
        if input.query.len() > 1024
            || input.filter.as_deref().is_some_and(|k| {
                !matches!(
                    k,
                    "all"
                        | "unused"
                        | "audio"
                        | "image"
                        | "character"
                        | "scene"
                        | "location"
                        | "entry"
                        | "state"
                        | "floor"
                        | "cue"
                        | "panel"
                )
            })
            || input.asset_id.is_some() && (input.filter.is_some() || input.exclude_id.is_some())
        {
            return Err(Invalid("Invalid asset filter"));
        }
        let (_, directory, project) = self.read_script_metadata(&input.id, input.revision)?;
        self.with_project_media(&directory, &project, |index| index.page(&project, input))
    }

    pub(super) fn with_project_media<T>(
        &self,
        directory: &Arc<Directory>,
        project: &Project,
        read: impl FnOnce(&Index) -> Result<T>,
    ) -> Result<T> {
        self.with_media_index(directory, |cache, proof| {
            if let Some(index) = cache.as_ref() {
                return read(index);
            }
            let Directory::Shared { manifest, .. } = directory.as_ref() else {
                return Err(Corrupt);
            };
            let mut index = Index::default();
            index.header(project);
            if project.assets.as_ref().is_some_and(|a| !a.is_empty()) {
                let cast = project
                    .characters
                    .iter()
                    .map(|c| (c.id.as_str(), c.name.as_str()))
                    .collect();
                let mut position = 0;
                let checked = manifest.index_scenes(&self.0, &project.id, |bytes| {
                    let scene: MediaScene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
                    index.scene(scene, position, &cast);
                    position += 1;
                    Ok(())
                })?;
                if position != directory.count() {
                    return Err(Corrupt);
                }
                *proof = checked;
            }
            read(cache.insert(index))
        })
    }
}
