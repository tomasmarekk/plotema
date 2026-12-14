use std::{
    fs,
    path::Path,
    sync::LazyLock,
    time::{Duration, Instant},
};

use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header},
    response::Response,
};
use plotema_core::Store;
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::{
    auth,
    config::{Config, validate_origin},
    http,
};

const PASSWORD: &str = "Only a test password";
const HOST: &str = "studio.example.org";
const ORIGIN: &str = "https://studio.example.org";
static HASH: LazyLock<String> = LazyLock::new(|| auth::hash_password(PASSWORD).unwrap());

fn app(directory: &Path) -> Router {
    let database = directory.join("scripts.sqlite3");
    let store = Store::open(&database).unwrap();
    let dist = directory.join("dist");
    fs::create_dir_all(&dist).unwrap();
    fs::write(dist.join("index.html"), "Plotema").unwrap();
    let source = directory.join("source.tar.gz");
    fs::write(&source, "example source archive").unwrap();
    let config = Config {
        bind: "127.0.0.1:8787".parse().unwrap(),
        origin: ORIGIN.to_owned(),
        database,
        dist,
        source: Some(source),
        password_hash: HASH.clone(),
    };
    http::router(config, store)
}

fn get(path: &str, cookie: &str) -> Request<Body> {
    Request::get(path)
        .header(header::HOST, HOST)
        .header(header::COOKIE, cookie)
        .body(Body::empty())
        .unwrap()
}

fn post(path: &str, cookie: &str, body: Value) -> Request<Body> {
    Request::post(path)
        .header(header::HOST, HOST)
        .header(header::ORIGIN, ORIGIN)
        .header(header::COOKIE, cookie)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap()
}

async fn send(app: &Router, request: Request<Body>, status: StatusCode) -> Response {
    let response = app.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), status);
    response
}

async fn read(response: Response) -> Value {
    let bytes = to_bytes(response.into_body(), 65536).await.unwrap();
    serde_json::from_slice(&bytes).unwrap()
}

#[test]
fn origin_and_password_configuration_fail_closed() {
    let local = "127.0.0.1:8787".parse().unwrap();
    let network = "0.0.0.0:8787".parse().unwrap();
    assert_eq!(
        validate_origin(local, None).unwrap(),
        "http://127.0.0.1:8787"
    );
    assert_eq!(
        validate_origin("[::1]:80".parse().unwrap(), None).unwrap(),
        "http://[::1]"
    );
    assert!(validate_origin(network, None).is_err());
    for bad in [
        "http://studio.example.org",
        "http://127.0.0.1:8787",
        "https://example.org/path",
        "https://user@example.org",
        "https://example.org?x",
        "https://example.org:65536",
        "https://example.org:bad",
        "null",
    ] {
        assert!(validate_origin(network, Some(bad.into())).is_err());
    }
    assert_eq!(
        validate_origin(network, Some(format!("{ORIGIN}:443/"))).unwrap(),
        ORIGIN
    );
    assert!(auth::hash_password("weak").is_err());
    assert!(auth::check_hash(PASSWORD).is_err());
    auth::check_hash(&HASH).unwrap();
}

#[test]
fn throttle_recovers_and_tokens_expire() {
    let now = Instant::now();
    let mut sessions = auth::Sessions::default();
    for _ in 0..10 {
        assert!(sessions.reserve_login(now));
    }
    assert!(!sessions.reserve_login(now));
    assert!(sessions.reserve_login(now + Duration::from_secs(60)));
    let token = sessions.issue(now).unwrap();
    assert!(sessions.valid(&token, now));
    assert!(!sessions.valid(&token, now + auth::LIFETIME));
}

#[tokio::test]
async fn static_assets_and_source_are_public_but_workspace_is_private() {
    let tmp = tempfile::tempdir().unwrap();
    let app = app(tmp.path());
    let index = send(&app, get("/", ""), StatusCode::OK).await;
    assert!(
        index.headers()[header::CONTENT_SECURITY_POLICY]
            .to_str()
            .unwrap()
            .contains("frame-ancestors 'none'")
    );
    let source = send(&app, get("/source", ""), StatusCode::OK).await;
    assert_eq!(
        source.headers()[header::CONTENT_DISPOSITION],
        "attachment; filename=plotema-source.tar.gz"
    );
    send(&app, get("/scripts.sqlite3", ""), StatusCode::NOT_FOUND).await;
    let status = send(&app, get("/api/session", ""), StatusCode::OK).await;
    assert_eq!(status.headers()[header::CACHE_CONTROL], "no-store");
    assert_eq!(
        read(status).await,
        json!({"authenticated":false,"sourceAvailable":true})
    );
    send(
        &app,
        post("/api/call", "", json!({})),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    send(
        &app,
        post("/api/login", "", json!({"password":"x".repeat(8192)})),
        StatusCode::PAYLOAD_TOO_LARGE,
    )
    .await;
    send(
        &app,
        post("/api/login", "", json!({"password":"wrong"})),
        StatusCode::UNAUTHORIZED,
    )
    .await;
}

#[tokio::test]
async fn reject_missing_null_and_cross_origin_posts_and_wrong_host() {
    let tmp = tempfile::tempdir().unwrap();
    let app = app(tmp.path());
    for path in ["/api/login", "/api/call", "/api/logout"] {
        for origin in [
            None,
            Some("null"),
            Some("https://studio.example.org.attacker.invalid"),
        ] {
            let mut request = post(path, "", json!({}));
            request.headers_mut().remove(header::ORIGIN);
            if let Some(value) = origin {
                request
                    .headers_mut()
                    .insert(header::ORIGIN, value.parse().unwrap());
            }
            send(&app, request, StatusCode::FORBIDDEN).await;
        }
    }
    let mut request = get("/api/session", "");
    request
        .headers_mut()
        .insert(header::HOST, "other.invalid".parse().unwrap());
    send(&app, request, StatusCode::FORBIDDEN).await;
}

#[tokio::test]
async fn sign_in_save_conflict_and_revoke() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = app(tmp.path());
    let login = post("/api/login", "", json!({"password":PASSWORD}));
    let response = send(&workspace, login, StatusCode::OK).await;
    let setting = response.headers()[header::SET_COOKIE].to_str().unwrap();
    assert!(setting.starts_with("__Host-plotema="));
    for flag in ["HttpOnly", "Secure", "SameSite=Strict", "Path=/"] {
        assert!(setting.contains(flag));
    }
    let cookie = setting.split(';').next().unwrap();
    let status = send(&workspace, get("/api/session", cookie), StatusCode::OK).await;
    assert_eq!(read(status).await["authenticated"], true);
    let save = || {
        post(
            "/api/call",
            cookie,
            json!({"action":"save", "payload":{"project":{
                "id":"a","title":"Sky","revision":0,"updatedAt":0,"characters":[],"scenes":[{
                    "id":"s1","title":"Intro","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]
                }]
            }}}),
        )
    };
    let saved = send(&workspace, save(), StatusCode::OK).await;
    assert_eq!(read(saved).await["revision"], 1);
    let stale = send(&workspace, save(), StatusCode::CONFLICT).await;
    assert_eq!(read(stale).await["code"], "conflict");
    let list = || post("/api/call", cookie, json!({"action":"list","payload":{}}));
    send(&app(tmp.path()), list(), StatusCode::UNAUTHORIZED).await;
    let signed_out = send(
        &workspace,
        post("/api/logout", cookie, json!({})),
        StatusCode::OK,
    )
    .await;
    assert!(
        signed_out.headers()[header::SET_COOKIE]
            .to_str()
            .unwrap()
            .contains("Max-Age=0")
    );
    send(&workspace, list(), StatusCode::UNAUTHORIZED).await;
    drop(workspace);
    let mut store = Store::open(tmp.path().join("scripts.sqlite3")).unwrap();
    assert_eq!(store.call("list", json!({})).unwrap()[0]["title"], "Sky");
}
