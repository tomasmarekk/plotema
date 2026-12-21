//! The character table only needs profiles, portrait descriptors, storyline
//! labels and production totals. Keep the manuscript on the server.
use super::{metadata::MetadataChange, roster};
use crate::{
    Caller,
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{Kind, MAX_BYTES, MAX_LINES, Project, Voice, valid_id},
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
    #[serde(default)]
    breakdown: bool,
    #[serde(default)]
    matching: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Scope {
    id: String,
    revision: i64,
    story: String,
    #[serde(default, rename = "includeOmitted")]
    include_omitted: bool,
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

fn word_count(text: &str) -> usize {
    text.unicode_words().count()
}

impl Store {
    // The full editor can contain unsaved dialogue. Only the spoken text is
    // needed for word segmentation. Group it by role without sending profiles.
    pub(crate) fn cast_words(&self, payload: Value) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields)]
        struct Draft {
            id: String,
            groups: Vec<Vec<String>>,
        }
        let Draft { id, groups } = parse(payload)?;
        valid_id(&id)?;
        if groups.len() > MAX_LINES
            || groups.iter().map(Vec::len).sum::<usize>() > MAX_LINES
            || groups.iter().flatten().map(String::len).sum::<usize>() > MAX_BYTES
        {
            return Err(Invalid("Cast dialogue exceeds the full editor limits"));
        }
        let counts = groups
            .iter()
            .map(|lines| lines.iter().map(|s| word_count(s)).sum::<usize>())
            .collect::<Vec<_>>();
        Ok(json!(counts))
    }

    pub(crate) fn script_cast_table(&self, payload: Value) -> Result<Value> {
        let Read {
            id,
            revision,
            offset,
            breakdown,
            matching,
        } = parse(payload)?;
        if breakdown && matching {
            return Err(Invalid("Select a single cast view"));
        }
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
            let row = if breakdown {
                json!({"id":person.id,"name":person.name,"actor":person.profile.as_ref().and_then(|p|p.actor.as_deref()).unwrap_or_default()})
            } else if matching {
                // Inserting a script needs identity and aliases, not production
                // notes, actor details or the rest of the character bible.
                json!({"id":person.id,"name":person.name,"color":person.color,"description":"",
                    "profile":{"aliases":person.profile.as_ref().and_then(|p|p.aliases.as_deref()).unwrap_or_default(),
                        "portrait":roster::portrait(person).unwrap_or_default()}})
            } else {
                serde_json::to_value(person).map_err(|_| Corrupt)?
            };
            bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > 1024 * 1024 {
                break;
            }
            rows.push(row);
        }
        let mut page = json!({"id":id, "revision":revision, "offset":offset,
            "total":project.characters.len(), "rows":rows});
        if offset == 0 && !breakdown {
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
            if matching {
                return Ok(page);
            }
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
            include_omitted,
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
            if (scene.omitted && !include_omitted)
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
                row.words += word_count(&block.text);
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
