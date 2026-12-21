//! Insert a scene between existing choices and their target in a paged
//! manuscript. Only the authenticated source projection can enter the writer.
//! The smaller menu projection is for route analysis and labels only.
use super::{Insertion, Request, Scope};
use crate::{
    Caller,
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{Project, Status},
    story_tests,
};
use serde_json::{Value, json};
use std::collections::HashSet;

impl Store {
    pub(crate) fn insert_route(
        &self,
        action: &str,
        request: Request,
        caller: Caller<'_>,
    ) -> Result<Value> {
        if request.variant
            || request.fork.is_some()
            || (action == "scriptRoutePreview") != request.insert.is_none()
        {
            return Err(Invalid("Expected a reviewed path insertion"));
        }
        let id = request.id.clone();
        let revision = request.revision;
        if action == "applyScriptRoute" {
            let mut inserted = None;
            let mut receipt =
                self.revise_scene_headers(id, revision, caller, |mut project, touched| {
                    let draft = request.insert.as_ref().ok_or(Corrupt)?;
                    let choices: HashSet<_> = draft.choices.iter().collect();
                    for scene in &project.scenes {
                        if scene.choices.iter().any(|c| choices.contains(&c.id)) {
                            touched.insert(scene.id.clone());
                        }
                    }
                    let Insertion::Change { created, .. } =
                        self.prepare_insertion(request, &mut project, Scope::PagedWrite)?
                    else {
                        return Err(Corrupt);
                    };
                    inserted = Some(created);
                    Ok(project)
                })?;
            receipt["sceneId"] = json!(inserted.ok_or(Corrupt)?);
            return Ok(receipt);
        }

        let mut project = self.suggestion_rules(&id, revision)?;
        let target = request.target_id.clone();
        match self.prepare_insertion(request, &mut project, Scope::Simulation)? {
            Insertion::Preview(mut plan) => {
                // Fetch full wording and approved language codes just for
                // eligible entrances. The index deliberately shortens labels.
                let incoming: Vec<_> = project
                    .scenes
                    .iter()
                    .flat_map(|s| &s.choices)
                    .filter(|c| c.target == target)
                    .map(|c| c.id.clone())
                    .collect();
                let mut locales = serde_json::Map::new();
                self.visit_line_scenes(&id, revision, incoming.iter(), |position, scene, _| {
                    let row = project
                        .scenes
                        .get_mut(position)
                        .filter(|r| r.id == scene.id)
                        .ok_or(Corrupt)?;
                    for (at, mut choice) in scene.choices.into_iter().enumerate() {
                        if choice.target != target {
                            continue;
                        }
                        let stored = row
                            .choices
                            .get_mut(at)
                            .filter(|c| c.id == choice.id)
                            .ok_or(Corrupt)?;
                        if let Some(translations) = choice.translations.take() {
                            let approved: Vec<_> = translations
                                .into_iter()
                                .filter(|(_, t)| matches!(t.status, Status::Final))
                                .map(|(key, _)| key)
                                .collect();
                            locales.insert(choice.id.clone(), json!(approved));
                        }
                        *stored = choice;
                    }
                    Ok(())
                })?;
                let prior: HashSet<_> = project
                    .scenes
                    .iter()
                    .flat_map(|s| &s.choices)
                    .filter(|c| c.target == target)
                    .filter_map(|c| c.prior.as_ref())
                    .flat_map(|p| p.tests.iter().map(|test| test.choice.as_str()))
                    .collect();
                plan["project"] = labels(&project, Some(&target), &prior);
                plan["locales"] = Value::Object(locales);
                Ok(plan)
            }
            Insertion::Change { .. } => {
                let original = self.suggestion_rules(&id, revision)?;
                let tests = story_tests::impact(&self.0, &original, &project)?;
                let path = tests
                    .as_array()
                    .ok_or(Corrupt)?
                    .iter()
                    .filter_map(|test| test["route"]["path"].as_array())
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                Ok(
                    json!({"original":labels(&original,None,&path),"draft":labels(&project,None,&path),"tests":tests}),
                )
            }
        }
    }

    pub(crate) fn route_simulation(
        &self,
        id: &str,
        revision: i64,
        data: Value,
    ) -> Result<(Project, usize)> {
        let request: Request = crate::parse(data)?;
        if request.id != id
            || request.revision != revision
            || request.variant
            || request.fork.is_some()
            || request.insert.is_none()
        {
            return Err(Invalid("Expected a route draft for this revision"));
        }
        let mut project = self.suggestion_rules(id, revision)?;
        let Insertion::Change { created, .. } =
            self.prepare_insertion(request, &mut project, Scope::Simulation)?
        else {
            return Err(Corrupt);
        };
        let at = project
            .scenes
            .iter()
            .position(|s| s.id == created)
            .ok_or(Corrupt)?;
        Ok((project, at))
    }

    pub(crate) fn route_receipt(&self, project: &Project, payload: &Value) -> Result<Value> {
        let id = &project.id;
        let revision = project.revision;
        let choice = payload["choiceId"].as_str().ok_or(Corrupt)?.to_owned();
        let mut target = None;
        self.visit_line_scenes(id, revision, std::iter::once(&choice), |_, s, _| {
            target = s
                .choices
                .into_iter()
                .find(|c| c.id == choice)
                .map(|c| c.target);
            Ok(())
        })?;
        Ok(
            json!({"id":id,"revision":revision,"updatedAt":project.updated_at,"sceneId":target.ok_or(Corrupt)?}),
        )
    }
}

// Ordinals in the test report refer to the complete manuscript order. Retain
// every heading slot while omitting paragraph bodies, portraits and notes.
fn labels(p: &Project, incoming: Option<&str>, names: &HashSet<&str>) -> Value {
    let scenes = p
        .scenes
        .iter()
        .map(|s| {
            let choices = s
                .choices
                .iter()
                .enumerate()
                .filter_map(|(i, c)| {
                    if Some(c.target.as_str()) == incoming {
                        let mut item = json!(c);
                        item["menuPosition"] = json!(i + 1);
                        Some(item)
                    } else if names.contains(c.id.as_str()) {
                        Some(json!({"id":c.id,"target":c.target,"label":c.label}))
                    } else {
                        None
                    }
                })
                .collect::<Vec<_>>();
            json!({"id":s.id,"title":s.title,"productionNumber":s.production_number,
            "omitted":s.omitted,"blocks":[],"choices":choices})
        })
        .collect::<Vec<_>>();
    let cast = p
        .characters
        .iter()
        .map(|c| json!({"id":c.id,"name":c.name}))
        .collect::<Vec<_>>();
    let mut data = json!({"id":p.id,"revision":p.revision,"title":p.title,"paged":true,
        "scenes":scenes,"characters":cast,"variables":p.variables.as_deref().unwrap_or_default()});
    if incoming.is_some() {
        data["storylines"]=p.storylines.iter().flatten().map(|s|json!({"id":s.id,"title":s.title,
            "beats":s.beats.iter().filter(|b|b.scene_id.is_none()).map(|b|json!({"id":b.id,"title":b.title})).collect::<Vec<_>>()})).collect();
    } else {
        data["objectives"]=p.objectives.iter().flatten().map(|o|json!({"id":o.id,"title":o.title,
            "stages":o.stages.iter().map(|s|json!({"id":s.id,"title":s.title})).collect::<Vec<_>>()})).collect();
        data["characterArcs"]=p.character_arcs.iter().flatten().map(|a|json!({"id":a.id,"title":a.title,"characterId":a.character_id,
            "points":a.points.iter().map(|s|json!({"id":s.id,"title":s.title})).collect::<Vec<_>>()})).collect();
    }
    data
}
