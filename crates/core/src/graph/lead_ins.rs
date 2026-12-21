//! Representative playable lead-ins to a scene, including silent transitions.
use super::{Arrival, Graph, MAX_STATES, Routes, SearchBudget, State, relevant_choices};
use crate::{
    Error::Invalid,
    Result,
    model::{Kind, MAX_BYTES, MAX_ID_BYTES, Project},
    timing,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, rc::Rc};

const MAX_EXAMPLES: usize = 8192;
// Each example references two slots with at most five digits. The route table
// uses the same ASCII IDs and shared prefixes as story checks.
const _: () = assert!(MAX_STATES * (MAX_ID_BYTES + 32) + MAX_EXAMPLES * 40 + 128 <= MAX_BYTES);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    project: Project,
    scene_id: String,
}

pub(crate) fn analyze(req: Request) -> Result<Value> {
    let project = &req.project;
    project.validate()?;
    report(project, &req.scene_id)
}

fn report(project: &Project, scene_id: &str) -> Result<Value> {
    let target = project
        .scenes
        .iter()
        .position(|s| s.id == scene_id)
        .ok_or(Invalid("Unknown scene"))?;
    let spoken: Vec<_> = project
        .scenes
        .iter()
        .map(|s| {
            s.blocks
                .iter()
                .any(|b| b.kind == Kind::Dialogue && !timing::blank(&b.text))
        })
        .collect();
    let graph = Graph::for_analysis(project);
    let edges = relevant_choices(project, &graph, target);
    let mut budget = SearchBudget::new();
    let mut routes = Routes {
        arrivals: vec![Arrival::Published(0)],
        slots: vec![],
    };
    let mut examples = Vec::new();
    if graph.entry == target {
        examples.push(json!({"witness":routes.witness(0),"departure":0}));
    }

    // Keep the first choice after the most recent speech (or the very
    // first choice if the story has been silent). A fresh spoken line
    // replaces that context, so paths can merge again at a speaking scene.
    let initial = Rc::new(State::default());
    let mut pending = vec![(graph.entry, initial.clone(), 0, None)];
    let mut seen = HashSet::from([(graph.entry, initial, None)]);
    let mut published = HashSet::new();
    let mut complete = true;
    let mut cursor = 0;
    'search: while cursor < pending.len() {
        let (scene, state, parent, origin) = pending[cursor].clone();
        cursor += 1;
        for &choice in &edges[scene] {
            let link = &graph.links[choice];
            let next = match budget.follow(link, &state, routes.arrivals.len()) {
                Ok(Some(next)) => Rc::new(next),
                Ok(None) => continue,
                Err(()) => {
                    complete = false;
                    break 'search;
                }
            };
            let slot = routes.arrivals.len();
            let (first, departure) = origin.unwrap_or((choice, slot));
            // Record a distinct arrival even if playback after entering the
            // target would be identical. This includes loops to the opening.
            let publish = link.target == target && published.insert((first, choice));
            let carry = (!spoken[link.target]).then_some((first, departure));
            let expand = !edges[link.target].is_empty()
                && seen.insert((link.target, next.clone(), carry.map(|(id, _)| id)));
            if !publish && !expand {
                continue;
            }
            routes.arrivals.push(Arrival::Via { parent, choice });
            if publish {
                if examples.len() >= MAX_EXAMPLES {
                    complete = false;
                    break 'search;
                }
                let witness = routes.witness(slot);
                examples.push(json!({"witness":witness,"departure":routes.witness(departure)}));
            }
            if expand {
                pending.push((link.target, next, slot, carry));
            }
        }
    }
    Ok(json!({"complete":complete,"examples":examples,"routes":routes.slots}))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct ScriptRequest {
    id: String,
    revision: i64,
    scene_id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Readings {
    id: String,
    revision: i64,
    positions: Vec<usize>,
}

// Share the speaker, direction and simultaneous dialogue context with the
// rehearsal, without including translations, line notes or recording data.
pub(crate) fn cues(scene: &crate::model::Scene) -> Value {
    scene
        .blocks
        .iter()
        .map(|b| {
            let mut row = json!({"id":b.id,"kind":b.kind,"speaker":b.speaker,"text":b.text});
            if let Some(pair) = &b.dual_with {
                row["dualWith"] = json!(pair);
            }
            if let Some(direction) = b.meta.as_ref().and_then(|m| m.direction.as_ref()) {
                row["meta"] = json!({"direction":direction});
            }
            row
        })
        .collect()
}

impl crate::Store {
    pub(crate) fn script_lead_ins(&self, req: ScriptRequest) -> Result<Value> {
        let source = self.draft_snapshot(&req.id, req.revision, false)?;
        if source.pages.is_none() {
            return Err(Invalid("Expected a paged script"));
        }
        let p = &source.project;
        let analysis = report(p, &req.scene_id)?;
        let mut active = HashSet::new();
        for step in analysis["routes"]
            .as_array()
            .ok_or(crate::Error::Corrupt)?
            .iter()
            .skip(1)
        {
            active.insert(step["choice"].as_str().ok_or(crate::Error::Corrupt)?);
        }
        let visible =
            |c: &crate::model::Choice| c.target == req.scene_id || active.contains(c.id.as_str());
        let prior: HashSet<_> = p
            .scenes
            .iter()
            .flat_map(|s| &s.choices)
            .filter(|c| visible(c))
            .flat_map(|c| &c.prior)
            .flat_map(|p| &p.tests)
            .map(|test| &test.choice)
            .collect();
        let mut project = json!({"id":p.id,"title":p.title,"revision":p.revision,"paged":true,
            "startSceneId":p.start_scene_id,"variables":p.variables.as_deref().unwrap_or_default()});
        project["characters"] = p
            .characters
            .iter()
            .map(|c| json!({"id":c.id,"name":c.name,"color":c.color}))
            .collect();
        project["scenes"]=p.scenes.iter().map(|s|{
            let mut row=json!({"id":s.id,"title":s.title,"heading":s.heading,"productionNumber":s.production_number,
                "omitted":s.omitted,"blocks":[]});
            row["choices"]=s.choices.iter().filter_map(|c| {
                if visible(c) {Some(json!(c))}
                else if prior.contains(&c.id) {Some(json!({"id":c.id,"label":c.label,"target":c.target}))}
                else {None}
            }).collect();
            row
        }).collect();
        let mut result = json!({});
        result["report"] = analysis;
        result["project"] = project;
        Ok(result)
    }

    pub(crate) fn script_lead_cues(&self, req: Readings) -> Result<Value> {
        if req.positions.is_empty()
            || req.positions.len() > 128
            || req.positions.windows(2).any(|w| w[0] >= w[1])
        {
            return Err(Invalid("Expected ordered lead-in positions"));
        }
        self.visit_name_page(&req.id, req.revision, |_, count, read| {
            let mut rows = Vec::new();
            let mut bytes = 0;
            if req.positions.last().is_some_and(|&i| i >= count) {
                return Err(Invalid("Unknown scene"));
            }
            for position in req.positions {
                let scene = read(position)?;
                let mut row = json!({"id":scene.id,"position":position});
                row["blocks"] = cues(&scene);
                bytes += serde_json::to_vec(&row)
                    .map_err(|_| crate::Error::Corrupt)?
                    .len();
                rows.push(row);
                if bytes >= 2 * 1024 * 1024 {
                    break;
                }
            }
            Ok(Value::Array(rows))
        })
    }
}
