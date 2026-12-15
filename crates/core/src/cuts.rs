//! A named passage points at an immutable revision of this project. The index
//! is local to the workspace and never participates in project serialization.
mod insert;
mod library;

use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::{Block, Project},
    parse, script_range,
    storage::Commit,
};
pub(super) use library::init;
use library::{Library, Summary};
use rusqlite::OptionalExtension;
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use uuid::Uuid;

pub(super) fn handles(action: &str) -> bool {
    matches!(
        action,
        "cutList"
            | "cutGet"
            | "cutSave"
            | "cutUpdate"
            | "cutDelete"
            | "cutExport"
            | "cutInsertPreview"
            | "cutInsertApply"
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Save {
    revision: i64,
    scene_id: String,
    block_ids: Vec<String>,
    title: String,
    note: String,
    #[serde(default)]
    shared: bool,
    remove: bool,
    #[serde(default)]
    acknowledge: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Export {
    format: String,
}

struct Insert {
    revision: i64,
    version: i64,
    acknowledge: bool,
    options: insert::Options,
}

impl Insert {
    // Keep the remaining map intact for Options' strict deserializer.
    // Serde flatten would otherwise silently consume unknown request fields.
    fn parse(mut payload: Value) -> Result<Self> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a request"))?;
        if fields
            .get("destination")
            .is_some_and(|v| !v.is_null() && !v.is_object())
            || fields
                .get("bindings")
                .and_then(Value::as_array)
                .is_some_and(|bindings| bindings.iter().any(|b| !b.is_object()))
        {
            return Err(Invalid(
                "Expected destination and character mapping objects",
            ));
        }
        let revision = parse(
            fields
                .remove("revision")
                .ok_or(Invalid("Missing revision"))?,
        )?;
        let version = parse(fields.remove("version").ok_or(Invalid("Missing version"))?)?;
        let acknowledge = fields
            .remove("acknowledge")
            .map(parse)
            .transpose()?
            .unwrap_or(false);
        Ok(Self {
            revision,
            version,
            acknowledge,
            options: parse(payload)?,
        })
    }
}

fn digest(ids: &[String]) -> Vec<u8> {
    let mut hash = Sha256::new();
    for id in ids {
        hash.update((id.len() as u64).to_le_bytes());
        hash.update(id.as_bytes());
    }
    hash.finalize().to_vec()
}

fn details(summary: &Summary, source: &Project, blocks: &[Block], omitted: bool) -> Value {
    let mut linked = HashSet::new();
    for block in blocks {
        linked.insert(block.speaker.as_str());
        if let Some(listener) = block.meta.as_ref().and_then(|m| m.listener.as_deref()) {
            linked.insert(listener);
        }
    }
    let characters: Vec<_> = source
        .characters
        .iter()
        .filter(|person| linked.contains(person.id.as_str()))
        .map(|person| json!({"id":person.id,"name":person.name,"color":person.color}))
        .collect();
    json!({"summary":summary,"blocks":blocks,"characters":characters,"omitted":omitted})
}

impl Store {
    pub(super) fn cuts(
        &self,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a request"))?;
        let Some(Value::String(id)) = fields.remove("id") else {
            return Err(Invalid("Missing project ID"));
        };
        let head = self
            .0
            .query_row(
                "SELECT revision FROM projects WHERE id=?1 AND archived=0",
                [&id],
                |r| r.get(0),
            )
            .optional()?
            .ok_or(NotFound)?;
        let (owner, author) = caller.principal();
        let library = Library {
            store: self,
            id: &id,
            owner: &owner,
            author,
            head,
        };
        if action == "cutList" {
            return library.list(parse(payload)?);
        }
        let Some(Value::String(key)) = fields.remove("cutId") else {
            return Err(Invalid("Missing cut ID"));
        };
        let key = Uuid::parse_str(&key)
            .ok()
            .filter(|v| !v.is_nil() && key.len() == 36)
            .ok_or(Invalid("Invalid cut ID"))?
            .to_string();
        match action {
            "cutSave" => library.save(&key, parse(payload)?, caller),
            "cutUpdate" => library.update(&key, parse(payload)?),
            "cutDelete" => library.delete(&key, parse(payload)?),
            _ => library.read(&key, action, payload, caller),
        }
    }
}

impl Library<'_> {
    fn save(&self, key: &str, mut input: Save, caller: Caller<'_>) -> Result<Value> {
        input.title = library::title(&input.title, &input.note)?;
        if input.remove && !input.acknowledge {
            return Err(Invalid("Confirm removing the selected paragraphs"));
        }
        if input.revision < 1 {
            return Err(Invalid("Expected a saved revision"));
        }
        let signature = digest(&input.block_ids);
        // A lost response must not repeat a removal or silently move the
        // client back to an old project after intervening work.
        if let Some((saved, hash)) = self.lookup(key)? {
            if saved.owned
                && saved.version == 1
                && saved.revision == input.revision
                && saved.scene_id == input.scene_id
                && hash == signature
                && saved.title == input.title
                && saved.note == input.note
                && saved.shared == input.shared
                && saved.remove == input.remove
                && self.head == saved.revision + i64::from(saved.remove)
            {
                return Ok(json!(self.store.snapshot(self.id, None, true)?));
            }
            return Err(Conflict);
        }
        if input.revision != self.head {
            return Err(Conflict);
        }
        let mut project = self.store.snapshot(self.id, None, true)?;
        let (index, range) = script_range::selection(&project, &input.scene_id, &input.block_ids)?;
        self.capture(key, &input, &project.scenes[index], range, &signature)?;
        if !input.remove {
            return Ok(json!(project));
        }
        script_range::remove_selection(&mut project, input.scene_id, input.block_ids)?;
        self.store.write(project, Commit::Save, caller)
    }

    fn read(
        &self,
        key: &str,
        action: &str,
        mut payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let (summary, hash) = self.lookup(key)?.ok_or(NotFound)?;
        let request = match action {
            "cutGet" if payload == json!({}) => None,
            "cutExport" => None,
            "cutInsertPreview" | "cutInsertApply" => {
                let request = Insert::parse(payload.take())?;
                if request.revision != self.head || request.version != summary.version {
                    return Err(Conflict);
                }
                if summary.archived {
                    return Err(Invalid("Unarchive the cut before inserting it"));
                }
                Some(request)
            }
            _ => return Err(Invalid("Unknown cut request")),
        };
        let source = self.store.snapshot(self.id, Some(summary.revision), true)?;
        let scene = source
            .scenes
            .iter()
            .find(|s| s.id == summary.scene_id)
            .ok_or(Corrupt)?;
        let end = summary.index.checked_add(summary.count).ok_or(Corrupt)?;
        let blocks = scene
            .blocks
            .get(summary.index..end)
            .filter(|b| !b.is_empty())
            .ok_or(Corrupt)?;
        let ids: Vec<_> = blocks.iter().map(|b| b.id.clone()).collect();
        if digest(&ids) != hash {
            return Err(Corrupt);
        }
        let Some(request) = request else {
            if action == "cutGet" {
                return Ok(details(&summary, &source, blocks, scene.omitted));
            }
            let Export { format } = parse(payload)?;
            return crate::interchange::passage::export(&source, &scene.id, &ids, &format);
        };
        let mut project = self.store.snapshot(self.id, None, true)?;
        let preview = insert::prepare(
            &mut project,
            &source,
            &scene.id,
            &ids,
            summary.remove,
            request.options,
        )?;
        if action == "cutInsertPreview" {
            return Ok(json!(preview));
        }
        if !preview.can_apply {
            return Err(Invalid(
                "This passage cannot be inserted with these settings",
            ));
        }
        if preview.requires_confirmation && !request.acknowledge {
            return Err(Invalid("Confirm the changes to the script"));
        }
        self.store.write(project, Commit::Save, caller)
    }
}
