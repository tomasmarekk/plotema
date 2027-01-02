mod backups;
mod capture;
mod control;
mod media_library;
mod paged;
mod recovery;
mod scheduled;

use backups::Backups;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::Store;
use serde::Serialize;
use serde_json::Value;
use std::sync::{Arc, Mutex};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

type Workspace = Arc<Mutex<Option<Store>>>;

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
    backups: State<'_, Arc<Backups>>,
    action: String,
    payload: Value,
) -> Result<Value, Failure> {
    let loaded = matches!(
        action.as_str(),
        "save" | "restore" | "unarchive" | "mergeApply"
    ) || (action == "get" && payload.get("revision").is_none());
    let store = Arc::clone(store.inner());
    let backups = Arc::clone(backups.inner());
    let response = tauri::async_runtime::spawn_blocking(move || {
        let mut current = store.lock().map_err(storage)?;
        // A startup failure still leaves the recovery window available.
        if current.is_none() && action == "list" {
            *current = backups.open();
        }
        let db = current
            .as_mut()
            .ok_or_else(|| storage("Workspace unavailable"))?;
        if action == "prepareScriptEdit" {
            db.enable_script_prefetch(&store, Option::as_ref);
        }
        db.call(&action, payload).map_err(|err| Failure {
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
            ".plotemastory",
            ".plotemaupdate",
            ".html",
            ".svg",
            ".pdf",
            ".srt",
            ".vtt",
            ".xlf",
            ".wav",
            ".zip",
            ".xlsx",
            ".docx",
        ]
        .iter()
        .any(|e| filename.ends_with(e))
}

fn download_bytes(filename: &str, content: String) -> Result<Vec<u8>, Failure> {
    if filename.ends_with(".pdf") {
        let bytes = STANDARD.decode(content).map_err(storage)?;
        if !bytes.starts_with(b"%PDF-") || !bytes.trim_ascii_end().ends_with(b"%%EOF") {
            return Err(storage("Invalid PDF"));
        }
        return Ok(bytes);
    }
    let wave = filename.ends_with(".wav");
    let workbook = filename.ends_with(".xlsx");
    let document = filename.ends_with(".docx");
    if !wave && !workbook && !document && !filename.ends_with(".zip") {
        return Ok(content.into_bytes());
    }
    // A standard float WAV header may add 14 bytes. ZIP entries also
    // include up to 2,000 public filenames and directory records.
    let limit: usize = if wave {
        6 * 1024 * 1024 + 14
    } else if document {
        8 * 1024 * 1024
    } else if workbook {
        32 * 1024 * 1024
    } else {
        33 * 1024 * 1024
    };
    if content.len() > limit.div_ceil(3) * 4 {
        return Err(storage("Binary download exceeds its limit"));
    }
    let bytes = STANDARD.decode(content).map_err(storage)?;
    let signature = if wave {
        bytes.len() >= 44
            && bytes.starts_with(b"RIFF")
            && &bytes[8..12] == b"WAVE"
            && bytes[4..8] == ((bytes.len() - 8) as u32).to_le_bytes()
    } else {
        bytes.len() >= 98
            && bytes.starts_with(b"PK\x03\x04")
            && bytes[bytes.len() - 22..].starts_with(b"PK\x05\x06")
            && bytes.ends_with(&[0, 0])
    };
    // Both Office package types start with the same manifest.
    if (workbook || document)
        && !bytes
            .get(30..)
            .is_some_and(|s| s.starts_with(b"[Content_Types].xml"))
    {
        return Err(storage("Invalid Office package"));
    }
    const WORD_PART: &[u8] = b"word/document.xml";
    if document && !bytes.windows(WORD_PART.len()).any(|name| name == WORD_PART) {
        return Err(storage("Invalid Word document"));
    }
    if !signature || bytes.len() > limit {
        return Err(storage("Invalid binary download"));
    }
    Ok(bytes)
}

#[test]
fn workbook_downloads_require_the_binary_package_and_a_local_filename() {
    assert!(supported_download("Voice report.xlsx"));
    for path in [
        "../voice.xlsx",
        "voice.xlsx.exe",
        r"C:\voice.xlsx",
        "a:voice.xlsx",
    ] {
        assert!(!supported_download(path));
    }
    let mut bytes = b"PK\x03\x04".to_vec();
    bytes.resize(30, 0);
    bytes.extend_from_slice(b"[Content_Types].xml");
    bytes.resize(130, 0);
    bytes.extend_from_slice(b"PK\x05\x06");
    bytes.extend_from_slice(&[0; 18]);
    let decode = |data: &[u8]| download_bytes("Voice report.xlsx", STANDARD.encode(data));
    assert_eq!(decode(&bytes).ok(), Some(bytes.clone()));
    assert!(decode(&bytes[..100]).is_err());
    assert!(supported_download("Scene edits.docx"));
    assert!(!supported_download("../edits.docx"));
    let word = |data: &[u8]| download_bytes("Scene edits.docx", STANDARD.encode(data));
    assert!(word(&bytes).is_err());
    bytes[52..69].copy_from_slice(b"word/document.xml");
    assert_eq!(word(&bytes).ok(), Some(bytes.clone()));
    assert!(word(&bytes[..100]).is_err());
    bytes[30] = b'?';
    assert!(word(&bytes).is_err());
    assert!(decode(&bytes).is_err());
    assert!(download_bytes("Voice report.xlsx", "no base64".into()).is_err());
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
        let content = download_bytes(&filename, content)?;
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

#[test]
fn unreal_story_download_preserves_package_identity_and_rejects_paths() {
    let source = include_str!("../../crates/runtime/examples/ferry.json");
    assert!(supported_download("The Last Ferry.plotemaupdate"));
    assert!(!supported_download("../story.plotemaupdate"));
    assert!(!supported_download("story.plotemaupdate.exe"));
    assert_eq!(
        download_bytes("update.plotemaupdate", source.to_owned()).ok(),
        Some(source.as_bytes().to_vec())
    );
    assert!(supported_download("The Last Ferry.plotemastory"));
    assert!(!supported_download("../story.plotemastory"));
    assert!(!supported_download("story.plotemastory.exe"));
    assert_eq!(
        download_bytes("The Last Ferry.plotemastory", source.to_owned()).ok(),
        Some(source.as_bytes().to_vec())
    );
}

#[test]
fn plan_artwork_downloads_preserve_literal_utf8_and_reject_paths() {
    let markup = r#"<svg xmlns="http://www.w3.org/2000/svg"><text>Gate · Pier</text></svg>"#;
    assert!(supported_download("Main floor.svg"));
    for path in [
        "../Floor.svg",
        r"maps\plan.svg",
        "drive:plan.svg",
        "plan.svg.exe",
    ] {
        assert!(!supported_download(path));
    }
    assert_eq!(
        download_bytes("Main floor.svg", markup.to_owned()).ok(),
        Some(markup.as_bytes().to_vec())
    );
}

#[test]
fn document_downloads_preserve_real_file_endings_and_utf8() {
    for ending in ["", "\r\n", "\n"] {
        let pdf = format!("%PDF-1.7\n%%EOF{ending}");
        assert_eq!(
            download_bytes("Reference.pdf", STANDARD.encode(&pdf)).ok(),
            Some(pdf.into_bytes())
        );
    }
    let text = "\u{feff}Draft\r\n東京";
    assert_eq!(
        download_bytes("Reference.txt", text.to_owned())
            .ok()
            .as_deref(),
        Some(text.as_bytes())
    );
    assert!(
        download_bytes(
            "Reference.pdf",
            STANDARD.encode("%PDF-1.4\n%%EOF\nunrelated")
        )
        .is_err()
    );
}

#[test]
fn recording_downloads_decode_binary_data_only_for_its_matching_extension() {
    for name in ["line.wav", "session.zip"] {
        assert!(supported_download(name));
        assert!(download_bytes(name, "malformed!".into()).is_err());
        assert!(download_bytes(name, STANDARD.encode("plain text")).is_err());
    }
    for name in [
        "../line.wav",
        "session.zip.exe",
        r"c:\session.zip",
        "line.wav:extra.wav",
    ] {
        assert!(!supported_download(name));
    }
    let mut wave = b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\xef\xff".to_vec();
    assert_eq!(
        download_bytes("line.wav", STANDARD.encode(&wave)).ok(),
        Some(wave.clone())
    );
    assert!(download_bytes("session.zip", STANDARD.encode(&wave)).is_err());
    wave.pop();
    assert!(download_bytes("line.wav", STANDARD.encode(wave)).is_err());
    let mut zip = b"PK\x03\x04".to_vec();
    zip.extend_from_slice(&[0; 100]);
    zip.extend_from_slice(b"PK\x05\x06");
    zip.extend_from_slice(&[0; 18]);
    assert_eq!(
        download_bytes("session.zip", STANDARD.encode(&zip)).ok(),
        Some(zip.clone())
    );
    assert!(download_bytes("line.wav", STANDARD.encode(&zip)).is_err());
    zip.pop();
    assert!(download_bytes("session.zip", STANDARD.encode(zip)).is_err());
    assert_eq!(
        download_bytes("notes.txt", "hello".into()).ok(),
        Some(b"hello".to_vec())
    );
}

#[cfg(target_os = "macos")]
const QUIT: &str = "quit-plotema";

#[cfg(target_os = "macos")]
fn menu(app: &tauri::AppHandle) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};

    // AppKit's built-in Quit terminates the process without a window close
    // request. Preserve the system menu, replacing only that action.
    let menu = Menu::default(app)?;
    let items = menu.items()?;
    let application = items
        .first()
        .and_then(|item| item.as_submenu())
        .ok_or_else(|| std::io::Error::other("Missing application menu"))?;
    let label = PredefinedMenuItem::quit(app, None)?.text()?;
    let index = application
        .items()?
        .iter()
        .position(|item| {
            item.as_predefined_menuitem()
                .is_some_and(|item| item.text().ok().as_ref() == Some(&label))
        })
        .ok_or_else(|| std::io::Error::other("Missing application quit action"))?;
    let quit = MenuItem::with_id(app, QUIT, label, true, Some("CmdOrCtrl+Q"))?;
    application.remove_at(index)?;
    application.insert(&quit, index)?;
    Ok(menu)
}

pub fn build(context: tauri::Context<tauri::Wry>) -> tauri::Result<tauri::App> {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.menu(menu).on_menu_event(|app, event| {
        if event.id().as_ref() == QUIT
            && let Some(window) = app.get_webview_window("main")
        {
            // A conflict or a pending recording may need user input.
            let _ = window.unminimize();
            let _ = window.show();
            let _ = window.set_focus();
            let _ = window.close();
        }
    });
    builder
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
            // The SDK always passes an explicit workspace. On Windows the
            // standard desktop's media links live in Local, while its database
            // lives in Roaming. Keep custom workspaces self-contained.
            let standard = std::env::var_os("PLOTEMA_WORKSPACE").is_none()
                || (control::sdk_enabled()
                    && app
                        .path()
                        .app_data_dir()
                        .is_ok_and(|base| control::same_directory(&base, &dir)));
            let local = if standard {
                app.path().app_local_data_dir()?
            } else {
                dir.clone()
            };
            app.manage(Arc::new(media_library::Libraries::new(local)));
            let backups = Backups::start(dir.clone());
            let store = std::fs::create_dir_all(&dir)
                .ok()
                .and_then(|_| backups.open());
            app.manage(Arc::new(Mutex::new(recovery::Journal::new(&dir))));
            app.manage(backups);
            app.manage(capture::Monitor::default());
            app.manage(Arc::new(Mutex::new(store)));
            control::setup(app);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            call,
            control::sdk_enabled,
            download,
            paged::paged_script,
            capture::capture_file,
            backups::workspace_backup,
            media_library::media_library,
            recovery::draft_recovery
        ])
        .build(context)
}

pub fn handle_event(app: &tauri::AppHandle, event: tauri::RunEvent) {
    if let tauri::RunEvent::Exit = event {
        app.state::<Arc<Backups>>().finish();
    }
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
