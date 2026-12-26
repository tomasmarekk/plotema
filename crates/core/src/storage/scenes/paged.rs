//! Paged storage keeps exactly one scene per digest. A script may contain
//! millions of translated lines. Only retain the source script for
//! cross-scene and story bible rules after checking translations.
mod import;
mod media;
mod scan;
mod transfer;
use super::{INSERT, LOOKUP, Manifest, create_table, directory, encode_manifest, put_group};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid},
    Result, Store, line_history,
    model::{
        PAGED_LINES, PAGED_SCENES, Project, Scene, SceneData, TranslationData, valid_id,
        validate_translations,
    },
    storage::{Commit, decode},
};
pub use import::PagedImport;
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use sha2::{Digest, Sha256};
use std::{
    borrow::Borrow,
    collections::BTreeMap,
    io::{BufRead, Read, Write},
};

pub(super) const MAGIC: &[u8; 8] = b"PLTSCN\0\x02";
pub(in crate::storage) const SCENE: usize = 4 * 1024 * 1024;
pub(super) const LEGACY_METADATA: usize = 4 * 1024 * 1024;
pub(in crate::storage) const METADATA: usize = 32 * 1024 * 1024;
pub(in crate::storage) const TOTAL: usize = 1024 * 1024 * 1024;
pub(in crate::storage) const SOURCE: usize = 128 * 1024 * 1024;
const FORMAT: &str = "plotema-script/1";
pub(in crate::storage) const PREPARE_BYTES: usize = 64 * 1024 * 1024;
const PARALLEL_SCENES: usize = 128;

pub(crate) fn is_paged(blob: &[u8]) -> bool {
    blob.starts_with(MAGIC) || super::parts::is_shared(blob)
}

pub(crate) struct Checked {
    pub project: Project,
    pub size: usize,
    pub source: usize,
    lines: usize,
}

fn strip_translations<K: Borrow<str> + Ord, Text: AsRef<str>>(
    scene: &mut SceneData<BTreeMap<K, TranslationData<Text>>>,
) -> Result<()> {
    for meta in scene.blocks.iter_mut().filter_map(|b| b.meta.as_mut()) {
        validate_translations(meta.translations.take().as_ref())?;
    }
    for choice in &mut scene.choices {
        validate_translations(choice.translations.take().as_ref())?;
    }
    Ok(())
}

pub(super) fn without_translations(scene: &mut Scene) -> Result<usize> {
    strip_translations(scene)?;
    Ok(serde_json::to_vec(scene).map_err(|_| Corrupt)?.len())
}

pub(in crate::storage) fn source_size(scene: &Scene) -> Result<usize> {
    without_translations(&mut scene.clone())
}

impl Checked {
    fn new(project: Project, size: usize) -> Result<Self> {
        if size > METADATA || !project.scenes.is_empty() {
            return Err(Invalid(
                "Expected up to 32 MiB of project metadata and an empty scenes array",
            ));
        }
        Ok(Self {
            project,
            size,
            source: 0,
            lines: 0,
        })
    }

    fn push(&mut self, scene: Scene, bytes: usize, source: usize) -> Result<()> {
        self.lines += scene.blocks.len() + scene.choices.len();
        if self.lines > PAGED_LINES {
            return Err(Invalid("Paged script exceeds 400,000 blocks and choices"));
        }
        self.size += bytes + usize::from(!self.project.scenes.is_empty());
        if bytes > SCENE || self.size > TOTAL {
            return Err(Invalid(
                "Paged script exceeds 1 GiB or one scene exceeds 4 MiB",
            ));
        }
        self.source += source;
        if self.source > SOURCE {
            return Err(Invalid("Scene data without translations exceeds 128 MiB"));
        }
        self.project.scenes.push(scene);
        Ok(())
    }
}

// Return a projection suitable for validation only. Never expose this as a
// complete project, serialize it into a new revision, or export it as content.
pub(crate) fn verify(
    db: &Connection,
    id: &str,
    revision: i64,
    blob: &[u8],
    emit: impl FnMut(&[u8]) -> Result<()>,
) -> Result<Checked> {
    let checked = verify_contents(db, id, revision, blob, emit)?;
    directory::verify_pages(db, &checked.project, blob)?;
    Ok(checked)
}

// A historical revision has immutable records but no live directory.
pub(super) fn verify_contents(
    db: &Connection,
    id: &str,
    revision: i64,
    blob: &[u8],
    emit: impl FnMut(&[u8]) -> Result<()>,
) -> Result<Checked> {
    let manifest = Manifest::open(db, id, blob)?
        .filter(|m| m.paged)
        .ok_or(Corrupt)?;
    Scan::new(id, revision, manifest)?.read_remaining(db, id, emit)
}

// Capture complete compressed records in one transaction. The worker checks
// each batch outside the workspace lock and never opens a database by path.
fn capture_groups(
    db: &Connection,
    id: &str,
    manifest: &Manifest,
    offset: usize,
    mut remaining: usize,
) -> Result<Vec<Vec<u8>>> {
    let mut groups = Vec::new();
    let mut lookup = db.prepare_cached(LOOKUP)?;
    for key in manifest.keys().skip(offset) {
        let record = super::with_group(&mut lookup, id, key, |bytes| {
            Ok(remaining.checked_sub(bytes.len()).map(|left| {
                remaining = left;
                bytes.to_vec()
            }))
        })?
        .ok_or(Corrupt)?;
        let Some(record) = record else {
            break;
        };
        groups.push(record);
    }
    Ok(groups)
}

pub(in crate::storage) struct Snapshot {
    manifest: Manifest,
    groups: Vec<Vec<u8>>,
}

impl Snapshot {
    pub(in crate::storage) fn capture(
        db: &Connection,
        id: &str,
        blob: &[u8],
        limit: usize,
    ) -> Result<Option<Self>> {
        let manifest = Manifest::open(db, id, blob)?
            .filter(|m| m.paged)
            .ok_or(Corrupt)?;
        if manifest.count < PARALLEL_SCENES {
            return Ok(None);
        }
        let groups = capture_groups(db, id, &manifest, 0, limit)?;
        Ok((!groups.is_empty()).then_some(Self { manifest, groups }))
    }

    pub(in crate::storage) fn check(self, id: &str, revision: i64) -> Result<Scan> {
        let mut scan = Scan::new(id, revision, self.manifest)?;
        scan.advance(self.groups)?;
        Ok(scan)
    }
}

// A prefix contains validated scene records, never a proof of the whole
// project. Do not release Checked until the final cross-scene checks pass.
pub(in crate::storage) struct Scan {
    manifest: Manifest,
    checked: Checked,
}

impl Scan {
    fn new(id: &str, revision: i64, manifest: Manifest) -> Result<Self> {
        let (prefix, suffix) = manifest.metadata();
        let metadata = [prefix, suffix].concat();
        let project = decode(id, revision, &metadata)?;
        if project.encoded()? != metadata {
            return Err(Corrupt);
        }
        let checked = Checked::new(project, metadata.len()).map_err(|_| Corrupt)?;
        // Check identities across the split, even when only one side fits.
        let mut seen = std::collections::HashSet::with_capacity(manifest.count);
        if manifest.keys().any(|key| !seen.insert(key)) {
            return Err(Corrupt);
        }
        Ok(Self { manifest, checked })
    }

    pub(in crate::storage) fn next_groups(&self, db: &Connection) -> Result<Vec<Vec<u8>>> {
        // Bound time under the workspace lock. A valid compressed record
        // always fits this budget, so each successful batch makes progress.
        capture_groups(
            db,
            &self.checked.project.id,
            &self.manifest,
            self.checked.project.scenes.len(),
            super::COMPRESSED_LIMIT,
        )
    }

    pub(in crate::storage) fn advance(&mut self, groups: Vec<Vec<u8>>) -> Result<()> {
        if groups.is_empty() {
            return Err(Corrupt);
        }
        let mut groups = groups.into_iter();
        scan::read(
            &self.manifest,
            groups.len(),
            |_| groups.next().ok_or(Corrupt),
            &mut self.checked,
            |_| Ok(()),
        )
    }

    pub(in crate::storage) fn complete(&self) -> bool {
        self.checked.project.scenes.len() == self.manifest.count
    }

    pub(in crate::storage) fn finish(self) -> Result<Checked> {
        if !self.complete() {
            return Err(Corrupt);
        }
        self.checked.project.validate_paged().map_err(|_| Corrupt)?;
        Ok(self.checked)
    }

    pub(in crate::storage) fn read_remaining(
        mut self,
        db: &Connection,
        id: &str,
        emit: impl FnMut(&[u8]) -> Result<()>,
    ) -> Result<Checked> {
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let remaining = self.manifest.count - self.checked.project.scenes.len();
        scan::read(
            &self.manifest,
            remaining,
            |key| {
                super::with_group(&mut lookup, id, key, |bytes| Ok(bytes.to_vec()))?.ok_or(Corrupt)
            },
            &mut self.checked,
            emit,
        )?;
        self.finish()
    }
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Header {
    format: String,
    scene_count: usize,
    project: Project,
}

fn record<T: serde::de::DeserializeOwned>(input: &mut impl BufRead, max: usize) -> Result<T> {
    let mut bytes = Vec::new();
    input
        .take(max as u64 + 3)
        .read_until(b'\n', &mut bytes)
        .map_err(|_| Invalid("Could not read the script file"))?;
    if bytes.last() == Some(&b'\n') {
        bytes.pop();
    }
    if bytes.last() == Some(&b'\r') {
        bytes.pop();
    }
    if bytes.len() > max {
        return Err(Invalid("A script record exceeds the size limit"));
    }
    serde_json::from_slice(&bytes).map_err(|_| Invalid("Missing or invalid script record"))
}

pub(super) fn start_manifest(metadata: &[u8], count: usize) -> Result<Vec<u8>> {
    #[derive(Deserialize)]
    struct Fields<'a> {
        #[serde(borrow)]
        scenes: &'a RawValue,
    }
    let fields: Fields<'_> = serde_json::from_slice(metadata).map_err(|_| Corrupt)?;
    if fields.scenes.get() != "[]" {
        return Err(Corrupt);
    }
    let prefix = fields
        .scenes
        .get()
        .as_ptr()
        .addr()
        .checked_sub(metadata.as_ptr().addr())
        .ok_or(Corrupt)?
        + 1;
    let mut body = Vec::with_capacity(8 + count * 32 + metadata.len());
    body.extend_from_slice(&(prefix as u32).to_le_bytes());
    body.extend_from_slice(&(count as u32).to_le_bytes());
    Ok(body)
}

fn read_header(input: &mut impl BufRead) -> Result<(Project, usize)> {
    let (project, count, bundled) = transfer_header(input)?;
    if bundled {
        // Standalone builds use the asset references but still verify every file.
        media::read(input, &project, None)?;
    }
    Ok((project, count))
}

fn transfer_header(input: &mut impl BufRead) -> Result<(Project, usize, bool)> {
    let Header {
        format,
        scene_count,
        project,
    } = record(input, METADATA + 1024)?;
    if !matches!(format.as_str(), FORMAT | media::FORMAT)
        || !(1..=PAGED_SCENES).contains(&scene_count)
        || project.revision != 0
        || project.updated_at != 0
        || !project.scenes.is_empty()
    {
        return Err(Invalid("Invalid paged script header"));
    }
    valid_id(&project.id)?;
    Ok((project, scene_count, format == media::FORMAT))
}

// The offline runner and workspace importer must reject the same malformed
// records, including translations in scenes the recorded paths never visit.
// Import and delivery consume the original before translations are dropped.
fn read_scenes(
    input: &mut impl BufRead,
    checked: &mut Checked,
    count: usize,
    mut emit: impl FnMut(&Scene, &[u8]) -> Result<()>,
) -> Result<()> {
    for _ in 0..count {
        let mut scene: Scene = record(input, SCENE)?;
        let data = serde_json::to_vec(&scene).map_err(|_| Invalid("Invalid scene"))?;
        emit(&scene, &data)?;
        let source = without_translations(&mut scene)?;
        checked.push(scene, data.len(), source)?;
    }
    if !input
        .fill_buf()
        .map_err(|_| Invalid("Could not read the script file"))?
        .is_empty()
    {
        return Err(Invalid("Unexpected data after the last scene"));
    }
    checked.project.validate_paged()
}

/// Validate the entire transfer exactly once, including excluded translations.
/// Reachability is known only after the final record. Keep the original bytes
/// in a bounded spool so a pipe and a file both compile the same immutable input.
pub(crate) fn read_delivery(
    mut input: impl BufRead,
    revision: Option<i64>,
) -> Result<(Project, impl FnMut(usize) -> Result<Scene>)> {
    use std::io::{Seek, SeekFrom};

    if revision.is_some_and(|r| r < 1) {
        return Err(Invalid("Expected a positive source revision"));
    }
    let (project, count) = read_header(&mut input)?;
    let size = project.encoded()?.len();
    let mut checked = Checked::new(project, size)?;
    let mut spool = tempfile::spooled_tempfile(SCENE);
    let mut offsets = Vec::with_capacity(count);
    let mut offset = 0u64;
    read_scenes(&mut input, &mut checked, count, |_, data| {
        spool
            .write_all(data)
            .map_err(|_| Invalid("Cannot buffer script for delivery"))?;
        offsets.push((offset, data.len()));
        offset += data.len() as u64;
        Ok(())
    })?;
    checked.project.revision = revision.unwrap_or_default();
    let mut buffer = Vec::new();
    let original = move |position: usize| {
        let &(start, len) = offsets.get(position).ok_or(Corrupt)?;
        buffer.resize(len, 0);
        spool
            .seek(SeekFrom::Start(start))
            .and_then(|_| spool.read_exact(&mut buffer))
            .map_err(|_| Invalid("Cannot read buffered script for delivery"))?;
        serde_json::from_slice(&buffer).map_err(|_| Corrupt)
    };
    Ok((checked.project, original))
}

pub(crate) fn read_source(mut input: impl BufRead) -> Result<Project> {
    let (project, count) = read_header(&mut input)?;
    let size = project.encoded()?.len();
    let mut checked = Checked::new(project, size)?;
    read_scenes(&mut input, &mut checked, count, |_, _| Ok(()))?;
    Ok(checked.project)
}

impl Store {
    /// Import a versioned JSON Lines script as a new project. Operator access
    /// is local only. Existing projects and managed workspaces are protected.
    pub fn import_paged(&mut self, mut input: impl BufRead) -> Result<String> {
        let (project, scene_count, bundled) = transfer_header(&mut input)?;
        let tx = self.begin("save")?;
        self.require_unmanaged()?;
        if bundled {
            media::read(&mut input, &project, Some((self, Caller::Desktop)))?;
        }
        let id = self.write_paged_import(project, scene_count, input, Caller::Desktop)?;
        tx.commit()?;
        Ok(id)
    }

    fn check_import_target(&self, project: &Project, caller: Caller<'_>) -> Result<()> {
        if self.load_head(&project.id, 0, Commit::Save)?.is_some() {
            return Err(Conflict);
        }
        match self.require_media(project, caller) {
            Err(Invalid(_)) if !matches!(caller, Caller::Desktop) => {
                Err(crate::Error::MissingAsset)
            }
            result => result,
        }
    }

    // Both entry points own an immediate transaction. Keep the whole revision,
    // its author, grants and directory private until the last record passes.
    fn write_paged_import(
        &self,
        mut project: Project,
        scene_count: usize,
        mut input: impl BufRead,
        caller: Caller<'_>,
    ) -> Result<String> {
        let tx = &self.0;
        self.check_import_target(&project, caller)?;
        self.advance(&mut project)?;
        let metadata = project.encoded()?;
        let mut checked = Checked::new(project, metadata.len())?;
        let id = checked.project.id.clone();
        let mut body = start_manifest(&metadata, scene_count)?;
        create_table(tx)?;
        self.publish_head(&checked.project, Commit::Save)?;
        // Anchor the foreign keys for the per-scene history. The placeholder
        // cannot become visible outside this transaction.
        self.record_revision(&checked.project, None, Commit::Save, caller, &[])?;
        {
            let mut query = tx.prepare_cached(LOOKUP)?;
            let mut insert = tx.prepare_cached(INSERT)?;
            read_scenes(&mut input, &mut checked, scene_count, |scene, data| {
                let key = Sha256::digest(data).into();
                line_history::record_added_scene(tx, &id, scene)?;
                put_group(&mut query, &mut insert, &id, &key, data)?;
                body.extend_from_slice(&key);
                Ok(())
            })?;
        }
        body.extend_from_slice(&metadata);
        let blob = encode_manifest(tx, &id, &body, true)?;
        directory::publish(tx, &checked.project, &blob, &vec![1; scene_count])?;
        if tx.execute(
            "UPDATE revisions SET document=?2 WHERE id=?1 AND revision=1 AND length(document)=0",
            params![id, blob],
        )? != 1
        {
            return Err(Corrupt);
        }
        Ok(id)
    }

    /// Stream the active head of a regular or a paged script. Callers should
    /// publish the output file only after this method and flushing succeed.
    pub fn export_paged(
        &self,
        id: &str,
        expected: Option<i64>,
        output: impl Write,
    ) -> Result<usize> {
        self.write_paged_export(id, expected, output, false)
    }

    /// Include each unique file from this revision once, before the scenes.
    pub fn export_paged_with_media(
        &self,
        id: &str,
        expected: Option<i64>,
        output: impl Write,
    ) -> Result<usize> {
        self.write_paged_export(id, expected, output, true)
    }

    fn write_paged_export(
        &self,
        id: &str,
        expected: Option<i64>,
        mut output: impl Write,
        bundled: bool,
    ) -> Result<usize> {
        valid_id(id)?;
        let tx = self.begin("get")?;
        self.require_unmanaged()?;
        let (revision, blob) = self.revision_bytes(id, None, true)?;
        if expected.is_some_and(|r| r != revision) {
            return Err(Conflict);
        }
        let error = || Invalid("Could not write the script file");
        let mut row = |data: &[u8]| -> Result<()> {
            output
                .write_all(data)
                .and_then(|_| output.write_all(b"\n"))
                .map_err(|_| error())
        };
        let paged = is_paged(&blob);
        let (mut project, count) = if paged {
            let manifest = Manifest::open(&tx, id, &blob)?.ok_or(Corrupt)?;
            let (prefix, suffix) = manifest.metadata();
            (
                decode(id, revision, &[prefix, suffix].concat())?,
                manifest.count,
            )
        } else {
            let project = self.snapshot(id, None, true)?;
            let count = project.scenes.len();
            (project, count)
        };
        self.require_media(&project, Caller::Desktop)?;
        let scenes = std::mem::take(&mut project.scenes);
        if bundled {
            let files = media::files(&project)?;
            if files.iter().map(|file| file.bytes as u64).sum::<u64>() > media::LIMIT as u64 {
                return Err(Invalid("Bundled media exceeds 128 MiB"));
            }
            let files: Vec<_> = files.into_iter().cloned().collect();
            row(&transfer::header_with_media(project, count, paged)?)?;
            for file in files {
                row(&media::encode(self, &file)?)?
            }
        } else {
            row(&transfer::header(project, count, paged)?)?;
        }
        if paged {
            verify(&tx, id, revision, &blob, row)?;
        } else {
            for scene in scenes {
                let data = serde_json::to_vec(&scene).map_err(|_| Corrupt)?;
                if data.len() > SCENE {
                    return Err(Invalid("A scene exceeds 4 MiB"));
                }
                row(&data)?;
            }
        }
        tx.commit()?;
        Ok(count)
    }

    // Resolve print work against the storage format of its own revision.
    // Page locks, actor sides and performer packets use only source text.
    // Never use this projection to save a script or return an editable project.
    pub(crate) fn print_source(&self, id: &str, revision: Option<i64>) -> Result<Project> {
        let (stored, blob) = self.revision_bytes(id, revision, true)?;
        if !is_paged(&blob) {
            let document = super::unpack(&self.0, id, &blob)?;
            return crate::storage::verified_snapshot(id, stored, &document).map(|(p, _)| p);
        }
        let checked = if revision.is_some() {
            // An archived edition must remain printable after compaction.
            // Only the current revision has a live scene directory.
            verify_contents(&self.0, id, stored, &blob, |_| Ok(()))?
        } else {
            verify(&self.0, id, stored, &blob, |_| Ok(()))?
        };
        Ok(checked.project)
    }

    pub(crate) fn inspect_head(&self, id: &str, revision: i64) -> Result<Project> {
        let (_, blob) = self.revision_bytes(id, None, false)?;
        if is_paged(&blob) {
            Ok(verify(&self.0, id, revision, &blob, |_| Ok(()))?.project)
        } else {
            self.snapshot(id, None, false)
        }
    }
}
