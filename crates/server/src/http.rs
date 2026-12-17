use std::{
    sync::{Arc, Mutex},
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

// Wait for a bounded time before extracting JSON. Pending requests do not
// hold parsed projects or blocking threads. Semaphore admission is FIFO.
struct CallSlots {
    active: Arc<Semaphore>,
    waiting: Semaphore,
    deadline: Duration,
}

impl CallSlots {
    async fn enter(&self) -> Option<OwnedSemaphorePermit> {
        if let Ok(slot) = self.active.clone().try_acquire_owned() {
            return Some(slot);
        }
        let _waiting = self.waiting.try_acquire().ok()?;
        timeout(self.deadline, self.active.clone().acquire_owned())
            .await
            .ok()?
            .ok()
    }
}

type CallSlot = Extension<Arc<OwnedSemaphorePermit>>;

struct Workspace {
    origin: String,
    cookie: Cookie,
    credentials: Credentials,
    directory: Option<Vec<Account>>,
    source_available: bool,
    sessions: Mutex<Sessions>,
    login_slots: Arc<Semaphore>,
    call_slots: CallSlots,
    store: Mutex<Store>,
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
        call_slots: CallSlots {
            active: Arc::new(Semaphore::new(8)),
            waiting: Semaphore::new(24),
            deadline: Duration::from_secs(2),
        },
        store: Mutex::new(store),
    });

    let mut routes = Router::new()
        .route(
            "/api/call",
            post(call).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route(
            "/api/test-import",
            post(import_suite).layer(DefaultBodyLimit::max(33 * 1024 * 1024)),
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
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "storage",
            "Workspace busy. Retry shortly",
        );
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
        let mut store = app.store.lock().unwrap();
        // Check the token again after reading the body and waiting for the store.
        let Some(actor) = app.actor(&headers) else {
            return unauthorized();
        };
        if !actor.matches(command.username.as_str()) {
            return unauthorized();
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
                "conflict" | "bookmarkConflict" | "alternateConflict" => StatusCode::CONFLICT,
                "not_found" => StatusCode::NOT_FOUND,
                "invalid" | "spGlyphs" | "spTooLarge" | "alternateLimit" => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            error(status, err.code(), &err.to_string())
        }
    }
}

#[cfg(test)]
mod capacity {
    use super::*;

    fn single(deadline: Duration) -> CallSlots {
        CallSlots {
            active: Arc::new(Semaphore::new(1)),
            waiting: Semaphore::new(1),
            deadline,
        }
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
