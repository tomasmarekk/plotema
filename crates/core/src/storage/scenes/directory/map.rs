//! The direct scene map reads verified branch previews, never screenplay text.
//! Reopen the source scene by ID and revision before editing a choice.
use super::{PAGE, paged};
use crate::{
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::valid_id,
    parse,
    storage::Commit,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

const LINKS: usize = 16;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    scene_id: String,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    background: bool,
}

impl Store {
    pub(crate) fn script_map(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            scene_id,
            offset,
            background,
        } = parse(payload)?;
        valid_id(&id)?;
        valid_id(&scene_id)?;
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
        let center = *verified.positions.get(&scene_id).ok_or(NotFound)?;
        let directory = self.read_directory(&id, revision, &head.blob)?;
        let project = self.read_header(&id, revision, &directory)?;
        let position = |key: &str| verified.positions.get(key).copied().ok_or(Corrupt);
        // Keep outgoing menu order, then incoming script order. A self-loop
        // belongs to the outgoing menu only. Parallel choices stay distinct.
        let mut incident = Vec::new();
        for (source, order, choice) in verified.branches.incident(&scene_id) {
            let at = position(source)?;
            incident.push(((at != center, at, order), source, choice));
        }
        let total = incident.len();
        if offset > 0 && (offset >= total || !offset.is_multiple_of(LINKS)) {
            return Err(Invalid("Invalid connection page"));
        }
        incident.sort_unstable_by_key(|row| row.0);
        let mut nodes = BTreeMap::from([(center, scene_id.as_str())]);
        let mut edges = Vec::new();
        let mut names = BTreeMap::new();
        let mut used = HashSet::new();
        for ((_, at, _), source, choice) in incident.into_iter().skip(offset).take(LINKS) {
            nodes.insert(at, source);
            nodes.insert(position(&choice.target)?, &choice.target);
            edges.push(json!({"source":source,"choice":choice}));
            if let Some(logic) = &choice.logic {
                used.extend(logic.tests.iter().map(|test| test.variable.as_str()));
                used.extend(logic.effects.iter().map(|effect| effect.variable.as_str()));
            }
            if let Some(prior) = &choice.prior {
                for test in &prior.tests {
                    let (owner, link) = verified.branches.lookup(&test.choice).ok_or(Corrupt)?;
                    names.insert(
                        &test.choice,
                        json!({"position":position(owner)?,"label":link.label}),
                    );
                }
            }
        }
        let variables: Vec<_> = project
            .variables
            .iter()
            .flatten()
            .filter(|v| used.contains(v.id.as_str()))
            .map(|v| json!({"id":v.id,"name":v.name,"kind":v.kind,"options":v.options}))
            .collect();
        let mut pages = HashMap::new();
        let mut rows = Vec::with_capacity(nodes.len());
        for (at, key) in nodes {
            let page = at / PAGE;
            if let std::collections::hash_map::Entry::Vacant(slot) = pages.entry(page) {
                slot.insert(directory.page(&self.0, &id, page)?);
            }
            let row = pages[&page].get(at % PAGE).ok_or(Corrupt)?;
            if row.id != key {
                return Err(Corrupt);
            }
            let start = project
                .start_scene_id
                .as_ref()
                .map_or(at == 0, |id| id == key);
            rows.push(
                json!({"id":key,"title":row.title,"number":row.number,"status":row.status,
                "omitted":row.omitted,"choices":row.choices,"position":at,"start":start}),
            );
        }
        Ok(
            json!({"revision":revision,"sceneId":scene_id,"offset":offset,"total":total,
            "pageSize":LINKS,"rows":rows,"edges":edges,"variables":variables,"prior":names}),
        )
    }
}
