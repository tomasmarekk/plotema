use super::*;

const FIRST: &str = "ce876b6b-56ba-4753-9af0-42ddf4a8cc12";
const SECOND: &str = "456e52bc-5f92-40ca-b00e-650140f1d275";
const THIRD: &str = "7976ef7d-bff2-4383-a488-c31ce0640d20";
const TEXT: &str = "Přístav už spí.";

#[derive(Clone, Copy)]
struct Upload<'a> {
    cookie: &'a str,
    user: &'a str,
    token: &'a str,
}

impl<'a> Upload<'a> {
    fn new(cookie: &'a str, user: &'a str, token: &'a str) -> Self {
        Self {
            cookie,
            user,
            token,
        }
    }

    fn action(self, action: &str) -> Request<Body> {
        let mut req = Request::post("/api/script-import")
            .header(header::HOST, HOST)
            .header(header::ORIGIN, ORIGIN)
            .header(header::COOKIE, self.cookie)
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header("Plotema-Import", self.token)
            .header("Plotema-Action", action);
        if !self.user.is_empty() {
            req = req.header("Plotema-User", self.user);
        }
        req.body(Body::empty()).unwrap()
    }

    fn chunk(self, offset: usize, size: usize, bytes: &[u8]) -> Request<Body> {
        let mut req = self.action("chunk");
        req.headers_mut().insert("plotema-offset", offset.into());
        req.headers_mut().insert("plotema-size", size.into());
        *req.body_mut() = Body::from(bytes.to_vec());
        req
    }

    fn file(self, bytes: &[u8]) -> Request<Body> {
        self.chunk(0, bytes.len(), bytes)
    }

    fn call(self, action: &str, data: Value) -> Request<Body> {
        command(self.cookie, self.user, action, data)
    }
}

fn image() -> Value {
    json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})
}

fn export(with_image: bool) -> Vec<u8> {
    let mut source = Store::open(":memory:").unwrap();
    let mut data = script();
    let project = &mut data["project"];
    project["scenes"][0]["blocks"] =
        json!([{"id":"line","kind":"action","speaker":"","text":TEXT}]);
    project["scenes"][0]["choices"] =
        json!([{"id":"go","label":"Go","condition":"","effect":"","target":"s2"}]);
    project["scenes"].as_array_mut().unwrap().push(json!({
        "id":"s2","title":"Exit","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]
    }));
    if with_image {
        let mut asset = source.call("putAsset", image()).unwrap();
        asset["id"] = json!("cover");
        asset["name"] = json!("Pier.png");
        asset["description"] = json!("");
        project["assets"] = json!([asset]);
    }
    source.call("save", data).unwrap();
    let mut bytes = Vec::new();
    source.export_paged("a", Some(1), &mut bytes).unwrap();
    bytes
}

async fn ok(server: &Router, request: Request<Body>) -> Value {
    read(send(server, request, StatusCode::OK).await).await
}

#[tokio::test]
async fn shared_import_requires_order_and_confirmation_and_never_overwrites_the_source() {
    let tmp = tempfile::tempdir().unwrap();
    let server = app(tmp.path());
    let (cookie, _) = sign_in(&server, "", "", PASSWORD).await;
    let upload = Upload::new(&cookie, "", FIRST);
    let success = |req| ok(&server, req);
    let conflict = |req| send(&server, req, StatusCode::CONFLICT);
    let original = success(upload.call("save", script())).await;
    let before = success(upload.call("list", json!({}))).await;
    let bytes = export(false);
    // Offsets are bytes. Even a UTF-8 code point may span two requests.
    let cut = bytes.windows(2).position(|w| w == "ř".as_bytes()).unwrap() + 1;
    let first = || upload.chunk(0, bytes.len(), &bytes[..cut]);
    assert_eq!(success(first()).await, json!({"offset":cut}));
    conflict(first()).await;
    conflict(upload.chunk(cut + 1, bytes.len(), &bytes[cut + 1..])).await;
    conflict(upload.action("preview")).await;
    assert_eq!(
        success(upload.chunk(cut, bytes.len(), &bytes[cut..])).await,
        json!({"offset":bytes.len()})
    );
    conflict(upload.action("apply")).await;
    let preview = success(upload.action("preview")).await;
    let id = preview["id"].as_str().unwrap();
    assert_eq!(id.len(), 36);
    assert_eq!(
        preview,
        json!({"id":id,"title":"Sky","scenes":2,"lines":1,"choices":1,"assets":0})
    );
    conflict(first()).await;
    assert_eq!(success(upload.call("list", json!({}))).await, before);
    assert_eq!(success(upload.action("apply")).await, json!({"id":id}));
    conflict(upload.action("apply")).await;
    assert_eq!(success(upload.action("receipt")).await, json!({"id":id}));
    success(upload.action("cancel")).await;
    assert_eq!(success(upload.action("receipt")).await, json!({"id":id}));
    conflict(first()).await;
    let projects = success(upload.call("list", json!({}))).await;
    let projects = projects.as_array().unwrap();
    assert_eq!(projects.len(), 2);
    assert!(projects.iter().any(|p| p["id"] == id && p["paged"] == true));
    assert_eq!(
        success(upload.call("get", json!({"id":"a"}))).await,
        original
    );
    // A competing creation between preview and apply must win, even if it
    // used the new identifier that the preview just returned.
    let next = Upload::new(&cookie, "", SECOND);
    success(next.file(&bytes)).await;
    let pending = success(next.action("preview")).await;
    let mut competing = script();
    competing["project"]["id"] = pending["id"].clone();
    let saved = success(next.call("save", competing)).await;
    conflict(next.action("apply")).await;
    assert_eq!(success(next.action("receipt")).await, json!({"id":null}));
    assert_eq!(
        success(next.call("get", json!({"id":pending["id"]}))).await,
        saved
    );

    drop(server);
    let db = Store::open(tmp.path().join("scripts.sqlite3")).unwrap();
    let mut copy = Vec::new();
    assert_eq!(db.export_paged(id, Some(1), &mut copy).unwrap(), 2);
    let saved = String::from_utf8(copy).unwrap();
    assert_eq!(saved.replacen(id, "a", 1).as_bytes(), bytes);
}

#[tokio::test]
async fn invalid_files_cancellation_and_session_limits_never_publish_partial_scripts() {
    let tmp = tempfile::tempdir().unwrap();
    let server = app(tmp.path());
    let (one, _) = sign_in(&server, "", "", PASSWORD).await;
    let (two, _) = sign_in(&server, "", "", PASSWORD).await;
    let (three, _) = sign_in(&server, "", "", PASSWORD).await;
    let a = Upload::new(&one, "", FIRST);
    let b = Upload::new(&two, "", SECOND);
    let c = Upload::new(&three, "", THIRD);
    let success = |req| ok(&server, req);
    let conflict = |req| send(&server, req, StatusCode::CONFLICT);
    let invalid = |req| send(&server, req, StatusCode::BAD_REQUEST);
    let mut bytes = export(false);
    invalid(a.action("chunk")).await;
    invalid(a.action("publish")).await;
    invalid(Upload { token: "bad", ..a }.file(&bytes)).await;
    invalid(a.chunk(0, 0, b"x")).await;
    invalid(a.chunk(0, 1024 * 1024 * 1024 + 64 * 1024 + 1, b"x")).await;
    invalid(a.file(&vec![0; 4 * 1024 * 1024 + 1])).await;
    let limit = a.chunk(0, 1024 * 1024 * 1024 + 64 * 1024, &vec![0; 4 * 1024 * 1024]);
    assert_eq!(success(limit).await["offset"], 4 * 1024 * 1024);
    success(a.action("cancel")).await;
    conflict(a.file(&bytes)).await;
    // The first chunk can arrive after cancel. A fresh upload in this
    // session and even the same ID in a different session still work.
    let delayed = Upload { token: SECOND, ..a };
    success(delayed.action("cancel")).await;
    conflict(delayed.file(&bytes)).await;
    let a = Upload { token: THIRD, ..a };
    success(a.file(&bytes)).await;
    conflict(
        Upload {
            token: "39c1b33c-ec87-47e1-a308-03728dc6bb67",
            ..a
        }
        .file(&bytes),
    )
    .await;
    success(b.file(&bytes)).await;
    conflict(c.file(&bytes)).await;
    success(a.action("preview")).await;
    conflict(Upload { cookie: &two, ..a }.action("apply")).await;
    assert_eq!(success(a.action("cancel")).await, json!({}));
    assert_eq!(success(a.action("cancel")).await, json!({}));
    conflict(a.action("apply")).await;
    bytes.extend_from_slice(b"{");
    success(c.file(&bytes)).await;
    invalid(c.action("preview")).await;
    conflict(c.action("apply")).await;
    success(b.action("preview")).await;
    success(post("/api/logout", &two, json!({}))).await;
    send(&server, b.action("apply"), StatusCode::UNAUTHORIZED).await;
    conflict(Upload { cookie: &one, ..b }.action("apply")).await;
    assert_eq!(success(a.call("list", json!({}))).await, json!([]));
}

#[tokio::test]
async fn managed_import_rechecks_identity_and_media_rights_before_publishing_a_private_copy() {
    let tmp = tempfile::tempdir().unwrap();
    let server = managed(tmp.path());
    let (admin, _) = sign_in(&server, "", "admin", PASSWORD).await;
    let (writer, _) = sign_in(&server, "", "writer", PASSWORD).await;
    let (reader, _) = sign_in(&server, "", "reader", OTHER_PASSWORD).await;
    let owner = Upload::new(&admin, "admin", FIRST);
    let editor = Upload::new(&writer, "Writer", SECOND);
    let reviewer = Upload::new(&reader, "reader", THIRD);
    let success = |req| ok(&server, req);
    let missing = |req| send(&server, req, StatusCode::BAD_REQUEST);
    let bytes = export(true);
    for user in ["", "admin", "writer"] {
        send(
            &server,
            Upload { user, ..editor }.file(&bytes),
            StatusCode::UNAUTHORIZED,
        )
        .await;
    }
    send(&server, reviewer.file(&bytes), StatusCode::FORBIDDEN).await;
    success(editor.file(&bytes)).await;
    let absent = read(missing(editor.action("preview")).await).await;
    assert_eq!(absent["code"], "missing_asset");
    let file = success(owner.call("putAsset", image())).await;
    success(owner.file(&bytes)).await;
    let source = success(owner.action("preview")).await;
    assert_eq!(source["assets"], 1);
    success(owner.action("apply")).await;
    success(editor.file(&bytes)).await;
    assert_eq!(read(missing(editor.action("preview")).await).await, absent);
    let access = |version: u64, members: Value| {
        owner.call(
            "updateProjectAccess",
            json!({
                "id":source["id"],"owner":"admin","version":version,"members":members
            }),
        )
    };
    success(access(1, json!([{"username":"Writer","access":"editor"}]))).await;
    success(editor.file(&bytes)).await;
    let stale = success(editor.action("preview")).await;
    assert_ne!(stale["id"], source["id"]);
    success(access(2, json!([]))).await;
    assert_eq!(read(missing(editor.action("apply")).await).await, absent);
    assert_eq!(success(editor.call("list", json!({}))).await, json!([]));
    send(
        &server,
        editor.call("getAsset", json!({"hash":file["hash"]})),
        StatusCode::NOT_FOUND,
    )
    .await;
    assert_eq!(
        success(owner.call("list", json!({})))
            .await
            .as_array()
            .unwrap()
            .len(),
        1
    );
    success(editor.call("putAsset", image())).await;
    success(editor.file(&bytes)).await;
    let copy = success(editor.action("preview")).await;
    assert_ne!(stale["id"], copy["id"]);
    let published = success(editor.action("apply")).await;
    assert_eq!(published["id"], copy["id"]);
    assert_eq!(success(editor.action("receipt")).await, published);
    assert_eq!(
        success(
            Upload {
                cookie: &admin,
                user: "admin",
                ..editor
            }
            .action("receipt")
        )
        .await,
        json!({"id":null})
    );
    let acl = success(editor.call("projectAccess", published)).await;
    assert_eq!(acl["owner"], "Writer");
    assert_eq!(acl["members"], json!([]));
    assert_eq!(success(reviewer.call("list", json!({}))).await, json!([]));
}
