#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::Store;
use serde::Serialize;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

type Workspace = Arc<Mutex<Store>>;

#[derive(Serialize)]
struct Failure {
    code: &'static str,
    message: String,
}

fn storage(err: impl std::fmt::Display) -> Failure {
    Failure {
        code: "storage",
        message: err.to_string(),
    }
}

#[tauri::command]
async fn call(
    window: tauri::WebviewWindow,
    store: State<'_, Workspace>,
    action: String,
    payload: Value,
) -> Result<Value, Failure> {
    let loaded = matches!(action.as_str(), "save" | "restore" | "unarchive")
        || (action == "get" && payload.get("revision").is_none());
    let store = Arc::clone(store.inner());
    let response = tauri::async_runtime::spawn_blocking(move || {
        store
            .lock()
            .map_err(storage)?
            .call(&action, payload)
            .map_err(|err| Failure {
                code: err.code(),
                message: err.to_string(),
            })
    })
    .await
    .map_err(storage)??;
    if loaded && let Some(title) = response.get("title").and_then(Value::as_str) {
        let _ = window.set_title(&format!("{title} — Plotema"));
    }
    Ok(response)
}

fn supported_download(filename: &str) -> bool {
    !filename.contains(['/', '\\', ':'])
        && [
            ".json",
            ".fountain",
            ".csv",
            ".fdx",
            ".txt",
            ".plotema",
            ".html",
            ".pdf",
            ".srt",
            ".vtt",
            ".xlf",
        ]
        .iter()
        .any(|e| filename.ends_with(e))
}

// Only write a file explicitly chosen in the OS dialog. The webview never supplies a path.
#[tauri::command]
async fn download(
    app: tauri::AppHandle,
    filename: String,
    content: String,
) -> Result<bool, Failure> {
    if !supported_download(&filename) {
        return Err(storage("Invalid filename"));
    }
    tauri::async_runtime::spawn_blocking(move || {
        let content = if filename.ends_with(".pdf") {
            let bytes = STANDARD.decode(content.as_bytes()).map_err(storage)?;
            if !bytes.starts_with(b"%PDF-") || !bytes.ends_with(b"%%EOF\n") {
                return Err(storage("Invalid PDF"));
            }
            bytes
        } else {
            content.into_bytes()
        };
        let Some(file) = app
            .dialog()
            .file()
            .set_file_name(filename)
            .blocking_save_file()
        else {
            return Ok(false);
        };
        std::fs::write(file.into_path().map_err(storage)?, content).map_err(storage)?;
        Ok(true)
    })
    .await
    .map_err(storage)?
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let dir = if let Some(value) = std::env::var_os("PLOTEMA_WORKSPACE") {
                let path = std::path::PathBuf::from(value);
                if !path.is_absolute() {
                    return Err("PLOTEMA_WORKSPACE must be an absolute directory".into());
                }
                path
            } else {
                app.path().app_data_dir()?
            };
            std::fs::create_dir_all(&dir)?;
            let store = Store::open(dir.join("workspace.sqlite3"))?;
            app.manage(Arc::new(Mutex::new(store)));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![call, download])
        .run(tauri::generate_context!())
        .expect("Plotema could not start");
}

#[test]
fn xliff_downloads_use_the_same_filename_restrictions_as_other_text_formats() {
    assert!(supported_download("Night train.pt-BR.xlf"));
    assert!(supported_download("Night train.csv"));
    for name in [
        "../night.xlf",
        r"C:\night.xlf",
        "night.xlf.exe",
        "night.xml",
    ] {
        assert!(!supported_download(name));
    }
}
