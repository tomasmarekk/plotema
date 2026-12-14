use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};
use uuid::Uuid;

const SESSION: &str = "67ff1222-92e7-4e31-bd8e-37b4c8ad2744";
const READ: &str = "d4d8e439-01cd-4a95-b3b2-ff17b046da30";
const OTHER: &str = "7bc7822d-5671-452d-862e-b0b0863598cb";
const TAKE: &str = "54bcb655-f595-4b54-aabe-f010d1867e79";

fn call(store: &mut Store, action: &str, payload: Value) -> Value {
    store
        .call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn reject(store: &mut Store, action: &str, payload: Value, code: &str) {
    assert_eq!(
        store.call(action, payload).unwrap_err().code(),
        code,
        "{action}"
    );
}

fn script() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Hidden project",
        "characters":[
            {"id":"a","name":"Secret speaker","description":"","color":"#fefefe"},
            {"id":"b","name":"Secret listener","description":"","color":"#ababab"}
        ],
        "scenes":[{"id":"s","title":"Hidden location","heading":"","synopsis":"","notes":"Internal notes",
            "status":"draft","choices":[],"blocks":[
                {"id":"cue","kind":"dialogue","text":"Are we there?","speaker":"b",
                    "meta":{"translations":{"fr":{"status":"final","text":"On y est ?"}}}},
                {"id":"source_line","kind":"dialogue","text":"Almost.","speaker":"a",
                    "meta":{"direction":"Original direction","listener":"b",
                        "translations":{"fr":{"status":"final","text":"Presque."}}}}
            ]}]
    })
}

fn plan() -> Value {
    let mut read = json!({"readId":READ,"lineId":"source_line","cueId":"cue",
        "direction":"Read this slowly","listener":"Friend","variant":"",
        "sync":"free","inTime":"","outTime":""});
    let first = read.clone();
    read["readId"] = json!(OTHER);
    read["variant"] = json!("Quieter");
    json!({"alias":"Rehearsal","role":"Voice","brief":"One pair","locale":"","fps":24,"picture":"Cut A",
        "reads":[first,read]})
}

fn issue() -> Value {
    json!({"id":"p","revision":1,"sessionId":SESSION,"plan":plan()})
}

fn reference() -> Value {
    json!({"id":"p","sessionId":SESSION})
}

fn take() -> Value {
    json!({"id":"p","sessionId":SESSION,"version":1,"readId":READ,"action":"take",
        "takeId":TAKE,"actual":"=Secret wording","note":"@Keep this, \"please\"\nnext"})
}

fn choose(version: i64, take_id: &str) -> Value {
    json!({"id":"p","sessionId":SESSION,"version":version,"readId":READ,"action":"choose","takeId":take_id})
}

fn pickup(version: i64, reason: &str) -> Value {
    json!({"id":"p","sessionId":SESSION,"version":version,"readId":READ,"action":"pickup","reason":reason})
}

fn draft() -> Value {
    json!({"id":"p","draftId":SESSION,"name":"Rough","revision":1,"version":0,"speaker":"a","plan":plan()})
}

fn export(store: &mut Store, format: &str) -> String {
    call(
        store,
        "recordingExport",
        json!({"id":"p","sessionId":SESSION,"format":format}),
    )
    .as_str()
    .unwrap()
    .into()
}

fn setup() -> Store {
    let mut store = Store::open(":memory:").unwrap();
    call(&mut store, "save", json!({"project":script()}));
    store
}

#[test]
fn issued_packet_is_immutable_and_retry_safe_across_restore_and_source_changes() {
    let mut store = setup();
    let preview = json!({"id":"p","revision":1,"plan":plan()});
    let packet = call(&mut store, "recordingPreview", preview.clone());
    assert_eq!(
        call(&mut store, "recordingList", json!({"id":"p"})),
        json!([])
    );
    let session = call(&mut store, "recordingIssue", issue());
    assert_eq!(session["packet"], packet);
    assert_eq!(session["speaker"], "a");
    assert!(packet.get("speaker").is_none());
    assert_eq!(session["plan"], plan());
    assert_eq!(session["logs"], json!({}));
    assert_eq!(session["changes"], json!({READ:[], OTHER:[]}));
    assert_eq!(session["summary"]["total"], 2);
    assert_eq!(session["summary"]["version"], 1);
    let csv = export(&mut store, "csv");
    let html = export(&mut store, "html");
    for content in [csv.as_str(), html.as_str()] {
        for word in [
            "Hidden project",
            "Secret speaker",
            "Internal notes",
            "source_line",
            "Original direction",
        ] {
            assert!(!content.contains(word));
        }
        assert!(content.contains("Almost."));
    }

    let mut project = call(&mut store, "get", json!({"id":"p"}));
    project["scenes"][0]["blocks"][1]["text"] = json!("Changed later");
    call(&mut store, "save", json!({"project":project}));
    reject(&mut store, "recordingPreview", preview, "conflict");
    let mut new_issue = issue();
    new_issue["sessionId"] = json!(OTHER);
    reject(&mut store, "recordingIssue", new_issue.clone(), "conflict");
    let changed = call(&mut store, "recordingGet", reference());
    assert_eq!(changed["currentRevision"], 2);
    assert_eq!(changed["changes"], json!({READ:["text"],OTHER:["text"]}));
    assert_eq!(changed["packet"], packet);
    assert_eq!(call(&mut store, "recordingIssue", issue()), changed);
    let mut collision = issue();
    collision["plan"]["role"] = json!("Other role");
    reject(&mut store, "recordingIssue", collision, "conflict");
    assert_eq!(export(&mut store, "csv"), csv);
    assert_eq!(export(&mut store, "html"), html);

    new_issue["revision"] = json!(2);
    call(&mut store, "recordingIssue", new_issue);
    let list = call(&mut store, "recordingList", json!({"id":"p"}));
    assert_eq!(list[0]["sessionId"], OTHER);
    assert_eq!(list[1], session["summary"]);
    call(
        &mut store,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    let restored = call(&mut store, "recordingGet", reference());
    assert_eq!(restored["currentRevision"], 3);
    assert_eq!(restored["changes"], session["changes"]);
    assert_eq!(restored["packet"], packet);
}

#[test]
fn independent_takes_selection_and_pickups_persist_across_connections_and_restarts() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.db");
    let mut first = Store::open(&path).unwrap();
    let mut second = Store::open(&path).unwrap();
    call(&mut first, "save", json!({"project":script()}));
    call(&mut first, "recordingIssue", issue());
    let session = call(&mut first, "recordingLog", take());
    assert_eq!(session["summary"]["version"], 2);
    assert_eq!(session["logs"][READ]["chosen"], "");
    assert_eq!(session["logs"][READ]["takes"][0]["takeId"], TAKE);
    assert!(
        session["logs"][READ]["takes"][0]["createdAt"]
            .as_i64()
            .unwrap()
            > 0
    );
    assert_eq!(session, call(&mut second, "recordingLog", take()));
    reject(&mut second, "recordingLog", pickup(1, "late"), "conflict");
    let mut different = take();
    different["note"] = json!("reused");
    reject(&mut second, "recordingLog", different, "conflict");

    let mut next = take();
    next["version"] = json!(2);
    next["takeId"] = json!(OTHER);
    next["actual"] = json!("");
    next["note"] = json!("");
    call(&mut second, "recordingLog", next);
    call(&mut first, "recordingLog", pickup(3, "  -New reading  "));
    let chosen = call(&mut second, "recordingLog", choose(4, TAKE));
    assert_eq!(chosen["logs"][READ]["chosen"], TAKE);
    assert_eq!(chosen["logs"][READ]["pickup"], "-New reading");
    assert_eq!(chosen["summary"]["selected"], 1);
    assert_eq!(chosen["summary"]["pickups"], 1);
    assert_eq!(chosen["logs"][READ]["takes"].as_array().unwrap().len(), 2);
    assert_eq!(chosen, call(&mut first, "recordingLog", take()));
    assert_eq!(chosen, call(&mut first, "recordingIssue", issue()));
    drop(first);
    drop(second);

    let mut store = Store::open(&path).unwrap();
    assert_eq!(chosen, call(&mut store, "recordingGet", reference()));
    assert_eq!(
        chosen["summary"],
        call(&mut store, "recordingList", json!({"id":"p"}))[0]
    );
    let log = export(&mut store, "log");
    assert!(log.starts_with('\u{feff}'));
    assert!(log.contains(&format!(
        "\"source_line\",\"read_{READ}.wav\",\"1\",\"{TAKE}\""
    )));
    assert!(log.contains(
        "\"\t=Secret wording\",\"\t@Keep this, \"\"please\"\"\nnext\",\"yes\",\"\t-New reading\""
    ));
    assert!(log.contains(OTHER));
    for format in ["csv", "html"] {
        let safe = export(&mut store, format);
        assert!(!safe.contains("Secret wording"));
        assert!(!safe.contains("New reading"));
        assert!(!safe.contains("Keep this"));
    }
    let switch = call(&mut store, "recordingLog", choose(5, OTHER));
    assert_eq!(switch["logs"][READ]["chosen"], OTHER);
    let cleared = call(&mut store, "recordingLog", choose(6, ""));
    assert_eq!(cleared["summary"]["selected"], 0);
    assert_eq!(cleared["summary"]["pickups"], 1);
    let done = call(&mut store, "recordingLog", pickup(7, ""));
    assert_eq!(done["summary"]["pickups"], 0);
    assert_eq!(done["summary"]["version"], 8);
    assert_eq!(
        call(&mut store, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn drafts_can_be_incomplete_survive_issue_and_require_current_script_and_draft_versions() {
    let mut store = setup();
    let mut empty = draft();
    empty["speaker"] = json!("");
    empty["plan"]["role"] = json!("");
    empty["plan"]["alias"] = json!("");
    empty["plan"]["reads"] = json!([]);
    let created = call(&mut store, "recordingDraftSave", empty.clone());
    assert_eq!(created["summary"]["total"], 0);
    assert_eq!(created["summary"]["version"], 1);
    let key = json!({"id":"p","draftId":SESSION});
    assert_eq!(created, call(&mut store, "recordingDraftGet", key.clone()));
    reject(&mut store, "recordingDraftSave", empty, "conflict");
    let mut in_progress = draft();
    in_progress["version"] = json!(1);
    in_progress["plan"]["reads"][0]["inTime"] = json!("01:02");
    in_progress["plan"]["reads"][1]["lineId"] = json!("");
    let updated = call(&mut store, "recordingDraftSave", in_progress.clone());
    assert_eq!(updated["plan"], in_progress["plan"]);
    assert_eq!(updated["summary"]["version"], 2);
    call(&mut store, "recordingIssue", issue());
    assert_eq!(updated, call(&mut store, "recordingDraftGet", key.clone()));
    assert_eq!(
        call(&mut store, "recordingDraftList", json!({"id":"p"})),
        json!([updated["summary"]])
    );
    let mut head = call(&mut store, "get", json!({"id":"p"}));
    head["scenes"][0]["blocks"] = json!([]);
    call(&mut store, "save", json!({"project":head}));
    assert_eq!(updated, call(&mut store, "recordingDraftGet", key.clone()));
    in_progress["version"] = json!(2);
    reject(
        &mut store,
        "recordingDraftSave",
        in_progress.clone(),
        "conflict",
    );
    in_progress["revision"] = json!(2);
    reject(&mut store, "recordingDraftSave", in_progress, "invalid");
    reject(
        &mut store,
        "recordingDraftDelete",
        json!({"id":"p","draftId":SESSION,"version":1}),
        "conflict",
    );
    assert_eq!(
        call(
            &mut store,
            "recordingDraftDelete",
            json!({"id":"p","draftId":SESSION,"version":2})
        ),
        Value::Null
    );
    reject(&mut store, "recordingDraftGet", key, "not_found");
    assert_eq!(
        call(&mut store, "recordingDraftList", json!({"id":"p"})),
        json!([])
    );
    let session = call(&mut store, "recordingGet", reference());
    assert_eq!(session["changes"][READ], json!(["missing", "cue"]));
    assert_eq!(session["speaker"], "a");
}

#[test]
fn localized_session_keeps_its_original_speaker_and_approved_words_after_reassignment() {
    let mut store = setup();
    let mut localized = issue();
    localized["plan"]["locale"] = json!("fr");
    let session = call(&mut store, "recordingIssue", localized);
    assert_eq!(session["speaker"], "a");
    assert_eq!(session["packet"]["reads"][0]["text"], "Presque.");
    let mut project = call(&mut store, "get", json!({"id":"p"}));
    let source = &mut project["scenes"][0]["blocks"][1];
    source["speaker"] = json!("b");
    source["meta"]["translations"]["fr"]["status"] = json!("review");
    call(&mut store, "save", json!({"project":project}));
    let logged = call(&mut store, "recordingLog", take());
    assert_eq!(logged["packet"], session["packet"]);
    assert_eq!(logged["speaker"], "a");
    assert_eq!(logged["changes"][READ], json!(["speaker", "translation"]));
    assert_eq!(logged, call(&mut store, "recordingGet", reference()));
}

#[test]
fn invalid_inputs_never_change_a_log_or_create_a_draft() {
    let mut store = setup();
    for (field, invalid) in [
        ("speaker", json!("absent")),
        ("draftId", json!("not-a-uuid")),
        ("name", json!("   ")),
        ("name", json!("a\nb")),
        ("name", json!("é".repeat(513))),
    ] {
        let mut bad = draft();
        bad[field] = invalid;
        reject(&mut store, "recordingDraftSave", bad, "invalid");
    }
    assert_eq!(
        call(&mut store, "recordingDraftList", json!({"id":"p"})),
        json!([])
    );
    let mut malformed = issue();
    malformed["sessionId"] = json!(Uuid::nil().to_string());
    reject(&mut store, "recordingIssue", malformed, "invalid");
    call(&mut store, "recordingIssue", issue());
    let saved = call(&mut store, "recordingLog", take());
    let mut bad = take();
    bad["version"] = json!(2);
    bad["takeId"] = json!(OTHER);
    for (field, invalid) in [
        ("readId", json!(SESSION)),
        ("takeId", json!("x")),
        ("actual", json!("a\0b")),
        ("actual", json!("a".repeat(16_385))),
        ("note", json!("é".repeat(2049))),
        ("note", json!(false)),
        ("action", json!("remove")),
        ("createdAt", json!(123)),
        ("command", json!("DraftDelete")),
        ("reason", json!("x")),
    ] {
        let mut request = bad.clone();
        request[field] = invalid;
        reject(&mut store, "recordingLog", request, "invalid");
    }
    reject(
        &mut store,
        "recordingLog",
        pickup(2, &"a".repeat(4097)),
        "invalid",
    );
    reject(&mut store, "recordingLog", choose(2, OTHER), "invalid");
    let mut wrong_read = choose(2, TAKE);
    wrong_read["readId"] = json!(OTHER);
    reject(&mut store, "recordingLog", wrong_read, "invalid");
    reject(
        &mut store,
        "recordingExport",
        json!({"id":"p","sessionId":SESSION,"format":"raw"}),
        "invalid",
    );
    assert_eq!(saved, call(&mut store, "recordingGet", reference()));
}

#[test]
fn per_read_take_limits_rollback_and_leave_other_reads_available() {
    let mut store = setup();
    call(&mut store, "recordingIssue", issue());
    let mut append = take();
    for version in 1..=128 {
        append["version"] = json!(version);
        append["takeId"] = json!(Uuid::new_v4().to_string());
        call(&mut store, "recordingLog", append.clone());
    }
    append["version"] = json!(129);
    append["takeId"] = json!(Uuid::new_v4().to_string());
    reject(&mut store, "recordingLog", append.clone(), "invalid");
    append["readId"] = json!(OTHER);
    let result = call(&mut store, "recordingLog", append);
    assert_eq!(result["summary"]["version"], 130);
    assert_eq!(result["logs"][READ]["takes"].as_array().unwrap().len(), 128);
    assert_eq!(result["logs"][OTHER]["takes"].as_array().unwrap().len(), 1);
}

fn apply(revision: i64, version: i64, ids: &[&str]) -> Value {
    json!({"id":"p","sessionId":SESSION,"revision":revision,"version":version,"lineIds":ids})
}

#[test]
fn applying_all_variants_changes_only_source_voice_and_preserves_every_take() {
    let mut store = setup();
    call(&mut store, "recordingIssue", issue());
    call(&mut store, "recordingLog", take());
    call(&mut store, "recordingLog", choose(2, TAKE));
    // The second read has no chosen take yet.
    reject(
        &mut store,
        "recordingApply",
        apply(1, 3, &["source_line"]),
        "invalid",
    );
    let mut pickup_second = pickup(3, "Pronunciation");
    pickup_second["readId"] = json!(OTHER);
    let session = call(&mut store, "recordingLog", pickup_second);
    let updated = call(&mut store, "recordingApply", apply(1, 4, &["source_line"]));
    let mut expected = script();
    expected["scenes"][0]["blocks"][1]["meta"]["voice"] = json!("pickup");
    expected["revision"] = json!(2);
    expected["updatedAt"] = updated["updatedAt"].clone();
    assert_eq!(updated, expected);
    let inspected = call(&mut store, "recordingGet", reference());
    assert_eq!(inspected["logs"], session["logs"]);
    assert_eq!(inspected["summary"], session["summary"]);
    assert_eq!(inspected["changes"], session["changes"]);
    reject(
        &mut store,
        "recordingApply",
        apply(2, 4, &["source_line"]),
        "invalid",
    );
    let mut other_take = take();
    other_take["version"] = json!(4);
    other_take["readId"] = json!(OTHER);
    other_take["takeId"] = json!(SESSION);
    call(&mut store, "recordingLog", other_take);
    let mut choose_second = choose(5, SESSION);
    choose_second["readId"] = json!(OTHER);
    call(&mut store, "recordingLog", choose_second);
    // With both takes chosen, an explicit pickup still wins.
    reject(
        &mut store,
        "recordingApply",
        apply(2, 6, &["source_line"]),
        "invalid",
    );
    let mut clear = pickup(6, "");
    clear["readId"] = json!(OTHER);
    call(&mut store, "recordingLog", clear);
    let recorded = call(&mut store, "recordingApply", apply(2, 7, &["source_line"]));
    expected["scenes"][0]["blocks"][1]["meta"]["voice"] = json!("recorded");
    expected["revision"] = json!(3);
    expected["updatedAt"] = recorded["updatedAt"].clone();
    assert_eq!(recorded, expected);
    let history = call(&mut store, "history", json!({"id":"p"}));
    assert_eq!(history.as_array().unwrap().len(), 3);
}

#[test]
fn status_batch_is_atomic_and_checks_both_versions_and_every_selected_line() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.db");
    let mut first = Store::open(&path).unwrap();
    let mut second = Store::open(&path).unwrap();
    let mut project = script();
    project["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"last","text":"Safe now.","kind":"dialogue","speaker":"a"}));
    let original = call(&mut first, "save", json!({"project":project}));
    let mut request = issue();
    request["plan"]["reads"][1]["lineId"] = json!("last");
    call(&mut first, "recordingIssue", request);
    call(&mut second, "recordingLog", pickup(1, "Retake"));
    let batch = ["source_line", "last"];
    reject(
        &mut first,
        "recordingApply",
        apply(1, 1, &batch),
        "conflict",
    );
    for selected in [
        &[][..],
        &["source_line", "source_line"],
        &["cue"],
        &["last", "missing"],
        &batch,
    ] {
        reject(
            &mut first,
            "recordingApply",
            apply(1, 2, selected),
            "invalid",
        );
    }
    let mut forged = apply(1, 2, &["source_line"]);
    forged["voice"] = json!("recorded");
    reject(&mut first, "recordingApply", forged, "invalid");
    assert_eq!(original, call(&mut first, "get", json!({"id":"p"})));
    let mut other = pickup(2, "Retake two");
    other["readId"] = json!(OTHER);
    call(&mut second, "recordingLog", other);
    let mut edited = original.clone();
    edited["title"] = json!("Renamed elsewhere");
    call(&mut second, "save", json!({"project":edited}));
    reject(
        &mut first,
        "recordingApply",
        apply(1, 3, &batch),
        "conflict",
    );
    let result = call(&mut first, "recordingApply", apply(2, 3, &batch));
    let blocks = &result["scenes"][0]["blocks"];
    assert_eq!(result["revision"], 3);
    assert_eq!(result["title"], "Renamed elsewhere");
    assert_eq!(blocks[0], original["scenes"][0]["blocks"][0]);
    assert_eq!(blocks[1]["meta"]["voice"], "pickup");
    assert_eq!(blocks[2]["meta"], json!({"voice":"pickup"}));
    assert_eq!(call(&mut second, "get", json!({"id":"p"})), result);
}

#[test]
fn changed_cue_of_one_variant_and_parenthetical_both_prevent_status_apply() {
    let mut store = setup();
    let mut request = issue();
    request["plan"]["reads"][0]["cueId"] = json!("");
    call(&mut store, "recordingIssue", request);
    call(&mut store, "recordingLog", pickup(1, "Again"));
    let mut first = call(&mut store, "get", json!({"id":"p"}));
    first["scenes"][0]["blocks"][0]["text"] = json!("Already?");
    call(&mut store, "save", json!({"project":first}));
    let changed = call(&mut store, "recordingGet", reference());
    assert_eq!(changed["changes"], json!({READ:[], OTHER:["cue"]}));
    reject(
        &mut store,
        "recordingApply",
        apply(2, 2, &["source_line"]),
        "invalid",
    );
    let mut current = script();
    current["revision"] = json!(2);
    current["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .insert(
            1,
            json!({"id":"direction","kind":"parenthetical","text":"Hurried","speaker":""}),
        );
    call(&mut store, "save", json!({"project":current}));
    let changed = call(&mut store, "recordingGet", reference());
    assert_eq!(
        changed["changes"],
        json!({READ:["direction"], OTHER:["direction"]})
    );
    reject(
        &mut store,
        "recordingApply",
        apply(3, 2, &["source_line"]),
        "invalid",
    );
    assert_eq!(
        call(&mut store, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn applying_one_matching_line_ignores_changed_unselected_lines() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = script();
    project["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"last","text":"Earlier reading","kind":"dialogue","speaker":"a"}));
    let mut original = call(&mut store, "save", json!({"project":project}));
    let mut request = issue();
    request["plan"]["reads"][1]["lineId"] = json!("last");
    call(&mut store, "recordingIssue", request);
    call(&mut store, "recordingLog", pickup(1, "Replace"));
    let mut second = pickup(2, "Later");
    second["readId"] = json!(OTHER);
    call(&mut store, "recordingLog", second);
    original["scenes"][0]["blocks"][2]["speaker"] = json!("b");
    original["scenes"][0]["blocks"][2]["text"] = json!("Rewritten");
    let head = call(&mut store, "save", json!({"project":original}));
    reject(
        &mut store,
        "recordingApply",
        apply(2, 3, &["source_line", "last"]),
        "invalid",
    );
    assert_eq!(call(&mut store, "get", json!({"id":"p"})), head);
    let updated = call(&mut store, "recordingApply", apply(2, 3, &["source_line"]));
    assert_eq!(updated["revision"], 3);
    assert_eq!(
        updated["scenes"][0]["blocks"][2],
        head["scenes"][0]["blocks"][2]
    );
    assert_eq!(updated["scenes"][0]["blocks"][1]["meta"]["voice"], "pickup");
}

#[test]
fn translated_sessions_never_apply_to_the_source_even_with_matching_words() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = script();
    project["scenes"][0]["blocks"][1]["meta"]["translations"]["fr"]["text"] = json!("Almost.");
    call(&mut store, "save", json!({"project":project}));
    let mut localized = issue();
    localized["plan"]["locale"] = json!("fr");
    call(&mut store, "recordingIssue", localized);
    call(&mut store, "recordingLog", pickup(1, "Retake"));
    reject(
        &mut store,
        "recordingApply",
        apply(1, 2, &["source_line"]),
        "invalid",
    );
    assert_eq!(call(&mut store, "get", json!({"id":"p"}))["revision"], 1);
}

fn requests() -> [(&'static str, Value); 11] {
    [
        ("recordingList", json!({"id":"p"})),
        (
            "recordingPreview",
            json!({"id":"p","revision":1,"plan":plan()}),
        ),
        ("recordingGet", reference()),
        ("recordingIssue", issue()),
        ("recordingLog", take()),
        ("recordingApply", apply(1, 2, &["source_line"])),
        (
            "recordingExport",
            json!({"id":"p","sessionId":SESSION,"format":"log"}),
        ),
        ("recordingDraftSave", draft()),
        ("recordingDraftGet", json!({"id":"p","draftId":SESSION})),
        ("recordingDraftList", json!({"id":"p"})),
        (
            "recordingDraftDelete",
            json!({"id":"p","draftId":SESSION,"version":1}),
        ),
    ]
}

#[test]
fn recordings_stay_in_the_workspace_and_survive_archive_while_all_access_is_suspended() {
    let mut store = setup();
    let draft = call(&mut store, "recordingDraftSave", draft());
    call(&mut store, "recordingIssue", issue());
    let session = call(&mut store, "recordingLog", take());
    let project = call(&mut store, "get", json!({"id":"p"}));
    let text = call(
        &mut store,
        "export",
        json!({"project":project,"format":"json"}),
    );
    for field in [SESSION, TAKE, "Secret wording", "Rough", "Rehearsal"] {
        assert!(!text.as_str().unwrap().contains(field));
    }
    let copy = call(&mut store, "import", json!({"text":text,"format":"json"}));
    call(&mut store, "save", json!({"project":copy}));
    for action in ["recordingList", "recordingDraftList"] {
        assert_eq!(
            call(&mut store, action, json!({"id":copy["id"]})),
            json!([])
        );
    }
    reject(
        &mut store,
        "recordingGet",
        json!({"id":copy["id"],"sessionId":SESSION}),
        "not_found",
    );
    reject(
        &mut store,
        "recordingDraftGet",
        json!({"id":copy["id"],"draftId":SESSION}),
        "not_found",
    );
    let mut copy_issue = issue();
    copy_issue["id"] = copy["id"].clone();
    assert_eq!(
        call(&mut store, "recordingIssue", copy_issue)["logs"],
        json!({})
    );
    call(&mut store, "archive", json!({"id":"p","revision":1}));
    for (action, payload) in requests() {
        reject(&mut store, action, payload, "not_found");
    }
    call(&mut store, "unarchive", json!({"id":"p","revision":2}));
    let restored = call(&mut store, "recordingGet", reference());
    assert_eq!(restored["logs"], session["logs"]);
    assert_eq!(restored["packet"], session["packet"]);
    assert_eq!(restored["currentRevision"], 3);
    assert_eq!(
        call(
            &mut store,
            "recordingDraftGet",
            json!({"id":"p","draftId":SESSION})
        ),
        draft
    );
}

#[test]
fn access_requires_active_project_editor_even_when_workspace_role_is_editor() {
    let mut store = setup();
    store.enable_project_access().unwrap();
    let accounts: Vec<Account> = [
        ("Admin", Role::Admin),
        ("Editor", Role::Editor),
        ("Viewer", Role::Editor),
        ("Reader", Role::Reviewer),
    ]
    .into_iter()
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    })
    .collect();
    let access = json!({"id":"p","version":0,"owner":null,"members":[
        {"username":"Editor","access":"editor"},{"username":"Viewer","access":"reviewer"},{"username":"Reader","access":"reviewer"}
    ]});
    store
        .managed_call(&accounts[0], &accounts, "updateProjectAccess", access)
        .unwrap();
    for (action, payload) in requests() {
        for actor in &accounts[2..] {
            let code = store
                .managed_call(actor, &accounts, action, payload.clone())
                .unwrap_err()
                .code();
            assert_eq!(code, "forbidden", "{action} {}", actor.username);
        }
    }
    for (action, payload) in [
        ("recordingDraftSave", draft()),
        ("recordingIssue", issue()),
        ("recordingLog", take()),
    ] {
        store
            .managed_call(&accounts[1], &accounts, action, payload)
            .unwrap();
    }
    let session = store
        .managed_call(&accounts[0], &accounts, "recordingGet", reference())
        .unwrap();
    assert_eq!(session["logs"][READ]["takes"][0]["takeId"], TAKE);
    store
        .managed_call(
            &accounts[1],
            &accounts,
            "recordingLog",
            pickup(2, "Listen again"),
        )
        .unwrap();
    let project = store
        .managed_call(
            &accounts[1],
            &accounts,
            "recordingApply",
            apply(1, 3, &["source_line"]),
        )
        .unwrap();
    assert_eq!(project["scenes"][0]["blocks"][1]["meta"]["voice"], "pickup");
    store.managed_call(&accounts[0],&accounts,"updateProjectAccess",json!({
        "id":"p","version":1,"owner":null,"members":[{"username":"Editor","access":"reviewer"}]
    })).unwrap();
    for (action, payload) in requests() {
        assert_eq!(
            store
                .managed_call(&accounts[1], &accounts, action, payload)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    store
        .managed_call(
            &accounts[0],
            &accounts,
            "archive",
            json!({"id":"p","revision":2}),
        )
        .unwrap();
    for (action, payload) in requests() {
        assert_eq!(
            store
                .managed_call(&accounts[0], &accounts, action, payload)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}
