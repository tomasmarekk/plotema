//! Author one outgoing choice without giving the client write access to
//! other choices, production data, translations or screenplay paragraphs.
use super::{Directory, PAGE, SceneRequest, result};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    logic::{ChoiceLogic, Prior},
    model::{Choice, Scene, valid_id},
    parse,
    storage::{
        Commit,
        incremental::{Attempt, Edit},
        scenes::paged,
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashMap;
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Context {
    id: String,
    revision: i64,
    scene_id: String,
    position: usize,
    choice_id: Option<String>,
    #[serde(default)]
    background: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    scene_id: String,
    position: usize,
    change: Change,
    #[serde(default)]
    reconcile: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    Add {
        fields: Fields,
        index: usize,
    },
    Update {
        id: String,
        fields: Fields,
        index: usize,
    },
    Remove {
        id: String,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Fields {
    target: String,
    label: String,
    condition: String,
    effect: String,
    #[serde(default)]
    once: bool,
    logic: Option<ChoiceLogic>,
    prior: Option<Prior>,
}

impl Change {
    fn apply(self, scene: &mut Scene) -> Result<String> {
        let choices = &mut scene.choices;
        let mut take = |id: &str| {
            let i = choices.iter().position(|c| c.id == id).ok_or(NotFound)?;
            Ok::<_, crate::Error>(choices.remove(i))
        };
        let (id, fields, index, translations) = match self {
            Self::Remove { id } => {
                take(&id)?;
                return Ok(id);
            }
            Self::Update { id, fields, index } => {
                let old = take(&id)?;
                (id, fields, index, old.translations)
            }
            Self::Add { fields, index } => (Uuid::new_v4().to_string(), fields, index, None),
        };
        if index > choices.len() {
            return Err(Invalid("Invalid choice position"));
        }
        valid_id(&fields.target)?;
        if !crate::graph::valid_flag(&fields.condition) || !crate::graph::valid_flag(&fields.effect)
        {
            return Err(Invalid("Invalid flag syntax"));
        }
        choices.insert(
            index,
            Choice {
                id: id.clone(),
                label: fields.label,
                target: fields.target,
                condition: fields.condition,
                effect: fields.effect,
                once: fields.once,
                logic: fields.logic,
                prior: fields.prior,
                translations,
            },
        );
        Ok(id)
    }
}

impl Store {
    pub(crate) fn script_choice_context(&self, payload: Value) -> Result<Value> {
        let Context {
            id,
            revision,
            position,
            scene_id,
            choice_id,
            background,
        } = parse(payload)?;
        let location = SceneRequest {
            id: id.clone(),
            revision,
            position,
            scene_id,
        };
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Expected a paged script"));
        }
        self.at_scene(location, |scene, project| {
            if scene.omitted {
                return Err(Invalid("Cannot edit an omitted scene"));
            }
            let mut context = json!({"variables":project.variables.as_deref().unwrap_or_default()});
            if let Some(key) = choice_id {
                let choice = scene.choices.iter().find(|c| c.id == key).ok_or(NotFound)?;
                if background
                    && self.prepare_paged_check(
                        id.clone(),
                        revision,
                        &head,
                        paged::PREPARE_BYTES,
                    )?
                {
                    return Ok(json!({"pending":true}));
                }
                let verified = self.verified_paged(&id, revision, &head)?;
                let directory = Directory::open(&self.0, &id, revision, &head.blob)?;
                let mut pages = HashMap::new();
                let mut summary = |target: &str| -> Result<Value> {
                    let position = *verified.positions.get(target).ok_or(Corrupt)?;
                    let page = position / PAGE;
                    if let std::collections::hash_map::Entry::Vacant(e) = pages.entry(page) {
                        e.insert(directory.page(&self.0, &id, page)?);
                    }
                    let row = pages[&page].get(position % PAGE).ok_or(Corrupt)?;
                    if row.id != target {
                        return Err(Corrupt);
                    }
                    Ok(row.summary(position))
                };
                context["target"] = summary(&choice.target)?;
                let mut links = verified.branches.context(project, choice)?;
                for path in ["/prior", "/usage/examples"] {
                    for item in links
                        .pointer_mut(path)
                        .and_then(Value::as_array_mut)
                        .ok_or(Corrupt)?
                    {
                        item["scene"] = summary(item["sceneId"].as_str().ok_or(Corrupt)?)?;
                    }
                }
                context["prior"] = links["prior"].take();
                context["usage"] = links["usage"].take();
            }
            Ok(context)
        })?
    }

    pub(crate) fn save_script_choice(&self, payload: Value, caller: Caller<'_>) -> Result<Value> {
        let Request {
            id,
            revision: base,
            scene_id,
            position,
            change,
            reconcile,
        } = parse(payload)?;
        let mut location = SceneRequest {
            id: id.clone(),
            revision: base,
            position,
            scene_id,
        };
        let mut scene = self.select_scene(&mut location, reconcile, |s, _| s.clone())?;
        if scene.omitted {
            return Err(Invalid("Cannot edit an omitted scene"));
        }
        let revision = location.revision;
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Expected a paged script"));
        }
        let key = change.apply(&mut scene)?;
        let changes = HashMap::from([(scene.id.clone(), scene)]);
        let mut saved =
            match self.try_scene_save(&id, revision, &head, &changes, caller, Edit::Choice)? {
                Attempt::Saved(saved) => saved,
                Attempt::Unverified => return Err(Conflict),
                Attempt::Full => return Err(Corrupt),
            };
        if base != revision {
            saved["reconciledFrom"] = json!(base);
        }
        location.revision = saved["revision"].as_i64().ok_or(Corrupt)?;
        saved["position"] = json!(location.position);
        saved["choiceId"] = json!(key);
        let mut content = self.at_scene(location, result)?;
        saved["scene"] = content["scene"].take();
        saved["speakers"] = content["speakers"].take();
        Ok(saved)
    }
}
