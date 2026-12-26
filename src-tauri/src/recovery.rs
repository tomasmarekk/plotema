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
    Release { token: String },
    Resume { token: String, digest: String },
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
    Script(Box<Script>),
}

// Paged drafts store only the fields the scene writer owns. Never duplicate
// production metadata or translation tracks on each keystroke.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Script {
    position: usize,
    active: String,
    scene: Page,
    #[serde(default, skip_serializing_if = "HashMap::is_empty")]
    restore: HashMap<String, ParagraphSource>,
}

// A draft can undo a saved deletion. Keep a pointer to the original
// paragraph instead of embedding private translations or studio metadata.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct ParagraphSource {
    revision: i64,
    position: usize,
}

#[derive(Serialize, Deserialize)]
struct Page {
    id: String,
    title: String,
    heading: String,
    synopsis: String,
    notes: String,
    blocks: Vec<Paragraph>,
    #[serde(
        rename = "choiceLabels",
        default,
        skip_serializing_if = "Vec::is_empty"
    )]
    choice_labels: Vec<ChoiceLabel>,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct ChoiceLabel {
    id: String,
    label: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Paragraph {
    id: String,
    kind: String,
    text: String,
    speaker: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    text_edits: Option<Vec<TextEdit>>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    emphasis: Vec<Mark>,
    #[serde(skip_serializing_if = "Option::is_none")]
    cue_extension: Option<String>,
}

#[derive(Serialize, Deserialize)]
#[serde(untagged)]
enum TextEdit {
    Plain(usize, usize, usize),
    Narrow(usize, usize, usize, Neighbor),
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase", try_from = "String")]
enum Neighbor {
    Left,
    Right,
    Both,
}

impl TryFrom<String> for Neighbor {
    type Error = &'static str;

    fn try_from(side: String) -> Result<Self> {
        match side.as_str() {
            "left" => Ok(Self::Left),
            "right" => Ok(Self::Right),
            "both" => Ok(Self::Both),
            _ => Err(INVALID),
        }
    }
}

impl Paragraph {
    fn matches_saved(&self, saved: &Self) -> bool {
        // textEdits describes how to reconstruct a draft from its base.
        // A saved paragraph has only the resulting text and formatting.
        self.id == saved.id
            && self.kind == saved.kind
            && self.text == saved.text
            && self.speaker == saved.speaker
            // Older journals and existing paragraphs inherit formatting
            // from the server. New continuations can supply their own.
            && (self.emphasis.is_empty() || self.emphasis == saved.emphasis)
            && (self.cue_extension.is_none() || self.cue_extension == saved.cue_extension)
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
struct Mark {
    start: usize,
    end: usize,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    bold: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    italic: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    underline: bool,
}

impl Script {
    fn valid(&self, revision: i64) -> bool {
        let mut ids = std::collections::HashSet::new();
        !self.scene.id.is_empty()
            && self.scene.blocks.iter().all(|b| {
                !b.id.is_empty()
                    && ids.insert(&b.id)
                    && matches!(
                        b.kind.as_str(),
                        "action" | "dialogue" | "parenthetical" | "transition"
                    )
            })
            && self
                .restore
                .iter()
                .all(|(id, origin)| ids.contains(id) && (1..revision).contains(&origin.revision))
            && self
                .scene
                .choice_labels
                .iter()
                .all(|edit| !edit.id.is_empty() && ids.insert(&edit.id))
    }

    fn inspect(&self, store: &mut Store, draft: &Draft) -> Value {
        // If the original workspace was replaced or restored to an older
        // snapshot, still offer a standalone export. Never graft the local
        // edits onto a different project that happens to have the same ID.
        let unavailable = || json!({"script":self, "saved":false});
        let mut read = |rev| {
            store
                .paged_scene_at(&draft.id, rev, self.position, &self.scene.id)
                .ok()
        };
        let Some(base) = read(Some(draft.revision)) else {
            return unavailable();
        };
        if base["updatedAt"] != draft.updated_at
            || base["projectTitle"] != draft.title
            || base["scene"]["omitted"] == true
        {
            return unavailable();
        }
        // A sparse label belongs to its original branch, never to the
        // choice now occupying the same ordinal. Preserve an unverifiable
        // draft for export without offering to overlay it on another route.
        let labels = |value: &Value, check_text: bool| {
            if self.scene.choice_labels.is_empty() {
                return true;
            }
            let Some(choices) = value["scene"]["choices"].as_array() else {
                return false;
            };
            let by_id: HashMap<_, _> = choices
                .iter()
                .filter_map(|c| Some((c["id"].as_str()?, c["label"].as_str()?)))
                .collect();
            self.scene.choice_labels.iter().all(|edit| {
                by_id
                    .get(edit.id.as_str())
                    .is_some_and(|label| !check_text || *label == edit.label)
            })
        };
        if !labels(&base, false) {
            return unavailable();
        }
        let Some(latest) = read(None) else {
            return unavailable();
        };
        let Some(head) = latest["revision"].as_i64() else {
            return unavailable();
        };
        if head < draft.revision || latest["scene"]["omitted"] == true {
            return unavailable();
        }
        // A durable save may have lost its receipt and another author
        // may already have advanced the head. Only compare editable fields
        // since a save can legitimately invalidate production approvals.
        let matches = |value: &Value| {
            serde_json::from_value::<Page>(value["scene"].clone()).is_ok_and(|page| {
                // The normal scene response contains full choices. The
                // journal deliberately retains only the local wording.
                labels(value, true)
                    && page.id == self.scene.id
                    && page.title == self.scene.title
                    && page.heading == self.scene.heading
                    && page.synopsis == self.scene.synopsis
                    && page.notes == self.scene.notes
                    && page.blocks.len() == self.scene.blocks.len()
                    && self
                        .scene
                        .blocks
                        .iter()
                        .zip(&page.blocks)
                        .all(|(local, saved)| local.matches_saved(saved))
            })
        };
        let mut saved = matches(&latest);
        if !saved {
            // Other scenes may have been committed before a reconciled save.
            // Stop at the first change to this scene. A later coincidental
            // match is not proof that this draft was ever saved. Keep older
            // or unverifiable drafts available for comparison and export.
            const RECEIPT_WINDOW: usize = 64;
            for revision in (draft.revision + 1..head).take(RECEIPT_WINDOW) {
                let Some(candidate) = read(Some(revision)) else {
                    break;
                };
                if candidate["scene"] != base["scene"] {
                    saved = matches(&candidate);
                    break;
                }
            }
        }
        json!({"script":self,"base":base,"latest":latest,"saved":saved})
    }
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
            Change::Script(script) if script.valid(self.revision) => Ok(()),
            Change::Scenes(scenes) if !scenes.is_empty() && scenes.len() <= 10_000 => Ok(()),
            _ => Err(INVALID),
        }
    }

    fn inspect(self, store: &mut Store) -> Result<Value> {
        self.check()?;
        if let Change::Script(script) = &self.change {
            return Ok(script.inspect(store, &self));
        }
        let mut base = store
            .call("get", json!({"id":self.id,"revision":self.revision}))
            .map_err(|_| INVALID)?;
        if base["updatedAt"] != self.updated_at {
            return Err(INVALID);
        }
        let project = match self.change {
            Change::Script(_) => unreachable!(),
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
                    Ok((e, digest)) => {
                        let mut row = json!({"token":token,"digest":digest,"time":e.time,
                            "id":e.draft.id,"title":e.draft.title,"revision":e.draft.revision});
                        if let Change::Script(script) = e.draft.change {
                            row["sceneTitle"] = json!(script.scene.title);
                        }
                        entries.push(row);
                    }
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
            Action::Release { token } => {
                self.active.remove(&token);
            }
            Action::List => return self.list(),
            Action::Inspect {
                ref token,
                ref digest,
            }
            | Action::Resume {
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
                if matches!(action, Action::Resume { .. }) {
                    if !matches!(entry.draft.change, Change::Script(_)) {
                        return Err(INVALID);
                    }
                    let view = entry.draft.inspect(store)?;
                    if view["base"].is_null() || view["saved"] == true {
                        return Err(INVALID);
                    }
                    // Transfer the OS lock without a gap. While editing,
                    // neither another instance nor this recovery list may
                    // reopen or discard the same file.
                    self.active.insert(token.clone(), guard);
                    return Ok(view);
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
                "synopsis":"","choices":[{"id":"go","label":"Dock","target":"end","condition":"","effect":""}]},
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

    fn paged(dir: &Path) -> (Store, Value, Journal, String) {
        let (source, _, journal, token) = setup(dir);
        let mut data = Vec::new();
        source.export_paged("p", Some(1), &mut data).unwrap();
        let mut store = Store::open(":memory:").unwrap();
        store.import_paged(data.as_slice()).unwrap();
        let base = store.paged_scene_at("p", Some(1), 0, "s").unwrap();
        let packet = json!({"id":"p","title":"Low water","revision":1,"updatedAt":base["updatedAt"],
        "change":{"script":{"position":0,"active":"b","scene":{
            "id":"s","title":"Ferry","heading":"","notes":"","synopsis":"",
            "blocks":[{"id":"b","kind":"action","speaker":"","text":"A new draft."}]
        }}}});
        (store, packet, journal, token)
    }

    #[test]
    fn a_recovered_choice_must_match_before_a_draft_is_classified_as_saved() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, mut packet, mut journal, token) = paged(dir.path());
        let local = json!([{"id":"go","label":"Stay aboard"}]);
        packet["change"]["script"]["scene"]["choiceLabels"] = local.clone();
        let request = |revision, labels: Value| {
            json!({"id":"p","revision":revision,"sceneId":"s","position":0,
                "blocks":packet["change"]["script"]["scene"]["blocks"],"removed":[],
                "title":"Ferry","heading":"","synopsis":"","notes":"","choiceLabels":labels})
        };
        journal
            .write(token, serde_json::from_value(packet.clone()).unwrap())
            .unwrap();
        drop(journal);
        let mut reader = Journal::new(dir.path());
        let row = reader.list().unwrap()["entries"][0].clone();
        let inspect =
            |db: &mut Store, reader: &mut Journal| reader.run(db, action(&row, "inspect")).unwrap();
        let view = inspect(&mut db, &mut reader);
        assert_eq!(view["script"]["scene"]["choiceLabels"], local);
        db.call("saveScriptScene", request(1, json!([]))).unwrap();
        assert_eq!(inspect(&mut db, &mut reader)["saved"], false);
        db.call("saveScriptScene", request(2, local)).unwrap();
        assert_eq!(inspect(&mut db, &mut reader)["saved"], true);
        packet["change"]["script"]["scene"]["choiceLabels"][0]["id"] = json!("missing");
        let view = serde_json::from_value::<Draft>(packet)
            .unwrap()
            .inspect(&mut db)
            .unwrap();
        assert!(view.get("base").is_none());
        assert_eq!(view["saved"], false);
    }

    #[test]
    fn inserted_format_survives_restart_and_a_lost_receipt_must_match_it() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, mut packet, mut journal, token) = paged(dir.path());
        let marks = json!([{"start":0,"end":4,"italic":true}]);
        let line = json!({"id":"tail","kind":"dialogue","text":"Here.","speaker":"",
            "cueExtension":"(V.O.)","emphasis":marks});
        let script = &mut packet["change"]["script"];
        script["active"] = json!("tail");
        let blocks = script["scene"]["blocks"].as_array_mut().unwrap();
        blocks.push(line.clone());
        let mut sent = blocks.clone();
        sent[1]["insert"] = json!(true);
        journal
            .write(token, serde_json::from_value(packet.clone()).unwrap())
            .unwrap();
        drop(journal);
        let mut reader = Journal::new(dir.path());
        let row = reader.list().unwrap()["entries"][0].clone();
        let view = reader.run(&mut db, action(&row, "inspect")).unwrap();
        assert_eq!(view["script"]["scene"]["blocks"][1], line);
        assert_eq!(view["saved"], false);
        db.call(
            "saveScriptScene",
            json!({"id":"p","revision":1,"sceneId":"s","position":0,
                "blocks":sent,"removed":[],"title":"Ferry","heading":"","synopsis":"","notes":""}),
        )
        .unwrap();
        let view = reader.run(&mut db, action(&row, "inspect")).unwrap();
        assert_eq!(view["saved"], true);
        packet["change"]["script"]["scene"]["blocks"][1]["emphasis"][0]["end"] = json!(5);
        let other = serde_json::from_value::<Draft>(packet)
            .unwrap()
            .inspect(&mut db)
            .unwrap();
        assert_eq!(other["saved"], false);
    }

    #[test]
    fn paged_text_edits_survive_resume_and_do_not_hide_a_lost_receipt() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, mut packet, mut journal, token) = paged(dir.path());
        let mut save = json!({"id":"p","revision":1,"sceneId":"s","position":0,
            "title":"Ferry","heading":"","synopsis":"","notes":"","removed":["b"],
            "blocks":[{"id":"horn","insert":true,"kind":"action","speaker":"","text":"A🚢B",
                "emphasis":[{"start":0,"end":1,"bold":true,"italic":true},
                    {"start":1,"end":3,"bold":true,"italic":true,"underline":true},
                    {"start":3,"end":4,"bold":true,"underline":true}]}]});
        let base = db.call("saveScriptScene", save.clone()).unwrap();
        packet["revision"] = base["revision"].clone();
        packet["updatedAt"] = base["updatedAt"].clone();
        let blocks = json!([{"id":"horn","kind":"action","speaker":"","text":"🎤A⚓B!",
            "textEdits":[[0,0,2],[1,3,1,"both"],[4,4,1]]}]);
        let local = &mut packet["change"]["script"];
        local["active"] = json!("horn");
        local["scene"]["blocks"] = blocks.clone();
        local["scene"]["blocks"][0]["meta"] = json!({"voice":"recorded"});
        journal
            .write(token, serde_json::from_value(packet).unwrap())
            .unwrap();
        drop(journal);

        let mut reader = Journal::new(dir.path());
        let row = reader.list().unwrap()["entries"][0].clone();
        let view = reader.run(&mut db, action(&row, "resume")).unwrap();
        assert_eq!(view["script"]["scene"]["blocks"], blocks);
        save["revision"] = base["revision"].clone();
        save["removed"] = json!([]);
        save["blocks"] = view["script"]["scene"]["blocks"].clone();
        let saved = db.call("saveScriptScene", save).unwrap();
        assert_eq!(
            saved["scene"]["blocks"][0]["emphasis"],
            json!([{"start":2,"end":3,"bold":true,"italic":true},
                {"start":3,"end":4,"bold":true},
                {"start":4,"end":5,"bold":true,"underline":true}])
        );
        drop(reader);

        let mut reader = Journal::new(dir.path());
        let view = reader.run(&mut db, action(&row, "inspect")).unwrap();
        assert_eq!(view["saved"], true);
        assert!(reader.run(&mut db, action(&row, "resume")).is_err());
    }

    #[test]
    fn paged_drafts_only_accept_known_neighbor_hints() {
        let mut block = json!({"id":"horn","kind":"action","speaker":"","text":"rid"});
        for side in ["left", "right", "both"] {
            block["textEdits"] = json!([[1, 2, 1, side]]);
            let parsed: Paragraph = serde_json::from_value(block.clone()).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), block);
        }
        for hint in [
            json!("bold"),
            json!(0),
            json!({"left":null}),
            json!(true),
            Value::Null,
        ] {
            block["textEdits"] = json!([[1, 2, 1, hint]]);
            assert!(
                serde_json::from_value::<Paragraph>(block.clone()).is_err(),
                "{block}"
            );
        }
    }

    #[test]
    fn recovered_deletion_keeps_only_the_source_of_the_returning_paragraph() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, mut packet, mut journal, token) = paged(dir.path());
        let saved = db
            .call(
                "saveScriptScene",
                json!({
                    "id":"p","revision":1,"sceneId":"s","position":0,"title":"Ferry",
                    "heading":"","notes":"","synopsis":"","blocks":[],"removed":["b"]
                }),
            )
            .unwrap();
        packet["revision"] = saved["revision"].clone();
        packet["updatedAt"] = saved["updatedAt"].clone();
        for bad in [
            json!({"missing":{"revision":1,"position":0}}),
            json!({"b":{"revision":2,"position":0}}),
        ] {
            packet["change"]["script"]["restore"] = bad;
            assert!(
                serde_json::from_value::<Draft>(packet.clone())
                    .unwrap()
                    .check()
                    .is_err()
            );
        }
        let source = json!({"b":{"revision":1,"position":0}});
        packet["change"]["script"]["restore"] = source.clone();
        let marks = json!([{"start":2,"end":5,"bold":true}]);
        packet["change"]["script"]["scene"]["blocks"][0]["emphasis"] = marks.clone();
        journal
            .write(token, serde_json::from_value(packet).unwrap())
            .unwrap();
        drop(journal);
        let mut reader = Journal::new(dir.path());
        let row = reader.list().unwrap()["entries"][0].clone();
        let draft = reader.run(&mut db, action(&row, "resume")).unwrap();
        assert_eq!(draft["script"]["restore"], source);
        assert_eq!(draft["script"]["scene"]["blocks"][0]["emphasis"], marks);
        assert_eq!(draft["base"]["scene"]["blocks"], json!([]));
        assert_eq!(draft["saved"], false);
    }

    #[test]
    fn paged_resume_verifies_the_stamp_and_holds_an_exclusive_lock_until_release() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, packet, mut writer, token) = paged(dir.path());
        let write = |v: Value| Action::Write {
            token: token.clone(),
            draft: serde_json::from_value(v).unwrap(),
        };
        writer.run(&mut db, write(packet.clone())).unwrap();
        drop(writer);
        let mut owner = Journal::new(dir.path());
        let mut other = Journal::new(dir.path());
        let row = owner.list().unwrap()["entries"][0].clone();
        assert_eq!(row["sceneTitle"], "Ferry");
        let mut stale = row.clone();
        stale["digest"] = json!("incorrect");
        assert!(owner.run(&mut db, action(&stale, "resume")).is_err());
        let view = owner.run(&mut db, action(&row, "resume")).unwrap();
        assert_eq!(view["saved"], false);
        assert_eq!(
            view["base"]["scene"]["blocks"][0]["text"],
            "The horn sounds."
        );
        assert_eq!(view["script"]["scene"]["blocks"][0]["text"], "A new draft.");
        assert_eq!(other.list().unwrap()["entries"], json!([]));
        for op in ["resume", "discard", "inspect"] {
            assert!(other.run(&mut db, action(&row, op)).is_err());
        }
        let mut next = packet;
        next["change"]["script"]["scene"]["title"] = json!("");
        next["change"]["script"]["scene"]["notes"] = json!("Wait until dawn.");
        owner.run(&mut db, write(next)).unwrap();
        owner
            .run(
                &mut db,
                Action::Release {
                    token: token.clone(),
                },
            )
            .unwrap();
        assert!(other.run(&mut db, action(&row, "discard")).is_err());
        let row = other.list().unwrap()["entries"][0].clone();
        let resumed = other.run(&mut db, action(&row, "resume")).unwrap();
        assert_eq!(resumed["script"]["scene"]["title"], "");
        assert_eq!(resumed["script"]["scene"]["notes"], "Wait until dawn.");
        other.run(&mut db, Action::Clear { token }).unwrap();
        assert_eq!(fs::read_dir(dir.path().join("Drafts")).unwrap().count(), 0);
    }

    #[test]
    fn moved_scene_recovery_keeps_the_base_and_locates_the_latest_scene() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, packet, mut writer, token) = paged(dir.path());
        writer
            .write(token, serde_json::from_value(packet).unwrap())
            .unwrap();
        drop(writer);
        db.call(
            "placeScriptScene",
            json!({"id":"p","revision":1,"anchorId":"s",
            "before":true,"change":{"insert":{"title":"Prologue"}}}),
        )
        .unwrap();
        let mut owner = Journal::new(dir.path());
        let row = owner.list().unwrap()["entries"][0].clone();
        let view = owner.run(&mut db, action(&row, "resume")).unwrap();
        assert_eq!(view["base"]["position"], 0);
        assert_eq!(view["latest"]["position"], 1);
        assert_eq!(view["latest"]["scene"]["id"], "s");
        assert_eq!(view["script"]["scene"]["blocks"][0]["text"], "A new draft.");
        assert_eq!(view["saved"], false);
    }

    #[test]
    fn paged_recovery_detects_a_lost_receipt_after_a_later_revision() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, packet, mut writer, token) = paged(dir.path());
        writer
            .write(token, serde_json::from_value(packet.clone()).unwrap())
            .unwrap();
        drop(writer);
        for (rev, text) in [(1, "A new draft."), (2, "Later edit.")] {
            db.call(
                "saveParagraph",
                json!({"id":"p","sceneId":"s","revision":rev,
                "position":0,"lineId":"b","text":text}),
            )
            .unwrap();
        }
        let mut reader = Journal::new(dir.path());
        let row = reader.list().unwrap()["entries"][0].clone();
        let view = reader.run(&mut db, action(&row, "inspect")).unwrap();
        assert_eq!(view["saved"], true);
        assert_eq!(view["latest"]["revision"], 3);
        assert!(reader.run(&mut db, action(&row, "resume")).is_err());
        let mut different = packet.clone();
        different["change"]["script"]["scene"]["notes"] = json!("Still unsaved.");
        let conflict = serde_json::from_value::<Draft>(different)
            .unwrap()
            .inspect(&mut db)
            .unwrap();
        assert_eq!(conflict["saved"], false);
        assert_eq!(
            conflict["latest"]["scene"]["blocks"][0]["text"],
            "Later edit."
        );
        let mut replaced = packet;
        replaced["updatedAt"] = json!(1);
        let view = serde_json::from_value::<Draft>(replaced)
            .unwrap()
            .inspect(&mut db)
            .unwrap();
        assert!(view["base"].is_null());
        assert_eq!(view["script"]["scene"]["blocks"][0]["text"], "A new draft.");
        assert_eq!(db.call("list", json!({})).unwrap()[0]["revision"], 3);
    }

    #[test]
    fn recovery_follows_independent_saves_only_until_the_first_change_to_the_draft_scene() {
        let dir = tempfile::tempdir().unwrap();
        let (mut db, packet, _, _) = paged(dir.path());
        let draft = || serde_json::from_value::<Draft>(packet.clone()).unwrap();
        for revision in 1..=3 {
            db.call(
                "saveScriptScene",
                json!({"id":"p","sceneId":"end","revision":revision,
                "position":1,"title":"Dock","heading":"","synopsis":"",
                "notes":format!("Note {revision}"),"blocks":[],"removed":[]}),
            )
            .unwrap();
        }
        assert_eq!(draft().inspect(&mut db).unwrap()["saved"], false);
        for (base, text) in [
            (1, "A new draft."),
            (5, "Not my draft."),
            (6, "Later edit."),
        ] {
            db.call(
                "saveParagraph",
                json!({"id":"p","sceneId":"s","revision":base,
                "reconcile":true,"position":0,"lineId":"b","text":text}),
            )
            .unwrap();
        }
        let view = draft().inspect(&mut db).unwrap();
        assert_eq!(view["saved"], true);
        assert_eq!(view["latest"]["revision"], 7);
        let mut other = packet;
        other["change"]["script"]["scene"]["blocks"][0]["text"] = json!("Not my draft.");
        let other: Draft = serde_json::from_value(other).unwrap();
        assert_eq!(other.inspect(&mut db).unwrap()["saved"], false);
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
