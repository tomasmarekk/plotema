//! Exercise the embedded editor in a real system WebView. This example runs
//! separately from the product and never needs an automation command in IPC.
use plotema_core::Store;
use serde_json::{Value, json};
use std::{
    env, fs,
    path::Path,
    process::{self, Command},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use tauri::{Manager, RunEvent, WebviewWindow};

const SAVED: &str = "The last ferry leaves at nine.";
const LOCAL: &str = "Wait for the lighthouse keeper.";
const REMOTE: &str = "An edit from another window.";
const LINE: &str = "document.querySelector('.manuscript .paragraph textarea')";

fn project(dir: &Path) -> (Store, Value) {
    let mut store = Store::open(dir.join("workspace.sqlite3")).unwrap();
    let list = store.call("list", json!({})).unwrap();
    assert_eq!(list.as_array().unwrap().len(), 1);
    let project = store.call("get", json!({"id": list[0]["id"]})).unwrap();
    (store, project)
}

fn evaluate(window: &WebviewWindow, js: &str) -> bool {
    let (send, receive) = mpsc::channel();
    window
        .eval_with_callback(js, move |result| {
            let _ = send.send(result);
        })
        .unwrap();
    // WebKitGTK queues scripts without retaining callbacks during initial
    // navigation. Only read-only predicates in wait() are retried.
    match receive.recv_timeout(Duration::from_secs(8)) {
        Ok(value) => value == "true",
        Err(mpsc::RecvTimeoutError::Disconnected) => false,
        Err(mpsc::RecvTimeoutError::Timeout) => panic!("WebView did not respond"),
    }
}

fn wait(window: &WebviewWindow, condition: &str) {
    let start = Instant::now();
    while !evaluate(window, condition) {
        assert!(
            start.elapsed() < Duration::from_secs(25),
            "Timed out waiting for {condition}"
        );
        thread::sleep(Duration::from_millis(80));
    }
}

fn edit(window: &WebviewWindow, value: &str) {
    // Use the native setter so that React receives the same change as typing.
    let text = json!(value);
    let js = format!(
        r#"(() => {{
        const line = {LINE}
        line.focus()
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(line, {text})
        line.dispatchEvent(new Event('input', {{bubbles:true}}))
        return line.value === {text}
    }})()"#
    );
    assert!(evaluate(window, &js), "Could not edit the manuscript");
}

fn exercise(window: WebviewWindow, stage: &str) {
    wait(&window, &format!("Boolean({LINE}?.value)"));
    if stage == "edit" {
        edit(&window, SAVED);
        window.close().unwrap();
        return;
    }
    assert!(
        evaluate(&window, &format!("{LINE}.value === {}", json!(SAVED))),
        "Saved line missing after restart"
    );
    if stage == "quit" {
        assert!(
            evaluate(
                &window,
                r#"!window.dispatchEvent(new KeyboardEvent('keydown', {
            key: 'q', ctrlKey: true, cancelable: true, bubbles: true
        }))"#
            ),
            "Desktop shortcut not handled"
        );
        return;
    }
    // A competing revision must prevent a native close. Only discard this
    // isolated draft once the editor has shown the conflict and kept the text.
    let (mut store, mut other) = project(Path::new("."));
    other["scenes"][0]["blocks"][0]["text"] = json!(REMOTE);
    store.call("save", json!({"project": other})).unwrap();
    edit(&window, LOCAL);
    window.close().unwrap();
    wait(
        &window,
        "Boolean(document.querySelector('.problem[role=alert]'))",
    );
    assert!(evaluate(
        &window,
        &format!("{LINE}.value === {}", json!(LOCAL))
    ));
    window.destroy().unwrap();
}

fn child(stage: String) {
    let dir = env::current_dir().unwrap();
    assert!(matches!(stage.as_str(), "edit" | "quit" | "conflict"));
    assert_eq!(
        fs::canonicalize(&dir).unwrap(),
        fs::canonicalize(env::var_os("PLOTEMA_WORKSPACE").unwrap()).unwrap()
    );
    assert_eq!(fs::read_to_string(".desktop-check").unwrap(), stage);
    thread::spawn(|| {
        thread::sleep(Duration::from_secs(50));
        eprintln!("Desktop did not exit");
        process::exit(1);
    });
    let mut context = tauri::generate_context!();
    let config = context.config_mut();
    config.identifier = "com.plotema.desktopcheck".into();
    config.app.windows[0].incognito = true;
    config.app.windows[0].visible = false;
    let app = plotema::build(context).unwrap();
    let (done, completion) = mpsc::channel();
    let exit = app.run_return(move |app, event| {
        if let RunEvent::Ready = event {
            let window = app.get_webview_window("main").unwrap();
            let done = done.clone();
            let stage = stage.clone();
            thread::spawn(move || {
                exercise(window, &stage);
                done.send(()).unwrap();
            });
        }
        plotema::handle_event(app, event);
    });
    assert_eq!(exit, 0);
    completion
        .recv_timeout(Duration::from_secs(3))
        .expect("Desktop closed before the check completed");
}

fn main() {
    assert!(
        !tauri::is_dev(),
        "Build the frontend and enable tauri/custom-protocol"
    );
    if let Some(stage) = env::args().nth(1) {
        return child(stage);
    }
    for large in [false, true] {
        check_workspace(large);
    }
}

fn check_workspace(large: bool) {
    // A fresh process per launch also works on platforms whose UI event
    // loop may only be created once.
    let dir = tempfile::Builder::new()
        .prefix("plotema-desktop-")
        .tempdir()
        .unwrap();
    let original = large.then(|| seed_script(dir.path()));
    for stage in ["edit", "quit", "conflict"] {
        fs::write(dir.path().join(".desktop-check"), stage).unwrap();
        let status = Command::new(env::current_exe().unwrap())
            .arg(stage)
            .current_dir(dir.path())
            .env("PLOTEMA_WORKSPACE", dir.path())
            .env("WEBVIEW2_USER_DATA_FOLDER", dir.path().join("profile"))
            .status()
            .unwrap();
        assert!(status.success(), "Desktop check failed during {stage}");
        let (mut store, saved) = project(dir.path());
        let (revision, text) = if stage == "conflict" {
            (3, REMOTE)
        } else {
            (2, SAVED)
        };
        assert_eq!(saved["revision"], revision);
        assert_eq!(saved["scenes"][0]["blocks"][0]["text"], text);
        if let Some(first) = &original {
            let history = store
                .call("get", json!({"id":"coast","revision":1}))
                .unwrap();
            assert_eq!(&history, first);
            assert_eq!(saved["scenes"][95], first["scenes"][95]);
        }
        println!("Passed {stage}, verified revision {revision}, seeded script: {large}");
    }
}

// Exercise the shared scene format in the actual WebView. The default
// welcome project above also covers first launch and inline storage.
fn seed_script(dir: &Path) -> Value {
    let scenes: Vec<_> = (0..96)
        .map(|i| {
            let blocks: Vec<_> = (0..24)
                .map(|j| {
                    let text = format!(
                        "Watch {i}, signal {j}. A light moves across the water. \
                         Someone is standing on the pier, holding the end of a mooring line."
                    );
                    json!({"id": format!("b{i}-{j}"), "kind": "action", "speaker": "", "text": text})
                })
                .collect();
            json!({
                "id": format!("s{i}"), "title": format!("Night watch {i}"),
                "heading": "EXT. PIER - NIGHT", "status": "draft", "notes": "",
                "synopsis": "", "blocks": blocks, "choices": []
            })
        })
        .collect();
    let script = json!({
        "id": "coast", "revision": 0, "updatedAt": 0,
        "title": "The coast", "characters": [], "scenes": scenes
    });
    assert!(serde_json::to_vec(&script).unwrap().len() > 256 * 1024);
    let mut store = Store::open(dir.join("workspace.sqlite3")).unwrap();
    store.call("save", json!({"project":script})).unwrap()
}
