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
    Import {},
    Export {
        id: String,
        revision: i64,
        #[serde(default, rename = "includeMedia")]
        include_media: bool,
    },
}

fn transfer(store: &mut Store, request: Request, path: &Path) -> Result<String, Failure> {
    let failure = |e: plotema_core::Error| Failure {
        code: e.code(),
        message: e.to_string(),
    };
    match request {
        Request::Import {} => {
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
        Request::Export {
            id,
            revision,
            include_media,
        } => {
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
                if include_media {
                    store.export_paged_with_media(&id, Some(revision), &mut writer)
                } else {
                    store.export_paged(&id, Some(revision), &mut writer)
                }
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
            Request::Import {} => dialog.blocking_pick_file(),
            Request::Export {
                include_media: true,
                ..
            } => dialog
                .set_file_name("Script.plotema-media.jsonl")
                .blocking_save_file(),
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
    let export = |revision: i64| {
        serde_json::from_value(
            serde_json::json!({"action":"export","id":"sample","revision":revision}),
        )
        .unwrap()
    };
    assert!(transfer(&mut source, export(2), &path).is_err());
    assert!(!path.exists());
    assert!(transfer(&mut source, export(1), &path).is_ok());
    let saved = std::fs::read(&path).unwrap();
    let mut legacy = Vec::new();
    source.export_paged("sample", Some(1), &mut legacy).unwrap();
    assert_eq!(saved, legacy);
    assert!(transfer(&mut source, export(1), &path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), saved);
    assert!(transfer(&mut source, Request::Import {}, &path).is_err());
    let mut other = Store::open(":memory:").unwrap();
    assert!(matches!(transfer(&mut other, Request::Import {}, &path), Ok(id) if id == "sample"));
    assert_eq!(
        other.call("list", serde_json::json!({})).unwrap()[0]["paged"],
        true
    );
}

#[test]
fn media_export_requires_an_explicit_flag_and_import_rolls_back_a_truncated_file() {
    use serde_json::{from_value, json};

    for invalid in [
        json!({"action":"import","includeMedia":true}),
        json!({"action":"export","id":"sample","revision":1,"include_media":true}),
        json!({"action":"export","id":"sample","revision":1,"includeMedia":"true"}),
    ] {
        assert!(from_value::<Request>(invalid).is_err());
    }
    let export = |revision: i64| {
        from_value(json!({"action":"export","id":"sample","revision":revision,"includeMedia":true}))
            .unwrap()
    };
    let import = || from_value(json!({"action":"import"})).unwrap();
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("Sample.plotema-media.jsonl");
    let mut source = Store::open(":memory:").unwrap();
    let image = json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="});
    let mut asset = source.call("putAsset", image.clone()).unwrap();
    asset["id"] = json!("cover");
    asset["name"] = json!("Cover.png");
    asset["description"] = json!("");
    source.call("createPagedScript", json!({"project":{
        "id":"sample","title":"Deck","characters":[],"revision":0,"updatedAt":0,"assets":[asset],
        "scenes":[{"id":"s","title":"The holds","status":"draft","heading":"","synopsis":"",
            "notes":"","blocks":[],"choices":[],"assetIds":["cover"]}]
    }})).unwrap();
    assert!(transfer(&mut source, export(2), &path).is_err());
    assert!(!path.exists());
    assert!(transfer(&mut source, export(1), &path).is_ok());
    let saved = std::fs::read(&path).unwrap();
    assert_eq!(
        transfer(&mut source, export(1), &path).unwrap_err().code,
        "pgOutputExists"
    );
    assert_eq!(std::fs::read(&path).unwrap(), saved);
    let broken = folder.path().join("Broken.jsonl");
    std::fs::write(&broken, &saved[..saved.len() - 4]).unwrap();
    let mut target = Store::open(":memory:").unwrap();
    assert!(transfer(&mut target, import(), &broken).is_err());
    assert_eq!(target.call("list", json!({})).unwrap(), json!([]));
    let key = json!({"hash":asset["hash"]});
    assert!(target.call("getAsset", key.clone()).is_err());
    assert!(matches!(transfer(&mut target, import(), &path), Ok(id) if id == "sample"));
    assert_eq!(target.call("getAsset", key).unwrap(), image);
    assert_eq!(
        transfer(&mut target, import(), &path).unwrap_err().code,
        "pgExists"
    );
}
