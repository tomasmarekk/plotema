//! Library transfers operate on the authenticated project header. Scenes
//! remain immutable, including their local relationships and map pins.
use super::{metadata::MetadataChange, paged};
use crate::{
    Caller,
    Error::{Corrupt, Invalid},
    Result, Store,
    bible::{optional_ref, references},
    model::{Project, check_color, check_id, check_name},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    id: String,
    revision: i64,
    kind: Kind,
}

#[derive(Deserialize)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Cast,
    World,
}

// The Full editor receives a whole document. Paged clients receive only
// the destination catalog used in the review and the new revision number.
fn catalog(project: &Project, cast: bool) -> Value {
    let mut result = super::library::summary(project, true);
    result["scenes"] = json!([]);
    result["assets"] = json!(project.assets.as_deref().unwrap_or_default());
    if cast {
        result["characters"] = json!(project.characters);
        result["relationships"] = project
            .relationships
            .iter()
            .flatten()
            .map(|r| {
                json!({"id":r.id, "from":r.from, "to":r.to, "label":r.label,
                          "tone":r.tone, "description":r.description})
            })
            .collect();
    } else {
        result["characters"] = json!([]);
        result["locations"] = json!(project.locations.as_deref().unwrap_or_default());
        result["world"] = json!(project.world.as_ref().unwrap_or(&Default::default()));
    }
    result
}

// The signed-off request already fixed the order of the new records. On
// retry recover their IDs from the appended suffix of the committed catalog.
// Existing targets stay in place. No generated ID comes from the client.
pub(super) fn replay(project: &Project, action: &str, request: &Value) -> Result<Value> {
    let cast = action == "castCopyApply";
    let view = catalog(project, cast);
    let mut result = json!({});
    let pairs: &[(&str, &str)] = if cast {
        &[("characters", "characterIds")]
    } else {
        &[
            ("templates", "templateIds"),
            ("entries", "entryIds"),
            ("locations", "locationIds"),
        ]
    };
    for &(key, field) in pairs {
        let selection = request[key].as_array().ok_or(Corrupt)?;
        let rows = if matches!(key, "templates" | "entries") {
            &view["world"][key]
        } else {
            &view[key]
        }
        .as_array()
        .ok_or(Corrupt)?;
        let added = selection.iter().filter(|row| row["targetId"] == "").count();
        let mut tail = rows[rows.len().checked_sub(added).ok_or(Corrupt)?..].iter();
        let mut ids = Vec::new();
        for row in selection {
            let id = row["targetId"].as_str().ok_or(Corrupt)?;
            ids.push(if id.is_empty() {
                tail.next().ok_or(Corrupt)?["id"].as_str().ok_or(Corrupt)?
            } else {
                id
            });
        }
        result[field] = json!(ids);
    }
    result["project"] = view;
    Ok(result)
}

impl Store {
    pub(crate) fn script_copy_target(&self, payload: Value) -> Result<Value> {
        let Read { id, revision, kind } = parse(payload)?;
        let (_, _, project) = self.read_script_metadata(&id, revision)?;
        if matches!(kind, Kind::Cast) {
            return Ok(catalog(&project, true));
        }
        // The open World editor already has its templates, assets and link
        // picker. Only load locations and base-plan usage for map warnings.
        let mut pins = HashMap::<String, usize>::new();
        let mut marks = HashMap::<&str, usize>::new();
        if project
            .locations
            .as_ref()
            .is_some_and(|places| !places.is_empty())
        {
            self.script_wording_source(&id, revision)?
                .visit(|scene, _| {
                    if scene.pin.is_some()
                        && scene.floor_id.as_deref().unwrap_or_default().is_empty()
                        && let Some(place) = scene.location_id
                    {
                        *pins.entry(place).or_default() += 1;
                    }
                    Ok(())
                })?;
        }
        for mark in project.map_marks.iter().flatten() {
            if mark.floor_id.as_deref().unwrap_or_default().is_empty() {
                *marks.entry(&mark.location_id).or_default() += 1;
            }
        }
        Ok(
            json!({"id":id, "revision":revision, "locations":project.locations.as_deref().unwrap_or_default(),
                  "mapUsage":{"pins":pins, "marks":marks}}),
        )
    }

    pub(crate) fn finish_script_copy(
        &self,
        next: Project,
        action: &str,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let (head, directory, previous, data) = self.script_metadata(&next.id, next.revision)?;
        if next.encoded()?.len() > paged::METADATA {
            return Err(Invalid("Paged script metadata exceeds 32 MiB"));
        }
        // Validate every field the two transfer plans can change. Validation
        // of story arcs, sessions and pins stays bound to the existing scenes.
        let mut files = HashSet::new();
        let mut images = HashSet::new();
        for asset in next.assets.iter().flatten() {
            check_id(&mut files, &asset.id)?;
            asset.validate()?;
            if asset.mime.starts_with("image/") {
                images.insert(asset.id.as_str());
            }
        }
        let mut places = HashSet::new();
        for location in next.locations.iter().flatten() {
            check_id(&mut places, &location.id)?;
            check_name(&location.name)?;
            optional_ref(location.map_id.as_deref(), &images, "Invalid map image")?;
            references(location.asset_ids.as_deref(), &files, "Unknown asset")?;
        }
        let mut people = HashSet::new();
        for c in &next.characters {
            check_id(&mut people, &c.id)?;
            check_name(&c.name)?;
            check_color(&c.color)?;
            if let Some(profile) = &c.profile {
                optional_ref(
                    profile.portrait.as_deref(),
                    &images,
                    "Invalid portrait image",
                )?;
                references(profile.asset_ids.as_deref(), &files, "Unknown asset")?;
            }
        }
        {
            let verified = self.verified_paged(&next.id, next.revision, &head)?;
            if let Some(world) = &next.world {
                world.validate_links(&next, Some(&verified.positions))?;
            }
            next.validate_relationships(
                &people,
                &verified.positions.keys().map(String::as_str).collect(),
            )?;
        }
        let cast = matches!(action, "castCopyPreview" | "castCopyApply");
        if matches!(action, "castCopyPreview" | "worldCopyPreview") {
            self.require_media(&next, caller)?;
            return Ok(catalog(&next, cast));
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
            None,
        )?;
        Ok(catalog(&saved, cast))
    }
}
