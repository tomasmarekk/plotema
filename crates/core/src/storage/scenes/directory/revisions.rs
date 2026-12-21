//! Paged comparisons work on scene identities and content digests. Historical
//! revisions do not own the mutable directory, so build a bounded summary from
//! their immutable groups. Only the scene selected by the writer leaves Rust.
use super::{Entry, Key, LOOKUP, Manifest, PAGE, paged, read_scene, reading};
use crate::{
    Error::{Corrupt, Invalid, NotFound},
    Result, Store,
    model::{MAX_BYTES, Project, Scene, valid_id},
    parse,
    references::{self, Kind, SceneSource},
    storage::{
        Commit,
        incremental::Stamp,
        scenes::{StoredPrefix, decode_scene, with_group},
    },
};
use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    sync::{Arc, Mutex, Weak},
};
use unicode_normalization::UnicodeNormalization;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Page {
    id: String,
    revision: i64,
    source_revision: i64,
    compare_revision: Option<i64>,
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Selection {
    id: String,
    revision: i64,
    source_revision: i64,
    scene_id: String,
    #[serde(default)]
    review: bool,
}

#[derive(PartialEq)]
struct Row {
    entry: Entry,
    digest: Key,
}

pub(in crate::storage) struct Index {
    id: String,
    revision: i64,
    stamp: Stamp,
    rows: Vec<Row>,
    positions: HashMap<String, usize>,
    fields: BTreeMap<String, Key>,
    assets: Mutex<AssetScenes>,
}

// Keep only positions in an authenticated prefix. The next request can
// continue after an early stop (a frequently reused take) or scan the
// uncached suffix directly when the index would exceed its budget.
#[derive(Default)]
struct AssetScenes {
    positions: HashMap<Box<str>, Vec<usize>>,
    links: usize,
    proof: StoredPrefix,
}

impl AssetScenes {
    fn extend(&mut self, position: usize, scene: &Scene, key: &Key, stored: &[u8]) {
        if self.proof.count != position {
            return;
        }
        let ids = references::scene_assets(scene);
        // Reserve conservatively for a whole scene. A partially indexed
        // scene could appear twice or disappear from another asset's list.
        let count = ids.clone().count();
        if self.links + count > 1_000_000 || self.positions.len() + count > 32_768 {
            return;
        }
        for id in ids {
            let positions = match self.positions.get_mut(id) {
                Some(positions) => positions,
                None => self.positions.entry(id.into()).or_default(),
            };
            // One extra distinct scene signals truncation to the caller.
            if positions.len() <= references::MAX_LINKS && positions.last() != Some(&position) {
                positions.push(position);
                self.links += 1;
            }
        }
        self.proof.push(key, stored);
    }
}

// Only retain small, already authorized projections, never the head,
// checkpoint, grant or author. These are resolved again on every call.
#[derive(Default)]
pub(in crate::storage) struct References(Vec<Projection>);

struct Projection {
    revision: Weak<Index>,
    kind: Kind,
    target: String,
    data: Box<[u8]>,
}

impl References {
    fn get(&mut self, index: &Arc<Index>, kind: Kind, target: &str) -> Option<(Value, Value)> {
        self.0.retain(|entry| entry.revision.strong_count() > 0);
        let matches = |entry: &Projection| {
            entry.kind == kind
                && entry.target == target
                && entry.revision.ptr_eq(&Arc::downgrade(index))
        };
        let pos = self.0.iter().position(matches)?;
        let hit = self.0.remove(pos);
        let result = serde_json::from_slice(&hit.data).ok()?;
        self.0.push(hit);
        Some(result)
    }

    fn keep(&mut self, index: &Arc<Index>, kind: Kind, target: &str, value: &(Value, Value)) {
        // Limit serialized payloads to 1 MiB per connection. Never hold a
        // revision index alive just because a tab used to refer to it.
        const LIMIT: usize = 64 * 1024;
        let mut bytes = vec![0; LIMIT];
        let mut out = &mut bytes[..];
        if serde_json::to_writer(&mut out, value).is_err() {
            return;
        }
        let len = LIMIT - out.len();
        bytes.truncate(len);
        if self.0.len() == 16 {
            self.0.remove(0);
        }
        self.0.push(Projection {
            revision: Arc::downgrade(index),
            kind,
            target: target.into(),
            data: bytes.into_boxed_slice(),
        });
    }
}

// Bind headings, ordered scene keys and reverse links to one revision. Only
// the selected scene survives the visitor, even for very large scripts.
struct ReferencePages<'a> {
    store: &'a Store,
    index: &'a Index,
}

impl ReferencePages<'_> {
    fn scene(&self, lookup: &mut rusqlite::Statement<'_>, row: &Row) -> Result<Scene> {
        let bytes =
            read_scene(lookup, &self.index.id, &row.digest, paged::SCENE)?.ok_or(Corrupt)?;
        let scene: Scene = serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
        if scene.id != row.entry.id {
            return Err(Corrupt);
        }
        Ok(scene)
    }
}

impl SceneSource for ReferencePages<'_> {
    fn visit(&self, mut inspect: impl FnMut(&Scene) -> bool) -> Result<()> {
        let mut lookup = self.store.0.prepare_cached(LOOKUP)?;
        for row in &self.index.rows {
            if inspect(&self.scene(&mut lookup, row)?) {
                break;
            }
        }
        Ok(())
    }

    fn asset_scenes(&self, id: &str, mut inspect: impl FnMut(&str, &str) -> bool) -> Result<()> {
        let mut assets = self.index.assets.lock().map_err(|_| Corrupt)?;
        let keys = self.index.rows.iter().map(|row| &row.digest);
        if !assets.proof.recheck(&self.store.0, &self.index.id, keys)? {
            *assets = AssetScenes::default();
        }
        for &position in assets.positions.get(id).into_iter().flatten() {
            let entry = &self.index.rows[position].entry;
            if inspect(&entry.id, &entry.title) {
                return Ok(());
            }
        }
        let start = assets.proof.count;
        if start < self.index.rows.len() {
            let mut lookup = self.store.0.prepare_cached(LOOKUP)?;
            for (position, row) in self.index.rows.iter().enumerate().skip(start) {
                let matched = with_group(&mut lookup, &self.index.id, &row.digest, |stored| {
                    let bytes = decode_scene(stored, &row.digest, paged::SCENE)?;
                    let scene: Scene = serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
                    if scene.id != row.entry.id || scene.title != row.entry.title {
                        return Err(Corrupt);
                    }
                    assets.extend(position, &scene, &row.digest, stored);
                    Ok(references::scene_assets(&scene).any(|key| key == id))
                })?
                .ok_or(Corrupt)?;
                if matched && inspect(&row.entry.id, &row.entry.title) {
                    break;
                }
            }
        }
        Ok(())
    }

    fn heading(&self, id: &str) -> Option<&str> {
        let &i = self.index.positions.get(id)?;
        Some(&self.index.rows[i].entry.title)
    }

    fn ordinal(&self, id: &str) -> Option<usize> {
        self.index.positions.get(id).map(|pos| pos + 1)
    }
}

fn fields(project: &Project) -> Result<BTreeMap<String, Key>> {
    let bytes = project.encoded()?;
    let values: BTreeMap<&str, &RawValue> = serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
    Ok(values
        .into_iter()
        .filter(|(key, _)| !matches!(*key, "id" | "revision" | "updatedAt" | "scenes"))
        .map(|(key, v)| (key.to_owned(), Sha256::digest(v.get().as_bytes()).into()))
        .collect())
}

fn normalized(value: &str) -> String {
    value.nfc().collect::<String>().to_lowercase()
}

impl Store {
    pub(crate) fn reference_projection(
        &self,
        id: &str,
        revision: i64,
        head: i64,
        kind: Kind,
        target: &str,
    ) -> Result<(Value, Value)> {
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            let document = crate::storage::scenes::unpack(&self.0, id, &blob)?;
            let (project, _) = crate::storage::verified_snapshot(id, revision, &document)?;
            return references::read(&project, kind, target, &project);
        }
        let index = self.revision_index(id, revision, head)?;
        // The index identity includes project, revision, manifest digest and
        // connection stamp. A change to a backing row invalidates it too.
        if let Some(result) = self.1.references.borrow_mut().get(&index, kind, target) {
            return Ok(result);
        }
        let source = ReferencePages {
            store: self,
            index: &index,
        };
        let manifest = Manifest::open(&self.0, id, &blob)?.ok_or(Corrupt)?;
        let mut project = reading::decode_header(id, revision, &manifest)?;
        let position = match kind {
            Kind::Scene => index.positions.get(target).copied(),
            Kind::Block | Kind::Choice if revision == head => {
                let directory = self.read_directory(id, revision, &blob)?;
                self.paged_line_position(&directory, id, revision, &blob, target)?
            }
            Kind::Block | Kind::Choice => {
                // Older revisions have no mutable line index. Never consult
                // the current location of a moved or deleted paragraph.
                let mut found = None;
                source.visit(|scene| {
                    let matched = match kind {
                        Kind::Block => scene.blocks.iter().any(|b| b.id == target),
                        _ => scene.choices.iter().any(|c| c.id == target),
                    };
                    if matched {
                        found = index.positions.get(&scene.id).copied();
                    }
                    matched
                })?;
                found
            }
            _ => None,
        };
        if let Some(pos) = position {
            let row = index.rows.get(pos).ok_or(Corrupt)?;
            project
                .scenes
                .push(source.scene(&mut *self.0.prepare_cached(LOOKUP)?, row)?);
        }
        let result = references::read(&project, kind, target, &source)?;
        self.1
            .references
            .borrow_mut()
            .keep(&index, kind, target, &result);
        Ok(result)
    }

    pub(crate) fn library_scene_titles(
        &self,
        id: &str,
        revision: i64,
        head: i64,
        wanted: &HashSet<&str>,
    ) -> Result<HashMap<String, String>> {
        let index = self.revision_index(id, revision, head)?;
        wanted
            .iter()
            .map(|&id| {
                let at = *index.positions.get(id).ok_or(Corrupt)?;
                Ok((id.into(), index.rows[at].entry.title.clone()))
            })
            .collect()
    }

    fn revision_index(&self, id: &str, revision: i64, head: i64) -> Result<Arc<Index>> {
        if revision < 1 || revision > head {
            return Err(Invalid("Invalid script revision"));
        }
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        let stamp = Stamp::read(self, &blob)?;
        let mut cache = self.1.revisions.borrow_mut();
        if let Some(i) = cache
            .iter()
            .position(|v| v.id == id && v.revision == revision && v.stamp == stamp)
        {
            let index = cache.remove(i);
            cache.push(index.clone());
            return Ok(index);
        }
        let mut rows = Vec::new();
        let header = if paged::is_paged(&blob) {
            let manifest = Manifest::open(&self.0, id, &blob)?.ok_or(Corrupt)?;
            let header = reading::decode_header(id, revision, &manifest)?;
            if revision == head {
                let directory = self.read_directory(id, revision, &blob)?;
                if directory.count() != manifest.count {
                    return Err(Corrupt);
                }
                let mut keys = manifest.keys();
                for page in 0..manifest.count.div_ceil(PAGE) {
                    for entry in directory.page(&self.0, id, page)? {
                        if entry.group != rows.len() || entry.member != 0 {
                            return Err(Corrupt);
                        }
                        rows.push(Row {
                            entry,
                            digest: *keys.next().ok_or(Corrupt)?,
                        });
                    }
                }
            } else {
                manifest.visit(&self.0, id, &mut HashMap::new(), |digest, bytes| {
                    let scene: Scene = serde_json::from_slice(bytes).map_err(|_| Corrupt)?;
                    rows.push(Row {
                        entry: Entry::new(&scene, rows.len(), 0),
                        digest: *digest,
                    });
                    Ok(false)
                })?;
            }
            header
        } else {
            let mut project = self.snapshot(id, Some(revision), true)?;
            for (i, scene) in std::mem::take(&mut project.scenes).into_iter().enumerate() {
                rows.push(Row {
                    entry: Entry::new(&scene, i, 0),
                    digest: Sha256::digest(serde_json::to_vec(&scene).map_err(|_| Corrupt)?).into(),
                });
            }
            project
        };
        let positions: HashMap<_, _> = rows
            .iter()
            .enumerate()
            .map(|(i, r)| (r.entry.id.clone(), i))
            .collect();
        if positions.len() != rows.len() {
            return Err(Corrupt);
        }
        // A new connection stamp invalidates all saved tab projections.
        // Transfer only the reverse lookup for identical rows and require
        // a byte check of its entire indexed prefix before the first use.
        let mut assets = AssetScenes::default();
        if let Some(i) = cache
            .iter()
            .position(|v| v.id == id && v.revision == revision)
            && let Some(previous) = Arc::into_inner(cache.remove(i))
            && previous.stamp.same_manifest(&stamp)
            && previous.rows == rows
        {
            assets = previous.assets.into_inner().map_err(|_| Corrupt)?;
            assets.proof.stale = true;
        }
        let index = Arc::new(Index {
            id: id.into(),
            revision,
            stamp,
            rows,
            positions,
            fields: fields(&header)?,
            assets: Mutex::new(assets),
        });
        if cache.len() == 2 {
            cache.remove(0);
        }
        cache.push(index.clone());
        Ok(index)
    }

    // The caller has already checked the active head and editor grant in
    // this transaction. Historical excerpts use their own immutable keys,
    // including after changes to the project's storage format.
    pub(crate) fn with_sides_source<T>(
        &self,
        id: &str,
        head: i64,
        revision: i64,
        visit: impl FnOnce(
            &Project,
            usize,
            &HashMap<String, usize>,
            &mut dyn FnMut(usize) -> Result<Scene>,
        ) -> Result<T>,
    ) -> Result<T> {
        let index = self.revision_index(id, revision, head)?;
        let (_, blob) = self.revision_bytes(id, Some(revision), true)?;
        if !paged::is_paged(&blob) {
            let project = self.snapshot(id, Some(revision), true)?;
            return visit(&project, project.scenes.len(), &index.positions, &mut |i| {
                project.scenes.get(i).cloned().ok_or(Corrupt)
            });
        }
        let manifest = Manifest::open(&self.0, id, &blob)?.ok_or(Corrupt)?;
        let header = reading::decode_header(id, revision, &manifest)?;
        let pages = ReferencePages {
            store: self,
            index: &index,
        };
        let mut lookup = self.0.prepare_cached(LOOKUP)?;
        visit(
            &header,
            index.rows.len(),
            &index.positions,
            &mut |position| {
                let row = index.rows.get(position).ok_or(Corrupt)?;
                pages.scene(&mut lookup, row)
            },
        )
    }

    pub(crate) fn script_revision_page(&self, payload: Value) -> Result<Value> {
        let Page {
            id,
            revision,
            source_revision,
            compare_revision,
            query,
            offset,
        } = parse(payload)?;
        valid_id(&id)?;
        if query.len() > 1024 {
            return Err(Invalid("Search text is too long"));
        }
        self.load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let (a, b) = compare_revision
            .map(|other| (source_revision.min(other), Some(source_revision.max(other))))
            .unwrap_or((source_revision, None));
        let before = self.revision_index(&id, a, revision)?;
        let after = b
            .map(|rev| self.revision_index(&id, rev, revision))
            .transpose()?;
        let fields: BTreeSet<_> = after
            .iter()
            .flat_map(|other| {
                before
                    .fields
                    .keys()
                    .chain(other.fields.keys())
                    .filter(|key| before.fields.get(*key) != other.fields.get(*key))
            })
            .collect();
        let query = normalized(query.trim());
        let mut rows = Vec::new();
        let mut matches = 0;
        let mut total = 0;
        let mut push = |entry: &Entry,
                        previous: Option<&Entry>,
                        pos: usize,
                        old: Option<usize>,
                        new: Option<usize>,
                        status: &str| {
            total += 1;
            let found = |e: &Entry| {
                normalized(&e.title).contains(&query)
                    || normalized(&e.heading).contains(&query)
                    || e.number
                        .as_deref()
                        .is_some_and(|s| normalized(s).contains(&query))
            };
            if !query.is_empty()
                && !found(entry)
                && !previous.is_some_and(found)
                && !(pos + 1).to_string().starts_with(&query)
            {
                return;
            }
            if matches >= offset && rows.len() < PAGE {
                rows.push(json!({"id":entry.id,"title":entry.title,"heading":entry.heading,
                    "before":old,"after":new,"change":status,"blocks":entry.blocks,"choices":entry.choices}));
            }
            matches += 1;
        };
        if let Some(other) = &after {
            // Compare order among surviving siblings only. Inserting one
            // scene at the start must not mark every subsequent scene moved.
            let ranks: HashMap<_, _> = before
                .rows
                .iter()
                .filter(|row| other.positions.contains_key(&row.entry.id))
                .enumerate()
                .map(|(rank, row)| (&row.entry.id, rank))
                .collect();
            let mut shared = 0;
            for (i, row) in other.rows.iter().enumerate() {
                if let Some(&j) = before.positions.get(&row.entry.id) {
                    let old = &before.rows[j];
                    let moved = ranks[&row.entry.id] != shared;
                    shared += 1;
                    let change = match (old.digest != row.digest, moved) {
                        (true, true) => "editedMoved",
                        (true, false) => "edited",
                        (false, true) => "moved",
                        (false, false) => continue,
                    };
                    push(&row.entry, Some(&old.entry), i, Some(j), Some(i), change);
                } else {
                    push(&row.entry, None, i, None, Some(i), "added");
                }
            }
        }
        for (i, row) in before.rows.iter().enumerate() {
            if after
                .as_ref()
                .is_none_or(|other| !other.positions.contains_key(&row.entry.id))
            {
                push(
                    &row.entry,
                    None,
                    i,
                    Some(i),
                    None,
                    if after.is_some() { "removed" } else { "read" },
                );
            }
        }
        Ok(json!({"rows":rows,"total":total,"matches":matches,"pageSize":PAGE,"fields":fields}))
    }

    pub(crate) fn script_revision_scene(&self, payload: Value) -> Result<Value> {
        let Selection {
            id,
            revision,
            source_revision,
            scene_id,
            review,
        } = parse(payload)?;
        valid_id(&id)?;
        valid_id(&scene_id)?;
        self.load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let index = self.revision_index(&id, source_revision, revision)?;
        let &pos = index.positions.get(&scene_id).ok_or(NotFound)?;
        let (_, blob) = self.revision_bytes(&id, Some(source_revision), true)?;
        let (project, mut scene) = if paged::is_paged(&blob) {
            let manifest = Manifest::open(&self.0, &id, &blob)?.ok_or(Corrupt)?;
            let key = manifest.keys().nth(pos).ok_or(Corrupt)?;
            if key != &index.rows[pos].digest {
                return Err(Corrupt);
            }
            let data = read_scene(&mut *self.0.prepare_cached(LOOKUP)?, &id, key, paged::SCENE)?
                .ok_or(Corrupt)?;
            (
                reading::decode_header(&id, source_revision, &manifest)?,
                serde_json::from_slice::<Scene>(&data).map_err(|_| Corrupt)?,
            )
        } else {
            let project = self.snapshot(&id, Some(source_revision), true)?;
            let scene = project.scenes.get(pos).ok_or(Corrupt)?.clone();
            (project, scene)
        };
        if scene.id != scene_id {
            return Err(Corrupt);
        }
        let mut prior = Vec::new();
        if review {
            // Resolve previous choices in the historical manuscript, never
            // against today's spelling or a different scene at this position.
            let mut wanted: HashSet<_> = scene
                .choices
                .iter()
                .filter_map(|c| c.prior.as_ref())
                .flat_map(|p| p.tests.iter().map(|test| test.choice.as_str()))
                .collect();
            if !wanted.is_empty() {
                let mut collect = |s: &Scene| {
                    let choices: Vec<_> = s
                        .choices
                        .iter()
                        .filter(|c| wanted.remove(c.id.as_str()))
                        .map(|c| json!({"id":c.id,"label":c.label}))
                        .collect();
                    if !choices.is_empty() {
                        prior.push(json!({"title":s.title,"choices":choices}));
                    }
                    wanted.is_empty()
                };
                if paged::is_paged(&blob) {
                    let source = ReferencePages {
                        store: self,
                        index: &index,
                    };
                    let mut lookup = self.0.prepare_cached(LOOKUP)?;
                    for row in &index.rows {
                        if row.entry.choices > 0 && collect(&source.scene(&mut lookup, row)?) {
                            break;
                        }
                    }
                } else {
                    let _ = project.scenes.iter().any(collect);
                }
            }
            scene.notes.clear();
            scene.shots.clear();
            scene.asset_ids = None;
            for b in &mut scene.blocks {
                b.meta = None;
                b.timing = None;
            }
            for c in &mut scene.choices {
                c.translations = None;
            }
        }
        let mut speakers = HashSet::new();
        let mut clips = HashSet::new();
        for block in &scene.blocks {
            speakers.insert(block.speaker.as_str());
            speakers.extend(block.meta.as_ref().and_then(|m| m.listener.as_deref()));
            clips.extend(block.timing.as_ref().and_then(|v| v.audio_id.as_deref()));
        }
        let cast: Vec<_> = project
            .characters
            .iter()
            .filter(|c| speakers.contains(c.id.as_str()))
            .map(|c| json!({"id":c.id,"name":c.name}))
            .collect();
        let assets: Vec<_> = project
            .assets
            .iter()
            .flatten()
            .filter(|a| clips.contains(a.id.as_str()))
            .map(|a| json!({"id":a.id,"name":a.name}))
            .collect();
        let targets: BTreeMap<_, _> = scene
            .choices
            .iter()
            .filter_map(|c| {
                let key = c.target.as_str();
                index
                    .positions
                    .get(key)
                    .filter(|&&i| !review || !index.rows[i].entry.omitted)
                    .map(|&i| (key, &index.rows[i].entry.title))
            })
            .collect();
        let mut result = json!({"id":id,"title":project.title,"updatedAt":project.updated_at,"revision":source_revision,
            "position":pos,"characters":cast,"assets":assets,"scenes":[scene],"targets":targets,
            "variables":if scene.choices.is_empty(){None}else{project.variables}});
        if review {
            result["priorSources"] = json!(prior);
        }
        if serde_json::to_vec(&result).map_err(|_| Corrupt)?.len() > MAX_BYTES {
            return Err(Invalid("Scene context exceeds 8 MiB"));
        }
        Ok(result)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Restore {
    id: String,
    revision: i64,
    from_revision: i64,
}

impl Store {
    // Restoring changes the head, never the project identity or the old
    // snapshot. Copy immutable scene keys rather than the validation view.
    pub(super) fn restore_script_revision(
        &self,
        payload: Value,
        caller: crate::Caller<'_>,
    ) -> Result<Value> {
        use crate::storage::scenes::{INSERT, encode_manifest, put_group};
        let Restore {
            id,
            revision,
            from_revision,
        } = parse(payload)?;
        valid_id(&id)?;
        if from_revision < 1 || from_revision >= revision {
            return Err(Invalid("Expected an earlier revision"));
        }
        let db = &self.0;
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let (_, source) = self.revision_bytes(&id, Some(from_revision), true)?;
        let (old, mut full_scenes) = if paged::is_paged(&head.blob) {
            self.verified_paged(&id, revision, &head)?;
            let (_, header, _) = super::library::metadata(db, &id, revision, &head)?;
            (header, None)
        } else {
            // After compaction the old paged snapshots may still exceed the
            // full editor limits. Restore in one revision with no intermediate
            // format switch. Regular scene groups are not keyed per scene.
            if !paged::is_paged(&source) {
                return Err(crate::Error::Conflict);
            }
            let mut project = self.snapshot(&id, Some(revision), true)?;
            let scenes = std::mem::take(&mut project.scenes)
                .into_iter()
                .map(|s| (s.id.clone(), s))
                .collect::<HashMap<_, _>>();
            (project, Some(scenes))
        };
        let before = self.revision_index(&id, revision, revision)?;
        let (mut restored, keys, scene_bytes) = if paged::is_paged(&source) {
            let checked = paged::verify_contents(db, &id, from_revision, &source, |_| Ok(()))?;
            let manifest = Manifest::open(db, &id, &source)?.ok_or(Corrupt)?;
            let (prefix, suffix) = manifest.metadata();
            let size = checked
                .size
                .checked_sub(prefix.len() + suffix.len())
                .ok_or(Corrupt)?;
            (
                checked.project,
                manifest.keys().copied().collect::<Vec<_>>(),
                size,
            )
        } else {
            let project = self.snapshot(&id, Some(from_revision), true)?;
            project.validate_paged()?;
            let mut keys = Vec::with_capacity(project.scenes.len());
            let mut size = project.scenes.len().saturating_sub(1);
            let mut lookup = db.prepare_cached(LOOKUP)?;
            let mut insert = db.prepare_cached(INSERT)?;
            for scene in &project.scenes {
                let bytes = serde_json::to_vec(scene).map_err(|_| Corrupt)?;
                if bytes.len() > paged::SCENE {
                    return Err(Invalid("A scene exceeds 4 MiB"));
                }
                size += bytes.len();
                let digest = Sha256::digest(&bytes).into();
                put_group(&mut lookup, &mut insert, &id, &digest, &bytes)?;
                keys.push(digest);
            }
            (project, keys, size)
        };
        if keys.len() != restored.scenes.len() {
            return Err(Corrupt);
        }
        self.require_media(&restored, caller)?;
        let scenes = std::mem::take(&mut restored.scenes);
        let positions: HashMap<_, _> = scenes
            .iter()
            .enumerate()
            .map(|(i, scene)| (scene.id.as_str(), i))
            .collect();
        self.protect_script_restore(&id, caller, |scene| {
            let row = &before.rows[*before.positions.get(scene)?];
            let pos = positions.get(scene).copied();
            Some((
                pos.is_none_or(|i| keys[i] != row.digest),
                pos.is_none_or(|i| scenes[i].omitted),
            ))
        })?;
        restored.revision = revision;
        self.advance(&mut restored)?;
        let encoded = restored.encoded()?;
        if encoded.len() > paged::METADATA || encoded.len() + scene_bytes > paged::TOTAL {
            return Err(Invalid("Restored revision exceeds the script limit"));
        }
        let mut body = paged::start_manifest(&encoded, keys.len())?;
        for key in &keys {
            body.extend_from_slice(key);
        }
        body.extend_from_slice(&encoded);
        let blob = encode_manifest(db, &id, &body, true)?;
        let entries: Vec<_> = scenes
            .iter()
            .enumerate()
            .map(|(i, s)| Entry::new(s, i, 0))
            .collect();
        super::write(db, super::TABLE, &id, &blob, &entries)?;
        let mode = Commit::Restore(from_revision);
        self.publish_head(&restored, mode)?;
        // Both headers are scene-free. The revision row, attribution and
        // line range are written here. Full scene events follow below.
        self.record_revision(&restored, Some(&old), mode, caller, &blob)?;

        let old_names: HashMap<_, _> = old.characters.iter().map(|c| (&c.id, &c.name)).collect();
        let renamed = old_names.len() != restored.characters.len()
            || restored
                .characters
                .iter()
                .any(|c| old_names.get(&c.id) != Some(&&c.name));
        let changed = |i: usize| {
            renamed
                || before
                    .positions
                    .get(&scenes[i].id)
                    .is_none_or(|&j| before.rows[j].digest != keys[i])
        };
        let mut destinations = HashMap::new();
        for (i, scene) in scenes.iter().enumerate().filter(|(i, _)| changed(*i)) {
            for key in scene
                .blocks
                .iter()
                .map(|b| &b.id)
                .chain(scene.choices.iter().map(|c| &c.id))
            {
                destinations.insert(key.as_str(), i);
            }
        }
        let read = |key: &Key| -> Result<Scene> {
            let mut q = db.prepare_cached(LOOKUP)?;
            let bytes = read_scene(&mut q, &id, key, paged::SCENE)?.ok_or(Corrupt)?;
            serde_json::from_slice(&bytes).map_err(|_| Corrupt)
        };
        let original = before
            .rows
            .iter()
            .filter(|row| {
                positions
                    .get(row.entry.id.as_str())
                    .is_none_or(|&i| changed(i))
            })
            .map(|row| match &mut full_scenes {
                Some(scenes) => scenes.remove(&row.entry.id).ok_or(Corrupt),
                None => read(&row.digest),
            });
        crate::line_history::record_restored_scenes(
            db,
            &old,
            &restored,
            original,
            destinations,
            |i| read(&keys[i]),
        )?;
        Ok(
            json!({"id":id,"revision":restored.revision,"title":restored.title,"paged":true,"updatedAt":restored.updated_at}),
        )
    }
}
