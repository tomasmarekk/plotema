//! Stateless, revision-pinned playback for a paged script. A rewind sends
//! a shorter path. No saved state, variable values or history are mutated.
use super::{Directory, SceneRequest, result};
use crate::{
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    graph::{paged::play, regression::Route},
    model::{MAX_LINES, valid_id},
    parse,
    storage::{Commit, decode, scenes::paged},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    route: Route,
    #[serde(default)]
    background: bool,
    #[serde(default)]
    setup: bool,
    #[serde(default)]
    history: bool,
}

impl Store {
    pub(crate) fn script_play(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            mut route,
            background,
            setup,
            history,
        } = parse(payload)?;
        valid_id(&id)?;
        if history {
            route.validate()?;
        }
        if route.path.len() > MAX_LINES || route.initial.len() > MAX_LINES {
            return Err(Invalid("Playback exceeds the step or flag limit"));
        }
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Expected a paged script"));
        }
        if background
            && self.prepare_paged_check(id.clone(), revision, &head, paged::PREPARE_BYTES)?
        {
            return Ok(json!({"pending":true}));
        }
        let verified = self.verified_paged(&id, revision, &head)?;
        let index = &verified.branches;
        let directory = Directory::open(&self.0, &id, revision, &head.blob)?;
        let Directory::Shared { manifest, .. } = &directory else {
            return Err(Corrupt);
        };
        if route.start.is_empty() {
            let (prefix, suffix) = manifest.metadata();
            let project = decode(&id, revision, &[prefix, suffix].concat())?;
            route.start = match project.start_scene_id {
                Some(start) => start,
                None => directory
                    .page(&self.0, &id, 0)?
                    .first()
                    .ok_or(Corrupt)?
                    .id
                    .clone(),
            };
        }
        // Only the last target needs its scene text. Replay below checks
        // every intermediate source, guard and transition before returning it.
        let target = match route.path.last() {
            Some(key) => &index.lookup(key).ok_or(Invalid("Unknown choice"))?.1.target,
            None => &route.start,
        };
        let position = *verified
            .positions
            .get(target)
            .ok_or(Invalid("Unknown start"))?;
        let req = SceneRequest {
            id,
            revision,
            position,
            scene_id: target.clone(),
        };
        self.read_member(&req, manifest, position, 0, |mut scene, project| {
            let frame = play(
                project,
                &scene,
                &route,
                &verified.positions,
                |id| index.lookup(id),
                |id| index.observed(id),
            )?;
            // This is the temporary decoded scene, never the editing snapshot.
            // Preserve manuscript formatting and rules while removing production
            // data and translation tracks before building the response.
            scene.notes.clear();
            scene.synopsis.clear();
            scene.shots.clear();
            scene.storyline_ids = None;
            scene.cast_ids = None;
            scene.location_id = None;
            scene.asset_ids = None;
            scene.floor_id = None;
            scene.pin = None;
            for block in &mut scene.blocks {
                block.meta = None;
                block.timing = None;
            }
            for choice in &mut scene.choices {
                choice.translations = None;
            }
            let mut prior = BTreeMap::new();
            for choice in &scene.choices {
                for test in choice.prior.iter().flat_map(|p| &p.tests) {
                    let (_, source) = index.lookup(&test.choice).ok_or(Corrupt)?;
                    prior.insert(&test.choice, &source.label);
                }
            }
            let mut response = result(&scene, project);
            response["position"] = json!(position);
            response["frame"] = frame;
            response["prior"] = json!(prior);
            if history {
                // Opening a saved path needs captions from earlier visits
                // exactly once. A loop only sends each label once.
                let mut prompts = BTreeMap::new();
                let mut visited = vec![scene.id.as_str()];
                for key in &route.path {
                    let (owner, choice) = index.lookup(key).ok_or(Corrupt)?;
                    visited.push(owner);
                    prompts.insert(key, &choice.label);
                }
                let titles: BTreeMap<_, _> = directory
                    .selected(&self.0, &req.id, &verified.positions, visited)?
                    .into_iter()
                    .map(|e| (e.id, e.title))
                    .collect();
                response["history"] = json!({"titles":titles,"prompts":prompts});
            }
            if setup {
                response["variables"] = json!(project.variables.as_deref().unwrap_or_default());
            }
            Ok(response)
        })?
    }
}
