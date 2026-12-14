use plotema_core::Store;
use serde_json::{Value, json};
use std::sync::{Arc, Barrier};
use uuid::Uuid;

fn project(id: &str) -> Value {
    json!({
        "id":id,"revision":0,"title":"At sea","updatedAt":0,
        "characters":[{"id":"pilot","name":"Lee","color":"#abcd01","description":""}],
        "scenes":[
            {"id":"boat","title":"Out at sea","heading":"EXT. BOAT","status":"draft","synopsis":"","notes":"",
             "blocks":[{"id":"look","speaker":"pilot","kind":"dialogue","text":"A 🌕 moon!\n水"}],
             "choices":[{"id":"row","label":"Row home","target":"shore","condition":"","effect":""}]},
            {"id":"shore","title":"Home","heading":"","status":"draft","synopsis":"","notes":"",
             "blocks":[{"id":"arrive","speaker":"","kind":"action","text":"He lands."}],"choices":[]}
        ]
    })
}

fn saved(store: &mut Store) -> Value {
    store.call("save", json!({"project":project("p")})).unwrap()
}

fn list(store: &mut Store) -> Value {
    store.call("reviewList", json!({"id":"p"})).unwrap()
}

fn request_id() -> String {
    Uuid::new_v4().to_string()
}

fn create() -> Value {
    json!({"id":"p","requestId":request_id(),"author":"  Editor  ","authorId":"a.b_2-3",
        "priority":"normal","assignee":"  Writer  ","body":"  A private note.\nPlease revise.  ",
        "anchor":{"kind":"block","sceneId":"boat","targetId":"look","revision":1,"start":2,"end":4}})
}

fn reply(body: &str) -> Value {
    json!({"id":"p","requestId":request_id(),"author":"Reader","body":body,"threadId":1})
}

fn update(action: &str, version: u64) -> Value {
    json!({"id":"p","requestId":request_id(),"author":"Editor","threadId":1,"version":version,"action":action})
}

fn rejected(store: &mut Store, action: &str, payload: Value, code: &str) {
    assert_eq!(
        store.call(action, payload).unwrap_err().code(),
        code,
        "{action}"
    );
}

#[test]
fn polling_preserves_script_history_and_uses_server_derived_context() {
    let mut store = Store::open(":memory:").unwrap();
    assert_eq!(store.review_project("p").unwrap_err().code(), "not_found");
    rejected(&mut store, "reviewList", json!({"id":"p"}), "not_found");
    let mut script = saved(&mut store);
    assert_eq!(
        list(&mut store),
        json!({"revision":1,"version":0,"threads":[]})
    );
    assert_eq!(
        store
            .call("reviewList", json!({"id":"p","since":0}))
            .unwrap(),
        json!({"revision":1,"version":0})
    );
    let request = create();
    assert_eq!(
        store.call("reviewCreate", request.clone()).unwrap(),
        json!({"threadId":1})
    );
    let first = list(&mut store);
    let thread = &first["threads"][0];
    assert_eq!(first["revision"], 1);
    assert_eq!(first["version"], 1);
    assert_eq!(thread["id"], 1);
    assert_eq!(thread["version"], 1);
    assert_eq!(thread["priority"], "normal");
    assert_eq!(thread["resolved"], false);
    assert_eq!(thread["assignee"], "Writer");
    assert_eq!(
        thread["anchor"],
        json!({
            "kind":"block","sceneId":"boat","targetId":"look","revision":1,"start":2,"end":4,
            "sceneTitle":"Out at sea","speaker":"Lee","text":"A 🌕 moon!\n水"
        })
    );
    let at = thread["events"][0]["createdAt"].as_i64().unwrap();
    assert!(at > 0);
    assert_eq!(
        thread["events"],
        json!([{"action":"create","author":"Editor","authorId":"a.b_2-3",
        "createdAt":at,"body":"A private note.\nPlease revise."}])
    );
    assert_eq!(store.review_project("p").unwrap(), script);
    assert_eq!(
        store
            .call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    script["scenes"][0]["blocks"][0]["text"] = json!("New line.");
    script["characters"][0]["name"] = json!("June");
    let fresh = store.call("save", json!({"project":script})).unwrap();
    assert_eq!(store.review_project("p").unwrap(), fresh);
    assert_eq!(
        store
            .call("reviewList", json!({"id":"p","since":1}))
            .unwrap(),
        json!({"revision":2,"version":1})
    );
    assert_eq!(list(&mut store)["threads"], first["threads"]);
    assert_eq!(
        store.call("reviewCreate", request).unwrap(),
        json!({"threadId":1})
    );
    rejected(&mut store, "reviewCreate", create(), "conflict");
    assert_eq!(
        store
            .call("reviewList", json!({"id":"p","since":9}))
            .unwrap()["threads"],
        first["threads"]
    );
}

#[test]
fn only_valid_utf16_ranges_and_real_targets_can_be_anchored() {
    let mut store = Store::open(":memory:").unwrap();
    saved(&mut store);
    for (a, b) in [(0, 0), (2, 3), (3, 4), (1, 2), (4, 2), (12, 13), (0, 14)] {
        let mut bad = create();
        bad["anchor"]["start"] = json!(a);
        bad["anchor"]["end"] = json!(b);
        rejected(&mut store, "reviewCreate", bad, "invalid");
    }
    for anchor in [
        json!({"revision":1,"kind":"scene","sceneId":"boat","targetId":"shore"}),
        json!({"revision":1,"kind":"scene","sceneId":"boat","targetId":"boat","start":0,"end":1}),
        json!({"revision":1,"kind":"choice","sceneId":"boat","targetId":"row","start":0,"end":1}),
        json!({"revision":1,"kind":"choice","sceneId":"shore","targetId":"row"}),
        json!({"revision":1,"kind":"block","sceneId":"boat","targetId":"arrive"}),
        json!({"revision":1,"kind":"block","sceneId":"boat","targetId":"row"}),
        json!({"revision":1,"kind":"block","sceneId":"boat","targetId":"look","end":5}),
        json!({"revision":1,"kind":"block","sceneId":"boat","targetId":"look","start":0}),
        json!({"revision":1,"kind":"block","sceneId":"boat","targetId":"look","speaker":"Forged"}),
        json!({"revision":1,"kind":"block","sceneId":"boat","targetId":"look","text":"Forged"}),
        json!({"revision":1,"kind":"scene","sceneId":"unknown","targetId":"unknown"}),
    ] {
        let mut bad = create();
        bad["anchor"] = anchor;
        rejected(&mut store, "reviewCreate", bad, "invalid");
    }
    assert_eq!(list(&mut store)["version"], 0);
    for (anchor, text) in [
        (
            json!({"revision":1,"kind":"scene","sceneId":"boat","targetId":"boat"}),
            "Out at sea",
        ),
        (
            json!({"revision":1,"kind":"choice","sceneId":"boat","targetId":"row"}),
            "Row home",
        ),
        (
            json!({"revision":1,"kind":"block","sceneId":"shore","targetId":"arrive"}),
            "He lands.",
        ),
    ] {
        let mut request = create();
        request["anchor"] = anchor;
        request.as_object_mut().unwrap().remove("assignee");
        store.call("reviewCreate", request).unwrap();
        let latest = &list(&mut store)["threads"][0];
        assert_eq!(latest["anchor"]["text"], text);
        assert_eq!(latest["anchor"]["speaker"], "");
        assert!(latest["anchor"].get("start").is_none());
        assert_eq!(latest["assignee"], "");
    }
    let mut last = create();
    last["anchor"]["start"] = json!(11);
    last["anchor"]["end"] = json!(12);
    store.call("reviewCreate", last).unwrap();
    let report = list(&mut store);
    assert_eq!(report["version"], 4);
    assert_eq!(report["threads"][0]["id"], 4);
    assert_eq!(report["threads"][3]["id"], 1);
}

#[test]
fn each_mutation_has_a_receipt_and_a_versioned_event() {
    let mut store = Store::open(":memory:").unwrap();
    saved(&mut store);
    let mut request = create();
    store.call("reviewCreate", request.clone()).unwrap();
    request["authorId"] = json!("another");
    rejected(&mut store, "reviewCreate", request, "conflict");
    let response = reply("First reply");
    let sent = store.call("reviewReply", response.clone()).unwrap();
    assert_eq!(sent, json!({"threadId":1}));
    let mut stale = update("resolve", 1);
    rejected(&mut store, "reviewUpdate", stale.clone(), "conflict");
    stale["version"] = json!(2);
    store.call("reviewUpdate", stale.clone()).unwrap();
    assert_eq!(store.call("reviewReply", response.clone()).unwrap(), sent);
    let mut edited = response.clone();
    edited["body"] = json!("Changed meaning");
    rejected(&mut store, "reviewReply", edited, "conflict");
    rejected(&mut store, "reviewReply", reply("Too late"), "conflict");
    rejected(&mut store, "reviewUpdate", update("resolve", 3), "conflict");
    assert_eq!(list(&mut store)["threads"][0]["resolved"], true);
    store.call("reviewUpdate", update("reopen", 3)).unwrap();
    rejected(&mut store, "reviewUpdate", update("reopen", 4), "conflict");
    assert_eq!(store.call("reviewUpdate", stale).unwrap(), sent);
    let mut assign = update("assign", 4);
    assign["assignee"] = json!("  Camera unit ");
    store.call("reviewUpdate", assign).unwrap();
    let mut prioritize = update("prioritize", 5);
    prioritize["priority"] = json!("high");
    store.call("reviewUpdate", prioritize).unwrap();
    let result = list(&mut store);
    let thread = &result["threads"][0];
    assert_eq!(thread["version"], 6);
    assert_eq!(result["version"], 6);
    assert_eq!(thread["resolved"], false);
    assert_eq!(thread["assignee"], "Camera unit");
    assert_eq!(thread["priority"], "high");
    let events = thread["events"].as_array().unwrap();
    assert_eq!(events.len(), 6);
    for (event, (action, body)) in events[1..].iter().zip([
        ("reply", "First reply"),
        ("resolve", ""),
        ("reopen", ""),
        ("assign", "Camera unit"),
        ("prioritize", "high"),
    ]) {
        assert_eq!(event["action"], action);
        assert_eq!(event["body"], body);
        assert!(event.get("previousAnchor").is_none());
        assert!(event.get("authorId").is_none());
        assert!(event.get("requestId").is_none());
    }
    let mut clear = update("assign", 6);
    clear["assignee"] = json!("");
    store.call("reviewUpdate", clear).unwrap();
    assert_eq!(list(&mut store)["threads"][0]["assignee"], "");
}

#[test]
fn archive_restore_and_reattach_preserve_every_event_across_restarts() {
    let folder = tempfile::tempdir().unwrap();
    let db = folder.path().join("workspace.sqlite3");
    let mut store = Store::open(&db).unwrap();
    let mut script = saved(&mut store);
    let original = create();
    store.call("reviewCreate", original.clone()).unwrap();
    let first = list(&mut store);
    script["scenes"][0]["blocks"] = json!([]);
    store.call("save", json!({"project":script})).unwrap();
    assert_eq!(list(&mut store)["threads"], first["threads"]);
    let mut add = update("reattach", 1);
    add["anchor"] = original["anchor"].clone();
    rejected(&mut store, "reviewUpdate", add.clone(), "conflict");
    add["anchor"]["revision"] = json!(2);
    rejected(&mut store, "reviewUpdate", add.clone(), "invalid");
    add["anchor"] = json!({"revision":2,"sceneId":"shore","kind":"block","targetId":"arrive"});
    store.call("reviewUpdate", add.clone()).unwrap();
    let before = list(&mut store);
    let thread = &before["threads"][0];
    assert_eq!(thread["events"][1]["action"], "reattach");
    assert_eq!(
        thread["events"][1]["previousAnchor"],
        first["threads"][0]["anchor"]
    );
    assert_eq!(thread["anchor"]["text"], "He lands.");
    assert_eq!(thread["anchor"]["revision"], 2);
    store
        .call("archive", json!({"id":"p","revision":2}))
        .unwrap();
    drop(store);
    let mut store = Store::open(&db).unwrap();
    assert_eq!(store.review_project("p").unwrap_err().code(), "not_found");
    for (op, data) in [
        ("reviewList", json!({"id":"p"})),
        ("reviewList", json!({"id":"p","since":2})),
        ("reviewCreate", original.clone()),
        ("reviewReply", reply("Archived")),
        ("reviewUpdate", add.clone()),
    ] {
        rejected(&mut store, op, data, "not_found");
    }
    rejected(
        &mut store,
        "restore",
        json!({"id":"p","revision":3,"fromRevision":1}),
        "conflict",
    );
    store
        .call("unarchive", json!({"id":"p","revision":3}))
        .unwrap();
    let restored = store
        .call("restore", json!({"id":"p","revision":4,"fromRevision":1}))
        .unwrap();
    assert_eq!(store.review_project("p").unwrap(), restored);
    assert_eq!(restored["revision"], 5);
    assert_eq!(restored["scenes"], project("p")["scenes"]);
    store.call("reviewCreate", original).unwrap();
    store.call("reviewUpdate", add).unwrap();
    let after = list(&mut store);
    assert_eq!(after["version"], 2);
    assert_eq!(after["threads"], before["threads"]);
    assert_eq!(after["revision"], 5);
    store.call("reviewReply", reply("Still here")).unwrap();
    assert_eq!(list(&mut store)["version"], 3);
}

#[test]
fn no_export_or_copy_inherits_review_data_and_ids_are_project_local() {
    let mut store = Store::open(":memory:").unwrap();
    let script = saved(&mut store);
    let request = create();
    store.call("reviewCreate", request.clone()).unwrap();
    let private = list(&mut store);
    for format in ["json", "fountain", "fdx", "csv"] {
        let output = store
            .call("export", json!({"project":script,"format":format}))
            .unwrap();
        let text = output.as_str().unwrap();
        assert!(!text.contains("private note"));
        assert!(!text.contains("a.b_2-3"));
        if format == "json" {
            assert_eq!(serde_json::from_str::<Value>(text).unwrap(), script);
            let copy = store
                .call("import", json!({"format":format,"text":text}))
                .unwrap();
            store.call("save", json!({"project":copy})).unwrap();
            assert_eq!(
                store.call("reviewList", json!({"id":copy["id"]})).unwrap(),
                json!({"revision":1,"version":0,"threads":[]})
            );
        }
    }
    assert!(
        !store
            .call("worldCsv", json!({"project":script}))
            .unwrap()
            .to_string()
            .contains("private note")
    );
    let mut injected = script.clone();
    injected["threads"] = private["threads"].clone();
    rejected(&mut store, "save", json!({"project":injected}), "invalid");
    let mut duplicate = script.clone();
    duplicate["id"] = json!("q");
    duplicate["revision"] = json!(0);
    store.call("save", json!({"project":duplicate})).unwrap();
    let mut response = reply("Cross-project response");
    response["id"] = json!("q");
    rejected(&mut store, "reviewReply", response, "not_found");
    let mut own = request;
    own["id"] = json!("q");
    own["body"] = json!("Another project.");
    assert_eq!(
        store.call("reviewCreate", own).unwrap(),
        json!({"threadId":1})
    );
    assert_eq!(list(&mut store), private);
}

#[test]
fn independent_connections_do_not_lose_concurrent_replies_or_autosaves() {
    let folder = tempfile::tempdir().unwrap();
    let db = folder.path().join("workspace.sqlite3");
    let mut store = Store::open(&db).unwrap();
    let mut doc = saved(&mut store);
    store.call("reviewCreate", create()).unwrap();
    let duplicate = reply("Repeated");
    let batch = |operations: Vec<(&'static str, Value)>| {
        let barrier = Arc::new(Barrier::new(operations.len()));
        let handles: Vec<_> = operations
            .into_iter()
            .map(|(op, data)| {
                let mut connection = Store::open(&db).unwrap();
                let go = barrier.clone();
                std::thread::spawn(move || {
                    go.wait();
                    connection.call(op, data)
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|t| t.join().unwrap())
            .collect::<Vec<_>>()
    };
    doc["title"] = json!("Rewritten");
    let writes = batch(vec![
        ("reviewReply", reply("A")),
        ("reviewReply", reply("B")),
        ("reviewReply", duplicate.clone()),
        ("reviewReply", duplicate),
        ("save", json!({"project":doc})),
    ]);
    assert!(writes.iter().all(Result::is_ok));
    let result = list(&mut store);
    assert_eq!(result["revision"], 2);
    assert_eq!(result["version"], 4);
    let events = result["threads"][0]["events"].as_array().unwrap();
    assert_eq!(events.len(), 4);
    for body in ["A", "B", "Repeated"] {
        assert_eq!(events.iter().filter(|e| e["body"] == body).count(), 1);
    }
    let mut assignment = update("assign", 4);
    assignment["assignee"] = json!("Alex");
    let competing = batch(vec![
        ("reviewUpdate", assignment),
        ("reviewUpdate", update("resolve", 4)),
    ]);
    assert_eq!(competing.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        competing.into_iter().find_map(Result::err).unwrap().code(),
        "conflict"
    );
    assert_eq!(list(&mut store)["version"], 5);
    assert_eq!(store.review_project("p").unwrap()["title"], "Rewritten");
}

#[test]
fn malformed_or_oversized_requests_never_advance_the_review_cursor() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = saved(&mut store);
    for (field, bad) in [
        ("requestId", json!("not-a-uuid")),
        ("requestId", json!("00000000-0000-0000-0000-000000000000")),
        ("author", json!("   ")),
        ("author", json!("x\nname")),
        ("author", json!("é".repeat(65))),
        ("authorId", json!("")),
        ("authorId", json!("a/b")),
        ("authorId", json!("x".repeat(65))),
        ("assignee", json!("x\tname")),
        ("assignee", json!("a".repeat(129))),
        ("priority", json!("blocking")),
        ("body", json!(" \t\n ")),
        ("body", json!("NUL\0")),
        ("body", json!("x".repeat(16385))),
        ("action", json!("create")),
        ("resolved", json!(false)),
        ("createdAt", json!(42)),
        ("version", json!(1)),
    ] {
        let mut bad_request = create();
        bad_request[field] = bad;
        rejected(&mut store, "reviewCreate", bad_request, "invalid");
    }
    rejected(
        &mut store,
        "reviewList",
        json!({"id":"p","since":-1}),
        "invalid",
    );
    assert_eq!(list(&mut store)["version"], 0);
    let mut good = create();
    good["body"] = json!("é".repeat(8192));
    good["author"] = json!("e".repeat(128));
    good["assignee"] = json!("x".repeat(128));
    good["authorId"] = json!("x".repeat(64));
    store.call("reviewCreate", good).unwrap();
    let mut old_reply = reply("Too many fields");
    old_reply["version"] = json!(1);
    rejected(&mut store, "reviewReply", old_reply, "invalid");
    let mut spoofed = reply("Pretend");
    spoofed["action"] = json!("reply");
    rejected(&mut store, "reviewUpdate", spoofed, "invalid");
    for action in [
        "assign",
        "prioritize",
        "reattach",
        "create",
        "delete",
        "reply",
    ] {
        rejected(&mut store, "reviewUpdate", update(action, 1), "invalid");
    }
    let mut unexpected = update("resolve", 1);
    unexpected["assignee"] = json!("Hidden assignment");
    rejected(&mut store, "reviewUpdate", unexpected, "invalid");
    rejected(&mut store, "reviewReply", reply("  "), "invalid");
    rejected(&mut store, "reviewUpdate", update("resolve", 0), "invalid");
    assert_eq!(list(&mut store)["version"], 1);

    doc["scenes"][0]["blocks"][0]["text"] = json!("y".repeat(256 * 1024 + 1));
    let mut large = store.call("save", json!({"project":doc})).unwrap();
    let mut anchor = create();
    anchor["anchor"]["revision"] = json!(2);
    rejected(&mut store, "reviewCreate", anchor.clone(), "invalid");
    large["scenes"][0]["blocks"][0]["text"] = json!("y".repeat(256 * 1024));
    store.call("save", json!({"project":large})).unwrap();
    anchor["anchor"]["revision"] = json!(3);
    store.call("reviewCreate", anchor).unwrap();
    assert_eq!(list(&mut store)["version"], 2);
}

#[test]
fn sqlite_failure_rolls_back_thread_event_counter_and_retry_receipt() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("db");
    let mut store = Store::open(&file).unwrap();
    saved(&mut store);
    store.call("reviewCreate", create()).unwrap();
    let before = list(&mut store);
    let db = rusqlite::Connection::open(&file).unwrap();
    db.execute_batch(
        "CREATE TRIGGER fail_counter BEFORE UPDATE ON review_state
        BEGIN SELECT RAISE(ABORT, 'prevent counter update'); END;",
    )
    .unwrap();
    let attempt = reply("Try again");
    rejected(&mut store, "reviewReply", attempt.clone(), "storage");
    assert_eq!(list(&mut store), before);
    db.execute_batch("DROP TRIGGER fail_counter").unwrap();
    store.call("reviewReply", attempt.clone()).unwrap();
    store.call("reviewReply", attempt).unwrap();
    let after = list(&mut store);
    assert_eq!(after["version"], 2);
    assert_eq!(after["threads"][0]["version"], 2);
    assert_eq!(after["threads"][0]["events"].as_array().unwrap().len(), 2);
    assert_eq!(after["threads"][0]["events"][1]["body"], "Try again");
}

#[test]
fn quotas_account_for_saved_json_including_old_anchors_and_ignore_failed_updates() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("db");
    let mut store = Store::open(&file).unwrap();
    saved(&mut store);
    let first = create();
    store.call("reviewCreate", first.clone()).unwrap();
    let mut attach = update("reattach", 1);
    attach["anchor"] = json!({"revision":1,"kind":"scene","sceneId":"boat","targetId":"boat"});
    store.call("reviewUpdate", attach).unwrap();
    store.call("reviewReply", reply("📖")).unwrap();
    let db = rusqlite::Connection::open(&file).unwrap();
    let (total, expected): (i64, i64) = db
        .query_row(
            "SELECT bytes,
            (SELECT sum(length(CAST(header AS BLOB))) FROM review_threads) +
            (SELECT sum(length(CAST(event AS BLOB))) FROM review_events)
         FROM review_state WHERE project_id='p'",
            [],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .unwrap();
    assert_eq!(total, expected);
    // Seed only the accounting rows in this disposable database to exercise
    // each boundary without manufacturing thousands of unrelated revisions.
    for at_limit in ["threads=10000", "version=50000", "bytes=33554432"] {
        db.execute(
            &format!("UPDATE review_state SET {at_limit} WHERE project_id='p'"),
            [],
        )
        .unwrap();
        let before = list(&mut store);
        rejected(&mut store, "reviewCreate", create(), "invalid");
        assert_eq!(
            store.call("reviewCreate", first.clone()).unwrap(),
            json!({"threadId":1})
        );
        assert_eq!(list(&mut store), before);
        db.execute(
            "UPDATE review_state SET threads=1,version=3,bytes=?1 WHERE project_id='p'",
            [total],
        )
        .unwrap();
    }
    store.call("reviewReply", reply("Still open")).unwrap();
    assert_eq!(list(&mut store)["version"], 4);
}

#[test]
fn old_workspaces_upgrade_in_place_and_unchanged_polls_read_no_event_payloads() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("db");
    let mut store = Store::open(&file).unwrap();
    let original = saved(&mut store);
    drop(store);
    let db = rusqlite::Connection::open(&file).unwrap();
    db.execute_batch(
        "DROP TABLE review_events; DROP TABLE review_threads; DROP TABLE review_state;",
    )
    .unwrap();
    let mut store = Store::open(&file).unwrap();
    assert_eq!(store.review_project("p").unwrap(), original);
    assert_eq!(list(&mut store)["threads"], json!([]));
    store.call("reviewCreate", create()).unwrap();
    db.execute(
        "UPDATE review_events SET event='malformed' WHERE project_id='p'",
        [],
    )
    .unwrap();
    assert_eq!(
        store
            .call("reviewList", json!({"id":"p","since":1}))
            .unwrap(),
        json!({"revision":1,"version":1})
    );
    rejected(&mut store, "reviewList", json!({"id":"p"}), "storage");
    assert_eq!(store.review_project("p").unwrap(), original);
}
