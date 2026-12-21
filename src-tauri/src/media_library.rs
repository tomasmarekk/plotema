//! Device-only media folders. The webview can select a root through the
//! native picker but cannot supply paths or retrieve file contents.
use rusqlite::{Connection, OptionalExtension, params};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::{self, File, ReadDir},
    io::{self, Read},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Action {
    Status {
        id: String,
    },
    Choose {
        id: String,
    },
    Forget {
        id: String,
    },
    Start {
        id: String,
        token: String,
        sizes: Vec<u64>,
    },
    Read {
        token: String,
    },
    Stop {
        token: String,
    },
}

pub(super) struct Libraries {
    database: PathBuf,
    jobs: Mutex<HashMap<String, Arc<Job>>>,
}

#[derive(Clone, Copy)]
enum Binding<'a> {
    Load,
    Save(&'a Path),
    Forget,
}

struct Job {
    project: String,
    cancelled: AtomicBool,
    scan: Mutex<Scan>,
}

struct Scan {
    root: PathBuf,
    sizes: HashSet<u64>,
    stack: Vec<ReadDir>,
}

fn invalid() -> io::Error {
    io::Error::other("Unavailable folder")
}

fn linked(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        // Junctions and other reparse points can redirect outside the root.
        meta.file_attributes() & 0x400 != 0
    }
    #[cfg(not(windows))]
    meta.is_symlink()
}

fn directory(path: &Path) -> io::Result<ReadDir> {
    let meta = fs::symlink_metadata(path)?;
    if linked(&meta) || fs::canonicalize(path)? != path {
        return Err(invalid());
    }
    fs::read_dir(path)
}

fn check(cancelled: &AtomicBool) -> io::Result<()> {
    if cancelled.load(Ordering::Relaxed) {
        Err(io::ErrorKind::Interrupted.into())
    } else {
        Ok(())
    }
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    let mut result = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        write!(result, "{b:02x}").unwrap();
    }
    result
}

fn hash(path: &Path, meta: &fs::Metadata, cancelled: &AtomicBool) -> io::Result<String> {
    let mut file = File::open(path)?;
    let mut digest = Sha256::new();
    let mut buf = [0; 65536];
    let mut bytes = 0u64;
    loop {
        check(cancelled)?;
        let n = file.read(&mut buf)?;
        if n == 0 {
            break;
        }
        bytes += n as u64;
        digest.update(&buf[..n]);
    }
    let after = file.metadata()?;
    if bytes != meta.len() || bytes != after.len() || meta.modified().ok() != after.modified().ok()
    {
        return Err(invalid());
    }
    Ok(hex(&digest.finalize()))
}

impl Scan {
    // Limit both directory work and bytes per IPC response. The stack holds
    // one iterator per level, never the entire recording tree.
    fn read(&mut self, cancelled: &AtomicBool) -> io::Result<Value> {
        let mut files = Vec::new();
        let mut bytes = 0u64;
        for _ in 0..128 {
            check(cancelled)?;
            let Some(entries) = self.stack.last_mut() else {
                break;
            };
            let Some(entry) = entries.next() else {
                self.stack.pop();
                continue;
            };
            let entry = entry?;
            let path = entry.path();
            let meta = entry.metadata()?;
            if linked(&meta) {
                continue;
            }
            if meta.is_dir() {
                if self.stack.len() >= 128 {
                    return Err(invalid());
                }
                self.stack.push(directory(&path)?);
            } else if meta.is_file() {
                let size = meta.len();
                let digest = if self.sizes.contains(&size) {
                    bytes = bytes.saturating_add(size);
                    hash(&path, &meta, cancelled).ok()
                } else {
                    None
                };
                files.push(
                    json!({"name":entry.file_name().to_string_lossy(),"size":size,"hash":digest}),
                );
                if bytes >= 4 * 1024 * 1024 {
                    break;
                }
            }
        }
        check(cancelled)?;
        let done = self.stack.is_empty();
        if done && !self.root.is_dir() {
            return Err(invalid());
        }
        Ok(json!({"files":files,"done":done}))
    }
}

impl Libraries {
    pub(super) fn new(local: PathBuf) -> Self {
        Self {
            database: local.join("media-libraries.sqlite3"),
            jobs: Mutex::default(),
        }
    }

    fn binding(&self, id: &str, change: Binding<'_>) -> rusqlite::Result<Option<PathBuf>> {
        if !matches!(change, Binding::Save(_))
            && !self
                .database
                .try_exists()
                .map_err(|_| rusqlite::Error::InvalidPath(self.database.clone()))?
        {
            return Ok(None);
        }
        let db = Connection::open(&self.database)?;
        db.execute_batch(
            "CREATE TABLE IF NOT EXISTS folders(project TEXT PRIMARY KEY, root TEXT NOT NULL)",
        )?;
        match change {
            Binding::Save(path) => {
                db.execute(
                    "INSERT OR REPLACE INTO folders(project,root) VALUES(?1,?2)",
                    params![id, path.to_str()],
                )?;
                Ok(Some(path.into()))
            }
            Binding::Forget => {
                db.execute("DELETE FROM folders WHERE project=?1", [id])?;
                Ok(None)
            }
            Binding::Load => db
                .query_row("SELECT root FROM folders WHERE project=?1", [id], |row| {
                    row.get::<_, String>(0).map(PathBuf::from)
                })
                .optional(),
        }
    }

    fn execute(
        &self,
        request: Action,
        picked: Option<PathBuf>,
    ) -> Result<Value, Box<dyn std::error::Error>> {
        let jobs = || self.jobs.lock().map_err(|_| invalid());
        let mut result = Value::Null;
        match request {
            Action::Read { token } => {
                let job = jobs()?.get(&token).cloned().ok_or_else(invalid)?;
                let batch = job
                    .scan
                    .try_lock()
                    .map_err(|_| invalid())?
                    .read(&job.cancelled);
                if !batch.as_ref().is_ok_and(|v| v["done"] == false) {
                    let mut active = jobs()?;
                    if active
                        .get(&token)
                        .is_some_and(|current| Arc::ptr_eq(&job, current))
                    {
                        active.remove(&token);
                    }
                }
                result = batch?;
            }
            Action::Stop { token } => {
                if let Some(job) = jobs()?.remove(&token) {
                    job.cancelled.store(true, Ordering::Relaxed);
                }
            }
            Action::Start { id, token, sizes } => {
                let root = self.binding(&id, Binding::Load)?.ok_or_else(invalid)?;
                let stack = vec![directory(&root)?];
                let scan = Scan {
                    root,
                    sizes: sizes.into_iter().collect(),
                    stack,
                };
                let mut active = jobs()?;
                if active.len() >= 8
                    || active.contains_key(&token)
                    || self.binding(&id, Binding::Load)?.as_ref() != Some(&scan.root)
                {
                    return Err(invalid().into());
                }
                active.insert(
                    token,
                    Arc::new(Job {
                        project: id,
                        cancelled: AtomicBool::new(false),
                        scan: Mutex::new(scan),
                    }),
                );
            }
            Action::Choose { ref id } | Action::Status { ref id } | Action::Forget { ref id } => {
                let root;
                let change = match request {
                    Action::Choose { .. } => {
                        let Some(path) = picked else {
                            return Ok(Value::Null);
                        };
                        root = fs::canonicalize(path)?;
                        directory(&root)?;
                        fs::create_dir_all(self.database.parent().ok_or_else(invalid)?)?;
                        Binding::Save(&root)
                    }
                    Action::Forget { .. } => Binding::Forget,
                    _ => Binding::Load,
                };
                let saved = self.binding(id, change)?;
                if !matches!(change, Binding::Load) {
                    jobs()?.retain(|_, job| {
                        if job.project != *id {
                            return true;
                        }
                        job.cancelled.store(true, Ordering::Relaxed);
                        false
                    });
                }
                if let Some(folder) = saved {
                    result =
                        json!({"name":folder.file_name().unwrap_or_default().to_string_lossy()});
                }
            }
        }
        Ok(result)
    }
}

#[tauri::command]
pub(super) async fn media_library(
    window: tauri::WebviewWindow,
    libraries: State<'_, Arc<Libraries>>,
    request: Action,
) -> Result<Value, &'static str> {
    let state = Arc::clone(libraries.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let picked = if matches!(request, Action::Choose { .. }) {
            window
                .app_handle()
                .dialog()
                .file()
                .set_parent(&window)
                .blocking_pick_folder()
                .and_then(|f| f.into_path().ok())
        } else {
            None
        };
        state.execute(request, picked).map_err(|_| "unavailable")
    })
    .await
    .map_err(|_| "unavailable")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn run(s: &Libraries, v: Value) -> Result<Value, Box<dyn std::error::Error>> {
        s.execute(serde_json::from_value(v)?, None)
    }
    fn choose(s: &Libraries, path: &Path) {
        let v = s
            .execute(Action::Choose { id: "film".into() }, Some(path.into()))
            .unwrap();
        assert_eq!(
            v,
            json!({"name":path.file_name().unwrap().to_str().unwrap()})
        );
    }
    fn start(s: &Libraries, token: &str) -> bool {
        run(
            s,
            json!({"kind":"start","id":"film","token":token,"sizes":[3,1048576]}),
        )
        .is_ok()
    }
    fn read(s: &Libraries, token: &str) -> Value {
        run(s, json!({"kind":"read","token":token})).unwrap()
    }

    #[test]
    fn reconnects_moves_and_forgets_only_after_explicit_selection() {
        let local = tempdir().unwrap();
        let data = tempdir().unwrap();
        let dir = data.path().join("takes");
        let moved = data.path().join("alternate");
        fs::create_dir(&dir).unwrap();
        let s = Libraries::new(local.path().into());
        let status = json!({"kind":"status","id":"film"});
        assert_eq!(run(&s, status.clone()).unwrap(), Value::Null);
        assert!(!s.database.exists());
        choose(&s, &dir);
        drop(s);
        let s = Libraries::new(local.path().into());
        assert_eq!(
            run(&s, json!({"kind":"status","id":"other"})).unwrap(),
            Value::Null
        );
        assert_eq!(
            run(&s, json!({"kind":"choose","id":"film"})).unwrap(),
            Value::Null
        );
        fs::rename(&dir, &moved).unwrap();
        assert_eq!(run(&s, status.clone()).unwrap(), json!({"name":"takes"}));
        assert!(!start(&s, "disconnected"));
        fs::rename(&moved, &dir).unwrap();
        assert!(start(&s, "reconnected"));
        assert_eq!(read(&s, "reconnected"), json!({"files":[],"done":true}));
        fs::rename(&dir, &moved).unwrap();
        choose(&s, &moved);
        assert!(start(&s, "new"));
        run(&s, json!({"kind":"forget","id":"film"})).unwrap();
        assert!(moved.is_dir());
        assert!(s.jobs.lock().unwrap().is_empty());
        assert_eq!(run(&s, status).unwrap(), Value::Null);
        assert!(!start(&s, "forgotten"));
    }

    #[test]
    fn pages_nested_files_and_hashes_only_matching_sizes_without_paths() {
        let local = tempdir().unwrap();
        let data = tempdir().unwrap();
        let dir = data.path().join("private");
        fs::create_dir(&dir).unwrap();
        for n in 0..300 {
            fs::write(dir.join(format!("{n}.wav")), b"abc").unwrap();
        }
        fs::write(data.path().join("image.png"), b"other").unwrap();
        fs::write(dir.join("large.wav"), vec![2u8; 1048576]).unwrap();
        let s = Libraries::new(local.path().into());
        choose(&s, data.path());
        assert!(start(&s, "a"));
        assert!(!start(&s, "a"));
        assert!(start(&s, "b"));
        assert_eq!(read(&s, "b")["done"], false);
        run(&s, json!({"kind":"stop","token":"b"})).unwrap();
        assert!(run(&s, json!({"kind":"read","token":"b"})).is_err());
        let mut files = Vec::new();
        loop {
            let v = read(&s, "a");
            assert!(!v.to_string().contains("private"));
            let batch = v["files"].as_array().unwrap();
            assert!(batch.len() <= 128);
            files.extend(batch.iter().cloned());
            if v["done"] == true {
                break;
            }
        }
        assert_eq!(files.len(), 302);
        let expected = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
        assert_eq!(files.iter().filter(|v| v["hash"] == expected).count(), 300);
        assert!(files.contains(&json!({"name":"image.png","size":5,"hash":null})));
        assert!(files.contains(&json!({"name":"large.wav","size":1048576,"hash":hex(&Sha256::digest(vec![2u8;1048576]))})));
        assert!(s.jobs.lock().unwrap().is_empty());
    }

    #[test]
    fn rejects_paths_and_interrupts_an_active_job_on_remap() {
        let local = tempdir().unwrap();
        let data = tempdir().unwrap();
        let second = tempdir().unwrap();
        let s = Libraries::new(local.path().into());
        assert!(run(&s, json!({"kind":"choose","id":"film","path":"."})).is_err());
        assert!(run(&s, json!({"kind":"read","token":"none","path":"."})).is_err());
        choose(&s, data.path());
        assert!(start(&s, "old"));
        let job = s.jobs.lock().unwrap()["old"].clone();
        choose(&s, second.path());
        assert!(job.scan.lock().unwrap().read(&job.cancelled).is_err());
        let file = second.path().join("edited.wav");
        fs::write(&file, b"abc").unwrap();
        let meta = fs::metadata(&file).unwrap();
        fs::write(&file, b"edited").unwrap();
        assert!(hash(&file, &meta, &AtomicBool::new(false)).is_err());
        assert!(hash(&file, &fs::metadata(&file).unwrap(), &job.cancelled).is_err());
    }

    #[test]
    fn skips_links_to_other_media_and_cycles() {
        let local = tempdir().unwrap();
        let data = tempdir().unwrap();
        let outside = tempdir().unwrap();
        let s = Libraries::new(local.path().into());
        fs::write(outside.path().join("hidden.wav"), b"abc").unwrap();
        let link = data.path().join("other");
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.path(), &link).unwrap();
        #[cfg(windows)]
        {
            // Developer Mode is optional on Windows. The separate reparse
            // check also covers NTFS junctions without a symlink privilege.
            if let Err(e) = std::os::windows::fs::symlink_dir(outside.path(), &link) {
                assert_eq!(e.raw_os_error(), Some(1314));
                return;
            }
        }
        choose(&s, data.path());
        assert!(start(&s, "links"));
        assert_eq!(read(&s, "links"), json!({"files":[],"done":true}));
    }
}
