//! Whole-workspace snapshots for trusted local operators. This deliberately
//! lives outside Store::call and has no web or project-level entry point.
use crate::{Store, model::MAX_BYTES};
use rusqlite::{
    Connection, ErrorCode, OpenFlags,
    backup::{Backup, StepResult},
    config::DbConfig,
    limits::Limit,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs::{self, File},
    io::{self, Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tempfile::{NamedTempFile, TempDir};

// v1: magic including version, Unix milliseconds and payload length (u64 LE),
// SHA-256 of those 32 bytes followed by the single SQLite image, then the image.
const MAGIC: &[u8; 16] = b"PLOTEMA-BACKUP\0\x01";
const HEADER: u64 = 64;

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Report {
    pub created_at: u64,
    pub bytes: u64,
    pub projects: u64,
    pub archived: u64,
    pub revisions: u64,
    pub media: u64,
    pub threads: u64,
    pub recordings: u64,
    pub managed: bool,
    pub sha256: String,
}

#[derive(Clone, Copy, Debug, thiserror::Error)]
pub enum BackupError {
    #[error("The destination or a SQLite sidecar already exists")]
    Exists,
    #[error("Invalid or incompatible Plotema workspace or backup")]
    Invalid,
    #[error("The backup differs from the verified copy")]
    Changed,
    #[error("This backup requires a managed workspace")]
    Managed,
    #[error("The workspace is busy. Try again shortly.")]
    Busy,
    #[error("Could not read or write the backup or workspace")]
    Storage,
}

impl BackupError {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Exists => "backupExists",
            Self::Invalid => "backupInvalid",
            Self::Changed => "backupChanged",
            Self::Managed => "backupManaged",
            Self::Busy => "backupBusy",
            Self::Storage => "backupStorage",
        }
    }
}

impl From<io::Error> for BackupError {
    fn from(error: io::Error) -> Self {
        match error.kind() {
            io::ErrorKind::UnexpectedEof => Self::Invalid,
            io::ErrorKind::AlreadyExists => Self::Exists,
            _ => Self::Storage,
        }
    }
}

impl From<rusqlite::Error> for BackupError {
    fn from(error: rusqlite::Error) -> Self {
        use ErrorCode::*;
        match error.sqlite_error_code() {
            Some(DatabaseBusy | DatabaseLocked) => Self::Busy,
            Some(
                CannotOpen | SystemIoFailure | DiskFull | ReadOnly | PermissionDenied | OutOfMemory,
            ) => Self::Storage,
            _ => Self::Invalid,
        }
    }
}

type Result<T> = std::result::Result<T, BackupError>;

fn scratch(parent: &Path) -> Result<TempDir> {
    let mut builder = tempfile::Builder::new();
    builder.prefix(".plotema-backup-");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        builder.permissions(fs::Permissions::from_mode(0o700));
    }
    Ok(builder.tempdir_in(parent)?)
}

fn vacant(path: &Path) -> Result<()> {
    let name = path
        .file_name()
        .ok_or(BackupError::Invalid)?
        .to_string_lossy()
        .to_ascii_lowercase();
    if ["-wal", "-shm", "-journal"]
        .iter()
        .any(|suffix| name.ends_with(suffix))
    {
        return Err(BackupError::Invalid);
    }
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let mut target = path.as_os_str().to_owned();
        target.push(suffix);
        match fs::symlink_metadata(target) {
            Ok(_) => return Err(BackupError::Exists),
            Err(error) if error.kind() == io::ErrorKind::NotFound => (),
            Err(error) => return Err(error.into()),
        }
    }
    Ok(())
}

fn destination(path: &Path) -> Result<(PathBuf, TempDir)> {
    let path = std::path::absolute(path)?;
    vacant(&path)?;
    let dir = scratch(path.parent().ok_or(BackupError::Invalid)?)?;
    Ok((path, dir))
}

fn publish(file: NamedTempFile, path: &Path) -> Result<()> {
    file.as_file().sync_all()?;
    vacant(path)?;
    file.persist_noclobber(path).map_err(|e| e.error)?;
    Ok(())
}

fn reader(path: &Path) -> Result<Connection> {
    if !fs::symlink_metadata(path)?.is_file() {
        return Err(BackupError::Invalid);
    }
    // macOS commonly places the temporary directory beneath a symlink.
    // Resolve parent aliases without following a substituted file.
    let path = path
        .parent()
        .ok_or(BackupError::Invalid)?
        .canonicalize()?
        .join(path.file_name().ok_or(BackupError::Invalid)?);
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    db.busy_timeout(Duration::from_millis(750))?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_DEFENSIVE, true)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_TRUSTED_SCHEMA, false)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_TRIGGER, false)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_ENABLE_VIEW, false)?;
    db.set_db_config(DbConfig::SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE, true)?;
    db.set_limit(Limit::SQLITE_LIMIT_LENGTH, 128 * 1024 * 1024)?;
    db.set_limit(Limit::SQLITE_LIMIT_SQL_LENGTH, 64 * 1024)?;
    db.set_limit(Limit::SQLITE_LIMIT_ATTACHED, 0)?;
    db.execute_batch("PRAGMA query_only=ON; PRAGMA cell_size_check=ON; PRAGMA mmap_size=0;")?;
    Ok(db)
}

// Compare the application's schema as data, including its one intentional
// trigger. Never run schema strings from a file, or migrate an unknown file.
fn schema(db: &Connection) -> Result<()> {
    for sql in ["PRAGMA application_id", "PRAGMA user_version"] {
        if db.query_row(sql, [], |row| row.get::<_, i64>(0))? != 0 {
            return Err(BackupError::Invalid);
        }
    }
    let known = Store::open(":memory:").map_err(|_| BackupError::Storage)?;
    // Accept only whole known generations, including their original indexes.
    let mut present = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE name=?1")?;
    let has_templates = present.exists(["project_templates"])?;
    let has_collections = present.exists(["script_collections"])?;
    let has_cast_views = present.exists(["cast_views"])?;
    let has_targets = present.exists(["writing_targets"])?;
    let has_dialogue_tests = present.exists(["response_tests"])?;
    let has_comparisons = present.exists(["draft_reviews"])?;
    let has_assignments = present.exists(["scene_assignments"])?;
    let has_assignment_history = present.exists(["assignment_history"])?;
    let has_scene_reviews = present.exists(["scene_reviews"])?;
    let has_reservations = present.exists(["scene_reservations"])?;
    let has_receipts = present.exists(["scene_save_receipts"])?;
    let has_format_receipts = present.exists(["script_format_receipts"])?;
    // Both review indexes arrived together, before scene reservations. Match
    // the earlier schema on the reference copy only. A lone index fails the
    // full comparison below, as does any change to an index definition.
    if !has_reservations && !present.exists(["review_by_scene"])? {
        known
            .0
            .execute_batch("DROP INDEX review_by_scene; DROP INDEX review_by_thread;")?;
        // Source revisions for imported story tests predate cast views.
        if !has_cast_views && !present.exists(["story_test_sources"])? {
            known.0.execute_batch("DROP TABLE story_test_sources")?;
        }
    }
    // Large snapshots add the whole scene table on first use. A workspace
    // containing only inline revisions retains its original schema.
    if present.exists(["scene_versions"])? {
        if !has_scene_reviews {
            return Err(BackupError::Invalid);
        }
        crate::storage::scenes::create_table(&known.0).map_err(|_| BackupError::Storage)?;
    }
    if present.exists(["script_directory"])? {
        if !present.exists(["scene_versions"])? {
            return Err(BackupError::Invalid);
        }
        crate::storage::scenes::directory::create_table(&known.0)
            .map_err(|_| BackupError::Storage)?;
    }
    if present.exists(["script_manifest_parts"])? {
        if !present.exists(["script_directory"])? {
            return Err(BackupError::Invalid);
        }
        crate::storage::scenes::parts::create_table(&known.0).map_err(|_| BackupError::Storage)?;
    }
    if (has_collections && !has_templates)
        || (has_cast_views && !has_collections)
        || (has_targets && !has_cast_views)
        || (has_dialogue_tests && !has_targets)
        || (has_comparisons && !has_dialogue_tests)
        || (has_assignments && !has_comparisons)
        || (has_assignment_history && !has_assignments)
        || (has_scene_reviews && !has_assignment_history)
        || (has_receipts && !has_reservations)
        || (has_format_receipts && !has_receipts)
    {
        return Err(BackupError::Invalid);
    }
    let sql = "SELECT type, name, tbl_name, sql FROM main.sqlite_schema ORDER BY type, name";
    let mut reference = known.0.prepare(sql)?;
    let mut actual = db.prepare(sql)?;
    let mut reference = reference.query([])?;
    let mut actual = actual.query([])?;
    while let Some(expected) = reference.next()? {
        match expected.get_ref(2)?.as_str().ok() {
            Some("project_templates") if !has_templates => continue,
            Some("script_collections") if !has_collections => continue,
            Some("cast_views") if !has_cast_views => continue,
            Some("writing_targets") if !has_targets => continue,
            Some("response_tests") if !has_dialogue_tests => continue,
            Some("draft_reviews") if !has_comparisons => continue,
            Some("scene_assignments") if !has_assignments => continue,
            Some("assignment_history") if !has_assignment_history => continue,
            Some("scene_reviews") if !has_scene_reviews => continue,
            Some("scene_reservations") if !has_reservations => continue,
            Some("scene_save_receipts") if !has_receipts => continue,
            Some("script_format_receipts") if !has_format_receipts => continue,
            _ => {}
        }
        let row = actual.next()?.ok_or(BackupError::Invalid)?;
        for i in 0..4 {
            if expected.get_ref(i)? != row.get_ref(i)? {
                return Err(BackupError::Invalid);
            }
        }
    }
    if actual.next()?.is_some() {
        return Err(BackupError::Invalid);
    }
    Ok(())
}

fn snapshot(source: &Path, image: &Path, allow_managed: bool) -> Result<()> {
    let mut db = reader(source)?;
    let tx = db.transaction()?;
    // The first read pins the WAL end mark. Concurrent writers cannot make
    // SQLite restart the backup indefinitely or blend two committed revisions.
    schema(&tx)?;
    if !allow_managed && tx.prepare("SELECT 1 FROM managed_workspace")?.exists([])? {
        return Err(BackupError::Managed);
    }
    let mut target = Connection::open_with_flags(image, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
    target.busy_timeout(Duration::from_millis(250))?;
    {
        let backup = Backup::new(&tx, &mut target)?;
        loop {
            match backup.step(256)? {
                StepResult::Done => break,
                StepResult::More => (),
                StepResult::Busy | StepResult::Locked => return Err(BackupError::Busy),
                _ => return Err(BackupError::Invalid),
            }
        }
    }
    tx.commit()?;
    // Restoring a snapshot must not revive another workspace's live holds.
    if target
        .prepare("SELECT 1 FROM sqlite_schema WHERE name='scene_reservations'")?
        .exists([])?
    {
        target.execute("UPDATE scene_reservations SET ended=CAST(unixepoch('subsec')*1000 AS INTEGER), reason='snapshot'
            WHERE ended IS NULL AND expires>CAST(unixepoch('subsec')*1000 AS INTEGER)",[])?;
    }
    target.close().map_err(|(_, e)| e)?;
    Ok(())
}

fn inspect(image: &Path, created_at: u64, sha256: String) -> Result<Report> {
    let store = Store::from_connection(reader(image)?);
    let db = &store.0;
    schema(db)?;
    let number = |sql: &str| -> Result<u64> {
        let value: i64 = db.query_row(sql, [], |row| row.get(0))?;
        value.try_into().map_err(|_| BackupError::Invalid)
    };
    let length = fs::metadata(image)?.len();
    if number("PRAGMA page_count")?.checked_mul(number("PRAGMA page_size")?) != Some(length)
        || !db.query_row("PRAGMA integrity_check(1)", [], |r| {
            Ok(r.get_ref(0)?.as_str()? == "ok")
        })?
        || db.prepare("PRAGMA foreign_key_check")?.exists([])?
    {
        return Err(BackupError::Invalid);
    }
    crate::assets::verify_library(db).map_err(|_| BackupError::Invalid)?;
    crate::storage::scenes::visit_verified_revisions(db, false, |_, files| {
        crate::assets::require_files(db, files)
    })
    .map_err(|_| BackupError::Invalid)?;
    let mut heads = db.prepare(
        "SELECT p.id, p.revision, p.archived, r.title, r.updated_at, length(r.document),
                (SELECT max(revision) FROM revisions WHERE id=p.id)
         FROM projects p LEFT JOIN revisions r USING (id, revision)",
    )?;
    let mut rows = heads.query([])?;
    let mut projects = 0;
    let mut archived = 0;
    while let Some(row) = rows.next()? {
        let id = row.get_ref(0)?.as_str().map_err(|_| BackupError::Invalid)?;
        let revision: i64 = row.get(1)?;
        if revision <= 0
            || revision != row.get::<_, i64>(6)?
            || row.get::<_, i64>(5)? > (MAX_BYTES + 128 * 1024) as i64
        {
            return Err(BackupError::Invalid);
        }
        let project = store
            .inspect_head(id, revision)
            .map_err(|_| BackupError::Invalid)?;
        crate::assets::require_files(db, project.assets.as_deref().unwrap_or_default())
            .map_err(|_| BackupError::Invalid)?;
        if project.title != row.get_ref(3)?.as_str().map_err(|_| BackupError::Invalid)?
            || project.updated_at != row.get::<_, i64>(4)?
        {
            return Err(BackupError::Invalid);
        }
        match row.get::<_, i64>(2)? {
            0 => projects += 1,
            1 => archived += 1,
            _ => return Err(BackupError::Invalid),
        }
    }
    let managed = number("SELECT count(*) FROM managed_workspace")? != 0;
    if !managed
        && number(
            "SELECT EXISTS(SELECT 1 FROM project_access
        UNION ALL SELECT 1 FROM project_media
        UNION ALL SELECT 1 FROM media_uploads)",
        )? != 0
    {
        return Err(BackupError::Invalid);
    }
    Ok(Report {
        created_at,
        bytes: length + HEADER,
        projects,
        archived,
        managed,
        sha256,
        revisions: number("SELECT count(*) FROM revisions")?,
        media: number("SELECT count(*) FROM media")?,
        threads: number("SELECT count(*) FROM review_threads")?,
        recordings: number("SELECT count(*) FROM recording_takes")?,
    })
}

// Stream only the declared length, so a concurrently growing or truncated
// file cannot go unnoticed. No database-sized allocation or archive paths.
fn transfer(
    input: &mut File,
    output: &mut File,
    prefix: &[u8; 32],
    length: u64,
) -> Result<[u8; 32]> {
    let mut digest = Sha256::new();
    digest.update(prefix);
    let mut buffer = vec![0u8; 128 * 1024];
    let mut left = length;
    while left != 0 {
        let chunk = &mut buffer[..left.min(128 * 1024) as usize];
        input.read_exact(chunk)?;
        digest.update(&*chunk);
        output.write_all(chunk)?;
        left -= chunk.len() as u64;
    }
    if input.read(&mut buffer[..1])? != 0 {
        return Err(BackupError::Invalid);
    }
    Ok(digest.finalize().into())
}

fn hex(digest: &[u8; 32]) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(64);
    for b in digest {
        write!(&mut result, "{b:02x}").unwrap();
    }
    result
}

/// Read a committed SQLite snapshot and publish a new, complete backup.
pub fn create(source: &Path, destination_path: &Path) -> Result<Report> {
    capture(source, destination_path, true)
}

/// Desktop variant. Check access on the same snapshot used for the backup
/// even if the workspace was enrolled into server management after startup.
pub fn create_local(source: &Path, destination_path: &Path) -> Result<Report> {
    capture(source, destination_path, false)
}

fn capture(source: &Path, destination_path: &Path, allow_managed: bool) -> Result<Report> {
    let (path, dir) = destination(destination_path)?;
    let mut image = NamedTempFile::new_in(&dir)?;
    let created_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| BackupError::Storage)?
        .as_millis() as u64;
    snapshot(&std::path::absolute(source)?, image.path(), allow_managed)?;
    let length = image.as_file().metadata()?.len();
    let mut prefix = [0; 32];
    prefix[..16].copy_from_slice(MAGIC);
    prefix[16..24].copy_from_slice(&created_at.to_le_bytes());
    prefix[24..].copy_from_slice(&length.to_le_bytes());
    let mut output = NamedTempFile::new_in(&dir)?;
    output.write_all(&prefix)?;
    output.write_all(&[0; 32])?;
    let digest = transfer(image.as_file_mut(), output.as_file_mut(), &prefix, length)?;
    let report = inspect(image.path(), created_at, hex(&digest))?;
    output.seek(SeekFrom::Start(32))?;
    output.write_all(&digest)?;
    publish(output, &path)?;
    Ok(report)
}

fn unpack(
    archive: &Path,
    dir: &TempDir,
    expected: Option<&str>,
) -> Result<(NamedTempFile, Report)> {
    if let Some(value) = expected
        && (value.len() != 64 || !value.bytes().all(|c| c.is_ascii_hexdigit()))
    {
        return Err(BackupError::Invalid);
    }
    if !fs::symlink_metadata(archive)?.is_file() {
        return Err(BackupError::Invalid);
    }
    let mut source = File::open(archive)?;
    let mut prefix = [0; 32];
    let mut digest = [0; 32];
    source.read_exact(&mut prefix)?;
    source.read_exact(&mut digest)?;
    let created_at = u64::from_le_bytes(prefix[16..24].try_into().unwrap());
    let length = u64::from_le_bytes(prefix[24..].try_into().unwrap());
    if &prefix[..16] != MAGIC
        || created_at == 0
        || length < 512
        || length.checked_add(HEADER) != Some(source.metadata()?.len())
    {
        return Err(BackupError::Invalid);
    }
    let mut image = NamedTempFile::new_in(dir)?;
    let actual = transfer(&mut source, image.as_file_mut(), &prefix, length)?;
    if actual != digest {
        return Err(BackupError::Invalid);
    }
    let sha256 = hex(&digest);
    if expected.is_some_and(|s| !s.eq_ignore_ascii_case(&sha256)) {
        return Err(BackupError::Changed);
    }
    let report = inspect(image.path(), created_at, sha256)?;
    Ok((image, report))
}

/// Verify an archive using a private SQLite copy. Nothing is installed.
pub fn verify(archive: &Path) -> Result<Report> {
    let dir = scratch(&std::env::temp_dir())?;
    Ok(unpack(archive, &dir, None)?.1)
}

/// Restore to a new database without replacing a workspace or attaching its WAL.
pub fn restore(
    archive: &Path,
    destination_db: &Path,
    expected_digest: Option<&str>,
    allow_managed: bool,
) -> Result<Report> {
    let (path, dir) = destination(destination_db)?;
    let (image, report) = unpack(archive, &dir, expected_digest)?;
    if report.managed && !allow_managed {
        return Err(BackupError::Managed);
    }
    publish(image, &path)?;
    Ok(report)
}
