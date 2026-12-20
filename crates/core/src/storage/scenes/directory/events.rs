//! Chronology has its own editorial records. Scene summaries are read-only
//! sources for drafting events. Never persist one in place of a script scene.
use super::{Directory, PAGE, PAGE_BYTES, paged, world::patch};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    chronology::{StoryEvent, paged as events},
    model::{Project, Scene},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Changes {
    events: Vec<StoryEvent>,
    remove_events: Vec<String>,
    // Omit to keep the current date. The empty string clears the origin.
    calendar_origin: Option<String>,
}

impl Changes {
    pub(super) fn apply(self, project: &mut Project) -> Result<()> {
        if let Some(date) = self.calendar_origin {
            project.calendar_origin = (!date.is_empty()).then_some(date);
        }
        if !self.events.is_empty() || !self.remove_events.is_empty() {
            patch(
                project.events.get_or_insert_default(),
                self.events,
                &self.remove_events,
                |e| &e.id,
            )?;
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    id: String,
    revision: i64,
    draft: Changes,
    query: events::Query,
}

// Match eventSources: explicit roles first, followed by speakers and
// listeners in paragraph order. Keep no dialogue, notes, files or takes.
fn source(mut scene: Scene) -> Scene {
    let mut ids = HashSet::new();
    let mut cast = scene.cast_ids.take().unwrap_or_default();
    ids.extend(cast.iter().cloned());
    for block in std::mem::take(&mut scene.blocks) {
        for person in std::iter::once(block.speaker).chain(block.meta.and_then(|m| m.listener)) {
            if !person.is_empty() && ids.insert(person.clone()) {
                cast.push(person);
            }
        }
    }
    scene.cast_ids = Some(cast);
    scene.notes = String::new();
    scene.choices = Vec::new();
    scene.shots = Vec::new();
    scene.asset_ids = None;
    scene.floor_id = None;
    scene.pin = None;
    scene
}

fn catalog(p: &Project) -> Value {
    let cast = p
        .characters
        .iter()
        .map(|c| json!({"id":c.id,"name":c.name,"color":c.color}))
        .collect::<Vec<_>>();
    let locations = p
        .locations
        .iter()
        .flatten()
        .map(|l| json!({"id":l.id,"name":l.name}))
        .collect::<Vec<_>>();
    let tracks = p
        .storylines
        .iter()
        .flatten()
        .map(|a| {
            let beats = a
                .beats
                .iter()
                .filter_map(|b| b.scene_id.as_ref().map(|id| json!({"sceneId":id})))
                .collect::<Vec<_>>();
            json!({"id":a.id,"title":a.title,"color":a.color,"beats":beats})
        })
        .collect::<Vec<_>>();
    let mut calendar = json!({"characters":cast,"locations":locations,"storylines":tracks,
        "events":p.events.as_deref().unwrap_or_default()});
    if let Some(origin) = &p.calendar_origin {
        calendar["calendarOrigin"] = json!(origin);
    }
    json!({"updatedAt":p.updated_at,"chronology":calendar,"world":{"entries":[],"templates":[]},
        "targets":[],"assets":[],"references":{},"protected":[]})
}

impl Store {
    pub(super) fn event_page(
        &self,
        p: &Project,
        directory: &Directory,
        offset: usize,
    ) -> Result<Value> {
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let total = directory.count();
        let mut bytes = 0;
        let mut rows = Vec::new();
        for pos in offset..total.min(offset + 256) {
            let row = source(self.read_member_at(&p.id, manifest, pos, 0)?);
            bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > PAGE_BYTES {
                break;
            }
            rows.push(row);
        }
        let mut response =
            json!({"id":p.id,"revision":p.revision,"offset":offset,"total":total,"rows":rows});
        if offset == 0 {
            response["catalog"] = catalog(p);
        }
        Ok(response)
    }

    pub(crate) fn script_event_check(&self, payload: Value) -> Result<Value> {
        let Check {
            id,
            revision,
            draft,
            query,
        } = parse(payload)?;
        let (head, directory, mut header, _) = self.script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = &directory else {
            return Err(Corrupt);
        };
        let verified = self.verified_paged(&id, revision, &head)?;
        draft.apply(&mut header)?;
        if header.encoded()?.len() > paged::METADATA {
            return Err(Invalid("Paged script metadata exceeds 32 MiB"));
        }
        let scenes = verified.positions.keys().map(String::as_str).collect();
        events::run(
            header,
            &scenes,
            query,
            paged::METADATA,
            || {
                let mut titles = HashMap::new();
                for n in 0..directory.count().div_ceil(PAGE) {
                    for scene in directory.page(&self.0, &id, n)? {
                        titles.insert(scene.id, scene.title);
                    }
                }
                Ok(titles)
            },
            |target| {
                let pos = *verified.positions.get(target).ok_or(Corrupt)?;
                let scene = self.read_member_at(&id, manifest, pos, 0)?;
                if scene.id != target {
                    return Err(Corrupt);
                }
                Ok(source(scene))
            },
        )
    }
}
