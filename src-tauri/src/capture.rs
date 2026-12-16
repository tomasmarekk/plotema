//! Keep an open handle to one recording chosen by the user. The webview
//! never supplies a filesystem path and cannot redirect future reads.
use super::{Failure, storage};
use plotema_core::CAPTURE_LIMIT;
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    fs::File,
    io::{Read, Seek},
    path::Path,
    sync::{Arc, Mutex},
};
use tauri::{Manager, State};
use tauri_plugin_dialog::DialogExt;

const SUFFIX: &str = "plotema-live";
pub(super) type Monitor = Arc<Mutex<Option<Recording>>>;

pub(super) struct Recording {
    file: File,
    id: String,
    size: Option<u64>,
}

impl Recording {
    fn open(path: &Path) -> Result<Self, Failure> {
        if path.extension().and_then(|ext| ext.to_str()) != Some(SUFFIX) || !path.is_file() {
            return Err(storage("Select a Plotema recording"));
        }
        let file = File::open(path).map_err(storage)?;
        if !file.metadata().map_err(storage)?.is_file() {
            return Err(storage("Expected a regular file"));
        }
        Ok(Self {
            file,
            id: uuid::Uuid::new_v4().to_string(),
            size: None,
        })
    }

    fn read(&mut self) -> Result<Option<String>, Failure> {
        let size = self.file.metadata().map_err(storage)?.len();
        if size > CAPTURE_LIMIT as u64 || self.size.is_some_and(|last| last > size) {
            return Err(storage("Invalid recording size"));
        }
        if self.size == Some(size) {
            return Ok(None);
        }
        self.file.rewind().map_err(storage)?;
        let mut buf = Vec::with_capacity(size as usize);
        // Read a stable prefix even if the host appends during this call.
        self.file
            .by_ref()
            .take(size)
            .read_to_end(&mut buf)
            .map_err(storage)?;
        if buf.len() as u64 != size {
            return Err(storage("Recording was truncated"));
        }
        self.size = Some(size);
        let Some(end) = buf.iter().rposition(|c| *c == b'\n') else {
            return Ok(None);
        };
        buf.truncate(end + 1);
        let text = String::from_utf8(buf).map_err(storage)?;
        Ok(Some(text))
    }
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", deny_unknown_fields)]
pub(super) enum Action {
    Open,
    Read { id: String },
    Close { id: String },
}

#[tauri::command]
pub(super) async fn capture_file(
    window: tauri::WebviewWindow,
    monitor: State<'_, Monitor>,
    request: Action,
) -> Result<Value, Failure> {
    let state = Arc::clone(monitor.inner());
    tauri::async_runtime::spawn_blocking(move || match request {
        Action::Open => {
            let Some(selection) = window
                .app_handle()
                .dialog()
                .file()
                .set_parent(&window)
                .add_filter("Plotema", &[SUFFIX])
                .blocking_pick_file()
            else {
                return Ok(Value::Null);
            };
            let path = selection.into_path().map_err(storage)?;
            let next = Recording::open(&path)?;
            let result =
                json!({"id":next.id,"name":path.file_name().unwrap_or_default().to_string_lossy()});
            *state.lock().map_err(storage)? = Some(next);
            Ok(result)
        }
        Action::Read { id } => {
            let mut guard = state.lock().map_err(storage)?;
            let current = guard
                .as_mut()
                .filter(|r| r.id == id)
                .ok_or_else(|| storage("Recording closed"))?;
            Ok(json!(current.read()?))
        }
        Action::Close { id } => {
            let mut guard = state.lock().map_err(storage)?;
            if guard.as_ref().is_some_and(|r| r.id == id) {
                *guard = None;
            }
            Ok(Value::Null)
        }
    })
    .await
    .map_err(storage)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn snapshot_excludes_unfinished_utf8_and_stops_on_truncation() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("play.plotema-live");
        let mut out = File::create(&path).unwrap();
        let mut watch = Recording::open(&path).ok().unwrap();
        assert!(watch.read().ok().unwrap().is_none());
        out.write_all(b"header\n\xe2").unwrap();
        assert_eq!(watch.read().ok().unwrap().unwrap(), "header\n");
        assert!(watch.read().ok().unwrap().is_none());
        out.write_all(b"\x98\x80\n").unwrap();
        assert_eq!(watch.read().ok().unwrap().unwrap(), "header\n\u{2600}\n");
        out.set_len(0).unwrap();
        assert!(watch.read().is_err());
        out.set_len(CAPTURE_LIMIT as u64 + 1).unwrap();
        assert!(Recording::open(&path).ok().unwrap().read().is_err());
        let other = dir.path().join("play.txt");
        File::create(&other).unwrap();
        assert!(Recording::open(&other).is_err());
    }
}
