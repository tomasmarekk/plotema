use plotema_core::{Account, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};
use uuid::Uuid;

const KEY: &str = "92ef7a2e-7dc7-4e8d-a5a8-39d319174d89";
const ACTIONS: [&str; 8] = [
    "cutList",
    "cutSave",
    "cutGet",
    "cutUpdate",
    "cutDelete",
    "cutExport",
    "cutInsertPreview",
    "cutInsertApply",
];

fn call(db: &mut Store, action: &str, input: Value) -> Value {
    db.call(action, input)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn script() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Cutting room",
        "characters":[
            {"id":"a","name":"Rain","color":"#012345","description":"No profile here"},
            {"id":"b","name":"Snow","color":"#123456","description":""},
            {"id":"c","name":"Spring","color":"#abcdef","description":""}],
        "scenes":[{"id":"s","title":"Departure","heading":"","synopsis":"","notes":"No notes here","status":"final",
            "blocks":[
                {"id":"a1","kind":"action","text":"Before","speaker":""},
                {"id":"b1","kind":"dialogue","text":"Hold the train!","speaker":"a","meta":{"listener":"b","direction":"Fast"}},
                {"id":"c1","kind":"parenthetical","text":"(quietly)","speaker":""},
                {"id":"d1","kind":"dialogue","text":"Stop.","speaker":"b","meta":{"voice":"recorded",
                    "translations":{"de":{"text":"Halt!","status":"final"}}}}],
            "choices":[{"id":"continue","label":"Stay","target":"s","condition":"","effect":""}]}],
        "facts":[{"id":"f","title":"Train","notes":"","initial":[],"events":[
            {"id":"remember","kind":"learn","characterId":"b","blockId":"b1"}]}]})
}

fn setup(db: &mut Store) -> Value {
    call(db, "save", json!({"project":script()}))
}

fn save(remove: bool) -> Value {
    json!({"id":"p","revision":1,"cutId":KEY,"sceneId":"s","blockIds":["b1","c1"],
        "title":"  First cut  ","note":"Scratch\nOnly","remove":remove,"acknowledge":remove})
}

fn update(version: i64, shared: bool, archived: bool) -> Value {
    json!({"id":"p","cutId":KEY,"version":version,"title":"New title","note":"Revise","shared":shared,"archived":archived})
}

fn insert(version: i64) -> Value {
    json!({"id":"p","cutId":KEY,"revision":1,"version":version,"mode":"copy","destination":{"sceneId":"s"},"acknowledge":true})
}

fn get() -> Value {
    json!({"id":"p","cutId":KEY})
}

#[test]
fn duplicated_dual_dialogue_uses_only_the_new_paragraph_ids() {
    for library in [false, true] {
        for both in [false, true] {
            let mut db = Store::open(":memory:").unwrap();
            let mut p = script();
            p["scenes"][0]["blocks"][3]["dualWith"] = json!("b1");
            call(&mut db, "save", json!({"project":p}));
            let ids = if both {
                json!(["b1", "c1", "d1"])
            } else {
                json!(["c1", "d1"])
            };
            let after = if library {
                let mut capture = save(false);
                capture["blockIds"] = ids;
                call(&mut db, "cutSave", capture);
                call(&mut db, "cutInsertApply", insert(1))
            } else {
                call(
                    &mut db,
                    "rangeApply",
                    json!({"id":"p","revision":1,"sceneId":"s",
                    "blockIds":ids,"action":"duplicate","destination":{"sceneId":"s"},"acknowledge":true}),
                )
            };
            let blocks = after["scenes"][0]["blocks"].as_array().unwrap();
            assert_eq!(blocks[3]["dualWith"], "b1");
            let copy = blocks.last().unwrap();
            if both {
                assert_ne!(blocks[4]["id"], "b1");
                assert_eq!(copy["dualWith"], blocks[4]["id"]);
            } else {
                assert!(copy.get("dualWith").is_none());
            }
        }
    }
}

#[test]
fn copy_indexes_full_source_and_historical_exports_with_no_script_write() {
    let path = tempfile::tempdir().unwrap();
    let file = path.path().join("cuts.db");
    let mut db = Store::open(&file).unwrap();
    let mut p = script();
    p["scenes"][0]["productionNumber"] = json!("9A");
    p["scenes"][0]["omitted"] = json!(true);
    let words = format!("{} Café 🎬", "Long passage. ".repeat(120));
    p["scenes"][0]["blocks"][1]["text"] = json!(words);
    let mut current = call(&mut db, "save", json!({"project":p}));
    assert_eq!(call(&mut db, "cutSave", save(false)), current);
    assert_eq!(call(&mut db, "cutSave", save(false)), current);
    assert_eq!(
        call(&mut db, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let original = call(&mut db, "cutGet", get());
    assert_eq!(original["omitted"], true);
    let summary = &original["summary"];
    assert_eq!(summary["author"], "Desktop");
    assert_eq!(summary["title"], "First cut");
    assert_eq!(summary["note"], "Scratch\nOnly");
    assert_eq!(summary["index"], 1);
    assert_eq!(summary["count"], 2);
    assert_eq!(summary["version"], 1);
    assert_eq!(summary["shared"], false);
    assert_eq!(summary["owned"], true);
    assert_eq!(summary["remove"], false);
    assert_eq!(summary["excerpt"].as_str().unwrap().chars().count(), 160);
    assert_eq!(
        original["characters"],
        json!([
        {"id":"a","name":"Rain","color":"#012345"},
        {"id":"b","name":"Snow","color":"#123456"}])
    );
    assert_eq!(
        original["blocks"],
        json!(&p["scenes"][0]["blocks"].as_array().unwrap()[1..3])
    );
    current["characters"][0]["name"] = json!("Rain today");
    current["scenes"][0]["omitted"] = json!(false);
    current["scenes"][0]["title"] = json!("Arrival");
    current["scenes"][0]["blocks"][1]["text"] = json!("No more trains.");
    call(&mut db, "save", json!({"project":current}));
    drop(db);
    let mut db = Store::open(&file).unwrap();
    assert_eq!(call(&mut db, "cutGet", get()), original);
    for query in [
        "",
        "SCRATCH",
        "First",
        "Desktop",
        "Departure",
        "CAFÉ 🎬",
        "quietly",
    ] {
        assert_eq!(
            call(&mut db, "cutList", json!({"id":"p","query":query})),
            json!([summary])
        );
    }
    for query in ["Arrival", "No more trains", "Before", "No notes here"] {
        assert_eq!(
            call(&mut db, "cutList", json!({"id":"p","query":query})),
            json!([])
        );
    }
    for format in ["plain", "fountain"] {
        let out = call(
            &mut db,
            "cutExport",
            json!({"id":"p","cutId":KEY,"format":format}),
        );
        let text = out["text"].as_str().unwrap();
        assert!(text.contains(&words));
        assert!(text.to_lowercase().contains("rain"));
        for value in ["Scratch", "today", "Before", "Stop.", "Fast", "Stay"] {
            assert!(!text.contains(value));
        }
    }
    let json = call(
        &mut db,
        "export",
        json!({"format":"json","project":current}),
    );
    for value in ["Scratch", KEY, "First cut", "Café"] {
        assert!(!json.as_str().unwrap().contains(value));
    }
    assert_eq!(
        db.call("cutSave", save(false)).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn cut_rechecks_approvals_and_links_exactly_once_and_survives_undo() {
    let mut db = Store::open(":memory:").unwrap();
    let before = setup(&mut db);
    let edited = call(&mut db, "cutSave", save(true));
    assert_eq!(edited["revision"], 2);
    assert_eq!(
        edited["scenes"][0]["choices"],
        before["scenes"][0]["choices"]
    );
    assert_eq!(edited["scenes"][0]["blocks"].as_array().unwrap().len(), 2);
    let meta = &edited["scenes"][0]["blocks"][1]["meta"];
    assert_eq!(meta["status"], "review");
    assert_eq!(meta["voice"], "pickup");
    assert_eq!(meta["translations"]["de"]["status"], "review");
    assert!(edited["facts"][0]["events"][0]["blockId"].is_null());
    assert_eq!(call(&mut db, "cutSave", save(true)), edited);
    let snapshot = call(&mut db, "cutGet", get());
    assert_eq!(snapshot["blocks"][0]["id"], "b1");
    assert_eq!(snapshot["summary"]["revision"], 1);
    assert_eq!(snapshot["summary"]["remove"], true);
    assert_eq!(
        call(&mut db, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let undo = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(undo["scenes"], before["scenes"]);
    assert_eq!(undo["facts"], before["facts"]);
    assert_eq!(call(&mut db, "cutGet", get()), snapshot);
    let mut req = insert(1);
    req["revision"] = json!(3);
    req["mode"] = json!("restore");
    req.as_object_mut().unwrap().remove("destination");
    assert_eq!(call(&mut db, "cutInsertPreview", req)["canApply"], false);
}

#[test]
fn failed_revision_rolls_back_cut_and_index() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("cuts.db");
    let mut db = Store::open(&file).unwrap();
    let before = setup(&mut db);
    let diagnostic = Connection::open(&file).unwrap();
    diagnostic
        .execute_batch(
            "CREATE TRIGGER reject_revision BEFORE INSERT ON revisions
         BEGIN SELECT RAISE(ABORT,'simulated write failure'); END;",
        )
        .unwrap();
    assert_eq!(
        db.call("cutSave", save(true)).unwrap_err().code(),
        "storage"
    );
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), before);
    assert_eq!(call(&mut db, "cutList", json!({"id":"p"})), json!([]));
    diagnostic
        .execute_batch("DROP TRIGGER reject_revision")
        .unwrap();
    call(&mut db, "cutSave", save(true));
    diagnostic
        .execute("UPDATE cuts SET start_index=0", [])
        .unwrap();
    assert_eq!(db.call("cutGet", get()).unwrap_err().code(), "storage");
}

#[test]
fn strict_fields_ranges_versions_and_archived_only_delete() {
    let mut db = Store::open(":memory:").unwrap();
    let before = setup(&mut db);
    for (field, bad) in [
        ("acknowledge", json!(false)),
        ("cutId", json!("invalid")),
        ("sceneId", json!("wrong")),
        ("blockIds", json!([])),
        ("blockIds", json!(["b1", "b1"])),
        ("blockIds", json!(["a1", "c1"])),
        ("blockIds", json!(["c1", "b1"])),
        ("blockIds", json!(["continue"])),
        ("author", json!("Not me")),
        ("title", json!(" ")),
        ("title", json!("a\nb")),
        ("title", json!("🎬".repeat(121))),
        ("note", json!("x".repeat(2049))),
        ("note", json!("\u{7}")),
    ] {
        let mut req = save(true);
        req[field] = bad;
        assert_eq!(
            db.call("cutSave", req).unwrap_err().code(),
            "invalid",
            "{field}"
        );
    }
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), before);
    assert_eq!(call(&mut db, "cutList", json!({"id":"p"})), json!([]));
    let mut accepted = save(false);
    accepted["title"] = json!("🎬".repeat(120));
    accepted["note"] = json!("é".repeat(2048));
    call(&mut db, "cutSave", accepted);
    let mut delete = json!({"id":"p","cutId":KEY,"version":1,"acknowledge":true});
    assert_eq!(
        db.call("cutDelete", delete.clone()).unwrap_err().code(),
        "invalid"
    );
    let updated = call(&mut db, "cutUpdate", update(1, true, true));
    assert_eq!(updated["version"], 2);
    assert_eq!(updated["archived"], true);
    assert_eq!(call(&mut db, "cutList", json!({"id":"p"})), json!([]));
    assert_eq!(
        call(
            &mut db,
            "cutList",
            json!({"id":"p","archived":true,"query":"Revise"})
        ),
        json!([updated])
    );
    assert_eq!(
        db.call("cutUpdate", update(1, false, false))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        db.call("cutDelete", delete.clone()).unwrap_err().code(),
        "conflict"
    );
    for action in ["cutInsertApply", "cutInsertPreview"] {
        assert_eq!(db.call(action, insert(1)).unwrap_err().code(), "conflict");
        assert_eq!(db.call(action, insert(2)).unwrap_err().code(), "invalid");
    }
    call(&mut db, "cutUpdate", update(2, true, false));
    for (field, value) in [
        ("destination", json!(["s", null])),
        ("bindings", json!([["a", "b"]])),
    ] {
        let mut malformed = insert(3);
        malformed[field] = value;
        assert_eq!(
            db.call("cutInsertPreview", malformed).unwrap_err().code(),
            "invalid"
        );
    }
    assert_eq!(
        call(&mut db, "cutInsertPreview", insert(3))["canApply"],
        true
    );
    call(&mut db, "cutUpdate", update(3, true, true));
    delete["version"] = json!(4);
    delete["acknowledge"] = json!(false);
    assert_eq!(
        db.call("cutDelete", delete.clone()).unwrap_err().code(),
        "invalid"
    );
    delete["acknowledge"] = json!(true);
    assert!(call(&mut db, "cutDelete", delete).is_null());
    assert_eq!(db.call("cutGet", get()).unwrap_err().code(), "not_found");
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), before);
}

#[test]
fn private_per_principal_and_only_shared_cuts_are_visible_to_other_editors() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let users = [
        ("Owner", Role::Admin),
        ("Writer", Role::Editor),
        ("Guest", Role::Editor),
        ("Read", Role::Reviewer),
        ("Outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    for action in ACTIONS {
        assert_eq!(
            db.workspace_call(Some(&users[3]), action, get())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.workspace_call(Some(&users[1]), "cutSave", save(false))
        .unwrap();
    for account in [None, Some(&users[0])] {
        assert_eq!(
            db.workspace_call(account, "cutList", json!({"id":"p"}))
                .unwrap(),
            json!([])
        );
    }
    assert_eq!(call(&mut db, "cutList", json!({"id":"p"})), json!([]));
    let mut another = save(false);
    another["cutId"] = json!(Uuid::new_v4().to_string());
    db.workspace_call(None, "cutSave", another).unwrap();
    let library = db
        .workspace_call(None, "cutList", json!({"id":"p"}))
        .unwrap();
    assert_eq!(library.as_array().unwrap().len(), 1);
    assert_eq!(library[0]["author"], "Shared workspace");
    assert_eq!(library[0]["shared"], false);
    assert_eq!(library[0]["owned"], true);

    db.enable_project_access().unwrap();
    let acl = json!({"id":"p","owner":null,"version":0,"members":[
        {"username":"Writer","access":"editor"},{"username":"Guest","access":"reviewer"},
        {"username":"Read","access":"reviewer"}]});
    db.managed_call(&users[0], &users, "updateProjectAccess", acl)
        .unwrap();
    assert_eq!(
        db.managed_call(&users[1], &users, "cutList", json!({"id":"p"}))
            .unwrap(),
        json!([])
    );
    for action in ACTIONS {
        for actor in &users[2..] {
            assert_eq!(
                db.managed_call(actor, &users, action, get())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    let key = Uuid::new_v4().to_string();
    let mut create = save(false);
    create["cutId"] = json!(key);
    db.managed_call(&users[1], &users, "cutSave", create)
        .unwrap();
    let managed = |db: &mut Store, index: usize, action: &str, mut req: Value| {
        req["cutId"] = json!(key);
        db.managed_call(&users[index], &users, action, req)
    };
    for action in [
        "cutGet",
        "cutExport",
        "cutUpdate",
        "cutInsertPreview",
        "cutInsertApply",
    ] {
        let payload = if action == "cutUpdate" {
            update(1, true, false)
        } else {
            get()
        };
        assert_eq!(
            managed(&mut db, 0, action, payload).unwrap_err().code(),
            "not_found"
        );
    }
    managed(&mut db, 1, "cutUpdate", update(1, true, false)).unwrap();
    let details = managed(&mut db, 0, "cutGet", get()).unwrap();
    assert_eq!(details["summary"]["owned"], false);
    assert_eq!(details["summary"]["author"], "Writer");
    assert_eq!(
        managed(&mut db, 0, "cutUpdate", update(2, false, true))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    managed(&mut db, 0, "cutInsertPreview", insert(2)).unwrap();
    managed(&mut db, 1, "cutUpdate", update(2, false, false)).unwrap();
    assert_eq!(
        managed(&mut db, 0, "cutInsertApply", insert(2))
            .unwrap_err()
            .code(),
        "not_found"
    );
    managed(&mut db, 1, "cutUpdate", update(3, true, false)).unwrap();
    let edited = managed(&mut db, 0, "cutInsertApply", insert(4)).unwrap();
    assert_eq!(edited["revision"], 2);
    assert_eq!(edited["scenes"][0]["blocks"].as_array().unwrap().len(), 6);
    assert_eq!(
        managed(&mut db, 1, "cutGet", get()).unwrap()["summary"]["owned"],
        true
    );
    db.managed_call(&users[0], &users, "archive", json!({"id":"p","revision":2}))
        .unwrap();
    for action in ACTIONS {
        assert_eq!(
            managed(&mut db, 0, action, get()).unwrap_err().code(),
            "forbidden"
        );
    }
}

#[test]
fn cross_connection_and_cross_project_changes_never_retarget_cuts() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("cuts.db");
    let mut db = Store::open(&file).unwrap();
    let mut db2 = Store::open(&file).unwrap();
    let mut original = setup(&mut db);
    let mut other = script();
    other["id"] = json!("q");
    call(&mut db, "save", json!({"project":other}));
    call(&mut db, "cutSave", save(false));
    assert_eq!(
        db2.call("cutGet", json!({"id":"q","cutId":KEY}))
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(call(&mut db2, "cutList", json!({"id":"q"})), json!([]));
    call(&mut db2, "cutUpdate", update(1, true, false));
    assert_eq!(
        db.call("cutUpdate", update(1, false, true))
            .unwrap_err()
            .code(),
        "conflict"
    );
    original["title"] = json!("Another edit");
    call(&mut db, "save", json!({"project":original}));
    let mut stale = save(true);
    stale["cutId"] = json!(Uuid::new_v4().to_string());
    assert_eq!(db2.call("cutSave", stale).unwrap_err().code(), "conflict");
    assert_eq!(
        db2.call("cutInsertApply", insert(2)).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        call(&mut db2, "cutList", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    call(&mut db2, "archive", json!({"id":"p","revision":2}));
    for action in ACTIONS {
        assert_eq!(db.call(action, get()).unwrap_err().code(), "not_found");
    }
    call(&mut db, "unarchive", json!({"id":"p","revision":3}));
    assert_eq!(call(&mut db2, "cutGet", get())["summary"]["version"], 2);
}

#[test]
fn capacity_counts_archived_sources_and_is_reclaimed_on_confirmed_deletion() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    call(&mut db, "cutSave", save(false));
    call(&mut db, "cutUpdate", update(1, false, true));
    let mut req = save(false);
    for _ in 1..500 {
        req["cutId"] = json!(Uuid::new_v4().to_string());
        call(&mut db, "cutSave", req.clone());
    }
    req["cutId"] = json!(Uuid::new_v4().to_string());
    req["remove"] = json!(true);
    req["acknowledge"] = json!(true);
    assert_eq!(
        db.call("cutSave", req.clone()).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(call(&mut db, "get", json!({"id":"p"}))["revision"], 1);
    call(
        &mut db,
        "cutDelete",
        json!({"id":"p","cutId":KEY,"version":2,"acknowledge":true}),
    );
    assert_eq!(call(&mut db, "cutSave", req)["revision"], 2);
}
