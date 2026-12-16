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

fn collection_filter() -> Value {
    json!({"mode":"filter","character":"","partner":"","role":"present","location":"","storyline":"","query":"","status":null,"omitted":false})
}

fn collection_project() -> Value {
    let mut p = project("p");
    p["storylines"] = json!([{"id":"storm","title":"The storm","color":"#999999","summary":"","status":"draft","beats":[
        {"id":"turn","sceneId":"a","title":"Tide","description":"","status":"draft"}
    ]}]);
    p["characters"] = json!([{"id":"x","name":"Ina","color":"#555555","description":""},
        {"id":"y","name":"Ari","color":"#666666","description":""}]);
    p["locations"] = json!([{"id":"quay","name":"The quay","description":""}]);
    let line = |id: &str, who: &str, text: &str| json!({"id":id,"kind":"dialogue","text":text,"speaker":who});
    let scene = &p["scenes"][0];
    let mut scenes = vec![scene.clone(); 5];
    for (s, id) in scenes.iter_mut().zip(["a", "b", "c", "d", "e"]) {
        s["id"] = json!(id);
        s["blocks"] = json!([]);
    }
    scenes[0]["blocks"] = json!([line("l", "x", "The TIDE is coming.")]);
    scenes[0]["blocks"][0]["meta"] = json!({"listener":"y"});
    scenes[0]["locationId"] = json!("quay");
    scenes[1]["storylineIds"] = json!(["storm"]);
    scenes[1]["blocks"] = json!([line("r", "y", "Wait."), line("draft", "x", "   ")]);
    scenes[1]["castIds"] = json!(["x"]);
    scenes[1]["notes"] = json!("Secret tide");
    scenes[2]["shots"] = json!([{"id":"cut","title":"Wide","framing":"","movement":"","lens":"","setup":"","minutes":1,"notes":"","castIds":["x"],"panels":[{"id":"frame","action":"Looks up","durationMs":1000}]}]);
    scenes[2]["status"] = json!("review");
    scenes[3]["productionNumber"] = json!("4");
    scenes[3]["omitted"] = json!(true);
    scenes[4]["blocks"] = json!([line("answer", "y", "Safer here.")]);
    scenes[4]["blocks"][0]["meta"] = json!({"listener":"x"});
    p["scenes"] = json!(scenes);
    p
}

#[test]
fn collections_separate_silent_cast_and_listener_from_dialogue_and_direct_address() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("save", json!({"project":collection_project()}))
        .unwrap();
    let mut check = |changes: Value, ids: Value| {
        let mut settings = collection_filter();
        settings
            .as_object_mut()
            .unwrap()
            .extend(changes.as_object().unwrap().clone());
        let res = db
            .call(
                "collectionPreview",
                json!({"id":"p","revision":1,"settings":settings}),
            )
            .unwrap();
        assert_eq!(res, json!({"revision":1,"ids":ids}), "{changes}");
    };
    check(json!({}), json!(["a", "b", "c", "e"]));
    check(json!({"omitted":true}), json!(["a", "b", "c", "d", "e"]));
    check(json!({"storyline":"storm"}), json!(["a", "b"]));
    check(
        json!({"storyline":"storm","character":"x","role":"silent"}),
        json!(["b"]),
    );
    check(
        json!({"character":"x","role":"silent"}),
        json!(["b", "c", "e"]),
    );
    check(json!({"character":"x","role":"listens"}), json!(["e"]));
    check(json!({"character":"x","role":"speaks"}), json!(["a"]));
    check(
        json!({"character":"x","partner":"y"}),
        json!(["a", "b", "e"]),
    );
    check(
        json!({"character":"x","partner":"y","role":"exchange"}),
        json!(["a", "e"]),
    );
    check(json!({"character":"x","status":"review"}), json!(["c"]));
    check(
        json!({"location":"quay","character":"y","storyline":"storm"}),
        json!(["a"]),
    );
    check(json!({"query":" tide "}), json!(["a"]));
    check(json!({"storyline":"removed"}), json!([]));
}

#[test]
fn collection_lists_follow_moves_without_including_new_scenes_and_filter_previews_recheck_the_head()
{
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db
        .call("save", json!({"project":collection_project()}))
        .unwrap();
    let mut req =
        json!({"id":"p","revision":1,"settings":{"mode":"list","ids":["d","removed","a","b"]}});
    assert_eq!(
        db.call("collectionPreview", req.clone()).unwrap()["ids"],
        json!(["a", "b", "d"])
    );
    p["scenes"].as_array_mut().unwrap().swap(0, 3);
    p["scenes"][0]["omitted"] = json!(false);
    db.call("save", json!({"project":p})).unwrap();
    assert_eq!(
        db.call("collectionPreview", req.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    req["revision"] = json!(2);
    assert_eq!(
        db.call("collectionPreview", req.clone()).unwrap()["ids"],
        json!(["d", "b", "a"])
    );
    req["settings"] = collection_filter();
    assert_eq!(
        db.call("collectionPreview", req).unwrap()["ids"],
        json!(["d", "b", "c", "a", "e"])
    );
}

#[test]
fn collection_ownership_namespaces_concurrency_and_project_access() {
    let mut db = Store::open(":memory:").unwrap();
    let u = directory();
    db.enable_project_access().unwrap();
    db.managed_call(&u[1], &u, "save", json!({"project":project("p")}))
        .unwrap();
    db.managed_call(
        &u[1],
        &u,
        "updateProjectAccess",
        json!({"id":"p","version":1,"owner":"writer","members":[
        {"username":"cowriter","access":"editor"},{"username":"viewer","access":"reviewer"}]}),
    )
    .unwrap();
    let mut input = save("mine", false, 0);
    db.managed_call(&u[1], &u, "viewSave", input.clone())
        .unwrap();
    input["settings"] = collection_filter();
    let mut saved = db
        .managed_call(&u[1], &u, "collectionSave", input.clone())
        .unwrap();
    let key = json!({"id":"p","viewId":"mine"});
    assert_eq!(
        db.managed_call(&u[2], &u, "collectionList", id()).unwrap(),
        json!([])
    );
    assert_eq!(
        db.managed_call(&u[2], &u, "collectionRead", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(
        db.managed_call(&u[1], &u, "collectionRead", key.clone())
            .unwrap(),
        saved
    );
    assert_eq!(
        db.managed_call(&u[1], &u, "collectionSave", input.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    input["version"] = json!(1);
    input["shared"] = json!(true);
    saved = db.managed_call(&u[1], &u, "collectionSave", input).unwrap();
    saved["canEdit"] = json!(false);
    assert_eq!(
        db.managed_call(&u[2], &u, "collectionRead", key).unwrap(),
        saved
    );
    saved.as_object_mut().unwrap().remove("settings");
    assert_eq!(
        db.managed_call(&u[2], &u, "collectionList", id()).unwrap(),
        json!([saved])
    );
    assert_eq!(
        db.managed_call(&u[2], &u, "collectionDelete", remove("mine", 2))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    for action in [
        "collectionPreview",
        "collectionSave",
        "collectionDelete",
        "collectionRead",
        "collectionList",
    ] {
        assert_eq!(
            db.managed_call(&u[3], &u, action, id()).unwrap_err().code(),
            "forbidden"
        );
    }
    db.managed_call(&u[1], &u, "collectionDelete", remove("mine", 2))
        .unwrap();
    assert_eq!(
        db.managed_call(&u[1], &u, "collectionList", id()).unwrap(),
        json!([])
    );
    assert_eq!(
        db.managed_call(&u[1], &u, "viewList", id()).unwrap()[0]["viewId"],
        "mine"
    );
}

#[test]
fn invalid_collection_settings_never_fall_back_to_the_entire_script() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let mut invalid = vec![
        json!({"mode":"list","ids":["s","s"]}),
        json!({"mode":"list","ids":[]}),
        json!({"mode":"list","ids":["bad id"]}),
    ];
    for change in [
        json!({"role":"silent"}),
        json!({"role":"exchange","character":"a"}),
        json!({"character":"a","partner":"a"}),
        json!({"role":"any"}),
        json!({"query":"x".repeat(257)}),
        json!({"owner":"x"}),
        json!({"status":"broken"}),
    ] {
        let mut f = collection_filter();
        f.as_object_mut()
            .unwrap()
            .extend(change.as_object().unwrap().clone());
        invalid.push(f);
    }
    for settings in invalid {
        let mut input = save("script", false, 0);
        input["settings"] = settings.clone();
        assert_eq!(
            db.call("collectionSave", input).unwrap_err().code(),
            "invalid"
        );
        assert_eq!(
            db.call(
                "collectionPreview",
                json!({"id":"p","revision":1,"settings":settings})
            )
            .unwrap_err()
            .code(),
            "invalid"
        );
    }
}

fn casting() -> Value {
    let mut v = save("voice", false, 0);
    v["settings"] = json!({
        "columns":["actor","age","field:Unit"],
        "query":"station","missing":"actor","story":"pier",
        "groups":[{"rules":[{"column":"count:lines","op":"gt","value":"0"},
        {"column":"field:Unit","op":"is","value":"North"}]},
        {"rules":[{"column":"count:pickup","op":"gte","value":"2"}]}],
        "sorts":[{"column":"count:lines","direction":"descending"},
        {"column":"name","direction":"ascending"}]
    });
    v
}

#[test]
fn cast_view_visibility_versions_and_removal_are_independent_of_dialogue_views() {
    let mut db = Store::open(":memory:").unwrap();
    let u = directory();
    db.enable_project_access().unwrap();
    db.managed_call(&u[1], &u, "save", json!({"project":project("p")}))
        .unwrap();
    db.managed_call(
        &u[1],
        &u,
        "updateProjectAccess",
        json!({"id":"p","version":1,"owner":"writer","members":[
            {"username":"cowriter","access":"editor"},{"username":"viewer","access":"reviewer"}]}),
    )
    .unwrap();
    let run =
        |db: &mut Store, n: usize, action: &str, v: Value| db.managed_call(&u[n], &u, action, v);
    let dialogue = run(&mut db, 1, "viewSave", save("voice", true, 0)).unwrap();
    let mut v = casting();
    let personal = run(&mut db, 1, "castViewSave", v.clone()).unwrap();
    assert_eq!(
        run(&mut db, 1, "castViewList", id()).unwrap(),
        json!([personal])
    );
    assert_eq!(run(&mut db, 2, "castViewList", id()).unwrap(), json!([]));
    v["shared"] = json!(true);
    v["version"] = json!(1);
    let mut shared = run(&mut db, 1, "castViewSave", v.clone()).unwrap();
    assert_eq!(
        run(&mut db, 1, "castViewSave", v.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        run(&mut db, 1, "castViewDelete", remove("voice", 1))
            .unwrap_err()
            .code(),
        "conflict"
    );
    shared["canEdit"] = json!(false);
    assert_eq!(
        run(&mut db, 2, "castViewList", id()).unwrap(),
        json!([shared])
    );
    v["version"] = json!(2);
    for (action, data) in [("castViewSave", v), ("castViewDelete", remove("voice", 2))] {
        for n in [2, 3] {
            assert_eq!(
                run(&mut db, n, action, data.clone()).unwrap_err().code(),
                "forbidden"
            );
        }
    }
    assert_eq!(
        run(&mut db, 3, "castViewList", id()).unwrap_err().code(),
        "forbidden"
    );
    run(&mut db, 1, "castViewDelete", remove("voice", 2)).unwrap();
    assert_eq!(run(&mut db, 1, "castViewList", id()).unwrap(), json!([]));
    assert_eq!(
        run(&mut db, 1, "castViewSave", casting())
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        run(&mut db, 1, "viewList", id()).unwrap(),
        json!([dialogue])
    );
}

#[test]
fn invalid_cast_views_cannot_store_rows_or_silently_discard_criteria() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    for (key, bad) in [
        ("columns", json!(["actor", "actor"])),
        ("columns", json!(["actor", "count:lines"])),
        ("columns", json!(["actor", "field: "])),
        ("columns", json!(["actor", "age", "portrait", "field:Unit"])),
        ("columns", json!([])),
        ("query", json!("a".repeat(257))),
        ("story", json!("*")),
        ("ids", json!(["first"])),
        ("missing", json!("notes")),
        ("sorts", json!([{"column":"role","direction":"ascending"}])),
        (
            "sorts",
            json!([{"column":"name","direction":"ascending"},{"column":"name","direction":"descending"}]),
        ),
        ("groups", json!([{"rules":[]} ])),
        ("groups", json!([{"rules":[["actor","empty",""]]}])),
        (
            "groups",
            json!([{"rules":[{"column":"notes","op":"contains","value":"secret"}]}]),
        ),
        (
            "groups",
            json!([{"rules":[{"column":"actor","op":"empty","value":"extra"}]}]),
        ),
        (
            "groups",
            json!([{"rules":[{"column":"count:lines","op":"gt","value":"1e2"}]}]),
        ),
        (
            "groups",
            json!([{"rules":[{"column":"count:lines","op":"lacks","value":"1"}]}]),
        ),
        (
            "groups",
            json!([{"rules":[{"column":"age","op":"gt","value":"45"}]}]),
        ),
        (
            "groups",
            json!(vec![
                json!({"rules":[{"column":"name","op":"filled","value":""}]});
                7
            ]),
        ),
    ] {
        let mut v = casting();
        v["settings"][key] = bad;
        assert_eq!(
            db.call("castViewSave", v.clone()).unwrap_err().code(),
            "invalid",
            "{v}"
        );
    }
    assert_eq!(db.call("castViewList", id()).unwrap(), json!([]));
    db.call("castViewSave", casting()).unwrap();
    assert_eq!(
        db.call("castViewList", json!({"id":"other"})).unwrap(),
        json!([])
    );
}

#[test]
fn cast_views_migrate_from_the_preceding_schema_and_survive_a_backup() {
    use plotema_core::backup;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("workspace");
    let mut db = Store::open(&path).unwrap();
    setup(&mut db);
    let initial = db.call("get", id()).unwrap();
    let history = db.call("history", id()).unwrap();
    drop(db);
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments; DROP TABLE draft_reviews; DROP TABLE response_tests; DROP TABLE writing_targets; DROP TABLE cast_views;",
        )
        .unwrap();
    let old = temp.path().join("old");
    let copy = temp.path().join("copy");
    let report = backup::create(&path, &old).unwrap();
    backup::restore(&old, &copy, Some(&report.sha256), false).unwrap();
    let mut db = Store::open(&copy).unwrap();
    assert_eq!(db.call("castViewList", id()).unwrap(), json!([]));
    let saved = db.call("castViewSave", casting()).unwrap();
    drop(db);
    let archive = temp.path().join("new");
    let reopened = temp.path().join("reopened");
    let report = backup::create(&copy, &archive).unwrap();
    backup::restore(&archive, &reopened, Some(&report.sha256), false).unwrap();
    let mut db = Store::open(reopened).unwrap();
    assert_eq!(db.call("castViewList", id()).unwrap(), json!([saved]));
    assert_eq!(db.call("get", id()).unwrap(), initial);
    assert_eq!(db.call("history", id()).unwrap(), history);
    rusqlite::Connection::open(&copy)
        .unwrap()
        .execute("DROP TABLE script_collections", [])
        .unwrap();
    assert_eq!(
        backup::create(&copy, &temp.path().join("bad"))
            .unwrap_err()
            .code(),
        "backupInvalid"
    );
}

#[test]
fn collections_migrate_pre_collection_backups_and_restore_maximum_lists_without_script_edits() {
    use plotema_core::backup;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("source");
    let archive = temp.path().join("old");
    let next = temp.path().join("next");
    let fresh = temp.path().join("fresh");
    let restored = temp.path().join("result");
    let mut db = Store::open(&path).unwrap();
    setup(&mut db);
    let before = db.call("get", id()).unwrap();
    drop(db);
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments; DROP TABLE draft_reviews; DROP TABLE response_tests; DROP TABLE writing_targets; DROP TABLE cast_views; DROP TABLE script_collections;",
        )
        .unwrap();
    let old = backup::create(&path, &archive).unwrap();
    backup::restore(&archive, &next, Some(&old.sha256), false).unwrap();
    let mut migrated = Store::open(&next).unwrap();
    let mut input = save("season", false, 0);
    input["settings"] =
        json!({"mode":"list","ids":(0..10_000).map(|i|format!("s{i}")).collect::<Vec<_>>()});
    let saved = migrated.call("collectionSave", input).unwrap();
    assert!(
        migrated.call("collectionList", id()).unwrap()[0]
            .get("settings")
            .is_none()
    );
    drop(migrated);
    let new = backup::create(&next, &fresh).unwrap();
    backup::restore(&fresh, &restored, Some(&new.sha256), false).unwrap();
    let mut out = Store::open(&restored).unwrap();
    assert_eq!(
        out.call("collectionRead", json!({"id":"p","viewId":"season"}))
            .unwrap(),
        saved
    );
    assert_eq!(out.call("get", id()).unwrap(), before);
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute("CREATE TABLE script_collections(id TEXT)", [])
        .unwrap();
    assert_eq!(
        backup::create(&path, &temp.path().join("bad"))
            .unwrap_err()
            .code(),
        "backupInvalid"
    );
}

fn target() -> Value {
    let mut v = save("chapter", false, 0);
    v["revision"] = json!(1);
    v["settings"] = json!({"scope":"project","metric":"words","baseline":1,
        "min":2500,"max":3000,"deadline":"2028-02-29","days":31});
    v
}

#[test]
fn targets_do_not_expose_private_limits_or_change_script_history() {
    let mut db = Store::open(":memory:").unwrap();
    let u = directory();
    db.enable_project_access().unwrap();
    let initial = db
        .managed_call(&u[1], &u, "save", json!({"project":project("p")}))
        .unwrap();
    db.managed_call(
        &u[1],
        &u,
        "updateProjectAccess",
        json!({
            "id":"p","version":1,"owner":"writer","members":[
                {"username":"cowriter","access":"editor"},{"username":"viewer","access":"reviewer"}]
        }),
    )
    .unwrap();
    let run =
        |db: &mut Store, n: usize, action: &str, v: Value| db.managed_call(&u[n], &u, action, v);
    let mut t = target();
    let history = run(&mut db, 1, "history", id()).unwrap();
    let personal = run(&mut db, 1, "targetSave", t.clone()).unwrap();
    assert_eq!(
        run(&mut db, 1, "targetList", id()).unwrap(),
        json!([personal])
    );
    assert_eq!(run(&mut db, 2, "targetList", id()).unwrap(), json!([]));
    let report = json!({"id":"p","revision":1});
    for (action, payload) in [
        ("targetList", id()),
        ("targetSave", t.clone()),
        ("targetDelete", remove("chapter", 1)),
        ("writingStats", report.clone()),
    ] {
        assert_eq!(
            run(&mut db, 3, action, payload).unwrap_err().code(),
            "forbidden"
        );
    }
    assert_eq!(
        run(&mut db, 2, "writingStats", report).unwrap()["scenes"][0]["spoken"],
        1
    );
    t["version"] = json!(1);
    t["shared"] = json!(true);
    let mut shared = run(&mut db, 1, "targetSave", t.clone()).unwrap();
    shared["canEdit"] = json!(false);
    assert_eq!(
        run(&mut db, 2, "targetList", id()).unwrap(),
        json!([shared])
    );
    assert_eq!(
        run(&mut db, 1, "targetSave", t.clone()).unwrap_err().code(),
        "conflict"
    );
    t["version"] = json!(2);
    for (action, payload) in [
        ("targetSave", t.clone()),
        ("targetDelete", remove("chapter", 2)),
    ] {
        assert_eq!(
            run(&mut db, 2, action, payload).unwrap_err().code(),
            "forbidden"
        );
    }
    assert_eq!(run(&mut db, 1, "history", id()).unwrap(), history);
    assert_eq!(run(&mut db, 1, "get", id()).unwrap(), initial);
    let mut next = initial;
    next["title"] = json!("Tide");
    run(&mut db, 2, "save", json!({"project":next})).unwrap();
    assert_eq!(
        run(&mut db, 1, "targetSave", t).unwrap_err().code(),
        "conflict"
    );
    run(&mut db, 1, "targetDelete", remove("chapter", 2)).unwrap();
    assert_eq!(run(&mut db, 2, "targetList", id()).unwrap(), json!([]));
}

#[test]
fn target_limits_dates_and_units_must_be_unambiguous() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    for (k, v) in [
        ("days", json!(0)),
        ("days", json!(128)),
        ("min", json!(4000)),
        ("min", json!(-1)),
        ("max", json!(100_000_001)),
        ("max", json!(3.4)),
        ("scope", json!("story:")),
        ("scope", json!("unknown:scene")),
        ("scope", json!("scene:../s")),
        ("metric", json!("pages")),
        ("baseline", json!(2)),
        ("baseline", json!(0)),
        ("deadline", json!("2100-02-29")),
        ("deadline", json!("2000-13-01")),
        ("deadline", json!("2026-04-31")),
        ("deadline", json!("2026-1-01")),
        ("deadline", json!("2026-11-00")),
        ("deadline", json!("2026-0é-2")),
        ("notes", json!("no arbitrary content")),
    ] {
        let mut v1 = target();
        v1["settings"][k] = v;
        assert_eq!(
            db.call("targetSave", v1).unwrap_err().code(),
            "invalid",
            "{k}"
        );
    }
    let mut none = target();
    none["settings"]["min"] = json!(0);
    none["settings"]["max"] = json!(0);
    assert_eq!(db.call("targetSave", none).unwrap_err().code(), "invalid");
    assert_eq!(db.call("targetList", id()).unwrap(), json!([]));
    let mut v = target();
    v["settings"]["min"] = json!(0);
    v["settings"]["metric"] = json!("lines");
    v["settings"]["deadline"] = json!("");
    db.call("targetSave", v).unwrap();
    assert_eq!(
        db.call(
            "writingStats",
            json!({"id":"p","revision":1,"owner":"other"})
        )
        .unwrap_err()
        .code(),
        "invalid"
    );
    assert_eq!(
        db.call("writingStats", json!({"id":"p","revision":2}))
            .unwrap_err()
            .code(),
        "not_found"
    );
}

#[test]
fn measurements_keep_lines_choices_unicode_and_scene_membership_separate() {
    let mut db = Store::open(":memory:").unwrap();
    let mut draft = project("p");
    let mut second = draft["scenes"][0].clone();
    second["id"] = json!("other");
    second["omitted"] = json!(true);
    second["productionNumber"] = json!("2");
    second["blocks"] = json!([{"id":"only","kind":"action","text":"old draft","speaker":""}]);
    draft["scenes"].as_array_mut().unwrap().push(second);
    draft["scenes"][0]["blocks"] = json!([
        {"id":"line","kind":"dialogue","text":"Á B!","speaker":""},
        {"id":"pause","kind":"action","text":"👩‍🚒","speaker":""},
        {"id":"line2","kind":"dialogue","text":" ","speaker":""},
        {"id":"move","kind":"action","text":"They run.","speaker":""}
    ]);
    draft["scenes"][0]["choices"] =
        json!([{"id":"f","label":"Stay here","target":"other","condition":"","effect":""}]);
    draft["storylines"] = json!([{"id":"t","title":"A call","status":"draft","summary":"","color":"#12abcd",
        "beats":[{"id":"b1","sceneId":"s","title":"First","description":"","status":"draft"},
        {"id":"b2","sceneId":"s","title":"Second","description":"","status":"draft"}]}]);
    draft["scenes"][0]["storylineIds"] = json!(["t"]);
    draft["outline"] = json!([{"type":"group","id":"a","kind":"act","title":"Act","summary":"","children":[
        {"type":"group","id":"a1","kind":"chapter","title":"Opening","summary":"","children":[{"type":"scene","id":"s"}]},
        {"type":"scene","id":"other"}]}]);
    let mut out = db.call("save", json!({"project":draft})).unwrap();
    let cmd = json!({"id":"p","revision":1});
    let v = db.call("writingStats", cmd.clone()).unwrap();
    assert_eq!(
        v["scenes"][0],
        json!({"id":"s","title":"A shift","omitted":false,"status":"draft","words":4,
        "characters":15,"spoken":2,"choices":2,"lines":1})
    );
    assert_eq!(v["scenes"][1]["omitted"], true);
    assert_eq!(
        v["groups"],
        json!([
            {"key":"group:a","title":"Act","start":0,"end":2,"depth":0},
            {"key":"group:a1","title":"Opening","start":0,"end":1,"depth":1}
        ])
    );
    assert_eq!(v["stories"][0]["indices"], json!([0]));
    out["scenes"][0]["blocks"][0]["text"] = json!("New");
    out["scenes"][0]["storylineIds"] = json!([]);
    db.call("save", json!({"project":out})).unwrap();
    let updated = db
        .call("writingStats", json!({"id":"p","revision":2}))
        .unwrap();
    assert_eq!(updated["stories"][0]["indices"], json!([0]));
    assert_eq!(updated["scenes"][0]["words"], 3);
    assert_eq!(db.call("writingStats", cmd).unwrap(), v);
}

#[test]
fn a_pre_target_backup_migrates_but_a_partial_schema_is_rejected() {
    use plotema_core::backup;
    let temp = tempfile::tempdir().unwrap();
    let source = temp.path().join("source");
    let restored = temp.path().join("restored");
    let mut db = Store::open(&source).unwrap();
    setup(&mut db);
    drop(db);
    rusqlite::Connection::open(&source)
        .unwrap()
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments; DROP TABLE draft_reviews; DROP TABLE response_tests; DROP TABLE writing_targets;",
        )
        .unwrap();
    let archive = temp.path().join("old");
    let report = backup::create(&source, &archive).unwrap();
    backup::restore(&archive, &restored, Some(&report.sha256), false).unwrap();
    let mut db = Store::open(&restored).unwrap();
    assert_eq!(db.call("targetList", id()).unwrap(), json!([]));
    let saved = db.call("targetSave", target()).unwrap();
    drop(db);
    let backup = temp.path().join("new");
    let next = temp.path().join("next");
    let report = backup::create(&restored, &backup).unwrap();
    backup::restore(&backup, &next, Some(&report.sha256), false).unwrap();
    assert_eq!(
        Store::open(&next)
            .unwrap()
            .call("targetList", id())
            .unwrap(),
        json!([saved])
    );
    rusqlite::Connection::open(&restored)
        .unwrap()
        .execute("DROP TABLE cast_views", [])
        .unwrap();
    assert_eq!(
        backup::create(&restored, &temp.path().join("bad"))
            .unwrap_err()
            .code(),
        "backupInvalid"
    );
}
