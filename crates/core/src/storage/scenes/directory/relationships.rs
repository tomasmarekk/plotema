//! A pair is addressed from either character. Read only its history and
//! linked scene headings. The cast index counts each shared scene once,
//! regardless of the number of lines or whether anyone speaks.
use super::{PAGE, metadata::MetadataChange, roster};
use crate::{
    Caller,
    Error::{Invalid, NotFound},
    Result, Store,
    bible::{Relationship, Tone, Turn},
    model::Project,
    parse,
    storage::{decode, scenes::paged},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    id: String,
    revision: i64,
    character_id: String,
    peer_id: Option<String>,
    picker: Option<Picker>,
    #[serde(default)]
    background: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Picker {
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    only: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    character_id: String,
    peer_id: String,
    change: Change,
}

#[derive(Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Change {
    Relationship {
        relationship_id: Option<String>,
        reverse: bool,
        label: String,
        description: String,
        tone: Option<Tone>,
    },
    Turn {
        relationship_id: String,
        turn_id: Option<String>,
        scene_id: Option<String>,
        label: String,
        description: String,
        tone: Option<Tone>,
    },
    RemoveRelationship {
        relationship_id: String,
    },
    RemoveTurn {
        relationship_id: String,
        turn_id: String,
    },
}

fn require_pair(project: &Project, person: &str, peer: Option<&str>) -> Result<()> {
    let known = |key: &str| project.characters.iter().any(|c| c.id == key);
    if !known(person) || peer.is_some_and(|key| !known(key)) {
        return Err(NotFound);
    }
    if peer == Some(person) {
        return Err(Invalid("A relationship needs two distinct characters"));
    }
    Ok(())
}

fn other<'a>(link: &'a Relationship, person: &str) -> Option<&'a str> {
    if link.from == person {
        Some(&link.to)
    } else if link.to == person {
        Some(&link.from)
    } else {
        None
    }
}

fn apply(
    project: &mut Project,
    person: String,
    peer: String,
    change: Change,
) -> Result<(String, Option<String>)> {
    let links = project.relationships.get_or_insert_default();
    let index = |id: &str| {
        links
            .iter()
            .position(|r| r.id == id && other(r, &person) == Some(&peer))
            .ok_or(NotFound)
    };
    match change {
        Change::Relationship {
            relationship_id,
            reverse,
            label,
            description,
            tone,
        } => {
            if label.trim().is_empty()
                || label.contains(char::is_control)
                || label.chars().count() > 240
            {
                return Err(Invalid(
                    "A relationship needs a single-line label of up to 240 characters",
                ));
            }
            let slot = relationship_id.as_deref().map(index).transpose()?;
            let id = relationship_id.unwrap_or_else(|| Uuid::new_v4().to_string());
            let (from, to) = if reverse {
                (peer, person)
            } else {
                (person, peer)
            };
            let turns = slot.and_then(|i| links[i].turns.take());
            let link = Relationship {
                id: id.clone(),
                from,
                to,
                label,
                description,
                tone,
                turns,
            };
            match slot {
                Some(i) => links[i] = link,
                None => links.push(link),
            }
            Ok((id, None))
        }
        Change::Turn {
            relationship_id,
            turn_id,
            scene_id,
            label,
            description,
            tone,
        } => {
            let i = index(&relationship_id)?;
            let turns = links[i].turns.get_or_insert_default();
            let slot = turn_id
                .as_ref()
                .map(|id| turns.iter().position(|t| &t.id == id).ok_or(NotFound))
                .transpose()?;
            let id = turn_id.unwrap_or_else(|| Uuid::new_v4().to_string());
            let turn = Turn {
                id: id.clone(),
                scene_id: scene_id.filter(|v| !v.is_empty()),
                label,
                description,
                tone,
            };
            match slot {
                Some(i) => turns[i] = turn,
                None => turns.push(turn),
            }
            Ok((relationship_id, Some(id)))
        }
        Change::RemoveRelationship { relationship_id } => {
            links.remove(index(&relationship_id)?);
            if links.is_empty() {
                project.relationships = None;
            }
            Ok((relationship_id, None))
        }
        Change::RemoveTurn {
            relationship_id,
            turn_id,
        } => {
            let i = index(&relationship_id)?;
            let turns = links[i].turns.as_mut().ok_or(NotFound)?;
            turns.remove(turns.iter().position(|t| t.id == turn_id).ok_or(NotFound)?);
            if turns.is_empty() {
                links[i].turns = None;
            }
            Ok((relationship_id, Some(turn_id)))
        }
    }
}

impl Store {
    pub(crate) fn script_relationships(&self, payload: Value) -> Result<Value> {
        let Query {
            id,
            revision,
            character_id,
            peer_id,
            picker,
            background,
        } = parse(payload)?;
        let (head, directory, project) = self.read_script_metadata(&id, revision)?;
        require_pair(&project, &character_id, peer_id.as_deref())?;
        if background
            && self.prepare_paged_check(id.clone(), revision, &head, paged::PREPARE_BYTES)?
        {
            return Ok(json!({"pending":true}));
        }
        let verified = self.verified_paged(&id, revision, &head)?;
        let mut linked: HashMap<&str, Vec<&Relationship>> = HashMap::new();
        for link in project.relationships.iter().flatten() {
            if let Some(peer) = other(link, &character_id) {
                linked.entry(peer).or_default().push(link);
            }
        }
        // One pass over existing credits. A crowded scene should never
        // materialize all possible character pairs.
        let mut peers: Vec<_> = project
            .characters
            .iter()
            .filter(|c| c.id != character_id)
            .map(|c| {
                let count = linked.get(c.id.as_str()).map_or(0, Vec::len);
                let shared = verified
                    .cast
                    .appearances(&c.id)
                    .filter(|(s, _)| verified.cast.present(&character_id, s))
                    .count();
                (c, count, shared)
            })
            .collect();
        peers.sort_by_key(|&(_, count, shared)| (count == 0, std::cmp::Reverse(shared)));
        let selected = match peer_id.as_deref() {
            Some(id) => peers.iter().find(|p| p.0.id == id),
            None => peers.first(),
        };
        let peer = selected.map(|p| p.0.id.as_str());
        let mut result =
            json!({"id":id,"revision":revision,"characterId":character_id,"peerId":peer});
        if let Some(picker) = picker {
            let search = roster::Search::new(&picker.query, picker.offset)?;
            let mut matches = 0;
            let mut rows = Vec::new();
            for (c, links, shared) in &peers {
                if !search.matches(c) {
                    continue;
                }
                if matches >= picker.offset && rows.len() < PAGE {
                    rows.push(json!({"id":c.id,"name":c.name,"color":c.color,
                        "detail":roster::subtitle(c),"links":links,"shared":shared}));
                }
                matches += 1;
            }
            result["options"] = json!({"rows":rows,"matches":matches,"offset":picker.offset});
            if picker.only {
                return Ok(result);
            }
            if let Some((c, _, shared)) = selected {
                let portrait = roster::portrait(c);
                result["peer"] = json!({"id":c.id,"name":c.name,"description":"","color":c.color,
                    "profile":{"portrait":portrait.unwrap_or_default()}});
                result["shared"] = json!(shared);
                if let Some(key) = portrait
                    && let Some(asset) = project.assets.iter().flatten().find(|a| a.id == key)
                {
                    result["portrait"] = roster::brief(asset);
                }
            }
        } else {
            result["peers"] = Value::Array(
                peers
                    .iter()
                    .filter(|&&(_, n, s)| n > 0 || s > 0)
                    .map(|(c, links, shared)| json!({"id":c.id,"links":links,"shared":shared}))
                    .collect(),
            );
        }
        let links = peer.and_then(|p| linked.remove(p)).unwrap_or_default();
        let places = links
            .iter()
            .flat_map(|r| r.turns.iter().flatten())
            .filter_map(|t| t.scene_id.as_deref());
        let scenes:Vec<_>=directory.selected(&self.0,&id,&verified.positions,places)?.into_iter()
            .map(|row|json!({"id":row.id,"title":row.title,"position":verified.positions[&row.id],"number":row.number,"omitted":row.omitted})).collect();
        result["relationships"] = json!(links);
        result["scenes"] = Value::Array(scenes);
        Ok(result)
    }

    pub(crate) fn save_script_relationship(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Edit {
            id,
            revision,
            character_id,
            peer_id,
            change,
        } = parse(payload)?;
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        require_pair(&previous, &character_id, Some(&peer_id))?;
        let mut next = decode(&id, revision, &data)?;
        let (relationship_id, turn_id) = apply(&mut next, character_id, peer_id, change)?;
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
        Ok(
            json!({"id":id,"revision":saved.revision,"updatedAt":saved.updated_at,"relationshipId":relationship_id,"turnId":turn_id}),
        )
    }
}
