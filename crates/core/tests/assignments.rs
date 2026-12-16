use plotema_core::{Account, Role, Store, backup};
use serde_json::{Value, json};

fn project() -> Value {
    let scenes:Vec<_>=["one","two","three"].iter().map(|key|json!({
        "id":key,"title":key,"heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]
    })).collect();
    json!({"id":"p","title":"The last train","revision":0,"updatedAt":0,"characters":[],"scenes":scenes})
}
fn init(db: &mut Store) -> Value {
    db.call("save", json!({"project":project()})).unwrap()
}
fn request(revision: i64) -> Value {
    json!({"id":"p","revision":revision})
}
fn change(targets: &[(&str, i64)], fields: Value) -> Value {
    let mut v = request(1);
    v["edit"] = fields;
    v["edit"]["scenes"] = json!(
        targets
            .iter()
            .map(|(id, version)| json!({"id":id,"version":version}))
            .collect::<Vec<_>>()
    );
    v
}
fn list(db: &mut Store) -> Value {
    db.call("sceneAssignments", request(1)).unwrap()["entries"].clone()
}

fn brief(revision: i64) -> Value {
    json!({"id":"p","revision":revision,"sceneId":"one"})
}
fn history(version: i64) -> Value {
    json!({"id":"p","revision":1,"sceneId":"one","version":version})
}

#[test]
fn current_brief_tracks_real_edits_and_history_pages_are_bound_to_both_versions() {
    let mut db = Store::open(":memory:").unwrap();
    let p = init(&mut db);
    assert_eq!(
        db.call("sceneBrief", brief(1)).unwrap(),
        json!({"assignment":null})
    );
    for i in 0..16 {
        let edit = change(
            &[("one", i)],
            json!({"writer":"Mara","brief":format!("Draft {}",i+1)}),
        );
        db.call("assignScenes", edit).unwrap();
    }
    db.call(
        "assignScenes",
        change(&[("one", 16)], json!({"writer":"Mara"})),
    )
    .unwrap();
    let one = list(&mut db)["one"].clone();
    assert_eq!(one["version"], 16);
    assert_eq!(
        db.call("sceneBrief", brief(1)).unwrap(),
        json!({"assignment":one})
    );
    let mut check = brief(1);
    check["knownVersion"] = json!(16);
    assert_eq!(
        db.call("sceneBrief", check.clone()).unwrap(),
        json!({"unchanged":true})
    );
    let page = db.call("assignmentHistory", history(16)).unwrap();
    assert_eq!(page["more"], true);
    assert_eq!(page["entries"].as_array().unwrap().len(), 12);
    for (index, item) in page["entries"].as_array().unwrap().iter().enumerate() {
        assert_eq!(item["version"], 15 - index);
        assert_eq!(item["revision"], 1);
        assert!(item["changedAt"].as_i64().unwrap() > 0);
        assert_eq!(item["author"], "Desktop");
        assert_eq!(item["brief"], format!("Draft {}", 15 - index));
    }
    let mut older = history(16);
    older["before"] = json!(4);
    let last = db.call("assignmentHistory", older.clone()).unwrap();
    assert_eq!(last["more"], false);
    assert_eq!(last["entries"].as_array().unwrap().len(), 3);
    assert_eq!(last["entries"][2]["version"], 1);
    for cursor in [-1, 0, 17] {
        let mut invalid = history(16);
        invalid["before"] = json!(cursor);
        assert_eq!(
            db.call("assignmentHistory", invalid).unwrap_err().code(),
            "invalid"
        );
    }
    db.call(
        "assignScenes",
        change(&[("one", 16)], json!({"writer":"","brief":""})),
    )
    .unwrap();
    assert_eq!(
        db.call("assignmentHistory", older).unwrap_err().code(),
        "conflict"
    );
    let cleared = db.call("sceneBrief", check).unwrap();
    assert_eq!(cleared["assignment"]["version"], 17);
    assert_eq!(cleared["assignment"]["brief"], "");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    let mut next = p;
    next["scenes"][0]["title"] = json!("Station");
    db.call("save", json!({"project":next})).unwrap();
    assert_eq!(
        db.call("sceneBrief", brief(1)).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        db.call("assignmentHistory", history(17))
            .unwrap_err()
            .code(),
        "conflict"
    );
}

#[test]
fn a_legacy_assignment_survives_its_first_edit_and_a_round_trip_without_inventing_dates() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("live");
    let mut db = Store::open(&file).unwrap();
    init(&mut db);
    db.call(
        "assignScenes",
        change(&[("one", 0)], json!({"brief":"Keep the bell."})),
    )
    .unwrap();
    drop(db);
    rusqlite::Connection::open(&file)
        .unwrap()
        .execute("DROP TABLE assignment_history", [])
        .unwrap();
    let old = dir.path().join("old.backup");
    backup::create(&file, &old).unwrap();
    let mut db = Store::open(&file).unwrap();
    db.call(
        "assignScenes",
        change(&[("one", 1)], json!({"brief":"Listen."})),
    )
    .unwrap();
    db.call(
        "assignScenes",
        change(&[("one", 2)], json!({"writer":"Jay"})),
    )
    .unwrap();
    let saved = db.call("assignmentHistory", history(3)).unwrap();
    assert_eq!(saved["entries"][1]["brief"], "Keep the bell.");
    assert_eq!(saved["entries"][1]["changedAt"], Value::Null);
    assert_eq!(saved["entries"][1]["revision"], Value::Null);
    assert_eq!(saved["entries"][0]["brief"], "Listen.");
    drop(db);
    let archive = dir.path().join("new.backup");
    let copy = dir.path().join("copy");
    let meta = backup::create(&file, &archive).unwrap();
    backup::restore(&archive, &copy, Some(&meta.sha256), false).unwrap();
    assert_eq!(
        Store::open(&copy)
            .unwrap()
            .call("assignmentHistory", history(3))
            .unwrap(),
        saved
    );
    rusqlite::Connection::open(&file)
        .unwrap()
        .execute("DROP TABLE scene_assignments", [])
        .unwrap();
    assert!(backup::create(&file, &dir.path().join("broken.backup")).is_err());
}

#[test]
fn independent_changes_and_overlapping_batches_compare_only_selected_versions() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("project");
    let mut a = Store::open(&file).unwrap();
    let mut b = Store::open(&file).unwrap();
    let script = init(&mut a);
    assert_eq!(list(&mut b), json!({}));
    let one = change(
        &[("one", 0)],
        json!({"writer":"  Alex  ","brief":"A pause.\nThen departure.","urgent":true}),
    );
    a.call("assignScenes", one.clone()).unwrap();
    let two = change(&[("two", 0)], json!({"writer":"Kit"}));
    b.call("assignScenes", two).unwrap();
    let current = list(&mut a);
    assert_eq!(current["one"]["writer"], "Alex");
    assert_eq!(current["two"]["writer"], "Kit");
    let stale = change(
        &[("two", 1), ("three", 0), ("one", 0)],
        json!({"writer":"Joe"}),
    );
    assert_eq!(
        b.call("assignScenes", stale).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(list(&mut a), current);
    let due = change(&[("one", 1), ("two", 1)], json!({"deadline":"2028-02-29"}));
    let next = a.call("assignScenes", due).unwrap();
    assert_eq!(
        next["entries"]["one"],
        json!({"writer":"Alex","deadline":"2028-02-29","version":2,"urgent":true,
        "brief":"A pause.\nThen departure.","author":"Desktop"})
    );
    assert_eq!(next["entries"]["two"]["writer"], "Kit");
    let clear = change(
        &[("one", 2)],
        json!({"writer":"","deadline":"","urgent":false,"brief":""}),
    );
    b.call("assignScenes", clear).unwrap();
    assert_eq!(a.call("assignScenes", one).unwrap_err().code(), "conflict");
    let noop = change(&[("one", 3), ("three", 0)], json!({"urgent":false}));
    let after = a.call("assignScenes", noop).unwrap();
    assert_eq!(after["entries"]["one"]["version"], 3);
    assert!(after["entries"].get("three").is_none());
    assert_eq!(b.call("get", json!({"id":"p"})).unwrap(), script);
}

#[test]
fn scene_identity_survives_reordering_omission_and_restoration_without_stale_writes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = init(&mut db);
    let cmd = change(&[("one", 0)], json!({"writer":"@sam"}));
    db.call("assignScenes", cmd.clone()).unwrap();
    p["scenes"].as_array_mut().unwrap().reverse();
    p["scenes"][2]["omitted"] = json!(true);
    p["scenes"][2]["productionNumber"] = json!("4");
    let mut next = db.call("save", json!({"project":p})).unwrap();
    assert_eq!(
        db.call("sceneAssignments", request(1)).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(db.call("assignScenes", cmd).unwrap_err().code(), "conflict");
    assert_eq!(
        db.call("sceneAssignments", request(2)).unwrap()["entries"],
        json!({})
    );
    let mut omitted = history(1);
    omitted["revision"] = json!(2);
    assert_eq!(
        db.call("sceneBrief", brief(2)).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(
        db.call("assignmentHistory", omitted).unwrap_err().code(),
        "invalid"
    );
    let mut update = change(&[("one", 1)], json!({"urgent":true}));
    update["revision"] = json!(2);
    assert_eq!(
        db.call("assignScenes", update).unwrap_err().code(),
        "invalid"
    );
    next["scenes"][2]["omitted"] = json!(false);
    db.call("save", json!({"project":next})).unwrap();
    assert_eq!(
        db.call("sceneAssignments", request(3)).unwrap()["entries"]["one"]["writer"],
        "@sam"
    );
    db.call("archive", request(3)).unwrap();
    assert!(db.call("sceneAssignments", request(3)).is_err());
}

#[test]
fn reject_invalid_dates_identifiers_and_untrusted_attribution() {
    let mut db = Store::open(":memory:").unwrap();
    init(&mut db);
    for data in [
        json!({}),
        json!({"deadline":"2027-02-29"}),
        json!({"deadline":"2028-13-03"}),
        json!({"writer":"L\nM"}),
        json!({"brief":"É".repeat(1001)}),
        json!({"writer":"J".repeat(81)}),
        json!({"writer":"J","author":"Someone else"}),
        json!({"brief":"a\u{0}"}),
    ] {
        assert!(
            db.call("assignScenes", change(&[("one", 0)], data))
                .is_err()
        );
    }
    for targets in [
        vec![],
        vec![("one", 0), ("one", 0)],
        vec![("missing", 0)],
        vec![("one", -1)],
    ] {
        assert!(
            db.call("assignScenes", change(&targets, json!({"writer":"Sam"})))
                .is_err()
        );
    }
    assert!(
        db.call(
            "sceneAssignments",
            change(&[("one", 0)], json!({"writer":"Sam"}))
        )
        .is_err()
    );
    assert!(db.call("assignScenes", request(1)).is_err());
    assert_eq!(list(&mut db), json!({}));
}

#[test]
fn permissions_and_attribution_follow_the_editor_and_never_the_assignment_label() {
    let mut db = Store::open(":memory:").unwrap();
    let users = [
        ("kit", Role::Admin),
        ("alex", Role::Editor),
        ("jay", Role::Editor),
        ("pat", Role::Reviewer),
    ]
    .map(|(username, role)| Account {
        username: username.into(),
        display_name: format!("Actor {username}"),
        role,
    });
    db.enable_project_access().unwrap();
    db.managed_call(&users[1], &users, "save", json!({"project":project()}))
        .unwrap();
    let cmd = change(&[("one", 0)], json!({"writer":"@jay"}));
    let out = db
        .managed_call(&users[1], &users, "assignScenes", cmd.clone())
        .unwrap();
    assert_eq!(out["entries"]["one"]["author"], "Actor alex");
    let check = |db: &mut Store, i: usize| {
        for (action, payload) in [
            ("sceneBrief", brief(1)),
            ("assignmentHistory", history(1)),
            ("assignScenes", cmd.clone()),
            ("sceneAssignments", request(1)),
        ] {
            assert_eq!(
                db.managed_call(&users[i], &users, action, payload)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    };
    check(&mut db, 2);
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        db.managed_call(
            &users[1],
            &users,
            "updateProjectAccess",
            json!({"id":"p","version":version,"owner":"alex",
            "members":[{"username":"jay","access":access},{"username":"pat","access":"reviewer"}]}),
        )
        .unwrap();
        check(&mut db, 3);
        if version == 1 {
            assert_eq!(
                db.managed_call(&users[2], &users, "sceneAssignments", request(1))
                    .unwrap(),
                out
            );
        }
    }
    check(&mut db, 2);
    assert_eq!(
        db.managed_call(&users[0], &users, "sceneAssignments", request(1))
            .unwrap(),
        out
    );
}

#[test]
fn current_and_legacy_backups_restore_but_missing_predecessors_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let path = |s: &str| dir.path().join(s);
    let mut db = Store::open(path("live")).unwrap();
    init(&mut db);
    db.call(
        "assignScenes",
        change(&[("two", 0)], json!({"brief":"Quiet."})),
    )
    .unwrap();
    let records = list(&mut db);
    drop(db);
    let reopen = |key: &str| {
        let f = path(&format!("{key}.backup"));
        let meta = backup::create(&path("live"), &f).unwrap();
        backup::restore(&f, &path(key), Some(&meta.sha256), false).unwrap();
        Store::open(path(key)).unwrap()
    };
    assert_eq!(list(&mut reopen("new")), records);
    rusqlite::Connection::open(path("live"))
        .unwrap()
        .execute_batch("DROP TABLE assignment_history; DROP TABLE scene_assignments")
        .unwrap();
    assert_eq!(list(&mut reopen("old")), json!({}));
    rusqlite::Connection::open(path("old"))
        .unwrap()
        .execute("DROP TABLE draft_reviews", [])
        .unwrap();
    assert!(backup::create(&path("old"), &path("bad.backup")).is_err());
}
