//! Character metadata can change independently of immutable scene records.
//! The command never accepts the directory, an existing asset, or a new ID
//! for an existing character from the caller.
use super::{PAGE, metadata::MetadataChange};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    assets::Asset,
    bible::{Profile, optional_ref, references},
    model::{Character, Project, check_color, check_id, check_name},
    parse,
    storage::{decode, scenes::paged},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Roster {
    id: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Appearances {
    id: String,
    revision: i64,
    character_id: String,
    peer_id: Option<String>,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    background: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    character_id: Option<String>,
    fields: Fields,
    #[serde(default)]
    assets: Vec<Asset>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fields {
    name: String,
    description: String,
    color: String,
    profile: Option<Profile>,
}

fn attach(project: &mut Project, person: &Character, new: Vec<Asset>) -> Result<()> {
    let profile = person.profile.as_ref();
    let portrait = profile.and_then(|p| p.portrait.as_deref());
    let links = profile.and_then(|p| p.asset_ids.as_deref());
    if !new.is_empty() {
        let linked: HashSet<_> = links
            .into_iter()
            .flatten()
            .map(String::as_str)
            .chain(portrait)
            .collect();
        if new.iter().any(|a| !linked.contains(a.id.as_str())) {
            return Err(Invalid("New media must be attached to this character"));
        }
        project.assets.get_or_insert_default().extend(new);
    }
    let mut files = HashSet::new();
    let mut images = HashSet::new();
    for asset in project.assets.iter().flatten() {
        check_id(&mut files, &asset.id)?;
        asset.validate()?;
        if asset.mime.starts_with("image/") {
            images.insert(asset.id.as_str());
        }
    }
    optional_ref(portrait, &images, "Invalid portrait image")?;
    references(links, &files, "Unknown asset")
}

impl Store {
    pub(crate) fn script_characters(&self, payload: Value) -> Result<Value> {
        let Roster { id, revision } = parse(payload)?;
        let (_, _, project) = self.read_script_metadata(&id, revision)?;
        Ok(
            json!({"id":id,"title":project.title,"revision":revision,"updatedAt":project.updated_at,
            "characters":project.characters,"assets":project.assets.as_deref().unwrap_or_default()}),
        )
    }

    pub(crate) fn script_appearances(&self, payload: Value) -> Result<Value> {
        let Appearances {
            id,
            revision,
            character_id,
            peer_id,
            offset,
            background,
        } = parse(payload)?;
        let (head, directory, project) = self.read_script_metadata(&id, revision)?;
        if !project.characters.iter().any(|c| c.id == character_id)
            || peer_id.as_ref().is_some_and(|peer| {
                peer == &character_id || !project.characters.iter().any(|c| &c.id == peer)
            })
        {
            return Err(NotFound);
        }
        if background
            && self.prepare_paged_check(id.clone(), revision, &head, paged::PREPARE_BYTES)?
        {
            return Ok(json!({"pending":true}));
        }
        let verified = self.verified_paged(&id, revision, &head)?;
        let mut entries = verified
            .cast
            .appearances(&character_id)
            .filter(|(scene, _)| {
                peer_id
                    .as_ref()
                    .is_none_or(|p| verified.cast.present(p, scene))
            })
            .map(|(scene, credit)| {
                Ok((
                    *verified.positions.get(scene).ok_or(Corrupt)?,
                    scene,
                    credit,
                ))
            })
            .collect::<Result<Vec<_>>>()?;
        entries.sort_unstable_by_key(|e| e.0);
        let mut page = None;
        let mut rows = Vec::new();
        for &(position, key, credit) in entries.iter().skip(offset).take(PAGE) {
            let number = position / PAGE;
            if !matches!(page,Some((i,_)) if i==number) {
                page = Some((number, directory.page(&self.0, &id, number)?));
            }
            let row = page
                .as_ref()
                .and_then(|(_, rows)| rows.get(position % PAGE))
                .ok_or(Corrupt)?;
            if row.id != key {
                return Err(Corrupt);
            }
            rows.push(json!({"scene":row.summary(position),"lines":credit.lines,"listening":credit.listening,
                "listed":credit.listed,"first":credit.ids.first().map(|v|v.as_ref())}));
        }
        Ok(
            json!({"revision":revision,"offset":offset,"total":entries.len(),"pageSize":PAGE,"rows":rows,
            "lines":entries.iter().map(|e|e.2.lines).sum::<usize>(),
            "listening":entries.iter().map(|e|e.2.listening).sum::<usize>()}),
        )
    }

    pub(crate) fn save_script_character(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Edit {
            id,
            revision,
            character_id,
            fields,
            assets,
        } = parse(payload)?;
        check_name(&fields.name)?;
        check_color(&fields.color)?;
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        let mut next = decode(&id, revision, &data)?;
        let slot = character_id
            .as_ref()
            .map(|key| {
                next.characters
                    .iter()
                    .position(|c| c.id == *key)
                    .ok_or(NotFound)
            })
            .transpose()?;
        let key = character_id.unwrap_or_else(|| Uuid::new_v4().to_string());
        if slot.is_none() && next.characters.iter().any(|c| c.id == key) {
            return Err(Invalid("Duplicate ID"));
        }
        let person = Character {
            id: key.clone(),
            name: fields.name,
            description: fields.description,
            color: fields.color,
            profile: fields.profile,
        };
        attach(&mut next, &person, assets)?;
        let renamed = slot.is_some_and(|i| next.characters[i].name != person.name);
        let index = slot.unwrap_or(next.characters.len());
        if slot.is_some() {
            next.characters[index] = person;
        } else {
            next.characters.push(person);
        }
        let saved = self.publish_metadata_change(
            MetadataChange {
                head,
                directory,
                previous,
                data,
                next,
            },
            caller,
            renamed.then_some(key),
        )?;
        Ok(
            json!({"id":id,"revision":saved.revision,"updatedAt":saved.updated_at,"character":saved.characters[index]}),
        )
    }
}
