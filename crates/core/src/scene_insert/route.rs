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
        if (action == "scriptRoutePreview") != request.insert.is_none() {
            return Err(Invalid("Expected a reviewed path insertion"));
        }
        let id = request.id.clone();
        let revision = request.revision;
        if action == "applyScriptRoute" {
            let mut inserted = None;
            let mut receipt =
                self.revise_scene_headers(id, revision, caller, |mut project, touched| {
                    self.load_reply(&request, &mut project)?;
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
        let reply = self.load_reply(&request, &mut project)?;
        let target = reply.first().map_or_else(
            || request.target_id.clone(),
            |&i| project.scenes[i].id.clone(),
        );
        let answer = request.target_id.clone();
        let keep = request.fork.as_ref().map(|pair| pair.keep.clone());
        if request.insert.is_some()
            && let Some(pair) = &request.fork
        {
            // The comparison needs the last cue and full choice labels on both
            // paths, including when neither path has a saved story test.
            self.visit_line_scenes(
                &id,
                revision,
                pair.keep.iter().chain(&pair.path),
                |position, mut scene, _| {
                    let row = project
                        .scenes
                        .get_mut(position)
                        .filter(|r| r.id == scene.id)
                        .ok_or(Corrupt)?;
                    if !reply.contains(&position) {
                        for choice in &mut scene.choices {
                            choice.translations = None;
                        }
                        row.choices = scene.choices;
                        for meta in scene.blocks.iter_mut().filter_map(|b| b.meta.as_mut()) {
                            meta.translations = None;
                        }
                        row.blocks = scene.blocks;
                    }
                    Ok(())
                },
            )?;
        }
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
                if !reply.is_empty() {
                    plan["variant"]["shots"] = json!(
                        reply
                            .iter()
                            .map(|&i| project.scenes[i].shots.len())
                            .sum::<usize>()
                    );
                    reply_view(&project, &reply, &mut plan["project"])?;
                }
                plan["locales"] = Value::Object(locales);
                Ok(plan)
            }
            Insertion::Change { route, created } => {
                let original = self.suggestion_rules(&id, revision)?;
                let tests = story_tests::impact(&self.0, &original, &project)?;
                let mut path: HashSet<_> = tests
                    .as_array()
                    .ok_or(Corrupt)?
                    .iter()
                    .filter_map(|test| test["route"]["path"].as_array())
                    .flatten()
                    .filter_map(Value::as_str)
                    .collect();
                let original = labels(&original, None, &path);
                let draft = if let (Some(steps), Some(kept)) = (&route, &keep) {
                    path.extend(steps.iter().chain(kept).map(String::as_str));
                    let mut view = labels(&project, None, &path);
                    for (i, s) in project.scenes.iter().enumerate() {
                        if s.id == created
                            || s.id == answer
                            || s.choices.iter().any(|c| path.contains(c.id.as_str()))
                        {
                            view["scenes"][i]["blocks"] = crate::graph::lead_ins::cues(s);
                        }
                    }
                    view
                } else {
                    labels(&project, None, &path)
                };
                let mut result = json!({"tests":tests});
                result["original"] = original;
                result["draft"] = draft;
                if let Some(steps) = route {
                    result["path"] = json!(steps);
                }
                Ok(result)
            }
        }
    }

    // The verified writer omits translations and the simulation graph omits
    // paragraphs. Every copied scene needs its authenticated original in both.
    fn load_reply(&self, request: &Request, project: &mut Project) -> Result<Vec<usize>> {
        if !request.variant {
            return Ok(Vec::new());
        }
        let at = project
            .scenes
            .iter()
            .position(|s| s.id == request.target_id)
            .ok_or(Invalid("Unknown reply"))?;
        let positions = match &request.fork {
            Some(pair) => pair.targets(project, &request.choice_id, at)?,
            None => vec![at],
        };
        self.visit_name_page(&request.id, request.revision, |_, _, read| {
            for &position in &positions {
                let scene = read(position)?;
                if scene.id != project.scenes[position].id {
                    return Err(Corrupt);
                }
                project.scenes[position] = scene;
            }
            Ok(positions)
        })
    }

    pub(crate) fn route_simulation(
        &self,
        id: &str,
        revision: i64,
        data: Value,
    ) -> Result<(Project, std::ops::Range<usize>)> {
        let request: Request = crate::parse(data)?;
        if request.id != id || request.revision != revision || request.insert.is_none() {
            return Err(Invalid("Expected a route draft for this revision"));
        }
        let mut project = self.suggestion_rules(id, revision)?;
        let count = self.load_reply(&request, &mut project)?.len().max(1);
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
        let end = at + 1;
        Ok((project, end.checked_sub(count).ok_or(Corrupt)?..end))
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
    let mut data = json!({"id":p.id,"revision":p.revision,"title":p.title,"paged":true,"startSceneId":p.start_scene_id,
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

// The shared editor uses these anchors to name the references that stay on
// the original reply. Keep the text of every other scene and private notes
// out of the preview, including production metadata on the copied paragraphs.
fn reply_view(p: &Project, positions: &[usize], data: &mut Value) -> Result<()> {
    use crate::{bible::AnchorKind, objectives::TriggerKind, world::Target};
    let replies: Vec<_> = positions.iter().map(|&i| &p.scenes[i]).collect();
    let ids: HashSet<_> = replies.iter().map(|r| &r.id).collect();
    let lines: HashSet<_> = replies
        .iter()
        .flat_map(|r| &r.blocks)
        .map(|b| &b.id)
        .collect();
    let exits: HashSet<_> = replies
        .iter()
        .flat_map(|r| &r.choices)
        .map(|c| &c.id)
        .collect();
    let points_here = |id: &Option<String>| id.as_ref().is_some_and(|s| ids.contains(s));
    let mentions_line = |id: &Option<String>| id.as_ref().is_some_and(|s| lines.contains(s));
    for (&position, reply) in positions.iter().zip(replies) {
        let target = &mut data["scenes"][position];
        target["heading"] = json!(reply.heading);
        target["blocks"] = reply
            .blocks
            .iter()
            .map(|b| {
                json!({
                    "id":b.id,"kind":b.kind,"speaker":b.speaker,"text":b.text
                })
            })
            .collect();
        target["choices"] = reply
            .choices
            .iter()
            .map(|c| {
                json!({
                    "id":c.id,"target":c.target,"label":c.label,"once":c.once
                })
            })
            .collect();
    }
    for (index, scene) in p.scenes.iter().enumerate() {
        if ids.contains(&scene.id) {
            continue;
        }
        let menu = data["scenes"][index]["choices"]
            .as_array_mut()
            .ok_or(Corrupt)?;
        let mut dependent: std::collections::HashMap<_, _> = scene
            .choices
            .iter()
            .filter(|c| {
                c.prior
                    .iter()
                    .flat_map(|rule| &rule.tests)
                    .any(|test| exits.contains(&test.choice))
            })
            .map(|c| (c.id.as_str(), c))
            .collect();
        if dependent.is_empty() {
            continue;
        }
        for item in &mut *menu {
            if let Some(c) = dependent.remove(item["id"].as_str().ok_or(Corrupt)?) {
                item["prior"] = json!(c.prior);
            }
        }
        for c in &scene.choices {
            if dependent.contains_key(c.id.as_str()) {
                menu.push(json!({"id":c.id,"label":c.label,"target":c.target,"prior":c.prior}));
            }
        }
    }
    data["objectives"] = p
        .objectives
        .iter()
        .flatten()
        .filter_map(|obj| {
            let stages: Vec<_> = obj
                .stages
                .iter()
                .filter(|s| {
                    s.trigger.as_ref().is_some_and(|t| match t.kind {
                        TriggerKind::Scene => ids.contains(&t.target),
                        TriggerKind::Choice => exits.contains(&t.target),
                    })
                })
                .map(|s| json!({"title":s.title,"trigger":s.trigger}))
                .collect();
            (!stages.is_empty()).then(|| json!({"title":obj.title,"stages":stages}))
        })
        .collect();
    data["storylines"] = p
        .storylines
        .iter()
        .flatten()
        .filter_map(|story| {
            let beats: Vec<_> = story
                .beats
                .iter()
                .filter(|b| {
                    points_here(&b.scene_id)
                        || b.anchor.as_ref().is_some_and(|a| match a.kind {
                            AnchorKind::Choice => exits.contains(&a.id),
                            AnchorKind::Line => lines.contains(&a.id),
                        })
                })
                .map(|b| json!({"id":b.id,"title":b.title,"sceneId":b.scene_id,"anchor":b.anchor}))
                .collect();
            (!beats.is_empty()).then(|| json!({"id":story.id,"title":story.title,"beats":beats}))
        })
        .collect();
    data["facts"] = p
        .facts
        .iter()
        .flatten()
        .filter_map(|f| {
            let event = f.events.iter().find(|e| mentions_line(&e.block_id))?;
            Some(json!({"title":f.title,"events":[{"blockId":event.block_id}]}))
        })
        .collect();
    data["worldTracks"] = p
        .world_tracks
        .iter()
        .flatten()
        .filter_map(|track| {
            let event = track.events.iter().find(|e| mentions_line(&e.block_id))?;
            Some(json!({"title":track.title,"events":[{"blockId":event.block_id}]}))
        })
        .collect();
    data["responses"] = p
        .responses
        .iter()
        .flatten()
        .filter_map(|e| {
            let id = e
                .variants
                .iter()
                .flat_map(|v| &v.line_ids)
                .find(|id| lines.contains(*id))?;
            Some(json!({"key":e.key,"variants":[{"lineIds":[id]}]}))
        })
        .collect();
    data["characterArcs"] = p
        .character_arcs
        .iter()
        .flatten()
        .filter_map(|arc| {
            let points: Vec<_> = arc
                .points
                .iter()
                .filter(|e| points_here(&e.scene_id))
                .map(|e| json!({"title":e.title,"sceneId":e.scene_id}))
                .collect();
            (!points.is_empty()).then(|| json!({"title":arc.title,"points":points}))
        })
        .collect();
    data["relationships"] = p
        .relationships
        .iter()
        .flatten()
        .filter_map(|rel| {
            let turns: Vec<_> = rel
                .turns
                .iter()
                .flatten()
                .filter(|e| points_here(&e.scene_id))
                .map(|e| json!({"label":e.label,"sceneId":e.scene_id}))
                .collect();
            (!turns.is_empty()).then(|| json!({"label":rel.label,"turns":turns}))
        })
        .collect();
    data["events"] = p
        .events
        .iter()
        .flatten()
        .filter(|e| points_here(&e.scene_id))
        .map(|e| json!({"title":e.title,"sceneId":e.scene_id}))
        .collect();
    if let Some(world) = &p.world {
        let entries: Vec<_> = world
            .entries
            .iter()
            .filter_map(|e| {
                let link = e
                    .links
                    .iter()
                    .find(|l| l.kind == Target::Scene && ids.contains(&l.target))?;
                Some(json!({"name":e.name,"links":[{"kind":link.kind,"target":link.target}]}))
            })
            .collect();
        data["world"] = json!({"entries":entries});
    }
    data["mapMarks"] = p
        .map_marks
        .iter()
        .flatten()
        .filter(|mark| {
            mark.link
                .as_ref()
                .is_some_and(|l| l.kind == Target::Scene && ids.contains(&l.target))
        })
        .map(|mark| json!({"label":mark.label,"link":mark.link}))
        .collect();
    Ok(())
}
