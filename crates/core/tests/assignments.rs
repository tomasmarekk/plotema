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
        .execute_batch("DROP TABLE scene_reviews; DROP TABLE assignment_history")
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
            ("planDeadlines", plan(&[("one", 1)])),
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
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments",
        )
        .unwrap();
    assert_eq!(list(&mut reopen("old")), json!({}));
    rusqlite::Connection::open(path("old"))
        .unwrap()
        .execute("DROP TABLE draft_reviews", [])
        .unwrap();
    assert!(backup::create(&path("old"), &path("bad.backup")).is_err());
}

fn plan(scenes: &[(&str, i64)]) -> Value {
    change(
        scenes,
        json!({"plan":{"start":"2028-02-25","days":31,"limit":1}}),
    )
}

#[test]
fn preview_observes_each_writers_calendar_in_script_order_and_keeps_briefs() {
    let mut db = Store::open(":memory:").unwrap();
    let original = init(&mut db);
    db.call(
        "assignScenes",
        change(
            &[("one", 0)],
            json!({"writer":"Zoë","deadline":"2028-02-26","urgent":true,"brief":"Rain."}),
        ),
    )
    .unwrap();
    db.call(
        "assignScenes",
        change(
            &[("two", 0)],
            json!({"writer":"ZOE\u{308}","deadline":"2028-02-25"}),
        ),
    )
    .unwrap();
    db.call(
        "assignScenes",
        change(
            &[("three", 0)],
            json!({"writer":"Mara","deadline":"2028-02-25"}),
        ),
    )
    .unwrap();
    let before = list(&mut db);
    let mut cmd = plan(&[("two", 1), ("three", 1), ("one", 1)]);
    let proposal = db.call("planDeadlines", cmd.clone()).unwrap();
    assert_eq!(
        proposal["deadlines"],
        json!({"one":"2028-02-25","two":"2028-02-28","three":"2028-02-25"})
    );
    assert_eq!(list(&mut db), before);
    cmd["edit"]["plan"]["deadlines"] = proposal["deadlines"].clone();
    let saved = db.call("assignScenes", cmd).unwrap();
    let entries = &saved["entries"];
    assert_eq!(
        entries["one"],
        json!({"writer":"Zoë","version":2,"urgent":true,"deadline":"2028-02-25","brief":"Rain.","author":"Desktop"})
    );
    assert_eq!(entries["two"]["deadline"], "2028-02-28");
    assert_eq!(entries["three"], before["three"]);
    let old = db.call("assignmentHistory", history(2)).unwrap();
    assert_eq!(old["entries"][0]["deadline"], "2028-02-26");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
}

#[test]
fn another_editors_reservation_can_invalidate_the_whole_preview_without_touching_selected_scenes() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("project");
    let mut a = Store::open(&file).unwrap();
    let mut b = Store::open(&file).unwrap();
    init(&mut a);
    let mut cmd = plan(&[("one", 0), ("two", 0)]);
    let proposal = a.call("planDeadlines", cmd.clone()).unwrap();
    assert_eq!(
        proposal["deadlines"],
        json!({"one":"2028-02-25","two":"2028-02-28"})
    );
    b.call(
        "assignScenes",
        change(&[("three", 0)], json!({"deadline":"2028-02-28"})),
    )
    .unwrap();
    let before = list(&mut a);
    cmd["edit"]["plan"]["deadlines"] = proposal["deadlines"].clone();
    assert_eq!(
        a.call("assignScenes", cmd.clone()).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(list(&mut b), before);
    let next = a
        .call("planDeadlines", plan(&[("one", 0), ("two", 0)]))
        .unwrap();
    assert_eq!(next["deadlines"]["two"], "2028-02-29");
    cmd["edit"]["plan"]["deadlines"] = next["deadlines"].clone();
    b.call(
        "assignScenes",
        change(&[("three", 1)], json!({"brief":"Only a note"})),
    )
    .unwrap();
    let applied = a.call("assignScenes", cmd).unwrap();
    assert_eq!(applied["entries"]["two"]["deadline"], "2028-02-29");
    assert_eq!(applied["entries"]["three"]["brief"], "Only a note");
    assert_eq!(
        a.call("planDeadlines", plan(&[("one", 0)]))
            .unwrap_err()
            .code(),
        "conflict"
    );
}

#[test]
fn work_days_limits_and_final_scenes_are_independent_of_time_zones() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][2]["status"] = json!("final");
    db.call("save", json!({"project":p})).unwrap();
    db.call(
        "assignScenes",
        change(&[("three", 0)], json!({"deadline":"2028-02-27"})),
    )
    .unwrap();
    let mut cmd = plan(&[("one", 0), ("two", 0)]);
    cmd["edit"]["plan"]["days"] = json!(64);
    let preview =
        |db: &mut Store, cmd: Value| db.call("planDeadlines", cmd).unwrap()["deadlines"].clone();
    assert_eq!(
        preview(&mut db, cmd.clone()),
        json!({"one":"2028-02-27","two":"2028-03-05"})
    );
    cmd["edit"]["plan"]["limit"] = json!(2);
    assert_eq!(
        preview(&mut db, cmd.clone()),
        json!({"one":"2028-02-27","two":"2028-02-27"})
    );
    assert!(db.call("planDeadlines", plan(&[("three", 1)])).is_err());
    cmd["edit"]["plan"] = json!({"days":1,"start":"2028-12-31","limit":1});
    assert_eq!(
        preview(&mut db, cmd),
        json!({"one":"2029-01-01","two":"2029-01-08"})
    );
}

#[test]
fn malformed_unreviewed_and_out_of_range_plans_write_nothing() {
    let mut db = Store::open(":memory:").unwrap();
    init(&mut db);
    let valid = plan(&[("one", 0), ("two", 0)]);
    assert!(db.call("assignScenes", valid.clone()).is_err());
    for (field, value) in [
        ("start", json!("2027-02-29")),
        ("start", json!("9999-12-31")),
        ("start", json!("0999-01-01")),
        ("days", json!(0)),
        ("days", json!(128)),
        ("limit", json!(0)),
        ("limit", json!(101)),
        ("deadlines", json!({"one":"2028-02-25"})),
        ("unknown", json!(1)),
    ] {
        let mut v = valid.clone();
        v["edit"]["plan"][field] = value;
        assert!(db.call("planDeadlines", v.clone()).is_err());
        assert!(db.call("assignScenes", v).is_err());
    }
    let mut mixed = valid;
    mixed["edit"]["writer"] = json!("Sam");
    assert!(db.call("planDeadlines", mixed.clone()).is_err());
    mixed["edit"]["plan"]["deadlines"] = json!({"one":"2028-02-25","two":"2028-02-28"});
    assert!(db.call("assignScenes", mixed).is_err());
    for targets in [vec![], vec![("one", 0), ("one", 0)], vec![("absent", 0)]] {
        assert!(db.call("planDeadlines", plan(&targets)).is_err());
    }
    assert!(
        db.call(
            "planDeadlines",
            change(&[("one", 0)], json!({"writer":"Sam"}))
        )
        .is_err()
    );
    assert_eq!(list(&mut db), json!({}));
}

fn inbox() -> Value {
    json!({"today":"2028-02-25","writer":"all","filter":"all","order":"deadline","query":"","page":0})
}

fn open_assigned(id: &str, scene: &str, revision: i64, version: i64) -> Value {
    json!({"id":id,"sceneId":scene,"revision":revision,"version":version})
}

#[test]
fn writing_inbox_joins_the_correct_project_orders_deadlines_and_searches_only_open_work() {
    let mut db = Store::open(":memory:").unwrap();
    let p = init(&mut db);
    let mut other = project();
    other["id"] = json!("q");
    other["scenes"][0]["title"] = json!("In the water");
    other["scenes"][0]["blocks"] =
        json!([{"id":"line","kind":"action","speaker":"","text":"Not for search."}]);
    let other = db.call("save", json!({"project":other})).unwrap();
    db.call(
        "assignScenes",
        change(
            &[("one", 0)],
            json!({"writer":"Zoë","deadline":"2028-02-25"}),
        ),
    )
    .unwrap();
    db.call(
        "assignScenes",
        change(&[("two", 0)], json!({"deadline":"2028-02-24"})),
    )
    .unwrap();
    db.call(
        "assignScenes",
        change(&[("three", 0)], json!({"brief":"Wait for morning."})),
    )
    .unwrap();
    let mut assign = change(
        &[("one", 0)],
        json!({"writer":"ZOE\u{308}","deadline":"2028-03-03","urgent":true}),
    );
    assign["id"] = json!("q");
    db.call("assignScenes", assign).unwrap();
    let mut req = inbox();
    let board = db.call("writingInbox", req.clone()).unwrap();
    assert_eq!(
        board["counts"],
        json!({"all":4,"late":1,"today":1,"week":1,"urgent":1,"undated":1})
    );
    assert_eq!(board["projects"].as_array().unwrap().len(), 2);
    assert_eq!(board["writers"], json!(["Zoë"]));
    assert_eq!(board["items"][0]["sceneId"], "two");
    assert_eq!(board["items"][1]["id"], "p");
    assert_eq!(board["items"][2]["id"], "q");
    assert_eq!(board["items"][2]["words"], 3);
    assert_eq!(board["items"][3]["brief"], "Wait for morning.");
    assert!(!board.to_string().contains("Not for search"));
    for (filter, id) in [
        ("week", "q"),
        ("urgent", "q"),
        ("late", "p"),
        ("today", "p"),
        ("undated", "p"),
    ] {
        req["filter"] = json!(filter);
        let result = db.call("writingInbox", req.clone()).unwrap();
        assert_eq!(result["total"], 1);
        assert_eq!(result["items"][0]["id"], id);
    }
    req["filter"] = json!("all");
    req["writer"] = json!("writer:ZOË");
    assert_eq!(db.call("writingInbox", req.clone()).unwrap()["total"], 2);
    req["writer"] = json!("unassigned");
    assert_eq!(db.call("writingInbox", req.clone()).unwrap()["total"], 2);
    req["query"] = json!("MORNING");
    assert_eq!(db.call("writingInbox", req.clone()).unwrap()["total"], 1);
    req["projectId"] = json!("q");
    assert_eq!(db.call("writingInbox", req).unwrap()["total"], 0);
    let mut req = inbox();
    req["order"] = json!("priority");
    assert_eq!(
        db.call("writingInbox", req.clone()).unwrap()["items"][0]["id"],
        "q"
    );
    req["query"] = json!("Not for search");
    assert_eq!(db.call("writingInbox", req).unwrap()["total"], 0);
    for script in [p, other] {
        let opened = db
            .call(
                "openAssignment",
                open_assigned(script["id"].as_str().unwrap(), "one", 1, 1),
            )
            .unwrap();
        assert_eq!(opened["project"], script);
    }
}

#[test]
fn inbox_rechecks_the_live_brief_and_invalidates_scene_summaries_after_an_external_save() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("scripts");
    let mut read = Store::open(&file).unwrap();
    let mut write = Store::open(&file).unwrap();
    let mut script = init(&mut write);
    write
        .call(
            "assignScenes",
            change(&[("one", 0)], json!({"writer":"Kit"})),
        )
        .unwrap();
    let board = |db: &mut Store| db.call("writingInbox", inbox()).unwrap();
    assert_eq!(board(&mut read)["total"], 1);
    write
        .call(
            "assignScenes",
            change(&[("two", 0), ("three", 0)], json!({"urgent":true})),
        )
        .unwrap();
    assert_eq!(board(&mut read)["total"], 3);
    write
        .call("assignScenes", change(&[("one", 1)], json!({"writer":""})))
        .unwrap();
    assert_eq!(board(&mut read)["total"], 2);
    for version in [1, 2] {
        assert_eq!(
            read.call("openAssignment", open_assigned("p", "one", 1, version))
                .unwrap_err()
                .code(),
            "conflict"
        );
    }
    script["scenes"][2]["omitted"] = json!(true);
    script["scenes"][2]["productionNumber"] = json!("3");
    script["scenes"][1]["status"] = json!("final");
    let mut revised = write.call("save", json!({"project":script})).unwrap();
    assert_eq!(board(&mut read)["total"], 0);
    for id in ["two", "three"] {
        assert!(
            read.call("openAssignment", open_assigned("p", id, 2, 1))
                .is_err()
        );
    }
    revised["scenes"][1]["status"] = json!("review");
    revised["scenes"][1]["title"] = json!("Night crossing");
    revised["scenes"].as_array_mut().unwrap().swap(0, 1);
    write.call("save", json!({"project":revised})).unwrap();
    let out = board(&mut read);
    assert_eq!(out["items"][0]["position"], 1);
    assert_eq!(out["items"][0]["title"], "Night crossing");
    assert_eq!(out["items"][0]["revision"], 3);
    assert!(
        read.call("openAssignment", open_assigned("p", "two", 1, 1))
            .is_err()
    );
    write.call("archive", request(3)).unwrap();
    assert_eq!(board(&mut read)["projects"], json!([]));
    assert!(
        read.call("openAssignment", open_assigned("p", "two", 3, 1))
            .is_err()
    );
    write.call("unarchive", request(4)).unwrap();
    assert_eq!(board(&mut read)["total"], 1);
    backup::create(&file, &dir.path().join("copy.plotema-backup")).unwrap();
}

#[test]
fn project_visibility_and_account_changes_apply_even_to_cached_inbox_rows() {
    let mut db = Store::open(":memory:").unwrap();
    let people = [
        ("pat", Role::Admin),
        ("kit", Role::Editor),
        ("alex", Role::Editor),
        ("jo", Role::Reviewer),
    ]
    .map(|(username, role)| Account {
        username: username.into(),
        display_name: username.into(),
        role,
    });
    db.enable_project_access().unwrap();
    let mut run = |index: usize, action: &str, payload: Value| {
        db.managed_call(&people[index], &people, action, payload)
    };
    run(1, "save", json!({"project":project()})).unwrap();
    run(
        1,
        "assignScenes",
        change(&[("one", 0)], json!({"writer":"@ALEX","brief":"Opening."})),
    )
    .unwrap();
    let mut mine = inbox();
    mine["writer"] = json!("mine");
    let open = open_assigned("p", "one", 1, 1);
    assert_eq!(run(1, "writingInbox", mine.clone()).unwrap()["total"], 0);
    assert_eq!(run(0, "writingInbox", inbox()).unwrap()["total"], 1);
    assert_eq!(
        run(3, "writingInbox", inbox()).unwrap_err().code(),
        "forbidden"
    );
    for (version, level) in [(0, ""), (1, "editor"), (2, "reviewer"), (3, "")] {
        if version != 0 {
            let members = if level.is_empty() {
                json!([])
            } else {
                json!([{"username":"alex","access":level}])
            };
            run(
                1,
                "updateProjectAccess",
                json!({"id":"p","version":version,"owner":"kit","members":members}),
            )
            .unwrap();
        }
        let board = run(2, "writingInbox", mine.clone()).unwrap();
        let result = run(2, "openAssignment", open.clone());
        if level == "editor" {
            assert_eq!(board["items"][0]["brief"], "Opening.");
            assert_eq!(result.unwrap()["access"], "editor");
        } else {
            assert_eq!(board["total"], 0);
            assert_eq!(board["projects"], json!([]));
            assert_eq!(board["writers"], json!([]));
            assert_eq!(result.unwrap_err().code(), "forbidden");
        }
    }
}

#[test]
fn inbox_pagination_and_filters_are_bounded_and_named_scope_uses_the_session() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let scenes: Vec<_> = (0..85)
        .map(|i| {
            let mut s = p["scenes"][0].clone();
            s["id"] = json!(format!("s{i}"));
            s
        })
        .collect();
    p["scenes"] = json!(scenes);
    db.call("save", json!({"project":p})).unwrap();
    let ids: Vec<_> = scenes
        .iter()
        .map(|s| (s["id"].as_str().unwrap(), 0))
        .collect();
    db.call("assignScenes", change(&ids, json!({"writer":"@kit"})))
        .unwrap();
    let mut req = inbox();
    req["page"] = json!(1000000);
    let last = db.call("writingInbox", req.clone()).unwrap();
    assert_eq!(last["page"], 2);
    assert_eq!(last["items"].as_array().unwrap().len(), 5);
    assert_eq!(last["items"][0]["sceneId"], "s80");
    assert_eq!(last["total"], 85);
    req["writer"] = json!("mine");
    assert!(db.call("writingInbox", req.clone()).is_err());
    let mut user = Account {
        username: "kit".to_owned(),
        display_name: "Kit".to_owned(),
        role: Role::Editor,
    };
    assert_eq!(
        db.workspace_call(Some(&user), "writingInbox", req.clone())
            .unwrap()["total"],
        85
    );
    user.role = Role::Reviewer;
    assert_eq!(
        db.workspace_call(Some(&user), "writingInbox", req)
            .unwrap_err()
            .code(),
        "forbidden"
    );
    for (field, bad) in [
        ("query", json!("a".repeat(161))),
        ("page", json!(-1)),
        ("today", json!("2029-02-29")),
        ("writer", json!("writer:")),
        ("username", json!("kit")),
        ("projectId", json!("../")),
        ("filter", json!("unknown")),
    ] {
        let mut invalid = inbox();
        invalid[field] = bad;
        assert!(db.call("writingInbox", invalid).is_err());
    }
}

fn paged_book(db: &mut Store) {
    let mut sample = project();
    let mut scenes = sample["scenes"].take().as_array().unwrap().clone();
    sample["scenes"] = json!([]);
    sample["characters"] = json!([{"id":"porter","name":"Lee","color":"#117788","description":""}]);
    scenes[1]["omitted"] = json!(true);
    scenes[1]["productionNumber"] = json!("2");
    scenes[2]["status"] = json!("final");
    for i in 4..=96 {
        scenes.push(json!({"id":format!("s{i}"),"title":format!("Train {i}"),"heading":"","synopsis":"","notes":"","status":"draft",
            "blocks":[{"kind":"dialogue","id":format!("line{i}"),"speaker":"porter","text":"Watch the signal."}],"choices":[]}));
    }
    let mut lines = vec![json!({"format":"plotema-script/1","sceneCount":96,"project":sample})];
    lines.extend(scenes);
    db.import_paged(std::io::Cursor::new(
        lines
            .iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\n"),
    ))
    .unwrap();
}
fn page(view: Value) -> Value {
    let mut command = request(1);
    command["view"] = view;
    command["view"]["today"] = json!("2028-02-25");
    command
}

#[test]
fn paged_schedule_resolves_positions_counts_and_only_commits_a_current_batch() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("writing.sqlite3");
    let mut a = Store::open(&path).unwrap();
    paged_book(&mut a);
    let mut b = Store::open(&path).unwrap();
    let find = |db: &mut Store, v| db.call("sceneAssignments", page(v)).unwrap();
    let last = find(&mut a, json!({"locate":"s96"}));
    assert_eq!(last["matches"], 95);
    assert_eq!(last["offset"], 80);
    let task = &last["rows"][14];
    assert_eq!(task["index"], 95);
    assert_eq!(task["words"], 3);
    assert_eq!(task["lines"], 1);
    assert_eq!(task["version"], 0);
    assert!(!last.to_string().contains("Watch the signal"));
    for bad in [
        json!({"offset":1}),
        json!({"filter":"mine"}),
        json!({"ids":["one","one"]}),
        json!({"locate":"two"}),
    ] {
        assert!(a.call("sceneAssignments", page(bad)).is_err());
    }
    let assign = change(
        &[("one", 0), ("s96", 0), ("three", 0)],
        json!({"writer":"@kit","brief":"Rewrite the arrival","urgent":true,"deadline":"2028-02-24"}),
    );
    a.call("assignScenes", assign).unwrap();
    assert_eq!(find(&mut b, json!({"filter":"late"}))["matches"], 2);
    assert_eq!(find(&mut b, json!({"filter":"urgent"}))["matches"], 2);
    assert_eq!(find(&mut b, json!({"filter":"unassigned"}))["matches"], 92);
    assert_eq!(find(&mut b, json!({"query":"REWRITE"}))["matches"], 3);
    let now = b.call("writingInbox", inbox()).unwrap();
    assert_eq!(now["total"], 2);
    assert_eq!(now["items"][1]["words"], 3);
    assert_eq!(now["items"][1]["position"], 96);
    b.call(
        "assignScenes",
        change(&[("s96", 1)], json!({"writer":"@alex"})),
    )
    .unwrap();
    for (target, code) in [("s96", "conflict"), ("two", "invalid"), ("gone", "invalid")] {
        let update = change(
            &[("one", 1), (target, 1)],
            json!({"brief":"New instruction"}),
        );
        assert_eq!(a.call("assignScenes", update).unwrap_err().code(), code);
    }
    assert_eq!(
        a.call("sceneBrief", brief(1)).unwrap()["assignment"]["version"],
        1
    );
    assert_eq!(
        a.call("openAssignment", open_assigned("p", "s96", 1, 1))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let seen = a
        .call("openAssignment", open_assigned("p", "s96", 1, 2))
        .unwrap();
    assert_eq!(seen["paged"]["initialScene"], "s96");
    assert_eq!(seen["paged"]["access"], "owner");
    assert!(seen.get("project").is_none());
    assert!(
        a.call("openAssignment", open_assigned("p", "three", 1, 1))
            .is_err()
    );
    let history = a
        .call("assignmentHistory", open_assigned("p", "s96", 1, 2))
        .unwrap();
    assert_eq!(history["entries"][0]["writer"], "@kit");
    let selected = find(&mut a, json!({"ids":["s96","one"]}));
    assert_eq!(selected["rows"][1]["writer"], "@alex");
    let receipt = a
        .call(
            "assignScenes",
            change(&[("one", 1)], json!({"urgent":false})),
        )
        .unwrap();
    assert_eq!(receipt["entries"].as_object().unwrap().len(), 1);
    b.call("saveParagraph",json!({"id":"p","revision":1,"sceneId":"s96","position":95,"lineId":"line96","text":"Stop."})).unwrap();
    assert_eq!(
        a.call("sceneAssignments", page(json!({})))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        a.call("writingInbox", inbox()).unwrap()["items"][0]["words"],
        1
    );
    assert_eq!(
        a.call("openAssignment", open_assigned("p", "s96", 2, 2))
            .unwrap()["paged"]["revision"],
        2
    );
}

#[test]
fn managed_paged_schedule_and_inbox_recheck_access_even_when_warm() {
    let mut db = Store::open(":memory:").unwrap();
    paged_book(&mut db);
    let people = [("pat", Role::Admin), ("alex", Role::Editor)].map(|(username, role)| Account {
        username: username.into(),
        display_name: username.into(),
        role,
    });
    db.enable_project_access().unwrap();
    let mut run = |index: usize, action: &str, payload: Value| {
        db.managed_call(&people[index], &people, action, payload)
    };
    let entry = run(0, "projectAccess", json!({"id":"p"})).unwrap();
    let version = entry["version"].as_i64().unwrap();
    let owner = entry["owner"].clone();
    run(0,"updateProjectAccess",json!({"id":"p","version":version,"owner":owner,"members":[{"username":"alex","access":"editor"}]})).unwrap();
    run(
        0,
        "assignScenes",
        change(
            &[("one", 0)],
            json!({"writer":"@ALEX","brief":"See station map"}),
        ),
    )
    .unwrap();
    let mut mine = inbox();
    mine["writer"] = json!("mine");
    assert_eq!(run(1, "writingInbox", mine.clone()).unwrap()["total"], 1);
    assert_eq!(
        run(1, "sceneAssignments", page(json!({"filter":"mine"}))).unwrap()["matches"],
        1
    );
    assert_eq!(
        run(1, "openAssignment", open_assigned("p", "one", 1, 1)).unwrap()["paged"]["access"],
        "editor"
    );
    run(
        1,
        "assignScenes",
        change(&[("one", 1)], json!({"urgent":true})),
    )
    .unwrap();
    assert_eq!(
        run(0, "sceneBrief", brief(1)).unwrap()["assignment"]["author"],
        "alex"
    );
    run(
        0,
        "updateProjectAccess",
        json!({"id":"p","version":version+1,"owner":owner,"members":[]}),
    )
    .unwrap();
    assert_eq!(run(1, "writingInbox", mine).unwrap()["total"], 0);
    for (action, data) in [
        ("sceneBrief", brief(1)),
        ("sceneAssignments", page(json!({}))),
        ("assignmentHistory", history(2)),
        ("openAssignment", open_assigned("p", "one", 1, 2)),
        (
            "assignScenes",
            change(&[("one", 2)], json!({"brief":"update"})),
        ),
    ] {
        assert_eq!(run(1, action, data).unwrap_err().code(), "forbidden");
    }
}

fn team() -> [Account; 4] {
    [
        ("pat", Role::Admin),
        ("alex", Role::Editor),
        ("bea", Role::Editor),
        ("sam", Role::Reviewer),
    ]
    .map(|(username, role)| Account {
        username: username.into(),
        display_name: username.into(),
        role,
    })
}
const READ_HOLD: &str = "sceneReservation";
const UPDATE_HOLD: &str = "updateSceneReservation";
fn reserve(scene: &str, revision: i64) -> Value {
    json!({"id":"p","sceneId":scene,"edit":{"kind":"reserve","revision":revision}})
}
fn hold(scene: &str) -> Value {
    json!({"id":"p","sceneId":scene,"history":true})
}
fn finish(scene: &str, token: &Value, kind: &str) -> Value {
    json!({"id":"p","sceneId":scene,"history":true,"edit":{"kind":kind,"token":token}})
}

#[test]
fn a_reserved_scene_rejects_cross_scene_batches_and_removal_but_not_independent_work() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("live");
    let mut db = Store::open(&path).unwrap();
    let mut current = init(&mut db);
    let mut other = Store::open(&path).unwrap();
    let people = team();
    for account in [None, Some(&people[3])] {
        assert_eq!(
            db.workspace_call(account, UPDATE_HOLD, reserve("one", 1))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    assert_eq!(
        db.call(READ_HOLD, hold("one")).unwrap_err().code(),
        "forbidden"
    );
    for bad in [
        json!({"id":"p","sceneId":"one","holder":"bea","edit":{"kind":"reserve","revision":1}}),
        json!({"id":"p","sceneId":"one","edit":{"kind":"reserve","revision":1,"expires":9999999}}),
        reserve("gone", 1),
        reserve("one", 2),
    ] {
        assert!(
            db.workspace_call(Some(&people[1]), UPDATE_HOLD, bad)
                .is_err()
        );
    }
    let lock = db
        .workspace_call(Some(&people[1]), UPDATE_HOLD, reserve("one", 1))
        .unwrap();
    assert_eq!(lock["current"]["mine"], true);
    assert_eq!(
        lock["current"]["expires"].as_i64().unwrap() - lock["now"].as_i64().unwrap(),
        1_800_000
    );
    let mut peer = |action: &str, data| other.workspace_call(Some(&people[2]), action, data);
    let viewed = peer(READ_HOLD, hold("one")).unwrap();
    assert_eq!(viewed["current"]["holder"], "alex");
    assert_eq!(viewed["current"]["mayRelease"], false);
    let token = &lock["current"]["token"];
    for kind in ["release", "extend"] {
        assert_eq!(
            peer(UPDATE_HOLD, finish("one", token, kind))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    assert_eq!(
        peer(UPDATE_HOLD, reserve("one", 1)).unwrap_err().code(),
        "reservationChanged"
    );
    let mut both = current.clone();
    both["scenes"][0]["notes"] = json!("Do not commit");
    both["scenes"][1]["notes"] = json!("Atomic");
    for (action, input) in [
        ("save", json!({"project":both})),
        (
            "saveScenes",
            json!({"id":"p","revision":1,"scenes":&both["scenes"]}),
        ),
        ("save", {
            let mut cut = current.clone();
            cut["scenes"].as_array_mut().unwrap().remove(0);
            json!({"project":cut})
        }),
    ] {
        assert_eq!(
            peer(action, input).unwrap_err().code(),
            "sceneReserved",
            "{action}"
        );
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), current);
    current["scenes"][1]["notes"] = json!("Independent");
    current = peer("save", json!({"project":current})).unwrap();
    current["scenes"][0]["notes"] = json!("My scene");
    assert_eq!(
        db.workspace_call(Some(&people[1]), "save", json!({"project":current}))
            .unwrap()["revision"],
        3
    );
    let extended = db
        .workspace_call(
            Some(&people[1]),
            UPDATE_HOLD,
            finish("one", token, "extend"),
        )
        .unwrap();
    let next = &extended["current"]["token"];
    assert_ne!(next, token);
    assert_eq!(extended["history"][1]["reason"], "extended");
    assert_eq!(
        db.workspace_call(
            Some(&people[1]),
            UPDATE_HOLD,
            finish("one", token, "release")
        )
        .unwrap_err()
        .code(),
        "reservationChanged"
    );
    let report = db
        .workspace_call(
            Some(&people[0]),
            UPDATE_HOLD,
            finish("one", next, "release"),
        )
        .unwrap();
    assert!(report["current"].is_null());
    assert_eq!(report["history"][0]["by"], "pat");
    assert_eq!(report["history"][0]["holder"], "alex");
    assert_eq!(
        peer(UPDATE_HOLD, reserve("one", 3)).unwrap()["current"]["mine"],
        true
    );
}

#[test]
fn paged_reservations_check_the_live_editor_and_end_on_revocation() {
    let mut db = Store::open(":memory:").unwrap();
    paged_book(&mut db);
    db.enable_project_access().unwrap();
    let people = team();
    let mut run = |index: usize, action: &str, payload| {
        db.managed_call(&people[index], &people, action, payload)
    };
    let grant = |version: i64, access: &str| json!({"id":"p","version":version,"owner":"pat","members":[{"username":"alex","access":access},{"username":"bea","access":"editor"}]});
    run(0, "updateProjectAccess", grant(0, "editor")).unwrap();
    assert!(run(1, UPDATE_HOLD, reserve("two", 1)).is_err());
    run(1, UPDATE_HOLD, reserve("s96", 1)).unwrap();
    let edit = |revision, scene, line, position| json!({"id":"p","revision":revision,"sceneId":scene,"position":position,"lineId":line,"text":"Try again."});
    let translation = |revision| {
        json!({"id":"p","revision":revision,"sceneId":"s96","position":95,"locale":"es",
        "changes":[{"lineId":"line96","source":"Watch the signal.","text":"Mira la señal.","status":"review"}]})
    };
    for who in [0, 2] {
        assert_eq!(
            run(who, "saveScriptTranslations", translation(1))
                .unwrap_err()
                .code(),
            "sceneReserved"
        );
        assert_eq!(
            run(who, "saveParagraph", edit(1, "s96", "line96", 95))
                .unwrap_err()
                .code(),
            "sceneReserved"
        );
    }
    run(
        2,
        "assignScenes",
        change(&[("s96", 0)], json!({"writer":"@bea"})),
    )
    .unwrap();
    run(2, "saveParagraph", edit(1, "s95", "line95", 94)).unwrap();
    assert_eq!(
        run(2, "saveParagraph", edit(2, "s96", "line96", 95))
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    let info = run(0, READ_HOLD, hold("s96")).unwrap();
    assert_eq!(info["current"]["mayRelease"], true);
    run(0, "updateProjectAccess", grant(1, "reviewer")).unwrap();
    for (action, payload) in [(READ_HOLD, hold("s96")), (UPDATE_HOLD, reserve("s96", 2))] {
        assert_eq!(run(1, action, payload).unwrap_err().code(), "forbidden");
    }
    let report = run(2, READ_HOLD, hold("s96")).unwrap();
    assert!(report["current"].is_null());
    assert_eq!(report["history"][0]["reason"], "revoked");
    assert_eq!(report["history"][0]["by"], "pat");
    assert_eq!(
        run(1, "saveScriptTranslations", translation(2))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    run(2, "saveScriptTranslations", translation(2)).unwrap();
    run(2, "saveParagraph", edit(3, "s96", "line96", 95)).unwrap();
}

#[test]
fn a_cold_paged_edit_checks_ownership_before_validating_other_scenes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("script");
    let people = team();
    let mut owner = Store::open(&path).unwrap();
    paged_book(&mut owner);
    owner
        .workspace_call(Some(&people[1]), UPDATE_HOLD, reserve("s96", 1))
        .unwrap();

    // A damaged first scene makes a full verification observable without
    // depending on hardware speed. The requested last scene is intact.
    let db = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(
        db.execute(
            "UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT min(rowid) FROM scene_versions)",
            [],
        ).unwrap(),
        1
    );
    let mut cold = Store::open(&path).unwrap();
    for (action, edit) in [
        (
            "saveParagraph",
            json!({"id":"p","revision":1,"sceneId":"s96","position":95,
            "lineId":"line96","text":"All aboard."}),
        ),
        (
            "saveScriptScene",
            json!({"id":"p","revision":1,"sceneId":"s96","position":95,
            "title":"Last train","heading":"","synopsis":"","notes":"","removed":[],
            "blocks":[{"id":"line96","kind":"dialogue","speaker":"porter","text":"All aboard."}]}),
        ),
        (
            "saveScriptChoice",
            json!({"id":"p","revision":1,"sceneId":"s96","position":95,
            "change":{"kind":"add","index":0,"fields":{"label":"Return","target":"one","condition":"","effect":""}}}),
        ),
    ] {
        assert_eq!(
            cold.workspace_call(Some(&people[2]), action, edit.clone())
                .unwrap_err()
                .code(),
            "sceneReserved",
            "{action}"
        );
        assert!(
            matches!(
                cold.workspace_call(Some(&people[1]), action, edit),
                Err(plotema_core::Error::Corrupt)
            ),
            "{action}"
        );
    }
    assert_eq!(cold.call("list", json!({})).unwrap()[0]["revision"], 1);
}

#[test]
fn reservation_expiry_and_backup_never_restore_a_live_claim() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("live");
    let mut db = Store::open(&path).unwrap();
    init(&mut db);
    let people = team();
    let held = db
        .workspace_call(Some(&people[1]), UPDATE_HOLD, reserve("one", 1))
        .unwrap();
    let backup = dir.path().join("backup");
    let copy = dir.path().join("copy");
    let meta = backup::create(&path, &backup).unwrap();
    backup::restore(&backup, &copy, Some(&meta.sha256), false).unwrap();
    let mut restored = Store::open(&copy).unwrap();
    let at = restored
        .workspace_call(Some(&people[1]), READ_HOLD, hold("one"))
        .unwrap();
    assert!(at["current"].is_null());
    assert_eq!(at["history"][0]["reason"], "snapshot");
    assert_eq!(
        db.workspace_call(Some(&people[1]), READ_HOLD, hold("one"))
            .unwrap()["current"],
        held["current"]
    );
    rusqlite::Connection::open(&path)
        .unwrap()
        .execute("UPDATE scene_reservations SET expires=1", [])
        .unwrap();
    let expired = db
        .workspace_call(Some(&people[2]), READ_HOLD, hold("one"))
        .unwrap();
    assert!(expired["current"].is_null());
    assert_eq!(expired["history"][0]["reason"], "expired");
    let new = db
        .workspace_call(Some(&people[2]), UPDATE_HOLD, reserve("one", 1))
        .unwrap();
    assert_ne!(new["current"]["token"], held["current"]["token"]);
    assert_eq!(
        db.workspace_call(
            Some(&people[1]),
            UPDATE_HOLD,
            finish("one", &held["current"]["token"], "release")
        )
        .unwrap_err()
        .code(),
        "reservationChanged"
    );
}

#[test]
fn simultaneous_claims_on_two_connections_have_exactly_one_winner() {
    use std::sync::{Arc, Barrier};
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("race");
    let mut observer = Store::open(&file).unwrap();
    init(&mut observer);
    let gate = Arc::new(Barrier::new(2));
    let writers = [1, 2].map(|i| {
        let mut db = Store::open(&file).unwrap();
        let gate = gate.clone();
        std::thread::spawn(move || {
            gate.wait();
            db.workspace_call(Some(&team()[i]), UPDATE_HOLD, reserve("one", 1))
                .map_err(|error| error.code().to_owned())
        })
    });
    let results = writers.map(|handle| handle.join().unwrap());
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results.iter().find_map(|r| r.as_ref().err()).unwrap(),
        "reservationChanged"
    );
    let history = observer
        .workspace_call(Some(&team()[0]), READ_HOLD, hold("one"))
        .unwrap();
    assert_eq!(history["history"].as_array().unwrap().len(), 1);
    let winner = results.into_iter().find_map(Result::ok).unwrap();
    assert_eq!(history["current"]["holder"], winner["current"]["holder"]);
}

#[test]
fn paired_writing_checks_both_reservations_before_publishing_either_scene() {
    let mut db = Store::open(":memory:").unwrap();
    paged_book(&mut db);
    let people = team();
    db.workspace_call(Some(&people[1]), UPDATE_HOLD, reserve("s96", 1))
        .unwrap();
    let draft = |n: usize| {
        json!({"id":"p","revision":1,"sceneId":format!("s{n}"),"position":n-1,
        "title":"Early train","heading":"","synopsis":"","notes":"","removed":[],
        "blocks":[{"id":format!("line{n}"),"kind":"dialogue","speaker":"porter","text":"Run!"}]})
    };
    for (first, second) in [(4, 96), (96, 4)] {
        let mut pair = draft(first);
        pair["companion"] = draft(second);
        let err = db
            .workspace_call(Some(&people[2]), "saveScriptScene", pair)
            .unwrap_err();
        assert_eq!(err.code(), "sceneReserved");
    }
    let mut pair = draft(4);
    pair["companion"] = draft(96);
    let saved = db
        .workspace_call(Some(&people[1]), "saveScriptScene", pair)
        .unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(saved["companion"]["scene"]["blocks"][0]["text"], "Run!");
}

#[test]
fn paged_calendar_counts_hidden_dates_and_word_load_without_exposing_other_briefs() {
    let mut db = Store::open(":memory:").unwrap();
    paged_book(&mut db);
    db.call("assignScenes",change(&[("one",0),("s96",0),("three",0)],json!({
        "writer":"Zo\u{eb}","deadline":"2028-02-20","urgent":true,"brief":"Do not distribute"
    }))).unwrap();
    db.call(
        "assignScenes",
        change(
            &[("s82", 0)],
            json!({
                "writer":"ZOE\u{308}","deadline":"2028-03-12"
            }),
        ),
    )
    .unwrap();
    let data = db
        .call(
            "sceneAssignments",
            page(json!({"board":{"workload":true,"order":"words"}})),
        )
        .unwrap();
    let board = &data["board"];
    assert_eq!(
        board["team"],
        json!([{"key":"zo\u{eb}","writer":"Zo\u{eb}","scenes":3,"words":6}])
    );
    assert_eq!(board["open"], 94);
    assert_eq!(board["undated"], 91);
    assert_eq!(board["days"]["2028-02-20"], json!({"count":3,"overdue":2}));
    assert_eq!(board["days"]["2028-03-12"]["count"], 1);
    assert_eq!(data["rows"][0]["id"], "s4");
    assert_eq!(data["rows"].as_array().unwrap().len(), 40);
    assert!(!data.to_string().contains("Do not distribute"));
    let day = db
        .call(
            "sceneAssignments",
            page(json!({"board":{"writer":"zo\u{eb}",
        "calendar":{"focus":"2028-02-20","mode":"day"},"order":"deadline"}})),
        )
        .unwrap();
    assert_eq!(day["matches"], 2);
    assert_eq!(day["rows"][1]["id"], "s96");
    assert_eq!(day["board"]["days"]["2028-03-12"]["count"], 1);
    let list = db
        .call(
            "sceneAssignments",
            page(json!({"query":"Train","board":{
                "calendar":{"focus":"2028-03-01","mode":"month"},"order":"writer","workload":true
            }})),
        )
        .unwrap();
    assert_eq!(list["matches"], 1);
    assert_eq!(list["rows"][0]["id"], "s82");
    assert_eq!(list["board"]["team"][0]["scenes"], 2);
    let missing = db
        .call(
            "sceneAssignments",
            page(json!({"board":{
                "calendar":{"focus":"2028-02-29","mode":"undated"},"order":"deadline"
            }})),
        )
        .unwrap();
    assert_eq!(missing["matches"], 91);
    for invalid in [
        json!({"calendar":{"focus":"2027-02-29","mode":"month"}}),
        json!({"order":"brief"}),
        json!({"writer":" "}),
        json!({"snapshot":"unconfirmed"}),
    ] {
        assert!(
            db.call("sceneAssignments", page(json!({"board":invalid})))
                .is_err()
        );
    }
    db.call("saveParagraph",json!({"id":"p","revision":1,"sceneId":"s96","position":95,"lineId":"line96","text":"Hush."})).unwrap();
    let mut cmd = page(json!({"board":{"workload":true}}));
    cmd["revision"] = json!(2);
    assert_eq!(
        db.call("sceneAssignments", cmd).unwrap()["board"]["team"][0]["words"],
        4
    );
}

#[test]
fn paged_deadline_plan_rechecks_hidden_capacity_at_commit_and_keeps_history() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("calendar.db");
    let mut a = Store::open(&path).unwrap();
    paged_book(&mut a);
    let mut b = Store::open(&path).unwrap();
    a.call(
        "assignScenes",
        change(
            &[("one", 0), ("s96", 0)],
            json!({"writer":"Jo","brief":"Morning"}),
        ),
    )
    .unwrap();
    b.call(
        "assignScenes",
        change(
            &[("s49", 0), ("three", 0)],
            json!({"writer":"JO","deadline":"2028-02-25"}),
        ),
    )
    .unwrap();
    let agenda = a
        .call(
            "sceneAssignments",
            page(json!({"board":{"collect":"plan"}})),
        )
        .unwrap();
    assert_eq!(agenda["rows"][0]["writer"], "Jo");
    assert!(agenda["rows"][0].get("words").is_none());
    assert!(agenda["rows"][0].get("brief").is_none());
    let mut proposal = plan(&[("s96", 1), ("one", 1), ("s4", 0)]);
    let preview = a.call("planDeadlines", proposal.clone()).unwrap();
    assert_eq!(
        preview["deadlines"],
        json!({"one":"2028-02-28","s96":"2028-02-29","s4":"2028-02-25"})
    );
    assert!(a.call("planDeadlines", plan(&[("three", 1)])).is_err());
    assert!(a.call("planDeadlines", plan(&[("two", 0)])).is_err());
    proposal["edit"]["plan"]["deadlines"] = preview["deadlines"].clone();
    b.call(
        "assignScenes",
        change(
            &[("s50", 0)],
            json!({"writer":"jo","deadline":"2028-02-28"}),
        ),
    )
    .unwrap();
    assert_eq!(
        a.call("assignScenes", proposal.clone()).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        a.call("sceneBrief", brief(1)).unwrap()["assignment"]["version"],
        1
    );
    proposal["edit"]["plan"]["deadlines"] =
        json!({"one":"2028-02-29","s96":"2028-03-01","s4":"2028-02-25"});
    let receipt = a.call("assignScenes", proposal).unwrap();
    assert_eq!(receipt["entries"].as_object().unwrap().len(), 3);
    assert_eq!(receipt["entries"]["s96"]["brief"], "Morning");
    assert_eq!(receipt["entries"]["s96"]["deadline"], "2028-03-01");
    assert_eq!(
        a.call("assignmentHistory", history(2)).unwrap()["entries"][0]["version"],
        1
    );
    assert_eq!(
        a.call("sceneAssignments", page(json!({"board":{"writer":"Jo"}})))
            .unwrap()["matches"],
        4
    );
}

#[test]
fn paged_schedule_handoff_spans_chunks_and_rejects_mixed_versions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let count = 1281;
    p["scenes"] = json!([]);
    let mut lines =
        vec![json!({"format":"plotema-script/1","sceneCount":count,"project":p}).to_string()];
    for i in 1..=count {
        lines.push(
            json!({"id":format!("s{i}"),"title":format!("Part {i}"),"status":"draft",
            "heading":"","synopsis":"","notes":"","choices":[],"blocks":[]})
            .to_string(),
        );
    }
    db.import_paged(std::io::Cursor::new(lines.join("\n")))
        .unwrap();
    db.call(
        "assignScenes",
        change(
            &[("s1281", 0)],
            json!({"brief":"Private direction","writer":"Jo"}),
        ),
    )
    .unwrap();
    let read = |db: &mut Store, offset, token: Value| {
        db.call(
            "sceneAssignments",
            page(json!({
                "offset":offset,"board":{"collect":"csv","snapshot":token}
            })),
        )
    };
    let first = read(&mut db, 0, Value::Null).unwrap();
    let offset = first["pageSize"].as_u64().unwrap();
    assert_eq!(offset, 1280);
    assert_eq!(first["rows"].as_array().unwrap().len(), 1280);
    let token = first["snapshot"].clone();
    assert!(read(&mut db, offset, Value::Null).is_err());
    let last = read(&mut db, offset, token.clone()).unwrap();
    assert_eq!(last["rows"][0]["index"], 1280);
    assert_eq!(last["rows"][0]["writer"], "Jo");
    assert!(last["rows"][0].get("brief").is_none());
    assert!(last["rows"][0].get("author").is_none());
    let selection = |offset, snapshot: Value| {
        page(json!({"offset":offset,"board":{"collect":"selection","snapshot":snapshot}}))
    };
    let head = db
        .call("sceneAssignments", selection(0, Value::Null))
        .unwrap();
    assert_eq!(head["snapshot"], token);
    assert_eq!(head["rows"][0]["brief"], "");
    let tail = selection(offset, token.clone());
    let chosen = db.call("sceneAssignments", tail.clone()).unwrap();
    assert_eq!(chosen["rows"][0]["brief"], "Private direction");
    assert_eq!(chosen["rows"][0]["version"], 1);
    assert_eq!(chosen["rows"][0]["lines"], 0);
    db.call("assignScenes", change(&[("s1", 0)], json!({"urgent":true})))
        .unwrap();
    assert_eq!(read(&mut db, offset, token).unwrap_err().code(), "conflict");
    assert_eq!(
        db.call("sceneAssignments", tail).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn paged_planner_schedules_beyond_the_full_scene_limit_and_measures_variable_text() {
    // More than 10,000 active scenes with a different recording cue on each
    // line. Include short, long, multilingual and punctuation-heavy dialogue.
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let count = 10_037;
    p["scenes"] = json!([]);
    p["characters"] = json!([{"id":"actor","name":"Ray","description":"","color":"#ccddee"}]);
    let mut script =
        json!({"format":"plotema-script/1","sceneCount":count,"project":p}).to_string();
    let mut ids = Vec::new();
    let mut expected = 0;
    for n in 0..count {
        let id = format!("cue-{n}");
        let mut text = format!("Take {n} ");
        let repeat = if n % 239 == 0 { 2048 } else { n * 79 % 97 };
        for j in 0..repeat {
            text.push_str(match (n + j) % 6 {
                0 => "train, ",
                1 => "lumi\u{e8}re! ",
                2 => "\u{96e8} ",
                3 => "\u{0646}\u{0648}\u{0631} ",
                4 => "e\u{301}cho ",
                _ => "\u{1f682} ",
            });
        }
        expected += unicode_segmentation::UnicodeSegmentation::unicode_words(text.as_str()).count();
        script.push('\n');
        script.push_str(
            &json!({"id":id,"title":format!("Departure {n}"),"status":"draft",
            "heading":"","synopsis":"","notes":"","choices":[],
            "blocks":[{"id":format!("line-{n}"),"kind":"dialogue","text":text,"speaker":"actor"}]})
            .to_string(),
        );
        ids.push(id);
    }
    db.import_paged(std::io::Cursor::new(script)).unwrap();
    let targets: Vec<_> = ids.iter().rev().map(|id| (id.as_str(), 0)).collect();
    db.call("assignScenes", change(&targets, json!({"writer":"Ray"})))
        .unwrap();
    let targets: Vec<_> = ids.iter().rev().map(|id| (id.as_str(), 1)).collect();
    let mut request = plan(&targets);
    request["edit"]["plan"]["limit"] = json!(100);
    let dates = db.call("planDeadlines", request.clone()).unwrap();
    assert_eq!(dates["deadlines"].as_object().unwrap().len(), count);
    assert_eq!(dates["deadlines"]["cue-0"], "2028-02-25");
    assert_eq!(dates["deadlines"]["cue-100"], "2028-02-28");
    let last = dates["deadlines"]["cue-10036"].clone();
    request["edit"]["plan"]["deadlines"] = dates["deadlines"].clone();
    let saved = db.call("assignScenes", request).unwrap();
    assert_eq!(saved["revision"], 1);
    assert_eq!(saved["entries"]["cue-10036"]["version"], 2);
    let active = db
        .call(
            "sceneAssignments",
            page(json!({"board":{"workload":true,"writer":"ray",
        "calendar":{"focus":last,"mode":"day"}}})),
        )
        .unwrap();
    assert_eq!(active["board"]["team"][0]["scenes"], count);
    assert_eq!(active["board"]["team"][0]["words"], expected);
    assert_eq!(active["matches"], 37);
    assert_eq!(active["rows"][36]["index"], 10036);
    assert_eq!(active["rows"][36]["lines"], 1);
    assert_eq!(active["board"]["days"].as_object().unwrap().len(), 101);
    assert!(!active.to_string().contains("Take 10036"));
}

#[test]
fn writing_sets_use_active_manuscript_positions_and_detect_assignment_only_changes() {
    let mut db = Store::open(":memory:").unwrap();
    paged_book(&mut db);
    db.call(
        "assignScenes",
        change(
            &[("s96", 0), ("s4", 0)],
            json!({"writer":"Jo","brief":"Private notes","deadline":"2028-02-25"}),
        ),
    )
    .unwrap();
    let filtered =
        json!({"writer":"JO","calendar":{"focus":"2028-02-25","mode":"day"},"order":"deadline"});
    let board = db
        .call(
            "sceneAssignments",
            page(json!({"board":filtered,"query":"Private notes"})),
        )
        .unwrap();
    let mut writing = filtered.clone();
    writing["collect"] = json!("write");
    let read = page(json!({"board":writing,"query":"Private notes"}));
    let before = db.call("sceneAssignments", read.clone()).unwrap();
    assert_eq!(before["snapshot"], board["board"]["snapshot"]);
    assert_eq!(
        before["rows"],
        json!([
            {"id":"s4","index":3,"title":"Train 4","version":1},
            {"id":"s96","index":95,"title":"Train 96","version":1}
        ])
    );
    db.call(
        "assignScenes",
        change(&[("s96", 1)], json!({"urgent":true})),
    )
    .unwrap();
    let after = db.call("sceneAssignments", read).unwrap();
    assert_eq!(before["revision"], after["revision"]);
    assert_ne!(before["snapshot"], after["snapshot"]);
    let ids = (4..=96).rev().map(|n| format!("s{n}")).collect::<Vec<_>>();
    let chosen = db
        .call(
            "sceneAssignments",
            page(json!({"board":{"collect":"write"},"ids":ids})),
        )
        .unwrap();
    assert_eq!(chosen["matches"], 93);
    assert_eq!(chosen["rows"][0], before["rows"][0]);
    assert_eq!(chosen["rows"][92]["version"], 2);
    for bad in [
        json!({"board":{"collect":"write"},"ids":["s4","s4"]}),
        json!({"board":{"collect":"write"},"ids":["s96","two"]}),
        json!({"board":{"collect":"write"},"ids":[]}),
        json!({"board":{"collect":"write","order":"writer"},"ids":["s96"]}),
        json!({"board":{"collect":"write"},"ids":["s96"],"filter":"open"}),
        json!({"board":{"collect":"write","calendar":{"focus":"2028-02-25","mode":"day"}},"ids":["s96"]}),
        json!({"board":{"collect":"write","writer":"Jo"},"ids":["s96"]}),
        json!({"board":{"collect":"csv"},"ids":ids}),
    ] {
        assert!(
            db.call("sceneAssignments", page(bad.clone())).is_err(),
            "{bad}"
        );
    }
}

#[test]
fn cross_page_writing_sets_pin_hidden_assignments_and_exclude_unrelated_changes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"] = json!([]);
    let count = 1282;
    let mut input =
        vec![json!({"format":"plotema-script/1","sceneCount":count,"project":p}).to_string()];
    let mut ids = vec![];
    for i in 1..=count {
        let id = format!("s{i}");
        if i != 2 {
            ids.push(id.clone());
        }
        input.push(json!({"id":id,"title":format!("Part {i}"),"status":"draft","heading":"","synopsis":"","notes":"Private","choices":[],"blocks":[]}).to_string());
    }
    db.import_paged(std::io::Cursor::new(input.join("\n")))
        .unwrap();
    let request = |offset, snapshot: Value| {
        page(json!({"ids":ids,"offset":offset,"board":{"collect":"write","snapshot":snapshot}}))
    };
    let head = db
        .call("sceneAssignments", request(0, Value::Null))
        .unwrap();
    assert_eq!(head["rows"].as_array().unwrap().len(), 1280);
    assert_eq!(head["matches"], 1281);
    let next = request(1280, head["snapshot"].clone());
    db.call(
        "assignScenes",
        change(&[("s2", 0)], json!({"writer":"Other"})),
    )
    .unwrap();
    let tail = db.call("sceneAssignments", next.clone()).unwrap();
    assert_eq!(
        tail["rows"],
        json!([{"id":"s1282","index":1281,"title":"Part 1282","version":0}])
    );
    db.call(
        "assignScenes",
        change(&[("s1", 0)], json!({"brief":"Revised"})),
    )
    .unwrap();
    assert_eq!(
        db.call("sceneAssignments", next).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn scoped_schedule_uses_active_group_and_story_members_across_revisions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][0]["storylineIds"] = json!(["arc"]);
    p["scenes"][1]["storylineIds"] = json!(["arc"]);
    p["storylines"] = json!([{"id":"arc","title":"Return","color":"#202020","summary":"",
        "status":"draft","beats":[{"id":"b1","title":"Arrival","status":"draft","description":"","sceneId":"one"},
        {"id":"b2","title":"Departure","status":"draft","description":"","sceneId":"three"}]}]);
    p["outline"] = json!([{"type":"group","id":"act","kind":"act","title":"Arrival","summary":"",
        "children":[{"type":"group","id":"port","kind":"sequence","title":"Signal","summary":"",
        "children":[{"type":"scene","id":"one"},{"type":"scene","id":"two"}]},
        {"type":"scene","id":"three"}]}]);
    db.call("save", json!({"project":p})).unwrap();
    db.call(
        "assignScenes",
        change(
            &[("one", 0), ("three", 0)],
            json!({"writer":"Åsa","deadline":"2028-03-01"}),
        ),
    )
    .unwrap();
    db.call("expandScript", request(1)).unwrap();
    let read = |revision, board: Value| json!({"id":"p","revision":revision,"view":{"today":"2028-03-02","board":board}});
    let picker = db
        .call("sceneAssignments", read(2, json!({"scopes":true})))
        .unwrap();
    assert_eq!(
        picker,
        json!({"revision":2,"scopes":[
            {"id":"group:act","name":"Arrival","kind":"group","depth":0,"count":2},
            {"id":"group:port","name":"Signal","kind":"group","depth":1,"count":1},
            {"id":"story:arc","name":"Return","kind":"story","depth":0,"count":2}
        ]})
    );
    let group = read(
        2,
        json!({"scope":"group:port","workload":true,"calendar":{"focus":"2028-03-01","mode":"day"}}),
    );
    let first = db.call("sceneAssignments", group.clone()).unwrap();
    assert_eq!(first["matches"], 1);
    assert_eq!(first["board"]["team"][0]["scenes"], 1);
    assert_eq!(
        first["board"]["days"]["2028-03-01"],
        json!({"count":1,"overdue":1})
    );
    for mode in ["write", "plan", "csv", "selection"] {
        let rows = db
            .call(
                "sceneAssignments",
                read(2, json!({"scope":"story:arc","collect":mode})),
            )
            .unwrap();
        assert_eq!(rows["matches"], 2);
        assert_eq!(rows["rows"][1]["index"], 2);
        assert_eq!(rows["rows"][1]["id"], "three");
        let filtered = db
            .call(
                "sceneAssignments",
                read(2, json!({"scope":"group:port","collect":mode})),
            )
            .unwrap();
        assert_eq!(filtered["matches"], 1);
        assert_eq!(filtered["snapshot"], first["board"]["snapshot"]);
    }
    for board in [
        json!({"scope":"group:missing"}),
        json!({"scope":"project"}),
        json!({"scopes":true,"collect":"csv"}),
    ] {
        assert!(db.call("sceneAssignments", read(2, board)).is_err());
    }
    let mut checked = read(2, json!({"collect":"selection"}));
    checked["view"]["ids"] = json!(["three", "one"]);
    let selected = db.call("sceneAssignments", checked.clone()).unwrap();
    assert_eq!(selected["rows"][0]["id"], "one");
    assert_eq!(selected["rows"][1]["id"], "three");
    checked["view"]["board"]["scope"] = json!("group:port");
    assert!(db.call("sceneAssignments", checked).is_err());
    let mut mixed = read(2, json!({"scope":"group:port","collect":"write"}));
    mixed["view"]["ids"] = json!(["three"]);
    assert!(db.call("sceneAssignments", mixed).is_err());
    db.call(
        "placeScriptScene",
        json!({"id":"p","revision":2,"anchorId":"one","before":true,"change":{"move":"three"}}),
    )
    .unwrap();
    assert!(db.call("sceneAssignments", group).is_err());
    let latest = db
        .call("sceneAssignments", read(3, json!({"scope":"group:port"})))
        .unwrap();
    assert_eq!(latest["matches"], 2);
    assert_eq!(latest["rows"][0]["id"], "three");
}

#[test]
fn repeated_legacy_sections_do_not_merge_on_the_schedule() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["section"] = json!("Night");
    p["scenes"][2]["section"] = json!("Night");
    db.call("save", json!({"project":p})).unwrap();
    db.call("expandScript", request(1)).unwrap();
    let rows = db
        .call(
            "sceneAssignments",
            json!({"id":"p","revision":2,
        "view":{"today":"2028-02-25","board":{"scope":"section:three"}}}),
        )
        .unwrap();
    assert_eq!(rows["matches"], 1);
    assert_eq!(rows["rows"][0]["index"], 2);
}
