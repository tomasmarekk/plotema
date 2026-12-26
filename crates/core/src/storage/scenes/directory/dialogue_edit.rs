//! Production edits resolve stable line IDs against the current saved script.
//! The client sends a single intent, never replacement scenes or a trusted preview.
use super::{paged, translations::visible};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{Block, Kind, PAGED_LINES, Scene, Status, Voice, check_locale, valid_id},
    parse,
    storage::Commit,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

const CHANGE_BYTES: usize = 32 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    line_ids: Vec<String>,
    change: Change,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Change {
    Status(Status),
    Translation { locale: String, status: Status },
    RemoveTranslation(String),
    Voice(Voice),
    Assignee(String),
    Values(BTreeMap<String, Value>),
}

#[derive(Default, Serialize)]
struct Preview {
    selected: usize,
    changed: usize,
    scenes: usize,
    omitted: usize,
    empty: usize,
    missing: usize,
    approved: usize,
    placeholders: usize,
    #[serde(rename = "firstPlaceholderId", skip_serializing_if = "Option::is_none")]
    first_placeholder_id: Option<String>,
    limited: bool,
    #[serde(skip)]
    added_bytes: usize,
}

impl Change {
    fn update(&self, block: &mut Block, inherited: Status, preview: &mut Preview) -> bool {
        if !matches!(
            self,
            Self::Assignee(_) | Self::RemoveTranslation(_) | Self::Values(_)
        ) && !visible(&block.text)
        {
            preview.empty += 1;
            return false;
        }
        let meta = block.meta.as_ref();
        match self {
            Self::Status(next) => {
                if meta.and_then(|m| m.status).unwrap_or(inherited) == *next {
                    return false;
                }
                block.meta.get_or_insert_default().status = Some(*next);
            }
            Self::Voice(next) => {
                if meta.and_then(|m| m.voice).unwrap_or(Voice::Pending).label() == next.label() {
                    return false;
                }
                block.meta.get_or_insert_default().voice = Some(*next);
            }
            Self::Assignee(name) => {
                let name = name.trim();
                if meta.and_then(|m| m.assignee.as_deref()).unwrap_or_default() == name {
                    return false;
                }
                block.meta.get_or_insert_default().assignee =
                    (!name.is_empty()).then(|| name.to_owned());
            }
            Self::Values(changes) => {
                let prior = meta.and_then(|m| m.values.as_ref());
                let mut changed = false;
                for (id, value) in changes {
                    if prior.and_then(|v| v.get(id)) != (!value.is_null()).then_some(value) {
                        changed = true;
                        if !value.is_null() && !preview.limited {
                            // Bound amplification of a single long text value
                            // before cloning it into every block of one scene.
                            preview.added_bytes += id.len() + value.as_str().map_or(1, str::len);
                            preview.limited = preview.added_bytes > CHANGE_BYTES;
                        }
                    }
                }
                if !changed || preview.limited {
                    return changed;
                }
                let meta = block.meta.get_or_insert_default();
                let values = meta.values.get_or_insert_default();
                for (id, value) in changes {
                    if value.is_null() {
                        values.remove(id);
                    } else {
                        values.insert(id.clone(), value.clone());
                    }
                }
                if values.is_empty() {
                    meta.values = None;
                    if meta.listener.is_none()
                        && meta.direction.is_none()
                        && meta.assignee.is_none()
                        && meta.tags.is_none()
                        && meta.status.is_none()
                        && meta.voice.is_none()
                        && meta.voice_tracks.is_none()
                        && meta.translations.is_none()
                    {
                        block.meta = None;
                    }
                }
            }
            Self::RemoveTranslation(locale) => {
                // Already absent is a no-op, including in a mixed selection.
                let Some(targets) = block.meta.as_mut().and_then(|m| m.translations.as_mut())
                else {
                    return false;
                };
                let Some(tag) = targets
                    .keys()
                    .find(|tag| tag.eq_ignore_ascii_case(locale))
                    .cloned()
                else {
                    return false;
                };
                if targets
                    .remove(&tag)
                    .is_some_and(|t| t.status == Status::Final)
                {
                    preview.approved += 1;
                }
            }
            Self::Translation { locale, status } => {
                let Some((_, target)) = block
                    .meta
                    .as_mut()
                    .and_then(|m| m.translations.as_mut())
                    .and_then(|targets| {
                        targets
                            .iter_mut()
                            .find(|(tag, _)| tag.eq_ignore_ascii_case(locale))
                    })
                    .filter(|(_, t)| visible(&t.text))
                else {
                    preview.missing += 1;
                    return false;
                };
                if *status == Status::Final
                    && !crate::localization::placeholders_match(&block.text, &target.text)
                {
                    preview.placeholders += 1;
                    // visit_line_scenes and the block loop follow manuscript order.
                    preview
                        .first_placeholder_id
                        .get_or_insert_with(|| block.id.clone());
                    return false;
                }
                if target.status == *status {
                    return false;
                }
                target.status = *status;
            }
        }
        true
    }
}

impl Store {
    pub(crate) fn fits_dialogue_change(scene: &Scene, bytes: &mut usize) -> Result<bool> {
        let size = serde_json::to_vec(scene).map_err(|_| Corrupt)?.len();
        *bytes += size;
        Ok(size <= paged::SCENE && *bytes <= CHANGE_BYTES)
    }

    pub(crate) fn edit_script_dialogue(
        &self,
        payload: Value,
        caller: Caller<'_>,
        apply: bool,
    ) -> Result<Value> {
        let Request {
            id,
            revision,
            line_ids,
            change,
        } = parse(payload)?;
        valid_id(&id)?;
        if revision < 1 || line_ids.is_empty() || line_ids.len() > PAGED_LINES {
            return Err(Invalid("Expected a saved revision and a line selection"));
        }
        match &change {
            Change::Translation { locale, .. } | Change::RemoveTranslation(locale) => {
                check_locale(locale)?
            }
            Change::Assignee(name) if name.len() > 512 => {
                return Err(Invalid("Line metadata is too long"));
            }
            _ => {}
        }
        let mut pending = HashSet::with_capacity(line_ids.len());
        for line in &line_ids {
            valid_id(line)?;
            if !pending.insert(line.as_str()) {
                return Err(Invalid("Duplicate line ID"));
            }
        }
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        if let Change::Values(changes) = &change {
            let directory = self.read_directory(&id, revision, &head.blob)?;
            self.with_directory_header(&id, revision, &directory, |project| {
                let fields = project.line_fields.as_deref().unwrap_or_default();
                if changes.is_empty()
                    || changes.len() > fields.len()
                    || changes.iter().any(|(key, value)| {
                        !fields
                            .iter()
                            .any(|f| f.id == *key && (value.is_null() || f.accepts(value)))
                    })
                {
                    return Err(Invalid("Invalid production values"));
                }
                Ok(())
            })?;
        }
        let mut preview = Preview {
            selected: line_ids.len(),
            ..Preview::default()
        };
        let mut scenes = Vec::new();
        let mut bytes = 0;
        self.visit_line_scenes(&id, revision, line_ids.iter(), |_, mut scene, _| {
            let before = preview.changed;
            for block in &mut scene.blocks {
                if !pending.remove(block.id.as_str()) {
                    continue;
                }
                if block.kind != Kind::Dialogue {
                    return Err(Invalid("Expected dialogue"));
                }
                if scene.omitted {
                    preview.omitted += 1;
                } else if change.update(block, scene.status, &mut preview) {
                    preview.changed += 1;
                }
            }
            if preview.changed != before {
                self.check_scene_writer(&id, &scene.id, caller)?;
                preview.scenes += 1;
                if !preview.limited {
                    preview.limited = !Self::fits_dialogue_change(&scene, &mut bytes)?;
                    if apply && !preview.limited {
                        scenes.push(scene);
                    }
                }
            }
            Ok(())
        })?;
        if !pending.is_empty() {
            return Err(Invalid("Unknown dialogue line"));
        }
        if !apply {
            return Ok(json!(preview));
        }
        if preview.limited
            || preview.omitted + preview.empty + preview.missing + preview.placeholders > 0
        {
            return Err(Invalid("The entire selection must be editable"));
        }
        if scenes.is_empty() {
            return Ok(json!({"id":id,"revision":revision,"updatedAt":head.updated_at}));
        }
        self.save_paged_wording(&id, revision, scenes, caller)
    }
}
