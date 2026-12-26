//! Project media only. Build a reverse index from one authenticated paged
//! revision. Never consult studio originals or send whole scenes to the client.
mod links;
mod scenes;

use super::{Directory, PAGE, library::summary, metadata::MetadataChange};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    asset_links::Kind,
    model::{Project, check_name, valid_id},
    parse,
    storage::decode,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::Arc};
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Request {
    id: String,
    revision: i64,
    #[serde(default)]
    query: String,
    filter: Option<String>,
    #[serde(default)]
    audio_details: bool,
    asset_id: Option<String>,
    exclude_id: Option<String>,
    locate_id: Option<String>,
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

#[derive(Clone, Default)]
struct Usage {
    kind: Kind,
    id: String,
    owner: Option<Arc<str>>,
    locale: Option<String>,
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
        let mut reference = json!({"kind":self.kind,"id":self.id,"owner":self.owner.as_deref()});
        if let Some(locale) = &self.locale {
            reference["locale"] = json!(locale);
        }
        json!({
            "ref":reference,
            "label":self.label(),"detail":self.context_excerpt(query),
            "primary":self.primary,"context":self.context.as_deref(),
            "offset":self.offset,"duration":self.duration
        })
    }
}

#[derive(Default)]
pub(super) struct Cache {
    pub(super) index: Option<Index>,
    groups: HashMap<super::Key, scenes::Group>,
}

#[derive(Default)]
pub(super) struct Index {
    // IDs, not content hashes. Two records can point at the same file.
    uses: HashMap<String, Vec<Arc<Usage>>>,
    records: Vec<Arc<Usage>>,
    search_bytes: usize,
}

const SEARCH_LIMIT: usize = 48 * 1024 * 1024;

impl Index {
    fn prepare_search(&mut self, item: &mut Usage) {
        // Charge retained strings to this revision's budget too. The new
        // ordering may bring a different set of rows above the limit.
        let remaining = SEARCH_LIMIT - self.search_bytes;
        if item.search.is_none() && remaining > 0 {
            let text = item.search_text();
            if text.len() <= remaining {
                item.search = Some(text.into_boxed_str());
            }
        }
        if let Some(text) = &item.search {
            if text.len() <= remaining {
                self.search_bytes += text.len();
            } else {
                item.search = None;
            }
        }
    }

    fn add(&mut self, asset: &str, mut row: Arc<Usage>) {
        // Scene links are already prepared. A shared gallery row participates
        // in search without storing several copies of its normalized text.
        if let Some(item) = Arc::get_mut(&mut row) {
            self.prepare_search(item);
        }
        self.link(asset, row);
    }

    fn link(&mut self, asset: &str, row: Arc<Usage>) {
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
        // Keep only a page of borrowed rows and the first page as a fallback
        // if a saved selection disappeared or no longer matches the filter.
        let mut seek = input.locate_id.as_deref();
        let mut offset = input.offset;
        let mut first = Vec::new();
        let mut page = Vec::new();
        for (position, asset) in assets.iter().enumerate() {
            if exclude.is_some_and(|a| a.id == asset.id || a.kind() != asset.kind()) {
                continue;
            }
            let uses = self.uses.get(&asset.id).map_or(&[][..], Vec::as_slice);
            let include = match filter {
                "all" => true,
                "image" | "audio" | "document" => asset.kind() == filter,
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
            if seek.is_some() && page.len() == PAGE {
                if first.is_empty() {
                    std::mem::swap(&mut first, &mut page);
                } else {
                    page.clear();
                }
            }
            if matches >= offset && page.len() < PAGE {
                if seek == Some(asset.id.as_str()) {
                    seek = None;
                    offset = matches - page.len();
                }
                page.push((position, asset, uses, hit));
            }
            matches += 1;
        }
        if seek.is_some() && !first.is_empty() {
            page = first;
        }
        // The timing picker identifies a recording even when its namesake
        // is filtered out or on another page. Count only names on this page.
        let mut names = HashMap::new();
        if input.audio_details && !page.is_empty() {
            for (_, file, _, _) in &page {
                names.insert(file.name.as_str(), 0usize);
            }
            for file in assets.iter().filter(|a| a.mime.starts_with("audio/")) {
                if let Some(count) = names.get_mut(file.name.as_str()) {
                    *count += 1;
                }
            }
        }
        for (position, asset, uses, hit) in page {
            if input.audio_details {
                rows.push(json!({"id":asset.id,"name":asset.name,"mime":asset.mime,
                    "bytes":asset.bytes,"hash":asset.hash,"position":position,
                    "description":excerpt(&asset.description,96),
                    "duplicate":names[asset.name.as_str()]>1}));
                continue;
            }
            let sample = hit
                .or_else(|| uses.iter().find(|u| u.kind.name() == filter))
                .or_else(|| uses.first());
            rows.push(json!({"id":asset.id,"name":asset.name,"mime":asset.mime,"bytes":asset.bytes,"hash":asset.hash,
                "usage":uses.len(),"example":sample.map(|u|u.row(&query)),"matchedUse":hit.is_some()}));
        }
        let mut result =
            json!({"rows":rows,"pageSize":PAGE,"total":assets.len(),"matches":matches});
        if input.locate_id.is_some() {
            result["offset"] = json!(offset);
        }
        Ok(result)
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
        if input.audio_details && input.filter.as_deref() != Some("audio") {
            return Err(Invalid("Expected an audio filter"));
        }
        if let Some(id) = &input.locate_id {
            valid_id(id)?;
            if input.hashes.is_some() || input.asset_id.is_some() || input.offset != 0 {
                return Err(Invalid("Invalid media selection"));
            }
        }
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
                        | "document"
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
            if let Some(index) = cache.index.as_ref() {
                return read(index);
            }
            let Directory::Shared { manifest, .. } = directory.as_ref() else {
                return Err(Corrupt);
            };
            let mut index = Index::default();
            index.header(project);
            if project.assets.as_ref().is_some_and(|a| !a.is_empty()) {
                *proof = cache.refresh(self, manifest, directory.count(), project, &mut index)?;
            } else {
                cache.groups.clear();
            }
            read(cache.index.insert(index))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retained_search_strings_count_toward_the_new_budget_and_still_match_on_overflow() {
        let mut row = Usage::record(Kind::Cue, "cue", "Platform", Some("Signal"));
        let mut index = Index::default();
        index.prepare_search(&mut row);
        let bytes = row.search.as_ref().unwrap().len();
        let mut next = Index {
            search_bytes: SEARCH_LIMIT - bytes,
            ..Index::default()
        };
        next.prepare_search(&mut row);
        assert_eq!(next.search_bytes, SEARCH_LIMIT);
        assert!(row.search.is_some());
        let mut full = Index {
            search_bytes: SEARCH_LIMIT - bytes + 1,
            ..Index::default()
        };
        full.prepare_search(&mut row);
        assert_eq!(full.search_bytes, SEARCH_LIMIT - bytes + 1);
        assert!(row.search.is_none());
        assert!(row.matches("signal"));
    }
}
