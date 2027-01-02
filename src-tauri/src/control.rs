//! Only a desktop launched with --sdk-stdio and a dedicated pair of pipes
//! accepts commands. UI interaction uses fixed events, never evaluated code.
use crate::Workspace;
use plotema_core::{Error, stdio};
use serde_json::{Value, json};
use std::{io, path::Path, sync::mpsc, time::Duration};
use tauri::{App, AppHandle, Emitter, Listener, Manager};

fn editor(app: &AppHandle, action: &str, payload: Value) -> stdio::Response {
    let reply = format!("plotema-sdk-{}", uuid::Uuid::new_v4());
    let (send, receive) = mpsc::sync_channel(1);
    let listener = app.once(reply.clone(), move |event| {
        let _ = send.send(serde_json::from_str::<Value>(event.payload()));
    });
    let timeout = if action == "editorNative" { 300 } else { 15 };
    let result = app
        .emit_to(
            "main",
            "plotema-sdk",
            json!({ "action":action, "payload":payload, "reply":reply }),
        )
        .ok()
        .and_then(|_| receive.recv_timeout(Duration::from_secs(timeout)).ok())
        .and_then(Result::ok);
    app.unlisten(listener);
    let response = result.ok_or(stdio::Failure::Unconfirmed)?;
    match response["error"].as_str() {
        None => Ok(response),
        Some("conflict") => Err(Error::Conflict),
        Some("not_found") => Err(Error::NotFound),
        Some("stale") => Err(Error::Invalid(
            "Control changed or is disabled. Inspect controls again",
        )),
        Some("busy") => Err(Error::Invalid(
            "Finish the current edit or dialog before navigating",
        )),
        Some("unavailable") => Err(Error::Invalid(
            "The editor is not ready. Check recovery and pending dialogs",
        )),
        _ => Err(Error::Invalid("Invalid editor request")),
    }
    .map_err(Into::into)
}

#[tauri::command]
pub(super) fn sdk_enabled() -> bool {
    std::env::args_os().nth(1).as_deref() == Some(std::ffi::OsStr::new("--sdk-stdio"))
        && std::env::var_os("PLOTEMA_WORKSPACE").is_some()
}

pub(super) fn same_directory(standard: &Path, workspace: &Path) -> bool {
    standard == workspace
        || matches!(
            (standard.canonicalize(), workspace.canonicalize()),
            (Ok(a), Ok(b)) if a == b
        )
}

pub(super) fn setup(app: &App) {
    if !sdk_enabled() {
        return;
    }
    let write = std::env::args_os().nth(2).as_deref() == Some(std::ffi::OsStr::new("--write"));
    let handle = app.handle().clone();
    app.once("plotema-sdk-ready", move |_| {
        std::thread::spawn(move || {
            let mut session = stdio::Session::new(write);
            let _ = stdio::serve(
                io::stdin().lock(),
                io::stdout(),
                Ok(json!({"protocol":1,"desktop":true,"write":write})),
                |action, payload| match action {
                    "editorState" | "editorControls" => editor(&handle, action, payload),
                    "editorShow" | "editorAct" | "editorNative" | "editorClose" if !write => {
                        Err(Error::Forbidden.into())
                    }
                    "editorShow" | "editorAct" | "editorNative" => editor(&handle, action, payload),
                    "editorClose" => {
                        handle
                            .get_webview_window("main")
                            .ok_or(Error::NotFound)?
                            .close()
                            .map_err(|_| Error::Invalid("Unable to request close"))?;
                        Ok(Value::Null)
                    }
                    _ => session
                        .call(action, payload, |op| {
                            let workspace = handle.state::<Workspace>();
                            let mut guard = workspace.lock().map_err(|_| Error::Corrupt)?;
                            let store = guard
                                .as_mut()
                                .ok_or(Error::Invalid("Workspace unavailable"))?;
                            op.run(store)
                        })
                        .map_err(Into::into),
                },
            );
        });
    });
}

#[test]
fn desktop_media_links_are_shared_only_by_the_same_workspace() {
    let temp = tempfile::tempdir().unwrap();
    let standard = temp.path().join("default");
    let custom = temp.path().join("custom");
    assert!(!same_directory(&standard, &custom));
    std::fs::create_dir_all(standard.join("nested")).unwrap();
    std::fs::create_dir(&custom).unwrap();
    assert!(same_directory(&standard, &standard));
    assert!(same_directory(
        &standard,
        &standard.join("nested").join("..")
    ));
    assert!(!same_directory(&standard, &custom));
}
