//! The variable desk edits definitions and their incoming world links. Scene
//! rows carry only the conditions and effects needed by the usage inspector.
use super::world::patch;
use crate::{
    Error::{Invalid, NotFound},
    Result,
    logic::Variable,
    model::{Project, Scene},
    storage::incremental::Verified,
    world::{Target, WorldLink},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Changes {
    changed: Vec<Variable>,
    removed: Vec<String>,
    entries: Vec<Links>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Links {
    id: String,
    links: Vec<WorldLink>,
}

impl Changes {
    pub(super) fn apply(self, p: &mut Project, verified: &Verified) -> Result<()> {
        let previous = p
            .variables
            .iter()
            .flatten()
            .map(|v| (v.id.clone(), v.kind))
            .collect::<HashMap<_, _>>();
        if !self.changed.is_empty() || !self.removed.is_empty() {
            patch(
                p.variables.get_or_insert_default(),
                self.changed,
                &self.removed,
                |v| &v.id,
            )?;
        }
        let vars = p.validate_variables()?;
        // An equality rule may still happen to validate after a type change.
        // Match the editor's rule against reinterpreting a referenced domain.
        let responses = p
            .responses
            .iter()
            .flatten()
            .flat_map(|event| &event.variants)
            .filter_map(|v| v.logic.as_ref());
        let choices = verified
            .branches
            .routes()
            .filter_map(|(_, _, c)| c.logic.as_ref());
        for logic in choices.chain(responses) {
            logic.validate(&vars)?;
            let uses = logic
                .tests
                .iter()
                .map(|t| &t.variable)
                .chain(logic.effects.iter().map(|e| &e.variable));
            for id in uses {
                // An event may create a variable and use it in the same edit.
                // Only existing declarations have a previous type to preserve.
                if let Some(kind) = previous.get(id)
                    && Some(kind) != vars.get(id.as_str()).map(|v| &v.kind)
                {
                    return Err(Invalid("A referenced variable cannot change type"));
                }
            }
        }

        // A sparse edit replaces only the incoming variable links of each
        // named entry. Preserve all unrelated fields and link positions.
        let mut edits = HashMap::new();
        for entry in self.entries {
            if edits.insert(entry.id, entry.links).is_some() {
                return Err(Invalid("Duplicate variable link edit"));
            }
        }
        for entry in p.world.iter_mut().flat_map(|w| &mut w.entries) {
            let Some(links) = edits.remove(&entry.id) else {
                continue;
            };
            let mut order = Vec::new();
            let mut changes = HashMap::new();
            for link in links {
                if link.kind != Target::Variable {
                    return Err(Invalid("Expected a variable link"));
                }
                order.push(link.target.clone());
                if changes.insert(link.target.clone(), link).is_some() {
                    return Err(Invalid("Duplicate variable link"));
                }
            }
            entry.links.retain_mut(|edge| {
                if edge.kind != Target::Variable {
                    return true;
                }
                let Some(next) = changes.remove(&edge.target) else {
                    return false;
                };
                *edge = next;
                true
            });
            entry
                .links
                .extend(order.into_iter().filter_map(|id| changes.remove(&id)));
        }
        if !edits.is_empty() {
            return Err(NotFound);
        }
        if let Some(world) = &p.world {
            world.validate_links(p, Some(&verified.positions))?;
        }
        Ok(())
    }
}

pub(super) fn catalog(p: &Project) -> Value {
    let templates = p
        .world
        .iter()
        .flat_map(|w| &w.templates)
        .map(|t| json!({"id":t.id,"name":t.name,"color":t.color,"fields":[]}))
        .collect::<Vec<_>>();
    let entries = p
        .world
        .iter()
        .flat_map(|w| &w.entries)
        .map(|item| {
            let links = item
                .links
                .iter()
                .filter(|l| l.kind == Target::Variable)
                .collect::<Vec<_>>();
            json!({"id":item.id,"name":item.name,"templateId":item.template_id,"status":item.status,
            "aliases":"","tags":"","description":"","links":links,"assetIds":[],"values":{}})
        })
        .collect::<Vec<_>>();
    let events = p
        .responses
        .iter()
        .flatten()
        .filter(|e| e.variants.iter().any(|v| v.logic.is_some()))
        .map(|e| {
            json!({"id":e.id,"key":e.key,"policy":e.policy,"cooldownMs":e.cooldown_ms,
            "description":"","variants":e.variants})
        })
        .collect::<Vec<_>>();
    json!({"updatedAt":p.updated_at,"world":{"entries":entries,"templates":templates},
        "targets":[],"assets":[],"references":{},"protected":[],
        "state":{"variables":p.variables.as_deref().unwrap_or_default(),"responses":events}})
}

pub(super) fn row(scene: Scene) -> Value {
    let choices = scene.choices.into_iter().filter(|c| c.logic.is_some()).map(|c|
        json!({"id":c.id,"target":c.target,"label":c.label,"condition":"","effect":"","logic":c.logic})
    ).collect::<Vec<_>>();
    json!({"id":scene.id,"title":scene.title,"status":scene.status,"productionNumber":scene.production_number,
        "omitted":scene.omitted,"heading":"","synopsis":"","notes":"","choices":choices,"blocks":[]})
}
