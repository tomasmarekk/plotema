use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"film","title":"Harbor","revision":0,"updatedAt":0,"characters":[],
        "scenes":[
            {"id":"port","title":"Port","heading":"","synopsis":"","notes":"","status":"draft",
             "section":"First act","blocks":[{"id":"line","kind":"action","speaker":"","text":"Fog."}],
             "choices":[{"id":"go","label":"Sail","target":"sea","condition":"","effect":""}]},
            {"id":"sea","title":"At sea","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[],"choices":[]}
        ]
    })
}

fn id() -> Value {
    json!({"id":"film"})
}

fn setup() -> Store {
    let mut db = Store::open(":memory:").unwrap();
    db.call("save", json!({"project":project()})).unwrap();
    db
}

fn item(key: &str, kind: &str, target: &str) -> Value {
    json!({"id":key,"kind":kind,"targetId":target,"folderId":"","label":"","note":""})
}

fn request(version: i64, revision: i64, items: Vec<Value>) -> Value {
    json!({"id":"film","revision":revision,"version":version,"folders":[],"items":items})
}

fn save() -> Value {
    request(0, 1, vec![item("p", "block", "line")])
}

fn update(mut result: Value) -> Value {
    result["id"] = json!("film");
    result
}

fn list(db: &mut Store) -> Value {
    db.call("bookmarkList", id()).unwrap()
}

#[test]
fn nested_records_and_targets_with_shared_ids_resolve_by_kind() {
    let mut db = Store::open(":memory:").unwrap();
    let mut project = project();
    let mut clip = db
        .call(
            "putAsset",
            json!({
                "mime":"audio/wav","base64":"UklGRgAAAABXQVZF"
            }),
        )
        .unwrap();
    clip["id"] = json!("port");
    clip["name"] = json!("Guide");
    clip["description"] = json!("");
    project["assets"] = json!([clip]);
    project["outline"] = json!([{"type":"group","id":"act","kind":"act","title":"First act",
        "summary":"","children":[{"type":"group","id":"port","kind":"sequence","title":"Launch",
        "summary":"","children":[{"type":"scene","id":"port"},{"type":"scene","id":"sea"}]}]}]);
    project["characters"] = json!([
        {"id":"port","name":"Oak","color":"#202020","description":""},
        {"id":"r","name":"Reed","color":"#404040","description":""}
    ]);
    project["locations"] = json!([{"id":"port","name":"The harbor","description":""}]);
    project["relationships"] = json!([{"id":"port","from":"port","to":"r","label":"Peers",
        "description":"","turns":[{"id":"port","label":"Rivals","description":""}]}]);
    project["storylines"] = json!([{"id":"port","title":"Voyage","color":"#272727","summary":"",
        "status":"draft","beats":[{"id":"port","title":"Arrival","status":"draft","description":""}]}]);
    project["objectives"] = json!([{"id":"port","title":"Launch","notes":"","published":false,
        "stages":[{"id":"first","title":"Collect funds","text":"","notes":"",
        "outcome":"active","mode":"all","requires":[]}]}]);
    project["variables"] =
        json!([{"id":"port","name":"Aboard","description":"","kind":"switch","initial":0}]);
    project["events"] = json!([{"id":"port","title":"Dock","description":"","color":"#373737",
        "status":"draft","duration":0,"characterIds":[],"storylineIds":[],"branch":"","after":[]}]);
    project["world"] = json!({
        "templates":[{"id":"t","name":"Ships","color":"#373737","fields":[]}],
        "entries":[{"id":"port","templateId":"t","name":"Sloop","description":"","aliases":"",
            "tags":"","status":"draft","values":{},"links":[],"assetIds":[]}]
    });
    db.call("save", json!({"project":project})).unwrap();
    let mut rows: Vec<_> = [
        "scene",
        "group",
        "character",
        "relationship",
        "turn",
        "location",
        "storyline",
        "beat",
        "objective",
        "event",
        "variable",
        "entry",
        "asset",
    ]
    .into_iter()
    .map(|kind| item(kind, kind, "port"))
    .collect();
    rows.extend([
        item("stage", "stage", "first"),
        item("block", "block", "line"),
        item("choice", "choice", "go"),
    ]);
    let data = request(0, 1, rows);
    let saved = db.call("bookmarkSave", data.clone()).unwrap();
    assert_eq!(saved["items"], data["items"]);
    assert_eq!(list(&mut db), saved);
    for (kind, key) in [
        ("block", "go"),
        ("choice", "line"),
        ("scene", "line"),
        ("stage", "port"),
        ("group", "sea"),
    ] {
        let bad = request(1, 1, vec![item("new", kind, key)]);
        assert_eq!(db.call("bookmarkSave", bad).unwrap_err().code(), "invalid");
    }
    assert_eq!(list(&mut db), saved);
}

#[test]
fn moved_lines_can_be_marked_and_dangling_anchors_can_be_edited_or_repaired() {
    let mut db = setup();
    let mut moved = db.call("get", id()).unwrap();
    moved["scenes"][1]["blocks"] = moved["scenes"][0]["blocks"].take();
    moved["scenes"][0]["blocks"] = json!([]);
    let mut moved = db.call("save", json!({"project":moved})).unwrap();
    let initial = db
        .call(
            "bookmarkSave",
            request(0, 2, vec![item("p", "block", "line")]),
        )
        .unwrap();
    moved["scenes"][1]["blocks"] = json!([]);
    db.call("save", json!({"project":moved})).unwrap();
    let mut detached = list(&mut db);
    assert_eq!(detached["items"], initial["items"]);
    assert_eq!(detached["revision"], 3);
    assert_eq!(
        db.call("bookmarkSave", update(initial)).unwrap_err().code(),
        "conflict"
    );
    detached["folders"] = json!([{"id":"f","name":"First pass"}]);
    detached["items"][0]["note"] = json!("Revisit later");
    detached["items"][0]["folderId"] = json!("f");
    let edited = db.call("bookmarkSave", update(detached)).unwrap();
    assert_eq!(edited["version"], 2);
    assert_eq!(edited["items"][0]["note"], "Revisit later");
    for (key, target) in [("other", "line"), ("p", "unknown")] {
        let bad = request(2, 3, vec![item(key, "block", target)]);
        assert_eq!(db.call("bookmarkSave", bad).unwrap_err().code(), "invalid");
    }
    let resumed = db
        .call(
            "restore",
            json!({"id":"film","revision":3,"fromRevision":1}),
        )
        .unwrap();
    let current = list(&mut db);
    assert_eq!(current["revision"], 4);
    assert_eq!(current["items"], edited["items"]);
    assert_eq!(
        current["items"][0]["targetId"],
        resumed["scenes"][0]["blocks"][0]["id"]
    );
    let repaired = db
        .call(
            "bookmarkSave",
            request(2, 4, vec![item("p", "choice", "go")]),
        )
        .unwrap();
    assert_eq!(repaired["items"][0]["kind"], "choice");
}

#[test]
fn folder_moves_persist_without_mutating_the_script_or_exported_or_copied_data() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    let head = db.call("save", json!({"project":project()})).unwrap();
    let mut changes = request(
        0,
        1,
        vec![item("a", "block", "line"), item("b", "choice", "go")],
    );
    changes["folders"] = json!([{"id":"x","name":"  Notes  "},{"id":"y","name":"Finish"}]);
    changes["items"][0]["label"] = json!("  Opening  ");
    changes["items"][0]["folderId"] = json!("x");
    changes["items"][0]["note"] = json!("Private note\r\n\tSecond line ");
    let mut saved = db.call("bookmarkSave", changes).unwrap();
    assert_eq!(saved["folders"][0]["name"], "Notes");
    assert_eq!(saved["items"][0]["label"], "Opening");
    assert_eq!(saved["items"][0]["note"], "Private note\r\n\tSecond line ");
    saved["folders"].as_array_mut().unwrap().reverse();
    saved["items"].as_array_mut().unwrap().reverse();
    saved["items"][1]["folderId"] = json!("y");
    let result = db.call("bookmarkSave", update(saved.clone())).unwrap();
    saved["version"] = json!(2);
    assert_eq!(result, saved);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(list(&mut db), saved);
    assert_eq!(db.call("get", id()).unwrap(), head);
    assert_eq!(
        db.call("history", id()).unwrap().as_array().unwrap().len(),
        1
    );
    let export = db
        .call("export", json!({"project":head,"format":"json"}))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(export.as_str().unwrap()).unwrap(),
        head
    );
    let copy = db
        .call("import", json!({"text":export,"format":"json"}))
        .unwrap();
    db.call("save", json!({"project":copy})).unwrap();
    assert_eq!(
        db.call("bookmarkList", json!({"id":copy["id"]})).unwrap()["version"],
        0
    );
    db.call("archive", json!({"id":"film","revision":1}))
        .unwrap();
    for (action, body) in [
        ("bookmarkList", id()),
        ("bookmarkSave", update(saved.clone())),
    ] {
        assert_eq!(db.call(action, body).unwrap_err().code(), "not_found");
    }
    db.call("unarchive", json!({"id":"film","revision":2}))
        .unwrap();
    saved["revision"] = json!(3);
    assert_eq!(list(&mut db), saved);
}

#[test]
fn parallel_first_saves_allow_one_winner_and_clear_cannot_resurrect_stale_data() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    let mut other = Store::open(&path).unwrap();
    db.call("save", json!({"project":project()})).unwrap();
    let barrier = std::sync::Barrier::new(2);
    let mut first = save();
    first["items"][0]["label"] = json!("First");
    let (a, b) = std::thread::scope(|scope| {
        let contender = scope.spawn(|| {
            barrier.wait();
            other.call("bookmarkSave", first)
        });
        barrier.wait();
        (db.call("bookmarkSave", save()), contender.join().unwrap())
    });
    let winner = match (a, b) {
        (Ok(data), Err(e)) | (Err(e), Ok(data)) => {
            assert_eq!(e.code(), "bookmarkConflict");
            data
        }
        _ => panic!("Concurrent saves must not overwrite each other"),
    };
    assert_eq!(list(&mut db), winner);
    let empty = db.call("bookmarkSave", request(1, 1, vec![])).unwrap();
    assert_eq!(
        empty,
        json!({"version":2,"revision":1,"folders":[],"items":[]})
    );
    for stale in [save(), update(winner)] {
        assert_eq!(
            other.call("bookmarkSave", stale).unwrap_err().code(),
            "bookmarkConflict"
        );
    }
    assert_eq!(list(&mut other), empty);
}

fn accounts() -> [Account; 5] {
    [
        ("admin", Role::Admin),
        ("owner", Role::Editor),
        ("editor", Role::Editor),
        ("guest", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: "Same Name".into(),
        role,
    })
}

#[test]
fn principal_is_never_client_selected_and_mode_changes_do_not_expose_notes() {
    let mut db = setup();
    let users = accounts();
    let [admin, owner, editor, _, reader] = &users;
    db.call("bookmarkSave", save()).unwrap();
    let mut expected = Vec::new();
    for (actor, value) in [
        (None, "Shared"),
        (Some(editor), "Individual"),
        (Some(owner), "Different"),
    ] {
        assert_eq!(
            db.workspace_call(actor, "bookmarkList", id()).unwrap()["version"],
            0
        );
        let mut data = save();
        data["items"][0]["note"] = json!(value);
        let written = db.workspace_call(actor, "bookmarkSave", data).unwrap();
        expected.push((actor, written));
    }
    for (actor, data) in expected {
        assert_eq!(
            db.workspace_call(actor, "bookmarkList", id()).unwrap(),
            data
        );
    }
    assert_eq!(list(&mut db)["items"][0]["note"], "");
    for (action, mut body) in [("bookmarkList", id()), ("bookmarkSave", save())] {
        assert_eq!(
            db.workspace_call(Some(reader), action, body.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        body["owner"] = json!("named:editor");
        assert_eq!(
            db.workspace_call(Some(owner), action, body)
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(
        admin,
        &users,
        "updateProjectAccess",
        json!({
            "id":"film","version":0,"owner":"editor","members":[]
        }),
    )
    .unwrap();
    assert_eq!(
        db.managed_call(editor, &users, "bookmarkList", id())
            .unwrap()["version"],
        0
    );
    assert_eq!(
        db.workspace_call(Some(editor), "bookmarkList", id())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    assert_eq!(
        db.call("bookmarkList", id()).unwrap_err().code(),
        "forbidden"
    );
}

#[test]
fn managed_revocation_downgrade_and_archive_block_both_actions_across_connections() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    let mut tab = Store::open(&path).unwrap();
    let users = accounts();
    let [admin, owner, editor, guest, reader] = &users;
    db.enable_project_access().unwrap();
    db.managed_call(owner, &users, "save", json!({"project":project()}))
        .unwrap();
    let grant = |version, role| {
        json!({
            "id":"film","version":version,"owner":"owner","members":[
                {"username":"editor","access":role},{"username":"reader","access":"reviewer"}
            ]
        })
    };
    db.managed_call(owner, &users, "updateProjectAccess", grant(1, "editor"))
        .unwrap();
    let saved = tab
        .managed_call(editor, &users, "bookmarkSave", save())
        .unwrap();
    for actor in [owner, admin] {
        assert_eq!(
            db.managed_call(actor, &users, "bookmarkList", id())
                .unwrap()["items"],
            json!([])
        );
    }
    let denied = |tab: &mut Store, actor: &Account| {
        for (action, body) in [
            ("bookmarkList", id()),
            ("bookmarkSave", update(saved.clone())),
        ] {
            assert_eq!(
                tab.managed_call(actor, &users, action, body)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    };
    denied(&mut tab, reader);
    denied(&mut tab, guest);
    db.managed_call(owner, &users, "updateProjectAccess", grant(2, "reviewer"))
        .unwrap();
    denied(&mut tab, editor);
    db.managed_call(
        owner,
        &users,
        "updateProjectAccess",
        json!({
            "id":"film","version":3,"owner":"owner","members":[]
        }),
    )
    .unwrap();
    denied(&mut tab, editor);
    db.managed_call(admin, &users, "updateProjectAccess", grant(4, "editor"))
        .unwrap();
    assert_eq!(
        tab.managed_call(editor, &users, "bookmarkList", id())
            .unwrap(),
        saved
    );
    db.managed_call(owner, &users, "archive", json!({"id":"film","revision":1}))
        .unwrap();
    for actor in [editor, owner, admin] {
        denied(&mut tab, actor);
    }
}

#[test]
fn malformed_duplicate_and_unstable_anchors_are_rejected_atomically() {
    let mut db = setup();
    let mut original = save();
    original["folders"] = json!([{"id":"f","name":"Édit"}]);
    original["items"][0]["folderId"] = json!("f");
    let saved = db.call("bookmarkSave", original).unwrap();
    let mut malformed = vec![];
    for (pointer, value) in [
        ("/items/0/id", json!("f")),
        ("/items/0/id", json!("new/id")),
        ("/items/0/label", json!("x".repeat(129))),
        ("/items/0/label", json!("\t")),
        ("/items/0/note", json!("x".repeat(4097))),
        ("/items/0/note", json!("hidden\u{0}")),
        ("/items/0/kind", json!("chapter")),
        ("/items/0/folderId", json!("z")),
        ("/items/0/targetId", json!("")),
        ("/folders/0/name", json!(" ")),
        ("/folders/0/name", json!("x\ny")),
        ("/folders/0/name", json!("x".repeat(65))),
        ("/folders/0/id", json!("")),
        ("/folders", json!([["f", "Folder"]])),
        (
            "/folders",
            json!([{"id":"f","name":"Édit"},{"id":"g","name":"  édit "} ]),
        ),
        (
            "/folders",
            json!([{"id":"f","name":"Left"},{"id":"f","name":"Right"}]),
        ),
        ("/version", json!(-1)),
        ("/revision", json!("1")),
    ] {
        let mut bad = update(saved.clone());
        *bad.pointer_mut(pointer).unwrap() = value;
        malformed.push(bad);
    }
    for extra in [
        item("other", "block", "line"),
        item("p", "choice", "go"),
        item("g", "group", "section-0"),
    ] {
        let mut bad = update(saved.clone());
        bad["items"].as_array_mut().unwrap().push(extra);
        malformed.push(bad);
    }
    let mut forged = update(saved.clone());
    forged["items"][0]["shared"] = json!(true);
    malformed.push(forged);
    let mut missing = update(saved.clone());
    missing["items"][0].as_object_mut().unwrap().remove("note");
    malformed.push(missing);
    for bad in malformed {
        assert_eq!(
            db.call("bookmarkSave", bad.clone()).unwrap_err().code(),
            "invalid",
            "{bad}"
        );
    }
    assert_eq!(list(&mut db), saved);
}

#[test]
fn unicode_limits_counts_and_compact_byte_budget_are_independent() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    let blocks: Vec<_> = (0..1001)
        .map(|i| {
            json!({
                "id":format!("b{i}"),"kind":"action","speaker":"","text":""
            })
        })
        .collect();
    doc["scenes"][0]["blocks"] = json!(blocks);
    db.call("save", json!({"project":doc})).unwrap();
    let rows = (0..1000)
        .map(|i| item(&format!("p{i}"), "block", &format!("b{i}")))
        .collect();
    let mut input = request(0, 1, rows);
    let folders: Vec<_> = (0..128)
        .map(|i| json!({"id":format!("f{i}"),"name":format!("Folder {i}")}))
        .collect();
    input["folders"] = json!(folders);
    input["folders"][0]["name"] = json!("🧭".repeat(64));
    input["items"][0]["label"] = json!("🪶".repeat(128));
    input["items"][0]["note"] = json!("✍".repeat(4096));
    let saved = db.call("bookmarkSave", input).unwrap();
    let mut excess = update(saved.clone());
    excess["folders"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"extra","name":"Other"}));
    assert_eq!(
        db.call("bookmarkSave", excess).unwrap_err().code(),
        "invalid"
    );
    let mut excess = update(saved.clone());
    excess["items"]
        .as_array_mut()
        .unwrap()
        .push(item("extra", "block", "b1000"));
    assert_eq!(
        db.call("bookmarkSave", excess).unwrap_err().code(),
        "invalid"
    );
    let mut excess = update(saved.clone());
    for row in excess["items"].as_array_mut().unwrap() {
        row["note"] = json!("é".repeat(1100));
    }
    assert_eq!(
        db.call("bookmarkSave", excess).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(list(&mut db), saved);
}
