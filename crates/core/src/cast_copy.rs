//! Selective, independent copies between two active projects. Only identifiers
//! and field selections come from the client. Resolve them on both saved heads
//! again at commit time, inside the transaction that checked both grants.
use crate::{
    Caller,
    Error::{Conflict, CorruptMedia, Invalid},
    Result, Store,
    assets::{self, Asset},
    bible::{Field, Profile, Relationship},
    model::{Character, Project, check_name},
    parse,
    storage::Commit,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

const LIMIT: usize = 500;
const MAX_MEDIA_BYTES: usize = 128 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Source {
    id: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    source_id: String,
    source_revision: i64,
    characters: Vec<Selection>,
    relationship_ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    source_id: String,
    target_id: String,
    name: String,
    allow_duplicate_name: bool,
    fields: Vec<String>,
    custom: Vec<usize>,
    asset_ids: Vec<String>,
}

fn key(name: &str) -> String {
    name.trim().nfc().collect::<String>().to_lowercase()
}

fn summary(project: Project) -> Value {
    let mut ids = HashSet::new();
    for profile in project.characters.iter().filter_map(|c| c.profile.as_ref()) {
        ids.extend(profile.asset_ids.iter().flatten());
        ids.extend(&profile.portrait);
    }
    let assets: Vec<_> = project
        .assets
        .iter()
        .flatten()
        .filter(|a| ids.contains(&a.id))
        .collect();
    let mut relationships = project.relationships.unwrap_or_default();
    for link in &mut relationships {
        link.turns = None;
    }
    json!({"id":project.id,"title":project.title,"revision":project.revision,
        "characters":project.characters,"assets":assets,"relationships":relationships})
}

type AssetKey<'a> = (&'a str, &'a str, &'a str, &'a str, usize);

fn metadata(asset: &Asset) -> AssetKey<'_> {
    (
        &asset.hash,
        &asset.name,
        &asset.description,
        &asset.mime,
        asset.bytes,
    )
}

// Different captions on the same bytes are distinct library items. Use one
// destination ID for identical items, without changing any existing references.
struct Media<'a> {
    store: &'a Store,
    source: HashMap<&'a str, &'a Asset>,
    library: HashMap<AssetKey<'a>, String>,
    canonical: HashMap<&'a str, String>,
    originals: HashMap<&'a str, (&'a str, usize)>,
    bytes: usize,
    mapped: HashMap<&'a str, String>,
    added: Vec<Asset>,
}

impl<'a> Media<'a> {
    fn new(store: &'a Store, source: &'a Project, target: &'a [Asset]) -> Self {
        let mut library = HashMap::new();
        let mut canonical = HashMap::new();
        for asset in target {
            let id = library
                .entry(metadata(asset))
                .or_insert_with(|| asset.id.clone());
            canonical.insert(asset.id.as_str(), id.clone());
        }
        Self {
            store,
            source: source
                .assets
                .iter()
                .flatten()
                .map(|a| (a.id.as_str(), a))
                .collect(),
            library,
            canonical,
            originals: HashMap::new(),
            bytes: 0,
            mapped: HashMap::new(),
            added: Vec::new(),
        }
    }

    fn copy(&mut self, id: &str) -> Result<String> {
        if let Some(local) = self.mapped.get(id) {
            return Ok(local.clone());
        }
        let &asset = self.source.get(id).ok_or(Invalid("Unknown source asset"))?;
        // Bound total work before reading any blobs, charging each hash once
        // even if it is selected under multiple names or on multiple profiles.
        let expected = (asset.mime.as_str(), asset.bytes);
        match self.originals.insert(&asset.hash, expected) {
            None => {
                self.bytes += asset.bytes;
                if self.bytes > MAX_MEDIA_BYTES {
                    return Err(Invalid("Selected cast media exceeds 128 MiB"));
                }
            }
            Some(prior) if prior != expected => return Err(CorruptMedia),
            Some(_) => {}
        }
        let local = self.library.entry(metadata(asset)).or_insert_with(|| {
            let mut item = asset.clone();
            item.id = Uuid::new_v4().to_string();
            let id = item.id.clone();
            self.added.push(item);
            id
        });
        self.mapped.insert(&asset.id, local.clone());
        Ok(local.clone())
    }

    fn finish(self) -> Result<Vec<Asset>> {
        // Recheck the originals on apply. No uploader receipts are created.
        for (hash, expected) in self.originals {
            let (mime, data) = self.store.verified_media(hash)?;
            if (mime.as_str(), data.len()) != expected {
                return Err(CorruptMedia);
            }
        }
        Ok(self.added)
    }
}

fn custom_names(fields: &[Field]) -> HashMap<String, Option<usize>> {
    let mut by_name = HashMap::new();
    for (i, field) in fields.iter().enumerate() {
        by_name
            .entry(key(&field.name))
            .and_modify(|slot| *slot = None)
            .or_insert(Some(i));
    }
    by_name
}

fn copy_custom(source: &Profile, target: &mut Profile, indices: &[usize]) -> Result<()> {
    let fields = source.fields.as_deref().unwrap_or_default();
    let local = target.fields.get_or_insert_default();
    let mut incoming = custom_names(fields);
    let by_name = custom_names(local);
    for &i in indices {
        let field = fields.get(i).ok_or(Invalid("Unknown custom field"))?;
        let name = key(&field.name);
        if name.is_empty()
            || field.value.trim().is_empty()
            || incoming.remove(&name) != Some(Some(i))
        {
            return Err(Invalid("Select distinct, nonempty custom fields"));
        }
        match by_name.get(&name) {
            Some(Some(index)) => local[*index].value.clone_from(&field.value),
            Some(None) => return Err(Invalid("Ambiguous destination custom field")),
            None => local.push(Field {
                name: field.name.clone(),
                value: field.value.clone(),
            }),
        }
    }
    Ok(())
}

fn copy_details(
    source: &Character,
    target: &mut Character,
    selection: &Selection,
    media: &mut Media<'_>,
) -> Result<()> {
    let mut fields = HashSet::new();
    for field in &selection.fields {
        if !fields.insert(field.as_str()) {
            return Err(Invalid("Repeated character field"));
        }
    }
    if fields.remove("color") {
        if selection.target_id.is_empty() {
            return Err(Invalid("New characters already use their source color"));
        }
        target.color.clone_from(&source.color);
    }
    if fields.remove("description") {
        if source.description.trim().is_empty() {
            return Err(Invalid("Empty character description"));
        }
        target.description.clone_from(&source.description);
    }
    if fields.is_empty() && selection.custom.is_empty() && selection.asset_ids.is_empty() {
        return Ok(());
    }
    let from = source
        .profile
        .as_ref()
        .ok_or(Invalid("Missing source profile"))?;
    let to = target.profile.get_or_insert_default();
    for field in fields {
        let (value, slot) = match field {
            "role" => (&from.role, &mut to.role),
            "age" => (&from.age, &mut to.age),
            "gender" => (&from.gender, &mut to.gender),
            "aliases" => (&from.aliases, &mut to.aliases),
            "occupation" => (&from.occupation, &mut to.occupation),
            "goals" => (&from.goals, &mut to.goals),
            "conflict" => (&from.conflict, &mut to.conflict),
            "arc" => (&from.arc, &mut to.arc),
            "backstory" => (&from.backstory, &mut to.backstory),
            "personality" => (&from.personality, &mut to.personality),
            "voice" => (&from.voice, &mut to.voice),
            "actor" => (&from.actor, &mut to.actor),
            "pronunciation" => (&from.pronunciation, &mut to.pronunciation),
            "notes" => (&from.notes, &mut to.notes),
            "portrait" => {
                let id = from
                    .portrait
                    .as_deref()
                    .ok_or(Invalid("Missing portrait"))?;
                let local = media.copy(id)?;
                if to
                    .portrait
                    .as_deref()
                    .and_then(|id| media.canonical.get(id))
                    != Some(&local)
                {
                    to.portrait = Some(local);
                }
                continue;
            }
            _ => return Err(Invalid("Unknown character field")),
        };
        if value.as_ref().is_none_or(|v| v.trim().is_empty()) {
            return Err(Invalid("Empty character field"));
        }
        slot.clone_from(value);
    }
    if !selection.custom.is_empty() {
        copy_custom(from, to, &selection.custom)?;
    }
    if !selection.asset_ids.is_empty() {
        let mut available: HashSet<_> = from.asset_ids.iter().flatten().collect();
        let local = to.asset_ids.get_or_insert_default();
        let mut seen: HashSet<_> = local
            .iter()
            .map(|id| media.canonical[id.as_str()].clone())
            .collect();
        for id in &selection.asset_ids {
            if !available.remove(id) {
                return Err(Invalid("Select distinct attachments from this character"));
            }
            let id = media.copy(id)?;
            if seen.insert(id.clone()) {
                local.push(id);
            }
        }
    }
    Ok(())
}

fn copy_links(
    project: &mut Project,
    source: Option<Vec<Relationship>>,
    mapping: &HashMap<String, String>,
    ids: &[String],
) -> Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let mut links: HashMap<_, _> = source
        .into_iter()
        .flatten()
        .map(|r| (r.id.clone(), r))
        .collect();
    let local = project.relationships.get_or_insert_default();
    let mut existing: HashSet<_> = local
        .iter()
        .map(|r| (r.from.clone(), r.to.clone(), key(&r.label)))
        .collect();
    for id in ids {
        let mut link = links
            .remove(id)
            .ok_or(Invalid("Select distinct source relationships"))?;
        let endpoint = |s: &str| {
            mapping
                .get(s)
                .cloned()
                .ok_or(Invalid("Select both relationship endpoints"))
        };
        link.from = endpoint(&link.from)?;
        link.to = endpoint(&link.to)?;
        if !existing.insert((link.from.clone(), link.to.clone(), key(&link.label))) {
            return Err(Invalid("This relationship already exists"));
        }
        link.id = Uuid::new_v4().to_string();
        link.turns = None;
        local.push(link);
    }
    Ok(())
}

fn transfer(
    store: &Store,
    project: &mut Project,
    source: Project,
    request: Request,
) -> Result<Vec<String>> {
    let incoming: HashMap<_, _> = source.characters.iter().map(|c| (&c.id, c)).collect();
    let local: HashMap<_, _> = project
        .characters
        .iter()
        .enumerate()
        .map(|(i, c)| (c.id.clone(), i))
        .collect();
    let mut names: HashSet<_> = project.characters.iter().map(|c| key(&c.name)).collect();
    let mut media = Media::new(
        store,
        &source,
        project.assets.as_deref().unwrap_or_default(),
    );
    let mut used = HashSet::new();
    let mut mapping = HashMap::new();
    let mut result = Vec::new();
    for item in request.characters {
        let person = incoming
            .get(&item.source_id)
            .ok_or(Invalid("Unknown source character"))?;
        if mapping.contains_key(&item.source_id) {
            return Err(Invalid("Select distinct source characters"));
        }
        let target = if item.target_id.is_empty() {
            let name = item.name.trim();
            check_name(name)?;
            if !names.insert(key(name)) && !item.allow_duplicate_name {
                return Err(Invalid("Confirm the duplicate character name"));
            }
            project.characters.push(Character {
                id: Uuid::new_v4().to_string(),
                name: name.into(),
                color: person.color.clone(),
                description: String::new(),
                profile: None,
            });
            project.characters.last_mut().expect("just inserted")
        } else {
            if !item.name.is_empty()
                || item.allow_duplicate_name
                || !used.insert(item.target_id.clone())
            {
                return Err(Invalid(
                    "Select distinct existing characters without renaming them",
                ));
            }
            let &index = local
                .get(&item.target_id)
                .ok_or(Invalid("Unknown destination character"))?;
            &mut project.characters[index]
        };
        copy_details(person, target, &item, &mut media)?;
        mapping.insert(item.source_id, target.id.clone());
        result.push(target.id.clone());
    }
    let added = media.finish()?;
    if !added.is_empty() {
        project.assets.get_or_insert_default().extend(added);
    }
    copy_links(
        project,
        source.relationships,
        &mapping,
        &request.relationship_ids,
    )?;
    Ok(result)
}

impl Store {
    fn cast_head(&self, id: &str, revision: i64) -> Result<Project> {
        let project = self.snapshot(id, None, true)?;
        if project.revision != revision {
            return Err(Conflict);
        }
        Ok(project)
    }

    pub(super) fn cast_copy(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if !payload.is_object() {
            return Err(Invalid("Expected a cast request"));
        }
        if action == "castCopySource" {
            let request: Source = parse(payload)?;
            return Ok(summary(self.cast_head(&request.id, request.revision)?));
        }
        if payload["characters"].as_array().is_none_or(|rows| {
            !(1..=LIMIT).contains(&rows.len()) || rows.iter().any(|r| !r.is_object())
        }) || payload["relationshipIds"]
            .as_array()
            .is_none_or(|ids| ids.len() > LIMIT)
        {
            return Err(Invalid(
                "Select 1 to 500 characters and up to 500 relationships",
            ));
        }
        let request: Request = parse(payload)?;
        if request.id == request.source_id {
            return Err(Invalid("Select a different source project"));
        }
        let mut project = self.cast_head(&request.id, request.revision)?;
        let source = self.cast_head(&request.source_id, request.source_revision)?;
        let before = project.encoded()?;
        let ids = transfer(self, &mut project, source, request)?;
        project.validate()?;
        if project.encoded()? == before {
            return Err(Invalid("No cast changes selected"));
        }
        let project = if action == "castCopyApply" {
            self.write(project, Commit::Save, caller)?
        } else {
            assets::require_files(&self.0, project.assets.as_deref().unwrap_or_default())?;
            json!(project)
        };
        let mut response = json!({"characterIds":ids});
        response["project"] = project;
        Ok(response)
    }
}
