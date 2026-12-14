use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};
use std::sync::{Arc, Barrier};

fn project(id: &str) -> Value {
    json!({"id":id,"revision":0,"updatedAt":0,"title":"Waves","characters":[],
        "scenes":[{"id":"s","title":"A shift","heading":"","synopsis":"","notes":"",
        "status":"draft","blocks":[{"id":"line","kind":"dialogue","text":"Wait.","speaker":""}],"choices":[]}]})
}

fn setup(db: &mut Store) {
    for id in ["p", "other"] {
        db.call("save", json!({"project":project(id)})).unwrap();
    }
}

fn directory() -> [Account; 4] {
    [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("cowriter", Role::Editor),
        ("viewer", Role::Reviewer),
    ]
    .map(|(username, role)| Account {
        role,
        username: username.into(),
        display_name: format!("User {username}"),
    })
}

fn id() -> Value {
    json!({"id":"p"})
}
fn settings() -> Value {
    json!({
        "locale":"pt-BR","speaker":"","query":"harbour","status":"missing","voice":"",
        "columns":[{"id":"text","pinned":false,"width":720},{"id":"id","pinned":true,"width":96}],
        "sorts":[{"column":"speaker","direction":"ascending"},{"column":"id","direction":"descending"}],
        "groups":[{"rules":[{"column":"speaker","op":"empty","value":""},
                            {"column":"text","op":"contains","value":"Wait"}]},
                  {"rules":[{"column":"field/count","op":"gte","value":"5"}]}],
        "since":1
    })
}
fn save(key: &str, shared: bool, version: i64) -> Value {
    json!({"id":"p","viewId":key,"name":key,"version":version,"shared":shared,"settings":settings()})
}
fn remove(key: &str, version: i64) -> Value {
    json!({"id":"p","viewId":key,"version":version})
}

#[test]
fn desktop_views_survive_reopen_without_becoming_project_history_or_export_data() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("view.db");
    let mut db = Store::open(&path).unwrap();
    setup(&mut db);
    let initial = db.call("get", id()).unwrap();
    let rows = db.call("history", id()).unwrap();
    let mut first = save("voice", false, 0);
    first["name"] = json!("  Café cues   ");
    let saved = db.call("viewSave", first.clone()).unwrap();
    assert_eq!(
        saved,
        json!({"viewId":"voice","name":"Café cues","version":1,"shared":false,
        "author":"Desktop","canEdit":true,"settings":settings()})
    );
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(db.call("viewList", id()).unwrap(), json!([saved]));
    assert_eq!(
        db.call("viewList", json!({"id":"other"})).unwrap(),
        json!([])
    );
    let mut duplicate = save("other", true, 0);
    duplicate["name"] = json!("CAFÉ CUES");
    assert_eq!(
        db.call("viewSave", duplicate.clone()).unwrap_err().code(),
        "invalid"
    );
    duplicate["id"] = json!("other");
    db.call("viewSave", duplicate).unwrap();
    first["version"] = json!(1);
    first["shared"] = json!(true);
    first["settings"]["sorts"] = json!([]);
    let updated = db.call("viewSave", first.clone()).unwrap();
    assert_eq!(updated["version"], 2);
    assert_eq!(updated["shared"], true);
    assert_eq!(updated["settings"]["sorts"], json!([]));
    assert_eq!(db.call("viewSave", first).unwrap_err().code(), "conflict");
    assert_eq!(
        db.call("viewDelete", remove("voice", 1))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(db.call("viewList", id()).unwrap(), json!([updated]));
    assert_eq!(db.call("get", id()).unwrap(), initial);
    assert_eq!(db.call("history", id()).unwrap(), rows);
    let exported = db
        .call("export", json!({"project":initial,"format":"json"}))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(exported.as_str().unwrap()).unwrap(),
        initial
    );
    db.call("archive", json!({"id":"p","revision":1})).unwrap();
    assert_eq!(db.call("viewList", id()).unwrap_err().code(), "not_found");
    db.call("unarchive", json!({"id":"p","revision":2}))
        .unwrap();
    assert_eq!(db.call("viewList", id()).unwrap(), json!([updated]));
    assert_eq!(
        db.call("viewDelete", remove("voice", 2)).unwrap(),
        Value::Null
    );
    assert_eq!(db.call("viewList", id()).unwrap(), json!([]));
    assert_eq!(
        db.call("viewSave", save("voice", false, 0))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let mut reused = save("replacement", false, 0);
    reused["name"] = json!("Café cues");
    db.call("viewSave", reused).unwrap();
}

#[test]
fn scope_is_derived_from_authenticated_mode_even_when_the_username_matches() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let users = directory();
    let writer = Some(&users[1]);
    let other = Some(&users[2]);
    db.call("viewSave", save("desktop", false, 0)).unwrap();
    let private = db
        .workspace_call(None, "viewSave", save("shared-password", false, 0))
        .unwrap();
    assert_eq!(private["author"], "Shared workspace");
    assert_eq!(
        db.workspace_call(None, "viewList", id()).unwrap(),
        json!([private])
    );
    assert_eq!(
        db.workspace_call(writer, "viewList", id()).unwrap(),
        json!([])
    );
    let personal = db
        .workspace_call(writer, "viewSave", save("private", false, 0))
        .unwrap();
    let mut public = db
        .workspace_call(writer, "viewSave", save("public", true, 0))
        .unwrap();
    assert_eq!(public["author"], "User writer");
    assert_eq!(
        db.workspace_call(writer, "viewList", id()).unwrap(),
        json!([personal, public])
    );
    public["canEdit"] = json!(false);
    assert_eq!(
        db.workspace_call(other, "viewList", id()).unwrap(),
        json!([public])
    );
    for account in [None, other] {
        assert_eq!(
            db.workspace_call(account, "viewSave", save("public", false, 1))
                .unwrap_err()
                .code(),
            "forbidden"
        );
        assert_eq!(
            db.workspace_call(account, "viewDelete", remove("public", 1))
                .unwrap_err()
                .code(),
            "forbidden"
        );
        for key in ["private", "absent"] {
            assert_eq!(
                db.workspace_call(account, "viewDelete", remove(key, 1))
                    .unwrap_err()
                    .code(),
                "conflict"
            );
        }
    }
    let mut duplicate_name = save("others", false, 0);
    duplicate_name["name"] = json!("public");
    db.workspace_call(other, "viewSave", duplicate_name)
        .unwrap();
    for action in ["lineReport", "viewList", "viewSave", "viewDelete"] {
        assert_eq!(
            db.workspace_call(Some(&users[3]), action, id())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    assert_eq!(
        db.workspace_call(writer, "viewList", id())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.managed_call(
        &users[0],
        &users,
        "updateProjectAccess",
        json!({"id":"p","version":0,"owner":"writer","members":[]}),
    )
    .unwrap();
    assert_eq!(
        db.managed_call(&users[1], &users, "viewList", id())
            .unwrap(),
        json!([public])
    );
    assert_eq!(
        db.managed_call(&users[1], &users, "viewDelete", remove("public", 1))
            .unwrap_err()
            .code(),
        "forbidden"
    );
}

#[test]
fn managed_project_roles_recheck_visibility_and_cannot_override_the_view_author() {
    let mut db = Store::open(":memory:").unwrap();
    let users = directory();
    db.enable_project_access().unwrap();
    db.managed_call(&users[1], &users, "save", json!({"project":project("p")}))
        .unwrap();
    let access = |version, grant| {
        json!({"id":"p","version":version,"owner":"writer","members":[
        {"username":"cowriter","access":grant},{"username":"viewer","access":"reviewer"}]})
    };
    db.managed_call(
        &users[1],
        &users,
        "updateProjectAccess",
        access(1, "editor"),
    )
    .unwrap();
    let mut public = db
        .managed_call(&users[2], &users, "viewSave", save("pickup", true, 0))
        .unwrap();
    db.managed_call(&users[2], &users, "viewSave", save("my-view", false, 0))
        .unwrap();
    assert_eq!(public["author"], "User cowriter");
    public["canEdit"] = json!(false);
    for user in &users[..2] {
        assert_eq!(
            db.managed_call(user, &users, "viewList", id()).unwrap(),
            json!([public])
        );
        assert_eq!(
            db.managed_call(user, &users, "viewDelete", remove("pickup", 1))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.managed_call(
        &users[1],
        &users,
        "updateProjectAccess",
        access(2, "reviewer"),
    )
    .unwrap();
    for user in &users[2..] {
        for (command, payload) in [
            ("viewList", id()),
            ("viewDelete", remove("pickup", 1)),
            ("viewSave", save("pickup", false, 1)),
            (
                "lineReport",
                json!({"project":project("p"),"lineIds":["line"],"columns":["text"]}),
            ),
        ] {
            assert_eq!(
                db.managed_call(user, &users, command, payload)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    db.managed_call(
        &users[1],
        &users,
        "updateProjectAccess",
        access(3, "editor"),
    )
    .unwrap();
    db.managed_call(&users[2], &users, "viewSave", save("pickup", false, 1))
        .unwrap();
    assert_eq!(
        db.managed_call(&users[1], &users, "viewList", id())
            .unwrap(),
        json!([])
    );
}

#[test]
fn limits_apply_to_server_requests_including_nested_settings_and_ownership_fields() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let pinned = |id| json!({"id":id,"width":100,"pinned":true});
    let sort = |id| json!({"column":id,"direction":"ascending"});
    let rule = json!({"column":"id","op":"empty","value":""});
    let group = json!({"rules":[rule]});
    for (pointer, value) in [
        ("/name", json!("")),
        ("/name", json!("A\nB")),
        ("/name", json!("é".repeat(65))),
        ("/version", json!(-1)),
        ("/viewId", json!("bad/id")),
        ("/settings/since", json!(0)),
        ("/settings/since", json!(2)),
        ("/settings/query", json!("a".repeat(257))),
        ("/settings/locale", json!("__")),
        ("/settings/status", json!("approved")),
        ("/settings/voice", json!("done")),
        ("/settings/speaker", json!("bad/id")),
        ("/settings/columns", json!([])),
        ("/settings/columns/0/id", json!("field/")),
        ("/settings/columns/0/id", json!("field/a/b")),
        ("/settings/columns/0/id", json!("id")),
        ("/settings/columns/0/id", json!("hidden")),
        ("/settings/columns/0/width", json!(721)),
        ("/settings/columns/0/width", json!(95)),
        ("/settings/columns/0/width", json!(99.8)),
        ("/settings/columns/0/pinned", json!("no")),
        ("/settings/columns/0", json!(["text", 112, false])),
        (
            "/settings/columns",
            json!([
                pinned("id"),
                pinned("text"),
                pinned("status"),
                pinned("tags")
            ]),
        ),
        (
            "/settings/sorts",
            json!([
                sort("id"),
                sort("text"),
                sort("status"),
                sort("voice"),
                sort("tags")
            ]),
        ),
        ("/settings/sorts/0/direction", json!("descendingly")),
        ("/settings/sorts/0/column", json!("id")),
        ("/settings/groups", json!(vec![group.clone(); 7])),
        ("/settings/groups/0/rules", json!(vec![rule.clone(); 9])),
        ("/settings/groups/0/rules", json!([])),
        ("/settings/groups/0/rules/0/op", json!("unsupported")),
        ("/settings/groups/0/rules/0/value", json!("🟢".repeat(513))),
    ] {
        let mut payload = save("test", false, 0);
        *payload.pointer_mut(pointer).unwrap() = value;
        assert_eq!(
            db.call("viewSave", payload).unwrap_err().code(),
            "invalid",
            "{pointer}"
        );
    }
    for key in ["owner", "author", "canEdit", "username"] {
        let mut payload = save("test", false, 0);
        payload[key] = json!("forged");
        assert_eq!(db.call("viewSave", payload).unwrap_err().code(), "invalid");
    }
    assert_eq!(db.call("viewList", id()).unwrap(), json!([]));
    let mut valid = save("bounded", false, 0);
    valid["name"] = json!("🟢".repeat(64));
    valid["settings"]["query"] = json!("🟡".repeat(256));
    valid["settings"]["groups"] = json!(vec![
        json!({"rules":vec![
        json!({"column":"text","op":"contains","value":"🟡".repeat(512)});8]});
        6
    ]);
    valid["settings"]["sorts"] = json!([sort("id"), sort("text"), sort("status"), sort("voice")]);
    valid["settings"]["columns"] = json!([pinned("id"), pinned("tags"), pinned("status")]);
    let returned = db.call("viewSave", valid.clone()).unwrap();
    assert_eq!(returned["settings"], valid["settings"]);
}

#[test]
fn concurrent_edits_to_one_saved_view_have_exactly_one_winner() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("concurrent.db");
    let mut db = Store::open(&path).unwrap();
    setup(&mut db);
    db.call("viewSave", save("mix", false, 0)).unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let writers = ["Quiet", "Busy"].map(|name| {
        let mut conn = Store::open(&path).unwrap();
        let start = barrier.clone();
        std::thread::spawn(move || {
            let mut payload = save("mix", true, 1);
            payload["name"] = json!(name);
            start.wait();
            conn.call("viewSave", payload)
        })
    });
    let results = writers.map(|w| w.join().unwrap());
    let winner = results.iter().find_map(|r| r.as_ref().ok()).unwrap();
    assert_eq!(winner["version"], 2);
    assert_eq!(
        results
            .iter()
            .find_map(|r| r.as_ref().err())
            .unwrap()
            .code(),
        "conflict"
    );
    assert_eq!(db.call("viewList", id()).unwrap(), json!([winner]));
}
