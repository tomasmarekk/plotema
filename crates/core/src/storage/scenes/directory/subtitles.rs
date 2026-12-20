//! Export the saved script or a playback trace without sending its scenes
//! to the client. Summary and download both check the same project revision.
use super::{Directory, PAGE};
use crate::{
    Error::{Conflict, Corrupt, Invalid},
    Result, Store,
    model::{Kind, MAX_LINES, PAGED_LINES, Scene, Status, valid_id},
    parse,
    storage::scenes::paged,
    timing::{SubtitleCursor, SubtitleOptions, blank},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{borrow::Cow, collections::HashMap};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    scope: Scope,
    output: Option<SubtitleOptions>,
    cursor: Option<SubtitleCursor>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
enum Scope {
    All,
    Range {
        from: String,
        to: String,
    },
    Path {
        #[serde(rename = "sceneIds")]
        scene_ids: Vec<String>,
    },
}

#[derive(Serialize)]
struct Language {
    tag: String,
    translated: usize,
    unapproved: usize,
}

#[derive(Default)]
struct Readiness {
    spoken: usize,
    estimated: usize,
    languages: HashMap<String, Language>,
}

impl Readiness {
    fn include(&mut self, scene: &Scene, visits: usize) -> Result<()> {
        for block in &scene.blocks {
            if block.timing.as_ref().and_then(|t| t.duration_ms).is_none() {
                self.estimated += visits;
            }
            if block.kind != Kind::Dialogue {
                continue;
            }
            let spoken = !blank(&block.text);
            if spoken {
                self.spoken += visits;
            }
            if let Some(tracks) = block.meta.as_ref().and_then(|m| m.translations.as_ref()) {
                for (tag, value) in tracks {
                    let language = self
                        .languages
                        .entry(tag.to_ascii_lowercase())
                        .or_insert_with(|| Language {
                            tag: tag.clone(),
                            translated: 0,
                            unapproved: 0,
                        });
                    if spoken && !blank(&value.text) {
                        language.translated += visits;
                        if value.status != Status::Final {
                            language.unapproved += visits;
                        }
                    }
                }
                if self.languages.len() > 4096 {
                    return Err(Invalid(
                        "Select a smaller range with at most 4,096 subtitle languages",
                    ));
                }
            }
        }
        Ok(())
    }
}

impl Store {
    pub(crate) fn script_subtitles(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            scope,
            output,
            cursor,
        } = parse(payload)?;
        if cursor.is_some() && output.is_none() {
            return Err(Invalid("A subtitle cursor requires an export format"));
        }
        valid_id(&id)?;
        let (head, blob) = self.revision_bytes(&id, None, true)?;
        if head != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            return Err(Invalid("Expected a paged script"));
        }
        let directory = self.read_directory(&id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let mut rows = Vec::with_capacity(directory.count());
        for page in 0..directory.count().div_ceil(PAGE) {
            for entry in directory.page(&self.0, &id, page)? {
                if entry.group != rows.len() || entry.member != 0 {
                    return Err(Corrupt);
                }
                rows.push((entry.id, entry.omitted, entry.blocks));
            }
        }
        let positions: HashMap<_, _> = rows
            .iter()
            .enumerate()
            .map(|(i, row)| (row.0.as_str(), i))
            .collect();
        if positions.len() != directory.count() {
            return Err(Corrupt);
        }
        let locate = |scene: &str| {
            positions
                .get(scene)
                .copied()
                .ok_or(Invalid("Unknown subtitle scene"))
        };
        let order: Vec<_> = match scope {
            Scope::All => (0..rows.len()).collect(),
            Scope::Range { from, to } => {
                let (start, end) = (locate(&from)?, locate(&to)?);
                if start > end {
                    return Err(Invalid("Choose the first scene before the last scene"));
                }
                (start..=end).collect()
            }
            Scope::Path { scene_ids } => {
                // Playback supports 100,000 choices plus its opening scene.
                if !(1..=MAX_LINES + 1).contains(&scene_ids.len()) {
                    return Err(Invalid("Select between 1 and 100,001 scene occurrences"));
                }
                scene_ids.iter().map(|s| locate(s)).collect::<Result<_>>()?
            }
        };
        // Omitted scenes add neither words nor elapsed time. Count the blocks
        // on every visit before decoding any dialogue or running the clock.
        let mut total = 0usize;
        let mut ids = Vec::with_capacity(order.len());
        for i in order {
            let (key, omitted, blocks) = &rows[i];
            if !omitted {
                total = total.saturating_add(*blocks);
                if total > PAGED_LINES {
                    return Err(Invalid("Subtitle sequence exceeds 400,000 blocks"));
                }
                ids.push(key.as_str());
            }
        }
        let load = |key: &str| -> Result<Scene> {
            let i = locate(key)?;
            let scene = self.read_member_at(&id, manifest, i, 0)?;
            if scene.id != key || scene.omitted || scene.blocks.len() != rows[i].2 {
                return Err(Corrupt);
            }
            Ok(scene)
        };
        if let Some(options) = output {
            let project = self.read_header(&id, revision, &directory)?;
            return options
                .render(&project, &ids, Some(cursor.unwrap_or_default()), |key| {
                    load(key).map(Cow::Owned)
                })
                .map(|part| json!(part));
        }

        let mut counts = HashMap::new();
        for &key in &ids {
            *counts.entry(key).or_insert(0) += 1;
        }
        let mut stats = Readiness::default();
        for &key in &ids {
            if let Some(visits) = counts.remove(key) {
                stats.include(&load(key)?, visits)?;
            }
        }
        let mut languages: Vec<_> = stats.languages.into_values().collect();
        languages.sort_unstable_by(|a, b| a.tag.cmp(&b.tag));
        Ok(
            json!({"scenes":ids.len(), "spoken":stats.spoken, "estimated":stats.estimated, "languages":languages}),
        )
    }
}
