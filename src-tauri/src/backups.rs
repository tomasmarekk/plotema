//! Native workspace operations. Paths come exclusively from the application or
//! OS pickers. A webview can refer to an inspected archive only by its digest.
use super::{
    Failure,
    scheduled::{Schedule, display},
    storage,
};
use plotema_core::{
    Store,
    backup::{self, Report},
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

const FILE: &str = "workspace.sqlite3";
const MARKER: &str = ".plotema-recovery";
const SUFFIX: &str = "plotema-backup";
type Result<T> = std::result::Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Action {
    Status,
    Create,
    Inspect {
        digest: Option<String>,
    },
    Restore {
        digest: String,
    },
    Launch,
    Browse,
    Configure {
        minutes: u32,
        keep: usize,
        choose: bool,
    },
    Disable,
    Run,
}

// UTC keeps names sortable and unambiguous across time zones and DST changes.
fn stamp(date: time::OffsetDateTime) -> String {
    format!(
        "{}-{:02}{:02}{:02}Z",
        date.date(),
        date.hour(),
        date.minute(),
        date.second()
    )
}

struct Selection {
    path: PathBuf,
    report: Report,
}

impl Selection {
    fn verify(path: PathBuf, expected: Option<&str>) -> Result<Self> {
        let report = backup::verify(&path).map_err(|e| e.code())?;
        if expected.is_some_and(|sha| sha != report.sha256) {
            return Err("backupChanged");
        }
        Ok(Self { path, report })
    }

    fn detail(&self) -> Value {
        json!({"path":display(&self.path),"report":self.report})
    }

    fn recover(&self, parent: &Path, digest: &str) -> Result<PathBuf> {
        if self.report.sha256 != digest {
            return Err("backupChanged");
        }
        if self.report.managed {
            return Err("backupManaged");
        }
        // The output is always a new, empty folder. No files in the chosen
        // directory are replaced, including the live database and its WAL.
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        let dir = parent.join(format!(
            "Plotema Recovery {}-{}",
            stamp(
                time::OffsetDateTime::from_unix_timestamp((self.report.created_at / 1000) as i64)
                    .map_err(|_| "backupInvalid")?
            ),
            &uuid::Uuid::new_v4().simple().to_string()[..8]
        ));
        builder
            .recursive(false)
            .create(&dir)
            .map_err(|_| "backupStorage")?;
        if let Err(e) = backup::restore(&self.path, &dir.join(FILE), Some(digest), false) {
            // Only remove the new folder if it is still empty.
            let _ = fs::remove_dir(&dir);
            return Err(e.code());
        }
        let mut marker = fs::File::create_new(dir.join(MARKER)).map_err(|_| "backupStorage")?;
        marker
            .write_all(digest.as_bytes())
            .and_then(|_| marker.sync_all())
            .map_err(|_| "backupStorage")?;
        Ok(dir)
    }
}

fn is_copy(dir: &Path) -> bool {
    let marker = dir.join(MARKER);
    fs::symlink_metadata(&marker).is_ok_and(|m| m.is_file() && m.len() == 64)
        && fs::read(&marker).is_ok_and(|s| s.iter().all(u8::is_ascii_hexdigit))
        && fs::symlink_metadata(dir.join(FILE)).is_ok_and(|m| m.is_file())
}

fn launch(dir: &Path) -> Result<Value> {
    if !is_copy(dir) {
        return Err("backupNotCopy");
    }
    // Separate process, Store, timer and browser profile. The originating
    // window remains bound to its own database through close and autosave.
    let mut cmd = std::process::Command::new(std::env::current_exe().map_err(|_| "backupStorage")?);
    cmd.env("PLOTEMA_WORKSPACE", dir)
        .env("PLOTEMA_RECOVERY_INSTANCE", "1");
    #[cfg(windows)]
    cmd.env("WEBVIEW2_USER_DATA_FOLDER", dir.join("Profile"));
    #[cfg(target_os = "linux")]
    cmd.env("XDG_DATA_HOME", dir.join("Profile"))
        .env("XDG_CACHE_HOME", dir.join("Cache"));
    cmd.spawn().map_err(|_| "backupStorage")?;
    Ok(json!({"path":display(dir)}))
}

#[test]
fn utc_names_sort_across_midnight_without_reserved_characters() {
    let second = time::OffsetDateTime::from_unix_timestamp;
    assert_eq!(stamp(second(86399).unwrap()), "1970-01-01-235959Z");
    assert_eq!(stamp(second(86400).unwrap()), "1970-01-02-000000Z");
}

struct Jobs {
    schedule: Schedule,
    selected: Option<Selection>,
    recovered: Option<PathBuf>,
    closed: bool,
}

pub(super) struct Backups {
    database: PathBuf,
    jobs: Mutex<Jobs>,
    accessible: AtomicBool,
}

impl Backups {
    fn new(database: PathBuf) -> Self {
        Self {
            jobs: Mutex::new(Jobs {
                schedule: Schedule::new(database.clone()),
                selected: None,
                recovered: None,
                closed: false,
            }),
            database,
            accessible: AtomicBool::new(false),
        }
    }

    pub(super) fn open(&self) -> Option<Store> {
        if std::env::var_os("PLOTEMA_RECOVERY_INSTANCE").is_some()
            && !self.database.parent().is_some_and(is_copy)
        {
            return None;
        }
        let store = Store::open(&self.database).ok()?;
        if store.is_managed().ok()? {
            return None;
        }
        self.accessible.store(true, Ordering::Release);
        Some(store)
    }

    pub(super) fn start(dir: PathBuf) -> Arc<Self> {
        let state = Arc::new(Self::new(dir.join(FILE)));
        let weak = Arc::downgrade(&state);
        std::thread::spawn(move || {
            loop {
                std::thread::sleep(Duration::from_secs(60));
                let Some(state) = weak.upgrade() else { break };
                if state.accessible.load(Ordering::Acquire)
                    && let Ok(mut jobs) = state.jobs.try_lock()
                    && !jobs.closed
                {
                    // Schedule records failures for the desktop status indicator.
                    let _ = jobs.schedule.run(false);
                }
            }
        });
        state
    }

    pub(super) fn finish(&self) {
        // Wait for a running snapshot before process shutdown. Pickers run
        // outside this lock so the event loop never waits for a dialog.
        if let Ok(mut jobs) = self.jobs.lock() {
            jobs.closed = true
        }
    }

    fn execute(&self, action: Action, picked: Option<PathBuf>) -> Result<Value> {
        let mut jobs = self.jobs.lock().map_err(|_| "backupStorage")?;
        if jobs.closed {
            return Err("backupBusy");
        }
        let available = self.accessible.load(Ordering::Acquire);
        let picked = || picked.as_ref().ok_or("backupMissing");
        let status = |jobs: &Jobs| {
            json!({"schedule":jobs.schedule.status(),"available":available,
            "workspace":self.database.parent().map(display),
            "recovered":self.database.parent().is_some_and(is_copy)})
        };
        match action {
            Action::Status => Ok(status(&jobs)),
            Action::Inspect { digest } => {
                let path = match &digest {
                    Some(hash) => jobs.schedule.entry(hash)?,
                    None => picked()?.clone(),
                };
                jobs.selected = None;
                let selection = Selection::verify(path, digest.as_deref())?;
                let output = selection.detail();
                jobs.selected = Some(selection);
                Ok(output)
            }
            Action::Restore { digest } => {
                let dir = jobs
                    .selected
                    .as_ref()
                    .ok_or("backupChanged")?
                    .recover(picked()?, &digest)?;
                jobs.recovered = Some(dir.clone());
                Ok(json!({"path":display(&dir)}))
            }
            Action::Launch => launch(jobs.recovered.as_ref().ok_or("backupMissing")?),
            Action::Browse => launch(picked()?),
            Action::Disable => {
                jobs.schedule.disable()?;
                Ok(status(&jobs))
            }
            _ if !available => Err("backupStorage"),
            Action::Create => {
                let path = picked()?;
                if !path
                    .extension()
                    .is_some_and(|e| e.eq_ignore_ascii_case(SUFFIX))
                {
                    return Err("backupExtension");
                }
                let report = backup::create_local(&self.database, path).map_err(|e| e.code())?;
                let selection = Selection {
                    path: path.clone(),
                    report,
                };
                let output = selection.detail();
                jobs.selected = Some(selection);
                Ok(output)
            }
            Action::Configure {
                minutes,
                keep,
                choose,
            } => {
                let parent = if choose {
                    Some(picked()?.clone())
                } else {
                    None
                };
                jobs.schedule.configure(parent, minutes, keep)?;
                jobs.schedule.run(choose)?;
                Ok(status(&jobs))
            }
            Action::Run => {
                jobs.schedule.run(true)?;
                Ok(status(&jobs))
            }
        }
    }
}

#[tauri::command]
pub(super) async fn workspace_backup(
    window: tauri::WebviewWindow,
    backups: State<'_, Arc<Backups>>,
    request: Action,
) -> std::result::Result<Value, Failure> {
    let state = Arc::clone(backups.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let picker = || window.app_handle().dialog().file().set_parent(&window);
        let file_picker = || picker().add_filter("Plotema", &[SUFFIX]);
        let picked = match &request {
            Action::Create => Some(
                file_picker()
                    .set_file_name(format!(
                        "Plotema-{}-{}.plotema-backup",
                        stamp(time::OffsetDateTime::now_utc()),
                        &uuid::Uuid::new_v4().simple().to_string()[..8]
                    ))
                    .blocking_save_file(),
            ),
            Action::Inspect { digest: None } => Some(file_picker().blocking_pick_file()),
            Action::Configure { choose: true, .. } | Action::Restore { .. } | Action::Browse => {
                Some(picker().blocking_pick_folder())
            }
            _ => None,
        };
        let path = match picked {
            Some(None) => return Ok(Value::Null),
            Some(Some(file)) => Some(file.into_path().map_err(storage)?),
            None => None,
        };
        state.execute(request, path).map_err(|code| Failure {
            code,
            message: code.into(),
        })
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;
    fn dummy(revision: u64, title: &str) -> Value {
        json!({"project":{"id":"stage","title":title,"updatedAt":0,"revision":revision,"characters":[],
            "scenes":[{"id":"scene","title":"Scene","status":"draft","heading":"","synopsis":"","notes":"",
                "blocks":[{"kind":"action","speaker":"","text":"Dusk","id":"line"}],"choices":[]}]}})
    }
    fn first(root: &Path) -> (Backups, Store, PathBuf, String) {
        let svc = Backups::new(root.join(FILE));
        let mut store = svc.open().unwrap();
        store.call("save", dummy(0, "First rehearsal")).unwrap();
        let file = root.join("Rehearsal.plotema-backup");
        let result = svc.execute(Action::Create, Some(file.clone())).unwrap();
        assert_eq!(result["report"]["revisions"], 1);
        let id = result["report"]["sha256"].as_str().unwrap().to_owned();
        (svc, store, file, id)
    }

    #[test]
    fn recovery_creates_separate_writable_workspaces_with_the_original_history() {
        let root = tempdir().unwrap();
        let (svc, mut live, archive, digest) = first(root.path());
        live.call("save", dummy(1, "New draft")).unwrap();
        let selected = svc
            .execute(Action::Inspect { digest: None }, Some(archive))
            .unwrap();
        assert_eq!(selected["report"]["sha256"], digest);
        let restore = || {
            let reply = svc
                .execute(
                    Action::Restore {
                        digest: digest.clone(),
                    },
                    Some(root.path().to_owned()),
                )
                .unwrap();
            PathBuf::from(reply["path"].as_str().unwrap())
        };
        let dir = restore();
        let other = restore();
        assert_ne!(other, dir);
        assert!(is_copy(&dir));
        assert!(is_copy(&other));
        assert!(!is_copy(root.path()));
        let mut copy = Store::open(dir.join(FILE)).unwrap();
        let read =
            |store: &mut Store| store.call("get", json!({"id":"stage"})).unwrap()["title"].clone();
        assert_eq!(read(&mut copy), "First rehearsal");
        copy.call("save", dummy(1, "Working recovery")).unwrap();
        assert_eq!(read(&mut live), "New draft");
        assert_eq!(read(&mut copy), "Working recovery");
        assert_eq!(
            read(&mut Store::open(other.join(FILE)).unwrap()),
            "First rehearsal"
        );
        assert_eq!(
            svc.execute(Action::Status, None).unwrap()["recovered"],
            false
        );
    }

    #[test]
    fn checks_remain_available_when_startup_fails_and_confirmations_bind_the_archive() {
        let root = tempdir().unwrap();
        let (_original, mut live, archive, digest) = first(root.path());
        let broken = root.path().join("broken.sqlite3");
        fs::write(&broken, [87u8; 512]).unwrap();
        let svc = Backups::new(broken.clone());
        assert!(svc.open().is_none());
        assert_eq!(
            svc.execute(Action::Status, None).unwrap()["available"],
            false
        );
        assert_eq!(
            svc.execute(
                Action::Create,
                Some(root.path().join("unused.plotema-backup"))
            ),
            Err("backupStorage")
        );
        let start = || fs::read_dir(root.path()).unwrap().count();
        let ask =
            |digest: String| svc.execute(Action::Restore { digest }, Some(root.path().to_owned()));
        assert_eq!(ask(digest.clone()), Err("backupChanged"));
        let selected = svc
            .execute(Action::Inspect { digest: None }, Some(archive.clone()))
            .unwrap();
        assert_eq!(selected["report"]["sha256"], digest);
        assert_eq!(ask("0".repeat(64)), Err("backupChanged"));
        let reply = ask(digest.clone()).unwrap();
        assert!(is_copy(Path::new(reply["path"].as_str().unwrap())));
        live.call("save", dummy(1, "Different")).unwrap();
        fs::rename(&archive, root.path().join("earlier.plotema-backup")).unwrap();
        backup::create(&root.path().join(FILE), &archive).unwrap();
        let count = start();
        assert_eq!(ask(digest), Err("backupChanged"));
        assert_eq!(start(), count);
        assert_eq!(fs::read(broken).unwrap(), [87u8; 512]);
    }

    #[test]
    fn desktop_cannot_open_an_unmarked_directory_or_restore_managed_memberships() {
        let root = tempdir().unwrap();
        let (svc, mut live, _, _) = first(root.path());
        assert_eq!(
            svc.execute(Action::Browse, Some(root.path().to_owned())),
            Err("backupNotCopy")
        );
        assert_eq!(svc.execute(Action::Launch, None), Err("backupMissing"));
        live.enable_project_access().unwrap();
        let file = root.path().join("admin.plotema-backup");
        assert_eq!(
            svc.execute(Action::Create, Some(file.clone())),
            Err("backupManaged")
        );
        assert!(!file.exists());
        let report = backup::create(&root.path().join(FILE), &file).unwrap();
        assert!(report.managed);
        assert!(Backups::new(root.path().join(FILE)).open().is_none());
        svc.execute(Action::Inspect { digest: None }, Some(file))
            .unwrap();
        assert_eq!(
            svc.execute(
                Action::Restore {
                    digest: report.sha256
                },
                Some(root.path().to_owned())
            ),
            Err("backupManaged")
        );
    }

    #[test]
    fn picker_paths_cannot_be_substituted_and_only_the_expected_extension_is_written() {
        let root = tempdir().unwrap();
        let (svc, _live, archive, _) = first(root.path());
        for cmd in [
            json!({"kind":"inspect","path":"outside"}),
            json!({"kind":"configure","minutes":60,"keep":7,"choose":true,"folder":"/"}),
            json!({"kind":"restore","digest":"x","parent":"other"}),
        ] {
            assert!(serde_json::from_value::<Action>(cmd).is_err());
        }
        assert_eq!(svc.execute(Action::Create, None), Err("backupMissing"));
        assert_eq!(
            svc.execute(Action::Create, Some(archive)),
            Err("backupExists")
        );
        let output = root.path().join("other.sqlite3");
        assert_eq!(
            svc.execute(Action::Create, Some(output.clone())),
            Err("backupExtension")
        );
        assert!(!output.exists());
        svc.finish();
        assert_eq!(svc.execute(Action::Run, None), Err("backupBusy"));
    }
}
