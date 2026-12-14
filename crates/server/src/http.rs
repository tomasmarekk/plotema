use std::{
    sync::{Arc, Mutex},
    time::Instant,
};

use axum::{
    Json, Router,
    extract::{DefaultBodyLimit, Request, State, rejection::JsonRejection},
    http::{HeaderMap, HeaderValue, Method, StatusCode, header},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use plotema_core::Store;
use serde::Deserialize;
use serde_json::{Value, json};
use tokio::{sync::Semaphore, task::spawn_blocking};
use tower_http::services::{ServeDir, ServeFile};

use crate::{
    auth::{self, Cookie, Sessions},
    config::Config,
};

struct Workspace {
    origin: String,
    cookie: Cookie,
    password_hash: String,
    source_available: bool,
    sessions: Mutex<Sessions>,
    login_slots: Arc<Semaphore>,
    call_slots: Semaphore,
    store: Mutex<Store>,
}

type App = Arc<Workspace>;

pub fn router(config: Config, store: Store) -> Router {
    let workspace = Arc::new(Workspace {
        cookie: Cookie {
            secure: config.origin.starts_with("https://"),
        },
        origin: config.origin,
        password_hash: config.password_hash,
        source_available: config.source.is_some(),
        sessions: Mutex::default(),
        login_slots: Arc::new(Semaphore::new(2)),
        call_slots: Semaphore::new(8),
        store: Mutex::new(store),
    });

    let mut routes = Router::new()
        .route(
            "/api/call",
            post(call).layer(DefaultBodyLimit::max(16 * 1024 * 1024)),
        )
        .route_layer(middleware::from_fn_with_state(
            workspace.clone(),
            authenticate,
        ))
        .route("/api/session", get(session))
        .route("/api/login", post(login).layer(DefaultBodyLimit::max(8192)))
        .route("/api/logout", post(logout));
    if let Some(archive) = config.source {
        routes = routes.route_service("/source", ServeFile::new(archive));
    }

    routes
        .fallback_service(ServeDir::new(config.dist))
        .layer(middleware::from_fn_with_state(workspace.clone(), guard))
        .with_state(workspace)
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

async fn authenticate(State(app): State<App>, request: Request, next: Next) -> Response {
    if !app.authenticated(request.headers()) {
        return unauthorized();
    }
    // Bound the number of large project requests waiting for the shared store.
    let Ok(_slot) = app.call_slots.try_acquire() else {
        return error(
            StatusCode::SERVICE_UNAVAILABLE,
            "storage",
            "Workspace busy. Retry shortly",
        );
    };
    next.run(request).await
}

impl Workspace {
    fn authenticated(&self, headers: &HeaderMap) -> bool {
        self.sessions
            .lock()
            .unwrap()
            .valid(self.cookie.read(headers), Instant::now())
    }

    fn status(&self, authenticated: bool) -> Json<Value> {
        Json(json!({ "authenticated": authenticated, "sourceAvailable": self.source_available }))
    }
}

async fn session(State(app): State<App>, headers: HeaderMap) -> Json<Value> {
    app.status(app.authenticated(&headers))
}

#[derive(Deserialize)]
struct Login {
    password: String,
}

async fn login(
    State(app): State<App>,
    headers: HeaderMap,
    input: Result<Json<Login>, JsonRejection>,
) -> Response {
    let Json(Login { password }) = match input {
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
    let hash = app.password_hash.clone();
    let valid = spawn_blocking(move || {
        let _slot = slot;
        auth::verify(&password, &hash)
    })
    .await;
    match valid {
        Err(_) => return internal(),
        Ok(false) => return unauthorized(),
        Ok(true) => (),
    }
    let mut sessions = app.sessions.lock().unwrap();
    let Ok(token) = sessions.issue(Instant::now()) else {
        return internal();
    };
    sessions.revoke(app.cookie.read(&headers));
    (
        [(header::SET_COOKIE, app.cookie.set(&token))],
        app.status(true),
    )
        .into_response()
}

async fn logout(State(app): State<App>, headers: HeaderMap) -> impl IntoResponse {
    app.sessions
        .lock()
        .unwrap()
        .revoke(app.cookie.read(&headers));
    (
        [(header::SET_COOKIE, app.cookie.set(""))],
        app.status(false),
    )
}

#[derive(Deserialize)]
struct Call {
    action: String,
    payload: Value,
}

async fn call(State(app): State<App>, input: Result<Json<Call>, JsonRejection>) -> Response {
    let Json(Call { action, payload }) = match input {
        Ok(body) => body,
        Err(rejection) => return invalid_json(rejection),
    };
    let work = spawn_blocking(move || app.store.lock().unwrap().call(&action, payload)).await;
    match work {
        Ok(Ok(value)) => Json(value).into_response(),
        Ok(Err(err)) => {
            let status = match err.code() {
                "conflict" => StatusCode::CONFLICT,
                "not_found" => StatusCode::NOT_FOUND,
                "invalid" => StatusCode::BAD_REQUEST,
                _ => StatusCode::INTERNAL_SERVER_ERROR,
            };
            error(status, err.code(), &err.to_string())
        }
        Err(_) => internal(),
    }
}
