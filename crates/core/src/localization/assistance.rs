//! Translation help is read-only. Source wording and its delivery context
//! always come from the selected line, never from the translation draft.
use super::{Unit, quality, scene_units};
use crate::{
    Error::{Invalid, NotFound},
    Result, Store,
    model::{Scene, Status, check_locale, valid_id},
    parse, timing,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

const MATCHES: usize = 8;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    position: usize,
    scene_id: String,
    line_id: String,
    locale: String,
}

enum Query {
    Check(String),
    Memory(i64),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Candidate {
    scene_id: String,
    title: String,
    line_id: String,
    text: String,
    same_context: bool,
}

#[derive(Default)]
struct Matches {
    entries: Vec<Candidate>,
    exact: usize,
}

impl Matches {
    // Keep manuscript order within each group. A later exact match can
    // replace an earlier example of the same wording in another context.
    fn collect(&mut self, scene: &Scene, active: &Unit<'_>, locale: &str, current: bool) {
        if self.exact == MATCHES {
            return;
        }
        let context = active.context();
        for unit in scene_units(scene) {
            if unit.source != active.source || (current && unit.id == active.id) {
                continue;
            }
            let Some(target) = unit.target(locale) else {
                continue;
            };
            if target.status != Status::Final || timing::blank(&target.text) {
                continue;
            }
            let same_context = unit.context() == context;
            if !same_context && self.entries.len() == MATCHES {
                continue;
            }
            if let Some(i) = self.entries.iter().position(|v| v.text == target.text) {
                if !same_context || self.entries[i].same_context {
                    continue;
                }
                self.entries.remove(i);
            }
            let item = Candidate {
                scene_id: scene.id.clone(),
                title: scene.title.clone(),
                line_id: unit.id.into(),
                text: target.text.clone(),
                same_context,
            };
            if same_context {
                self.entries.insert(self.exact, item);
                self.entries.truncate(MATCHES);
                self.exact += 1;
                if self.exact == MATCHES {
                    break;
                }
            } else {
                self.entries.push(item);
            }
        }
    }
}

impl Store {
    pub(crate) fn script_translation_assistance(
        &self,
        action: &str,
        mut payload: Value,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a translation request"))?;
        let query = match action {
            "scriptTranslationCheck" => {
                let Some(Value::String(text)) = fields.remove("text") else {
                    return Err(Invalid("Expected translation text"));
                };
                if text.len() > 65_536 {
                    return Err(Invalid("Translation exceeds 64 KiB"));
                }
                Query::Check(text)
            }
            "scriptTranslationMemory" => Query::Memory(
                fields
                    .remove("sourceRevision")
                    .and_then(|v| v.as_i64())
                    .ok_or(Invalid("Expected a saved revision"))?,
            ),
            _ => return Err(Invalid("Unknown translation request")),
        };
        let Request {
            id,
            revision,
            position,
            scene_id,
            line_id,
            locale,
        } = parse(payload)?;
        valid_id(&line_id)?;
        check_locale(&locale)?;
        self.translation_scene(&id, revision, position, &scene_id, |scene, project| {
            let active = scene_units(scene).into_iter().find(|u| u.id == line_id).ok_or(NotFound)?;
            match query {
                Query::Check(text) => quality::check_translation(project, &active, &locale, &text),
                Query::Memory(source) => {
                    if !(1..=revision).contains(&source) {
                        return Err(Invalid("Invalid translation memory revision"));
                    }
                    let mut matches = Matches::default();
                    self.visit_translation_revision(&id, source, |scene| {
                        matches.collect(scene, &active, &locale, source == revision);
                    })?;
                    Ok(json!({"revision":revision,"sourceRevision":source,"matches":matches.entries}))
                }
            }
        })
    }
}
