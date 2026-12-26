mod script_import;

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
    auth::{self, Actor, Credentials},
    config::{Config, credentials, validate_origin},
    http,
};

const PASSWORD: &str = "Only a test password";
const OTHER_PASSWORD: &str = "Separate test password";
const HOST: &str = "studio.example.org";
const ORIGIN: &str = "https://studio.example.org";
static HASH: LazyLock<String> = LazyLock::new(|| auth::hash_password(PASSWORD).unwrap());
static OTHER_HASH: LazyLock<String> =
    LazyLock::new(|| auth::hash_password(OTHER_PASSWORD).unwrap());

fn accounts() -> Value {
    json!([
        {"username":"Writer","displayName":"Vera","role":"editor","passwordHash":*HASH},
        {"username":"reader","displayName":"Zoë","role":"reviewer","passwordHash":*OTHER_HASH},
    ])
}

fn team(directory: &Path) -> Router {
    workspace(
        directory,
        Credentials::accounts(&accounts().to_string()).unwrap(),
    )
    .unwrap()
}

fn managed(directory: &Path) -> Router {
    let mut rows = accounts();
    rows.as_array_mut().unwrap().push(json!({
        "username":"admin","displayName":"Alex","role":"admin","passwordHash":*HASH
    }));
    workspace(directory, Credentials::accounts(&rows.to_string()).unwrap()).unwrap()
}

fn app(directory: &Path) -> Router {
    workspace(directory, Credentials::Shared(HASH.clone())).unwrap()
}

fn workspace(directory: &Path, credentials: Credentials) -> Result<Router, plotema_core::Error> {
    let database = directory.join("scripts.sqlite3");
    let store = Store::open(&database).unwrap();
    let dist = directory.join("dist");
    fs::create_dir_all(&dist).unwrap();
    fs::write(dist.join("index.html"), "Plotema").unwrap();
    let source = directory.join("source.tar.gz");
    fs::write(&source, "example source archive").unwrap();
    let config = Config {
        bind: "127.0.0.1:8787".parse().unwrap(),
        queue_metrics: false,
        origin: ORIGIN.to_owned(),
        database,
        dist,
        source: Some(source),
        credentials,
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

async fn sign_in(
    router: &Router,
    current: &str,
    username: &str,
    password: &str,
) -> (String, Value) {
    let response = send(
        router,
        post(
            "/api/login",
            current,
            json!({"username": username, "password": password}),
        ),
        StatusCode::OK,
    )
    .await;
    let cookie = response.headers()[header::SET_COOKIE]
        .to_str()
        .unwrap()
        .split(';')
        .next()
        .unwrap()
        .to_owned();
    (cookie, read(response).await)
}

fn command(cookie: &str, username: &str, action: &str, payload: Value) -> Request<Body> {
    post(
        "/api/call",
        cookie,
        json!({"username":username, "action":action, "payload":payload}),
    )
}

fn script() -> Value {
    json!({"project":{
        "id":"a","title":"Sky","revision":0,"updatedAt":0,"characters":[],"scenes":[{
            "id":"s1","title":"Intro","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]
        }]
    }})
}

#[test]
fn private_accounts_file_is_mutually_exclusive_with_shared_credentials() {
    let tmp = tempfile::tempdir().unwrap();
    let dist = tmp.path().join("dist");
    fs::create_dir(&dist).unwrap();
    let dist = dist.canonicalize().unwrap();
    let file = tmp.path().join("accounts.json");
    let public = dist.join("accounts.json");
    fs::write(&file, accounts().to_string()).unwrap();
    fs::copy(&file, &public).unwrap();
    let private = || Some(file.clone().into_os_string());
    assert!(matches!(
        credentials(&dist, private(), None, None),
        Ok(Credentials::Named(_))
    ));
    assert!(credentials(&dist, Some(public.into_os_string()), None, None).is_err());
    assert!(credentials(&dist, private(), None, Some(PASSWORD.into())).is_err());
    assert!(credentials(&dist, private(), private(), None).is_err());
    assert!(credentials(&dist, None, None, None).is_err());
    fs::write(&file, &*HASH).unwrap();
    assert!(matches!(
        credentials(&dist, None, private(), None),
        Ok(Credentials::Shared(_))
    ));
    assert!(credentials(&dist, private(), None, None).is_err());
}

#[test]
fn accounts_require_well_formed_unique_identifiers_and_valid_verifiers() {
    for bad in ["", "[]", "{}", "null", "malformed"] {
        assert!(Credentials::accounts(bad).is_err());
    }
    for (field, invalid) in [
        ("username", json!("WRITER")),
        ("username", json!("")),
        ("username", json!("with spaces")),
        ("username", json!("é")),
        ("username", json!("x".repeat(65))),
        ("displayName", json!("")),
        ("displayName", json!(" leading")),
        ("displayName", json!("Zo\në")),
        ("displayName", json!("é".repeat(65))),
        ("role", json!("administrator")),
        ("passwordHash", json!(PASSWORD)),
        ("password", json!(PASSWORD)),
    ] {
        let mut rows = accounts();
        rows[1][field] = invalid;
        assert!(Credentials::accounts(&rows.to_string()).is_err());
    }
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
    let token = sessions.issue(now, Actor::Shared).unwrap();
    assert!(sessions.actor(&token, now).is_some());
    assert!(sessions.actor(&token, now + auth::LIFETIME).is_none());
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
            json!({"action":"save", "payload":script()}),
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

#[tokio::test]
async fn suite_upload_has_its_own_body_limit_and_rechecks_project_access() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (writer, _) = sign_in(&server, "", "Writer", PASSWORD).await;
    let (reader, _) = sign_in(&server, "", "reader", OTHER_PASSWORD).await;
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    send(&server, edit("save", script()), StatusCode::OK).await;
    send(&server,edit("updateProjectAccess",json!({
        "id":"a","version":1,"owner":"Writer","members":[{"username":"reader","access":"reviewer"}]
    })), StatusCode::OK).await;
    let endpoint = "/api/test-import";
    let preview = "storyTestImportPreview";
    let apply = "storyTestImport";
    let request = |cookie: &str, user: &str, action: &str, payload: Value| {
        post(
            endpoint,
            cookie,
            json!({"action":action,"username":user,"payload":payload}),
        )
    };
    let empty = json!({"id":"a","revision":1});
    send(
        &server,
        request("", "Writer", preview, empty.clone()),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    send(
        &server,
        request(&writer, "reader", preview, empty.clone()),
        StatusCode::UNAUTHORIZED,
    )
    .await;
    send(
        &server,
        request(&writer, "Writer", "storyTestList", empty.clone()),
        StatusCode::BAD_REQUEST,
    )
    .await;
    for action in [preview, apply] {
        send(
            &server,
            request(&reader, "reader", action, empty.clone()),
            StatusCode::FORBIDDEN,
        )
        .await;
    }
    let suite = json!({"format":"plotema-tests-1","projectId":"a","revision":1,"tests":[{
        "testId":"one","name":"Waiting","revision":1,"baseline":{
            "route":{"start":"","initial":[],"initialValues":{},"path":[]},
            "frames":[{"sceneId":"s1","menu":0}],"menus":[{"available":[],"blocked":[]}]}
    }]});
    let mut payload =
        json!({"id":"a","revision":1,"text":format!("{}{suite}", "\t".repeat(8*1024*1024))});
    send(
        &server,
        edit(preview, payload.clone()),
        StatusCode::PAYLOAD_TOO_LARGE,
    )
    .await;
    let plan = read(
        send(
            &server,
            request(&writer, "Writer", preview, payload.clone()),
            StatusCode::OK,
        )
        .await,
    )
    .await;
    assert_eq!(plan["rows"][0]["result"]["passed"], true);
    payload["stamp"] = plan["stamp"].clone();
    payload["picks"] = json!(["one"]);
    payload["allowCopy"] = json!(false);
    let done = read(
        send(
            &server,
            request(&writer, "Writer", apply, payload),
            StatusCode::OK,
        )
        .await,
    )
    .await;
    assert_eq!(done["tests"][0]["author"], "Vera");
}

#[tokio::test]
async fn paste_rechecks_access_and_head_over_http() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (writer, _) = sign_in(&server, "", "Writer", PASSWORD).await;
    let (reader, _) = sign_in(&server, "", "reader", OTHER_PASSWORD).await;
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    send(&server, edit("save", script()), StatusCode::OK).await;
    send(&server, edit("updateProjectAccess",json!({
        "id":"a","version":1,"owner":"Writer","members":[{"username":"reader","access":"reviewer"}]
    })), StatusCode::OK).await;
    let request = json!({"id":"a","sceneId":"s1","revision":1,"text":"Fog.","format":"plain","mode":"blocks","position":"append"});
    for action in ["pastePreview", "pasteApply"] {
        let denied = command(&reader, "reader", action, request.clone());
        send(&server, denied, StatusCode::FORBIDDEN).await;
    }
    let preview = send(
        &server,
        edit("pastePreview", request.clone()),
        StatusCode::OK,
    )
    .await;
    assert_eq!(read(preview).await["canApply"], true);
    let saved = send(&server, edit("pasteApply", request.clone()), StatusCode::OK).await;
    assert_eq!(read(saved).await["revision"], 2);
    let stale = send(&server, edit("pasteApply", request), StatusCode::CONFLICT).await;
    assert_eq!(read(stale).await["code"], "conflict");
}

#[tokio::test]
async fn alternate_conflict_and_size_errors_are_distinct_over_http() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (writer, _) = sign_in(&server, "", "Writer", PASSWORD).await;
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    let mut work = script();
    work["project"]["scenes"][0]["blocks"] =
        json!([{"id":"b","speaker":"","kind":"action","text":"Fog."}]);
    send(&server, edit("save", work), StatusCode::OK).await;
    let mut proposal =
        json!({"id":"a","revision":1,"lineId":"b","text":"Rain.","note":"","shared":false});
    let created = send(
        &server,
        edit("alternateSave", proposal.clone()),
        StatusCode::OK,
    )
    .await;
    let created = read(created).await;
    assert_eq!(created["author"]["username"], "Writer");
    let stale = edit(
        "alternateDelete",
        json!({"id":"a","version":2,"altId":created["altId"]}),
    );
    assert_eq!(
        read(send(&server, stale, StatusCode::CONFLICT).await).await["code"],
        "alternateConflict"
    );
    proposal["text"] = json!("x".repeat(65_537));
    let large = edit("alternateSave", proposal);
    assert_eq!(
        read(send(&server, large, StatusCode::BAD_REQUEST).await).await["code"],
        "alternateLimit"
    );
}

#[tokio::test]
async fn bookmark_and_script_conflicts_have_distinct_codes_over_http() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (writer, _) = sign_in(&server, "", "Writer", PASSWORD).await;
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    let save = edit("save", script());
    let mut project = read(send(&server, save, StatusCode::OK).await).await;
    let bookmarks = |version| {
        edit(
            "bookmarkSave",
            json!({"id":"a","revision":1,"version":version,"folders":[],"items":[{
                "id":"b","kind":"scene","targetId":"s1","folderId":"","label":"","note":"Look again"
            }]}),
        )
    };
    send(&server, bookmarks(0), StatusCode::OK).await;
    let stale = send(&server, bookmarks(0), StatusCode::CONFLICT).await;
    assert_eq!(read(stale).await["code"], "bookmarkConflict");
    project["title"] = json!("Second draft");
    let update = edit("save", json!({"project":project}));
    send(&server, update, StatusCode::OK).await;
    let stale = send(&server, bookmarks(1), StatusCode::CONFLICT).await;
    assert_eq!(read(stale).await["code"], "conflict");
    let own = edit("bookmarkList", json!({"id":"a"}));
    let result = read(send(&server, own, StatusCode::OK).await).await;
    assert_eq!(result["revision"], 2);
    assert_eq!(result["items"][0]["note"], "Look again");
    let (admin, _) = sign_in(&server, "", "admin", PASSWORD).await;
    let other = command(&admin, "admin", "bookmarkList", json!({"id":"a"}));
    let result = read(send(&server, other, StatusCode::OK).await).await;
    assert_eq!(result["items"], json!([]));
}

#[tokio::test]
async fn stale_named_tab_cannot_act_on_a_new_shared_password_session() {
    let tmp = tempfile::tempdir().unwrap();
    let server = app(tmp.path());
    let (cookie, _) = sign_in(&server, "", "", PASSWORD).await;
    let stale = command(&cookie, "Writer", "save", script());
    send(&server, stale, StatusCode::UNAUTHORIZED).await;
    let logout = post("/api/logout", &cookie, json!({"username":"Writer"}));
    let response = send(&server, logout, StatusCode::UNAUTHORIZED).await;
    assert!(!response.headers().contains_key(header::SET_COOKIE));
    let list = command(&cookie, "", "list", json!({}));
    assert_eq!(
        read(send(&server, list, StatusCode::OK).await).await,
        json!([])
    );
}

#[tokio::test]
async fn named_login_is_generic_and_only_exposes_the_current_public_identity() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = team(tmp.path());
    let signed_out = json!({"authenticated":false,"named":true,"sourceAvailable":true});
    assert_eq!(
        read(send(&workspace, get("/api/session", ""), StatusCode::OK).await).await,
        signed_out
    );
    for login in [
        json!({"password":PASSWORD}),
        json!({"username":"unknown","password":PASSWORD}),
        json!({"username":"reader","password":PASSWORD}),
        json!({"username":"Writer","password":OTHER_PASSWORD}),
    ] {
        let failed = send(
            &workspace,
            post("/api/login", "", login),
            StatusCode::UNAUTHORIZED,
        )
        .await;
        assert!(!failed.headers().contains_key(header::SET_COOKIE));
        assert_eq!(
            read(failed).await,
            json!({"code":"unauthorized","message":"Sign in to this workspace"})
        );
    }
    let (writer, status) = sign_in(&workspace, "", "writer", PASSWORD).await;
    assert_eq!(
        status,
        json!({"authenticated":true,"named":true,"sourceAvailable":true,
        "user":{"username":"Writer","displayName":"Vera","role":"editor"}})
    );
    let (reader, status) = sign_in(&workspace, &writer, "reader", OTHER_PASSWORD).await;
    assert_ne!(writer, reader);
    assert_eq!(
        status,
        json!({"authenticated":true,"named":true,"sourceAvailable":true,
        "user":{"username":"reader","displayName":"Zoë","role":"reviewer"}})
    );
    assert_eq!(
        read(send(&workspace, get("/api/session", &writer), StatusCode::OK).await).await,
        signed_out
    );
    for expected in [
        json!({}),
        json!({"username":"Writer"}),
        json!({"username":"READER"}),
    ] {
        let mut call = expected.clone();
        call["action"] = json!("list");
        call["payload"] = json!({});
        send(
            &workspace,
            post("/api/call", &reader, call),
            StatusCode::UNAUTHORIZED,
        )
        .await;
        let stale = send(
            &workspace,
            post("/api/logout", &reader, expected),
            StatusCode::UNAUTHORIZED,
        )
        .await;
        assert!(!stale.headers().contains_key(header::SET_COOKIE));
    }
    assert_eq!(
        read(send(&workspace, get("/api/session", &reader), StatusCode::OK).await).await,
        status
    );
    let logout = post("/api/logout", &reader, json!({"username":"reader"}));
    assert_eq!(
        read(send(&workspace, logout, StatusCode::OK).await).await,
        signed_out
    );
    send(
        &workspace,
        command(&reader, "reader", "list", json!({})),
        StatusCode::UNAUTHORIZED,
    )
    .await;
}

#[tokio::test]
async fn reviewers_only_see_current_unarchived_projects_and_cannot_run_other_commands() {
    let tmp = tempfile::tempdir().unwrap();
    let workspace = team(tmp.path());
    let (writer, _) = sign_in(&workspace, "", "Writer", PASSWORD).await;
    let (reader, _) = sign_in(&workspace, "", "reader", OTHER_PASSWORD).await;
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    let review = |action, payload| command(&reader, "reader", action, payload);
    let first = read(send(&workspace, edit("save", script()), StatusCode::OK).await).await;
    let mut latest = first.clone();
    latest["title"] = json!("Revised");
    send(
        &workspace,
        edit("save", json!({"project":latest})),
        StatusCode::OK,
    )
    .await;
    let id = json!({"id":"a"});
    let list = read(
        send(
            &workspace,
            review("list", json!({"archived":false})),
            StatusCode::OK,
        )
        .await,
    )
    .await;
    assert_eq!(list[0]["revision"], 2);
    let current = read(send(&workspace, review("get", id.clone()), StatusCode::OK).await).await;
    assert_eq!(current["title"], "Revised");
    for (action, payload) in [
        ("get", json!({"id":"a","revision":1})),
        ("get", json!({"id":"a","fromRevision":1})),
        ("get", json!(["a", 1, null])),
        ("list", json!({"archived":true})),
        ("list", json!([true])),
    ] {
        send(&workspace, review(action, payload), StatusCode::FORBIDDEN).await;
    }
    for action in [
        "save",
        "history",
        "lineHistory",
        "restoreText",
        "checkpointCreate",
        "archive",
        "unarchive",
        "restore",
        "import",
        "translations",
        "worldCsv",
        "analyze",
        "play",
        "validate",
        "getAsset",
        "putAsset",
        "export",
        "reviewUpdate",
        "futureCommand",
    ] {
        send(
            &workspace,
            review(action, id.clone()),
            StatusCode::FORBIDDEN,
        )
        .await;
    }
    let old = read(
        send(
            &workspace,
            edit("get", json!({"id":"a","revision":1})),
            StatusCode::OK,
        )
        .await,
    )
    .await;
    assert_eq!(old, first);
    send(
        &workspace,
        edit("archive", json!({"id":"a","revision":2})),
        StatusCode::OK,
    )
    .await;
    let remaining = read(send(&workspace, review("list", json!({})), StatusCode::OK).await).await;
    assert_eq!(remaining, json!([]));
    send(&workspace, review("get", id), StatusCode::NOT_FOUND).await;
}

#[tokio::test]
async fn enabling_project_access_is_persistent_and_closes_old_sessions_to_unscoped_calls() {
    let tmp = tempfile::tempdir().unwrap();
    let shared = app(tmp.path());
    let named = team(tmp.path());
    let (writer, _) = sign_in(&named, "", "Writer", PASSWORD).await;
    let (reader, _) = sign_in(&named, "", "reader", OTHER_PASSWORD).await;
    let (legacy, _) = sign_in(&shared, "", "", PASSWORD).await;
    let id = json!({"id":"a"});
    let save = command(&writer, "Writer", "save", script());
    send(&named, save, StatusCode::OK).await;
    for (app, cookie, username) in [(&named, &writer, "Writer"), (&shared, &legacy, "")] {
        let access = command(cookie, username, "projectAccess", id.clone());
        send(app, access, StatusCode::FORBIDDEN).await;
    }

    let server = managed(tmp.path());
    let signed_out = json!({
        "authenticated":false,"named":true,"managed":true,"sourceAvailable":true
    });
    let session = send(&server, get("/api/session", ""), StatusCode::OK).await;
    assert_eq!(read(session).await, signed_out);
    let (admin, signed_in) = sign_in(&server, "", "ADMIN", PASSWORD).await;
    assert_eq!(
        signed_in,
        json!({"authenticated":true,"named":true,"managed":true,"sourceAvailable":true,
            "user":{"username":"admin","displayName":"Alex","role":"admin"}})
    );
    let list = command(&admin, "admin", "list", json!({}));
    let visible = read(send(&server, list, StatusCode::OK).await).await;
    assert_eq!(visible[0]["access"], "owner");
    let access = command(&admin, "admin", "projectAccess", id.clone());
    let state = read(send(&server, access, StatusCode::OK).await).await;
    assert!(state["owner"].is_null());
    assert_eq!(state["members"], json!([]));
    let (new_writer, _) = sign_in(&server, "", "Writer", PASSWORD).await;
    let list = command(&new_writer, "Writer", "list", json!({}));
    assert_eq!(
        read(send(&server, list, StatusCode::OK).await).await,
        json!([])
    );
    let logout = post("/api/logout", &admin, json!({"username":"admin"}));
    assert_eq!(
        read(send(&server, logout, StatusCode::OK).await).await,
        signed_out
    );

    // Simulate an already running process with a pre-conversion session.
    for (app, cookie, username) in [
        (&named, &writer, "Writer"),
        (&named, &reader, "reader"),
        (&shared, &legacy, ""),
    ] {
        let get_project = command(cookie, username, "get", id.clone());
        send(app, get_project, StatusCode::FORBIDDEN).await;
    }
    drop((shared, named, server));
    for credentials in [
        Credentials::Shared(HASH.clone()),
        Credentials::accounts(&accounts().to_string()).unwrap(),
    ] {
        let result = workspace(tmp.path(), credentials);
        assert!(result.err().unwrap().to_string().contains("admin"));
    }
    let reopened = managed(tmp.path());
    let (admin, _) = sign_in(&reopened, "", "admin", PASSWORD).await;
    let get_project = command(&admin, "admin", "openProject", id);
    let loaded = read(send(&reopened, get_project, StatusCode::OK).await).await;
    assert_eq!(loaded["project"]["title"], "Sky");
    assert_eq!(loaded["access"], "owner");
}

#[tokio::test]
async fn catalog_reader_rechecks_the_head_and_membership_after_serving_a_page() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (admin, _) = sign_in(&server, "", "admin", PASSWORD).await;
    let (writer, _) = sign_in(&server, "", "writer", PASSWORD).await;
    let manage = |action, payload| command(&admin, "admin", action, payload);
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    let ok = |request| send(&server, request, StatusCode::OK);
    let mut project = script();
    project["project"]["scenes"][0]["blocks"] = json!([{
        "id":"b1","kind":"action","speaker":"","text":"Wait."
    }]);
    ok(manage("createPagedScript", project)).await;
    let catalog = |revision| edit("scriptAssets", json!({"id":"a","revision":revision}));
    let external = || {
        edit(
            "scriptMediaPage",
            json!({"id":"a","revision":2,"offset":0,"withCues":true}),
        )
    };
    send(&server, catalog(1), StatusCode::FORBIDDEN).await;
    ok(manage(
        "updateProjectAccess",
        json!({
            "id":"a","version":1,"owner":"admin","members":[{"username":"Writer","access":"editor"}]
        }),
    ))
    .await;
    assert_eq!(read(ok(catalog(1)).await).await["total"], 0);
    ok(edit(
        "saveParagraph",
        json!({
            "id":"a","revision":1,"sceneId":"s1","position":0,"lineId":"b1","text":"Hurry."
        }),
    ))
    .await;
    send(&server, catalog(1), StatusCode::CONFLICT).await;
    ok(catalog(2)).await;
    ok(external()).await;
    ok(manage(
        "updateProjectAccess",
        json!({
            "id":"a","version":2,"owner":"admin","members":[]
        }),
    ))
    .await;
    send(&server, catalog(2), StatusCode::FORBIDDEN).await;
    send(&server, external(), StatusCode::FORBIDDEN).await;
}

#[tokio::test]
async fn managed_authorization_uses_the_session_and_rechecks_project_membership_on_every_call() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (admin, _) = sign_in(&server, "", "admin", PASSWORD).await;
    let (writer, _) = sign_in(&server, "", "writer", PASSWORD).await;
    let (reader, _) = sign_in(&server, "", "reader", OTHER_PASSWORD).await;
    let manage = |action, payload| command(&admin, "admin", action, payload);
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    let review = |action, payload| command(&reader, "reader", action, payload);
    let ok = |request| send(&server, request, StatusCode::OK);
    let denied = |request| send(&server, request, StatusCode::FORBIDDEN);
    let id = json!({"id":"a"});
    let project = read(ok(manage("save", script())).await).await;
    let mut second = script();
    second["project"]["id"] = json!("b");
    second["project"]["title"] = json!("Sea");
    ok(edit("save", second)).await;
    let owned = read(ok(edit("projectAccess", json!({"id":"b"}))).await).await;
    assert_eq!(owned["owner"], "Writer");
    assert_eq!(
        owned["accounts"],
        json!([
            {"username":"Writer","displayName":"Vera","role":"editor"},
            {"username":"admin","displayName":"Alex","role":"admin"},
            {"username":"reader","displayName":"Zoë","role":"reviewer"}
        ])
    );
    let private = read(ok(edit("list", json!({}))).await).await;
    assert_eq!(private.as_array().unwrap().len(), 1);
    assert_eq!(private[0]["id"], "b");
    assert_eq!(private[0]["access"], "owner");
    assert_eq!(read(ok(review("list", json!({}))).await).await, json!([]));
    for action in ["get", "openProject", "reviewList", "projectAccess"] {
        denied(review(action, id.clone())).await;
        denied(edit(action, id.clone())).await;
    }
    let forged = json!({
        "username":"Writer","role":"admin","access":"owner","actor":{"username":"admin"},
        "accounts":[{"username":"Writer","displayName":"Vera","role":"admin"}],
        "action":"projectAccess","payload":{"id":"a"}
    });
    denied(post("/api/call", &writer, forged)).await;
    let stale = command(&writer, "admin", "projectAccess", id.clone());
    send(&server, stale, StatusCode::UNAUTHORIZED).await;

    let access = read(ok(manage("projectAccess", id.clone())).await).await;
    let update = json!({
        "id":"a","version":access["version"],"owner":access["owner"],
        "members":[{"username":"Writer","access":"reviewer"},{"username":"reader","access":"reviewer"}]
    });
    denied(edit("updateProjectAccess", update.clone())).await;
    let saved = read(ok(manage("updateProjectAccess", update.clone())).await).await;
    let conflict = manage("updateProjectAccess", update.clone());
    send(&server, conflict, StatusCode::CONFLICT).await;
    for request in [
        edit("openProject", id.clone()),
        review("openProject", id.clone()),
    ] {
        assert_eq!(read(ok(request).await).await["access"], "reviewer");
    }
    denied(edit("save", json!({"project":project}))).await;
    denied(edit("projectAccess", id.clone())).await;
    for action in ["history", "lineHistory", "restoreText", "checkpointCreate"] {
        denied(edit(action, id.clone())).await;
        denied(review(action, id.clone())).await;
    }
    denied(review("updateProjectAccess", update.clone())).await;
    ok(review(
        "reviewCreate",
        json!({
            "id":"a","requestId":"721876b6-56ba-4753-9af0-42ddf4a8cc12",
            "anchor":{"kind":"scene","revision":1,"sceneId":"s1","targetId":"s1"},
            "body":"Check timing","priority":"normal","author":"Alex","authorId":"admin"
        }),
    ))
    .await;
    let reviews = read(ok(edit("reviewList", id.clone())).await).await;
    assert_eq!(reviews["access"], "reviewer");
    let event = &reviews["threads"][0]["events"][0];
    assert_eq!(event["author"], "Zoë");
    assert_eq!(event["authorId"], "reader");

    let change = json!({
        "id":"a","version":saved["version"],"owner":saved["owner"],
        "members":[{"username":"Writer","access":"editor"}]
    });
    ok(manage("updateProjectAccess", change)).await;
    denied(review("reviewList", id.clone())).await;
    denied(review("get", id.clone())).await;
    assert_eq!(
        read(ok(edit("openProject", id.clone())).await).await["access"],
        "editor"
    );
    denied(edit("archive", json!({"id":"a","revision":1}))).await;
    ok(edit("history", id.clone())).await;
    ok(edit(
        "checkpointCreate",
        json!({
            "id":"a","revision":1,"name":"First assembly","note":"","color":"blue"
        }),
    ))
    .await;
    denied(edit("projectAccess", id)).await;
    ok(edit("save", json!({"project":project}))).await;
}

#[tokio::test]
async fn history_uses_verified_sessions_for_edits_restores_and_checkpoint_signatures() {
    let tmp = tempfile::tempdir().unwrap();
    let shared = app(tmp.path());
    let named = team(tmp.path());
    let (legacy, _) = sign_in(&shared, "", "", PASSWORD).await;
    let (writer, _) = sign_in(&named, "", "writer", PASSWORD).await;
    let shared_call = |action, payload| command(&legacy, "", action, payload);
    let edit = |action, payload| command(&writer, "Writer", action, payload);
    let mut payload = script();
    payload["project"]["scenes"][0]["blocks"] = json!([
        {"id":"line","kind":"action","text":"The ship docks.","speaker":""}
    ]);
    let spoof = json!({"kind":"account","username":"admin","displayName":"Impostor"});
    payload["author"] = spoof.clone();
    payload["operation"] = json!("restore");
    let first = read(send(&shared, shared_call("save", payload), StatusCode::OK).await).await;
    let mut second = first.clone();
    second["scenes"][0]["blocks"][0]["text"] = json!("The ship sails.");
    let update = edit(
        "save",
        json!({"project":second,"author":spoof,"sourceRevision":1}),
    );
    send(&named, update, StatusCode::OK).await;
    let checkpoint =
        json!({"id":"a","revision":1,"name":"First","note":"Team review","color":"rose"});
    let mut forged = checkpoint.clone();
    forged["author"] = spoof;
    send(
        &named,
        edit("checkpointCreate", forged),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let mark = read(
        send(
            &named,
            edit("checkpointCreate", checkpoint.clone()),
            StatusCode::OK,
        )
        .await,
    )
    .await;
    let author = json!({"kind":"account","username":"Writer","displayName":"Vera"});
    assert_eq!(mark["operation"], "create");
    assert_eq!(mark["author"], json!({"kind":"shared"}));
    assert_eq!(mark["checkpoint"]["author"], author);
    send(
        &shared,
        shared_call("checkpointCreate", checkpoint.clone()),
        StatusCode::CONFLICT,
    )
    .await;
    let lookup = json!({"id":"a","lineId":"line","revision":2});
    for (app, request) in [
        (&shared, shared_call("lineHistory", lookup.clone())),
        (&named, edit("lineHistory", lookup.clone())),
    ] {
        let response = read(send(app, request, StatusCode::OK).await).await;
        assert_eq!(response["entries"][0]["line"]["text"], "The ship sails.");
    }

    // Attributing an edit to a workspace account must never grant it ownership
    // when an administrator later enables per-project access.
    let managed = managed(tmp.path());
    let (admin, _) = sign_in(&managed, "", "admin", PASSWORD).await;
    let (writer, _) = sign_in(&managed, "", "Writer", PASSWORD).await;
    let manage = |action, payload| command(&admin, "admin", action, payload);
    let limited = |action, payload| command(&writer, "Writer", action, payload);
    let id = json!({"id":"a"});
    let restore = json!({"id":"a","revision":2,"fromRevision":1,"lineId":"line"});
    for (action, payload) in [
        ("history", id.clone()),
        ("lineHistory", lookup.clone()),
        ("restoreText", restore.clone()),
        ("checkpointCreate", checkpoint),
    ] {
        send(&managed, limited(action, payload), StatusCode::FORBIDDEN).await;
    }
    let ok = |request| send(&managed, request, StatusCode::OK);
    let restored = read(ok(manage("restoreText", restore.clone())).await).await;
    assert_eq!(restored["scenes"], first["scenes"]);
    assert_eq!(restored["revision"], 3);
    send(
        &managed,
        manage("restoreText", restore),
        StatusCode::CONFLICT,
    )
    .await;
    let mut lookup = lookup;
    lookup["revision"] = json!(3);
    let events = read(ok(manage("lineHistory", lookup)).await).await;
    assert_eq!(events["entries"][0]["revision"], 3);
    let mark2 = read(
        ok(manage(
            "checkpointCreate",
            json!({
                "id":"a","revision":2,"name":"Departure","note":"","color":"gold"
            }),
        ))
        .await,
    )
    .await;
    let rows = read(ok(manage("history", id.clone())).await).await;
    let administrator = json!({"kind":"account","username":"admin","displayName":"Alex"});
    assert_eq!(rows.as_array().unwrap().len(), 3);
    assert_eq!(rows[0]["author"], administrator);
    assert_eq!(rows[0]["operation"], "restoreText");
    assert_eq!(rows[0]["sourceRevision"], 1);
    assert_eq!(rows[1], mark2);
    assert_eq!(rows[1]["author"], author);
    assert_eq!(rows[1]["operation"], "save");
    assert!(rows[1].get("sourceRevision").is_none());
    assert_eq!(rows[1]["checkpoint"]["author"], administrator);
    assert_eq!(rows[2], mark);
    ok(manage("archive", json!({"id":"a","revision":3}))).await;
    ok(manage("history", id.clone())).await;
    for action in ["lineHistory", "checkpointCreate", "restoreText"] {
        send(&managed, manage(action, id.clone()), StatusCode::FORBIDDEN).await;
    }
}

#[tokio::test]
async fn review_events_use_the_signed_in_actor_or_an_unverified_shared_name() {
    for named in [true, false] {
        let tmp = tempfile::tempdir().unwrap();
        let workspace = if named {
            team(tmp.path())
        } else {
            app(tmp.path())
        };
        let (writer, _) = sign_in(&workspace, "", "Writer", PASSWORD).await;
        let (reader, _) = if named {
            sign_in(&workspace, "", "reader", OTHER_PASSWORD).await
        } else {
            (writer.clone(), Value::Null)
        };
        let request = |editor: bool, action: &str, payload: Value| {
            if !named {
                return post(
                    "/api/call",
                    &writer,
                    json!({"action":action,"payload":payload}),
                );
            }
            if editor {
                command(&writer, "Writer", action, payload)
            } else {
                command(&reader, "reader", action, payload)
            }
        };
        let create = json!({
            "id":"a","requestId":"721876b6-56ba-4753-9af0-42ddf4a8cc12",
            "anchor":{"kind":"scene","revision":1,"sceneId":"s1","targetId":"s1"},
            "body":"Check timing","priority":"normal","author":"Guest","authorId":"forged"
        });
        let reply = json!({
            "id":"a","requestId":"621876b6-56ba-4753-9af0-42ddf4a8cc12",
            "body":"Checked","threadId":1,"author":"Guest","authorId":"forged"
        });
        let resolve = json!({
            "id":"a","requestId":"521876b6-56ba-4753-9af0-42ddf4a8cc12",
            "action":"resolve","version":2,"threadId":1,"author":"Guest","authorId":"forged"
        });
        let ok = |request| send(&workspace, request, StatusCode::OK);
        ok(request(true, "save", script())).await;
        if named {
            send(
                &workspace,
                command(&writer, "reader", "reviewCreate", create.clone()),
                StatusCode::UNAUTHORIZED,
            )
            .await;
        }
        ok(request(false, "reviewCreate", create)).await;
        ok(request(false, "reviewReply", reply)).await;
        if named {
            send(
                &workspace,
                request(false, "reviewUpdate", resolve.clone()),
                StatusCode::FORBIDDEN,
            )
            .await;
            send(
                &workspace,
                request(false, "reviewReply", resolve.clone()),
                StatusCode::BAD_REQUEST,
            )
            .await;
        }
        ok(request(true, "reviewUpdate", resolve)).await;
        let list = || request(false, "reviewList", json!({"id":"a"}));
        let state = read(ok(list()).await).await;
        assert_eq!(state["version"], 3);
        assert_eq!(state["revision"], 1);
        assert_eq!(state["threads"][0]["resolved"], true);
        let events = state["threads"][0]["events"].as_array().unwrap();
        assert_eq!(events.len(), 3);
        for (index, event) in events.iter().enumerate() {
            if named {
                assert_eq!(event["author"], if index == 2 { "Vera" } else { "Zoë" });
                assert_eq!(
                    event["authorId"],
                    if index == 2 { "Writer" } else { "reader" }
                );
            } else {
                assert_eq!(event["author"], "Guest");
                assert!(event.get("authorId").is_none());
            }
        }
        ok(request(true, "archive", json!({"id":"a","revision":1}))).await;
        send(&workspace, list(), StatusCode::NOT_FOUND).await;
    }
}

#[tokio::test]
async fn activity_is_opt_in_scoped_to_editors_and_never_saves_a_revision() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (admin, _) = sign_in(&server, "", "admin", PASSWORD).await;
    let (writer, _) = sign_in(&server, "", "writer", PASSWORD).await;
    let (reader, _) = sign_in(&server, "", "reader", OTHER_PASSWORD).await;
    let manage = |action, payload| command(&admin, "admin", action, payload);
    let edit = |payload| command(&writer, "Writer", "sceneActivity", payload);
    let ok = |req| send(&server, req, StatusCode::OK);
    let denied = |req| send(&server, req, StatusCode::FORBIDDEN);
    let id = json!({"id":"a"});
    let original = read(ok(manage("save", script())).await).await;
    let other = command(
        &writer,
        "Writer",
        "save",
        json!({"project":{
            "id":"b","title":"Sea","revision":0,"updatedAt":0,"characters":[],"scenes":[{
                "id":"s1","title":"Intro","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]
            }]
        }}),
    );
    ok(other).await;
    denied(edit(id.clone())).await;
    let mut access = read(ok(manage("projectAccess", id.clone())).await).await;
    let grant = |version: &Value, level: &str| {
        manage(
            "updateProjectAccess",
            json!({
                "id":"a","version":version,"owner":"admin",
                "members":[{"username":"Writer","access":level},{"username":"reader","access":"reviewer"}]
            }),
        )
    };
    access = read(ok(grant(&access["version"], "editor")).await).await;
    denied(command(&reader, "reader", "sceneActivity", id.clone())).await;
    let empty = json!({"revision":1,"people":[]});
    assert_eq!(read(ok(edit(id.clone())).await).await, empty);
    let look = || manage("sceneActivity", id.clone());
    assert_eq!(read(ok(look()).await).await, empty);
    let share = |sequence, scene: Value| {
        edit(json!({"id":"a","update":{"sequence":sequence,"tab":"window","scene":scene}}))
    };
    assert_eq!(read(ok(share(1, json!("s1"))).await).await, empty);
    assert_eq!(
        read(ok(look()).await).await,
        json!({"revision":1,"people":[
            {"username":"Writer","displayName":"Vera","sceneId":"s1"}
        ]})
    );
    assert_eq!(
        read(ok(manage("sceneActivity", json!({"id":"b"}))).await).await,
        empty
    );
    ok(share(2, Value::Null)).await;
    assert_eq!(read(ok(look()).await).await, empty);
    let cursor = json!({"revision":1,"line":"l1","offset":0});
    ok(edit(
        json!({"id":"a","update":{"tab":"window","sequence":3,"scene":"s1","cursor":cursor}}),
    ))
    .await;
    let same = |sequence| {
        manage(
            "sceneActivity",
            json!({"id":"a","update":{
                "tab":"admin-tab","sequence":sequence,"scene":"s1"
            }}),
        )
    };
    assert!(
        read(ok(look()).await).await["people"][0]
            .get("cursor")
            .is_none()
    );
    assert_eq!(read(ok(same(1)).await).await["people"][0]["cursor"], cursor);
    ok(grant(&access["version"], "reviewer")).await;
    assert_eq!(read(ok(same(2)).await).await, empty);
    denied(edit(id.clone())).await;
    assert_eq!(read(ok(look()).await).await, empty);
    assert_eq!(read(ok(manage("get", id)).await).await, original);
}

#[tokio::test]
async fn writing_together_rejects_stale_offers_and_invalidates_the_room_on_membership_change() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (admin, _) = sign_in(&server, "", "admin", PASSWORD).await;
    let (writer, _) = sign_in(&server, "", "writer", PASSWORD).await;
    let (reader, _) = sign_in(&server, "", "reader", OTHER_PASSWORD).await;
    let manage = |action, payload| command(&admin, "admin", action, payload);
    let ok = |req| send(&server, req, StatusCode::OK);
    let mut project = script();
    project["project"]["scenes"][0]["blocks"] = json!([
        {"id":"lamp","text":"A lantern.","speaker":"","kind":"action"},
        {"id":"pier","text":"On the pier.","speaker":"","kind":"action"}
    ]);
    let saved = read(ok(manage("save", project)).await).await;
    let req = |cookie: &str, who: &str, tab: &str, line: &str, op: Value| {
        command(
            cookie,
            who,
            "writeTogether",
            json!({"id":"a","revision":1,"sceneId":"s1","lineId":line,"tab":tab,"op":op}),
        )
    };
    let a = |op| req(&admin, "admin", "one", "lamp", op);
    let b = |op| req(&writer, "Writer", "two", "lamp", op);
    let join = json!({"kind":"join","position":0});
    send(&server, b(join.clone()), StatusCode::FORBIDDEN).await;
    let mut access = read(ok(manage("projectAccess", json!({"id":"a"}))).await).await;
    let grant = |version: &Value, level: &str| {
        manage(
            "updateProjectAccess",
            json!({
                "id":"a","version":version,"owner":"admin",
                "members":[{"username":"Writer","access":level},{"username":"reader","access":"reviewer"}]
            }),
        )
    };
    access = read(ok(grant(&access["version"], "editor")).await).await;
    send(
        &server,
        req(&reader, "reader", "x", "lamp", join.clone()),
        StatusCode::FORBIDDEN,
    )
    .await;
    send(
        &server,
        req(&admin, "admin", "x", "missing", join.clone()),
        StatusCode::NOT_FOUND,
    )
    .await;
    send(
        &server,
        a(json!({"kind":"join","position":0,"text":"injected"})),
        StatusCode::BAD_REQUEST,
    )
    .await;
    let initial = read(ok(a(join.clone())).await).await;
    assert_eq!(initial["text"], "A lantern.");
    assert_eq!(initial["version"], 0);
    let room = &initial["room"];
    let update = |version, number, text: &str| json!({"kind":"sync","room":room,"version":version,"edit":{"number":number,"text":text}});
    let poll = |version| json!({"kind":"sync","room":room,"version":version});
    send(&server, b(poll(0)), StatusCode::FORBIDDEN).await;
    let second = read(ok(b(join.clone())).await).await;
    assert_eq!(second["people"], json!({"admin":"Alex","Writer":"Vera"}));
    assert_eq!(second["room"], *room);
    let marker = json!({"kind":"sync","room":room,"version":0,"pointing":true,"offset":4});
    ok(b(marker.clone())).await;
    assert_eq!(read(ok(a(poll(0))).await).await["cursors"], json!({}));
    assert_eq!(
        read(ok(a(marker)).await).await["cursors"],
        json!({"Writer":4})
    );
    let offer = update(0, 1, "A bright lantern.");
    let changed = read(ok(a(offer.clone())).await).await;
    assert_eq!(changed["version"], 1);
    let point = json!({"kind":"sync","room":room,"version":1,"pointing":true});
    assert_eq!(read(ok(a(point)).await).await["cursors"], json!({}));
    assert_eq!(changed["accepted"], 1);
    let stale = read(ok(b(update(0, 1, "A lantern burns."))).await).await;
    assert_eq!(stale["text"], "A bright lantern.");
    assert_eq!(stale["accepted"], 0);
    let merged = read(ok(b(update(1, 2, "A bright lantern burns."))).await).await;
    assert_eq!(merged["version"], 2);
    let missed = read(ok(a(poll(0))).await).await;
    assert_eq!(missed["ranges"], json!([[2, 2, 2, 9], [9, 9, 16, 22]]));
    let retry = read(ok(a(offer.clone())).await).await;
    assert!(retry.get("ranges").is_none());
    assert_eq!(retry["accepted"], 1);
    assert_eq!(retry["version"], 2);
    assert_eq!(retry["text"], "A bright lantern burns.");
    assert!(read(ok(a(poll(2))).await).await.get("text").is_none());
    let other = read(ok(req(&writer, "Writer", "three", "pier", join.clone())).await).await;
    assert_eq!(other["text"], "On the pier.");
    assert_ne!(other["room"], *room);
    send(
        &server,
        b(update(2, 3, &"x".repeat(65537))),
        StatusCode::BAD_REQUEST,
    )
    .await;
    ok(b(update(2, 3, "The bright lantern burns."))).await;
    let retry = read(ok(a(offer)).await).await;
    assert_eq!(retry["ranges"], json!([[0, 1, 0, 3], [16, 16, 18, 24]]));
    assert_eq!(retry["version"], 3);
    assert_eq!(retry["text"], "The bright lantern burns.");
    let leave = json!({"kind":"leave","room":room});
    ok(b(leave)).await;
    send(&server, b(poll(2)), StatusCode::FORBIDDEN).await;
    ok(b(join.clone())).await;
    // Guessing a prior version cannot reveal any pre-join edit positions.
    let late = read(ok(b(poll(0))).await).await;
    assert!(late.get("ranges").is_none());
    assert_eq!(late["text"], "The bright lantern burns.");
    access = read(ok(grant(&access["version"], "reviewer")).await).await;
    send(&server, b(poll(2)), StatusCode::FORBIDDEN).await;
    ok(grant(&access["version"], "editor")).await;
    send(&server, a(poll(2)), StatusCode::CONFLICT).await;
    let fresh = read(ok(b(join)).await).await;
    assert_eq!(fresh["text"], "A lantern.");
    assert_ne!(fresh["room"], *room);
    assert_eq!(
        read(ok(manage("get", json!({"id":"a"}))).await).await,
        saved
    );
}
