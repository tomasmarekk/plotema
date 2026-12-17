//! Transfer a large script directly between the local workspace and the OS
//! picker. Neither file paths nor the full script pass through the webview.
use super::{Failure, Workspace, storage};
use plotema_core::Store;
use serde::Deserialize;
use std::{
    fs::File,
    io::{BufReader, BufWriter, Write},
    path::Path,
    sync::Arc,
};
use tauri::{Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tempfile::NamedTempFile;

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Request {
    Import,
    Export { id: String, revision: i64 },
}

fn transfer(store: &mut Store, request: Request, path: &Path) -> Result<String, Failure> {
    let failure = |e: plotema_core::Error| Failure {
        code: e.code(),
        message: e.to_string(),
    };
    match request {
        Request::Import => {
            let input = File::open(path).map_err(storage)?;
            if !input.metadata().map_err(storage)?.is_file() {
                return Err(storage("Choose a regular file"));
            }
            store
                .import_paged(BufReader::new(input))
                .map_err(|err| match err {
                    plotema_core::Error::Conflict => Failure {
                        code: "pgExists",
                        message: err.to_string(),
                    },
                    other => failure(other),
                })
        }
        Request::Export { id, revision } => {
            if path
                .extension()
                .and_then(|ext| ext.to_str())
                .is_none_or(|s| !s.eq_ignore_ascii_case("jsonl"))
            {
                return Err(Failure {
                    code: "invalid",
                    message: "Choose a .jsonl file".into(),
                });
            }
            let conflict = || Failure {
                code: "pgOutputExists",
                message: "Destination already exists".into(),
            };
            if path.try_exists().map_err(storage)? {
                return Err(conflict());
            }
            let mut file = NamedTempFile::new_in(
                path.parent()
                    .ok_or_else(|| storage("Invalid output path"))?,
            )
            .map_err(storage)?;
            {
                let mut writer = BufWriter::new(file.as_file_mut());
                store
                    .export_paged(&id, Some(revision), &mut writer)
                    .map_err(failure)?;
                writer.flush().map_err(storage)?;
            }
            file.as_file().sync_all().map_err(storage)?;
            file.persist_noclobber(path).map_err(|err| {
                if err.error.kind() == std::io::ErrorKind::AlreadyExists {
                    conflict()
                } else {
                    storage(err.error)
                }
            })?;
            Ok(id)
        }
    }
}

#[tauri::command]
pub(super) async fn paged_script(
    window: WebviewWindow,
    store: State<'_, Workspace>,
    request: Request,
) -> Result<Option<String>, Failure> {
    let store = Arc::clone(store.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let dialog = window
            .app_handle()
            .dialog()
            .file()
            .set_parent(&window)
            .add_filter("Plotema", &["jsonl"]);
        let file = match &request {
            Request::Import => dialog.blocking_pick_file(),
            Request::Export { .. } => dialog.set_file_name("Script.jsonl").blocking_save_file(),
        };
        let Some(file) = file else { return Ok(None) };
        let path = file.into_path().map_err(storage)?;
        let mut current = store.lock().map_err(storage)?;
        let db = current
            .as_mut()
            .ok_or_else(|| storage("Workspace unavailable"))?;
        transfer(db, request, &path).map(Some)
    })
    .await
    .map_err(storage)?
}

#[test]
fn export_is_pinned_and_never_overwrites_an_existing_file() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("Sample.jsonl");
    let mut source = Store::open(":memory:").unwrap();
    source.call("save",serde_json::json!({"project":{"id":"sample","title":"Deck","characters":[],"revision":0,"updatedAt":0,
        "scenes":[{"id":"s","title":"The holds","status":"draft","heading":"","synopsis":"","notes":"","blocks":[],"choices":[]}]}})).unwrap();
    let export = |revision| Request::Export {
        id: "sample".to_string(),
        revision,
    };
    assert!(transfer(&mut source, export(2), &path).is_err());
    assert!(!path.exists());
    assert!(transfer(&mut source, export(1), &path).is_ok());
    let saved = std::fs::read(&path).unwrap();
    assert!(transfer(&mut source, export(1), &path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), saved);
    assert!(transfer(&mut source, Request::Import, &path).is_err());
    let mut other = Store::open(":memory:").unwrap();
    assert!(matches!(transfer(&mut other,Request::Import,&path),Ok(id) if id=="sample"));
    assert_eq!(
        other.call("list", serde_json::json!({})).unwrap()[0]["paged"],
        true
    );
}
