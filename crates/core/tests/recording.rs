use base64::{Engine as _, engine::general_purpose::STANDARD};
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
    // Both rows roll back when the append pushes a read over the limit.
    reject(&mut store, "recordingAudioAdd", attach(129), "invalid");
    reject(
        &mut store,
        "recordingAudioGet",
        audio_get("original"),
        "not_found",
    );
    let mut other = attach(129);
    other["readId"] = json!(OTHER);
    let attached = call(&mut store, "recordingAudioAdd", other);
    assert_eq!(attached["summary"]["version"], 130);
    append["readId"] = json!(OTHER);
    append["version"] = json!(130);
    let result = call(&mut store, "recordingLog", append);
    assert_eq!(result["summary"]["version"], 131);
    assert_eq!(result["logs"][READ]["takes"].as_array().unwrap().len(), 128);
    assert_eq!(result["logs"][OTHER]["takes"].as_array().unwrap().len(), 2);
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
    project["scenes"][0]["blocks"][1]["meta"]["voice"] = json!("recorded");
    call(&mut store, "save", json!({"project":project}));
    let mut localized = issue();
    localized["plan"]["locale"] = json!("fr");
    call(&mut store, "recordingIssue", localized);
    call(&mut store, "recordingLog", pickup(1, "Retake"));
    let updated = call(&mut store, "recordingApply", apply(1, 2, &["source_line"]));
    let meta = &updated["scenes"][0]["blocks"][1]["meta"];
    assert_eq!(meta["voice"], "recorded");
    assert_eq!(meta["voiceTracks"], json!({"fr":{"voice":"pickup"}}));
    assert_eq!(updated["revision"], 2);
    assert_eq!(call(&mut store, "get", json!({"id":"p"})), updated);
}

fn requests() -> [(&'static str, Value); 19] {
    [
        ("recordingList", json!({"id":"p"})),
        (
            "recordingQueue",
            json!({"id":"p","revision":1,"selection":{"speaker":"a","locale":"","query":"","limit":20,"offset":0}}),
        ),
        (
            "recordingSource",
            json!({"id":"p","revision":1,"locale":"fr","lineIds":["source_line"]}),
        ),
        (
            "recordingPreview",
            json!({"id":"p","revision":1,"plan":plan()}),
        ),
        ("recordingGet", reference()),
        ("recordingIssue", issue()),
        ("recordingLog", take()),
        ("recordingAudioCheck", check()),
        ("recordingAudioAdd", attach(1)),
        ("recordingAudioGet", audio_get("original")),
        ("recordingAudioRemove", remove(1, "")),
        ("recordingAudioExport", batch(1, 1, &[READ])),
        (
            "recordingAudioLink",
            json!({"id":"p","sessionId":SESSION,"version":1,"revision":1,"readIds":[READ],"fit":true}),
        ),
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
    let attached = store
        .managed_call(&accounts[1], &accounts, "recordingAudioAdd", attach(3))
        .unwrap();
    let metadata = &attached["logs"][READ]["takes"][0]["audio"];
    assert_eq!(metadata["sampleRate"], 8000);
    let original = store
        .managed_call(
            &accounts[0],
            &accounts,
            "recordingAudioGet",
            audio_get("original"),
        )
        .unwrap();
    assert_eq!(original["base64"], check()["base64"]);
    assert!(
        store
            .managed_call(
                &accounts[1],
                &accounts,
                "getAsset",
                json!({"hash":metadata["hash"]})
            )
            .is_err()
    );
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

// A 100 ms mono take with a private chunk that cannot appear in deliveries.
fn wav() -> Vec<u8> {
    let mut data =
        b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0".to_vec();
    data.extend_from_slice(b"iXML\x06\0\0\0SECRETdata");
    data.extend_from_slice(&1600_u32.to_le_bytes());
    data.extend_from_slice(&[0x42; 1600]);
    let size = (data.len() - 8) as u32;
    data[4..8].copy_from_slice(&size.to_le_bytes());
    data
}

fn check() -> Value {
    json!({"id":"p","base64":STANDARD.encode(wav())})
}

fn attach(version: i64) -> Value {
    json!({"id":"p","sessionId":SESSION,"takeId":TAKE,"readId":READ,
        "version":version,"base64":STANDARD.encode(wav())})
}

fn remove(version: i64, hash: &str) -> Value {
    json!({"id":"p","sessionId":SESSION,"takeId":TAKE,"version":version,"hash":hash})
}

fn audio_get(format: &str) -> Value {
    json!({"id":"p","sessionId":SESSION,"takeId":TAKE,"format":format})
}

fn batch(revision: i64, version: i64, reads: &[&str]) -> Value {
    json!({"id":"p","sessionId":SESSION,"revision":revision,"version":version,"readIds":reads})
}

#[test]
fn original_is_private_and_get_returns_verified_audio_in_each_format() {
    let mut store = setup();
    let before = call(&mut store, "recordingIssue", issue());
    let mut metadata = call(&mut store, "recordingAudioCheck", check());
    let peaks = metadata.as_object_mut().unwrap().remove("peaks").unwrap();
    assert_eq!(peaks.as_array().unwrap().len(), 256);
    assert_eq!(metadata["durationMs"], 100);
    assert_eq!(metadata["bytes"], wav().len());
    assert_eq!(call(&mut store, "recordingGet", reference()), before);
    reject(
        &mut store,
        "recordingAudioGet",
        audio_get("original"),
        "not_found",
    );
    let mut add = attach(1);
    add["actual"] = json!("Private line");
    add["note"] = json!("Private note");
    let added = call(&mut store, "recordingAudioAdd", add.clone());
    assert_eq!(added["summary"]["version"], 2);
    assert_eq!(added["summary"]["selected"], 0);
    let logged = &added["logs"][READ]["takes"][0];
    assert_eq!(logged["audio"], metadata);
    assert_eq!(logged["note"], add["note"]);
    assert_eq!(logged["actual"], add["actual"]);
    assert_eq!(call(&mut store, "recordingAudioAdd", add), added);
    let get = call(&mut store, "recordingAudioGet", audio_get("original"));
    assert_eq!(get["base64"], check()["base64"]);
    assert_eq!(get["peaks"], peaks);
    for format in ["clean", "preview"] {
        let response = call(&mut store, "recordingAudioGet", audio_get(format));
        let bytes = STANDARD
            .decode(response["base64"].as_str().unwrap())
            .unwrap();
        assert_eq!(bytes.len(), 1644);
        assert_eq!(&bytes[44..], &wav()[58..]);
        assert!(!bytes.windows(6).any(|s| s == b"SECRET"));
        assert_eq!(response["peaks"], peaks);
    }
    let mut wrong = audio_get("original");
    wrong["sessionId"] = json!(OTHER);
    reject(&mut store, "recordingAudioGet", wrong.clone(), "not_found");
    let mut other = script();
    other["id"] = json!("other");
    call(&mut store, "save", json!({"project":other}));
    wrong["id"] = json!("other");
    wrong["sessionId"] = json!(SESSION);
    reject(&mut store, "recordingAudioGet", wrong, "not_found");
    reject(
        &mut store,
        "getAsset",
        json!({"hash":metadata["hash"]}),
        "not_found",
    );
    let project = call(&mut store, "get", json!({"id":"p"}));
    assert_eq!(project["revision"], 1);
    assert!(project.get("assets").is_none());
    for text in [
        project.to_string(),
        export(&mut store, "html"),
        export(&mut store, "csv"),
    ] {
        assert!(!text.contains(metadata["hash"].as_str().unwrap()));
        assert!(!text.contains("Private"));
    }
    call(&mut store, "archive", json!({"id":"p","revision":1}));
    reject(
        &mut store,
        "recordingAudioGet",
        audio_get("original"),
        "not_found",
    );
    call(&mut store, "unarchive", json!({"id":"p","revision":2}));
    assert_eq!(
        call(&mut store, "recordingAudioGet", audio_get("original")),
        get
    );
}

#[test]
fn manual_attachment_removal_and_delayed_retries_do_not_change_take_details() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.db");
    let mut first = Store::open(&path).unwrap();
    call(&mut first, "save", json!({"project":script()}));
    call(&mut first, "recordingIssue", issue());
    let manual = call(&mut first, "recordingLog", take());
    call(&mut first, "recordingLog", choose(2, TAKE));
    let mut conflicting = attach(3);
    conflicting["actual"] = json!("Different");
    reject(&mut first, "recordingAudioAdd", conflicting, "conflict");
    let mut second = Store::open(&path).unwrap();
    let attached = call(&mut first, "recordingAudioAdd", attach(3));
    let hash = attached["logs"][READ]["takes"][0]["audio"]["hash"]
        .as_str()
        .unwrap();
    assert_eq!(attached["summary"]["selected"], 1);
    assert_eq!(call(&mut second, "recordingAudioAdd", attach(3)), attached);
    let mut changed = attach(3);
    let mut data = wav();
    data[100] ^= 1;
    changed["base64"] = json!(STANDARD.encode(data));
    reject(
        &mut second,
        "recordingAudioAdd",
        changed.clone(),
        "conflict",
    );
    reject(&mut second, "recordingAudioAdd", attach(4), "conflict");
    let mut duplicate = attach(4);
    duplicate["takeId"] = json!(OTHER);
    reject(&mut second, "recordingAudioAdd", duplicate, "invalid");
    let marked = call(&mut first, "recordingLog", pickup(4, "A longer pause"));
    assert_eq!(call(&mut second, "recordingAudioAdd", attach(3)), marked);
    reject(
        &mut second,
        "recordingAudioRemove",
        remove(4, hash),
        "conflict",
    );
    reject(
        &mut second,
        "recordingAudioRemove",
        remove(5, &"0".repeat(64)),
        "conflict",
    );
    drop(first);
    drop(second);
    let mut reopened = Store::open(&path).unwrap();
    assert_eq!(call(&mut reopened, "recordingGet", reference()), marked);
    let removed = call(&mut reopened, "recordingAudioRemove", remove(5, hash));
    assert_eq!(removed["summary"]["version"], 6);
    assert_eq!(removed["summary"]["selected"], 0);
    assert_eq!(removed["logs"][READ]["pickup"], "A longer pause");
    assert_eq!(
        removed["logs"][READ]["takes"],
        manual["logs"][READ]["takes"]
    );
    reject(
        &mut reopened,
        "recordingAudioGet",
        audio_get("clean"),
        "not_found",
    );
    reject(&mut reopened, "recordingAudioAdd", attach(3), "conflict");
    changed["version"] = json!(6);
    let replaced = call(&mut reopened, "recordingAudioAdd", changed);
    assert_ne!(replaced["logs"][READ]["takes"][0]["audio"]["hash"], hash);
    reject(
        &mut reopened,
        "recordingAudioRemove",
        remove(7, hash),
        "conflict",
    );
    assert_eq!(call(&mut reopened, "recordingGet", reference()), replaced);
}

#[test]
fn invalid_or_corrupt_recordings_cannot_be_uploaded_played_or_delivered() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.db");
    let mut store = Store::open(&path).unwrap();
    call(&mut store, "save", json!({"project":script()}));
    let before = call(&mut store, "recordingIssue", issue());
    for (field, bad) in [
        ("base64", json!("!")),
        ("base64", json!(STANDARD.encode("RIFF"))),
        ("base64", json!("a".repeat(8 * 1024 * 1024 + 4))),
        ("takeId", json!("")),
        ("readId", json!(SESSION)),
        ("note", json!("a".repeat(4097))),
        ("actual", json!("a\0b")),
        ("command", json!("AudioGet")),
        ("hash", json!("injected")),
    ] {
        let mut upload = attach(1);
        upload[field] = bad;
        reject(&mut store, "recordingAudioAdd", upload, "invalid");
    }
    reject(
        &mut store,
        "recordingAudioGet",
        audio_get("unknown"),
        "invalid",
    );
    assert_eq!(call(&mut store, "recordingGet", reference()), before);
    call(&mut store, "recordingAudioAdd", attach(1));
    call(&mut store, "recordingLog", choose(2, TAKE));
    let mut data = wav();
    data[500] ^= 1;
    let db = rusqlite::Connection::open(path).unwrap();
    db.execute("UPDATE recording_audio SET data=?1", [data])
        .unwrap();
    for format in ["original", "clean", "preview"] {
        reject(
            &mut store,
            "recordingAudioGet",
            audio_get(format),
            "storage",
        );
    }
    reject(
        &mut store,
        "recordingAudioExport",
        batch(1, 3, &[READ]),
        "storage",
    );
}

// Inspect the binary directory and follow its offsets, just as a ZIP reader
// would. Nothing apart from the two listed audio files should be present.
fn assert_archive(bytes: &[u8], files: &[(&str, &[u8])]) {
    let word = |pos| u16::from_le_bytes(bytes[pos..pos + 2].try_into().unwrap()) as usize;
    let dword = |pos| u32::from_le_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
    let end = bytes.len() - 22;
    assert_eq!(&bytes[end..end + 4], b"PK\x05\x06");
    assert_eq!(word(end + 8), files.len());
    assert_eq!(word(end + 10), files.len());
    assert_eq!(word(end + 20), 0);
    let mut directory = dword(end + 16);
    assert_eq!(directory + dword(end + 12), end);
    let mut offset = 0;
    for (name, data) in files {
        assert_eq!(&bytes[directory..directory + 4], b"PK\x01\x02");
        assert_eq!(dword(directory + 42), offset);
        assert_eq!(word(directory + 10), 0);
        assert_eq!(dword(directory + 16), crc32fast::hash(data) as usize);
        assert_eq!(dword(directory + 20), data.len());
        assert_eq!(dword(directory + 24), data.len());
        assert_eq!(word(directory + 28), name.len());
        assert_eq!(word(directory + 30) + word(directory + 32), 0);
        assert_eq!(
            &bytes[directory + 46..directory + 46 + name.len()],
            name.as_bytes()
        );
        assert_eq!(&bytes[offset..offset + 4], b"PK\x03\x04");
        assert_eq!(
            &bytes[offset + 4..offset + 30],
            &bytes[directory + 6..directory + 32]
        );
        let payload = offset + 30 + name.len();
        assert_eq!(&bytes[offset + 30..payload], name.as_bytes());
        assert_eq!(&bytes[payload..payload + data.len()], *data);
        offset = payload + data.len();
        directory += 46 + name.len();
    }
    assert_eq!(offset, dword(end + 16));
    assert_eq!(directory, end);
}

#[test]
fn localized_audio_zip_uses_packet_names_and_order_and_excludes_all_private_metadata() {
    let mut store = setup();
    let mut localized = issue();
    localized["plan"]["locale"] = json!("FR");
    let issued = call(&mut store, "recordingIssue", localized);
    let mut first = attach(1);
    first["note"] = json!("Private producer note");
    call(&mut store, "recordingAudioAdd", first);
    call(&mut store, "recordingLog", choose(2, TAKE));
    let mut second = attach(3);
    second["readId"] = json!(OTHER);
    second["takeId"] = json!(OTHER);
    let mut alternate = wav();
    alternate[100] ^= 1;
    second["base64"] = json!(STANDARD.encode(&alternate));
    call(&mut store, "recordingAudioAdd", second);
    let mut selection = choose(4, OTHER);
    selection["readId"] = json!(OTHER);
    call(&mut store, "recordingLog", selection);
    let base64 = call(
        &mut store,
        "recordingAudioExport",
        batch(1, 5, &[OTHER, READ]),
    );
    assert_eq!(
        base64,
        call(
            &mut store,
            "recordingAudioExport",
            batch(1, 5, &[READ, OTHER])
        )
    );
    let zip = STANDARD.decode(base64.as_str().unwrap()).unwrap();
    let clean = call(&mut store, "recordingAudioGet", audio_get("clean"));
    let data = STANDARD.decode(clean["base64"].as_str().unwrap()).unwrap();
    let mut alternate = data.clone();
    alternate[100 - 14] ^= 1;
    let rows = &issued["packet"]["reads"];
    assert_archive(
        &zip,
        &[
            (rows[0]["filename"].as_str().unwrap(), &data),
            (rows[1]["filename"].as_str().unwrap(), &alternate),
        ],
    );
    assert!(rows[0]["filename"].as_str().unwrap().ends_with("_fr.wav"));
    let text = String::from_utf8_lossy(&zip);
    for private in ["SECRET", "Private", "Presque", "source_line", SESSION, TAKE] {
        assert!(!text.contains(private));
    }
    assert_eq!(
        call(&mut store, "recordingGet", reference())["summary"]["version"],
        5
    );
    let mut project = call(&mut store, "get", json!({"id":"p"}));
    project["scenes"][0]["blocks"][1]["meta"]["translations"]["fr"]["status"] = json!("review");
    call(&mut store, "save", json!({"project":project}));
    reject(
        &mut store,
        "recordingAudioExport",
        batch(2, 5, &[READ]),
        "invalid",
    );
}

#[test]
fn delivery_checks_each_selected_read_and_both_versions_before_exporting() {
    let mut store = setup();
    call(&mut store, "recordingIssue", issue());
    call(&mut store, "recordingLog", take());
    call(&mut store, "recordingLog", choose(2, TAKE));
    reject(
        &mut store,
        "recordingAudioExport",
        batch(1, 3, &[READ]),
        "invalid",
    );
    call(&mut store, "recordingAudioAdd", attach(3));
    for ids in [
        &[][..],
        &[READ, READ],
        &[READ, OTHER],
        &[SESSION],
        &[READ; 2001],
    ] {
        reject(
            &mut store,
            "recordingAudioExport",
            batch(1, 4, ids),
            "invalid",
        );
    }
    for args in [batch(1, 3, &[READ]), batch(2, 4, &[READ])] {
        reject(&mut store, "recordingAudioExport", args, "conflict");
    }
    let delivery = call(&mut store, "recordingAudioExport", batch(1, 4, &[READ]));
    call(&mut store, "recordingLog", pickup(4, "Try again"));
    reject(
        &mut store,
        "recordingAudioExport",
        batch(1, 5, &[READ]),
        "invalid",
    );
    call(&mut store, "recordingLog", pickup(5, ""));
    let mut project = call(&mut store, "get", json!({"id":"p"}));
    project["title"] = json!("Updated");
    let mut project = call(&mut store, "save", json!({"project":project}));
    assert_eq!(
        call(&mut store, "recordingAudioExport", batch(2, 6, &[READ])),
        delivery
    );
    project["scenes"][0]["blocks"][0]["text"] = json!("Rewritten cue");
    call(&mut store, "save", json!({"project":project}));
    reject(
        &mut store,
        "recordingAudioExport",
        batch(3, 6, &[READ]),
        "invalid",
    );
}

fn paged_recording(store: &mut Store) {
    let mut p = script();
    let mut scene = p["scenes"][0].take();
    p["scenes"] = json!([]);
    let mut rows = vec![json!({"format":"plotema-script/1","sceneCount":84,"project":p})];
    for n in 0..83 {
        rows.push(
            json!({"id":format!("prior{n}"),"title":"Long crossing","notes":"Private notes",
            "heading":"","synopsis":"","status":"draft","choices":[],"blocks":[
                {"kind":"dialogue","id":format!("early{n}"),"speaker":"a","text":"Listen."}
            ]}),
        );
    }
    scene["blocks"][1]["meta"]["translations"]["de"] = json!({"text":"Fast.","status":"draft"});
    scene["blocks"].as_array_mut().unwrap().insert(
        1,
        json!({"kind":"parenthetical","id":"aside","text":"Softly","speaker":"a"}),
    );
    rows.push(scene);
    let script = rows
        .iter()
        .map(Value::to_string)
        .collect::<Vec<_>>()
        .join("\n");
    store.import_paged(script.as_bytes()).unwrap();
}

#[test]
fn paged_sessions_keep_script_positions_and_revalidate_the_whole_audio_delivery() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("session.db");
    let mut store = Store::open(&path).unwrap();
    paged_recording(&mut store);
    let scope =
        json!({"id":"p","revision":1,"lineIds":["early0","source_line","cue"],"locale":"FR"});
    let view = call(&mut store, "recordingSource", scope.clone());
    assert_eq!(view["positions"], json!([0, 83]));
    assert_eq!(view["ordinals"], json!([[0], [0, 1, 2]]));
    assert_eq!(view["scenes"][1]["blocks"][1]["id"], "aside");
    assert!(!view.to_string().contains("Internal notes"));
    assert!(!view.to_string().contains("Fast."));
    assert_eq!(
        view["scenes"][1]["blocks"][2]["meta"]["translations"]["fr"]["text"],
        "Presque."
    );
    let mut setup = draft();
    setup["plan"]["locale"] = json!("FR");
    let saved = call(&mut store, "recordingDraftSave", setup);
    let preview = call(
        &mut store,
        "recordingPreview",
        json!({"id":"p","revision":1,"plan":saved["plan"]}),
    );
    assert_eq!(preview["reads"][0]["scene"], 84);
    assert_eq!(preview["reads"][0]["cue"], "On y est ?");
    let mut issued = issue();
    issued["plan"] = saved["plan"].clone();
    let session = call(&mut store, "recordingIssue", issued);
    assert_eq!(session["packet"], preview);
    call(&mut store, "recordingAudioAdd", attach(1));
    call(&mut store, "recordingLog", choose(2, TAKE));
    let csv = export(&mut store, "csv");
    assert!(csv.contains("Presque."));
    assert!(!csv.contains("Secret speaker"));
    assert!(!csv.contains("Original direction"));
    drop(store);
    let mut store = Store::open(&path).unwrap();
    call(
        &mut store,
        "saveParagraph",
        json!({"id":"p","sceneId":"prior80","position":80,"revision":1,"lineId":"early80","text":"Stand by."}),
    );
    reject(&mut store, "recordingSource", scope, "conflict");
    let clean = call(&mut store, "recordingGet", reference());
    assert_eq!(clean["changes"][READ], json!([]));
    call(&mut store, "recordingAudioExport", batch(2, 3, &[READ]));
    call(
        &mut store,
        "saveScriptTranslations",
        json!({"id":"p","revision":2,"position":83,"sceneId":"s","locale":"fr",
        "changes":[{"lineId":"source_line","source":"Almost.","text":"Tout près.","status":"final"}]}),
    );
    let review = call(&mut store, "recordingGet", reference());
    assert_eq!(review["changes"][READ], json!(["translation"]));
    assert_eq!(review["changes"][OTHER], json!(["translation"]));
    assert_eq!(review["packet"], preview);
    assert_eq!(csv, export(&mut store, "csv"));
    reject(
        &mut store,
        "recordingAudioExport",
        batch(3, 3, &[READ]),
        "invalid",
    );
    let mut link = batch(3, 3, &[READ]);
    link["fit"] = json!(false);
    reject(&mut store, "recordingAudioLink", link, "invalid");
    call(&mut store, "recordingLog", pickup(3, "Changed translation"));
    reject(
        &mut store,
        "recordingApply",
        apply(3, 4, &["source_line"]),
        "invalid",
    );
    call(
        &mut store,
        "saveParagraph",
        json!({"id":"p","sceneId":"s","position":83,"revision":3,"lineId":"aside","text":"Urgently"}),
    );
    let review = call(&mut store, "recordingGet", reference());
    assert_eq!(review["changes"][READ], json!(["translation", "direction"]));
}

#[test]
fn paged_recording_rejects_invalid_selection_and_unsigned_translations() {
    let mut store = Store::open(":memory:").unwrap();
    paged_recording(&mut store);
    for (field, value) in [
        ("lineIds", json!(vec!["cue"; 4001])),
        ("locale", json!("en_GB")),
        ("speaker", json!("")),
    ] {
        let mut source = json!({"id":"p","revision":1,"lineIds":["source_line"],"locale":"fr"});
        source[field] = value;
        reject(&mut store, "recordingSource", source, "invalid");
    }
    let mut unapproved = issue();
    unapproved["plan"]["locale"] = json!("de");
    unapproved["plan"]["reads"][0]["cueId"] = json!("");
    reject(&mut store, "recordingIssue", unapproved, "invalid");
    assert_eq!(
        call(&mut store, "recordingList", json!({"id":"p"})),
        json!([])
    );
    let mut session = issue();
    session["plan"]["reads"][0]["lineId"] = json!("early41");
    let first = call(&mut store, "recordingIssue", session);
    assert_eq!(first["packet"]["reads"][0]["scene"], 42);
    assert_eq!(first["packet"]["reads"][1]["scene"], 84);
    call(
        &mut store,
        "saveParagraph",
        json!({"id":"p","sceneId":"s","position":83,"revision":1,"lineId":"cue","text":"Still waiting?"}),
    );
    let next = call(&mut store, "recordingGet", reference());
    assert_eq!(next["changes"][READ], json!(["cue"]));
    assert_eq!(next["changes"][OTHER], json!(["cue"]));
}

#[test]
fn recording_ranges_count_only_eligible_readings_and_can_start_in_later_scenes() {
    let mut store = Store::open(":memory:").unwrap();
    paged_recording(&mut store);
    let queue = |store: &mut Store, args: Value| {
        call(
            store,
            "recordingQueue",
            json!({"id":"p","revision":1,"selection":args}),
        )
    };
    let mut selection =
        json!({"speaker":"a","locale":"","query":"","voice":"pending","offset":81,"limit":2});
    assert_eq!(
        queue(&mut store, selection.clone()),
        json!({"total":84,"unapproved":0,"first":81,"last":82,"lineIds":["early81","early82"],
         "rows":[{"scene":82,"text":"Listen.","voice":"pending"},{"scene":83,"text":"Listen.","voice":"pending"}]})
    );
    selection["offset"] = json!(0);
    selection["locale"] = json!("FR");
    assert_eq!(
        queue(&mut store, selection.clone()),
        json!({"total":1,"unapproved":83,"first":83,"last":83,"lineIds":["source_line"],
         "rows":[{"scene":84,"text":"Presque.","voice":"pending"}]})
    );
    selection["query"] = json!("PRESQUE");
    assert_eq!(queue(&mut store, selection.clone())["total"], 1);
    selection["sceneId"] = json!("prior1");
    assert_eq!(queue(&mut store, selection.clone())["total"], 0);
    selection["limit"] = json!(2001);
    reject(
        &mut store,
        "recordingQueue",
        json!({"id":"p","revision":1,"selection":selection}),
        "invalid",
    );
}

fn paged_export(store: &Store) -> Vec<Value> {
    let mut data = Vec::new();
    store.export_paged("p", None, &mut data).unwrap();
    std::str::from_utf8(&data)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect()
}

fn choose_wav(store: &mut Store, session: &str, version: i64, sample: u8) {
    let take = Uuid::new_v4().to_string();
    let mut data = wav();
    data[100] = sample;
    let mut audio = attach(version);
    audio["base64"] = json!(STANDARD.encode(data));
    audio["sessionId"] = json!(session);
    audio["takeId"] = json!(take);
    audio["note"] = json!("Private take note");
    call(store, "recordingAudioAdd", audio);
    let mut selection = choose(version + 1, &take);
    selection["sessionId"] = json!(session);
    call(store, "recordingLog", selection);
}

#[test]
fn paged_recording_checks_the_track_limit_on_the_complete_line() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = script();
    let meta = &mut project["scenes"][0]["blocks"][1]["meta"];
    for i in 0..127 {
        meta["voiceTracks"][format!("en-{i}")] = json!({"voice":"pickup"});
    }
    meta["voiceTracks"]["fr"] = json!({"voice":"recorded"});
    meta["translations"]["de"] = json!({"text":"Fast.","status":"final"});
    let saved = call(&mut store, "save", json!({"project":project}));
    call(
        &mut store,
        "expandScript",
        json!({"id":"p","revision":1,"project":saved}),
    );
    let mut expected = paged_export(&store);
    for (locale, revision) in [("fr", 2), ("de", 3)] {
        let session = Uuid::new_v4().to_string();
        let mut request = issue();
        request["plan"]["locale"] = json!(locale);
        for read in request["plan"]["reads"].as_array_mut().unwrap() {
            read["cueId"] = json!("");
        }
        request["sessionId"] = json!(session);
        request["revision"] = json!(revision);
        call(&mut store, "recordingIssue", request);
        let mut log = pickup(1, "Redo");
        log["sessionId"] = json!(session);
        call(&mut store, "recordingLog", log);
        let mut update = apply(revision, 2, &["source_line"]);
        update["sessionId"] = json!(session);
        if locale == "fr" {
            let result = call(&mut store, "recordingApply", update);
            assert_eq!(
                result["scenes"][0]["blocks"][1]["meta"]["voiceTracks"],
                json!({"fr":{"voice":"pickup"}})
            );
            expected[1]["blocks"][1]["meta"]["voiceTracks"]["fr"]["voice"] = json!("pickup");
        } else {
            reject(&mut store, "recordingApply", update, "invalid");
        }
        assert_eq!(paged_export(&store), expected);
    }
}

#[test]
fn localized_retake_replaces_only_its_own_clip_and_delivery_in_both_editors() {
    for paged in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("studio.db");
        let mut store = Store::open(&path).unwrap();
        if paged {
            paged_recording(&mut store);
        } else {
            call(&mut store, "save", json!({"project":script()}));
        }
        let source = Uuid::new_v4().to_string();
        for (session, locale, sample) in [(source.as_str(), "", 1), (SESSION, "FR", 2)] {
            let mut request = issue();
            request["sessionId"] = json!(session);
            request["plan"]["locale"] = json!(locale);
            request["plan"]["reads"].as_array_mut().unwrap().truncate(1);
            call(&mut store, "recordingIssue", request);
            choose_wav(&mut store, session, 1, sample);
        }
        let link = |session: &str, revision, version, fit| {
            json!({"id":"p","sessionId":session,"revision":revision,"version":version,
                "readIds":[READ],"fit":fit})
        };
        let confirm = |revision, version| apply(revision, version, &["source_line"]);
        let line = |store: &Store| {
            let rows = paged_export(store);
            rows.last().unwrap()["blocks"]
                .as_array()
                .unwrap()
                .last()
                .unwrap()
                .clone()
        };
        call(&mut store, "recordingAudioLink", link(&source, 1, 3, true));
        let mut status = confirm(2, 3);
        status["sessionId"] = json!(source);
        let original = call(&mut store, "recordingApply", status);
        let mut expected = line(&store);
        assert_eq!(expected["meta"]["voice"], "recorded");
        assert_eq!(expected["timing"]["audioId"], original["assets"][0]["id"]);
        reject(
            &mut store,
            "recordingAudioLink",
            link(SESSION, 3, 3, true),
            "invalid",
        );
        reject(
            &mut store,
            "recordingAudioLink",
            link(SESSION, 3, 2, false),
            "conflict",
        );
        let mut request = link(SESSION, 3, 3, false);
        request["requestId"] = json!(Uuid::new_v4().to_string());
        let first = call(&mut store, "recordingAudioLink", request.clone());
        assert_eq!(call(&mut store, "recordingAudioLink", request), first);
        let french = first["assets"].as_array().unwrap().last().unwrap();
        assert_ne!(french["hash"], original["assets"][0]["hash"]);
        call(&mut store, "recordingApply", confirm(4, 3));
        expected["meta"]["voiceTracks"] = json!({"fr":{"voice":"recorded","audioId":french["id"]}});
        assert_eq!(line(&store), expected);

        call(&mut store, "recordingLog", pickup(3, "Redo in French"));
        call(&mut store, "recordingApply", confirm(5, 4));
        expected["meta"]["voiceTracks"]["fr"]["voice"] = json!("pickup");
        assert_eq!(line(&store), expected);
        reject(
            &mut store,
            "recordingAudioExport",
            batch(6, 4, &[READ]),
            "invalid",
        );
        if paged {
            for (locale, voice) in [("", "recorded"), ("fr", "pickup")] {
                let queue = call(
                    &mut store,
                    "recordingQueue",
                    json!({"id":"p","revision":6,
                    "selection":{"speaker":"a","locale":locale,"voice":voice,"query":"","offset":0,"limit":25}}),
                );
                assert_eq!(queue["lineIds"], json!(["source_line"]));
                assert_eq!(queue["rows"][0]["voice"], voice);
            }
            let scope = call(
                &mut store,
                "recordingSource",
                json!({"id":"p","revision":6,
                "lineIds":["source_line"],"locale":"fr"}),
            );
            assert_eq!(scope["assets"], json!([french]));
            assert!(
                !scope
                    .to_string()
                    .contains(original["assets"][0]["id"].as_str().unwrap())
            );
        }
        choose_wav(&mut store, SESSION, 4, 3);
        call(&mut store, "recordingLog", pickup(6, ""));
        reject(&mut store, "recordingApply", confirm(6, 7), "invalid");
        assert_eq!(line(&store), expected);
        let linked = call(&mut store, "recordingAudioLink", link(SESSION, 6, 7, false));
        let replacement = linked["assets"].as_array().unwrap().last().unwrap();
        assert_ne!(replacement["hash"], french["hash"]);
        call(&mut store, "recordingApply", confirm(7, 7));
        drop(store);

        let mut store = Store::open(&path).unwrap();
        expected["meta"]["voiceTracks"]["fr"] =
            json!({"voice":"recorded","audioId":replacement["id"]});
        assert_eq!(line(&store), expected);
        for (session, version, asset, suffix, sample) in [
            (source.as_str(), 3, &original["assets"][0], "", 1),
            (SESSION, 7, replacement, "_fr", 3),
        ] {
            let mut request = batch(8, version, &[READ]);
            request["sessionId"] = json!(session);
            let zip = call(&mut store, "recordingAudioExport", request);
            let bytes = STANDARD.decode(zip.as_str().unwrap()).unwrap();
            let file = call(&mut store, "getAsset", json!({"hash":asset["hash"]}));
            let audio = STANDARD.decode(file["base64"].as_str().unwrap()).unwrap();
            assert_eq!(audio[100 - 14], sample);
            assert!(!audio.windows(6).any(|s| s == b"SECRET"));
            assert_archive(&bytes, &[(&format!("read_{READ}{suffix}.wav"), &audio)]);
        }
    }
}

fn paged_pair(store: &mut Store) -> Value {
    paged_recording(store);
    let mut session = issue();
    let first = &mut session["plan"]["reads"][0];
    first["lineId"] = json!("early2");
    first["cueId"] = json!("");
    call(store, "recordingIssue", session);
    call(store, "recordingAudioAdd", attach(1));
    call(store, "recordingLog", choose(2, TAKE));
    let alt = Uuid::new_v4().to_string();
    let mut audio = attach(3);
    audio["readId"] = json!(OTHER);
    audio["takeId"] = json!(alt);
    call(store, "recordingAudioAdd", audio);
    let mut pick = choose(4, &alt);
    pick["readId"] = json!(OTHER);
    call(store, "recordingLog", pick);
    let mut link = batch(1, 5, &[READ, OTHER]);
    link["fit"] = json!(true);
    link
}

#[test]
fn paged_audio_and_voice_change_only_the_chosen_fields_across_distant_scenes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("recording.db");
    let mut store = Store::open(&path).unwrap();
    let mut link = paged_pair(&mut store);
    let mut expected = paged_export(&store);
    let linked = call(&mut store, "recordingAudioLink", link.clone());
    assert_eq!(linked["revision"], 2);
    assert_eq!(linked["positions"], json!([2, 83]));
    assert_eq!(linked["assets"].as_array().unwrap().len(), 1);
    assert!(!linked.to_string().contains("Private notes"));
    let clip = &linked["assets"][0];
    let data = call(&mut store, "getAsset", json!({"hash":clip["hash"]}));
    let samples = STANDARD.decode(data["base64"].as_str().unwrap()).unwrap();
    assert!(!samples.windows(6).any(|v| v == b"SECRET"));
    expected[0]["project"]["assets"] = linked["assets"].clone();
    for (scene, line) in [(3, 0), (84, 2)] {
        expected[scene]["blocks"][line]["timing"] = json!({"durationMs":100,"audioId":clip["id"]});
    }
    assert_eq!(paged_export(&store), expected);
    reject(&mut store, "recordingAudioLink", link.clone(), "conflict");
    link["revision"] = json!(2);
    assert_eq!(call(&mut store, "recordingAudioLink", link), linked);
    let head = call(
        &mut store,
        "recordingSource",
        json!({"id":"p","revision":2,
        "lineIds":["source_line"],"locale":""}),
    );
    assert_eq!(head["assets"], linked["assets"]);
    let result = call(
        &mut store,
        "recordingApply",
        apply(2, 5, &["early2", "source_line"]),
    );
    assert_eq!(result["revision"], 3);
    for (scene, line) in [(3, 0), (84, 2)] {
        expected[scene]["blocks"][line]["meta"]["voice"] = json!("recorded");
    }
    let queue = call(
        &mut store,
        "recordingQueue",
        json!({"id":"p","revision":3,
        "selection":{"speaker":"a","locale":"","voice":"recorded","query":"","offset":0,"limit":25}}),
    );
    assert_eq!(queue["lineIds"], json!(["early2", "source_line"]));
    drop(store);
    let mut reopened = Store::open(path).unwrap();
    assert_eq!(paged_export(&reopened), expected);
    assert_eq!(
        call(&mut reopened, "recordingGet", reference())["changes"],
        json!({READ:[],OTHER:[]})
    );
    let history = call(&mut reopened, "history", json!({"id":"p"}));
    assert_eq!(history.as_array().unwrap().len(), 3);
    assert_eq!(history[0]["operation"], "recording");
}

#[test]
fn one_occupied_scene_rolls_back_the_entire_paged_take_delivery() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("leases.db");
    let mut store = Store::open(&path).unwrap();
    let link = paged_pair(&mut store);
    let original = paged_export(&store);
    let writer = Account {
        role: Role::Editor,
        username: "editor".into(),
        display_name: "Editor".into(),
    };
    store
        .workspace_call(
            Some(&writer),
            "updateSceneReservation",
            json!({"id":"p","sceneId":"s","edit":{"kind":"reserve","revision":1}}),
        )
        .unwrap();
    reject(
        &mut store,
        "recordingAudioLink",
        link.clone(),
        "sceneReserved",
    );
    reject(
        &mut store,
        "recordingApply",
        apply(1, 5, &["early2", "source_line"]),
        "sceneReserved",
    );
    assert_eq!(paged_export(&store), original);
    let db = rusqlite::Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM media", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        0
    );
    let receipt = store
        .workspace_call(Some(&writer), "recordingAudioLink", link)
        .unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["assets"].as_array().unwrap().len(), 1);
}

#[test]
fn paged_delivery_rejects_changed_sources_and_allows_independent_selection() {
    let mut store = Store::open(":memory:").unwrap();
    let mut link = paged_pair(&mut store);
    call(
        &mut store,
        "saveParagraph",
        json!({"id":"p","revision":1,"sceneId":"s",
        "position":83,"lineId":"cue","text":"How much longer?"}),
    );
    let original = paged_export(&store);
    link["revision"] = json!(2);
    reject(&mut store, "recordingAudioLink", link.clone(), "invalid");
    reject(
        &mut store,
        "recordingApply",
        apply(2, 5, &["source_line", "early2"]),
        "invalid",
    );
    assert_eq!(paged_export(&store), original);
    link["readIds"] = json!([READ]);
    link["fit"] = json!(false);
    let saved = call(&mut store, "recordingAudioLink", link);
    assert_eq!(saved["revision"], 3);
    assert!(
        saved["scenes"][0]["blocks"][0]["timing"]
            .get("durationMs")
            .is_none()
    );
    assert_eq!(paged_export(&store)[84], original[84]);
}

#[test]
fn paged_link_grants_only_cleaned_media_to_authorized_editors() {
    let mut store = Store::open(":memory:").unwrap();
    let link = paged_pair(&mut store);
    let detail = call(&mut store, "recordingGet", reference());
    let raw = &detail["logs"][READ]["takes"][0]["audio"]["hash"];
    assert!(raw.is_string());
    store.enable_project_access().unwrap();
    let actors: Vec<_> = [
        ("Admin", Role::Admin),
        ("Sam", Role::Editor),
        ("Tom", Role::Editor),
    ]
    .into_iter()
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    })
    .collect();
    store
        .managed_call(
            &actors[0],
            &actors,
            "updateProjectAccess",
            json!({"id":"p","version":0,
        "owner":null,"members":[{"username":"Sam","access":"editor"}]}),
        )
        .unwrap();
    assert!(
        store
            .managed_call(&actors[2], &actors, "recordingAudioLink", link.clone())
            .is_err()
    );
    let saved = store
        .managed_call(&actors[1], &actors, "recordingAudioLink", link)
        .unwrap();
    let hash = &saved["assets"][0]["hash"];
    assert_ne!(hash, raw);
    assert!(
        store
            .managed_call(&actors[1], &actors, "getAsset", json!({"hash":hash}))
            .is_ok()
    );
    assert!(
        store
            .managed_call(&actors[1], &actors, "getAsset", json!({"hash":raw}))
            .is_err()
    );
    assert!(
        store
            .managed_call(&actors[2], &actors, "getAsset", json!({"hash":hash}))
            .is_err()
    );
}
