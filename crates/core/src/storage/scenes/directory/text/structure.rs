//! Complete the outline's local header filter with saved manuscript and
//! linked-record matches. Never send the index or a matching passage back.
use super::{Directory, Paragraph};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    model::Project,
    parse,
    world::{FieldKind, FieldValue, Target},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    query: String,
    on: String,
    off: String,
}

struct Needle {
    term: String,
    contextual_case: bool,
}

impl Needle {
    fn new(query: &str) -> Self {
        let term = query.nfc().collect::<String>().to_lowercase();
        let contextual_case = term.contains(['σ', 'ς']);
        Self {
            term,
            contextual_case,
        }
    }

    fn matches(&self, value: &str) -> bool {
        if value.is_ascii() {
            return value.to_ascii_lowercase().contains(&self.term);
        }
        value
            .nfc()
            .collect::<String>()
            .to_lowercase()
            .contains(&self.term)
    }

    fn paragraph(&self, block: &Paragraph) -> bool {
        // The text index uses scalar folding for highlight offsets. JS and
        // Rust string lowercasing also handle word-final Greek sigma.
        let text = if self.contextual_case {
            block.text.to_lowercase().contains(&self.term)
        } else {
            block.folded.contains(&self.term)
        };
        text || self.matches(&block.id)
            || block.meta.as_ref().is_some_and(|meta| {
                [&meta.assignee, &meta.tags, &meta.direction]
                    .into_iter()
                    .flatten()
                    .any(|s| self.matches(s))
            })
    }

    fn linked<'a>(&self, project: &'a Project, on: &str, off: &str) -> Result<HashSet<&'a str>> {
        let mut scenes = HashSet::new();
        for event in project.events.iter().flatten() {
            if let Some(id) = event.scene_id.as_deref()
                && [&event.title, &event.description, &event.branch]
                    .into_iter()
                    .any(|s| self.matches(s))
            {
                scenes.insert(id);
            }
        }
        let Some(world) = &project.world else {
            return Ok(scenes);
        };
        let templates: HashMap<_, _> = world.templates.iter().map(|t| (t.id.as_str(), t)).collect();
        for entry in &world.entries {
            if !entry.links.iter().any(|link| link.kind == Target::Scene) {
                continue;
            }
            let template = templates.get(entry.template_id.as_str()).ok_or(Corrupt)?;
            let found = [
                &entry.name,
                &entry.aliases,
                &entry.tags,
                &entry.description,
                &entry.id,
                &template.name,
            ]
            .into_iter()
            .any(|s| self.matches(s))
                || entry.links.iter().any(|edge| self.matches(&edge.label))
                || template.fields.iter().any(|field| {
                    let Some(value) = entry.values.get(&field.id) else {
                        return false;
                    };
                    self.matches(&field.name)
                        || match value {
                            FieldValue::Text(v) if field.kind == FieldKind::List => field
                                .options
                                .iter()
                                .flatten()
                                .any(|option| option.id == *v && self.matches(&option.name)),
                            FieldValue::Text(v) => self.matches(v),
                            FieldValue::Number(v) => self.matches(&v.to_string()),
                            FieldValue::Switch(v) => self.matches(if *v { on } else { off }),
                        }
                });
            if found {
                scenes.extend(
                    entry
                        .links
                        .iter()
                        .filter(|e| e.kind == Target::Scene)
                        .map(|e| e.target.as_str()),
                );
            }
        }
        Ok(scenes)
    }
}

impl Store {
    pub(crate) fn script_structure_search(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            query,
            on,
            off,
        } = parse(payload)?;
        if query.is_empty()
            || query.len() > super::super::paged::SCENE
            || on.len() > 128
            || off.len() > 128
        {
            return Err(Invalid("Invalid structure filter"));
        }
        let (_, directory, project) = self.read_script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let needle = Needle::new(&query);
        let linked = needle.linked(&project, &on, &off)?;
        let mut index = self.1.text.borrow_mut();
        index.prepare(self, manifest, &id, revision, None)?;
        let mut ids = Vec::new();
        for key in manifest.keys() {
            let [scene] = index.groups.get(key).ok_or(Corrupt)?.scenes.as_slice() else {
                return Err(Corrupt);
            };
            // Unlike a public reading copy, Structure includes omitted scenes.
            if linked.contains(scene.id.as_str())
                || scene.blocks.iter().any(|block| needle.paragraph(block))
            {
                ids.push(&scene.id);
            }
        }
        Ok(json!({"id":id,"revision":revision,"total":directory.count(),"ids":ids}))
    }
}
