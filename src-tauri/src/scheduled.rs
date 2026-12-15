//! Opt-in desktop backups. Only the local settings file can name the destination.
//! Never discover or delete files by scanning a user-selected directory.
use plotema_core::backup::{self, Report};
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use std::fs::{self, File, Metadata, OpenOptions, TryLockError};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use tempfile::NamedTempFile;
use uuid::Uuid;

type Result<T> = std::result::Result<T, &'static str>;
const CONFIG: &str = "backupConfig";
const MISSING: &str = "backupMissing";
const STORAGE: &str = "backupStorage";
const CHANGED: &str = "backupChanged";
const DISABLED: &str = "backupDisabled";
const BUSY: &str = "backupBusy";
const MAX_CONFIG: u64 = 128 * 1024;
const MARKER: &str = ".plotema-backups";

pub struct Schedule {
    database: PathBuf,
    error: Option<&'static str>,
    observer: Option<Observer>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Settings {
    version: u8,
    enabled: bool,
    folder: PathBuf,
    owner: String,
    minutes: u32,
    keep: usize,
    entries: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    id: String,
    report: Report,
    file: Mark,
}

#[derive(Serialize, Deserialize, Eq, PartialEq)]
#[serde(deny_unknown_fields)]
struct Mark {
    bytes: u64,
    modified: SystemTime,
    created: Option<SystemTime>,
    #[cfg(unix)]
    identity: (u64, u64),
}

// PRAGMA data_version is only comparable on the same connection. Never
// persist these values or keep a transaction open between checks.
struct Observer {
    connection: Connection,
    published: Option<(String, i64)>,
    #[cfg(unix)]
    identity: (u64, u64),
}

impl Observer {
    fn open(path: &Path, _source: &Mark) -> Option<Self> {
        let path = path.parent()?.canonicalize().ok()?.join(path.file_name()?);
        let connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )
        .ok()?;
        Some(Self {
            connection,
            published: None,
            #[cfg(unix)]
            identity: _source.identity,
        })
    }

    fn version(&self) -> Option<i64> {
        self.connection
            .query_row("PRAGMA data_version", [], |row| row.get(0))
            .ok()
    }
}

fn ordinary(meta: &Metadata) -> bool {
    // Includes directory junctions and other reparse points on Windows.
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    meta.file_type().is_file() || meta.file_type().is_dir()
}

fn mark(meta: Metadata) -> Result<Mark> {
    if !meta.is_file() || !ordinary(&meta) {
        return Err(CHANGED);
    }
    Ok(Mark {
        bytes: meta.len(),
        modified: meta.modified().map_err(|_| STORAGE)?,
        created: meta.created().ok(),
        #[cfg(unix)]
        identity: {
            use std::os::unix::fs::MetadataExt;
            (meta.dev(), meta.ino())
        },
    })
}

fn inspect(path: &Path) -> Result<Mark> {
    let meta = fs::symlink_metadata(path).map_err(|e| {
        if e.kind() == ErrorKind::NotFound {
            MISSING
        } else {
            STORAGE
        }
    })?;
    mark(meta)
}

fn options(minutes: u32, keep: usize) -> bool {
    matches!(minutes, 15 | 60 | 360 | 1440) && matches!(keep, 3 | 7 | 14 | 30)
}

fn generated(id: &str) -> bool {
    Uuid::parse_str(id).is_ok_and(|val| val.get_version_num() == 4 && val.to_string() == id)
}

fn valid_digest(hash: &str) -> bool {
    hash.len() == 64
        && hash
            .bytes()
            .all(|n| n.is_ascii_hexdigit() && !n.is_ascii_uppercase())
}

pub(super) fn display(folder: &Path) -> String {
    let name = folder.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = name.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(local) = name.strip_prefix(r"\\?\") {
            return local.to_owned();
        }
    }
    name.into_owned()
}

impl Entry {
    fn name(&self) -> String {
        format!("automatic-{}.plotema-backup", self.id)
    }

    fn checked(&self, folder: &Path) -> Result<PathBuf> {
        let path = folder.join(self.name());
        if inspect(&path)? != self.file {
            return Err(CHANGED);
        }
        let current = backup::verify(&path).map_err(|e| e.code())?;
        if current != self.report || inspect(&path)? != self.file {
            return Err(CHANGED);
        }
        Ok(path)
    }
}

impl Settings {
    fn new(parent: &Path, minutes: u32, keep: usize) -> Result<Self> {
        if !parent.is_absolute() {
            return Err(CONFIG);
        }
        let parent = parent.canonicalize().map_err(|_| MISSING)?;
        let folder = parent.join(format!("Plotema Backups {}", Uuid::new_v4()));
        if folder.to_str().is_none() {
            return Err(CONFIG);
        }
        // Never create a missing parent or adopt a pre-existing directory.
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .recursive(false)
            .create(&folder)
            .map_err(|_| STORAGE)?;
        let owner = Uuid::new_v4().to_string();
        let mut marker = File::create_new(folder.join(MARKER)).map_err(|_| STORAGE)?;
        marker
            .write_all(owner.as_bytes())
            .and_then(|_| marker.sync_all())
            .map_err(|_| STORAGE)?;
        Ok(Self {
            version: 1,
            enabled: true,
            folder,
            owner,
            minutes,
            keep,
            entries: Vec::new(),
        })
    }

    fn valid(&self) -> bool {
        let mut ids = HashSet::new();
        self.version == 1
            && options(self.minutes, self.keep)
            && self.folder.is_absolute()
            && self
                .folder
                .file_name()
                .and_then(|s| s.to_str())
                .and_then(|s| s.strip_prefix("Plotema Backups "))
                .is_some_and(generated)
            && generated(&self.owner)
            && self.entries.len() <= 30
            && self.entries.iter().all(|e| {
                generated(&e.id)
                    && ids.insert(&e.id)
                    && valid_digest(&e.report.sha256)
                    && e.report.bytes > 0
                    && e.report.bytes == e.file.bytes
                    && !e.report.managed
            })
    }

    fn check_root(&self) -> Result<()> {
        let meta = fs::symlink_metadata(&self.folder).map_err(|_| MISSING)?;
        if !meta.is_dir()
            || !ordinary(&meta)
            || self.folder.canonicalize().map_err(|_| MISSING)? != self.folder
        {
            return Err(MISSING);
        }
        let marker = self.folder.join(MARKER);
        if inspect(&marker)?.bytes != self.owner.len() as u64 {
            return Err(CHANGED);
        }
        let mut bytes = [0; 36];
        File::open(marker)
            .and_then(|mut file| file.read_exact(&mut bytes))
            .map_err(|_| MISSING)?;
        if bytes != self.owner.as_bytes() {
            return Err(CHANGED);
        }
        Ok(())
    }
}

impl Schedule {
    pub fn new(database: PathBuf) -> Self {
        Self {
            database,
            error: None,
            observer: None,
        }
    }

    fn settings_path(&self) -> PathBuf {
        self.database.with_added_extension("backups.json")
    }

    fn lock(&self) -> Result<File> {
        let path = self.database.with_added_extension("backups.lock");
        match inspect(&path) {
            Ok(_) | Err(MISSING) => {}
            _ => return Err(CONFIG),
        }
        let file = OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(path)
            .map_err(|_| CONFIG)?;
        file.try_lock().map_err(|e| match e {
            TryLockError::WouldBlock => BUSY,
            TryLockError::Error(_) => CONFIG,
        })?;
        Ok(file)
    }

    fn read(&self) -> Result<Option<Settings>> {
        let path = self.settings_path();
        match inspect(&path) {
            Err(MISSING) => return Ok(None),
            Ok(mark) if mark.bytes <= MAX_CONFIG => {}
            _ => return Err(CONFIG),
        }
        let file = File::open(path).map_err(|_| CONFIG)?;
        let mut data = Vec::new();
        file.take(MAX_CONFIG + 1)
            .read_to_end(&mut data)
            .map_err(|_| CONFIG)?;
        if data.len() as u64 > MAX_CONFIG {
            return Err(CONFIG);
        }
        let settings: Settings = serde_json::from_slice(&data).map_err(|_| CONFIG)?;
        if !settings.valid() {
            return Err(CONFIG);
        }
        Ok(Some(settings))
    }

    fn save(&self, settings: &Settings) -> Result<()> {
        let path = self.settings_path();
        if !settings.valid() {
            return Err(CONFIG);
        }
        let data = serde_json::to_vec(settings).map_err(|_| CONFIG)?;
        if data.len() as u64 > MAX_CONFIG {
            return Err(CONFIG);
        }
        let mut tmp = NamedTempFile::new_in(path.parent().ok_or(CONFIG)?).map_err(|_| CONFIG)?;
        tmp.write_all(&data)
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|_| CONFIG)?;
        tmp.persist(&path).map_err(|_| CONFIG)?;
        #[cfg(unix)]
        File::open(path.parent().ok_or(CONFIG)?)
            .and_then(|d| d.sync_all())
            .map_err(|_| CONFIG)?;
        Ok(())
    }

    pub fn status(&self) -> Value {
        let (settings, error) = match self.read() {
            Ok(s) => (s, self.error),
            Err(code) => (None, Some(code)),
        };
        let mut status = json!({"enabled":false, "minutes":60, "keep":7, "entries":[]});
        if let Some(s) = settings {
            let entries: Vec<_> = s
                .entries
                .iter()
                .map(|e| {
                    let mut row = json!(e.report);
                    row["name"] = json!(e.name());
                    row
                })
                .collect();
            status = json!({"enabled":s.enabled,"minutes":s.minutes,"keep":s.keep,
                "folder":display(&s.folder),"entries":entries});
        }
        if let Some(code) = error {
            status["error"] = json!(code);
        }
        status
    }

    fn write(&mut self, f: impl FnOnce(&mut Self, Option<Settings>) -> Result<()>) -> Result<()> {
        // Keep a separate lock across atomic replacement. A second app must
        // read the latest disk settings only after acquiring this lock.
        let result = self.lock().and_then(|_guard| {
            let current = self.read()?;
            f(self, current)
        });
        self.error = result.err();
        result
    }

    pub fn configure(&mut self, parent: Option<PathBuf>, minutes: u32, keep: usize) -> Result<()> {
        if !options(minutes, keep) {
            return Err(CONFIG);
        }
        self.write(|this, previous| {
            let mut s = match parent {
                Some(folder) => Settings::new(&folder, minutes, keep)?,
                None => previous.ok_or(DISABLED)?,
            };
            s.check_root()?;
            s.enabled = true;
            s.minutes = minutes;
            s.keep = keep;
            this.save(&s)?;
            this.observer = None;
            Ok(())
        })
    }

    pub fn disable(&mut self) -> Result<()> {
        self.write(|this, previous| {
            this.observer = None;
            if let Some(mut s) = previous {
                s.enabled = false;
                this.save(&s)?;
            }
            Ok(())
        })
    }

    pub fn entry(&self, sha256: &str) -> Result<PathBuf> {
        if !valid_digest(sha256) {
            return Err(MISSING);
        }
        let _guard = self.lock()?;
        let s = self.read()?.ok_or(MISSING)?;
        let entry = s
            .entries
            .iter()
            .find(|e| e.report.sha256 == sha256)
            .ok_or(MISSING)?;
        s.check_root()?;
        // Selection verifies the full archive against the requested digest
        // before reporting its contents, then restore verifies it again.
        let path = s.folder.join(entry.name());
        if inspect(&path)? != entry.file {
            return Err(CHANGED);
        }
        Ok(path)
    }

    pub fn run(&mut self, force: bool) -> Result<()> {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_err(|_| STORAGE)?
            .as_millis();
        self.run_at(force, now)
    }

    fn run_at(&mut self, force: bool, now: u128) -> Result<()> {
        if !force && self.read().is_ok_and(|s| !s.is_some_and(|s| s.enabled)) {
            self.error = None;
            self.observer = None;
            return Ok(());
        }
        self.write(|this, current| {
            let Some(mut s) = current.filter(|s| s.enabled) else {
                return if force { Err(DISABLED) } else { Ok(()) };
            };
            s.check_root()?;
            if !force
                && let Some(latest) = s.entries.first()
                && let Some(elapsed) = now.checked_sub(u128::from(latest.report.created_at))
                && elapsed < u128::from(s.minutes) * 60_000
            {
                return Ok(());
            }
            let source = inspect(&this.database)?;
            // A replaced database on Unix may leave the original connection
            // reading a different inode indefinitely.
            #[cfg(unix)]
            if this
                .observer
                .as_ref()
                .is_some_and(|o| o.identity != source.identity)
            {
                this.observer = None;
            }
            if this.observer.is_none() {
                this.observer = Observer::open(&this.database, &source);
            }
            let before = this.observer.as_ref().and_then(Observer::version);
            if !force
                && let Some(latest) = s.entries.first()
                && let Some((id, version)) =
                    this.observer.as_ref().and_then(|o| o.published.as_ref())
                && *id == latest.id
                && Some(*version) == before
                && inspect(&s.folder.join(latest.name())).ok().as_ref() == Some(&latest.file)
            {
                return Ok(());
            }
            s.check_root()?;
            let id = Uuid::new_v4().to_string();
            let path = s.folder.join(format!("automatic-{id}.plotema-backup"));
            let report = backup::create_local(&this.database, &path).map_err(|e| e.code())?;
            s.check_root()?;
            let file = inspect(&path)?;
            let after = this.observer.as_ref().and_then(Observer::version);
            let fresh = Entry { id, report, file };
            let published = before
                .filter(|v| Some(*v) == after)
                .map(|v| (fresh.id.clone(), v));
            if s.entries.len() >= s.keep {
                fresh.checked(&s.folder)?;
                // Missing and replaced files should not evict an older good copy.
                s.entries
                    .retain(|e| inspect(&s.folder.join(e.name())).ok().as_ref() == Some(&e.file));
            }
            s.entries.insert(0, fresh);
            let retired = s.entries.split_off(s.keep.min(s.entries.len()));
            // Publish first. On a settings write failure no old copy is touched.
            // A crash after publication can only leave extra files on disk.
            this.save(&s)?;
            if let Some(observer) = &mut this.observer {
                observer.published = published;
            }
            if before.is_none() || after.is_none() {
                this.observer = None;
            }
            for old in retired {
                s.check_root()?;
                if let Ok(path) = old.checked(&s.folder) {
                    s.check_root()?;
                    let newest = &s.entries[0];
                    if inspect(&s.folder.join(newest.name()))? != newest.file {
                        return Err(CHANGED);
                    }
                    if inspect(&path)? == old.file {
                        fs::remove_file(path).map_err(|_| STORAGE)?;
                    }
                }
            }
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use plotema_core::Store;
    use tempfile::{TempDir, tempdir};

    fn fixture() -> (TempDir, Store, Schedule) {
        let home = tempdir().unwrap();
        let db = home.path().join("workspace.sqlite3");
        let store = Store::open(&db).unwrap();
        (home, store, Schedule::new(db))
    }

    fn enable(home: &TempDir, s: &mut Schedule) {
        s.configure(Some(home.path().to_owned()), 15, 3).unwrap();
        s.run(false).unwrap();
    }

    fn settings(s: &Schedule) -> Settings {
        s.read().unwrap().unwrap()
    }

    fn latest(s: &Schedule) -> PathBuf {
        let set = settings(s);
        set.folder.join(set.entries[0].name())
    }

    #[test]
    fn disabled_by_default_strict_options_and_durable_consent() {
        let (home, _store, mut s) = fixture();
        s.run(false).unwrap();
        assert_eq!(
            s.status(),
            json!({"enabled":false,"minutes":60,"keep":7,"entries":[]})
        );
        assert!(!s.settings_path().exists());
        assert_eq!(s.run(true), Err(DISABLED));
        assert_eq!(s.configure(None, 15, 3), Err(DISABLED));
        for (min, count) in [(0, 3), (15, 0), (360, 31), (30, 14)] {
            assert_eq!(
                s.configure(Some(home.path().to_owned()), min, count),
                Err(CONFIG)
            );
        }
        let missing = home.path().join("disconnected");
        assert_eq!(s.configure(Some(missing.clone()), 15, 3), Err(MISSING));
        assert!(!missing.exists());
        enable(&home, &mut s);
        let report = backup::verify(&latest(&s)).unwrap();
        let row = &s.status()["entries"][0];
        assert_eq!(row["sha256"], report.sha256);
        assert_eq!(row["createdAt"], report.created_at);
        assert_eq!(
            row["name"],
            latest(&s).file_name().unwrap().to_str().unwrap()
        );
        assert_eq!(s.entry(&report.sha256), Ok(latest(&s)));
        assert_eq!(s.entry("../other"), Err(MISSING));
        assert_eq!(s.entry(&"0".repeat(64)), Err(MISSING));
        s.disable().unwrap();
        let mut reopened = Schedule::new(s.database.clone());
        reopened.run_at(false, u128::MAX).unwrap();
        assert_eq!(reopened.status()["enabled"], false);
        assert_eq!(reopened.entry(&report.sha256), Ok(latest(&s)));
        assert_eq!(reopened.run(true), Err(DISABLED));
        reopened.configure(None, 1440, 30).unwrap();
        assert_eq!(s.status()["enabled"], true);
        assert_eq!(s.status()["minutes"], 1440);
        assert_eq!(s.status()["keep"], 30);
        assert_eq!(s.status()["entries"].as_array().unwrap().len(), 1);
    }

    #[test]
    fn change_detection_uses_live_commits_and_honors_interval_across_restart() {
        let (home, mut store, mut s) = fixture();
        enable(&home, &mut s);
        let original = latest(&s);
        let due = u128::from(settings(&s).entries[0].report.created_at) + 15 * 60_000;
        s.run_at(false, due).unwrap();
        assert_eq!(latest(&s), original);
        store.call("save",json!({"project":{
            "id":"script","title":"The rehearsal","updatedAt":0,"revision":0,"characters":[],
            "scenes":[{"id":"scene","title":"A","heading":"","synopsis":"","notes":"","status":"draft",
                "blocks":[{"kind":"action","speaker":"","text":"Dusk","id":"line"}],"choices":[]}]
        }})).unwrap();
        s.run_at(false, due - 1).unwrap();
        assert_eq!(latest(&s), original);
        s.run_at(false, due).unwrap();
        let next = latest(&s);
        assert_ne!(next, original);
        assert_eq!(backup::verify(&next).unwrap().projects, 1);
        assert_eq!(backup::verify(&original).unwrap().projects, 0);
        s.run_at(false, u128::MAX).unwrap();
        assert_eq!(latest(&s), next);
        let mut reopened = Schedule::new(s.database.clone());
        let next_due = u128::from(settings(&s).entries[0].report.created_at) + 15 * 60_000;
        reopened.run_at(false, next_due - 1).unwrap();
        assert_eq!(latest(&s), next);
        reopened.run_at(false, next_due).unwrap();
        assert_ne!(latest(&s), next);
        let forced = latest(&s);
        reopened.run(true).unwrap();
        assert_ne!(latest(&s), forced);
    }

    #[test]
    fn each_writer_reloads_settings_under_a_shared_process_lock() {
        let (home, _store, mut first) = fixture();
        enable(&home, &mut first);
        let mut second = Schedule::new(first.database.clone());
        let lock = first.lock().unwrap();
        assert_eq!(second.configure(None, 360, 7), Err(BUSY));
        assert_eq!(second.run(true), Err(BUSY));
        assert_eq!(second.disable(), Err(BUSY));
        drop(lock);
        second.disable().unwrap();
        first.run_at(false, u128::MAX).unwrap();
        assert_eq!(first.status()["enabled"], false);
        assert_eq!(settings(&first).entries.len(), 1);
        second.configure(None, 360, 7).unwrap();
        first.run(true).unwrap();
        assert_eq!(second.status()["minutes"], 360);
        assert_eq!(settings(&second).entries.len(), 2);
    }

    #[test]
    fn damaged_settings_are_never_silently_overwritten() {
        let (home, _store, mut s) = fixture();
        enable(&home, &mut s);
        let path = latest(&s);
        let mut invalid = json!(settings(&s));
        invalid["entries"][0]["id"] = json!("../../script");
        for bad in [
            b"{".to_vec(),
            serde_json::to_vec(&invalid).unwrap(),
            vec![b' '; MAX_CONFIG as usize + 1],
        ] {
            fs::write(s.settings_path(), &bad).unwrap();
            assert_eq!(s.status()["enabled"], false);
            assert_eq!(s.status()["error"], CONFIG);
            assert_eq!(s.run(false), Err(CONFIG));
            assert_eq!(
                s.configure(Some(home.path().to_owned()), 15, 3),
                Err(CONFIG)
            );
            assert_eq!(s.disable(), Err(CONFIG));
            assert_eq!(fs::read(s.settings_path()).unwrap(), bad);
            assert!(path.exists());
        }
    }

    #[test]
    fn offline_or_substituted_folder_is_never_recreated_or_adopted() {
        let (home, _store, mut s) = fixture();
        enable(&home, &mut s);
        let folder = settings(&s).folder;
        let offline = home.path().join("removed");
        let file = latest(&s);
        fs::rename(&folder, &offline).unwrap();
        assert_eq!(s.run(true), Err(MISSING));
        assert_eq!(s.status()["enabled"], true);
        assert_eq!(s.status()["error"], MISSING);
        assert!(!folder.exists());
        fs::create_dir(&folder).unwrap();
        assert_eq!(s.run(true), Err(MISSING));
        fs::write(folder.join(MARKER), Uuid::new_v4().to_string()).unwrap();
        assert_eq!(s.run(true), Err(CHANGED));
        assert_eq!(fs::read_dir(&folder).unwrap().count(), 1);
        fs::rename(&folder, home.path().join("substitute")).unwrap();
        fs::rename(offline, &folder).unwrap();
        s.run(true).unwrap();
        assert!(s.status().get("error").is_none());
        assert_eq!(settings(&s).entries.len(), 2);
        s.configure(Some(home.path().to_owned()), 60, 7).unwrap();
        assert_ne!(settings(&s).folder, folder);
        assert!(settings(&s).entries.is_empty());
        assert!(file.exists());
    }

    #[test]
    fn retention_requires_publication_and_skips_changed_or_untracked_files() {
        let (home, _store, mut s) = fixture();
        enable(&home, &mut s);
        s.configure(None, 15, 7).unwrap();
        let oldest = latest(&s);
        let manual = settings(&s)
            .folder
            .join(format!("automatic-{}.plotema-backup", Uuid::new_v4()));
        fs::copy(&oldest, &manual).unwrap();
        s.run(true).unwrap();
        let altered = latest(&s);
        let original = inspect(&altered).unwrap();
        let mut bytes = fs::read(&altered).unwrap();
        bytes[32] ^= 1;
        fs::write(&altered, &bytes).unwrap();
        File::options()
            .write(true)
            .open(&altered)
            .unwrap()
            .set_modified(original.modified)
            .unwrap();
        s.run(true).unwrap();
        s.run(true).unwrap();
        s.configure(None, 15, 3).unwrap();
        assert!(oldest.exists());
        assert_eq!(settings(&s).entries.len(), 4);
        s.run(true).unwrap();
        assert!(!oldest.exists());
        assert_eq!(fs::read(&altered).unwrap(), bytes);
        assert!(backup::verify(&manual).is_ok());
        let set = settings(&s);
        assert_eq!(set.entries.len(), 3);
        for entry in &set.entries {
            entry.checked(&set.folder).unwrap();
        }
    }

    #[test]
    fn a_missing_recent_backup_does_not_evict_an_older_good_copy() {
        let (home, _store, mut s) = fixture();
        enable(&home, &mut s);
        let oldest = latest(&s);
        s.run(true).unwrap();
        s.run(true).unwrap();
        fs::remove_file(latest(&s)).unwrap();
        s.run_at(false, u128::MAX).unwrap();
        assert!(oldest.exists());
        let set = settings(&s);
        assert_eq!(set.entries.len(), 3);
        for entry in &set.entries {
            entry.checked(&set.folder).unwrap();
        }
    }

    #[test]
    fn a_replaced_archive_cannot_redirect_inspection_or_retention() {
        let (home, _store, mut s) = fixture();
        enable(&home, &mut s);
        let path = latest(&s);
        let sha = settings(&s).entries[0].report.sha256.clone();
        let elsewhere = home.path().join("manual.plotema-backup");
        fs::rename(&path, &elsewhere).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(&elsewhere, &path).unwrap();
        #[cfg(windows)]
        if let Err(e) = std::os::windows::fs::symlink_file(&elsewhere, &path) {
            // Some Windows accounts lack SeCreateSymbolicLinkPrivilege.
            // Still exercise substitution by a foreign directory.
            assert_eq!(e.raw_os_error(), Some(1314));
            eprintln!("Windows denied symlink creation. Checking directory substitution instead.");
            fs::create_dir(&path).unwrap();
        }
        assert_eq!(s.entry(&sha), Err(CHANGED));
        for _ in 0..3 {
            s.run(true).unwrap();
        }
        assert!(fs::symlink_metadata(&path).is_ok());
        assert_eq!(backup::verify(&elsewhere).unwrap().sha256, sha);
    }

    #[test]
    fn managed_snapshot_refusal_cannot_retire_a_local_backup() {
        let (home, mut store, mut s) = fixture();
        enable(&home, &mut s);
        let first = latest(&s);
        s.run(true).unwrap();
        s.run(true).unwrap();
        store.enable_project_access().unwrap();
        assert_eq!(s.run(true), Err("backupManaged"));
        assert_eq!(fs::read_dir(settings(&s).folder).unwrap().count(), 4);
        assert!(first.exists());
        assert_eq!(s.status()["error"], "backupManaged");
    }
}
