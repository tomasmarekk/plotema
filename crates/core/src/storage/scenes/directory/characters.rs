//! Character metadata can change independently of immutable scene records.
//! The command never accepts the directory, an existing asset, or a new ID
//! for an existing character from the caller.
use super::{Directory, PAGE, TABLE, binding, upsert};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    assets::Asset,
    bible::{Profile, optional_ref, references},
    line_history,
    model::{Character, Project, check_color, check_id, check_name, valid_id},
    parse,
    storage::{
        Commit, SavedHead, decode,
        scenes::{encode_manifest, paged},
    },
};
use rusqlite::params;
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
    fn cast_metadata(
        &self,
        id: &str,
        revision: i64,
    ) -> Result<(SavedHead, Directory, Project, Vec<u8>)> {
        valid_id(id)?;
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Expected a paged script"));
        }
        let directory = Directory::open(&self.0, id, revision, &head.blob)?;
        let Directory::Shared { manifest, .. } = &directory else {
            return Err(Corrupt);
        };
        let (prefix, suffix) = manifest.metadata();
        let data = [prefix, suffix].concat();
        let project = decode(id, revision, &data)?;
        if !project.scenes.is_empty() || project.updated_at != head.updated_at {
            return Err(Corrupt);
        }
        Ok((head, directory, project, data))
    }

    pub(crate) fn script_characters(&self, payload: Value) -> Result<Value> {
        let Roster { id, revision } = parse(payload)?;
        let (_, _, project, _) = self.cast_metadata(&id, revision)?;
        Ok(
            json!({"id":id,"title":project.title,"revision":revision,"updatedAt":project.updated_at,
            "characters":project.characters,"assets":project.assets.unwrap_or_default()}),
        )
    }

    pub(crate) fn script_appearances(&self, payload: Value) -> Result<Value> {
        let Appearances {
            id,
            revision,
            character_id,
            offset,
            background,
        } = parse(payload)?;
        let (head, directory, project, _) = self.cast_metadata(&id, revision)?;
        if !project.characters.iter().any(|c| c.id == character_id) {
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
        let (head, directory, previous, data) = self.cast_metadata(&id, revision)?;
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
        let mut verified = self.verified_paged(&id, revision, &head)?;
        self.require_media(&next, caller)?;
        let receipt = |p: &Project| json!({"id":id,"revision":p.revision,"updatedAt":p.updated_at,"character":p.characters[index]});
        if next.encoded()? == data {
            return Ok(receipt(&next));
        }
        self.advance(&mut next)?;
        let encoded = next.encoded()?;
        if encoded.len() > paged::METADATA {
            return Err(Invalid("Paged script metadata exceeds 4 MiB"));
        }
        // Every page remains byte-identical. Only bind the directory header
        // to the new manifest. Earlier revisions retain their original cast.
        let Directory::Shared {
            manifest, header, ..
        } = directory
        else {
            return Err(Corrupt);
        };
        let mut body = paged::start_manifest(&encoded, manifest.count)?;
        for scene in manifest.keys() {
            body.extend_from_slice(scene);
        }
        body.extend_from_slice(&encoded);
        let db = &self.0;
        let blob = encode_manifest(db, &id, &body, true)?;
        let bytes = serde_json::to_vec(&header).map_err(|_| Corrupt)?;
        upsert(db, TABLE)?.execute(params![id, -1, binding(&id, &blob, &bytes), bytes])?;
        self.publish_head(&next, Commit::Save)?;
        self.record_revision(&next, Some(&previous), Commit::Save, caller, &blob)?;
        if renamed {
            let affected = verified
                .cast
                .appearances(&key)
                .flat_map(|(_, credit)| credit.ids.iter().map(|line| line.as_ref()));
            line_history::renamed(db, &next, affected)?;
        }
        verified.ordered(self, &blob, &next, data.len(), encoded.len(), 0)?;
        Ok(receipt(&next))
    }
}
