//! Keep the file separate from the JSON command channel. Only the authenticated
//! session that uploaded it can preview, publish or discard it.
use super::{
    Actor, App, CallSlot, HeaderMap, Response, State, StatusCode, error, header, internal,
    response, spawn_blocking, unauthorized,
};
use axum::{body::Bytes, extract::rejection::BytesRejection};
use plotema_core::{Error, PagedImport, Role};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    fs::File,
    io::Write,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

pub(super) const CHUNK: usize = 4 * 1024 * 1024;
const MAX_FILE: usize = PagedImport::MAX_BYTES as usize;
const IDLE: Duration = Duration::from_secs(600);
const LIFETIME: Duration = Duration::from_secs(3600);

enum Action {
    Chunk {
        offset: usize,
        size: usize,
        bytes: Bytes,
    },
    Preview,
    Apply,
    Receipt,
    Cancel,
}

fn parse(headers: &HeaderMap, bytes: Bytes) -> Option<(&str, Action)> {
    let field = |key| headers.get(key)?.to_str().ok();
    let id = field("plotema-import")?;
    if field(header::CONTENT_TYPE.as_str())? != "application/octet-stream"
        || id.len() != 36
        || !id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
    {
        return None;
    }
    let action = match field("plotema-action")? {
        "chunk" => {
            let offset = field("plotema-offset")?.parse::<usize>().ok()?;
            let size = field("plotema-size")?.parse::<usize>().ok()?;
            if bytes.is_empty() || size > MAX_FILE || offset.checked_add(bytes.len())? > size {
                return None;
            }
            Action::Chunk {
                offset,
                size,
                bytes,
            }
        }
        _ if !bytes.is_empty() => return None,
        "preview" => Action::Preview,
        "apply" => Action::Apply,
        "receipt" => Action::Receipt,
        "cancel" => Action::Cancel,
        _ => return None,
    };
    Some((id, action))
}

enum Phase {
    Receiving {
        file: File,
        offset: usize,
        size: usize,
    },
    Ready(Box<PagedImport>),
    Closed,
}

struct Transfer {
    // Includes work still winding down after a concurrent logout or cancel.
    _permit: OwnedSemaphorePermit,
    phase: Mutex<Phase>,
}

struct Pending {
    id: String,
    started: Instant,
    touched: Instant,
    transfer: Arc<Transfer>,
}

struct Finished {
    id: String,
    at: Instant,
    copy: Option<String>,
}

#[derive(Debug)]
enum Failure {
    Storage,
    Core(Error),
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Core(error)
    }
}

impl Failure {
    fn response(self) -> Response {
        match self {
            Self::Storage => internal(),
            Self::Core(Error::MissingAsset) => error(
                StatusCode::BAD_REQUEST,
                "missing_asset",
                "Media is missing or unavailable",
            ),
            Self::Core(error) => response(Err(error)),
        }
    }
}

pub(crate) struct Uploads {
    by_session: HashMap<String, Pending>,
    finished: HashMap<String, Vec<Finished>>,
    slots: Arc<Semaphore>,
}

impl Default for Uploads {
    fn default() -> Self {
        Self {
            by_session: HashMap::new(),
            finished: HashMap::new(),
            slots: Arc::new(Semaphore::new(2)),
        }
    }
}

impl Uploads {
    pub(crate) fn retain(&mut self, now: Instant, active: impl Fn(&str) -> bool) {
        self.finished.retain(|token, ids| {
            ids.retain(|item| now.duration_since(item.at) < IDLE);
            !ids.is_empty() && active(token)
        });
        self.by_session.retain(|token, p| {
            active(token)
                && now.duration_since(p.touched) < IDLE
                && now.duration_since(p.started) < LIFETIME
        });
    }

    pub(crate) fn revoke(&mut self, token: &str) {
        self.finished.remove(token);
        self.by_session.remove(token);
    }

    fn recent(&self, token: &str, id: &str) -> Option<&Finished> {
        self.finished.get(token)?.iter().find(|item| item.id == id)
    }

    fn finish(&mut self, token: &str, id: &str, at: Instant, copy: Option<String>) {
        let recent = self.finished.entry(token.into()).or_default();
        if recent.len() == 16 {
            recent.remove(0);
        }
        recent.push(Finished {
            id: id.into(),
            at,
            copy,
        });
    }

    fn current(&self, token: &str, transfer: &Arc<Transfer>) -> bool {
        self.by_session
            .get(token)
            .is_some_and(|p| Arc::ptr_eq(&p.transfer, transfer))
    }

    fn acquire(
        &mut self,
        token: &str,
        id: &str,
        action: &Action,
        now: Instant,
    ) -> Result<Option<Arc<Transfer>>, Failure> {
        if matches!(action, Action::Cancel) {
            if self.by_session.get(token).is_some_and(|p| p.id == id) {
                self.by_session.remove(token);
            }
            // A small cancel request may overtake the first 4 MiB POST. Keep
            // recent IDs, never their files or permits, until the idle timeout.
            if self.recent(token, id).is_none() {
                self.finish(token, id, now, None);
            }
            return Ok(None);
        }
        if self.recent(token, id).is_some() {
            return Err(Error::Conflict.into());
        }
        if let Some(p) = self.by_session.get_mut(token) {
            if p.id != id {
                return Err(Error::Conflict.into());
            }
            p.touched = now;
            return Ok(Some(p.transfer.clone()));
        }
        let Action::Chunk {
            offset: 0, size, ..
        } = action
        else {
            return Err(Error::Conflict.into());
        };
        let permit = self
            .slots
            .clone()
            .try_acquire_owned()
            .map_err(|_| Error::Conflict)?;
        let file = tempfile::tempfile().map_err(|_| Failure::Storage)?;
        let transfer = Arc::new(Transfer {
            _permit: permit,
            phase: Mutex::new(Phase::Receiving {
                file,
                offset: 0,
                size: *size,
            }),
        });
        self.by_session.insert(
            token.into(),
            Pending {
                id: id.into(),
                started: now,
                touched: now,
                transfer: transfer.clone(),
            },
        );
        Ok(Some(transfer))
    }
}

pub(super) async fn handle(
    State(app): State<App>,
    slot: CallSlot,
    headers: HeaderMap,
    body: Result<Bytes, BytesRejection>,
) -> Response {
    let Some((id, action)) = body.ok().and_then(|bytes| parse(&headers, bytes)) else {
        return response(Err(Error::Invalid("Invalid script upload")));
    };
    let id = id.to_owned();
    spawn_blocking(move || {
        let _slot = slot;
        let token = app.cookie.read(&headers);
        let (actor, transfer) = {
            let mut sessions = app.sessions.lock().unwrap();
            let now = Instant::now();
            let Some(actor) = sessions.actor(token, now).cloned() else {
                return unauthorized();
            };
            if !actor.matches(headers.get("plotema-user").and_then(|v| v.to_str().ok())) {
                return unauthorized();
            }
            if matches!(&actor, Actor::Named(a) if a.role == Role::Reviewer) {
                return response(Err(Error::Forbidden));
            }
            sessions.expire_temporary(now);
            if matches!(action, Action::Receipt) {
                let copy = sessions
                    .uploads
                    .recent(token, &id)
                    .and_then(|item| item.copy.as_ref());
                return response(Ok(json!({"id":copy})));
            }
            match sessions.uploads.acquire(token, &id, &action, now) {
                Ok(Some(transfer)) => (actor, transfer),
                Ok(None) => return response(Ok(json!({}))),
                Err(e) => return e.response(),
            }
        };
        let active = || {
            let mut sessions = app.sessions.lock().unwrap();
            sessions.expire_temporary(Instant::now());
            sessions
                .uploads
                .current(token, &transfer)
                .then_some(sessions)
        };
        let Ok(mut phase) = transfer.phase.try_lock() else {
            return response(Err(Error::Conflict));
        };
        let apply = matches!(action, Action::Apply);
        let result = process(&app, &actor, &mut phase, action, active);
        if matches!(*phase, Phase::Closed) {
            let mut sessions = app.sessions.lock().unwrap();
            if sessions.uploads.current(token, &transfer) {
                sessions.uploads.by_session.remove(token);
                if apply && let Ok(value) = &result {
                    // A concurrent project can take the preview ID before
                    // apply. Only this receipt proves whose write succeeded.
                    let copy = value["id"].as_str().map(str::to_owned);
                    sessions.uploads.finish(token, &id, Instant::now(), copy);
                }
            }
        }
        match result {
            Ok(value) => response(Ok(value)),
            Err(e) => e.response(),
        }
    })
    .await
    .unwrap_or_else(|_| internal())
}

fn process<G>(
    app: &App,
    actor: &Actor,
    phase: &mut Phase,
    action: Action,
    active: impl Fn() -> Option<G>,
) -> Result<Value, Failure> {
    let account = match actor {
        Actor::Named(user) => Some(user),
        Actor::Shared => None,
    };
    let directory = app.directory.as_deref();
    match action {
        Action::Chunk {
            offset,
            size,
            bytes,
        } => {
            let Phase::Receiving {
                file,
                offset: next,
                size: expected,
            } = phase
            else {
                return Err(Error::Conflict.into());
            };
            if *next != offset || *expected != size {
                return Err(Error::Conflict.into());
            }
            if file.write_all(&bytes).is_err() {
                *phase = Phase::Closed;
                return Err(Failure::Storage);
            }
            *next += bytes.len();
            Ok(json!({"offset":*next}))
        }
        Action::Preview => {
            if !matches!(phase, Phase::Receiving {offset, size, ..} if offset == size) {
                return Err(Error::Conflict.into());
            }
            let Phase::Receiving { file, .. } = std::mem::replace(phase, Phase::Closed) else {
                unreachable!()
            };
            // Parse the entire file without a database or session lock.
            let parsed = PagedImport::read(file)?;
            let store = app.store.lock().unwrap();
            if active().is_none() {
                return Err(Error::Forbidden.into());
            }
            let preview = store.preview_paged_import(account, directory, &parsed)?;
            *phase = Phase::Ready(Box::new(parsed));
            Ok(preview)
        }
        Action::Apply => {
            if !matches!(phase, Phase::Ready(_)) {
                return Err(Error::Conflict.into());
            }
            let Phase::Ready(mut parsed) = std::mem::replace(phase, Phase::Closed) else {
                unreachable!()
            };
            let mut store = app.store.lock().unwrap();
            if active().is_none() {
                return Err(Error::Forbidden.into());
            }
            Ok(store.apply_paged_import(account, directory, &mut parsed, active)?)
        }
        Action::Cancel | Action::Receipt => unreachable!(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn finished_transfers_are_bounded_and_do_not_outlive_the_session() {
        let now = Instant::now();
        let mut uploads = Uploads::default();
        for i in 0..17 {
            uploads
                .acquire("one", &i.to_string(), &Action::Cancel, now)
                .unwrap();
        }
        assert!(uploads.recent("one", "0").is_none());
        assert!(uploads.recent("one", "1").is_some());
        uploads.finish("two", "done", now, Some("copy".into()));
        uploads.finish("three", "done", now, Some("copy".into()));
        uploads.revoke("two");
        assert!(uploads.recent("two", "done").is_none());
        uploads.retain(now, |token| token != "one");
        assert!(uploads.recent("one", "16").is_none());
        assert!(uploads.recent("three", "done").is_some());
        uploads.retain(now + IDLE, |_| true);
        assert!(uploads.finished.is_empty());
    }

    #[test]
    fn upload_slots_expire_on_inactivity_and_after_an_hour_even_with_progress() {
        let start = Instant::now();
        let mut uploads = Uploads::default();
        let chunk = Action::Chunk {
            offset: 0,
            size: 2,
            bytes: Bytes::from_static(b"a"),
        };
        uploads.acquire("short", "one", &chunk, start).unwrap();
        uploads.acquire("long", "two", &chunk, start).unwrap();
        for minute in 1..=60 {
            let now = start + Duration::from_secs(minute * 60);
            uploads.retain(now, |_| true);
            assert_eq!(uploads.by_session.contains_key("short"), minute < 10);
            assert_eq!(uploads.by_session.contains_key("long"), minute < 60);
            if minute < 60 {
                uploads
                    .acquire("long", "two", &Action::Preview, now)
                    .unwrap();
            }
        }
        assert_eq!(uploads.slots.available_permits(), 2);
    }
}
