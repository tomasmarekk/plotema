//! Apply a translator's changes to one language of one saved scene.
use super::SceneRequest;
use crate::{
    Caller,
    Error::{Conflict, Invalid, NotFound},
    Result, Store,
    model::{Status, Translation, check_locale, valid_id},
    parse,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Edit {
    id: String,
    revision: i64,
    #[serde(default)]
    reconcile: bool,
    scene_id: String,
    position: usize,
    locale: String,
    changes: Vec<Change>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Change {
    line_id: String,
    source: String,
    text: String,
    status: Status,
}

// The runtime omits empty sources and control-only text from language coverage.
pub(super) fn visible(text: &str) -> bool {
    text.contains(|c: char| !c.is_whitespace() && !c.is_control())
}

impl Change {
    fn apply(
        self,
        locale: &str,
        source: &str,
        targets: &mut Option<BTreeMap<String, Translation>>,
    ) -> Result<()> {
        if !visible(source) || !visible(&self.text) {
            return Err(Invalid("Translation requires source and target text"));
        }
        if self.source != source {
            return Err(Conflict);
        }
        if self.status == Status::Final
            && !crate::localization::placeholders_match(source, &self.text)
        {
            return Err(Invalid("Translation placeholders do not match"));
        }
        let targets = targets.get_or_insert_default();
        let key = targets
            .keys()
            .find(|tag| tag.eq_ignore_ascii_case(locale))
            .map_or_else(|| locale.to_owned(), Clone::clone);
        targets.insert(
            key,
            Translation {
                text: self.text,
                status: self.status,
            },
        );
        Ok(())
    }
}

impl Store {
    pub(crate) fn save_script_translations(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Edit {
            id,
            revision,
            reconcile,
            position,
            scene_id,
            locale,
            changes,
        } = parse(payload)?;
        check_locale(&locale)?;
        if changes.is_empty() {
            return Err(Invalid("Expected at least one translation"));
        }
        let mut pending = HashMap::new();
        for change in changes {
            valid_id(&change.line_id)?;
            if pending.insert(change.line_id.clone(), change).is_some() {
                return Err(Invalid("Duplicate translation change"));
            }
        }
        let mut request = SceneRequest {
            id,
            revision,
            position,
            scene_id,
        };
        let mut scene = self.select_scene(&mut request, reconcile, |s, _| s.clone())?;
        if scene.omitted {
            return Err(Invalid("Cannot translate an omitted scene"));
        }
        for block in &mut scene.blocks {
            if let Some(change) = pending.remove(&block.id) {
                change.apply(
                    &locale,
                    &block.text,
                    &mut block.meta.get_or_insert_default().translations,
                )?;
            }
        }
        for choice in &mut scene.choices {
            if let Some(change) = pending.remove(&choice.id) {
                change.apply(&locale, &choice.label, &mut choice.translations)?;
            }
        }
        if !pending.is_empty() {
            return Err(NotFound);
        }
        let mut saved = self.save_selected_scene(&mut request, revision, scene, caller)?;
        saved["scene"] = self.at_scene(request, |s, _| json!(s))?;
        Ok(saved)
    }
}
