//! Both continuity desks read one saved script revision. Only names, exits
//! and paragraphs with editorial anchors travel to the browser. Evidence
//! always runs against the original choices, guards and manuscript order.
use super::{Directory, PAGE_BYTES, paged, world::patch};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    facts::Fact,
    graph::{continuity, knowledge, world_continuity},
    model::{Block, Project},
    parse,
    world_tracks::{self, Track},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::HashSet;
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Changes {
    facts: Vec<Fact>,
    remove_facts: Vec<String>,
    #[serde(deserialize_with = "world_tracks::read")]
    tracks: Option<Vec<Track>>,
    remove_tracks: Vec<String>,
}

impl Changes {
    pub(super) fn apply(self, p: &mut Project) -> Result<()> {
        if !self.facts.is_empty() || !self.remove_facts.is_empty() {
            patch(
                p.facts.get_or_insert_default(),
                self.facts,
                &self.remove_facts,
                |f| &f.id,
            )?;
        }
        let tracks = self.tracks.ok_or(Invalid("Expected continuity edits"))?;
        if !tracks.is_empty() || !self.remove_tracks.is_empty() {
            patch(
                p.world_tracks.get_or_insert_default(),
                tracks,
                &self.remove_tracks,
                |t| &t.id,
            )?;
        }
        Ok(())
    }
}

pub(super) fn catalog(p: &Project) -> Value {
    let cast: Vec<_> = p
        .characters
        .iter()
        .map(|c| {
            let profile = c.profile.as_ref().map(|v| {
                json!({
                    "role": v.role, "aliases": v.aliases, "portrait": v.portrait
                })
            });
            json!({"id": c.id, "name": c.name, "color": c.color, "profile": profile})
        })
        .collect();
    let locations: Vec<_> = p
        .locations
        .iter()
        .flatten()
        .map(|l| json!({"id":l.id, "name":l.name}))
        .collect();
    json!({
        "startSceneId": p.start_scene_id,
        "facts": p.facts.as_deref().unwrap_or_default(),
        "worldTracks": p.world_tracks.as_deref().unwrap_or_default(),
        "characters": cast, "locations":locations
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Check {
    id: String,
    revision: i64,
    kind: String,
    query: Value,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Lines {
    id: String,
    revision: i64,
    scene: Option<String>,
    query: String,
    cursor: Option<[usize; 2]>,
}

// Keep original paragraph numbers, including unmarked paragraphs between events.
fn line(b: &Block, index: usize, preview: bool) -> Value {
    let text = if preview && b.text.len() > 512 {
        match b.text.char_indices().nth(512) {
            Some((end, _)) => format!("{}…", &b.text[..end]),
            None => b.text.clone(),
        }
    } else {
        b.text.clone()
    };
    json!({"id":b.id,"kind":b.kind,"speaker":b.speaker,"text":text,"lineIndex":index,
        "meta":{"listener":b.meta.as_ref().and_then(|m| m.listener.as_deref())}})
}

pub(super) fn fold(value: &str) -> String {
    let mut latin = false;
    value
        .trim()
        .to_lowercase()
        .nfd()
        .filter(|c| {
            if is_combining_mark(*c) {
                return !latin;
            }
            latin = c.is_ascii_lowercase();
            true
        })
        .nfc()
        .collect()
}

pub(super) fn anchors(project: &Project) -> impl Iterator<Item = &str> {
    project
        .facts
        .iter()
        .flatten()
        .flat_map(|f| f.events.iter().filter_map(|e| e.block_id.as_deref()))
        .filter(|id| !id.is_empty())
        .chain(
            project
                .world_tracks
                .iter()
                .flatten()
                .flat_map(|t| t.events.iter().filter_map(|e| e.block_id.as_deref())),
        )
}

impl Store {
    pub(super) fn continuity_rows(
        &self,
        id: &str,
        directory: &Directory,
        offset: usize,
        project: &Project,
        focus: Option<&str>,
    ) -> Result<Vec<Value>> {
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let wanted: HashSet<_> = anchors(project).chain(focus).collect();
        let mut rows = Vec::new();
        let mut bytes = 0;
        for pos in offset..directory.count().min(offset + 256) {
            let s = self.read_member_at(id, manifest, pos, 0)?;
            let blocks: Vec<_> = s
                .blocks
                .iter()
                .enumerate()
                .filter(|(_, b)| wanted.contains(b.id.as_str()))
                .map(|(i, b)| line(b, i, true))
                .collect();
            let choices: Vec<_> = s
                .choices
                .iter()
                .map(|c| json!({"id":c.id,"target":c.target,"label":c.label}))
                .collect();
            let row = json!({"id":s.id,"title":s.title,"heading":s.heading,"section":s.section,
                "productionNumber":s.production_number,"omitted":s.omitted,
                "blocks":blocks,"choices":choices});
            bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > PAGE_BYTES {
                break;
            }
            rows.push(row);
        }
        Ok(rows)
    }

    pub(crate) fn script_continuity_check(&self, payload: Value) -> Result<Value> {
        let Check {
            id,
            revision,
            kind,
            query,
        } = parse(payload)?;
        let source = || -> Result<Project> {
            let (head, _, _) = self.read_script_metadata(&id, revision)?;
            Ok(paged::verify(&self.0, &id, revision, &head.blob, |_| Ok(()))?.project)
        };
        let resolve = |changes: Changes| {
            let mut project = source()?;
            changes.apply(&mut project)?;
            project.validate_paged()?;
            Ok(project)
        };
        match kind.as_str() {
            "continuity" => continuity::preview(parse(query)?, source()?),
            "knowledge" => knowledge::check(parse(query)?, resolve),
            "knowledgeAt" => knowledge::at(parse(query)?, resolve),
            "worldContinuity" => world_continuity::check(parse(query)?, resolve),
            "worldContinuityAt" => world_continuity::at(parse(query)?, resolve),
            _ => Err(Invalid("Unknown continuity check")),
        }
    }

    // Search complete paragraphs on demand. The continuation points to the
    // first unread paragraph, not a result number that would require rescans.
    pub(crate) fn script_continuity_lines(&self, payload: Value) -> Result<Value> {
        let Lines {
            id,
            revision,
            scene,
            query,
            cursor,
        } = parse(payload)?;
        if query.chars().count() > 512 {
            return Err(Invalid("Paragraph query too long"));
        }
        let (_, directory, p) = self.read_script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let (first, end) = if let Some(key) = scene {
            let i = self.with_scene_positions(&directory, &id, |index| {
                index
                    .get(key.as_str())
                    .copied()
                    .ok_or(Invalid("Unknown scene"))
            })?;
            (i, i + 1)
        } else {
            (0, directory.count())
        };
        let [start, index] = cursor.unwrap_or([first, 0]);
        if !(first..end).contains(&start) {
            return Err(Invalid("Invalid scene cursor"));
        }
        let term = fold(&query);
        let speakers: HashSet<_> = p
            .characters
            .iter()
            .filter(|c| !term.is_empty() && fold(&c.name).contains(&term))
            .map(|c| c.id.as_str())
            .collect();
        let mut rows = Vec::new();
        let mut bytes = 0;
        let mut next = None;
        'pages: for pos in start..end {
            if pos - start >= 128 {
                next = Some([pos, 0]);
                break;
            }
            let s = self.read_member_at(&id, manifest, pos, 0)?;
            let skip = if pos == start { index } else { 0 };
            if skip > 0 && skip >= s.blocks.len() {
                return Err(Invalid("Invalid paragraph cursor"));
            }
            for (i, b) in s.blocks.iter().enumerate().skip(skip) {
                if !term.is_empty()
                    && !speakers.contains(b.speaker.as_str())
                    && !fold(&b.text).contains(&term)
                    && !fold(&b.id).contains(&term)
                    && format!("{:02}", i + 1) != term
                {
                    continue;
                }
                let row = json!({"scene":s.id, "block":line(b,i,false)});
                bytes += serde_json::to_vec(&row).map_err(|_| Corrupt)?.len();
                if !rows.is_empty() && (rows.len() >= 64 || bytes > PAGE_BYTES) {
                    next = Some([pos, i]);
                    break 'pages;
                }
                rows.push(row);
            }
        }
        Ok(json!({"id":id,"revision":revision,"rows":rows,"next":next}))
    }
}
