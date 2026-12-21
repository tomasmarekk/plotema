//! A fully validated, canonical revision gives us a proof of the invariants
//! outside the edited scenes. Keep the validation index for a single head.
//! Never deserialize this proof from the workspace or accept it from a caller.
mod branches;
mod cast;

use super::{
    Commit, SavedHead, Store,
    scenes::{
        self,
        directory::{Batch, ExpectedPages},
        paged,
    },
};
use crate::{
    Caller,
    Error::{Corrupt, Invalid},
    Result,
    model::{MAX_BYTES, MAX_LINES, PAGED_LINES, Project, Scene},
    production::Schema,
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex, TryLockError, mpsc},
    time::Duration,
};

#[derive(Clone, PartialEq)]
pub(super) struct Stamp {
    manifest: [u8; 32],
    local: u64,
    external: i64,
}

impl Stamp {
    pub(super) fn same_manifest(&self, other: &Self) -> bool {
        self.manifest == other.manifest
    }

    pub(super) fn read(store: &Store, blob: &[u8]) -> Result<Self> {
        // Called inside the transaction containing the head read or write.
        Ok(Self {
            manifest: Sha256::digest(blob).into(),
            local: store.script_changes(),
            external: store
                .0
                .pragma_query_value(None, "data_version", |r| r.get(0))?,
        })
    }
}

// One speculative job per store. Only an explicit editor request starts it.
// A client-supplied revision alone can never install a proof.
#[derive(Default)]
pub(super) struct Cache {
    verified: Option<Verified>,
    pending: Option<Preparation>,
    reader: Option<BatchReader>,
}

type BatchReader = Arc<dyn Fn(&paged::Scan) -> ReadBatch + Send + Sync>;

enum ReadBatch {
    Records(Vec<Vec<u8>>),
    Busy,
    Stale,
}

struct Preparation {
    project: String,
    revision: i64,
    stamp: Stamp,
    saving: mpsc::Sender<()>,
    job: std::thread::JoinHandle<Result<PreparationResult>>,
}

enum PreparationResult {
    Ready(Box<(Verified, ExpectedPages)>),
    Prefix(Box<paged::Scan>),
    Stale,
}

impl Preparation {
    // A save already holds the workspace lock. Wake a waiting worker before
    // joining it so the caller can finish the remaining records itself.
    fn join(self) -> Option<Result<PreparationResult>> {
        let _ = self.saving.send(());
        self.job.join().ok()
    }
}

fn prepare(
    mut scan: paged::Scan,
    stamp: Stamp,
    reader: Option<BatchReader>,
    saving: mpsc::Receiver<()>,
) -> Result<PreparationResult> {
    while !scan.complete() {
        let Some(read) = &reader else {
            return Ok(PreparationResult::Prefix(Box::new(scan)));
        };
        match read(&scan) {
            ReadBatch::Records(groups) => scan.advance(groups)?,
            ReadBatch::Stale => return Ok(PreparationResult::Stale),
            ReadBatch::Busy => match saving.recv_timeout(Duration::from_millis(20)) {
                Ok(()) => return Ok(PreparationResult::Prefix(Box::new(scan))),
                Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(PreparationResult::Stale),
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
            },
        }
    }
    Ok(PreparationResult::Ready(Box::new(proof(
        scan.finish()?,
        stamp,
    ))))
}

fn proof(checked: paged::Checked, stamp: Stamp) -> (Verified, ExpectedPages) {
    let pages = ExpectedPages::new(&checked.project);
    let verified = Verified::new(&checked.project, stamp, checked.size, Some(checked.source));
    (verified, pages)
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
}

pub(super) struct Verified {
    stamp: Stamp,
    project: String,
    revision: i64,
    size: usize,
    // Only paged snapshots have a separate translation-free budget.
    source: Option<usize>,
    pub(super) positions: HashMap<String, usize>,
    lines: HashMap<String, Arc<str>>,
    pub(super) branches: branches::Index,
    pub(super) cast: cast::Index,
    // Direct scene links are immutable under paged text edits. Use scene IDs
    // so moves never change membership. Story beats live in the header.
    pub(super) story_scenes: HashMap<String, Vec<String>>,
}

#[derive(Clone, Copy)]
pub(super) enum Edit<'a> {
    Scene,
    Writing(&'a scenes::directory::paragraph_links::Links),
    Reconcile,
    RestoreText(i64),
    Suggestion(i64),
    Storyboard(&'a [crate::assets::Asset]),
    Choice {
        added: &'a [crate::logic::Variable],
        stale: bool,
    },
}

pub(super) enum Attempt {
    Unverified,
    Full,
    Saved(Value),
}

fn ids(project: &Project) -> impl Iterator<Item = &str> {
    project.scenes.iter().flat_map(|scene| {
        scene
            .blocks
            .iter()
            .map(|b| b.id.as_str())
            .chain(scene.choices.iter().map(|c| c.id.as_str()))
    })
}

// Keep one shared scene ID per set of lines. Reordering updates only
// positions, while editing a scene replaces its own block and choice IDs.
fn index_lines(lines: &mut HashMap<String, Arc<str>>, project: &Project) {
    for scene in &project.scenes {
        let owner: Arc<str> = scene.id.as_str().into();
        for id in scene
            .blocks
            .iter()
            .map(|b| &b.id)
            .chain(scene.choices.iter().map(|c| &c.id))
        {
            lines.insert(id.clone(), owner.clone());
        }
    }
}

pub(super) fn local_change(old: &Scene, new: &Scene) -> bool {
    // Changes to the global numbering, maps, story bible, picture track
    // or choice identities and dependencies require whole-project validation.
    if old.id != new.id
        || old.production_number != new.production_number
        || old.omitted != new.omitted
        || old.shots != new.shots
        || old.storyline_ids != new.storyline_ids
        || old.cast_ids != new.cast_ids
        || old.location_id != new.location_id
        || old.floor_id != new.floor_id
        || old.asset_ids != new.asset_ids
        || old.pin != new.pin
        || old.choices.len() != new.choices.len()
        || old
            .choices
            .iter()
            .zip(&new.choices)
            .any(|(a, b)| a.id != b.id || a.prior != b.prior)
    {
        return false;
    }
    true
}

// A line may not leave its original scene while an editorial record
// relies on that location. Unrelated records do not constrain the edit.
fn loses_anchor(before: &Project, after: &Project) -> bool {
    if before.storylines.is_none() && before.facts.is_none() && before.world_tracks.is_none() {
        return false;
    }
    let mut missing = HashSet::new();
    for (old, new) in before.scenes.iter().zip(&after.scenes) {
        if old
            .blocks
            .iter()
            .map(|b| &b.id)
            .eq(new.blocks.iter().map(|b| &b.id))
        {
            continue;
        }
        let kept: HashSet<_> = new.blocks.iter().map(|b| &b.id).collect();
        missing.extend(
            old.blocks
                .iter()
                .filter(|b| !kept.contains(&b.id))
                .map(|b| b.id.as_str()),
        );
    }
    let linked = |id: Option<&str>| id.is_some_and(|id| missing.contains(id));
    !missing.is_empty()
        && (after
            .storylines
            .iter()
            .flatten()
            .flat_map(|s| &s.beats)
            .any(|b| linked(b.anchored(crate::bible::AnchorKind::Line)))
            || after
                .facts
                .iter()
                .flatten()
                .flat_map(|f| &f.events)
                .any(|e| linked(e.block_id.as_deref()))
            || after
                .world_tracks
                .iter()
                .flatten()
                .flat_map(|t| &t.events)
                .any(|e| linked(e.block_id.as_deref())))
}

impl Verified {
    pub(super) fn line_position(&self, id: &str) -> Option<usize> {
        self.lines
            .get(id)
            .and_then(|owner| self.positions.get(owner.as_ref()).copied())
    }
    pub(super) fn dimensions(&self) -> (usize, usize) {
        (self.size, self.lines.len())
    }

    // Recording edits leave identities, relationships and cast credits intact.
    // Account for the original scene bytes and translation-free bytes separately.
    pub(super) fn recorded(
        &mut self,
        store: &Store,
        blob: &[u8],
        revision: i64,
        bytes: (usize, usize),
        sources: (usize, usize),
    ) -> Result<()> {
        let total = self.size.checked_sub(bytes.0).ok_or(Corrupt)? + bytes.1;
        let source = self
            .source
            .ok_or(Corrupt)?
            .checked_sub(sources.0)
            .ok_or(Corrupt)?
            + sources.1;
        if total > paged::TOTAL || source > paged::SOURCE {
            return Err(Invalid(
                "Paged script exceeds the script or source size limit",
            ));
        }
        self.stamp = Stamp::read(store, blob)?;
        self.revision = revision;
        self.size = total;
        self.source = Some(source);
        Ok(())
    }

    // Reordering never changes an existing scene. Only a freshly created
    // action paragraph can add bytes or identities to the verified head.
    pub(super) fn ordered(
        &mut self,
        store: &Store,
        blob: &[u8],
        delta: &Project,
        old_metadata: usize,
        new_metadata: usize,
        added: usize,
    ) -> Result<()> {
        let size = self.size.checked_sub(old_metadata).ok_or(Corrupt)?
            + new_metadata
            + added
            + usize::from(added != 0);
        let source = self.source.ok_or(Corrupt)? + added;
        if size > paged::TOTAL || source > paged::SOURCE {
            return Err(Invalid(
                "Paged script exceeds the script or source size limit",
            ));
        }
        self.stamp = Stamp::read(store, blob)?;
        self.revision = delta.revision;
        self.size = size;
        self.source = Some(source);
        index_lines(&mut self.lines, delta);
        Ok(())
    }

    fn new(project: &Project, stamp: Stamp, size: usize, source: Option<usize>) -> Self {
        let count = project
            .scenes
            .iter()
            .map(|s| s.blocks.len() + s.choices.len())
            .sum();
        let mut lines = HashMap::with_capacity(count);
        index_lines(&mut lines, project);
        let mut story_scenes = HashMap::<String, Vec<String>>::new();
        if source.is_some() {
            for scene in &project.scenes {
                for id in scene.storyline_ids.iter().flatten() {
                    story_scenes
                        .entry(id.clone())
                        .or_default()
                        .push(scene.id.clone());
                }
            }
        }
        Self {
            stamp,
            project: project.id.clone(),
            revision: project.revision,
            size,
            source,
            positions: project
                .scenes
                .iter()
                .enumerate()
                .map(|(i, s)| (s.id.clone(), i))
                .collect(),
            lines,
            branches: branches::Index::new(project, source.is_some()),
            cast: cast::Index::new(project, source.is_some()),
            story_scenes,
        }
    }

    pub(super) fn validate(&self, before: &Project, after: &Project) -> Result<bool> {
        if before
            .scenes
            .iter()
            .zip(&after.scenes)
            .any(|(a, b)| !local_change(a, b))
            || loses_anchor(before, after)
        {
            return Ok(false);
        }
        self.validate_lines(before, after)
    }

    pub(super) fn paged_source_size(&self) -> Result<usize> {
        self.source.ok_or(Corrupt)
    }

    // The parser can add siblings with links to one another. Only the
    // original destination and these new records are present in the preview.
    pub(super) fn validate_insert_preview(&self, before: &Project, after: &Project) -> Result<()> {
        after.validate_screenplay()?;
        let added = after.scenes.get(1..).ok_or(Corrupt)?;
        if self.positions.len() + added.len() > crate::model::PAGED_SCENES {
            return Err(Invalid("A paged script needs 1 to 20,000 scenes"));
        }
        let targets: HashSet<_> = added.iter().map(|s| s.id.as_str()).collect();
        if targets.len() != added.len() || targets.iter().any(|id| self.positions.contains_key(*id))
        {
            return Err(Invalid("Duplicate ID"));
        }
        self.validate_project_lines(before, after, |id| {
            self.positions.contains_key(id) || targets.contains(id)
        })
        .map(drop)
    }

    fn validate_lines(&self, before: &Project, after: &Project) -> Result<bool> {
        self.validate_project_lines(before, after, |id| self.positions.contains_key(id))
    }

    fn validate_project_lines(
        &self,
        before: &Project,
        after: &Project,
        target: impl Fn(&str) -> bool,
    ) -> Result<bool> {
        let previous: HashSet<_> = ids(before).collect();
        let mut lines = HashSet::new();
        let speakers = after.characters.iter().map(|c| c.id.as_str()).collect();
        let schema = Schema::new(after.line_fields.as_deref().unwrap_or_default())?;
        let variables = after.variables();
        let audio = after
            .assets
            .iter()
            .flatten()
            .filter(|f| f.mime.starts_with("audio/"))
            .map(|f| f.id.as_str())
            .collect();
        for scene in &after.scenes {
            scene.validate_title()?;
            for timing in scene.blocks.iter().filter_map(|b| b.timing.as_ref()) {
                timing.validate(&audio)?;
            }
            scene.validate_lines(&mut lines, &speakers, &schema, &variables, &target)?;
        }
        if self
            .lines
            .len()
            .checked_sub(previous.len())
            .ok_or(Corrupt)?
            + lines.len()
            > if self.source.is_some() {
                PAGED_LINES
            } else {
                MAX_LINES
            }
        {
            if self.source.is_some() {
                return Err(Invalid("Paged script exceeds 400,000 blocks and choices"));
            }
            return Err(Invalid("Project exceeds 100,000 blocks and choices"));
        }
        if lines
            .difference(&previous)
            .any(|id| self.lines.contains_key(*id))
        {
            return Err(Invalid("Duplicate ID"));
        }
        Ok(true)
    }
}

impl Store {
    /// Allow a script check to read further batches when this store's owning
    /// mutex is idle. The worker retains no strong reference to the workspace.
    /// The selector must return the same store that registered the reader.
    pub fn enable_script_prefetch<T: Send + 'static>(
        &mut self,
        owner: &Arc<Mutex<T>>,
        select: fn(&T) -> Option<&Store>,
    ) {
        let owner = Arc::downgrade(owner);
        self.1.edits.get_mut().reader = Some(Arc::new(move |scan| {
            let Some(owner) = owner.upgrade() else {
                return ReadBatch::Stale;
            };
            // A writer can be joining this check with the lock held.
            let guard = match owner.try_lock() {
                Ok(guard) => guard,
                Err(TryLockError::WouldBlock) => return ReadBatch::Busy,
                Err(TryLockError::Poisoned(_)) => return ReadBatch::Stale,
            };
            let Some(store) = select(&guard) else {
                return ReadBatch::Stale;
            };
            store.prefetch_batch(scan).unwrap_or(ReadBatch::Stale)
        }));
    }

    #[cfg(test)]
    pub(super) fn preparation_finished(&self) -> bool {
        self.1
            .edits
            .borrow()
            .pending
            .as_ref()
            .is_some_and(|pending| pending.job.is_finished())
    }

    fn prefetch_batch(&self, scan: &paged::Scan) -> Result<ReadBatch> {
        let cache = self.1.edits.borrow();
        let Some(pending) = &cache.pending else {
            return Ok(ReadBatch::Stale);
        };
        if pending.job.thread().id() != std::thread::current().id() {
            return Ok(ReadBatch::Stale);
        }
        let tx = self.begin("prepareScriptEdit")?;
        let Some(head) = self.load_head(&pending.project, pending.revision, Commit::Save)? else {
            return Ok(ReadBatch::Stale);
        };
        if Stamp::read(self, &head.blob)? != pending.stamp {
            return Ok(ReadBatch::Stale);
        }
        let records = scan.next_groups(&tx)?;
        tx.commit()?;
        Ok(ReadBatch::Records(records))
    }

    pub(crate) fn prepare_script_edit(&self, payload: Value) -> Result<Value> {
        self.prepare_script_edit_with_limit(payload, paged::PREPARE_BYTES)
    }

    pub(super) fn prepare_script_edit_with_limit(
        &self,
        payload: Value,
        limit: usize,
    ) -> Result<Value> {
        let Request { id, revision } = crate::parse(payload)?;
        crate::model::valid_id(&id)?;
        if revision < 1 {
            return Err(Invalid("Expected a saved revision"));
        }
        let head = self
            .load_head(&id, revision, Commit::Save)?
            .ok_or(crate::Error::NotFound)?;
        if !paged::is_paged(&head.blob) {
            return Ok(Value::Null);
        }
        self.prepare_paged_check(id, revision, &head, limit)?;
        Ok(Value::Null)
    }

    // A read can return control to the caller while verification needs more
    // batches. Only a writer or a synchronous request should join a live job.
    pub(super) fn prepare_paged_check(
        &self,
        id: String,
        revision: i64,
        head: &SavedHead,
        limit: usize,
    ) -> Result<bool> {
        let stamp = Stamp::read(self, &head.blob)?;
        let mut cache = self.1.edits.borrow_mut();
        if cache
            .verified
            .as_ref()
            .is_some_and(|v| v.project == id && v.revision == revision && v.stamp == stamp)
        {
            return Ok(false);
        }
        if let Some(pending) = &cache.pending {
            if !pending.job.is_finished() {
                return Ok(true);
            }
            if pending.project == id && pending.revision == revision && pending.stamp == stamp {
                return Ok(false);
            }
        }
        cache.pending = None;
        if let Some(snapshot) = paged::Snapshot::capture(&self.0, &id, &head.blob, limit)? {
            let project = id.clone();
            let prepared_stamp = stamp.clone();
            let reader = cache.reader.clone();
            let (saving, wake) = mpsc::channel();
            let job = std::thread::Builder::new()
                .name("script-check".into())
                .spawn(move || {
                    prepare(snapshot.check(&id, revision)?, prepared_stamp, reader, wake)
                });
            if let Ok(job) = job {
                cache.pending = Some(Preparation {
                    project,
                    revision,
                    stamp,
                    saving,
                    job,
                });
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(super) fn remember(&self, project: &Project, blob: &[u8], size: usize) -> Result<()> {
        self.cache_proof(project, blob, size, None)
    }

    pub(super) fn remember_paged(&self, checked: &paged::Checked, blob: &[u8]) -> Result<()> {
        self.cache_proof(&checked.project, blob, checked.size, Some(checked.source))
    }

    fn cache_proof(
        &self,
        project: &Project,
        blob: &[u8],
        size: usize,
        source: Option<usize>,
    ) -> Result<()> {
        self.1.edits.borrow_mut().verified = Some(Verified::new(
            project,
            Stamp::read(self, blob)?,
            size,
            source,
        ));
        Ok(())
    }

    pub(super) fn verified_base(
        &self,
        id: &str,
        revision: i64,
        head: &SavedHead,
    ) -> Result<Option<std::cell::RefMut<'_, Verified>>> {
        let db = &self.0;
        let mut guard = self.1.edits.borrow_mut();
        // Compare the head and both connection counters inside the immediate
        // save transaction. Only known direct writes outside the script are excluded.
        // Commits by other connections still invalidate preparation.
        let stamp = Stamp::read(self, &head.blob)?;
        // Retain the handle for any unrelated or superseded job until it
        // finishes. Rapid edits must not create unbounded detached workers.
        if guard
            .pending
            .as_ref()
            .is_some_and(|p| p.project == id && p.revision == revision && p.stamp == stamp)
            && let Some(pending) = guard.pending.take()
            && let Some(result) = pending.join()
        {
            // A prefix retains only the source projection. Read its suffix
            // inside the matching save transaction, then validate the whole
            // script before installing anything in the verified cache.
            let (verified, pages) = match result? {
                PreparationResult::Ready(proof) => *proof,
                PreparationResult::Prefix(scan) => {
                    proof(scan.read_remaining(db, id, |_| Ok(()))?, stamp.clone())
                }
                PreparationResult::Stale => return Ok(None),
            };
            pages.check(db, id, revision, &head.blob)?;
            guard.verified = Some(verified);
        }
        let Some(base) = guard.verified.as_ref() else {
            return Ok(None);
        };
        if base.project != id || base.revision != revision || base.stamp != stamp {
            return Ok(None);
        }
        Ok(std::cell::RefMut::filter_map(guard, |cache| cache.verified.as_mut()).ok())
    }

    // Historical reads must neither take over pending preparation nor use an
    // index from a different snapshot or a different database transaction.
    pub(super) fn verified_line_position(
        &self,
        id: &str,
        revision: i64,
        blob: &[u8],
        line: &str,
    ) -> Result<Option<usize>> {
        Ok(self
            .with_verified_positions(id, revision, blob, |position| position(line))?
            .flatten())
    }

    pub(super) fn with_verified_positions<T>(
        &self,
        id: &str,
        revision: i64,
        blob: &[u8],
        read: impl FnOnce(&dyn Fn(&str) -> Option<usize>) -> T,
    ) -> Result<Option<T>> {
        let Ok(cache) = self.1.edits.try_borrow() else {
            return Ok(None);
        };
        let Some(base) = cache.verified.as_ref() else {
            return Ok(None);
        };
        if base.project != id
            || base.revision != revision
            || base.source.is_none()
            || base.stamp != Stamp::read(self, blob)?
        {
            return Ok(None);
        }
        Ok(Some(read(&|line| base.line_position(line))))
    }

    pub(super) fn verified_paged(
        &self,
        id: &str,
        revision: i64,
        head: &SavedHead,
    ) -> Result<std::cell::RefMut<'_, Verified>> {
        if !paged::is_paged(&head.blob) {
            return Err(Invalid("Expected a paged script"));
        }
        if let Some(base) = self.verified_base(id, revision, head)? {
            return Ok(base);
        }
        let checked = paged::verify(&self.0, id, revision, &head.blob, |_| Ok(()))?;
        self.remember_paged(&checked, &head.blob)?;
        self.verified_base(id, revision, head)?.ok_or(Corrupt)
    }

    pub(super) fn try_scene_save(
        &self,
        id: &str,
        revision: i64,
        head: &SavedHead,
        changes: &HashMap<String, Scene>,
        caller: Caller<'_>,
        edit: Edit<'_>,
    ) -> Result<Attempt> {
        let db = &self.0;
        if paged::is_paged(&head.blob) {
            for scene in changes.keys() {
                self.check_scene_writer(id, scene, caller)?;
            }
        }
        let mut base = if matches!(
            edit,
            Edit::Choice { .. } | Edit::RestoreText(_) | Edit::Storyboard(_)
        ) {
            self.verified_paged(id, revision, head)?
        } else if let Some(base) = self.verified_base(id, revision, head)? {
            base
        } else {
            return Ok(Attempt::Unverified);
        };
        if changes.keys().any(|s| !base.positions.contains_key(s)) {
            return Err(Invalid("Unknown scene in save"));
        }
        let Some((batch, before, mut after)) =
            Batch::load(db, id, revision, &head.blob, &base.positions, changes)?
        else {
            return Ok(Attempt::Full);
        };
        if matches!(edit, Edit::Reconcile) {
            for scene in &before.scenes {
                if let Some(next) = changes.get(&scene.id) {
                    scenes::reconcile::check_edit(scene, next)?;
                }
            }
        }
        if before.updated_at != head.updated_at {
            return Ok(Attempt::Full);
        }
        if let Edit::Writing(links) = edit {
            links.apply(&mut after)?;
        }
        let valid = if let Edit::Storyboard(added) = edit {
            // The edit starts from a stored scene and can only replace shots
            // and cue timing. Appending images preserves all existing links,
            // including unresolved image IDs in previously saved cuts.
            if !added.is_empty() {
                after
                    .assets
                    .get_or_insert_default()
                    .extend_from_slice(added);
            }
            let mut files = HashSet::new();
            let mut images = HashSet::new();
            for asset in after.assets.iter().flatten() {
                crate::model::check_id(&mut files, &asset.id)?;
                asset.validate()?;
                if asset.mime.starts_with("image/") {
                    images.insert(asset.id.as_str());
                }
            }
            for scene in &after.scenes {
                scene.validate_shots(&files, &images)?;
            }
            base.validate_lines(&before, &after)?
        } else if let Edit::Choice { added, stale } = edit {
            // The proof for unchanged scenes stays valid because existing
            // variable IDs, domains and defaults can never be replaced here.
            if !added.is_empty() {
                after
                    .variables
                    .get_or_insert_default()
                    .extend_from_slice(added);
                if let Err(error) = after.validate_variables() {
                    // A concurrent declaration can reserve the same name or
                    // the final slot. Keep the writer's draft for comparison.
                    if stale {
                        return Err(crate::Error::Conflict);
                    }
                    return Err(error);
                }
            }
            base.branches.validate_change(&before, &after)?;
            base.validate_lines(&before, &after)?
        } else {
            base.validate(&before, &after)?
        };
        if !valid {
            return Ok(Attempt::Full);
        }
        // Both partial encodings include the same metadata and the commas
        // between the selected scenes. Their difference is exact even for
        // nonadjacent groups, escaped text and revision counter rollover.
        let old = before.encoded()?;
        let unchanged = base.size.checked_sub(old.len()).ok_or(Corrupt)?;
        let size = |data: &[u8]| -> Result<usize> {
            let bytes = unchanged + data.len();
            if base.source.is_some() {
                if bytes > paged::TOTAL {
                    return Err(Invalid("Paged script exceeds 1 GiB"));
                }
            } else if bytes > MAX_BYTES {
                return Err(Invalid("Project exceeds 8 MiB"));
            }
            Ok(bytes)
        };
        let proposed = after.encoded()?;
        if size(&proposed)? < scenes::THRESHOLD && base.source.is_none() {
            return Ok(Attempt::Full);
        }
        self.require_media(&after, caller)?;
        let receipt = |project: &Project| json!({"id":id,"revision":project.revision,"updatedAt":project.updated_at});
        if proposed == old {
            return Ok(Attempt::Saved(receipt(&before)));
        }

        // All moved identities are confined to this batch. Line history and
        // approval checks see both ends of every move, and the full cast.
        crate::merge::approvals::on_save(&before, &mut after);
        self.advance(&mut after)?;
        let data = after.encoded()?;
        let total = size(&data)?;
        let source = if let Some(original) = base.source {
            // Account for the final source size, so a cut in either pane
            // can make room for a longer line in the other.
            let mut next = original;
            for old in &before.scenes {
                next = next.checked_sub(paged::source_size(old)?).ok_or(Corrupt)?;
            }
            for new in &after.scenes {
                if serde_json::to_vec(new).map_err(|_| Corrupt)?.len() > paged::SCENE {
                    return Err(Invalid("A scene exceeds 4 MiB"));
                }
                next += paged::source_size(new)?;
            }
            if next > paged::SOURCE {
                return Err(Invalid("Scene data without translations exceeds 128 MiB"));
            }
            Some(next)
        } else {
            None
        };
        let mode = match edit {
            Edit::RestoreText(source) => Commit::RestoreText(source),
            Edit::Suggestion(source) => Commit::Suggestion(source),
            _ => Commit::Save,
        };
        self.publish_head(&after, mode)?;
        let blob = batch.publish(db, &after, &data)?;
        self.record_revision(&after, Some(&before), mode, caller, &blob)?;
        base.stamp = Stamp::read(self, &blob)?;
        base.revision = after.revision;
        base.size = total;
        base.source = source;
        for line in ids(&before) {
            base.lines.remove(line);
        }
        index_lines(&mut base.lines, &after);
        if base.source.is_some() {
            base.branches.refresh(&before, &after);
            base.cast.refresh(&before, &after);
        }
        Ok(Attempt::Saved(receipt(&after)))
    }
}
