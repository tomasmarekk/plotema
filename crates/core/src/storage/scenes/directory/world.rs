//! The world editor works on header records. Keep script bodies, character
//! biographies and recording logs out of the link picker and write request.
use super::{Directory, PAGE, PAGE_BYTES, metadata::MetadataChange, objectives, variables};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    assets::Asset,
    model::{Project, check_id},
    parse,
    storage::decode,
    world::{self, Target, World, WorldEntry, WorldTemplate},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    id: String,
    revision: i64,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    atlas: bool,
    #[serde(default)]
    continuity: bool,
    #[serde(default)]
    chronology: bool,
    #[serde(default)]
    variables: bool,
    #[serde(default)]
    objectives: bool,
    #[serde(default)]
    breakdown: bool,
    anchor: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    id: String,
    revision: i64,
    ids: Vec<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Edit {
    id: String,
    revision: i64,
    templates: Vec<WorldTemplate>,
    entries: Vec<WorldEntry>,
    remove_templates: Vec<String>,
    remove_entries: Vec<String>,
    assets: Vec<Asset>,
    atlas: Option<super::atlas::Changes>,
    continuity: Option<super::continuity::Changes>,
    chronology: Option<super::events::Changes>,
    variables: Option<variables::Changes>,
    responses: Option<ResponseChanges>,
    objectives: Option<objectives::Changes>,
    breakdown: Option<super::breakdown::Changes>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ResponseChanges {
    #[serde(deserialize_with = "crate::response_model::read")]
    changed: Option<Vec<crate::response_model::ResponseEvent>>,
    removed: Vec<String>,
    variables: variables::Changes,
}

// A missing item in a sparse request is never an implicit removal.
pub(super) fn patch<T>(
    rows: &mut Vec<T>,
    updates: Vec<T>,
    remove: &[String],
    key: impl Fn(&T) -> &String,
) -> Result<()> {
    let mut ids = HashSet::new();
    let mut changes = HashMap::new();
    let mut order = Vec::new();
    for row in updates {
        order.push(key(&row).clone());
        if changes.insert(key(&row).clone(), row).is_some() {
            return Err(Invalid("Duplicate world change"));
        }
    }
    for id in remove {
        if !ids.insert(id.as_str()) || changes.contains_key(id) {
            return Err(Invalid("Ambiguous world change"));
        }
    }
    rows.retain(|row| !ids.remove(key(row).as_str()));
    if !ids.is_empty() {
        return Err(NotFound);
    }
    // Preserve insertion order for newly created templates and entries.
    for row in rows.iter_mut() {
        if let Some(value) = changes.remove(key(row)) {
            *row = value;
        }
    }
    rows.extend(order.into_iter().filter_map(|id| changes.remove(&id)));
    Ok(())
}

fn detach(project: &mut Project, removed: &[String]) -> Result<()> {
    if removed.is_empty() {
        return Ok(());
    }
    let ids: HashSet<_> = removed.iter().map(String::as_str).collect();
    let deleted = |link: &crate::world_tracks::Link| {
        link.kind == Target::Entry && ids.contains(link.target.as_str())
    };
    for track in project.world_tracks.iter_mut().flatten() {
        if ids.contains(track.entry_id.as_str()) {
            return Err(Invalid(
                "Remove continuity tracks before deleting their entry",
            ));
        }
        for state in &mut track.states {
            if state.link.as_ref().is_some_and(deleted) {
                state.link = None;
            }
        }
    }
    for mark in project.map_marks.iter_mut().flatten() {
        if mark.link.as_ref().is_some_and(deleted) {
            mark.link = None;
        }
    }
    for item in project.elements.iter_mut().flatten() {
        if item.entry_id.as_deref().is_some_and(|id| ids.contains(id)) {
            item.entry_id = None;
        }
    }
    Ok(())
}

#[derive(Default, serde::Serialize)]
struct References {
    states: usize,
    marks: usize,
    elements: usize,
}

// Deletion also detaches references outside the editable world table.
// Report these before confirmation without loading unrelated records.
fn references(project: &Project) -> HashMap<&str, References> {
    let mut counts = HashMap::<&str, References>::new();
    for track in project.world_tracks.iter().flatten() {
        for state in &track.states {
            if let Some(link) = &state.link
                && link.kind == Target::Entry
            {
                counts.entry(&link.target).or_default().states += 1;
            }
        }
    }
    for mark in project.map_marks.iter().flatten() {
        if let Some(link) = &mark.link
            && link.kind == Target::Entry
        {
            counts.entry(&link.target).or_default().marks += 1;
        }
    }
    for item in project.elements.iter().flatten() {
        if let Some(id) = &item.entry_id {
            counts.entry(id).or_default().elements += 1;
        }
    }
    counts
}

impl Store {
    fn rule_page(
        &self,
        p: &Project,
        directory: &Directory,
        offset: usize,
        objectives: bool,
    ) -> Result<Value> {
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let total = directory.count();
        let mut bytes = 0;
        let mut rows = Vec::new();
        let mut locales = std::collections::BTreeMap::new();
        let mut tags = std::collections::BTreeMap::new();
        for position in offset..total.min(offset + 512) {
            let scene = self.read_member_at(&p.id, manifest, position, 0)?;
            let item = if objectives {
                objectives::row(scene, &mut tags)
            } else {
                variables::row(scene)
            };
            bytes += tags
                .iter()
                .filter(|(key, _)| !locales.contains_key(*key))
                .map(|(_, tag)| tag.len() + 3)
                .sum::<usize>();
            bytes += serde_json::to_vec(&item).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > PAGE_BYTES {
                break;
            }
            for (key, tag) in std::mem::take(&mut tags) {
                locales.entry(key).or_insert(tag);
            }
            rows.push(item);
        }
        let mut response =
            json!({"id":p.id,"revision":p.revision,"offset":offset,"total":total,"rows":rows});
        if offset == 0 {
            response["catalog"] = if objectives {
                objectives::catalog(p)
            } else {
                variables::catalog(p)
            };
        }
        if objectives {
            response["locales"] = json!(locales.into_values().collect::<Vec<_>>());
        }
        Ok(response)
    }

    pub(crate) fn script_world(&self, payload: Value) -> Result<Value> {
        let Read {
            id,
            revision,
            offset,
            atlas,
            continuity,
            chronology,
            variables,
            objectives,
            breakdown,
            anchor,
        } = parse(payload)?;
        let projections = u8::from(atlas)
            + u8::from(continuity)
            + u8::from(chronology)
            + u8::from(variables)
            + u8::from(objectives)
            + u8::from(breakdown);
        if projections > 1 || (anchor.is_some() && !continuity) {
            return Err(Invalid("Invalid world view"));
        }
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let total = directory.count();
        const BATCH: usize = PAGE * 64;
        if (projections == 0 && !offset.is_multiple_of(BATCH)) || (offset != 0 && offset >= total) {
            return Err(Invalid("Invalid world catalog offset"));
        }
        if breakdown {
            return self.breakdown_page(&project, &directory, offset);
        }
        if variables || objectives {
            return self.rule_page(&project, &directory, offset, objectives);
        }
        if chronology {
            return self.event_page(&project, &directory, offset);
        }
        let rows = if continuity {
            self.continuity_rows(&id, &directory, offset, &project, anchor.as_deref())?
        } else if atlas {
            self.atlas_rows(&id, &directory, offset)?
        } else {
            let mut rows = Vec::new();
            for n in offset / PAGE..(offset + BATCH).min(total).div_ceil(PAGE) {
                for scene in directory.page(&self.0, &id, n)? {
                    let position = offset + rows.len() + 1;
                    rows.push(json!({"kind":"scene","target":scene.id,"name":scene.title,"detail":format!("{position:02}")}));
                }
            }
            rows
        };
        let mut result =
            json!({"id":id,"revision":revision,"offset":offset,"total":total,"rows":rows});
        if offset == 0 {
            let empty = World::default();
            let world = project.world.as_ref().unwrap_or(&empty);
            let mut catalog = world
                .targets(&project)
                .into_iter()
                .filter(|((kind, _), _)| {
                    *kind != Target::Entry
                        && (!(atlas || continuity)
                            || !matches!(kind, Target::Character | Target::Location))
                })
                .collect::<Vec<_>>();
            catalog.sort_by_key(|((kind, id), name)| (*name, *kind as u8, *id));
            let targets = catalog
                .into_iter()
                .map(|((kind, target), name)| {
                    json!({"kind":kind,"target":target,"name":name,"detail":""})
                })
                .collect::<Vec<_>>();
            let protected: HashSet<_> = project
                .world_tracks
                .iter()
                .flatten()
                .map(|track| &track.entry_id)
                .collect();
            result["catalog"] = json!({
                "world": world,
                "targets": targets,
                "assets": project.assets.as_deref().unwrap_or_default(),
                "protected": protected,
                "references": references(&project),
                "updatedAt": project.updated_at
            });
            if continuity {
                result["catalog"]["continuity"] = super::continuity::catalog(&project);
            }
            if atlas {
                let characters: Vec<_> = project
                    .characters
                    .iter()
                    .map(|c| json!({"id":c.id,"name":c.name,"color":c.color}))
                    .collect();
                result["catalog"]["locationEvents"] =
                    crate::chronology::paged::location_links(&project);
                result["catalog"]["atlas"] = json!({
                    "characters": characters,
                    "locations": project.locations.as_deref().unwrap_or_default(),
                    "floors": project.floors.as_deref().unwrap_or_default(),
                    "mapMarks": project.map_marks.as_deref().unwrap_or_default()
                });
            }
        }
        Ok(result)
    }

    pub(crate) fn script_world_csv(&self, payload: Value) -> Result<Value> {
        let Export { id, revision, ids } = parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let mut titles = HashMap::new();
        for n in 0..directory.count().div_ceil(PAGE) {
            for scene in directory.page(&self.0, &id, n)? {
                titles.insert(scene.id, scene.title);
            }
        }
        Ok(Value::String(world::csv_with_titles(
            &project,
            Some(&ids),
            &titles,
        )?))
    }

    pub(crate) fn save_script_world(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let mut edit: Edit = parse(payload)?;
        let id = edit.id.clone();
        let revision = edit.revision;
        let projections = u8::from(edit.chronology.is_some())
            + u8::from(edit.continuity.is_some())
            + u8::from(edit.variables.is_some())
            + u8::from(edit.responses.is_some())
            + u8::from(edit.objectives.is_some())
            + u8::from(edit.breakdown.is_some());
        if projections > 0
            && (projections > 1
                || edit.atlas.is_some()
                || !edit.entries.is_empty()
                || !edit.templates.is_empty()
                || !edit.remove_entries.is_empty()
                || !edit.remove_templates.is_empty()
                || !edit.assets.is_empty())
        {
            return Err(Invalid(
                "Save each production, world or story view separately",
            ));
        }
        if let Some(changes) = edit.continuity.take() {
            return self.revise_scene_headers(id, revision, caller, |mut p, _| {
                changes.apply(&mut p)?;
                Ok(p)
            });
        }
        if let Some(atlas) = edit.atlas.take() {
            return self.revise_scene_headers(id, revision, caller, |mut p, touched| {
                atlas.apply(&mut p, touched)?;
                edit.apply(&mut p)?;
                Ok(p)
            });
        }
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        let mut next = decode(&id, revision, &data)?;
        if let Some(breakdown) = edit.breakdown.take() {
            let verified = self.verified_paged(&id, revision, &head)?;
            breakdown.save(self, &previous, &mut next, &verified, &directory)?;
        } else if let Some(objectives) = edit.objectives.take() {
            let verified = self.verified_paged(&id, revision, &head)?;
            objectives.apply(&mut next, &verified)?;
            crate::merge::approvals::on_save(&previous, &mut next);
        } else if let Some(changes) = edit.responses.take() {
            let verified = self.verified_paged(&id, revision, &head)?;
            let events = next.responses.get_or_insert_default();
            patch(
                events,
                changes.changed.unwrap_or_default(),
                &changes.removed,
                |e| &e.id,
            )?;
            if events.is_empty() {
                next.responses = None;
            }
            // New variables created inside a response rule are part of
            // this revision. Validate against every choice and response.
            changes.variables.apply(&mut next, &verified)?;
            next.validate_responses(&next.validate_variables()?)?;
        } else if let Some(variables) = edit.variables.take() {
            let verified = self.verified_paged(&id, revision, &head)?;
            variables.apply(&mut next, &verified)?;
        } else if let Some(events) = edit.chronology.take() {
            events.apply(&mut next)?;
            let verified = self.verified_paged(&id, revision, &head)?;
            let scenes = verified.positions.keys().map(String::as_str).collect();
            crate::chronology::paged::schedule(&next, &scenes)?;
        } else {
            edit.apply(&mut next)?;
            let verified = self.verified_paged(&id, revision, &head)?;
            if let Some(world) = &next.world {
                world.validate_links(&next, Some(&verified.positions))?;
            }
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
        Ok(json!({"id":id,"revision":saved.revision,"updatedAt":saved.updated_at}))
    }
}

impl Edit {
    fn apply(self, next: &mut Project) -> Result<()> {
        let Edit {
            templates,
            entries,
            remove_templates,
            remove_entries,
            assets,
            ..
        } = self;
        detach(next, &remove_entries)?;
        if !templates.is_empty()
            || !entries.is_empty()
            || !remove_templates.is_empty()
            || !remove_entries.is_empty()
        {
            let world = next.world.get_or_insert_default();
            patch(
                &mut world.templates,
                templates,
                &remove_templates,
                |template| &template.id,
            )?;
            patch(&mut world.entries, entries, &remove_entries, |entry| {
                &entry.id
            })?;
        }
        if !assets.is_empty() {
            let mut linked: HashSet<_> = next
                .world
                .iter()
                .flat_map(|w| &w.entries)
                .flat_map(|entry| &entry.asset_ids)
                .collect();
            for place in next.locations.iter().flatten() {
                linked.extend(place.map_id.iter());
                linked.extend(place.asset_ids.iter().flatten());
            }
            linked.extend(
                next.floors
                    .iter()
                    .flatten()
                    .filter_map(|f| f.asset_id.as_ref()),
            );
            if assets.iter().any(|a| !linked.contains(&a.id)) {
                return Err(Invalid("New world media must be attached"));
            }
            let library = next.assets.get_or_insert_default();
            library.extend(assets);
            let mut files = HashSet::new();
            for asset in library {
                check_id(&mut files, &asset.id)?;
                asset.validate()?;
            }
        }
        Ok(())
    }
}
