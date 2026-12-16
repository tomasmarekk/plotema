use plotema_core::{Account, Role, Store, backup};
use serde_json::{Value, json};

fn project() -> Value {
    let scenes:Vec<_>=["one","two","three"].into_iter().map(|id|json!({
        "id":id,"title":id,"status":"draft","heading":"","synopsis":"","notes":"","blocks":[],"choices":[]
    })).collect();
    let mut p = json!({"id":"sample","title":"The lighthouse","revision":0,"updatedAt":0,"scenes":scenes,
        "characters":[{"id":"tom","name":"Tom","description":"","color":"#3399cc"}]});
    p["scenes"][0]["blocks"] =
        json!([{"id":"b","speaker":"tom","text":"Is that you?","kind":"dialogue"}]);
    p["scenes"][0]["choices"] =
        json!([{"id":"c","label":"Stay","target":"two","condition":"","effect":""}]);
    p
}
fn reference(revision: i64) -> Value {
    json!({"id":"sample","revision":revision})
}
fn change(revision: i64, version: i64, action: &str, note: &str) -> Value {
    json!({"id":"sample","revision":revision,"sceneId":"one","version":version,"action":action,"note":note})
}
fn history(revision: i64, version: i64) -> Value {
    json!({"id":"sample","revision":revision,"sceneId":"one","version":version})
}
fn save(db: &mut Store, p: Value) -> Value {
    db.call("save", json!({"project":p})).unwrap()
}
fn apply(db: &mut Store, req: Value) -> Value {
    db.call("sceneReviewApply", req).unwrap()
}
fn summary(db: &mut Store, r: i64) -> Value {
    db.call("sceneReviewQueue", reference(r)).unwrap()["entries"]["one"].clone()
}
fn conflict(db: &mut Store, req: Value) {
    assert_eq!(
        db.call("sceneReviewApply", req).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn review_cycle_records_the_actual_decision_and_preserves_the_original_version() {
    let mut db = Store::open(":memory:").unwrap();
    let first = save(&mut db, project());
    assert!(summary(&mut db, 1).is_null());
    conflict(&mut db, change(1, 0, "approve", ""));
    let mut send = change(1, 0, "submit", "  Listen for the bell.  ");
    send["reviewer"] = json!("  @kit ");
    let submitted = apply(&mut db, send.clone());
    assert_eq!(submitted["scenes"][0]["status"], "review");
    assert_eq!(submitted["revision"], 2);
    let entry = summary(&mut db, 2);
    assert_eq!(entry["reviewer"], "@kit");
    assert_eq!(entry["author"], "Desktop");
    assert_eq!(entry["current"], true);
    assert_eq!(entry["version"], 1);
    assert!(entry.get("note").is_none() && entry.get("writing").is_none());
    conflict(&mut db, send);
    conflict(&mut db, change(2, 1, "submit", ""));
    assert!(
        db.call("sceneReviewApply", change(2, 1, "return", "   "))
            .is_err()
    );
    let mut returned = apply(&mut db, change(2, 1, "return", "Who is speaking?"));
    assert_eq!(returned["scenes"][0]["status"], "draft");
    returned["scenes"][0]["blocks"][0]["text"] = json!("Mara, is that you?");
    save(&mut db, returned);
    assert_eq!(summary(&mut db, 4)["current"], false);
    conflict(&mut db, change(4, 2, "approve", ""));
    let corrected = apply(&mut db, change(4, 2, "submit", "Added her name."));
    assert_eq!(corrected["revision"], 5);
    let accepted = apply(&mut db, change(5, 3, "approve", "Ready."));
    assert_eq!(accepted["scenes"][0]["status"], "final");
    assert_eq!(accepted["revision"], 6);
    let events = db.call("sceneReviewHistory", history(6, 4)).unwrap();
    assert_eq!(events["items"].as_array().unwrap().len(), 4);
    assert_eq!(events["items"][0]["action"], "approve");
    assert_eq!(events["items"][0]["revision"], 6);
    assert_eq!(events["items"][2]["note"], "Who is speaking?");
    assert_eq!(events["items"][2]["reviewer"], "@kit");
    assert_eq!(events["items"][3]["note"], "Listen for the bell.");
    assert!(events["items"][3]["createdAt"].is_i64());
    assert_eq!(db.call("get", reference(2)).unwrap(), submitted);
    assert_eq!(db.call("get", reference(1)).unwrap(), first);
    let mut undone = corrected;
    undone["revision"] = json!(6);
    save(&mut db, undone);
    let s = summary(&mut db, 7);
    assert_eq!(s["action"], "approve");
    assert_eq!(s["current"], false);
    conflict(&mut db, change(7, 4, "approve", ""));
}

#[test]
fn decisions_cover_source_and_destinations_without_invalidating_unrelated_edits() {
    for (part, stale) in [
        ("text", true),
        ("speaker", true),
        ("target", true),
        ("destination", true),
        ("condition", true),
        ("choice", true),
        ("heading", true),
        ("synopsis", true),
        ("emphasis", true),
        ("manual", true),
        ("other", false),
        ("notes", false),
        ("timing", false),
        ("reorder", false),
    ] {
        let mut db = Store::open(":memory:").unwrap();
        save(&mut db, project());
        let mut p = apply(&mut db, change(1, 0, "submit", ""));
        match part {
            "text" => p["scenes"][0]["blocks"][0]["text"] = json!("Wait!"),
            "speaker" => p["characters"][0]["name"] = json!("Thomas"),
            "target" => p["scenes"][0]["choices"][0]["target"] = json!("three"),
            "destination" => p["scenes"][1]["title"] = json!("The garden"),
            "choice" => p["scenes"][0]["choices"][0]["label"] = json!("Stay inside"),
            "condition" => p["scenes"][0]["choices"][0]["once"] = json!(true),
            "heading" => p["scenes"][0]["heading"] = json!("INT. STATION"),
            "synopsis" => p["scenes"][0]["synopsis"] = json!("The key appears."),
            "emphasis" => {
                p["scenes"][0]["blocks"][0]["emphasis"] = json!([{"start":0,"end":2,"bold":true}])
            }
            "manual" => p["scenes"][0]["status"] = json!("final"),
            "notes" => p["scenes"][0]["notes"] = json!("Production only."),
            "timing" => p["scenes"][0]["pageBreakBefore"] = json!(true),
            "other" => p["scenes"][2]["title"] = json!("Sea"),
            "reorder" => p["scenes"].as_array_mut().unwrap().reverse(),
            _ => unreachable!(),
        }
        save(&mut db, p);
        assert_eq!(summary(&mut db, 3)["current"], !stale, "{part}");
        if stale {
            conflict(&mut db, change(3, 1, "approve", ""));
            conflict(&mut db, change(3, 1, "return", "Too late."));
            apply(&mut db, change(3, 1, "submit", "Revised."));
        } else {
            apply(&mut db, change(3, 1, "approve", ""));
            assert_eq!(summary(&mut db, 4)["current"], true);
        }
    }
}

#[test]
fn current_submission_can_only_be_decided_once_and_pagination_is_bound_to_the_review() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("test");
    let mut a = Store::open(&file).unwrap();
    let mut b = Store::open(&file).unwrap();
    let mut p = project();
    p["scenes"][0]["status"] = json!("review");
    save(&mut a, p);
    assert_eq!(apply(&mut a, change(1, 0, "submit", ""))["revision"], 1);
    conflict(&mut b, change(1, 0, "submit", ""));
    assert!(b.call("sceneReviewHistory", history(1, 0)).is_err());
    apply(&mut b, change(1, 1, "return", "Next pass."));
    conflict(&mut a, change(1, 1, "approve", ""));
    for v in 2..15 {
        apply(
            &mut a,
            change(
                v,
                v,
                if v % 2 == 0 { "submit" } else { "return" },
                "Another pass.",
            ),
        );
    }
    let mut req = history(15, 15);
    let first = b.call("sceneReviewHistory", req.clone()).unwrap();
    assert_eq!(first["items"].as_array().unwrap().len(), 12);
    assert_eq!(first["before"], 4);
    req["before"] = first["before"].clone();
    let last = b.call("sceneReviewHistory", req.clone()).unwrap();
    assert_eq!(last["items"][0]["version"], 3);
    assert_eq!(last["items"][2]["version"], 1);
    assert!(last["before"].is_null());
    apply(&mut a, change(15, 15, "approve", ""));
    assert!(b.call("sceneReviewHistory", req).is_err());
    assert!(b.call("sceneReviewQueue", reference(15)).is_err());
    let archive = dir.path().join("copy");
    let restored = dir.path().join("restored");
    let report = backup::create(&file, &archive).unwrap();
    backup::restore(&archive, &restored, Some(&report.sha256), false).unwrap();
    assert_eq!(
        summary(&mut Store::open(&restored).unwrap(), 16),
        summary(&mut a, 16)
    );
    drop(a);
    drop(b);
    rusqlite::Connection::open(&file)
        .unwrap()
        .execute_batch("DROP TABLE assignment_history")
        .unwrap();
    assert!(backup::create(&file, &dir.path().join("broken")).is_err());
}

#[test]
fn rejects_spoofed_authors_inactive_scenes_and_invalid_requests() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][2]["omitted"] = json!(true);
    p["scenes"][2]["productionNumber"] = json!("3");
    save(&mut db, p);
    for (key, value) in [
        ("author", json!("Director")),
        ("username", json!("admin")),
        ("action", json!("other")),
        ("note", json!("n".repeat(4001))),
        ("reviewer", json!("\n")),
        ("sceneId", json!("missing")),
        ("sceneId", json!("three")),
        ("version", json!(-1)),
    ] {
        let mut r = change(1, 0, "submit", "");
        r[key] = value;
        assert!(db.call("sceneReviewApply", r).is_err(), "{key}");
    }
    assert!(db.call("sceneReviewQueue", json!(["sample", 1])).is_err());
    assert!(
        db.call("sceneReviewHistory", json!(["sample", 1, "one", 0, null]))
            .is_err()
    );
    assert!(
        db.call(
            "sceneReviewApply",
            json!(["sample", 1, "one", 0, "submit", null, ""])
        )
        .is_err()
    );
    assert!(summary(&mut db, 1).is_null());
    let mut hidden = history(1, 0);
    hidden["sceneId"] = json!("three");
    assert!(db.call("sceneReviewHistory", hidden).is_err());
    db.call("archive", reference(1)).unwrap();
    assert!(db.call("sceneReviewQueue", reference(2)).is_err());
    assert!(
        db.call("sceneReviewApply", change(2, 0, "submit", ""))
            .is_err()
    );
    assert!(db.call("sceneReviewHistory", history(2, 0)).is_err());
}

#[test]
fn an_editor_label_does_not_override_grants_and_credit_follows_the_session() {
    let users = [
        ("owner", Role::Editor),
        ("kit", Role::Editor),
        ("pat", Role::Reviewer),
        ("jon", Role::Admin),
    ]
    .map(|(name, role)| Account {
        username: name.to_owned(),
        display_name: format!("{name} at the studio"),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run = |i: usize, action: &str, p: Value| db.managed_call(&users[i], &users, action, p);
    run(0, "save", json!({"project":project()})).unwrap();
    let mut send = change(1, 0, "submit", "Try both entrances.");
    send["reviewer"] = json!("@kit");
    run(0, "sceneReviewApply", send).unwrap();
    for (version, level) in [(1, "reviewer"), (2, "editor")] {
        for i in [1, 2] {
            for (action, p) in [
                ("sceneReviewQueue", reference(2)),
                ("sceneReviewHistory", history(2, 1)),
                ("sceneReviewApply", change(2, 1, "approve", "")),
            ] {
                assert_eq!(run(i, action, p).unwrap_err().code(), "forbidden");
            }
        }
        run(0,"updateProjectAccess",json!({"id":"sample","version":version,"owner":"owner","members":[{"username":"kit","access":level},{"username":"pat","access":"reviewer"}]})).unwrap();
    }
    run(1, "sceneReviewApply", change(2, 1, "approve", "Good.")).unwrap();
    let history = run(0, "sceneReviewHistory", history(3, 2)).unwrap();
    assert_eq!(history["items"][0]["username"], "kit");
    assert_eq!(history["items"][0]["author"], "kit at the studio");
    assert_eq!(history["items"][1]["username"], "owner");
}

#[test]
fn a_failed_event_rolls_back_the_script_revision() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("db");
    let mut db = Store::open(&file).unwrap();
    let first = save(&mut db, project());
    rusqlite::Connection::open(&file).unwrap().execute_batch(
        "CREATE TRIGGER stop_event BEFORE INSERT ON scene_reviews BEGIN SELECT RAISE(ABORT,'stop'); END;"
    ).unwrap();
    assert!(
        db.call("sceneReviewApply", change(1, 0, "submit", ""))
            .is_err()
    );
    assert_eq!(db.call("get", json!({"id":"sample"})).unwrap(), first);
    assert!(summary(&mut db, 1).is_null());
}
