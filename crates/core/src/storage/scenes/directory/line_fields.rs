//! Production field usage is read from the authenticated revision. Editors
//! can rename and reorder fields without rewriting any scene. A field in an
//! omitted scene or a non-dialogue paragraph is still in use.
use super::{Directory, metadata::MetadataChange};
use crate::{
    Caller,
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{Block, Kind, PAGED_LINES, Scene, valid_id},
    parse,
    production::{Field, Kind as FieldKind, Schema},
    storage::decode,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Read {
    id: String,
    revision: i64,
    line_ids: Option<Vec<String>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Save {
    id: String,
    revision: i64,
    fields: Vec<Field>,
}

#[derive(Default, Serialize)]
struct Usage {
    filled: usize,
    mixed: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    value: Option<Value>,
    options: BTreeMap<String, usize>,
}

#[derive(Default)]
struct Summary {
    total: usize,
    omitted: usize,
    counts: BTreeMap<String, Usage>,
}
impl Summary {
    fn add(&mut self, block: &Block, lists: &HashSet<&str>) -> Result<()> {
        self.total += 1;
        if self.total > PAGED_LINES {
            return Err(Corrupt);
        }
        let Some(values) = block.meta.as_ref().and_then(|meta| meta.values.as_ref()) else {
            return Ok(());
        };
        for (key, value) in values {
            let item = self.counts.entry(key.clone()).or_default();
            if item.filled == 0 {
                item.value = Some(value.clone());
            } else if item.value.as_ref() != Some(value) {
                item.mixed = true;
            }
            item.filled += 1;
            if lists.contains(key.as_str()) {
                let option = value.as_str().ok_or(Corrupt)?;
                *item.options.entry(option.to_owned()).or_default() += 1;
            }
        }
        Ok(())
    }

    fn all(store: &Store, id: &str, directory: &Directory, fields: &[Field]) -> Result<Self> {
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let lists = lists(fields);
        let mut result = Self::default();
        manifest.visit(&store.0, id, &mut HashMap::new(), |_, bytes| {
            let scene: Scene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
            for block in &scene.blocks {
                result.add(block, &lists)?;
            }
            Ok(false)
        })?;
        Ok(result)
    }
}

fn lists(fields: &[Field]) -> HashSet<&str> {
    fields
        .iter()
        .filter(|f| f.kind == FieldKind::List)
        .map(|f| f.id.as_str())
        .collect()
}

impl Store {
    pub(crate) fn script_line_fields(&self, payload: Value) -> Result<Value> {
        let Read {
            id,
            revision,
            line_ids,
        } = parse(payload)?;
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let fields = project.line_fields.as_deref().unwrap_or_default();
        let mut usage = if let Some(ids) = &line_ids {
            if ids.is_empty() || ids.len() > PAGED_LINES {
                return Err(Invalid("Expected dialogue IDs"));
            }
            let mut pending = HashSet::with_capacity(ids.len());
            for key in ids {
                valid_id(key)?;
                if !pending.insert(key.as_str()) {
                    return Err(Invalid("Duplicate dialogue line"));
                }
            }
            let lists = lists(fields);
            let mut result = Summary::default();
            self.visit_line_scenes(&id, revision, ids.iter(), |_, scene, _| {
                for block in &scene.blocks {
                    if pending.remove(block.id.as_str()) {
                        if block.kind != Kind::Dialogue {
                            return Err(Invalid("Expected dialogue"));
                        }
                        result.omitted += usize::from(scene.omitted);
                        result.add(block, &lists)?;
                    }
                }
                Ok(())
            })?;
            if !pending.is_empty() {
                return Err(Invalid("Unknown dialogue line"));
            }
            result
        } else {
            Summary::all(self, &id, &directory, fields)?
        };
        for item in usage.counts.values_mut() {
            item.mixed |= item.filled != usage.total;
            if item.mixed || line_ids.is_none() {
                item.value = None;
            }
        }
        Ok(
            json!({"revision":revision,"fields":fields,"counts":usage.counts,
            "total":usage.total,"omitted":usage.omitted}),
        )
    }

    pub(super) fn save_script_line_fields(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Save {
            id,
            revision,
            mut fields,
        } = parse(payload)?;
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        for field in &mut fields {
            field.name = field.name.trim().to_owned();
            for choice in field.options.iter_mut().flatten() {
                choice.name = choice.name.trim().to_owned();
            }
        }
        Schema::new(&fields)?;
        let before = previous.line_fields.as_deref().unwrap_or_default();
        // Renames, additions and reordering are safe without a script scan.
        // For destructive changes, only the server's own usage counts apply.
        let mut usage = None;
        for old in before {
            let replacement = fields.iter().find(|f| f.id == old.id && f.kind == old.kind);
            let retained = |key: &str| {
                replacement.is_some_and(|field| field.options.iter().flatten().any(|o| o.id == key))
            };
            if replacement.is_some() && old.options.iter().flatten().all(|o| retained(&o.id)) {
                continue;
            }
            if usage.is_none() {
                usage = Some(Summary::all(self, &id, &directory, before)?);
            }
            if let Some(item) = usage.as_ref().and_then(|u| u.counts.get(&old.id))
                && (replacement.is_none() || item.options.keys().any(|key| !retained(key)))
            {
                return Err(Invalid("Production field or option is still in use"));
            }
        }
        let mut next = decode(&id, revision, &data)?;
        if !fields.is_empty() || next.line_fields.is_some() {
            next.line_fields = Some(fields);
        }
        let saved = self.publish_metadata_change(
            MetadataChange {
                head,
                directory,
                previous,
                data,
                next,
            },
            caller,
            None,
        )?;
        Ok(json!({"id":id,"revision":saved.revision,"updatedAt":saved.updated_at}))
    }
}
