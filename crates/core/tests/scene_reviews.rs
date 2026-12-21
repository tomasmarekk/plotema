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

fn inbox(audience: &str, filter: &str) -> Value {
    json!({"audience":audience,"filter":filter,"order":"project","query":"","page":0})
}
fn preview(revision: i64, version: i64, assignment: i64) -> Value {
    let mut open = history(revision, version);
    open["assignmentVersion"] = json!(assignment);
    open
}

#[test]
fn editorial_inbox_is_live_even_without_writing_tasks_and_keeps_stale_finals() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("store");
    let mut read = Store::open(&path).unwrap();
    let mut db = Store::open(&path).unwrap();
    let mut original = project();
    original["scenes"][1]["status"] = json!("review");
    original["scenes"][2]["status"] = json!("final");
    save(&mut db, original);
    let page = |db: &mut Store, filter: &str| db.call("reviewInbox", inbox("all", filter)).unwrap();
    assert_eq!(page(&mut read, "active")["total"], 0);
    assert_eq!(page(&mut read, "approved")["total"], 0);
    apply(&mut db, change(1, 0, "submit", "First"));
    let first = page(&mut read, "active");
    assert_eq!(first["items"][0]["phase"], "pending");
    assert_eq!(first["items"][0]["assignmentVersion"], 0);
    assert_eq!(
        read.call("openSceneReview", preview(2, 1, 0)).unwrap()["project"]["revision"],
        2
    );
    let mut second = change(2, 0, "submit", "Second");
    second["sceneId"] = json!("two");
    assert_eq!(apply(&mut db, second)["revision"], 2);
    assert_eq!(page(&mut read, "active")["total"], 2);
    let approved = apply(&mut db, change(2, 1, "approve", "Clear."));
    assert_eq!(
        read.call("openSceneReview", preview(2, 1, 0))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let board = page(&mut read, "approved");
    assert_eq!(board["total"], 1);
    assert_eq!(
        board["counts"],
        json!({"active":1,"pending":1,"returned":0,"changed":0,"approved":1})
    );
    assert_eq!(board["items"][0]["eventRevision"], 3);
    assert_eq!(board["items"][0]["note"], "Clear.");
    assert_eq!(
        read.call("openSceneReview", preview(3, 2, 0)).unwrap()["project"],
        approved
    );
    db.call("assignScenes",json!({"id":"sample","revision":3,"edit":{"scenes":[{"id":"one","version":0}],"writer":"Lee"}})).unwrap();
    assert_eq!(
        read.call("openSceneReview", preview(3, 2, 0))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(read.call("writingInbox",json!({"today":"2026-12-16","writer":"all","filter":"all","order":"project","query":"","page":0})).unwrap()["total"],0);
    let mut p = approved;
    p["characters"][0]["name"] = json!("A new speaker");
    let mut updated = save(&mut db, p);
    let stale = page(&mut read, "changed");
    assert_eq!(stale["total"], 1);
    let row = &stale["items"][0];
    assert_eq!(row["phase"], "changed");
    assert_eq!(row["status"], "final");
    assert_eq!(row["writer"], "Lee");
    assert_eq!(row["assignmentVersion"], 1);
    assert_eq!(row["version"], 2);
    assert_eq!(row["revision"], 4);
    assert_eq!(page(&mut read, "pending")["total"], 1);
    assert_eq!(
        read.call("openSceneReview", preview(4, 2, 1)).unwrap()["project"],
        updated
    );
    updated["scenes"][0]["omitted"] = json!(true);
    updated["scenes"][0]["productionNumber"] = json!("1");
    save(&mut db, updated);
    assert_eq!(page(&mut read, "changed")["total"], 0);
    assert!(read.call("openSceneReview", preview(5, 2, 1)).is_err());
    db.call("archive", reference(5)).unwrap();
    assert_eq!(page(&mut read, "active")["total"], 0);
    assert!(read.call("openSceneReview", preview(6, 2, 1)).is_err());
}

#[test]
fn names_and_counts_follow_current_grants_assignments_and_latest_submission() {
    let users = [
        ("owner", Role::Editor),
        ("kit", Role::Editor),
        ("alex", Role::Editor),
        ("guest", Role::Reviewer),
        ("lead", Role::Admin),
    ]
    .map(|(u, role)| Account {
        username: u.into(),
        display_name: format!("Editor {u}"),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run = |i: usize, a: &str, p: Value| db.managed_call(&users[i], &users, a, p);
    run(0, "save", json!({"project":project()})).unwrap();
    let mut send = change(1, 0, "submit", "Listen.");
    send["reviewer"] = json!("@KIT");
    run(0, "sceneReviewApply", send).unwrap();
    let mine = inbox("mine", "active");
    assert_eq!(run(4, "reviewInbox", mine.clone()).unwrap()["total"], 0);
    assert_eq!(
        run(4, "reviewInbox", inbox("all", "pending")).unwrap()["total"],
        1
    );
    assert_eq!(
        run(3, "reviewInbox", mine.clone()).unwrap_err().code(),
        "forbidden"
    );
    let limited = run(1, "reviewInbox", mine.clone()).unwrap();
    for key in ["items", "projects", "reviewers"] {
        assert_eq!(limited[key], json!([]));
    }
    assert_eq!(
        run(1, "openSceneReview", preview(2, 1, 0))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    run(
        0,
        "updateProjectAccess",
        json!({"id":"sample","owner":"owner","version":1,
        "members":[{"username":"kit","access":"editor"},{"username":"alex","access":"editor"}]}),
    )
    .unwrap();
    let queue = run(1, "reviewInbox", inbox("reviewing", "pending")).unwrap();
    assert_eq!(queue["items"][0]["submittedBy"], "owner");
    assert_eq!(queue["items"][0]["reviewer"], "@KIT");
    assert_eq!(
        run(1, "openSceneReview", preview(2, 1, 0)).unwrap()["access"],
        "editor"
    );
    assert_eq!(run(2, "reviewInbox", mine.clone()).unwrap()["total"], 0);
    run(0,"assignScenes",json!({"id":"sample","revision":2,"edit":{"scenes":[{"id":"one","version":0}],"writer":"@alex"}})).unwrap();
    assert_eq!(
        run(2, "reviewInbox", inbox("writing", "active")).unwrap()["total"],
        1
    );
    run(
        1,
        "sceneReviewApply",
        change(2, 1, "return", "Some café noise."),
    )
    .unwrap();
    let result = run(0, "reviewInbox", inbox("submitted", "returned")).unwrap();
    let item = &result["items"][0];
    assert_eq!(item["author"], "Editor kit");
    assert_eq!(item["submitter"], "Editor owner");
    assert_eq!(item["writer"], "@alex");
    for q in ["cafe\u{301}", "@KIT", "@alex", "@owner", "#1", "lighthouse"] {
        let mut filter = inbox("reviewer:@kit", "returned");
        filter["query"] = json!(q);
        assert_eq!(run(2, "reviewInbox", filter).unwrap()["total"], 1);
    }
    run(2, "sceneReviewApply", change(3, 2, "submit", "New take.")).unwrap();
    assert_eq!(run(0, "reviewInbox", mine.clone()).unwrap()["total"], 0);
    assert_eq!(run(1, "reviewInbox", mine.clone()).unwrap()["total"], 0);
    let result = run(2, "reviewInbox", inbox("unassigned", "active")).unwrap();
    assert_eq!(result["items"][0]["submittedBy"], "alex");
    assert_eq!(result["reviewers"], json!([]));
    run(
        0,
        "updateProjectAccess",
        json!({"id":"sample","owner":"owner","version":2,
        "members":[{"username":"alex","access":"reviewer"}]}),
    )
    .unwrap();
    for i in [1, 2] {
        let result = run(i, "reviewInbox", inbox("all", "active")).unwrap();
        assert_eq!(result["total"], 0);
        assert_eq!(result["projects"], json!([]));
        assert_eq!(
            run(i, "openSceneReview", preview(4, 3, 1))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn editorial_paging_disambiguates_projects_and_limits_results() {
    let mut db = Store::open(":memory:").unwrap();
    for i in 0..42 {
        let mut p = project();
        let id = format!("book{i:02}");
        p["id"] = json!(id);
        save(&mut db, p);
        let mut send = change(1, 0, "submit", "Ready");
        send["id"] = json!(id);
        apply(&mut db, send);
    }
    let mut request = inbox("unassigned", "active");
    request["page"] = json!(900);
    let end = db.call("reviewInbox", request.clone()).unwrap();
    assert_eq!(end["projects"].as_array().unwrap().len(), 42);
    assert_eq!(end["items"].as_array().unwrap().len(), 2);
    assert_eq!(end["items"][1]["id"], "book41");
    assert_eq!(end["items"][1]["sceneId"], "one");
    assert_eq!(end["items"][1]["title"], "one");
    assert_eq!(end["page"], 1);
    request["projectId"] = json!("book01");
    let only = db.call("reviewInbox", request.clone()).unwrap();
    assert_eq!(only["page"], 0);
    assert_eq!(only["counts"]["pending"], 1);
    assert_eq!(only["items"][0]["id"], "book01");
    let mut search = inbox("all", "active");
    search["query"] = json!("BOOK41");
    let matches = db.call("reviewInbox", search).unwrap();
    assert_eq!(matches["projects"].as_array().unwrap().len(), 1);
    assert_eq!(matches["projects"][0]["duplicate"], true);
    assert_eq!(matches["items"][0]["id"], "book41");
    for (k, v) in [
        ("query", json!("q".repeat(161))),
        ("page", json!(-1)),
        ("username", json!("kit")),
        ("order", json!("bad")),
        ("filter", json!("bad")),
        ("audience", json!("reviewer: ")),
        ("audience", json!("mine")),
    ] {
        let mut invalid = request.clone();
        invalid[k] = v;
        assert!(db.call("reviewInbox", invalid).is_err());
    }
}

fn paged_queue(revision: i64) -> Value {
    json!({"id":"sample","revision":revision,"after":0})
}

#[test]
fn review_inbox_and_signoff_follow_growth_compaction_and_source_edits() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("store");
    let mut db = Store::open(&path).unwrap();
    let mut peer = Store::open(&path).unwrap();
    let mut data = project();
    data["scenes"][0]["notes"] = json!("Private instructions");
    data["scenes"][0]["choices"][0]["prior"] =
        json!({"mode":"all","tests":[{"choice":"fork","taken":false}]});
    data["scenes"][1]["choices"] =
        json!([{"id":"fork","label":"Stay here","target":"one","condition":"","effect":""}]);
    save(&mut db, data);
    let mut submit = change(1, 0, "submit", "Check the timing.");
    submit["reviewer"] = json!("@kit");
    let full = apply(&mut db, submit);
    let before = summary(&mut peer, 2);
    db.call("assignScenes",json!({"id":"sample","revision":2,"edit":{"scenes":[{"id":"one","version":0}],"writer":"Lee"}})).unwrap();
    assert_eq!(
        peer.call("reviewInbox", inbox("all", "active")).unwrap()["total"],
        1
    );
    db.call(
        "expandScript",
        json!({"id":"sample","revision":2,"project":full}),
    )
    .unwrap();
    let queue = peer.call("sceneReviewQueue", paged_queue(3)).unwrap();
    assert_eq!(queue["rows"][0]["head"], before);
    assert!(!queue.to_string().contains("Private"));
    assert!(!queue.to_string().contains("timing"));
    for r in [2, 3] {
        let reading=peer.call("scriptRevisionScene",json!({"id":"sample","revision":3,"sourceRevision":r,"sceneId":"one","review":true})).unwrap();
        assert_eq!(reading["targets"]["two"], "two");
        assert_eq!(
            reading["priorSources"][0]["choices"][0]["label"],
            "Stay here"
        );
        assert_eq!(reading["characters"][0]["name"], "Tom");
        assert!(!reading.to_string().contains("Private"));
    }
    let pending = peer.call("reviewInbox", inbox("all", "pending")).unwrap();
    assert_eq!(pending["items"][0]["writer"], "Lee");
    let opened = peer.call("openSceneReview", preview(3, 1, 1)).unwrap();
    assert!(opened.get("project").is_none());
    assert_eq!(opened["paged"]["initialScene"], "one");
    assert_eq!(opened["paged"]["access"], "owner");
    assert!(peer.call("openSceneReview", preview(3, 1, 0)).is_err());
    let mut approve = change(3, 1, "approve", "Ready.");
    approve["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    let saved = db.call("applyScriptReview", approve.clone()).unwrap();
    assert_eq!(saved["revision"], 4);
    assert_eq!(
        peer.call("applyScriptReview", approve.clone()).unwrap(),
        saved
    );
    assert_eq!(
        peer.call("reviewInbox", inbox("all", "approved")).unwrap()["total"],
        1
    );
    assert!(peer.call("sceneReviewHistory", history(3, 1)).is_err());
    let log = peer.call("sceneReviewHistory", history(4, 2)).unwrap();
    assert_eq!(log["items"].as_array().unwrap().len(), 2);
    assert_eq!(log["items"][0]["note"], "Ready.");
    assert_eq!(log["items"][1]["revision"], 2);
    db.call("saveScenes",json!({"id":"sample","revision":4,"scenes":[{ "id":"two","title":"New destination","status":"draft","heading":"","synopsis":"","notes":"","blocks":[],"choices":full["scenes"][1]["choices"] }]})).unwrap();
    assert_eq!(
        peer.call("applyScriptReview", approve).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        peer.call("sceneReviewQueue", paged_queue(5)).unwrap()["rows"][0]["head"]["current"],
        false
    );
    assert_eq!(
        peer.call("reviewInbox", inbox("all", "changed")).unwrap()["total"],
        1
    );
    db.call(
        "applyScriptReview",
        change(5, 2, "submit", "New destination."),
    )
    .unwrap();
    db.call(
        "applyScriptReview",
        change(6, 3, "return", "Adjust the route."),
    )
    .unwrap();
    let restored = db.call("compactScript", reference(7)).unwrap();
    assert_eq!(restored["scenes"][0]["notes"], "Private instructions");
    assert_eq!(restored["scenes"][0]["status"], "draft");
    assert_eq!(summary(&mut peer, 8)["action"], "return");
    assert_eq!(
        peer.call("reviewInbox", inbox("all", "returned")).unwrap()["items"][0]["assignmentVersion"],
        1
    );
    let old = db
        .call(
            "scriptRevisionScene",
            json!({"id":"sample","revision":8,"sourceRevision":4,"sceneId":"one","review":true}),
        )
        .unwrap();
    assert_eq!(old["targets"]["two"], "two");
}

#[test]
fn a_new_decision_without_a_status_change_invalidates_incomplete_queue_reads() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["status"] = json!("review");
    p["scenes"][2]["omitted"] = json!(true);
    p["scenes"][2]["productionNumber"] = json!("3");
    let mut state = 73u32;
    for i in 0..1037 {
        let mut words = String::new();
        for n in 0..(2 + i % 41) {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            words.push_str(&format!(
                "{state:x} {} ",
                ["港", "الليل", "mañana", "눈"][n % 4]
            ));
        }
        let heading = format!("{}End {i}", "River ".repeat(i % 110));
        p["scenes"].as_array_mut().unwrap().push(json!({"id":format!("s{i}"),"title":format!("Stop {i}"),"status":"draft","heading":heading,"synopsis":"","notes":"","choices":[],"blocks":[{"id":format!("l{i}"),"kind":"action","speaker":"","text":words}]}));
    }
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let first = db.call("sceneReviewQueue", paged_queue(1)).unwrap();
    assert_eq!(first["rows"].as_array().unwrap().len(), 512);
    assert_eq!(first["next"], 513);
    let mut next = json!({"id":"sample","revision":1,"after":first["next"],"decisions":0});
    assert_eq!(
        db.call("applyScriptReview", change(1, 0, "submit", "Ready"))
            .unwrap()["revision"],
        1
    );
    assert_eq!(
        db.call("sceneReviewQueue", next.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    next["decisions"] = json!(1);
    let middle = db.call("sceneReviewQueue", next.clone()).unwrap();
    assert_eq!(middle["rows"][0]["position"], 514);
    next["after"] = middle["next"].clone();
    let end = db.call("sceneReviewQueue", next).unwrap();
    assert!(end["next"].is_null());
    let last = end["rows"].as_array().unwrap().last().unwrap();
    assert_eq!(last["id"], "s1036");
    assert_eq!(last["heading"], p["scenes"][1039]["heading"]);
    let mut cut = change(1, 0, "submit", "");
    cut["sceneId"] = json!("three");
    assert!(db.call("applyScriptReview", cut).is_err());
    assert!(
        db.call("applyScriptReview", change(1, 0, "submit", "Again"))
            .is_err()
    );
}

#[test]
fn paged_signoff_respects_scene_reservations_editor_grants_and_actor_bound_retries() {
    let users = [
        ("owner", Role::Editor),
        ("kit", Role::Editor),
        ("admin", Role::Admin),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run = |i: usize, action: &str, p: Value| db.managed_call(&users[i], &users, action, p);
    run(0, "createPagedScript", json!({"project":project()})).unwrap();
    let grant = |version, access: &str| json!({"id":"sample","version":version,"owner":"owner","members":[{"username":"kit","access":access}]});
    run(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    run(
        1,
        "updateSceneReservation",
        json!({"id":"sample","sceneId":"one","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let mut send = change(1, 0, "submit", "Look here.");
    send["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    assert_eq!(
        run(0, "applyScriptReview", send.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    assert_eq!(
        run(1, "applyScriptReview", send.clone()).unwrap()["revision"],
        2
    );
    assert_eq!(
        run(0, "applyScriptReview", send.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    run(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, payload) in [
        ("sceneReviewQueue", paged_queue(2)),
        ("sceneReviewHistory", history(2, 1)),
        ("openSceneReview", preview(2, 1, 0)),
        ("applyScriptReview", send),
        ("applyScriptReview", change(2, 1, "approve", "")),
    ] {
        assert_eq!(run(1, action, payload).unwrap_err().code(), "forbidden");
    }
    assert_eq!(
        run(0, "sceneReviewQueue", paged_queue(2)).unwrap()["rows"][0]["head"]["version"],
        1
    );
}
