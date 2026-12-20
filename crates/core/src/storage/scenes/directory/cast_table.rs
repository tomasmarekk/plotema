//! The character table only needs profiles, portrait descriptors, storyline
//! labels and production totals. Keep the manuscript on the server.
use super::{Manifest, metadata::MetadataChange, paged, reading::decode_header, roster};
use crate::{
    Caller,
    Error::{Corrupt, NotFound},
    Result, Store,
    model::{Kind, Project, Voice},
    parse,
    storage::decode,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};
use unicode_segmentation::UnicodeSegmentation;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    id: String,
    revision: i64,
    offset: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scope {
    id: String,
    revision: i64,
    story: String,
}

#[derive(Default, Serialize)]
struct Counts {
    scenes: usize,
    lines: usize,
    words: usize,
    pending: usize,
    recorded: usize,
    pickup: usize,
}

impl Store {
    // A workbook may cross either storage transition. An old paged
    // revision no longer owns the directory, but its manifest is immutable.
    pub(crate) fn cast_snapshot(&self, id: &str, revision: Option<i64>) -> Result<Project> {
        let (rev, blob) = self.revision_bytes(id, revision, true)?;
        if !paged::is_paged(&blob) {
            return self.snapshot(id, Some(rev), true);
        }
        let manifest = Manifest::open(&self.0, id, &blob)?
            .filter(|m| m.paged)
            .ok_or(Corrupt)?;
        decode_header(id, rev, &manifest)
    }

    pub(crate) fn script_cast_table(&self, payload: Value) -> Result<Value> {
        let Read {
            id,
            revision,
            offset,
        } = parse(payload)?;
        let (_, _, project) = self.read_script_metadata(&id, revision)?;
        let mut bytes = 0;
        let mut rows = Vec::new();
        for person in project
            .characters
            .get(offset..)
            .ok_or(NotFound)?
            .iter()
            .take(512)
        {
            bytes += serde_json::to_vec(person).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > 1024 * 1024 {
                break;
            }
            rows.push(person);
        }
        let mut page = json!({"id":id, "revision":revision, "offset":offset,
            "total":project.characters.len(), "rows":rows});
        if offset == 0 {
            let portraits: HashSet<_> = project
                .characters
                .iter()
                .filter_map(roster::portrait)
                .collect();
            page["assets"] = project
                .assets
                .iter()
                .flatten()
                .filter(|a| portraits.contains(a.id.as_str()))
                .map(roster::brief)
                .collect();
            page["storylines"] = project
                .storylines
                .iter()
                .flatten()
                .map(|s| json!({"id":s.id,"title":s.title}))
                .collect();
        }
        Ok(page)
    }

    // Only scan when a saved view, filter or sort needs these measures.
    // Count silent cast and listeners once per scene, even with multiple beats.
    pub(crate) fn script_cast_counts(&self, payload: Value) -> Result<Value> {
        let Scope {
            id,
            revision,
            story,
        } = parse(payload)?;
        let source = self.script_wording_source(&id, revision)?;
        let mut beats = HashSet::new();
        if !story.is_empty() {
            let track = source
                .header
                .storylines
                .iter()
                .flatten()
                .find(|s| s.id == story)
                .ok_or(NotFound)?;
            beats.extend(track.beats.iter().filter_map(|b| b.scene_id.as_deref()));
        }
        let mut totals: HashMap<&str, Counts> = HashMap::new();
        let people: HashSet<_> = source
            .header
            .characters
            .iter()
            .map(|c| c.id.as_str())
            .collect();
        source.visit(|scene, _| {
            if scene.omitted
                || (!story.is_empty()
                    && !beats.contains(scene.id.as_str())
                    && !scene.storyline_ids.iter().flatten().any(|id| id == &story))
            {
                return Ok(());
            }
            let mut present: HashSet<&str> = scene
                .cast_ids
                .iter()
                .flatten()
                .map(String::as_str)
                .collect();
            for block in scene.blocks.iter().filter(|b| b.kind == Kind::Dialogue) {
                if let Some(listener) = block.meta.as_ref().and_then(|m| m.listener.as_deref())
                    && !listener.is_empty()
                {
                    present.insert(listener);
                }
                if block.speaker.is_empty() {
                    continue;
                }
                let person = *people.get(block.speaker.as_str()).ok_or(Corrupt)?;
                present.insert(person);
                let row = totals.entry(person).or_default();
                row.lines += 1;
                row.words += block.text.unicode_words().count();
                match block
                    .meta
                    .as_ref()
                    .and_then(|m| m.voice)
                    .unwrap_or(Voice::Pending)
                {
                    Voice::Pending => row.pending += 1,
                    Voice::Recorded => row.recorded += 1,
                    Voice::Pickup => row.pickup += 1,
                }
            }
            for id in present {
                totals
                    .entry(*people.get(id).ok_or(Corrupt)?)
                    .or_default()
                    .scenes += 1;
            }
            Ok(())
        })?;
        Ok(json!(totals))
    }

    pub(crate) fn edit_script_cast(
        &self,
        id: &str,
        revision: i64,
        caller: Caller<'_>,
        edit: impl FnOnce(&mut Project) -> Result<()>,
    ) -> Result<Value> {
        let (head, directory, previous, data) = self.script_metadata(id, revision)?;
        let mut next = decode(id, revision, &data)?;
        edit(&mut next)?;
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
