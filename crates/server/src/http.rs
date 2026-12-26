pub(crate) mod script_import;

use std::{
    io::Write,
    sync::{Arc, Mutex, mpsc},
    time::{Duration, Instant},
};

use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Request, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use plotema_core::{Account, Store};
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{
    sync::{OwnedSemaphorePermit, Semaphore},
    task::spawn_blocking,
    time::timeout,
};
use tower_http::services::{ServeDir, ServeFile};

use crate::{
    auth::{Actor, Cookie, Credentials, Sessions},
    config::Config,
};

// Only numeric admission data crosses this boundary. A blocked log sink
// must never hold up an editor or retain requests, cookies or identities.
#[derive(Debug)]
struct QueueSample {
    depth: usize,
    elapsed: Duration,
    outcome: &'static str,
}

fn queue_log() -> Result<mpsc::SyncSender<QueueSample>, plotema_core::Error> {
    let (send, receive) = mpsc::sync_channel::<QueueSample>(1024);
    std::thread::Builder::new()
        .name("queue-metrics".into())
        .spawn(move || {
            for sample in receive {
                let row = json!({"event":"plotema.queue", "depth":sample.depth,
                    "waitUs":sample.elapsed.as_micros(), "outcome":sample.outcome});
                if writeln!(std::io::stderr(), "{row}").is_err() {
                    break;
                }
            }
        })
        .map_err(|_| plotema_core::Error::Invalid("Cannot start queue metrics"))?;
    Ok(send)
}

// Wait for a bounded time before extracting JSON. Pending requests do not
// hold parsed projects or blocking threads. Semaphore admission is FIFO.
struct CallSlots {
    active: Arc<Semaphore>,
    waiting: Semaphore,
    capacity: usize,
    deadline: Duration,
    metrics: Option<mpsc::SyncSender<QueueSample>>,
}

impl CallSlots {
    fn new(
        active: usize,
        capacity: usize,
        deadline: Duration,
        metrics: Option<mpsc::SyncSender<QueueSample>>,
    ) -> Self {
        Self {
            active: Arc::new(Semaphore::new(active)),
            waiting: Semaphore::new(capacity),
            capacity,
            deadline,
            metrics,
        }
    }

    async fn enter(&self) -> Option<OwnedSemaphorePermit> {
        let started = self.metrics.as_ref().map(|_| Instant::now());
        let record = |depth, outcome| {
            if let (Some(log), Some(start)) = (&self.metrics, started) {
                let _ = log.try_send(QueueSample {
                    depth,
                    outcome,
                    elapsed: start.elapsed(),
                });
            }
        };
        if let Ok(slot) = self.active.clone().try_acquire_owned() {
            record(0, "immediate");
            return Some(slot);
        }
        let Ok(_waiting) = self.waiting.try_acquire() else {
            record(self.capacity, "full");
            return None;
        };
        let depth = self.capacity - self.waiting.available_permits();
        let slot = timeout(self.deadline, self.active.clone().acquire_owned())
            .await
            .ok()
            .and_then(Result::ok);
        record(
            depth,
            if slot.is_some() {
                "admitted"
            } else {
                "timeout"
            },
        );
        slot
    }
}

type CallSlot = Extension<Arc<OwnedSemaphorePermit>>;

// A cold usage index can read every scene. Keep catalog requests off both
// the manuscript reader and the writer serving edits and recording sessions.
// Historical and reverse reference lookups can also scan immutable pages.
// They must not serialize a media import or queue up behind the usage index.
// In-memory and non-WAL workspaces still dispatch through their original store.
struct Readers {
    script: Option<Mutex<Store>>,
    media: Option<Mutex<Store>>,
    references: Option<Mutex<Store>>,
}

impl Readers {
    fn open(store: &Store) -> Result<Self, plotema_core::Error> {
        Ok(Self {
            script: store.script_reader()?.map(Mutex::new),
            media: store.script_reader()?.map(Mutex::new),
            references: store.script_reader()?.map(Mutex::new),
        })
    }

    fn for_action(&self, action: &str) -> Option<&Mutex<Store>> {
        match action {
            "list"
            | "scriptPage"
            | "scriptScene"
            | "scriptSceneChanges"
            | "scriptCast"
            | "scriptCharacters"
            | "scriptTiming"
            | "scriptSubtitles"
            | "scriptStoryboard"
            | "scriptDialogue"
            | "scriptLineFields"
            | "scriptGlossary"
            | "scriptActorBrief"
            | "scriptCastCounts"
            | "scriptCastTable"
            | "scriptStructureSearch"
            | "reviewList" => self.script.as_ref(),
            "scriptAssets" | "scriptAsset" | "scriptMediaPage" | "scriptLinkPage" => {
                self.media.as_ref()
            }
            "scriptReferencePage"
            | "referenceRead"
            | "referenceVersions"
            | "draftSource"
            | "scriptTransfer" => self.references.as_ref(),
            _ => None,
        }
    }
}

struct Workspace {
    origin: String,
    cookie: Cookie,
    credentials: Credentials,
    directory: Option<Vec<Account>>,
    source_available: bool,
    sessions: Mutex<Sessions>,
    login_slots: Arc<Semaphore>,
    call_slots: CallSlots,
    store: Arc<Mutex<Store>>,
    readers: Readers,
}

type App = Arc<Workspace>;

pub fn router(config: Config, mut store: Store) -> Result<Router, plotema_core::Error> {
    let directory = config.credentials.managed_directory();
    if directory.is_some() {
        store.enable_project_access()?;
    } else if store.is_managed()? {
        return Err(plotema_core::Error::Invalid(
            "This database requires PLOTEMA_ACCOUNTS with at least one admin",
        ));
    }
    let readers = Readers::open(&store)?;
    let store = Arc::new(Mutex::new(store));
    store
        .lock()
        .unwrap()
        .enable_script_prefetch(&store, |slot| Some(slot));
    let workspace = Arc::new(Workspace {
        cookie: Cookie {
            secure: config.origin.starts_with("https://"),
        },
        origin: config.origin,
        credentials: config.credentials,
        directory,
        source_available: config.source.is_some(),
        sessions: Mutex::default(),
        login_slots: Arc::new(Semaphore::new(2)),
        call_slots: CallSlots::new(
            8,
            24,
            Duration::from_secs(2),
            config.queue_metrics.then(queue_log).transpose()?,
        ),
        store,
        readers,
    });

    // Release abandoned drafts and uploads even when every tab has gone away.
    // Do not keep a workspace alive after the listener shuts down.
    if let Ok(runtime) = tokio::runtime::Handle::try_current() {
        let weak = Arc::downgrade(&workspace);
        runtime.spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(10)).await;
                let Some(app) = weak.upgrade() else { break };
                if let Ok(mut sessions) = app.sessions.try_lock() {
                    sessions.expire_temporary(Instant::now());
                }
            }
        });
    }
    let mut routes = Router::new()
        .route(
            "/api/call",
            post(call).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/test-import",
            post(import_suite).layer(DefaultBodyLimit::max(33 * 1024 * 1024)),
        )
        .route(
            "/api/script-import",
            post(script_import::handle).layer(DefaultBodyLimit::max(script_import::CHUNK)),
        )
        .route_layer(middleware::from_fn_with_state(
            workspace.clone(),
            authenticate,
        ))
        .route("/api/session", get(session))
        .route("/api/login", post(login).layer(DefaultBodyLimit::max(8192)))
        .route(
            "/api/logout",
            post(logout).layer(DefaultBodyLimit::max(8192)),
        );
    if let Some(archive) = config.source {
        routes = routes.route_service("/source", ServeFile::new(archive));
    }

    Ok(routes
        .fallback_service(ServeDir::new(config.dist))
        .layer(middleware::from_fn_with_state(workspace.clone(), guard))
        .with_state(workspace))
}

fn error(status: StatusCode, code: &str, message: &str) -> Response {
    (status, Json(json!({ "code": code, "message": message }))).into_response()
}

// Only use this response before accepting a command. A proxy error or an
// uncertain write outcome must never authorize automatic resubmission.
fn not_admitted() -> Response {
    let mut response = error(
        StatusCode::SERVICE_UNAVAILABLE,
        "storage",
        "Workspace busy. Retry shortly",
    );
    let headers = response.headers_mut();
    headers.insert("plotema-admission", HeaderValue::from_static("rejected"));
    headers.insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
    response
}

fn internal() -> Response {
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "internal",
        "Server operation failed",
    )
}

fn unauthorized() -> Response {
    error(
        StatusCode::UNAUTHORIZED,
        "unauthorized",
        "Sign in to this workspace",
    )
}

fn invalid_json(rejection: JsonRejection) -> Response {
    error(
        rejection.status(),
        "invalid",
        "Invalid JSON request or request too large",
    )
}

async fn guard(State(app): State<App>, request: Request, next: Next) -> Response {
    let headers = request.headers();
    let host = app.origin.split_once("://").unwrap().1;
    let wrong_host = headers.get(header::HOST).is_none_or(|value| value != host);
    // Use the configured external origin, never a forwarded value supplied by a client.
    let wrong_origin = request.method() == Method::POST
        && headers
            .get(header::ORIGIN)
            .is_none_or(|value| value != app.origin.as_str());
    let path = request.uri().path();
    let is_api = path.starts_with("/api/");
    let is_source = path == "/source";
    let mut response = if wrong_host || wrong_origin {
        error(
            StatusCode::FORBIDDEN,
            "forbidden",
            "Host or origin does not match this workspace",
        )
    } else {
        next.run(request).await
    };
    let download = is_source && response.status().is_success();
    let headers = response.headers_mut();
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(if is_api { "no-store" } else { "no-cache" }),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::REFERRER_POLICY,
        HeaderValue::from_static("same-origin"),
    );
    headers.insert(header::CONTENT_SECURITY_POLICY, HeaderValue::from_static(
        "default-src 'self'; base-uri 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; object-src 'none'; form-action 'self'; frame-ancestors 'none'"
    ));
    if download {
        headers.insert(
            header::CONTENT_DISPOSITION,
            HeaderValue::from_static("attachment; filename=plotema-source.tar.gz"),
        );
    }
    response
}

async fn authenticate(State(app): State<App>, mut request: Request, next: Next) -> Response {
    if app.actor(request.headers()).is_none() {
        return unauthorized();
    }
    let Some(slot) = app.call_slots.enter().await else {
        return not_admitted();
    };
    // Admission can outlive the original session. Check again before
    // reading the body and after taking the store lock in call().
    if app.actor(request.headers()).is_none() {
        return unauthorized();
    }
    request.extensions_mut().insert(Arc::new(slot));
    next.run(request).await
}

impl Workspace {
    fn actor(&self, headers: &HeaderMap) -> Option<Actor> {
        self.sessions
            .lock()
            .unwrap()
            .actor(self.cookie.read(headers), Instant::now())
            .cloned()
    }

    fn status(&self, actor: Option<&Actor>) -> Json<Value> {
        let mut status = json!({
            "authenticated": actor.is_some(), "sourceAvailable": self.source_available
        });
        if matches!(self.credentials, Credentials::Named(_)) {
            status["named"] = json!(true);
            if self.directory.is_some() {
                status["managed"] = json!(true);
            }
            if let Some(Actor::Named(user)) = actor {
                status["user"] = json!(user);
            }
        }
        Json(status)
    }
}

async fn session(State(app): State<App>, headers: HeaderMap) -> Json<Value> {
    app.status(app.actor(&headers).as_ref())
}

#[derive(Deserialize)]
struct Login {
    username: Option<String>,
    password: String,
}

async fn login(
    State(app): State<App>,
    headers: HeaderMap,
    input: Result<Json<Login>, JsonRejection>,
) -> Response {
    let Json(Login { username, password }) = match input {
        Ok(body) => body,
        Err(rejection) => return invalid_json(rejection),
    };
    let limited = || {
        error(
            StatusCode::TOO_MANY_REQUESTS,
            "rate_limited",
            "Try signing in again in one minute",
        )
    };
    let Ok(slot) = app.login_slots.clone().try_acquire_owned() else {
        return limited();
    };
    if !app.sessions.lock().unwrap().reserve_login(Instant::now()) {
        return limited();
    }
    let workspace = app.clone();
    let result = spawn_blocking(move || {
        let _slot = slot;
        workspace
            .credentials
            .authenticate(username.as_deref(), &password)
    })
    .await;
    let actor = match result {
        Err(_) => return internal(),
        Ok(None) => return unauthorized(),
        Ok(Some(actor)) => actor,
    };
    let mut sessions = app.sessions.lock().unwrap();
    let Ok(token) = sessions.issue(Instant::now(), actor.clone()) else {
        return internal();
    };
    sessions.revoke(app.cookie.read(&headers));
    (
        [(header::SET_COOKIE, app.cookie.set(&token))],
        app.status(Some(&actor)),
    )
        .into_response()
}

async fn logout(
    State(app): State<App>,
    headers: HeaderMap,
    input: Result<Json<Value>, JsonRejection>,
) -> Response {
    let token = app.cookie.read(&headers);
    let mut sessions = app.sessions.lock().unwrap();
    // A background tab may share a cookie with a newly signed-in account.
    // An obsolete sign-out must leave that session and its cookie untouched.
    let expected = input
        .as_ref()
        .ok()
        .and_then(|Json(body)| body.get("username")?.as_str());
    if (matches!(app.credentials, Credentials::Named(_)) || expected.is_some())
        && !sessions
            .actor(token, Instant::now())
            .is_some_and(|actor| actor.matches(expected))
    {
        return unauthorized();
    }
    sessions.revoke(token);
    ([(header::SET_COOKIE, app.cookie.set(""))], app.status(None)).into_response()
}

#[derive(Deserialize)]
struct Call {
    action: String,
    payload: Value,
    #[serde(default)]
    username: Value,
}

// The original suite must reach the validator verbatim, including duplicate
// keys. Escaping 16 MiB of UTF-8 JSON inside a JSON string can double its size.
async fn import_suite(
    app: State<App>,
    slot: CallSlot,
    headers: HeaderMap,
    input: Result<Json<Call>, JsonRejection>,
) -> Response {
    if let Ok(Json(body)) = &input
        && !matches!(
            body.action.as_str(),
            "storyTestImportPreview" | "storyTestImport"
        )
    {
        return error(
            StatusCode::BAD_REQUEST,
            "invalid",
            "Expected a story test import",
        );
    }
    call(app, slot, headers, input).await
}

async fn call(
    State(app): State<App>,
    slot: CallSlot,
    headers: HeaderMap,
    input: Result<Json<Call>, JsonRejection>,
) -> Response {
    let Json(command) = match input {
        Ok(body) => body,
        Err(rejection) => return invalid_json(rejection),
    };
    spawn_blocking(move || {
        // An HTTP client can leave while its write is still running.
        let _slot = slot;
        // Recheck identity after admission and lock acquisition. Every connection
        // reads membership and project data in the same SQLite snapshot.
        let connection = app
            .readers
            .for_action(&command.action)
            .unwrap_or(&app.store);
        let mut store = connection.lock().unwrap();
        // Check the token again after reading the body and waiting for the store.
        let Some(actor) = app.actor(&headers) else {
            return unauthorized();
        };
        if !actor.matches(command.username.as_str()) {
            return unauthorized();
        }
        if command.action == "writeTogether" {
            let Actor::Named(user) = actor else {
                return response(Err(plotema_core::Error::Forbidden));
            };
            let Ok(request) = serde_json::from_value::<crate::writing::Request>(command.payload)
            else {
                return response(Err(plotema_core::Error::Invalid("Invalid writing session")));
            };
            let directory = app.directory.as_deref();
            let head = store.activity_head(&user, directory, &request.id);
            return response(head.and_then(|head| {
                let opening = request.opening(&mut store, &user, directory, head.0)?;
                app.sessions.lock().unwrap().write_together(
                    app.cookie.read(&headers),
                    &user,
                    request,
                    head,
                    opening,
                )
            }));
        }
        if command.action == "sceneActivity" {
            let Actor::Named(user) = actor else {
                return response(Err(plotema_core::Error::Forbidden));
            };
            let Ok(request) = serde_json::from_value::<crate::activity::Request>(command.payload)
            else {
                return response(Err(plotema_core::Error::Invalid("Invalid scene activity")));
            };
            let head = store.activity_head(&user, app.directory.as_deref(), &request.id);
            return response(head.and_then(|head| {
                app.sessions.lock().unwrap().scene_activity(
                    app.cookie.read(&headers),
                    &user,
                    request,
                    head,
                )
            }));
        }
        if let Some(directory) = app.directory.as_deref() {
            let Actor::Named(user) = actor else {
                return unauthorized();
            };
            // Always use the current membership in the store, including on
            // subsequent calls from a signed-in tab after access has changed.
            return response(store.managed_call(
                &user,
                directory,
                &command.action,
                command.payload,
            ));
        }
        command.execute_unmanaged(&mut store, actor)
    })
    .await
    .unwrap_or_else(|_| internal())
}

impl Call {
    fn execute_unmanaged(self, store: &mut Store, actor: Actor) -> Response {
        let action = self.action.as_str();
        if matches!(
            action,
            "projectAccess" | "updateProjectAccess" | "openProject"
        ) {
            return error(
                StatusCode::FORBIDDEN,
                "forbidden",
                "This command requires managed project access",
            );
        }
        let account = match &actor {
            Actor::Shared => None,
            Actor::Named(user) => Some(user),
        };
        response(store.workspace_call(account, action, self.payload))
    }
}

fn response(result: Result<Value, plotema_core::Error>) -> Response {
    match result {
        Ok(value) => Json(value).into_response(),
        Err(err) => {
            let status = match err.code() {
                "forbidden" => StatusCode::FORBIDDEN,
                "conflict" | "bookmarkConflict" | "alternateConflict" | "sceneReserved"
                | "reservationChanged" => StatusCode::CONFLICT,
                "not_found" => StatusCode::NOT_FOUND,
                "invalid" | "spGlyphs" | "spTooLarge" | "spHeadingMarkup" | "spOmittedHeading"
                | "alternateLimit" => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            error(status, err.code(), &err.to_string())
        }
    }
}

#[cfg(test)]
mod capacity {
    use super::*;

    #[test]
    fn catalog_reads_share_one_connection_without_serializing_writing_and_voice_work() {
        let temp = tempfile::tempdir().unwrap();
        let writer = Store::open(temp.path().join("workspace.sqlite3")).unwrap();
        let readers = Readers::open(&writer).unwrap();
        let catalog = readers.for_action("scriptAssets").unwrap().lock().unwrap();
        for action in ["scriptAsset", "scriptMediaPage", "scriptLinkPage"] {
            assert!(readers.for_action(action).unwrap().try_lock().is_err());
        }
        let reference = readers
            .for_action("referenceRead")
            .unwrap()
            .try_lock()
            .unwrap();
        for action in [
            "scriptReferencePage",
            "referenceVersions",
            "draftSource",
            "scriptTransfer",
        ] {
            assert!(readers.for_action(action).unwrap().try_lock().is_err());
        }
        {
            let _reader = readers
                .for_action("scriptPage")
                .unwrap()
                .try_lock()
                .unwrap();
            assert!(
                readers
                    .for_action("scriptStructureSearch")
                    .unwrap()
                    .try_lock()
                    .is_err()
            );
        }
        assert!(readers.for_action("reviewList").unwrap().try_lock().is_ok());
        for action in [
            "recordingQueue",
            "recordingIssue",
            "reviewReply",
            "reviewUpdate",
            "reviewCreate",
            "recordingAudioLink",
            "saveScriptLinks",
            "saveScriptAsset",
            "addScriptAssets",
            "removeScriptAsset",
            "saveScriptScene",
            "updateProjectAccess",
        ] {
            assert!(readers.for_action(action).is_none(), "{action}");
        }
        drop(reference);
        drop(catalog);
        let local = Readers::open(&Store::open(":memory:").unwrap()).unwrap();
        assert!(local.for_action("referenceRead").is_none());
        assert!(local.for_action("scriptAssets").is_none());
        assert!(local.for_action("scriptScene").is_none());
    }

    #[tokio::test]
    async fn only_rejections_before_dispatch_can_be_retried_automatically() {
        let rejected = not_admitted();
        assert_eq!(rejected.status(), StatusCode::SERVICE_UNAVAILABLE);
        assert_eq!(rejected.headers()["plotema-admission"], "rejected");
        assert_eq!(rejected.headers()[header::RETRY_AFTER], "1");
        let body = axum::body::to_bytes(rejected.into_body(), 1024)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap()["code"],
            "storage"
        );
        for other in [
            internal(),
            unauthorized(),
            error(StatusCode::SERVICE_UNAVAILABLE, "storage", "unavailable"),
        ] {
            assert!(!other.headers().contains_key("plotema-admission"));
        }
    }

    fn single(deadline: Duration) -> CallSlots {
        CallSlots::new(1, 1, deadline, None)
    }

    #[tokio::test]
    async fn admission_metrics_report_depth_and_outcome_without_blocking_on_a_full_log() {
        let (send, log) = mpsc::sync_channel(3);
        let slots = CallSlots::new(1, 1, Duration::from_millis(30), Some(send));
        let permit = slots.enter().await.unwrap();
        let next = slots.enter();
        tokio::pin!(next);
        tokio::select! {
            biased;
            _ = &mut next => panic!("busy"),
            _ = std::future::ready(()) => {}
        }
        assert!(slots.enter().await.is_none());
        drop(permit);
        drop(next.await.unwrap());
        let busy = slots.enter().await.unwrap();
        for pair in [(0, "immediate"), (1, "full"), (1, "admitted")] {
            let row = log.try_recv().unwrap();
            assert_eq!((row.depth, row.outcome), pair);
        }
        assert!(log.try_recv().is_err());
        assert!(slots.enter().await.is_none());
        let row = log.try_recv().unwrap();
        assert_eq!((row.depth, row.outcome), (1, "timeout"));
        assert!(row.elapsed >= slots.deadline);
        drop(busy);
    }

    #[tokio::test]
    async fn a_waiting_request_gets_the_released_slot_and_overflow_is_refused() {
        let slots = single(Duration::from_secs(5));
        let first = slots.enter().await.unwrap();
        let next = slots.enter();
        tokio::pin!(next);
        tokio::select! {
            biased;
            _ = &mut next => panic!("must wait for the active request"),
            _ = std::future::ready(()) => {}
        }
        assert_eq!(slots.waiting.available_permits(), 0);
        assert!(slots.enter().await.is_none());
        drop(first);
        let second = next.await.unwrap();
        assert_eq!(slots.waiting.available_permits(), 1);
        assert_eq!(slots.active.available_permits(), 0);
        drop(second);
        assert_eq!(slots.active.available_permits(), 1);
    }

    #[tokio::test]
    async fn cancellation_and_timeout_release_queue_capacity_without_stealing_the_active_slot() {
        let slots = single(Duration::from_millis(15));
        let busy = slots.enter().await.unwrap();
        tokio::select! {
            biased;
            _ = slots.enter() => panic!("busy"),
            _ = std::future::ready(()) => {}
        }
        assert_eq!(slots.waiting.available_permits(), 1);
        assert!(slots.enter().await.is_none());
        assert_eq!(slots.waiting.available_permits(), 1);
        assert_eq!(slots.active.available_permits(), 0);
        drop(busy);
        assert!(slots.enter().await.is_some());
    }
}
