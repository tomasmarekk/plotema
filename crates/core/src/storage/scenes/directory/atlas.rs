//! Location authoring shares the World catalog and commit receipt. Send
//! scene placements independently from text, dialogue and localization.
use super::{Directory, PAGE_BYTES, paged, world::patch};
use crate::{
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    bible::{
        Location, Pin,
        maps::{self, Floor, Mark},
    },
    model::{Project, Scene},
    world::Target,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Changes {
    locations: Vec<Location>,
    remove_locations: Vec<String>,
    #[serde(deserialize_with = "maps::read_floors")]
    floors: Option<Vec<Floor>>,
    remove_floors: Vec<String>,
    floor_order: Option<Vec<String>>,
    #[serde(deserialize_with = "maps::read_marks")]
    marks: Option<Vec<Mark>>,
    remove_marks: Vec<String>,
    placements: Vec<Placement>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Placement {
    id: String,
    location_id: Option<String>,
    floor_id: Option<String>,
    pin: Option<Pin>,
}

impl Changes {
    pub(super) fn apply(self, p: &mut Project, touched: &mut HashSet<String>) -> Result<()> {
        let floors = self.floors.ok_or(Invalid("Expected floor edits"))?;
        let marks = self.marks.ok_or(Invalid("Expected map edits"))?;
        if !self.locations.is_empty() || !self.remove_locations.is_empty() {
            patch(
                p.locations.get_or_insert_default(),
                self.locations,
                &self.remove_locations,
                |l| &l.id,
            )?;
        }
        if !floors.is_empty() || !self.remove_floors.is_empty() {
            patch(
                p.floors.get_or_insert_default(),
                floors,
                &self.remove_floors,
                |f| &f.id,
            )?;
        }
        if let Some(order) = self.floor_order {
            let floors = p.floors.get_or_insert_default();
            if order.len() != floors.len() {
                return Err(Invalid("Include every floor in the order"));
            }
            let mut rows: HashMap<_, _> = floors.drain(..).map(|f| (f.id.clone(), f)).collect();
            for id in order {
                floors.push(
                    rows.remove(&id)
                        .ok_or(Invalid("Unknown or repeated floor"))?,
                );
            }
        }
        if !marks.is_empty() || !self.remove_marks.is_empty() {
            patch(
                p.map_marks.get_or_insert_default(),
                marks,
                &self.remove_marks,
                |m| &m.id,
            )?;
        }
        // The editable projections include marks, pins and World links.
        // References elsewhere are detached here, never round-tripped.
        let removed: HashSet<_> = self.remove_locations.iter().collect();
        if !removed.is_empty() {
            for event in p.events.iter_mut().flatten() {
                if event
                    .location_id
                    .as_ref()
                    .is_some_and(|id| removed.contains(id))
                {
                    event.location_id = None;
                }
            }
            for objective in p.objectives.iter_mut().flatten() {
                if objective
                    .location_id
                    .as_ref()
                    .is_some_and(|id| removed.contains(id))
                {
                    objective.location_id = None;
                }
            }
            for track in p.world_tracks.iter_mut().flatten() {
                for state in &mut track.states {
                    if state
                        .link
                        .as_ref()
                        .is_some_and(|l| l.kind == Target::Location && removed.contains(&l.target))
                    {
                        state.link = None;
                    }
                }
            }
        }
        let mut placements = HashMap::new();
        for row in self.placements {
            if row.location_id.as_deref() == Some("")
                || row.floor_id.as_deref() == Some("")
                || (row.location_id.is_none() && (row.floor_id.is_some() || row.pin.is_some()))
                || placements.insert(row.id.clone(), row).is_some()
            {
                return Err(Invalid("Invalid or duplicate scene placement"));
            }
        }
        for scene in &mut p.scenes {
            if let Some(row) = placements.remove(&scene.id) {
                scene.location_id = row.location_id;
                scene.floor_id = row.floor_id;
                scene.pin = row.pin;
                touched.insert(row.id);
            }
        }
        if !placements.is_empty() {
            return Err(NotFound);
        }
        Ok(())
    }
}

fn placement(s: &Scene) -> Value {
    let mut seen = HashSet::new();
    let cast: Vec<_> = s
        .cast_ids
        .iter()
        .flatten()
        .chain(s.blocks.iter().flat_map(|b| {
            std::iter::once(&b.speaker).chain(b.meta.as_ref().and_then(|m| m.listener.as_ref()))
        }))
        .filter(|id| !id.is_empty() && seen.insert(*id))
        .collect();
    let choices: Vec<_> = s
        .choices
        .iter()
        .map(|c| {
            json!({
                "id":c.id, "label":c.label, "target":c.target,
                "conditional":c.once || !c.condition.is_empty() || c.prior.is_some()
                    || c.logic.as_ref().is_some_and(|l|!l.tests.is_empty())
            })
        })
        .collect();
    json!({"id":s.id,"title":s.title,"status":s.status,"heading":s.heading,"section":s.section,
        "synopsis":s.synopsis,"omitted":s.omitted,"productionNumber":s.production_number,
        "locationId":s.location_id,"floorId":s.floor_id,"pin":s.pin,
        "castIds":cast,"blocks":[],"choices":choices})
}

impl Store {
    pub(super) fn atlas_rows(
        &self,
        id: &str,
        directory: &Directory,
        offset: usize,
    ) -> Result<Vec<Value>> {
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let mut rows = Vec::new();
        let mut bytes = 0;
        for pos in offset..directory.count().min(offset + 256) {
            let row = placement(&self.read_member_at(id, manifest, pos, 0)?);
            bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > PAGE_BYTES {
                break;
            }
            rows.push(row);
        }
        Ok(rows)
    }

    // The packet numbers come from the original manuscript. Only the
    // selected scene records are needed, even for an oversized script.
    pub(crate) fn atlas_source(
        &self,
        id: &str,
        revision: i64,
        ids: &[String],
    ) -> Result<(Project, Vec<usize>)> {
        let (current, blob) = self.revision_bytes(id, None, true)?;
        if current != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            let document = crate::storage::scenes::unpack(&self.0, id, &blob)?;
            let (project, _) = crate::storage::verified_snapshot(id, revision, &document)?;
            return Ok((project, Vec::new()));
        }
        let directory = self.read_directory(id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let mut p = super::reading::decode_header(id, revision, manifest)?;
        let mut selected = self.with_scene_positions(&directory, id, |positions| {
            ids.iter()
                .map(|s| {
                    positions
                        .get(s.as_str())
                        .copied()
                        .map(|pos| (pos, s))
                        .ok_or(Invalid("Unknown scene"))
                })
                .collect::<Result<Vec<_>>>()
        })?;
        selected.sort_unstable();
        let mut order = Vec::with_capacity(ids.len());
        for (position, expected) in selected {
            if order.last() == Some(&position) {
                return Err(Invalid("Duplicate scene"));
            }
            order.push(position);
            let mut scene = self.read_member_at(id, manifest, position, 0)?;
            if &scene.id != expected {
                return Err(Corrupt);
            }
            scene.blocks = Vec::new();
            scene.notes.clear();
            scene.synopsis.clear();
            for choice in &mut scene.choices {
                choice.translations = None;
            }
            p.scenes.push(scene);
        }
        Ok((p, order))
    }
}
