//! Paged access to the current script. The directory is a derived projection,
//! never a source of revisions or authorization. Positions locate a group in
//! the authenticated manifest. A scene ID must also match inside that group.
mod actor_brief;
mod arcs;
mod atlas;
mod boards;
mod breakdown;
mod cards;
mod cast_table;
mod characters;
mod choices;
mod continuity;
mod cues;
mod delivery;
mod dialogue_edit;
pub(crate) mod drafts;
mod edit;
mod events;
mod follow;
mod glossary;
mod insert;
mod library;
mod line_fields;
mod map;
mod map_scope;
mod media;
mod mentions;
mod merge_cast;
mod metadata;
mod objectives;
mod paragraph;
pub(in crate::storage) mod paragraph_links;
mod playback;
mod presence;
mod production_view;
pub(in crate::storage) use production_view::checkpoint::Cache as DialogueCheckpoint;
mod reading;
pub(crate) mod receipts;
mod recording;
mod relationships;
pub(in crate::storage) mod revisions;
mod roster;
mod screenplay_edit;
mod screenplay_setup;
mod speakers;
mod storylines;
mod structure;
mod subtitles;
mod takes;
mod test_routes;
mod text;
mod transfer;
mod translations;
mod variables;
pub(crate) mod workload;
mod world;
use super::{GROUP_LIMIT, Key, LOOKUP, Manifest, paged, read_scene};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    model::{
        MAX_BYTES, MAX_LINES, MAX_SCENES, PAGED_LINES, PAGED_SCENES, Project, Scene, Status,
        valid_id,
    },
    parse,
    storage::SceneSave,
};
pub(in crate::storage) use edit::Batch;
pub(in crate::storage) use reading::Cached;
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
pub(in crate::storage) use text::TextIndex;
use unicode_normalization::UnicodeNormalization;

const PAGE: usize = 40;
const PAGE_BYTES: usize = 1024 * 1024;
const TABLE: &str = "main.script_directory";
const TEMP: &str = "temp.read_directory";

pub(crate) fn create_table(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS script_directory (
            project_id TEXT NOT NULL REFERENCES projects(id),
            page INTEGER NOT NULL,
            binding BLOB,
            contents BLOB NOT NULL,
            PRIMARY KEY(project_id, page)
        ) WITHOUT ROWID;",
    )?;
    Ok(())
}

#[derive(Serialize, Deserialize, PartialEq)]
struct Entry {
    id: String,
    title: String,
    heading: String,
    number: Option<String>,
    status: Status,
    omitted: bool,
    blocks: usize,
    choices: usize,
    group: usize,
    member: usize,
}

impl Entry {
    fn new(scene: &Scene, group: usize, member: usize) -> Self {
        Self {
            id: scene.id.clone(),
            title: scene.title.clone(),
            // The full heading belongs to the selected scene. An arbitrarily
            // long heading must not turn a directory page into a full script.
            heading: scene.heading.chars().take(256).collect(),
            number: scene.production_number.clone(),
            status: scene.status,
            omitted: scene.omitted,
            blocks: scene.blocks.len(),
            choices: scene.choices.len(),
            group,
            member,
        }
    }
    fn summary(&self, position: usize) -> Value {
        json!({"id":self.id,"title":self.title,"heading":self.heading,"number":self.number,
        "status":self.status,"omitted":self.omitted,"blocks":self.blocks,"choices":self.choices,
        "position":position})
    }
}

#[derive(Serialize, Deserialize)]
struct Header {
    count: usize,
    pages: Vec<Key>,
}

fn binding(id: &str, manifest: &[u8], header: &[u8]) -> Key {
    Sha256::new()
        .chain_update(id.as_bytes())
        .chain_update([0])
        .chain_update(manifest)
        .chain_update(header)
        .finalize()
        .into()
}

fn upsert<'a>(db: &'a Connection, table: &str) -> Result<rusqlite::CachedStatement<'a>> {
    Ok(db.prepare_cached(&format!(
        "INSERT INTO {table}(project_id,page,binding,contents) VALUES(?1,?2,?3,?4)
         ON CONFLICT(project_id,page) DO UPDATE SET binding=excluded.binding,contents=excluded.contents
         WHERE binding IS NOT excluded.binding OR contents IS NOT excluded.contents"
    ))?)
}

fn write_page(
    put: &mut rusqlite::Statement<'_>,
    id: &str,
    page: usize,
    entries: &[Entry],
) -> Result<Key> {
    let data = serde_json::to_vec(entries).map_err(|_| Corrupt)?;
    if data.len() > PAGE_BYTES {
        return Err(Corrupt);
    }
    let key = Sha256::digest(&data).into();
    put.execute(params![id, page as i64, None::<Key>, data])?;
    Ok(key)
}

// The small header binds page hashes to a specific project and immutable
// manifest. Only pages whose contents changed need to be rewritten.
fn write(db: &Connection, table: &str, id: &str, blob: &[u8], entries: &[Entry]) -> Result<Header> {
    let mut put = upsert(db, table)?;
    let mut header = Header {
        count: entries.len(),
        pages: Vec::new(),
    };
    for (page, chunk) in entries.chunks(PAGE).enumerate() {
        header.pages.push(write_page(&mut put, id, page, chunk)?);
    }
    let data = serde_json::to_vec(&header).map_err(|_| Corrupt)?;
    put.execute(params![id, -1, binding(id, blob, &data), data])?;
    db.execute(
        &format!("DELETE FROM {table} WHERE project_id=?1 AND page>=?2"),
        params![id, header.pages.len() as i64],
    )?;
    Ok(header)
}

pub(super) fn publish(
    db: &Connection,
    project: &Project,
    manifest: &[u8],
    groups: &[usize],
) -> Result<()> {
    create_table(db)?;
    let mut entries = Vec::with_capacity(project.scenes.len());
    for (group, &count) in groups.iter().enumerate() {
        for member in 0..count {
            let scene = project.scenes.get(entries.len()).ok_or(Corrupt)?;
            entries.push(Entry::new(scene, group, member));
        }
    }
    if entries.len() != project.scenes.len() {
        return Err(Corrupt);
    }
    write(db, TABLE, &project.id, manifest, &entries)?;
    Ok(())
}

fn header(db: &Connection, table: &str, id: &str, blob: &[u8]) -> Result<Option<Header>> {
    let row: Option<(Key, Vec<u8>)> = db.query_row(
        &format!("SELECT binding,contents FROM {table} WHERE project_id=?1 AND page=-1 AND length(contents)<=?2"),
        params![id,PAGE_BYTES as i64], |r|Ok((r.get(0)?,r.get(1)?))
    ).optional()?;
    let Some((stored, data)) = row else {
        return Ok(None);
    };
    if binding(id, blob, &data) != stored {
        return Ok(None);
    }
    let h: Header = serde_json::from_slice(&data).map_err(|_| Corrupt)?;
    let max = if paged::is_paged(blob) {
        PAGED_SCENES
    } else {
        MAX_SCENES
    };
    if !(1..=max).contains(&h.count) || h.pages.len() != h.count.div_ceil(PAGE) {
        return Err(Corrupt);
    }
    Ok(Some(h))
}

pub(super) fn decode_group(bytes: &[u8]) -> Result<Vec<Scene>> {
    let group = [b"[".as_slice(), bytes, b"]"].concat();
    let scenes: Vec<Scene> = serde_json::from_slice(&group).map_err(|_| Corrupt)?;
    if !(1..=GROUP_LIMIT).contains(&scenes.len()) {
        return Err(Corrupt);
    }
    Ok(scenes)
}

pub(super) fn verify_pages(db: &Connection, project: &Project, blob: &[u8]) -> Result<()> {
    ExpectedPages::new(project).check(db, &project.id, project.revision, blob)
}

// Keep the directory projection only until the first write transaction can
// check it against the actual directory. No paragraphs are retained here.
pub(in crate::storage) struct ExpectedPages(Vec<Entry>);

impl ExpectedPages {
    pub(in crate::storage) fn new(project: &Project) -> Self {
        Self(
            project
                .scenes
                .iter()
                .enumerate()
                .map(|(i, s)| Entry::new(s, i, 0))
                .collect(),
        )
    }

    pub(in crate::storage) fn check(
        self,
        db: &Connection,
        id: &str,
        revision: i64,
        blob: &[u8],
    ) -> Result<()> {
        let directory = Directory::open(db, id, revision, blob)?;
        if directory.count() != self.0.len() {
            return Err(Corrupt);
        }
        for (page, chunk) in self.0.chunks(PAGE).enumerate() {
            if directory.page(db, id, page)? != chunk {
                return Err(Corrupt);
            }
        }
        Ok(())
    }
}

enum Directory {
    Inline(Box<Project>),
    Shared {
        table: &'static str,
        header: Header,
        manifest: Manifest,
    },
}

impl Directory {
    fn open(db: &Connection, id: &str, revision: i64, blob: &[u8]) -> Result<Self> {
        let Some(manifest) = Manifest::open(db, id, blob)? else {
            let project = super::super::decode(id, revision, &super::inflate(blob, MAX_BYTES)?)?;
            project.validate().map_err(|_| Corrupt)?;
            return Ok(Self::Inline(Box::new(project)));
        };
        if db
            .prepare_cached("SELECT 1 FROM main.sqlite_schema WHERE name='script_directory'")?
            .exists([])?
            && let Some(header) = header(db, TABLE, id, blob)?
        {
            return Ok(Self::Shared {
                table: TABLE,
                header,
                manifest,
            });
        }
        if manifest.paged {
            return Err(Corrupt);
        }
        // Older workspaces get a single disposable directory on this connection.
        // Never migrate an old revision or take a main-database write lock on read.
        db.execute_batch(
            "CREATE TEMP TABLE IF NOT EXISTS read_directory (
            project_id TEXT NOT NULL, page INTEGER NOT NULL, binding BLOB, contents BLOB NOT NULL,
            PRIMARY KEY(project_id,page)) WITHOUT ROWID;",
        )?;
        let header = if let Some(header) = header(db, TEMP, id, blob)? {
            header
        } else {
            let (before, after) = manifest.metadata();
            let metadata = super::super::decode(id, revision, &[before, after].concat())?;
            if !metadata.scenes.is_empty() {
                return Err(Corrupt);
            }
            let mut entries = Vec::new();
            let mut group = 0;
            manifest.visit(db, id, &mut HashMap::new(), |_, bytes| {
                for (member, scene) in decode_group(bytes)?.iter().enumerate() {
                    if entries.len() >= MAX_SCENES {
                        return Err(Corrupt);
                    }
                    entries.push(Entry::new(scene, group, member));
                }
                group += 1;
                Ok(false)
            })?;
            db.execute("DELETE FROM temp.read_directory", [])?;
            write(db, TEMP, id, blob, &entries)?
        };
        Ok(Self::Shared {
            table: TEMP,
            header,
            manifest,
        })
    }

    fn locate(&self, db: &Connection, id: &str, target: &str) -> Result<usize> {
        for page in 0..self.count().div_ceil(PAGE) {
            let entries = self.page(db, id, page)?;
            if let Some(i) = entries.iter().position(|e| e.id == target) {
                return Ok(page * PAGE + i);
            }
        }
        Err(NotFound)
    }

    fn count(&self) -> usize {
        match self {
            Self::Inline(p) => p.scenes.len(),
            Self::Shared { header, .. } => header.count,
        }
    }

    fn page(&self, db: &Connection, id: &str, page: usize) -> Result<Vec<Entry>> {
        match self {
            Self::Inline(p) => Ok(p
                .scenes
                .iter()
                .skip(page * PAGE)
                .take(PAGE)
                .map(|s| Entry::new(s, 0, 0))
                .collect()),
            Self::Shared { table, header, .. } => {
                let expected = header.pages.get(page).ok_or(NotFound)?;
                let data:Vec<u8>=db.prepare_cached(&format!(
                    "SELECT contents FROM {table} WHERE project_id=?1 AND page=?2 AND length(contents)<=?3"
                ))?.query_row(params![id,page as i64,PAGE_BYTES as i64],|r|r.get(0)).optional()?.ok_or(Corrupt)?;
                if Sha256::digest(&data).as_slice() != expected {
                    return Err(Corrupt);
                }
                let items: Vec<Entry> = serde_json::from_slice(&data).map_err(|_| Corrupt)?;
                if items.len() != PAGE.min(header.count - page * PAGE) {
                    return Err(Corrupt);
                }
                Ok(items)
            }
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PageRequest {
    id: String,
    revision: Option<i64>,
    #[serde(default)]
    offset: usize,
    #[serde(default)]
    query: String,
    #[serde(default)]
    text: bool,
    line_filter: Option<text::Filter>,
    status: Option<Status>,
    locate: Option<String>,
    locate_block: Option<String>,
    #[serde(default, deserialize_with = "match_target")]
    match_target: Option<MatchTarget>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct MatchTarget {
    scene_id: String,
    line_id: Option<String>,
}

fn match_target<'de, D: serde::Deserializer<'de>>(
    d: D,
) -> std::result::Result<Option<MatchTarget>, D::Error> {
    let fields = serde_json::Map::deserialize(d)?;
    if fields.get("lineId").is_some_and(Value::is_null) {
        return Err(serde::de::Error::custom("Expected a line ID"));
    }
    serde_json::from_value(Value::Object(fields))
        .map(Some)
        .map_err(serde::de::Error::custom)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct SceneRequest {
    id: String,
    revision: i64,
    position: usize,
    scene_id: String,
}

// Paged wording operations may refer to a scene, never supply its content.
// Verify the ordinal and the immutable ID again under the write transaction.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct SceneScope {
    position: usize,
    scene_id: String,
}

impl SceneScope {
    fn request(&self, id: &str, revision: i64) -> SceneRequest {
        SceneRequest {
            id: id.into(),
            revision,
            position: self.position,
            scene_id: self.scene_id.clone(),
        }
    }

    pub(crate) fn read(&self, store: &Store, id: &str, revision: i64) -> Result<Scene> {
        let scene = store.at_scene(self.request(id, revision), |scene, _| scene.clone())?;
        if scene.omitted {
            return Err(Invalid("Cannot edit an omitted scene"));
        }
        Ok(scene)
    }

    pub(crate) fn apply(
        &self,
        store: &Store,
        id: &str,
        revision: i64,
        caller: Caller<'_>,
        update: impl FnOnce(&mut Scene) -> Result<()>,
    ) -> Result<Value> {
        let mut scene = self.read(store, id, revision)?;
        update(&mut scene)?;
        let saved = store.save_scenes(
            SceneSave {
                id: id.into(),
                revision,
                scenes: vec![scene],
                reconcile: false,
            },
            caller,
        )?;
        let revision = saved["revision"].as_i64().ok_or(Corrupt)?;
        let mut receipt = store.at_scene(self.request(id, revision), result)?;
        receipt["id"] = json!(id);
        receipt["position"] = json!(self.position);
        Ok(receipt)
    }
}

fn fold(text: &str) -> String {
    text.trim().nfc().collect::<String>().to_lowercase()
}

fn result(scene: &Scene, project: &Project) -> Value {
    let speakers: HashSet<_> = scene.blocks.iter().map(|b| b.speaker.as_str()).collect();
    let names: HashMap<_, _> = project
        .characters
        .iter()
        .filter(|c| speakers.contains(c.id.as_str()))
        .map(|c| (&c.id, &c.name))
        .collect();
    json!({"revision":project.revision,"updatedAt":project.updated_at,"scene":scene,"speakers":names})
}

impl Store {
    // Unscoped imports only supply a stable line ID. Reuse the current
    // directory instead of decoding every scene for each proposed reading.
    pub(crate) fn alternate_source_scene(
        &self,
        id: &str,
        revision: i64,
        line: &str,
    ) -> Result<Scene> {
        let missing = Invalid("Unknown source line");
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            return Ok(super::LineReader::new(self, id, line)
                .find(revision)?
                .ok_or(missing)?
                .scene);
        }
        let directory = self.read_directory(id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let position = self
            .paged_line_position(&directory, id, revision, &blob, line)?
            .ok_or(missing)?;
        self.read_member_at(id, manifest, position, 0)
    }

    pub(crate) fn visit_name_page<T>(
        &self,
        id: &str,
        revision: i64,
        page: impl FnOnce(Project, usize, &dyn Fn(usize) -> Result<Scene>) -> Result<T>,
    ) -> Result<T> {
        let (_, directory, header, _) = self.script_metadata(id, revision)?;
        let Directory::Shared { manifest, .. } = &directory else {
            return Err(Corrupt);
        };
        page(header, directory.count(), &|pos| {
            self.read_member_at(id, manifest, pos, 0)
        })
    }

    // Provide the authenticated header once and stream original scenes in
    // manuscript order. Neither a search page nor a preview owns the script.
    pub(crate) fn script_wording_source(
        &self,
        id: &str,
        revision: i64,
    ) -> Result<WordingSource<'_>> {
        valid_id(id)?;
        let (current, blob) = self.revision_bytes(id, None, true)?;
        if current != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            return Err(Invalid("Expected a paged script"));
        }
        let directory = self.read_directory(id, revision, &blob)?;
        let header = self.read_header(id, revision, &directory)?;
        Ok(WordingSource {
            db: &self.0,
            directory,
            header,
        })
    }

    // Pin the translator's active line to this exact saved scene. Reuse the
    // authenticated header (including its glossary) while the writer types.
    pub(crate) fn translation_scene<T>(
        &self,
        id: &str,
        revision: i64,
        position: usize,
        scene_id: &str,
        read: impl FnOnce(&Scene, &Project) -> Result<T>,
    ) -> Result<T> {
        let mut req = SceneRequest {
            id: id.into(),
            revision,
            position,
            scene_id: scene_id.into(),
        };
        self.inspect_scene(&mut req, false, |scene, project, directory| {
            if !matches!(directory, Directory::Shared { manifest, .. } if manifest.paged) {
                return Err(Invalid("Expected a paged script"));
            }
            read(scene, project)
        })?
    }

    // A previous revision may have different scene boundaries, order or
    // storage. Scan its own immutable records once without using today's index.
    pub(crate) fn visit_translation_revision(
        &self,
        id: &str,
        revision: i64,
        mut visit: impl FnMut(&Scene),
    ) -> Result<()> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            let project = self.snapshot(id, Some(revision), true)?;
            for scene in &project.scenes {
                visit(scene);
            }
            return Ok(());
        }
        let manifest = Manifest::open(&self.0, id, &blob)?.ok_or(Corrupt)?;
        reading::decode_header(id, revision, &manifest)?;
        manifest.visit(&self.0, id, &mut HashMap::new(), |_, bytes| {
            let scene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
            visit(&scene);
            Ok(false)
        })
    }

    // Resolve the stable IDs against one authenticated revision. A line may
    // have moved since its proposal was written. Deleted IDs have no member.
    pub(crate) fn visit_line_scenes<'a>(
        &self,
        id: &str,
        revision: i64,
        lines: impl Iterator<Item = &'a String> + Clone,
        mut visit: impl FnMut(usize, Scene, &Project) -> Result<()>,
    ) -> Result<()> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            return Err(Invalid("Expected a paged script"));
        }
        let directory = self.read_directory(id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let positions = self.with_line_positions(&directory, id, revision, &blob, |find| {
            lines
                .clone()
                .filter_map(|line| find(line))
                .collect::<std::collections::BTreeSet<_>>()
        })?;
        let project = self.read_header(id, revision, &directory)?;
        for position in positions {
            let scene = self.read_member_at(id, manifest, position, 0)?;
            visit(position, scene, &project)?;
        }
        Ok(())
    }

    // Resolve only navigation coordinates. A thread keeps the original quote,
    // revision, and scene ID even after the writer moves or deletes its source.
    pub(crate) fn review_routes(
        &self,
        id: &str,
        revision: i64,
    ) -> Result<Option<HashMap<i64, crate::reviews::ReviewRoute>>> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            return Ok(None);
        }
        let directory = self.read_directory(id, revision, &blob)?;
        let mut stmt = self.0.prepare(
            "SELECT thread_id, json_extract(header,'$.anchor.sceneId'),
                    CASE WHEN json_extract(header,'$.anchor.kind') != 'scene'
                    THEN json_extract(header,'$.anchor.targetId') END
             FROM review_threads WHERE project_id=?1",
        )?;
        let mut rows = stmt.query([id])?;
        let mut anchors = Vec::new();
        let mut scenes = HashSet::new();
        let mut lines = HashSet::new();
        while let Some(row) = rows.next()? {
            let scene: String = row.get(1)?;
            let line: Option<String> = row.get(2)?;
            scenes.insert(scene.clone());
            if let Some(key) = &line {
                lines.insert(key.clone());
            }
            anchors.push((row.get::<_, i64>(0)?, scene, line));
        }
        let positions: HashMap<_, _> = if lines.is_empty() {
            HashMap::new()
        } else {
            self.with_line_positions(&directory, id, revision, &blob, |find| {
                lines
                    .iter()
                    .filter_map(|line| find(line).map(|pos| (line.as_str(), pos)))
                    .collect()
            })?
        };
        let mut needed: HashSet<_> = positions.values().copied().collect();
        let mut current = HashMap::new();
        let mut original = HashMap::new();
        for page in 0..directory.count().div_ceil(PAGE) {
            if needed.is_empty() && scenes.is_empty() {
                break;
            }
            for (i, entry) in directory.page(&self.0, id, page)?.into_iter().enumerate() {
                let position = page * PAGE + i;
                if scenes.remove(&entry.id) {
                    original.insert(entry.id.clone(), position);
                }
                if needed.remove(&position) || original.contains_key(&entry.id) {
                    current.insert(position, (entry.id, entry.title));
                }
            }
        }
        let mut routes = HashMap::new();
        for (thread, scene_id, line) in anchors {
            let target = match line {
                Some(key) => positions.get(key.as_str()),
                None => original.get(&scene_id),
            };
            let position = target.or_else(|| original.get(&scene_id)).copied();
            let (scene_id, title) = if let Some(index) = position {
                let (scene, title) = current.get(&index).ok_or(Corrupt)?;
                (scene.clone(), Some(title.chars().take(180).collect()))
            } else {
                (scene_id, None)
            };
            routes.insert(
                thread,
                crate::reviews::ReviewRoute {
                    scene_id,
                    title,
                    position,
                    removed: target.is_none(),
                },
            );
        }
        Ok(Some(routes))
    }

    // Project just the requested dialogue context. Older paged revisions
    // have immutable manifests but must never use the live line directory.
    pub(crate) fn workbook_source(
        &self,
        id: &str,
        head: i64,
        revision: i64,
        ids: &[String],
        mut project_scene: impl FnMut(Scene) -> Option<Scene>,
    ) -> Result<(Project, bool)> {
        valid_id(id)?;
        let current = revision == head;
        if revision < 1 || revision > head {
            return Err(Invalid("Invalid workbook revision"));
        }
        let (stored, blob) = self.revision_bytes(id, (!current).then_some(revision), true)?;
        if stored != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            return Ok((self.snapshot(id, Some(revision), true)?, false));
        }
        let manifest = Manifest::open(&self.0, id, &blob)?.ok_or(Corrupt)?;
        let mut project = reading::decode_header(id, revision, &manifest)?;
        if current {
            self.visit_line_scenes(id, revision, ids.iter(), |_, scene, _| {
                project.scenes.extend(project_scene(scene));
                Ok(())
            })?;
        } else {
            manifest.visit(&self.0, id, &mut HashMap::new(), |_, bytes| {
                project.scenes.extend(project_scene(
                    serde_json::from_slice(bytes).map_err(|_| Corrupt)?,
                ));
                Ok(false)
            })?;
        }
        Ok((project, true))
    }

    // Resolve current targets by line identity. A scene or an individual
    // paragraph can move between proposal and acceptance. Load the selected
    // scenes in manuscript order, once per scene even for a batch of quotes.
    pub(crate) fn paged_suggestion_targets(
        &self,
        id: &str,
        revision: i64,
        lines: &[&str],
    ) -> Result<Option<Vec<Scene>>> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            return Ok(None);
        }
        let directory = self.read_directory(id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let positions = self.with_line_positions(&directory, id, revision, &blob, |find| {
            lines
                .iter()
                .map(|line| find(line).ok_or(crate::Error::ReviewConflict))
                .collect::<Result<std::collections::BTreeSet<_>>>()
        })??;
        positions
            .into_iter()
            .map(|pos| self.read_member_at(id, manifest, pos, 0))
            .collect::<Result<_>>()
            .map(Some)
    }

    // The original position belongs to the immutable anchor revision. A
    // historical paged read must not use the current directory after a move.
    pub(crate) fn suggestion_sources(
        &self,
        id: &str,
        revision: i64,
        positions: impl Iterator<Item = Option<usize>>,
    ) -> Result<Vec<Scene>> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            return Ok(self.snapshot(id, Some(revision), true)?.scenes);
        }
        let manifest = Manifest::open(&self.0, id, &blob)?.ok_or(Corrupt)?;
        positions
            .collect::<std::collections::BTreeSet<_>>()
            .into_iter()
            .map(|pos| self.read_member_at(id, &manifest, pos.ok_or(Corrupt)?, 0))
            .collect()
    }

    // Load only scenes that have review anchors, once each. Keep no script
    // text in the directory cache and authenticate the manifest once.
    pub(crate) fn visit_review_scenes(
        &self,
        id: &str,
        revision: i64,
        positions: impl Iterator<Item = usize>,
        mut visit: impl FnMut(usize, &Scene, &Project) -> Result<()>,
    ) -> Result<()> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        let directory = self.read_directory(id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        if !manifest.paged {
            return Err(Corrupt);
        }
        let project = self.read_header(id, revision, &directory)?;
        for position in positions {
            let scene = self.read_member_at(id, manifest, position, 0)?;
            visit(position, &scene, &project)?;
        }
        Ok(())
    }

    pub(crate) fn script_page(&self, payload: Value, reviewer: bool) -> Result<Value> {
        let req: PageRequest = parse(payload)?;
        valid_id(&req.id)?;
        if let Some(filter) = &req.line_filter {
            if reviewer && filter.checks_translation() {
                return Err(crate::Error::Forbidden);
            }
            if !req.text || req.locate.is_some() {
                return Err(Invalid("Line filters require script text search"));
            }
            filter.validate()?;
        }
        let paragraphs = req.text && (!req.query.trim().is_empty() || req.line_filter.is_some());
        if let Some(target) = &req.match_target {
            if req.locate.is_some()
                || req.locate_block.is_some()
                || (!paragraphs && req.query.trim().is_empty() && req.status.is_none())
                || target.line_id.is_some() != paragraphs
            {
                return Err(Invalid("Match target must agree with the filtered search"));
            }
            valid_id(&target.scene_id)?;
            if let Some(id) = &target.line_id {
                valid_id(id)?;
            }
        }
        let (revision, blob) = self.revision_bytes(&req.id, None, true)?;
        let max = match (paged::is_paged(&blob), paragraphs) {
            (true, true) => PAGED_LINES,
            (true, false) => PAGED_SCENES,
            (false, true) => MAX_LINES,
            (false, false) => MAX_SCENES,
        };
        if req.query.chars().count() > 160 || req.offset >= max || !req.offset.is_multiple_of(PAGE)
        {
            return Err(Invalid("Invalid script page or filter"));
        }
        if let Some(block) = &req.locate_block {
            valid_id(block)?;
            if req.locate.is_none() {
                return Err(Invalid("A writing position needs a scene"));
            }
        }
        if let Some(id) = &req.locate {
            valid_id(id)?;
            if req.offset != 0 || !req.query.is_empty() || req.status.is_some() {
                return Err(Invalid("Cannot locate a scene inside a filtered page"));
            }
        }
        if req.revision.is_some_and(|expected| expected != revision) {
            return Err(Conflict);
        }
        let db = &self.0;
        let title: String = db.query_row(
            "SELECT title FROM revisions WHERE id=?1 AND revision=?2",
            params![req.id, revision],
            |r| r.get(0),
        )?;
        let directory = self.read_directory(&req.id, revision, &blob)?;
        let total = directory.count();
        let query = fold(&req.query);
        let mut rows = Vec::new();
        let mut located = None;
        let mut match_index = None;
        let mut offset = req.offset;
        let mut matches = 0;
        let mut term_source = None;
        let mut glossary_check = None;
        let limits = req
            .line_filter
            .as_ref()
            .and_then(|f| f.translation_limits.as_ref());
        let mut limit_checked = 0;
        let mut consistency_checked = req
            .line_filter
            .as_ref()
            .is_some_and(|f| f.inconsistent_finals)
            .then_some(0);
        let mut placeholder_check = req
            .line_filter
            .as_ref()
            .is_some_and(|f| f.placeholder_issues)
            .then(crate::localization::PlaceholderCheck::new);
        if let Some(filter) = &req.line_filter
            && filter.glossary_issues
            && let Some(locale) = &filter.locale
        {
            (matches, rows, match_index) =
                self.with_directory_header(&req.id, revision, &directory, |project| {
                    let mut check = crate::localization::GlossaryCheck::new(project, locale)?;
                    let page = self.1.text.borrow_mut().search(
                        self,
                        &directory,
                        &req,
                        revision,
                        None,
                        Some(text::Check::Glossary(&mut check)),
                    )?;
                    glossary_check = Some(json!(check));
                    Ok(page)
                })?;
        } else if paragraphs {
            let term = if let Some(filter) = &req.line_filter
                && let (Some(id), Some(locale)) = (&filter.term_id, &filter.locale)
            {
                Some(
                    self.with_directory_header(&req.id, revision, &directory, |project| {
                        crate::localization::SourceTerm::new(
                            project,
                            locale,
                            id,
                            filter.term_issue_only,
                        )
                    })?,
                )
            } else {
                None
            };
            let check = placeholder_check
                .as_mut()
                .map(text::Check::Placeholders)
                .or(limits.map(|limits| text::Check::Limits(limits, &mut limit_checked)))
                .or(consistency_checked.as_mut().map(text::Check::Consistency));
            (matches, rows, match_index) = self.1.text.borrow_mut().search(
                self,
                &directory,
                &req,
                revision,
                term.as_ref(),
                check,
            )?;
            term_source = term.map(|t| t.source);
        } else if query.is_empty() && req.status.is_none() {
            if let Some(target) = req.locate {
                let position = if let Some(block) = &req.locate_block {
                    let (position, scene) = self
                        .writing_position(&directory, &req.id, revision, &blob, &target, block)?;
                    located = Some(scene);
                    position
                } else {
                    directory.locate(db, &req.id, &target)?
                };
                offset = position / PAGE * PAGE;
            }
            if offset < total {
                rows = directory
                    .page(db, &req.id, offset / PAGE)?
                    .iter()
                    .enumerate()
                    .map(|(i, e)| e.summary(offset + i))
                    .collect();
            }
            matches = total;
        } else {
            for page in 0..total.div_ceil(PAGE) {
                for (i, e) in directory.page(db, &req.id, page)?.into_iter().enumerate() {
                    if req.status.is_some_and(|s| e.status.label() != s.label()) {
                        continue;
                    }
                    let position = page * PAGE + i;
                    if !query.is_empty()
                        && ![
                            e.title.as_str(),
                            &e.heading,
                            &e.id,
                            e.number.as_deref().unwrap_or_default(),
                        ]
                        .iter()
                        .any(|s| fold(s).contains(&query))
                        && query != (position + 1).to_string()
                    {
                        continue;
                    }
                    if req
                        .match_target
                        .as_ref()
                        .is_some_and(|target| target.scene_id == e.id)
                    {
                        match_index = Some(matches);
                    }
                    if matches >= offset && rows.len() < PAGE {
                        rows.push(e.summary(position));
                    }
                    matches += 1;
                }
            }
        }
        // Resolve only the speakers in this page against this revision. Names
        // can change without replacing any of the immutable scene groups.
        if req.line_filter.is_some() && !rows.is_empty() {
            self.with_directory_header(&req.id, revision, &directory, |project| {
                text::add_speakers(&mut rows, project);
                Ok(())
            })?;
        }
        let mut result = json!({"id":req.id,"title":title,"revision":revision,"total":total,"matches":matches,
            "offset":offset,"pageSize":PAGE,"rows":rows});
        if let Some(scene) = located {
            result["located"] = json!(scene);
        }
        if let Some(index) = match_index {
            result["matchIndex"] = json!(index);
        }
        if let Some(source) = term_source {
            result["termSource"] = Value::String(source);
        }
        if let Some(check) = glossary_check {
            result["glossaryCheck"] = check;
        }
        if let Some(check) = placeholder_check {
            result["placeholderCheck"] = json!(check);
        }
        if limits.is_some() {
            result["limitCheck"] = json!({"checked":limit_checked});
        }
        if let Some(checked) = consistency_checked {
            result["consistencyCheck"] = json!({"checked":checked});
        }
        Ok(result)
    }

    // A saved caret is a hint, never a scene index. Normally only the named
    // scene needs reading. If a paragraph moved, resolve it against the same
    // pinned revision as the page, without returning a manuscript to the client.
    fn writing_position(
        &self,
        directory: &std::sync::Arc<Directory>,
        id: &str,
        revision: i64,
        blob: &[u8],
        scene_id: &str,
        block: &str,
    ) -> Result<(usize, String)> {
        let saved = match directory.locate(&self.0, id, scene_id) {
            Ok(position) => {
                let req = SceneRequest {
                    id: id.into(),
                    revision,
                    position,
                    scene_id: scene_id.into(),
                };
                if self.at_scene(req, |scene, _| scene.blocks.iter().any(|b| b.id == block))? {
                    return Ok((position, scene_id.into()));
                }
                Some(position)
            }
            Err(NotFound) => None,
            Err(error) => return Err(error),
        };
        if paged::is_paged(blob) {
            if let Some(position) =
                self.paged_line_position(directory, id, revision, blob, block)?
            {
                let page = directory.page(&self.0, id, position / PAGE)?;
                let scene_id = page.get(position % PAGE).ok_or(Corrupt)?.id.clone();
                let req = SceneRequest {
                    id: id.into(),
                    revision,
                    position,
                    scene_id: scene_id.clone(),
                };
                // Choices share the line namespace but cannot receive a caret.
                let paragraph = self.at_scene(req, |scene, _| {
                    if scene.blocks.iter().any(|b| b.id == block) {
                        Ok(true)
                    } else if scene.choices.iter().any(|c| c.id == block) {
                        Ok(false)
                    } else {
                        Err(Corrupt)
                    }
                })??;
                if paragraph {
                    return Ok((position, scene_id));
                }
            }
        } else if let Some(context) = super::LineReader::new(self, id, block).find(revision)?
            && context.scene.blocks.iter().any(|b| b.id == block)
        {
            let scene = context.scene.id;
            return Ok((directory.locate(&self.0, id, &scene)?, scene));
        }
        // A deleted paragraph can still take the writer to the original scene.
        Ok((saved.ok_or(NotFound)?, scene_id.into()))
    }

    pub(crate) fn schedule_structure(&self, id: &str, revision: i64) -> Result<Project> {
        let (_, directory, mut project, _) = self.script_metadata(id, revision)?;
        self.read_structure(&directory, &mut project, None)?;
        Ok(project)
    }

    pub(crate) fn template_source(
        &self,
        id: &str,
        revision: i64,
        outline: Option<crate::project_templates::library::Projection>,
    ) -> Result<Project> {
        let (current, blob) = self.revision_bytes(id, None, true)?;
        if current != revision {
            return Err(Conflict);
        }
        if !paged::is_paged(&blob) {
            return self.active_snapshot(id, false);
        }
        let directory = self.read_directory(id, revision, &blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let mut project = reading::decode_header(id, revision, manifest)?;
        if outline.is_some() {
            if directory.count() > MAX_SCENES {
                return Err(Invalid("Too many template scenes"));
            }
            self.read_structure(&directory, &mut project, outline)?;
        }
        Ok(project)
    }

    // The schedule picker and outline templates share the scene directory.
    // Only legacy sections, selected story assignments and choice links need
    // the underlying records. Do not retain dialogue, translations or notes.
    fn read_structure(
        &self,
        directory: &Directory,
        project: &mut Project,
        mut template: Option<crate::project_templates::library::Projection>,
    ) -> Result<()> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Links<'a> {
            id: String,
            section: Option<String>,
            storyline_ids: Option<Vec<String>>,
            #[serde(borrow)]
            choices: &'a serde_json::value::RawValue,
        }
        let id = &project.id;
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        for page in 0..directory.count().div_ceil(PAGE) {
            for entry in directory.page(&self.0, id, page)? {
                project.scenes.push(entry.menu(Vec::new()));
            }
        }
        let stories = template.as_ref().is_none_or(|t| t.storylines)
            && project.storylines.as_ref().is_some_and(|s| !s.is_empty());
        let mut choices = template.as_mut().filter(|t| t.links);
        if project.outline.is_none() || stories || choices.is_some() {
            let mut rows = project.scenes.iter_mut();
            manifest.visit(&self.0, id, &mut HashMap::new(), |_, bytes| {
                let links: Links = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
                let row = rows.next().ok_or(Corrupt)?;
                if row.id != links.id {
                    return Err(Corrupt);
                }
                row.section = links.section;
                if stories {
                    row.storyline_ids = links.storyline_ids;
                }
                if let Some(template) = choices.as_mut() {
                    template.choices(row, links.choices)?;
                }
                Ok(false)
            })?;
            if rows.next().is_some() {
                return Err(Corrupt);
            }
        }
        Ok(())
    }

    // Build the writing queue from the immutable scene index. A scene's
    // dialogue, translations and media are not needed to find its writer.
    pub(crate) fn visit_schedule(
        &self,
        id: &str,
        revision: i64,
        mut visit: impl FnMut(usize, &str, &str, Status) -> Result<()>,
    ) -> Result<()> {
        let (head, blob) = self.revision_bytes(id, None, true)?;
        if revision != head {
            return Err(Conflict);
        }
        let directory = self.read_directory(id, revision, &blob)?;
        for page in 0..directory.count().div_ceil(PAGE) {
            for (i, entry) in directory.page(&self.0, id, page)?.into_iter().enumerate() {
                if !entry.omitted {
                    visit(page * PAGE + i, &entry.id, &entry.title, entry.status)?;
                }
            }
        }
        Ok(())
    }

    pub(crate) fn assignment_size(
        &self,
        id: &str,
        revision: i64,
        scene_id: &str,
        position: usize,
    ) -> Result<Value> {
        self.at_scene(
            SceneRequest {
                id: id.into(),
                revision,
                position,
                scene_id: scene_id.into(),
            },
            |scene, _| json!(crate::writing_targets::measure(scene)),
        )
    }

    pub(crate) fn script_scene(&self, mut payload: Value, reviewer: bool) -> Result<Value> {
        // An editor can become a reviewer between the results page and its
        // details. Ordinary reading remains available to both roles.
        if let Some(flag) = payload.as_object_mut().and_then(|p| p.remove("editorOnly"))
            && parse::<bool>(flag)?
            && reviewer
        {
            return Err(crate::Error::Forbidden);
        }
        self.at_scene(parse(payload)?, result)
    }

    /// Read a single immutable scene for local draft recovery. The current
    /// directory cannot address a historical version. Paged manifests bind
    /// each position to exactly one scene and authenticate its contents.
    /// This entry point is intentionally outside the shared command API.
    pub fn paged_scene_at(
        &mut self,
        id: &str,
        revision: Option<i64>,
        position: usize,
        scene_id: &str,
    ) -> Result<Value> {
        let tx = self.begin("scriptScene")?;
        self.require_unmanaged()?;
        valid_id(id)?;
        valid_id(scene_id)?;
        let current = revision.is_none();
        let (revision, blob) = self.revision_bytes(id, revision, true)?;
        let manifest = Manifest::open(&self.0, id, &blob)?
            .filter(|m| m.paged)
            .ok_or(NotFound)?;
        // The checkpoint's original position must match exactly. Only the
        // latest head can use the live directory to follow a moved scene.
        let position = if current {
            let directory = Directory::open(&self.0, id, revision, &blob)?;
            directory.locate(&self.0, id, scene_id)?
        } else {
            position
        };
        if position >= manifest.count {
            return Err(NotFound);
        }
        let req = SceneRequest {
            id: id.to_owned(),
            revision,
            position,
            scene_id: scene_id.to_owned(),
        };
        let project = reading::decode_header(id, revision, &manifest)?;
        let scene = self.read_member(&req, &manifest, position, 0)?;
        let mut value = result(&scene, &project);
        value["projectTitle"] = json!(project.title);
        value["position"] = json!(position);
        tx.commit()?;
        Ok(value)
    }

    fn read_member(
        &self,
        req: &SceneRequest,
        manifest: &Manifest,
        group: usize,
        member: usize,
    ) -> Result<Scene> {
        let scene = self.read_member_at(&req.id, manifest, group, member)?;
        if scene.id != req.scene_id {
            return Err(Corrupt);
        }
        Ok(scene)
    }

    fn read_member_at(
        &self,
        id: &str,
        manifest: &Manifest,
        group: usize,
        member: usize,
    ) -> Result<Scene> {
        let db = &self.0;
        let key = manifest.keys().nth(group).ok_or(Corrupt)?;
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let limit = if manifest.paged {
            paged::SCENE
        } else {
            MAX_BYTES
        };
        let bytes = read_scene(&mut lookup, id, key, limit)?.ok_or(Corrupt)?;
        let scenes = decode_group(&bytes)?;
        if manifest.paged && scenes.len() != 1 {
            return Err(Corrupt);
        }
        scenes.into_iter().nth(member).ok_or(Corrupt)
    }

    // A paged note can follow saves elsewhere, but the entire referenced
    // scene and the project metadata must still match the quoted revision.
    pub(crate) fn review_scene<T>(
        &self,
        id: &str,
        revision: i64,
        position: usize,
        scene_id: &str,
        read: impl FnOnce(&Scene, &Project) -> Result<T>,
    ) -> Result<T> {
        let mut req = SceneRequest {
            id: id.to_owned(),
            revision,
            position,
            scene_id: scene_id.to_owned(),
        };
        self.select_scene(&mut req, true, read)?
    }

    fn at_scene<T>(
        &self,
        mut req: SceneRequest,
        read: impl FnOnce(&Scene, &Project) -> T,
    ) -> Result<T> {
        self.select_scene(&mut req, false, read)
    }

    // A write can opt in to advancing its base under the immediate transaction.
    // Reads (including the receipt) always stay pinned to the requested revision.
    fn select_scene<T>(
        &self,
        req: &mut SceneRequest,
        reconcile: bool,
        read: impl FnOnce(&Scene, &Project) -> T,
    ) -> Result<T> {
        self.inspect_scene(req, reconcile, |scene, project, _| read(scene, project))
    }

    fn inspect_scene<T>(
        &self,
        req: &mut SceneRequest,
        reconcile: bool,
        read: impl FnOnce(&Scene, &Project, &Directory) -> T,
    ) -> Result<T> {
        valid_id(&req.id)?;
        valid_id(&req.scene_id)?;
        let (revision, blob) = self.revision_bytes(&req.id, None, true)?;
        let stale = revision != req.revision;
        if stale && (!reconcile || !paged::is_paged(&blob)) {
            return Err(Conflict);
        }
        let db = &self.0;
        let directory = self.read_directory(&req.id, revision, &blob)?;
        if stale {
            let Directory::Shared { manifest, .. } = directory.as_ref() else {
                return Err(Conflict);
            };
            req.position = super::reconcile::paged_scene(
                self,
                &req.id,
                req.position,
                req.revision,
                revision,
                manifest,
            )?;
            req.revision = revision;
        }
        if req.position >= directory.count() {
            return Err(NotFound);
        }
        match directory.as_ref() {
            Directory::Inline(project) => {
                let scene = &project.scenes[req.position];
                if scene.id != req.scene_id {
                    return Err(NotFound);
                }
                Ok(read(scene, project, &directory))
            }
            Directory::Shared { manifest, .. } => {
                let entries = directory.page(db, &req.id, req.position / PAGE)?;
                let item = entries.get(req.position % PAGE).ok_or(Corrupt)?;
                if item.id != req.scene_id {
                    return Err(NotFound);
                }
                if manifest.paged && (item.group != req.position || item.member != 0) {
                    return Err(Corrupt);
                }
                let project = self.read_header(&req.id, revision, &directory)?;
                let scene = self.read_member(req, manifest, item.group, item.member)?;
                Ok(read(&scene, &project, &directory))
            }
        }
    }

    fn save_selected_scene(
        &self,
        req: &mut SceneRequest,
        base: i64,
        scene: Scene,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let mut saved = self.save_scenes(
            SceneSave {
                id: req.id.clone(),
                revision: req.revision,
                scenes: vec![scene],
                reconcile: false,
            },
            caller,
        )?;
        if base != req.revision {
            saved["reconciledFrom"] = json!(base);
            saved["position"] = json!(req.position);
        }
        req.revision = saved["revision"].as_i64().ok_or(Corrupt)?;
        Ok(saved)
    }
}

pub(crate) struct WordingSource<'a> {
    db: &'a Connection,
    directory: std::sync::Arc<Directory>,
    pub(crate) header: std::sync::Arc<Project>,
}

impl WordingSource<'_> {
    // A small export near the end of a large script only needs those records.
    pub(crate) fn visit_range(
        &self,
        first: usize,
        last: usize,
        mut inspect: impl FnMut(Scene) -> Result<()>,
    ) -> Result<()> {
        if first == 0 || last < first || last > self.directory.count() {
            return Err(Invalid("Select a valid scene range"));
        }
        let Directory::Shared { manifest, .. } = self.directory.as_ref() else {
            return Err(Corrupt);
        };
        let mut lookup = self.db.prepare_cached(LOOKUP)?;
        for key in manifest.keys().take(last).skip(first - 1) {
            let raw =
                read_scene(&mut lookup, &self.header.id, key, paged::SCENE)?.ok_or(Corrupt)?;
            inspect(serde_json::from_slice(&raw).map_err(|_| Corrupt)?)?;
        }
        Ok(())
    }

    pub(crate) fn scene_titles(&self) -> Result<Vec<(String, String)>> {
        let mut titles = Vec::with_capacity(self.directory.count());
        for page in 0..self.directory.count().div_ceil(PAGE) {
            let entries = self.directory.page(self.db, &self.header.id, page)?;
            titles.extend(entries.into_iter().map(|e| (e.id, e.title)));
        }
        Ok(titles)
    }

    pub(crate) fn fits(&self, scene: &Scene) -> Result<bool> {
        Ok(serde_json::to_vec(scene).map_err(|_| Corrupt)?.len() <= paged::SCENE)
    }

    pub(crate) fn visit(&self, mut inspect: impl FnMut(Scene, usize) -> Result<()>) -> Result<()> {
        let Directory::Shared { manifest, .. } = self.directory.as_ref() else {
            return Err(Corrupt);
        };
        manifest.visit(self.db, &self.header.id, &mut HashMap::new(), |_, bytes| {
            let mut scenes = decode_group(bytes)?;
            if scenes.len() != 1 {
                return Err(Corrupt);
            }
            inspect(scenes.pop().ok_or(Corrupt)?, bytes.len())?;
            Ok(false)
        })
    }
}
