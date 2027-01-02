use crate::{
    Caller, Error, Result, access, assets, bookmarks, card_order, editions, history, line_history,
    model::{MAX_BYTES, Project, Scene},
    project_media, recording, reviews, story_tests, views,
};
use incremental::Attempt;
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    path::Path,
    time::Duration,
};

mod incremental;
pub(crate) mod scenes;
#[cfg(test)]
mod tests;

struct SavedHead {
    updated_at: i64,
    blob: Vec<u8>,
}

struct Head {
    updated_at: i64,
    document: scenes::Document,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct SceneSave {
    id: String,
    revision: i64,
    scenes: Vec<Scene>,
    #[serde(default)]
    reconcile: bool,
}

pub struct Store(pub(super) Connection, ScriptCache);

#[derive(Default)]
struct ScriptCache {
    edits: RefCell<incremental::Cache>,
    text: RefCell<scenes::directory::TextIndex>,
    directory: RefCell<Option<scenes::directory::Cached>>,
    workload: RefCell<Option<scenes::directory::workload::Cache>>,
    dialogue_checkpoint: RefCell<Option<scenes::directory::DialogueCheckpoint>>,
    revisions: RefCell<Vec<std::sync::Arc<scenes::directory::revisions::Index>>>,
    references: RefCell<scenes::directory::revisions::References>,
    non_script_rows: Cell<u64>,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub(super) enum Commit {
    Save,
    Restore(i64),
    RestoreText(i64),
    Suggestion(i64),
    Merge(i64),
    Recording(i64),
    Archive,
    Unarchive,
}

fn decode(id: &str, revision: i64, data: &[u8]) -> Result<Project> {
    let project: Project = serde_json::from_slice(data).map_err(|_| Error::Corrupt)?;
    // Authorization is scoped to the requested row. A mismatched backup
    // or damaged revision must never redirect a read or a restore.
    if project.id != id || project.revision != revision {
        return Err(Error::Corrupt);
    }
    Ok(project)
}

// Only a byte-for-byte canonical snapshot can supply exact size deltas
// for a partial save. Older encodings still support the full save path.
fn verified_snapshot(
    id: &str,
    revision: i64,
    document: &scenes::Document,
) -> Result<(Project, bool)> {
    let project = decode(id, revision, &document.data)?;
    project.validate_contents().map_err(|_| Error::Corrupt)?;
    let encoded = project.encoded().map_err(|_| Error::Corrupt)?;
    if encoded.len() > MAX_BYTES {
        return Err(Error::Corrupt);
    }
    Ok((
        project,
        !document.keys.is_empty() && encoded == document.data,
    ))
}

impl Store {
    pub(crate) fn from_connection(db: Connection) -> Self {
        Self(db, ScriptCache::default())
    }

    fn script_changes(&self) -> u64 {
        self.0.total_changes() - self.1.non_script_rows.get()
    }

    // SQLite's total_changes includes trigger and foreign key side effects.
    // Exclude only direct row counts returned by execute for reviews,
    // membership, scene receipts, recordings and story tests. Both counters
    // include rolled-back statements.
    // Neither the text index nor a verified script holds permission decisions.
    pub(super) fn record_non_script_rows(&self, count: usize) {
        let rows = &self.1.non_script_rows;
        rows.set(rows.get() + count as u64);
    }

    pub(super) fn write_review_row(&self, sql: &str, params: impl rusqlite::Params) -> Result<()> {
        if self.0.execute(sql, params)? != 1 {
            return Err(Error::CorruptReview);
        }
        self.record_non_script_rows(1);
        Ok(())
    }

    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let db = Connection::open(path)?;
        db.busy_timeout(Duration::from_secs(5))?;
        db.execute_batch(
            "PRAGMA journal_mode = WAL;
             PRAGMA foreign_keys = ON;
             CREATE TABLE IF NOT EXISTS projects (
                id TEXT PRIMARY KEY,
                revision INTEGER NOT NULL,
                archived INTEGER NOT NULL DEFAULT 0
             );
             CREATE TABLE IF NOT EXISTS revisions (
                id TEXT REFERENCES projects(id),
                revision INTEGER NOT NULL,
                title TEXT NOT NULL,
                updated_at INTEGER NOT NULL,
                document BLOB NOT NULL,
                PRIMARY KEY (id, revision)
             );
             CREATE TABLE IF NOT EXISTS media (
                hash TEXT PRIMARY KEY NOT NULL,
                mime TEXT NOT NULL,
                data BLOB NOT NULL
             );",
        )?;
        history::init(&db)?;
        editions::init(&db)?;
        line_history::init(&db)?;
        reviews::init(&db)?;
        views::init(&db)?;
        bookmarks::init(&db)?;
        crate::alternates::init(&db)?;
        crate::cuts::init(&db)?;
        card_order::init(&db)?;
        story_tests::init(&db)?;
        crate::runtime::responses::tests::init(&db)?;
        crate::sides::init(&db)?;
        crate::draft::init(&db)?;
        crate::assignments::init(&db)?;
        crate::scene_reviews::init(&db)?;
        scenes::directory::receipts::init(&db)?;
        crate::project_templates::library::init(&db)?;
        recording::init(&db)?;
        access::init(&db)?;
        project_media::init(&db)?;
        Ok(Self::from_connection(db))
    }

    /// Open once during server startup. A separate WAL reader can serve
    /// committed scenes while the writer is copying a large project. In-memory
    /// and temporary databases have no independent file to reopen.
    pub fn script_reader(&self) -> Result<Option<Self>> {
        let Some(path) = self.0.path().filter(|name| !name.is_empty()) else {
            return Ok(None);
        };
        let journal: String = self
            .0
            .pragma_query_value(None, "journal_mode", |row| row.get(0))?;
        if !journal.eq_ignore_ascii_case("wal") {
            return Ok(None);
        }
        // Open the path resolved by the writer, never a path from a request.
        // Do not run initializers or allow creation of a missing database.
        Self::open_read_only(path).map(Some)
    }

    /// Open an existing, initialized workspace without migrations or write access.
    /// The normal authorization checks still run inside each command.
    pub fn open_read_only(path: impl AsRef<Path>) -> Result<Self> {
        let flags =
            rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY | rusqlite::OpenFlags::SQLITE_OPEN_NO_MUTEX;
        let reader = Connection::open_with_flags(path, flags)?;
        reader.busy_timeout(Duration::from_secs(5))?;
        reader.pragma_update(None, "foreign_keys", true)?;
        Ok(Self::from_connection(reader))
    }

    pub(super) fn list(&self, archived: bool) -> Result<Value> {
        let mut query = self.0.prepare(
            "SELECT id, revision, title, updated_at, substr(document,1,8)
             FROM projects JOIN revisions USING (id, revision)
             WHERE archived = ?1 ORDER BY updated_at DESC, title, id",
        )?;
        let rows = query.query_map([archived], |row| {
            let mut info = json!({
                "id": row.get::<_, String>(0)?,
                "revision": row.get::<_, i64>(1)?,
                "title": row.get::<_, String>(2)?,
                "updatedAt": row.get::<_, i64>(3)?,
            });
            if scenes::paged::is_paged(&row.get::<_, Vec<u8>>(4)?) {
                info["paged"] = json!(true);
            }
            Ok(info)
        })?;
        Ok(Value::Array(rows.collect::<rusqlite::Result<_>>()?))
    }

    pub(super) fn read(&self, id: &str, revision: Option<i64>) -> Result<Project> {
        if let Some(version) = revision {
            let (_, bytes) = self.revision_bytes(id, Some(version), false)?;
            if scenes::paged::is_paged(&bytes) {
                // An explicit historical read may cross a storage boundary.
                // Never expose the paged head as an editable full document.
                let (current, prefix) = self.0.query_row(
                    "SELECT revision, substr(document,1,8) FROM projects JOIN revisions USING (id,revision) WHERE id=?1",
                    [id], |r| Ok((r.get::<_,i64>(0)?,r.get::<_,Vec<u8>>(1)?)),
                )?;
                if version < current && !scenes::paged::is_paged(&prefix) {
                    return self.historical_script(id, version, &bytes);
                }
            }
            let document = scenes::unpack(&self.0, id, &bytes)?;
            return Ok(verified_snapshot(id, version, &document)?.0);
        }
        self.snapshot(id, None, false)
    }

    // An oversized historical script cannot be returned as an editable project.
    // Callers that can use bounded reads opt in to a revision pointer.
    pub(super) fn revision_preview(&self, id: &str, revision: i64) -> Result<Value> {
        match self.read(id, Some(revision)) {
            Ok(project) => Ok(json!(project)),
            Err(Error::Invalid(_))
                if scenes::paged::is_paged(&self.revision_bytes(id, Some(revision), true)?.1) =>
            {
                Ok(json!({"paged":true,"revision":revision,"id":id}))
            }
            Err(err) => Err(err),
        }
    }

    /// Only expose the active head to reviewers, even during an archive operation.
    pub fn review_project(&self, id: &str) -> Result<Value> {
        let tx = self.begin("get")?;
        self.require_unmanaged()?;
        let project = self.active_snapshot(id, true)?;
        tx.commit()?;
        Ok(json!(project))
    }

    // Review accounts can read current paged scenes, never the writing
    // commands, cast catalogue or historical scene retrieval. Preserve the
    // same floor-plan exclusions as an ordinary review snapshot.
    pub(super) fn read_paged_review(&self, action: &str, payload: Value) -> Result<Value> {
        let id = payload["id"].as_str().ok_or(Error::Forbidden)?;
        let prefix = self
            .0
            .query_row(
                "SELECT substr(r.document,1,8) FROM projects p JOIN revisions r USING(id,revision)
             WHERE p.id=?1 AND p.archived=0",
                [id],
                |r| r.get::<_, Vec<u8>>(0),
            )
            .optional()?;
        if !prefix.is_some_and(|blob| scenes::paged::is_paged(&blob)) {
            return Err(Error::Forbidden);
        }
        match action {
            "scriptPage" => self.script_page(payload, true),
            "scriptScene" => {
                let mut result = self.script_scene(payload, true)?;
                let scene = result["scene"].as_object_mut().ok_or(Error::Corrupt)?;
                if scene
                    .remove("floorId")
                    .is_some_and(|floor| floor.as_str().is_some_and(|s| !s.is_empty()))
                {
                    scene.remove("pin");
                }
                Ok(result)
            }
            _ => Err(Error::Forbidden),
        }
    }

    pub(super) fn active_snapshot(&self, id: &str, reviewer: bool) -> Result<Project> {
        let mut project = self.snapshot(id, None, true)?;
        if reviewer {
            project.writing_terms = None;
            project.character_arcs = None;
            project.world_tracks = None;
            project.responses = None;
            project.floors = None;
            project.map_marks = None;
            for scene in &mut project.scenes {
                if scene.floor_id.take().is_some_and(|id| !id.is_empty()) {
                    // This pin has no meaning on the default plan.
                    scene.pin = None;
                }
            }
        }
        Ok(project)
    }

    fn revision_bytes(
        &self,
        id: &str,
        revision: Option<i64>,
        active_only: bool,
    ) -> Result<(i64, Vec<u8>)> {
        self.0
            .query_row(
                "SELECT r.revision, r.document FROM projects p JOIN revisions r
                 ON r.id = p.id AND r.revision = COALESCE(?2, p.revision)
                 WHERE p.id = ?1 AND (NOT ?3 OR p.archived = 0)",
                params![id, revision, active_only],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?
            .ok_or(Error::NotFound)
    }

    pub(super) fn snapshot(
        &self,
        id: &str,
        revision: Option<i64>,
        active_only: bool,
    ) -> Result<Project> {
        let (stored_revision, bytes) = self.revision_bytes(id, revision, active_only)?;
        let document = scenes::unpack(&self.0, id, &bytes)?;
        let (project, canonical) = verified_snapshot(id, stored_revision, &document)?;
        if revision.is_none() && canonical {
            self.remember(&project, &bytes, document.data.len())?;
        }
        Ok(project)
    }

    // Replace existing scenes by identity under the same immediate transaction
    // as a full save. Reordering, adding and removing scenes require a full
    // document. A stale write requires explicit support for receiving the
    // other authors' scenes, and a verified comparison with its stored base.
    pub(super) fn save_scenes(&self, input: SceneSave, caller: Caller<'_>) -> Result<Value> {
        self.save_scene_batch(input, caller, None)
    }

    // Wording tools reconstruct every edit from stored scenes, queries
    // or proposals. Never accept client-provided scenes on this path.
    pub(crate) fn save_paged_wording(
        &self,
        id: &str,
        revision: i64,
        scenes: Vec<Scene>,
        caller: Caller<'_>,
    ) -> Result<Value> {
        self.save_reviewed_wording(id, revision, scenes, caller, None)
    }

    pub(crate) fn save_reviewed_wording(
        &self,
        id: &str,
        revision: i64,
        scenes: Vec<Scene>,
        caller: Caller<'_>,
        source: Option<i64>,
    ) -> Result<Value> {
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(Error::NotFound)?;
        self.verified_paged(id, revision, &head)?;
        let changes = scenes.into_iter().map(|s| (s.id.clone(), s)).collect();
        match self.try_scene_save(
            id,
            revision,
            &head,
            &changes,
            caller,
            source.map_or(incremental::Edit::Scene, incremental::Edit::Suggestion),
        )? {
            Attempt::Saved(receipt) => Ok(receipt),
            _ => Err(Error::Corrupt),
        }
    }

    // Only the screenplay editor can submit two paged scenes. It rebuilds
    // both from their server originals before publishing one revision.
    fn save_scene_batch(
        &self,
        input: SceneSave,
        caller: Caller<'_>,
        placements: Option<&scenes::directory::paragraph_links::Links>,
    ) -> Result<Value> {
        if input.revision < 1 || input.scenes.is_empty() {
            return Err(Error::Invalid("Expected a revision and changed scenes"));
        }
        let revision = if input.reconcile {
            self.0
                .query_row(
                    "SELECT revision FROM projects WHERE id = ?1",
                    [&input.id],
                    |row| row.get::<_, i64>(0),
                )
                .optional()?
                .ok_or(Error::NotFound)?
        } else {
            input.revision
        };
        let head = self
            .load_head(&input.id, revision, Commit::Save)?
            .ok_or(Error::NotFound)?;
        let paged = scenes::paged::is_paged(&head.blob);
        let limit = if placements.is_some() { 2 } else { 1 };
        if paged && (revision != input.revision || input.scenes.len() > limit) {
            return Err(if revision != input.revision {
                Error::Conflict
            } else {
                Error::Invalid("Save one scene at a time in a paged script")
            });
        }
        let mut changes = HashMap::with_capacity(input.scenes.len());
        for scene in input.scenes {
            if changes.insert(scene.id.clone(), scene).is_some() {
                return Err(Error::Invalid("Duplicate scene in save"));
            }
        }
        let incoming = if revision != input.revision {
            Some(scenes::reconcile::incoming(
                self,
                &input.id,
                input.revision,
                revision,
                &head.blob,
                &changes,
            )?)
        } else {
            None
        };
        let reconciling = incoming.is_some();
        let receipt = |mut saved: Value| {
            if let Some(scenes) = incoming {
                saved["incoming"] = json!(scenes);
            }
            saved
        };
        let edit = if reconciling {
            incremental::Edit::Reconcile
        } else if let Some(links) = placements {
            incremental::Edit::Writing(links)
        } else {
            incremental::Edit::Scene
        };
        let patch = || self.try_scene_save(&input.id, revision, &head, &changes, caller, edit);
        let cold = match patch()? {
            Attempt::Saved(saved) => return Ok(receipt(saved)),
            Attempt::Unverified => true,
            Attempt::Full => false,
        };
        if paged {
            if cold {
                let checked =
                    scenes::paged::verify(&self.0, &input.id, revision, &head.blob, |_| Ok(()))?;
                self.remember_paged(&checked, &head.blob)?;
                if let Attempt::Saved(saved) = patch()? {
                    return Ok(receipt(saved));
                }
            }
            return Err(Error::Invalid(
                "This change requires the full script editor",
            ));
        }
        let current = self.unpack_head(&input.id, &head)?;
        let (mut project, canonical) = verified_snapshot(&input.id, revision, &current.document)?;
        // A first edit from the reader has no prior full-project read. Use
        // the validation above once, inside the same immediate transaction.
        // Structural edits can still fall through with the decoded project.
        if cold && canonical {
            self.remember(&project, &head.blob, current.document.data.len())?;
            if let Attempt::Saved(saved) = patch()? {
                return Ok(receipt(saved));
            }
        }
        for scene in &mut project.scenes {
            if let Some(next) = changes.remove(&scene.id) {
                if reconciling {
                    scenes::reconcile::check_edit(scene, &next)?;
                }
                *scene = next;
            }
        }
        if let Some(links) = placements {
            links.apply(&mut project)?;
        }
        if !changes.is_empty() {
            return Err(Error::Invalid("Unknown scene in save"));
        }
        project.validate()?;
        let saved = self.persist(project, Commit::Save, caller, Some(current))?;
        Ok(receipt(
            json!({"id":saved.id,"revision":saved.revision,"updatedAt":saved.updated_at}),
        ))
    }

    pub(super) fn write(
        &self,
        project: Project,
        mode: Commit,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let current = self.save_head(&project.id, project.revision, mode)?;
        self.persist(project, mode, caller, current)
            .map(|saved| json!(saved))
    }

    // Reserve the head in the caller's immediate transaction. Check the
    // revision before decoding a potentially large document. Scene edits
    // and complete saves both reuse this verified base until commit.
    fn save_head(&self, id: &str, revision: i64, mode: Commit) -> Result<Option<Head>> {
        self.load_head(id, revision, mode)?
            .map(|head| self.unpack_head(id, &head))
            .transpose()
    }

    fn unpack_head(&self, id: &str, head: &SavedHead) -> Result<Head> {
        Ok(Head {
            updated_at: head.updated_at,
            document: scenes::unpack(&self.0, id, &head.blob)?,
        })
    }

    fn load_head(&self, id: &str, revision: i64, mode: Commit) -> Result<Option<SavedHead>> {
        let mut stmt = self.0.prepare_cached(
            "SELECT revision, archived, updated_at, document
             FROM projects JOIN revisions USING (id, revision) WHERE id = ?1",
        )?;
        let mut rows = stmt.query([id])?;
        let Some(row) = rows.next()? else {
            if revision != 0 || mode != Commit::Save {
                return Err(Error::NotFound);
            }
            return Ok(None);
        };
        if row.get::<_, i64>(0)? != revision
            || row.get::<_, bool>(1)? != (mode == Commit::Unarchive)
        {
            return Err(Error::Conflict);
        }
        let bytes = row.get_ref(3)?.as_blob().map_err(|_| Error::Corrupt)?;
        Ok(Some(SavedHead {
            updated_at: row.get(2)?,
            blob: bytes.to_vec(),
        }))
    }

    fn persist(
        &self,
        mut project: Project,
        mode: Commit,
        caller: Caller<'_>,
        current: Option<Head>,
    ) -> Result<Project> {
        let tx = &self.0;
        self.require_media(&project, caller)?;
        let (previous, verified) = if let Some(head) = current {
            project.updated_at = head.updated_at;
            if matches!(mode, Commit::Save | Commit::Merge(_) | Commit::Recording(_))
                && project.encoded()? == head.document.data
            {
                return Ok(project);
            }
            (
                Some(decode(&project.id, project.revision, &head.document.data)?),
                head.document.keys,
            )
        } else {
            (None, Default::default())
        };
        if mode == Commit::Save
            && let Some(previous) = &previous
        {
            crate::merge::approvals::on_save(previous, &mut project);
        }
        self.advance(&mut project)?;
        let data = project.encoded()?;
        if data.len() > MAX_BYTES {
            return Err(Error::Invalid("Project exceeds 8 MiB"));
        }
        self.publish_head(&project, mode)?;
        let bytes = scenes::pack(tx, &project, &data, &verified)?;
        self.record_revision(&project, previous.as_ref(), mode, caller, &bytes)?;
        if mode == Commit::Save && scenes::grouped(&bytes) {
            project.validate_contents()?;
            self.remember(&project, &bytes, data.len())?;
        }
        Ok(project)
    }

    fn advance(&self, project: &mut Project) -> Result<()> {
        project.revision = project.revision.checked_add(1).ok_or(Error::Corrupt)?;
        project.updated_at = self.0.query_row(
            "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
            [],
            |r| r.get(0),
        )?;
        Ok(())
    }

    fn require_media(&self, project: &Project, caller: Caller<'_>) -> Result<()> {
        let tx = &self.0;
        if let Caller::Managed(actor) = caller {
            for asset in project.assets.as_deref().unwrap_or_default() {
                if !project_media::allowed(tx, actor, &asset.hash)? {
                    return Err(Error::Invalid(
                        "Media is missing or does not match the project",
                    ));
                }
            }
        }
        assets::require_files(tx, project.assets.as_deref().unwrap_or_default())?;
        Ok(())
    }

    fn publish_head(&self, project: &Project, mode: Commit) -> Result<()> {
        let tx = &self.0;
        tx.execute(
            "INSERT INTO projects(id, revision, archived) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET revision = excluded.revision, archived = excluded.archived",
            params![project.id, project.revision, mode == Commit::Archive]
        )?;
        Ok(())
    }

    fn record_revision(
        &self,
        project: &Project,
        previous: Option<&Project>,
        mode: Commit,
        caller: Caller<'_>,
        bytes: &[u8],
    ) -> Result<()> {
        if let Some(base) = previous {
            self.protect_scenes(base, project, mode, caller)?;
        }
        let tx = &self.0;
        tx.execute(
            "INSERT INTO revisions(id, revision, title, updated_at, document)
             VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                project.id,
                project.revision,
                project.title,
                project.updated_at,
                bytes
            ],
        )?;
        history::record(tx, project, mode, caller)?;
        line_history::record(tx, project, previous)?;
        if let Caller::Managed(actor) = caller {
            if project.revision == 1 {
                access::create_owner(tx, actor, &project.id)?;
            }
            project_media::record(tx, project)?;
        }
        Ok(())
    }
}
