//! Private desktop write-ahead drafts. These never enter the workspace
//! database, backups, project exports or the server command dispatcher.
use super::{Failure, Workspace, storage};
use plotema_core::Store;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::{self, File, OpenOptions, TryLockError},
    io::{ErrorKind, Read, Write},
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use tauri::State;
use tempfile::NamedTempFile;
use uuid::Uuid;

const MAGIC: &[u8] = b"PLTDRAFT\x01";
const LIMIT: usize = 12 * 1024 * 1024;
const INVALID: &str = "drInvalid";
const UNAVAILABLE: &str = "drUnavailable";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Action {
    Write { token: String, draft: Draft },
    Clear { token: String },
    List,
    Inspect { token: String, digest: String },
    Discard { token: String, digest: String },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Draft {
    id: String,
    revision: i64,
    updated_at: i64,
    title: String,
    change: Change,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Change {
    Scenes(Vec<Value>),
    Project(Value),
}

#[derive(Serialize, Deserialize)]
struct Entry {
    token: String,
    time: i64,
    draft: Draft,
}

impl Draft {
    // Keep the existing unsaved document even if business validation or
    // the workspace size limit would reject an ordinary save.
    fn check(&self) -> Result<()> {
        if self.id.is_empty()
            || self.revision < 1
            || self.revision == i64::MAX
            || self.updated_at < 0
        {
            return Err(INVALID);
        }
        match &self.change {
            Change::Project(p)
                if p["id"] == self.id
                    && p["revision"] == self.revision
                    && p["updatedAt"] == self.updated_at
                    && p["title"] == self.title =>
            {
                Ok(())
            }
            Change::Scenes(scenes) if !scenes.is_empty() && scenes.len() <= 10_000 => Ok(()),
            _ => Err(INVALID),
        }
    }

    fn inspect(self, store: &mut Store) -> Result<Value> {
        self.check()?;
        let mut base = store
            .call("get", json!({"id":self.id,"revision":self.revision}))
            .map_err(|_| INVALID)?;
        if base["updatedAt"] != self.updated_at {
            return Err(INVALID);
        }
        let project = match self.change {
            Change::Project(project) => project,
            Change::Scenes(edits) => {
                if base["title"] != self.title {
                    return Err(INVALID);
                }
                let mut changed = HashMap::new();
                for edit in edits {
                    let id = edit["id"].as_str().ok_or(INVALID)?.to_owned();
                    if changed.insert(id, edit).is_some() {
                        return Err(INVALID);
                    }
                }
                for scene in base["scenes"].as_array_mut().ok_or(INVALID)? {
                    if let Some(edit) = changed.remove(scene["id"].as_str().ok_or(INVALID)?) {
                        *scene = edit;
                    }
                }
                if !changed.is_empty() {
                    return Err(INVALID);
                }
                base
            }
        };
        let head = store
            .call("get", json!({"id":self.id}))
            .map_err(|_| INVALID)?;
        let latest = head["revision"].as_i64().ok_or(INVALID)?;
        // The process could have died after SQLite committed but before
        // the frontend retired the journal. Detect that exact snapshot.
        let mut saved = head;
        if latest > self.revision + 1 {
            saved = store
                .call("get", json!({"id":self.id,"revision":self.revision+1}))
                .map_err(|_| INVALID)?;
        }
        saved["revision"] = json!(self.revision);
        saved["updatedAt"] = json!(self.updated_at);
        let matches = saved == project;
        let valid = store.call("validate", json!({"project":project})).is_ok();
        Ok(json!({"project":project,"latest":latest,"saved":matches,"valid":valid}))
    }
}

// Each editor owns one lock for the lifetime of its dirty draft. OS locks
// expire on process death. File names are derived only from canonical UUIDs.
pub(super) struct Journal {
    dir: PathBuf,
    active: HashMap<String, File>,
}

fn ordinary(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return false;
        }
    }
    !meta.is_symlink()
}

fn check_token(token: &str) -> Result<()> {
    let id = Uuid::parse_str(token).map_err(|_| INVALID)?;
    if id.to_string() != token {
        return Err(INVALID);
    }
    Ok(())
}

impl Journal {
    pub(super) fn new(root: &Path) -> Self {
        Self {
            dir: root.join("Drafts"),
            active: HashMap::new(),
        }
    }

    fn ready(&self, create: bool) -> Result<bool> {
        if create {
            let mut builder = fs::DirBuilder::new();
            #[cfg(unix)]
            {
                use std::os::unix::fs::DirBuilderExt;
                builder.mode(0o700);
            }
            match builder.recursive(false).create(&self.dir) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {}
                Err(_) => return Err(UNAVAILABLE),
            }
        }
        match fs::symlink_metadata(&self.dir) {
            Ok(meta) if ordinary(&meta) && meta.is_dir() => Ok(true),
            Err(e) if !create && e.kind() == ErrorKind::NotFound => Ok(false),
            _ => Err(UNAVAILABLE),
        }
    }

    fn path(&self, token: &str) -> PathBuf {
        self.dir.join(format!("{token}.draft"))
    }
    fn guard(&self, token: &str) -> PathBuf {
        self.dir.join(format!("{token}.lock"))
    }

    fn write(&mut self, token: String, draft: Draft) -> Result<()> {
        check_token(&token)?;
        draft.check()?;
        self.ready(true)?;
        let time = (time::OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64;
        let bytes = serde_json::to_vec(&Entry {
            token: token.clone(),
            time,
            draft,
        })
        .map_err(|_| INVALID)?;
        if bytes.len() > LIMIT {
            return Err(UNAVAILABLE);
        }
        let path = self.path(&token);
        if !self.active.contains_key(&token) {
            if path.try_exists().map_err(|_| UNAVAILABLE)? {
                return Err(UNAVAILABLE);
            }
            let guard = File::create_new(self.guard(&token)).map_err(|_| UNAVAILABLE)?;
            guard.try_lock().map_err(|_| UNAVAILABLE)?;
            self.active.insert(token, guard);
        }
        let mut tmp = NamedTempFile::new_in(&self.dir).map_err(|_| UNAVAILABLE)?;
        tmp.write_all(MAGIC)
            .and_then(|_| tmp.write_all(&Sha256::digest(&bytes)))
            .and_then(|_| tmp.write_all(&bytes))
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|_| UNAVAILABLE)?;
        tmp.persist(path).map_err(|_| UNAVAILABLE)?;
        Ok(())
    }

    fn clear(&mut self, token: &str) -> Result<()> {
        if !self.active.contains_key(token) {
            return Ok(());
        }
        self.ready(false)?;
        match fs::remove_file(self.path(token)) {
            Ok(()) => {}
            Err(e) if e.kind() == ErrorKind::NotFound => {}
            Err(_) => return Err(UNAVAILABLE),
        }
        self.active.remove(token);
        fs::remove_file(self.guard(token)).map_err(|_| UNAVAILABLE)
    }

    fn lock(&self, token: &str) -> Result<Option<File>> {
        check_token(token)?;
        if self.active.contains_key(token) {
            return Ok(None);
        }
        let path = self.guard(token);
        let meta = fs::symlink_metadata(&path).map_err(|_| INVALID)?;
        if !ordinary(&meta) || !meta.is_file() {
            return Err(INVALID);
        }
        let f = OpenOptions::new()
            .read(true)
            .write(true)
            .open(path)
            .map_err(|_| UNAVAILABLE)?;
        match f.try_lock() {
            Ok(()) => Ok(Some(f)),
            Err(TryLockError::WouldBlock) => Ok(None),
            Err(_) => Err(UNAVAILABLE),
        }
    }

    fn read(&self, token: &str) -> Result<(Entry, String)> {
        let path = self.path(token);
        let meta = fs::symlink_metadata(&path).map_err(|_| INVALID)?;
        if !ordinary(&meta) || !meta.is_file() {
            return Err(INVALID);
        }
        let mut bytes = Vec::new();
        File::open(path)
            .map_err(|_| INVALID)?
            .take((LIMIT + MAGIC.len() + 33) as u64)
            .read_to_end(&mut bytes)
            .map_err(|_| INVALID)?;
        let (checksum, content) = bytes
            .strip_prefix(MAGIC)
            .and_then(|packet| packet.split_at_checked(32))
            .ok_or(INVALID)?;
        if content.len() > LIMIT || Sha256::digest(content).as_slice() != checksum {
            return Err(INVALID);
        }
        let entry: Entry = serde_json::from_slice(content).map_err(|_| INVALID)?;
        if entry.token != token {
            return Err(INVALID);
        }
        let digest = checksum
            .iter()
            .fold(String::with_capacity(64), |mut text, b| {
                use std::fmt::Write;
                write!(&mut text, "{b:02x}").unwrap();
                text
            });
        Ok((entry, digest))
    }

    fn list(&self) -> Result<Value> {
        let mut entries = Vec::new();
        let mut damaged = 0;
        if self.ready(false)? {
            for item in fs::read_dir(&self.dir).map_err(|_| UNAVAILABLE)? {
                let name = item.map_err(|_| UNAVAILABLE)?.file_name();
                let Some(token) = name.to_str().and_then(|s| s.strip_suffix(".draft")) else {
                    continue;
                };
                if check_token(token).is_err() {
                    continue;
                }
                let _guard = match self.lock(token) {
                    Ok(Some(f)) => f,
                    Ok(None) => continue,
                    Err(_) => {
                        damaged += 1;
                        continue;
                    }
                };
                match self.read(token) {
                    Ok((e, digest)) => entries
                        .push(json!({"token":token,"digest":digest,"time":e.time,
                        "id":e.draft.id,"title":e.draft.title,"revision":e.draft.revision})),
                    Err(_) => damaged += 1,
                }
            }
        }
        entries.sort_by_key(|e| std::cmp::Reverse(e["time"].as_i64()));
        Ok(json!({"entries":entries,"damaged":damaged}))
    }

    fn run(&mut self, store: &mut Store, action: Action) -> Result<Value> {
        if store.is_managed().map_err(|_| UNAVAILABLE)? {
            return Err(UNAVAILABLE);
        }
        match action {
            Action::Write { token, draft } => self.write(token, draft)?,
            Action::Clear { token } => self.clear(&token)?,
            Action::List => return self.list(),
            Action::Inspect {
                ref token,
                ref digest,
            }
            | Action::Discard {
                ref token,
                ref digest,
            } => {
                if !self.ready(false)? {
                    return Err(INVALID);
                }
                let guard = self.lock(token)?.ok_or(UNAVAILABLE)?;
                let (entry, stamp) = self.read(token)?;
                if stamp != *digest {
                    return Err(INVALID);
                }
                if matches!(action, Action::Inspect { .. }) {
                    return entry.draft.inspect(store);
                }
                fs::remove_file(self.path(token)).map_err(|_| UNAVAILABLE)?;
                drop(guard);
                fs::remove_file(self.guard(token)).map_err(|_| UNAVAILABLE)?;
            }
        }
        Ok(Value::Null)
    }
}

#[tauri::command]
pub(super) async fn draft_recovery(
    journal: State<'_, Arc<Mutex<Journal>>>,
    store: State<'_, Workspace>,
    request: Action,
) -> std::result::Result<Value, Failure> {
    let journal = Arc::clone(journal.inner());
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let mut db = store.lock().map_err(storage)?;
        let db = db
            .as_mut()
            .ok_or_else(|| storage("Workspace unavailable"))?;
        journal
            .lock()
            .map_err(storage)?
            .run(db, request)
            .map_err(|code| Failure {
                code,
                message: "Draft recovery unavailable".into(),
            })
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn setup(dir: &Path) -> (Store, Value, Journal, String) {
        let mut store = Store::open(dir.join("workspace.sqlite3")).unwrap();
        let project = json!({
            "id":"p","title":"Low water","revision":0,"updatedAt":0,"characters":[],
            "scenes":[{"id":"s","title":"Ferry","notes":"","status":"draft","heading":"",
                "blocks":[{"id":"b","kind":"action","speaker":"","text":"The horn sounds."}],
                "synopsis":"","choices":[]},
                {"id":"end","title":"Dock","notes":"old notes","status":"draft",
                "heading":"","blocks":[],"synopsis":"","choices":[]}]
        });
        let first = store.call("save", json!({"project":project})).unwrap();
        (store, first, Journal::new(dir), Uuid::new_v4().to_string())
    }
    fn packet(p: &Value, change: Value) -> Draft {
        serde_json::from_value(
            json!({"id":p["id"],"title":p["title"],"revision":p["revision"],
            "updatedAt":p["updatedAt"],"change":change}),
        )
        .unwrap()
    }
    fn action(row: &Value, kind: &str) -> Action {
        serde_json::from_value(json!({"kind":kind,"token":row["token"],"digest":row["digest"]}))
            .unwrap()
    }

    #[test]
    fn recover_the_last_flushed_scene_from_its_own_base_without_touching_the_head() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, first, mut writer, token) = setup(dir.path());
        let mut other = Journal::new(dir.path());
        let mut edit = first["scenes"][0].clone();
        for text in ["It rains.", "It starts to snow. 🌨"] {
            edit["blocks"][0]["text"] = json!(text);
            writer
                .write(token.clone(), packet(&first, json!({"scenes":[edit]})))
                .unwrap();
        }
        assert_eq!(other.list().unwrap()["entries"], json!([]));
        assert_eq!(writer.list().unwrap()["entries"], json!([]));
        assert!(
            other
                .write(token.clone(), packet(&first, json!({"project":first})))
                .is_err()
        );
        let mut newer = first.clone();
        newer["scenes"][1]["notes"] = json!("New notes");
        let latest = db.call("save", json!({"project":newer})).unwrap();
        drop(writer);
        let row = other.list().unwrap()["entries"][0].clone();
        let view = other.run(&mut db, action(&row, "inspect")).unwrap();
        assert_eq!(view["latest"], 2);
        assert_eq!(view["saved"], false);
        assert_eq!(view["valid"], true);
        assert_eq!(view["project"]["scenes"][0], edit);
        assert_eq!(view["project"]["scenes"][1], first["scenes"][1]);
        assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), latest);
        let mut stale = row.clone();
        stale["digest"] = json!("old");
        assert!(other.run(&mut db, action(&stale, "discard")).is_err());
        assert_eq!(other.list().unwrap()["entries"][0], row);
        other.run(&mut db, action(&row, "discard")).unwrap();
        assert_eq!(other.list().unwrap()["entries"], json!([]));
    }

    #[test]
    fn detect_a_commit_even_if_another_writer_has_advanced_the_head() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, mut p, mut writer, token) = setup(dir.path());
        p["title"] = json!("Flood tide");
        writer
            .write(token, packet(&p, json!({"project":p})))
            .unwrap();
        drop(writer);
        let mut second = db.call("save", json!({"project":p})).unwrap();
        second["title"] = json!("Another title");
        db.call("save", json!({"project":second})).unwrap();
        let mut reader = Journal::new(dir.path());
        let row = reader.list().unwrap()["entries"][0].clone();
        let result = reader.run(&mut db, action(&row, "inspect")).unwrap();
        assert_eq!(result["saved"], true);
        assert_eq!(result["latest"], 3);
        assert_eq!(result["project"], p);
    }

    #[test]
    fn a_failed_replacement_preserves_the_previous_draft_and_corruption_is_reported() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, p, mut writer, token) = setup(dir.path());
        let first = || packet(&p, json!({"project":p}));
        writer.write(token.clone(), first()).unwrap();
        let mut too_large = first();
        too_large.change = Change::Scenes(vec![json!({"id":"s","notes":"x".repeat(LIMIT)})]);
        assert!(writer.write(token.clone(), too_large).is_err());
        let (entry, _) = writer.read(&token).unwrap();
        assert_eq!(entry.draft.inspect(&mut db).unwrap()["project"], p);
        assert!(writer.write("../unrelated".into(), first()).is_err());
        let path = writer.path(&token);
        let mut data = fs::read(&path).unwrap();
        data[MAGIC.len()] ^= 1;
        fs::write(&path, data).unwrap();
        drop(writer);
        let reader = Journal::new(dir.path());
        assert_eq!(reader.list().unwrap(), json!({"entries":[],"damaged":1}));
        assert!(path.exists());
    }

    #[test]
    fn reject_unknown_duplicate_and_mismatched_scenes_and_keep_invalid_work_exportable() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, p, mut writer, token) = setup(dir.path());
        let s = &p["scenes"][0];
        for scenes in [json!([s, s]), json!([{"id":"no"}]), json!([])] {
            assert!(
                packet(&p, json!({"scenes":scenes}))
                    .inspect(&mut db)
                    .is_err()
            );
        }
        let mut changed = p.clone();
        changed["updatedAt"] = json!(1);
        assert!(
            packet(&changed, json!({"project":changed}))
                .inspect(&mut db)
                .is_err()
        );
        let mut bad = s.clone();
        bad["title"] = json!("");
        let view = packet(&p, json!({"scenes":[bad]}))
            .inspect(&mut db)
            .unwrap();
        assert_eq!(view["valid"], false);
        assert_eq!(view["project"]["scenes"][0], bad);
        writer
            .write(token.clone(), packet(&p, json!({"project":p})))
            .unwrap();
        writer.clear(&token).unwrap();
        writer.clear(&token).unwrap();
        assert_eq!(fs::read_dir(dir.path().join("Drafts")).unwrap().count(), 0);
        db.enable_project_access().unwrap();
        assert!(writer.run(&mut db, Action::List).is_err());
    }
}
