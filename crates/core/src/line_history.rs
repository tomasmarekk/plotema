//! Sparse, revision-scoped history of blocks and choices. Snapshots remain
//! authoritative for both display and restoration. Only changed identities,
//! change categories and affected locale keys are indexed here.
mod changes;

use crate::{
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    emphasis::Emphasis,
    merge::approvals,
    model::{Choice, Kind, MAX_BYTES, Project, Scene, Status, Translation, check_id, check_locale},
    parse,
};
use changes::{REMOVED, delta, index, labels, moves};
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashSet};

const PAGE: usize = 24;
const MAX_SCANNED_LINES: usize = 150_000;

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS line_history_events (
            id TEXT NOT NULL, line_id TEXT NOT NULL, revision INTEGER NOT NULL,
            flags INTEGER NOT NULL, locales TEXT,
            PRIMARY KEY(id,line_id,revision),
            FOREIGN KEY(id,revision) REFERENCES revisions(id,revision)
        ) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS line_history_ranges (
            id TEXT NOT NULL, first_revision INTEGER NOT NULL, last_revision INTEGER NOT NULL,
            PRIMARY KEY(id,first_revision),
            FOREIGN KEY(id,first_revision) REFERENCES revisions(id,revision),
            FOREIGN KEY(id,last_revision) REFERENCES revisions(id,revision)
        ) WITHOUT ROWID;",
    )?;
    Ok(())
}

pub(crate) fn record_added_scene(tx: &Connection, id: &str, scene: &Scene) -> Result<()> {
    let mut insert = tx.prepare_cached(
        "INSERT INTO line_history_events (id,line_id,revision,flags,locales)
         VALUES (?1,?2,1,?3,?4)",
    )?;
    for (line_id, line) in changes::additions(scene) {
        let (flags, locales) = delta(None, Some(&line), false)?;
        let keys = (!locales.is_empty())
            .then(|| serde_json::to_string(&locales))
            .transpose()
            .map_err(|_| Corrupt)?;
        insert.execute(params![id, line_id, flags, keys])?;
    }
    Ok(())
}

// Used only alongside a metadata-only revision. The per-line comparison
// includes the resolved names even when the speaker and listener IDs stay put.
pub(super) fn renamed<'a>(
    tx: &Connection,
    project: &Project,
    lines: impl Iterator<Item = &'a str>,
) -> Result<()> {
    record_category(tx, project, lines, changes::CONTEXT)
}

// The scene's issued number, omission and page break belong to every
// paragraph and choice, even though no source text needs to be rewritten.
pub(super) fn production(tx: &Connection, project: &Project, lines: &[String]) -> Result<()> {
    record_category(
        tx,
        project,
        lines.iter().map(String::as_str),
        changes::PRODUCTION,
    )
}

fn record_category<'a>(
    tx: &Connection,
    project: &Project,
    lines: impl Iterator<Item = &'a str>,
    category: i64,
) -> Result<()> {
    let mut insert = tx.prepare_cached(
        "INSERT INTO line_history_events (id,line_id,revision,flags,locales)
         VALUES (?1,?2,?3,?4,NULL)",
    )?;
    for key in lines {
        insert.execute(params![project.id, key, project.revision, category])?;
    }
    Ok(())
}

pub(super) fn record(tx: &Connection, project: &Project, previous: Option<&Project>) -> Result<()> {
    if previous.map_or(project.revision != 1, |p| {
        p.id != project.id || p.revision.checked_add(1) != Some(project.revision)
    }) {
        return Err(Corrupt);
    }
    let old = previous.map(index).unwrap_or_default();
    let new = index(project);
    let moved = moves(project, &old);
    let mut insert = tx.prepare_cached(
        "INSERT INTO line_history_events (id,line_id,revision,flags,locales)
         VALUES (?1,?2,?3,?4,?5)",
    )?;
    for &line_id in new
        .keys()
        .chain(old.keys().filter(|id| !new.contains_key(**id)))
    {
        let (flags, locales) = delta(old.get(line_id), new.get(line_id), moved.contains(line_id))?;
        write_event(&mut insert, project, line_id, flags, &locales)?;
    }
    // A project may have been opened in an older version between two saves.
    // Keep distinct runs of indexed revisions instead of assuming no gaps.
    if tx.execute(
        "UPDATE line_history_ranges SET last_revision=?2 WHERE id=?1 AND last_revision=?2-1",
        params![project.id, project.revision],
    )? == 0
    {
        tx.execute(
            "INSERT INTO line_history_ranges (id,first_revision,last_revision) VALUES (?1,?2,?2)",
            params![project.id, project.revision],
        )?;
    }
    Ok(())
}

fn write_event(
    insert: &mut rusqlite::Statement<'_>,
    project: &Project,
    line_id: &str,
    flags: i64,
    locales: &[&str],
) -> Result<()> {
    if flags != 0 {
        let keys = (!locales.is_empty())
            .then(|| serde_json::to_string(locales))
            .transpose()
            .map_err(|_| Corrupt)?;
        insert.execute(params![project.id, line_id, project.revision, flags, keys])?;
    }
    Ok(())
}

// Compare only one pair of complete scenes at a time. The destination map
// follows stable line IDs even if a scene split moved them across scenes.
// Unclaimed IDs at the end are additions to the restored revision.
pub(crate) fn record_restored_scenes(
    tx: &Connection,
    before: &Project,
    after: &Project,
    old: impl Iterator<Item = Result<Scene>>,
    mut destinations: std::collections::HashMap<&str, usize>,
    mut load: impl FnMut(usize) -> Result<Scene>,
) -> Result<()> {
    let mut insert=tx.prepare_cached("INSERT INTO line_history_events (id,line_id,revision,flags,locales) VALUES (?1,?2,?3,?4,?5)")?;
    for scene in old {
        let scene = scene?;
        let previous = changes::collect(&before.characters, std::slice::from_ref(&scene), None);
        let mut groups = BTreeMap::<usize, Vec<&str>>::new();
        for (&id, line) in &previous {
            if let Some(pos) = destinations.remove(id) {
                groups.entry(pos).or_default().push(id);
            } else {
                let (flags, locales) = delta(Some(line), None, false)?;
                write_event(&mut insert, after, id, flags, &locales)?;
            }
        }
        for (pos, ids) in groups {
            let scene = load(pos)?;
            let scenes = std::slice::from_ref(&scene);
            let next = changes::collect(&after.characters, scenes, None);
            let moved = changes::scene_moves(scenes, &previous);
            for id in ids {
                let (flags, locales) = delta(
                    previous.get(id),
                    Some(next.get(id).ok_or(Corrupt)?),
                    moved.contains(id),
                )?;
                write_event(&mut insert, after, id, flags, &locales)?;
            }
        }
    }
    for pos in destinations
        .values()
        .copied()
        .collect::<std::collections::BTreeSet<_>>()
    {
        let scene = load(pos)?;
        for (id, line) in changes::additions(&scene) {
            if destinations.remove(id).is_some() {
                let (flags, locales) = delta(None, Some(&line), false)?;
                write_event(&mut insert, after, id, flags, &locales)?;
            }
        }
    }
    if !destinations.is_empty() {
        return Err(Corrupt);
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    id: String,
    line_id: String,
    revision: i64,
    before: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Restore {
    id: String,
    revision: i64,
    line_id: String,
    from_revision: i64,
    locale: Option<String>,
}

fn validate(id: &str, line_id: &str, revision: i64) -> Result<()> {
    check_id(&mut HashSet::new(), id)?;
    check_id(&mut HashSet::new(), line_id)?;
    if revision < 1 {
        return Err(Invalid("A saved revision is required"));
    }
    Ok(())
}

fn count(project: &Project) -> usize {
    project
        .scenes
        .iter()
        .map(|s| s.blocks.len() + s.choices.len())
        .sum()
}

impl Store {
    // Paragraph inspection compares one stored scene at a time. The caller
    // needs speaker labels and the linked clip name, never the media library.
    pub(super) fn script_line_snapshot(&self, payload: Value) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase", deny_unknown_fields)]
        struct Request {
            id: String,
            line_id: String,
            revision: i64,
        }
        let Request {
            id,
            line_id,
            revision,
        } = parse(payload)?;
        validate(&id, &line_id, revision)?;
        let mut reader = crate::storage::scenes::LineReader::new(self, &id, &line_id);
        let Some(context) = reader.find(revision)? else {
            return Ok(json!({"scenes":[],"characters":[]}));
        };
        let scene = context.scene;
        let mut speakers = HashSet::new();
        for b in &scene.blocks {
            speakers.insert(b.speaker.as_str());
            speakers.extend(b.meta.as_ref().and_then(|m| m.listener.as_deref()));
        }
        let cast: Vec<_> = context
            .characters
            .iter()
            .filter(|c| speakers.contains(c.id.as_str()))
            .map(|c| json!({"id":c.id,"name":c.name}))
            .collect();
        let clips: HashSet<_> = scene
            .blocks
            .iter()
            .filter(|b| b.id == line_id)
            .flat_map(|b| b.audio_ids())
            .collect();
        let assets: Vec<_> = context
            .assets
            .iter()
            .flatten()
            .filter(|a| clips.contains(a.id.as_str()))
            .map(|a| json!({"id":a.id,"name":a.name}))
            .collect();
        let snapshot =
            json!({"scenes":[scene],"characters":cast,"assets":assets,"lineFields":context.fields});
        if serde_json::to_vec(&snapshot).map_err(|_| Corrupt)?.len() > MAX_BYTES {
            return Err(Invalid("Paragraph context exceeds 8 MiB"));
        }
        Ok(snapshot)
    }

    pub(super) fn line_history(&self, payload: Value) -> Result<Value> {
        let Query {
            id,
            line_id,
            revision,
            before,
        } = parse(payload)?;
        validate(&id, &line_id, revision)?;
        if before.is_some_and(|n| n < 1) {
            return Err(Invalid("Invalid line history cursor"));
        }
        let active: bool = self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM projects p JOIN revisions r USING (id)
                WHERE p.id=?1 AND p.archived=0 AND p.revision>=?2 AND r.revision=?2)",
            params![id, revision],
            |r| r.get(0),
        )?;
        if !active {
            return Err(NotFound);
        }
        let mut range = self.0.prepare_cached(
            "SELECT first_revision,last_revision FROM line_history_ranges
            WHERE id=?1 AND first_revision<=?2 ORDER BY first_revision DESC LIMIT 1",
        )?;
        let mut event = self.0.prepare_cached(
            "SELECT revision,flags,locales FROM line_history_events
             WHERE id=?1 AND line_id=?2 AND revision BETWEEN ?3 AND ?4
             ORDER BY revision DESC LIMIT 1",
        )?;
        let mut at = before.map_or(revision, |n| revision.min(n - 1));
        let mut entries = Vec::new();
        let mut decoded = 0;
        let mut output_size = 0;
        let mut examined = 0;
        let mut legacy: Option<Project> = None;
        let mut reader = crate::storage::scenes::LineReader::new(self, &id, &line_id);
        while at > 0 {
            let covered: Option<(i64, i64)> = range
                .query_row(params![id, at], |r| Ok((r.get(0)?, r.get(1)?)))
                .optional()?;
            let indexed = if let Some((first, last)) = covered.filter(|&(_, last)| last >= at) {
                if first < 1 || first > last {
                    return Err(Corrupt);
                }
                let row: Option<(i64, i64, Option<String>)> = event
                    .query_row(params![id, line_id, first, at], |r| {
                        Ok((r.get(0)?, r.get(1)?, r.get(2)?))
                    })
                    .optional()?;
                let Some((found, flags, locales)) = row else {
                    at = first - 1;
                    continue;
                };
                at = found;
                Some((flags, locales))
            } else {
                None
            };
            if examined >= PAGE || decoded >= MAX_SCANNED_LINES {
                break;
            }
            examined += 1;
            let mut item = json!({"revision":at});
            if let Some((flags, locales)) = indexed {
                item["changes"] = json!(labels(flags)?);
                let keys: Vec<String> = serde_json::from_str(locales.as_deref().unwrap_or("[]"))
                    .map_err(|_| Corrupt)?;
                item["locales"] = json!(keys);
                if flags != REMOVED {
                    item["line"] = if let Some(p) = legacy.take().filter(|p| p.revision == at) {
                        decoded += count(&p);
                        changes::projection(&p.characters, &p.scenes, &line_id)?
                    } else {
                        let context = reader.read(at)?;
                        decoded += context.examined;
                        changes::projection(
                            &context.characters,
                            std::slice::from_ref(&context.scene),
                            &line_id,
                        )?
                    };
                }
            } else {
                // Older revisions have no events. Walk only a bounded window
                // of adjacent pairs, reusing the previous snapshot on each step.
                let current = match legacy.take().filter(|p| p.revision == at) {
                    Some(p) => p,
                    None => self.snapshot(&id, Some(at), true)?,
                };
                decoded += count(&current);
                if at > 1 {
                    legacy = Some(self.snapshot(&id, Some(at - 1), true)?);
                }
                let old = legacy.as_ref().map(index).unwrap_or_default();
                let new = index(&current);
                let line = new.get(line_id.as_str());
                let (flags, keys) = delta(
                    old.get(line_id.as_str()),
                    line,
                    moves(&current, &old).contains(line_id.as_str()),
                )?;
                if flags == 0 {
                    at -= 1;
                    continue;
                }
                item["changes"] = json!(labels(flags)?);
                item["locales"] = json!(keys);
                if let Some(l) = line {
                    item["line"] = l.projection();
                }
            }
            output_size += serde_json::to_vec(&item).map_err(|_| Corrupt)?.len();
            if !entries.is_empty() && output_size > MAX_BYTES {
                break;
            }
            entries.push(item);
            at -= 1;
        }
        let mut result = json!({});
        result["entries"] = Value::Array(entries);
        if at > 0 {
            result["nextBefore"] = json!(at.checked_add(1).ok_or(Corrupt)?);
        }
        Ok(result)
    }

    pub(super) fn restore_text(&self, payload: Value) -> Result<(Project, i64)> {
        let Restore {
            id,
            revision,
            line_id,
            from_revision,
            locale,
        } = parse(payload)?;
        validate(&id, &line_id, revision)?;
        let mut current = self.snapshot(&id, None, true)?;
        if current.revision != revision {
            return Err(Conflict);
        }
        if from_revision < 1 || from_revision >= revision {
            return Err(Invalid("Select an earlier revision"));
        }
        let language = locale.as_deref().filter(|s| !s.is_empty());
        if let Some(tag) = language {
            check_locale(tag)?;
        }
        let past = self.read(&id, Some(from_revision))?;
        restore(&mut current.scenes, &past.scenes, &line_id, language)?;
        current.validate()?;
        Ok((current, from_revision))
    }
}

fn restore_translation(
    current: &mut Option<BTreeMap<String, Translation>>,
    past: Option<&BTreeMap<String, Translation>>,
    tag: &str,
) -> Result<()> {
    let (old_tag, translation) = past
        .and_then(|t| t.iter().find(|(k, _)| k.eq_ignore_ascii_case(tag)))
        .ok_or(Invalid("Translation missing from the selected revision"))?;
    let targets = current.get_or_insert_default();
    let key = targets
        .keys()
        .find(|k| k.eq_ignore_ascii_case(tag))
        .unwrap_or(old_tag)
        .clone();
    if targets
        .get(&key)
        .is_some_and(|t| t.text == translation.text)
    {
        return Err(Invalid("The selected wording is already current"));
    }
    targets.insert(
        key,
        Translation {
            text: translation.text.clone(),
            status: Status::Review,
        },
    );
    Ok(())
}

// Restoring a line and accepting a suggestion both edit the current script.
// In particular, invalidate the dialogue following a changed cue *now*,
// which may be different from the one in the original revision.
pub(super) fn revise_block(scene: &mut Scene, index: usize, text: String, emphasis: Vec<Emphasis>) {
    let b = &mut scene.blocks[index];
    let changed_cue = b.kind == Kind::Parenthetical && b.text.trim() != text.trim();
    b.text = text;
    b.emphasis = emphasis;
    approvals::invalidate_words(b, scene.status);
    if changed_cue
        && let Some(after) = scene.blocks.get_mut(index + 1)
        && after.kind == Kind::Dialogue
    {
        approvals::invalidate_words(after, scene.status);
    }
}

pub(super) fn revise_choice(choice: &mut Choice, label: String) {
    choice.label = label;
    review_choice_translations(choice);
}

pub(crate) fn review_choice_translations(choice: &mut Choice) {
    for target in choice.translations.iter_mut().flat_map(|t| t.values_mut()) {
        if matches!(target.status, Status::Final) {
            target.status = Status::Review;
        }
    }
}

pub(crate) fn restore(
    current: &mut [Scene],
    past: &[Scene],
    id: &str,
    locale: Option<&str>,
) -> Result<()> {
    let missing = Invalid("The line must exist in both revisions and have the same kind");
    let unchanged = Invalid("The selected wording is already current");
    for scene in current {
        if let Some(i) = scene.blocks.iter().position(|b| b.id == id) {
            let b = &mut scene.blocks[i];
            let from = past
                .iter()
                .flat_map(|s| &s.blocks)
                .find(|p| p.id == id && p.kind == b.kind)
                .ok_or(missing)?;
            if let Some(tag) = locale {
                restore_translation(
                    &mut b.meta.get_or_insert_default().translations,
                    from.meta.as_ref().and_then(|m| m.translations.as_ref()),
                    tag,
                )?;
                b.meta.get_or_insert_default().review_track(tag);
            } else {
                if b.text == from.text {
                    if b.emphasis == from.emphasis {
                        return Err(unchanged);
                    }
                    b.emphasis.clone_from(&from.emphasis);
                    return Ok(());
                }
                revise_block(scene, i, from.text.clone(), from.emphasis.clone());
            }
            return Ok(());
        }
        if let Some(choice) = scene.choices.iter_mut().find(|c| c.id == id) {
            let from = past
                .iter()
                .flat_map(|s| &s.choices)
                .find(|c| c.id == id)
                .ok_or(missing)?;
            if let Some(tag) = locale {
                return restore_translation(
                    &mut choice.translations,
                    from.translations.as_ref(),
                    tag,
                );
            }
            if choice.label == from.label {
                return Err(unchanged);
            }
            revise_choice(choice, from.label.clone());
            return Ok(());
        }
    }
    Err(missing)
}
