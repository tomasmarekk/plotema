use plotema_core::Store;
use rusqlite::Connection;
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Night",
        "characters":[
            {"id":"a","name":"Ari","color":"#fedcba","description":""},
            {"id":"b","name":"Bo","color":"#abcdef","description":""}
        ],
        "scenes":[
            {"id":"s","title":"Harbor","notes":"","heading":"","synopsis":"","status":"final",
             "blocks":[
                {"id":"cue","kind":"parenthetical","speaker":"","text":"(quietly)"},
                {"id":"hello","kind":"dialogue","speaker":"a","text":"Before 🌒",
                    "meta":{"translations":{"pt-BR":{"text":"Antes","status":"final"},"fr":{"text":"Avant","status":"draft"}},"voice":"recorded","assignee":"Writer","direction":"Warm","tags":"Opening","listener":"b"}},
                {"id":"next","kind":"dialogue","speaker":"b","text":"Again","meta":{"voice":"recorded"}}
             ],
             "choices":[{"id":"go","label":"Stay","target":"end","condition":"","effect":""}]},
            {"id":"end","title":"End","notes":"","heading":"","synopsis":"","status":"final","blocks":[],"choices":[]}
        ]
    })
}

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn save(db: &mut Store, project: Value) -> Value {
    call(db, "save", json!({"project":project}))
}

fn reject(db: &mut Store, action: &str, payload: Value, code: &str) {
    assert_eq!(db.call(action, payload).unwrap_err().code(), code);
}

fn events(db: &mut Store, line: &str, head: i64) -> Value {
    call(
        db,
        "lineHistory",
        json!({"id":"p","lineId":line,"revision":head}),
    )
}

fn restoration(line: &str, current: i64, from: i64) -> Value {
    json!({"id":"p","lineId":line,"revision":current,"fromRevision":from})
}

fn revisions(items: &Value) -> Vec<i64> {
    items["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["revision"].as_i64().unwrap())
        .collect()
}

#[test]
fn source_restore_pairs_its_emphasis_with_wording_and_leaves_approvals_on_style_only_changes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let marks = json!([{"start":7,"end":9,"bold":true,"italic":true}]);
    p["scenes"][0]["blocks"][1]["emphasis"] = marks.clone();
    let mut saved = save(&mut db, p);
    let meta = saved["scenes"][0]["blocks"][1]["meta"].clone();
    saved["scenes"][0]["blocks"][1]["emphasis"] = json!([]);
    save(&mut db, saved);
    let rows = events(&mut db, "hello", 2);
    assert_eq!(rows["entries"][0]["changes"], json!(["production"]));
    assert!(rows["entries"][0]["line"].get("emphasis").is_none());
    assert_eq!(rows["entries"][1]["line"]["emphasis"], marks);
    let mut restored = call(&mut db, "restoreText", restoration("hello", 2, 1));
    let line = &mut restored["scenes"][0]["blocks"][1];
    assert_eq!(line["meta"], meta);
    assert_eq!(line["emphasis"], marks);
    line["text"] = json!("No");
    line["emphasis"] = json!([{"start":0,"end":1,"underline":true}]);
    line["meta"]["translations"]["fr"]["text"] = json!("Non");
    save(&mut db, restored);
    let mut req = restoration("hello", 4, 1);
    req["locale"] = json!("fr");
    let translated = call(&mut db, "restoreText", req);
    assert_eq!(
        translated["scenes"][0]["blocks"][1]["emphasis"],
        json!([{"start":0,"end":1,"underline":true}])
    );
    let restored = call(&mut db, "restoreText", restoration("hello", 5, 1));
    let line = &restored["scenes"][0]["blocks"][1];
    assert_eq!(line["text"], "Before 🌒");
    assert_eq!(line["emphasis"], marks);
    assert_eq!(line["meta"]["voice"], "pickup");
}

#[test]
fn dual_dialogue_tracks_both_sides_and_pauses_when_an_action_intervenes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    for invalid in ["", "next", "invalid pointer"] {
        p["scenes"][0]["blocks"][2]["dualWith"] = json!(invalid);
        reject(&mut db, "save", json!({"project":p}), "invalid");
    }
    p["scenes"][0]["blocks"][2]["dualWith"] = json!("hello");
    p = save(&mut db, p);
    assert_eq!(p["scenes"][0]["blocks"][1]["meta"]["voice"], "recorded");
    p["scenes"][0]["blocks"].as_array_mut().unwrap().insert(
        2,
        json!({"id":"pause","kind":"action","speaker":"","text":"A pause."}),
    );
    p = save(&mut db, p);
    assert_eq!(p["scenes"][0]["blocks"][3]["dualWith"], "hello");
    p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(2);
    save(&mut db, p);
    for id in ["hello", "cue", "next"] {
        let history = events(&mut db, id, 4);
        assert_eq!(revisions(&history), [4, 3, 2, 1]);
        for entry in &history["entries"].as_array().unwrap()[..3] {
            assert_eq!(entry["changes"], json!(["production"]));
        }
    }
}

#[test]
fn same_id_survives_splits_deletions_reappearances_and_whole_project_restore() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    assert_eq!(save(&mut db, p.clone()), p);
    p["title"] = json!("Nightfall");
    p["scenes"][0]["blocks"].as_array_mut().unwrap().insert(
        0,
        json!({"id":"new","kind":"action","speaker":"","text":"Fog"}),
    );
    p = save(&mut db, p);
    let lines = p["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .split_off(1);
    p["scenes"][1]["blocks"] = json!(lines);
    p["scenes"][1]["choices"] = p["scenes"][0]["choices"].take();
    p["scenes"][0]["choices"] = json!([]);
    p = save(&mut db, p);
    let removed = p["scenes"][1]["blocks"].as_array_mut().unwrap().remove(1);
    p = save(&mut db, p);
    p["scenes"][1]["blocks"]
        .as_array_mut()
        .unwrap()
        .insert(1, removed);
    p = save(&mut db, p);
    assert_eq!(p["revision"], 5);
    let list = events(&mut db, "hello", 5);
    assert_eq!(revisions(&list), [5, 4, 3, 1]);
    let rows = &list["entries"];
    assert_eq!(rows[0]["changes"], json!(["added"]));
    assert_eq!(
        rows[1],
        json!({"revision":4,"changes":["removed"],"locales":["fr","pt-BR"]})
    );
    assert_eq!(rows[2]["changes"], json!(["moved"]));
    assert_eq!(rows[2]["line"]["sceneId"], "end");
    assert_eq!(rows[3]["line"]["speaker"], "Ari");
    assert_eq!(rows[3]["line"]["text"], "Before 🌒");
    assert_eq!(rows[3]["line"]["sceneTitle"], "Harbor");
    assert_eq!(rows[3]["line"]["kind"], "dialogue");
    assert_eq!(rows[3]["line"]["translations"]["pt-BR"]["status"], "final");
    let choices = events(&mut db, "go", 5);
    assert_eq!(revisions(&choices), [3, 1]);
    assert_eq!(
        choices["entries"][0]["line"],
        json!({"kind":"choices","sceneId":"end","sceneTitle":"End","text":"Stay"})
    );
    call(
        &mut db,
        "restore",
        json!({"id":"p","revision":5,"fromRevision":1}),
    );
    assert_eq!(revisions(&events(&mut db, "hello", 6)), [6, 5, 4, 3, 1]);
    assert_eq!(events(&mut db, "hello", 5), list);
}

#[test]
fn localized_recording_pickup_is_production_only_in_full_and_paged_history() {
    for paged in [false, true] {
        let mut db = Store::open(":memory:").unwrap();
        let saved = save(&mut db, project());
        let revision = if paged {
            call(
                &mut db,
                "expandScript",
                json!({"id":"p","revision":1,"project":saved}),
            );
            2
        } else {
            1
        };
        let session = uuid::Uuid::new_v4().to_string();
        let read = uuid::Uuid::new_v4().to_string();
        call(
            &mut db,
            "recordingIssue",
            json!({"id":"p","revision":revision,"sessionId":session,
                "plan":{"alias":"Studio","role":"Voice","brief":"","locale":"pt-BR","fps":24,"picture":"",
                    "reads":[{"readId":read,"lineId":"hello","cueId":"","direction":"","listener":"",
                        "variant":"","sync":"free","inTime":"","outTime":""}]}}),
        );
        call(
            &mut db,
            "recordingLog",
            json!({"id":"p","sessionId":session,"version":1,"readId":read,"action":"pickup","reason":"Redo"}),
        );
        call(
            &mut db,
            "recordingApply",
            json!({"id":"p","sessionId":session,"revision":revision,"version":2,"lineIds":["hello"]}),
        );
        let rows = events(&mut db, "hello", revision + 1);
        assert_eq!(revisions(&rows), [revision + 1, 1]);
        assert_eq!(rows["entries"][0]["changes"], json!(["production"]));
        assert_eq!(rows["entries"][0]["locales"], json!([]));
    }
}

#[test]
fn localized_audio_link_alone_is_production_but_an_empty_pending_track_is_not() {
    let mut db = Store::open(":memory:").unwrap();
    let mut file = call(
        &mut db,
        "putAsset",
        json!({"mime":"audio/wav","base64":"UklGRjAwMDBXQVZFAQ=="}),
    );
    file["id"] = json!("clip");
    file["name"] = json!("Clip");
    file["description"] = json!("");
    let mut p = project();
    p["assets"] = json!([file]);
    let mut p = save(&mut db, p);
    p["scenes"][0]["blocks"][1]["meta"]["voiceTracks"] = json!({"fr":{"voice":"pending"}});
    let mut p = save(&mut db, p);
    p["scenes"][0]["blocks"][1]["meta"]["voiceTracks"]["fr"]["audioId"] = json!("clip");
    save(&mut db, p);
    let rows = events(&mut db, "hello", 3);
    assert_eq!(revisions(&rows), [3, 1]);
    assert_eq!(rows["entries"][0]["changes"], json!(["production"]));
    assert_eq!(rows["entries"][0]["locales"], json!([]));
}

#[test]
fn context_production_translation_status_and_rule_deltas_are_distinct() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    let targets = &mut p["scenes"][0]["blocks"][1]["meta"]["translations"];
    targets["PT-br"] = targets.as_object_mut().unwrap().remove("pt-BR").unwrap();
    p = save(&mut db, p);
    assert_eq!(revisions(&events(&mut db, "hello", 2)), [1]);
    p["scenes"][0]["blocks"][1]["meta"]["translations"]["PT-br"]["status"] = json!("review");
    p = save(&mut db, p);
    p["scenes"][0]["blocks"][1]["meta"]["translations"]["PT-br"]["text"] = json!("Depois");
    p = save(&mut db, p);
    p["scenes"][0]["blocks"][1]["meta"]["assignee"] = json!("Editor");
    p = save(&mut db, p);
    p["scenes"][0]["blocks"][0]["text"] = json!("(shouting)");
    p = save(&mut db, p);
    p["characters"][0]["name"] = json!("Marie");
    p["scenes"][0]["choices"][0]["effect"] = json!("arrived");
    p = save(&mut db, p);
    p["scenes"][0]["blocks"].as_array_mut().unwrap().swap(1, 2);
    save(&mut db, p);
    let list = events(&mut db, "hello", 8);
    assert_eq!(revisions(&list), [8, 7, 6, 5, 4, 3, 1]);
    let r = &list["entries"];
    assert_eq!(r[0]["changes"], json!(["moved", "context"]));
    assert_eq!(r[1]["changes"], json!(["context"]));
    assert_eq!(r[1]["line"]["speaker"], "Marie");
    assert_eq!(r[2]["changes"], json!(["context"]));
    assert_eq!(r[3]["changes"], json!(["production"]));
    assert_eq!(r[4]["changes"], json!(["translations"]));
    assert_eq!(r[4]["locales"], json!(["PT-br"]));
    assert_eq!(r[5]["changes"], json!(["translations"]));
    assert_eq!(r[5]["locales"], json!([]));
    let choices = events(&mut db, "go", 8);
    assert_eq!(revisions(&choices), [7, 1]);
    assert_eq!(choices["entries"][0]["changes"], json!(["rules"]));
}

#[test]
fn restoring_source_across_scenes_preserves_current_fields_but_rechecks_approvals() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    let mut b = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(1);
    b["text"] = json!("Different");
    b["speaker"] = json!("b");
    b["meta"]["listener"] = json!("a");
    b["meta"]["direction"] = json!("Softer");
    b["meta"]["translations"]["pt-BR"]["text"] = json!("Different translation");
    p["scenes"][1]["blocks"] = json!([b]);
    p["scenes"][0]["notes"] = json!("Later notes");
    let latest = save(&mut db, p);
    let result = call(&mut db, "restoreText", restoration("hello", 2, 1));
    let mut expected = latest.clone();
    expected["revision"] = json!(3);
    expected["updatedAt"] = result["updatedAt"].clone();
    let changed = &mut expected["scenes"][1]["blocks"][0];
    changed["text"] = json!("Before 🌒");
    changed["meta"]["voice"] = json!("pickup");
    changed["meta"]["status"] = json!("review");
    changed["meta"]["translations"]["pt-BR"]["status"] = json!("review");
    assert_eq!(result, expected);
    assert_eq!(call(&mut db, "get", json!({"id":"p","revision":2})), latest);
    let history = events(&mut db, "hello", 3);
    assert_eq!(
        history["entries"][0]["changes"],
        json!(["text", "production", "translations"])
    );
    assert_eq!(history["entries"][0]["locales"], json!([]));
    reject(
        &mut db,
        "restoreText",
        restoration("hello", 3, 1),
        "invalid",
    );
}

#[test]
fn restoring_only_translation_matches_case_preserves_other_targets_and_creates_missing_locale() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    p["scenes"][0]["blocks"][1]["text"] = json!("Current source");
    p["scenes"][0]["blocks"][1]["meta"]["translations"] =
        json!({"PT-br":{"text":"Depois","status":"final"}});
    let latest = save(&mut db, p);
    let mut req = restoration("hello", 2, 1);
    req["locale"] = json!("pt-br");
    let restored = call(&mut db, "restoreText", req.clone());
    let mut expected = latest;
    expected["revision"] = json!(3);
    expected["updatedAt"] = restored["updatedAt"].clone();
    expected["scenes"][0]["blocks"][1]["meta"]["translations"]["PT-br"] =
        json!({"text":"Antes","status":"review"});
    assert_eq!(restored, expected);
    req["revision"] = json!(3);
    reject(&mut db, "restoreText", req.clone(), "invalid");
    req["locale"] = json!("FR");
    let added = call(&mut db, "restoreText", req);
    let line = &added["scenes"][0]["blocks"][1];
    assert_eq!(
        line["meta"]["translations"]["fr"],
        json!({"text":"Avant","status":"review"})
    );
    assert_eq!(line["meta"]["voice"], "recorded");
    assert_eq!(line["text"], "Current source");
}

#[test]
fn direction_restore_rechecks_only_following_dialogue_and_choice_restore_keeps_logic() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    p["scenes"][0]["blocks"][0]["text"] = json!("(shouting)");
    p["scenes"][0]["choices"][0] =
        json!({"id":"go","target":"s","label":"Leave","condition":"walk","effect":"left"});
    let latest = save(&mut db, p);
    let restored = call(&mut db, "restoreText", restoration("cue", 2, 1));
    let blocks = &restored["scenes"][0]["blocks"];
    assert_eq!(blocks[0]["text"], "(quietly)");
    assert_eq!(blocks[1]["meta"]["voice"], "pickup");
    assert_eq!(blocks[1]["meta"]["status"], "review");
    assert_eq!(
        blocks[1]["meta"]["translations"]["pt-BR"]["status"],
        "review"
    );
    assert_eq!(blocks[2], latest["scenes"][0]["blocks"][2]);
    let result = call(&mut db, "restoreText", restoration("go", 3, 1));
    assert_eq!(
        result["scenes"][0]["choices"][0],
        json!({"id":"go","target":"s","label":"Stay","condition":"walk","effect":"left"})
    );
    assert_eq!(result["scenes"][0]["blocks"], *blocks);
}

#[test]
fn invalid_or_stale_requests_never_write_history() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    p["scenes"][0]["blocks"][0]["kind"] = json!("action");
    p["scenes"][0]["blocks"][0]["text"] = json!("Narration");
    p["scenes"][0]["blocks"].as_array_mut().unwrap().pop();
    p["scenes"][0]["blocks"][1]["text"] = json!("Changed");
    let latest = save(&mut db, p);
    for line in ["next", "cue", "missing", "go", "bad/id"] {
        reject(&mut db, "restoreText", restoration(line, 2, 1), "invalid");
    }
    let mut request = restoration("hello", 2, 1);
    request["text"] = json!("Forged");
    reject(&mut db, "restoreText", request, "invalid");
    for locale in ["xx", "../", "cs--CZ"] {
        let mut req = restoration("hello", 2, 1);
        req["locale"] = json!(locale);
        reject(&mut db, "restoreText", req, "invalid");
    }
    reject(
        &mut db,
        "restoreText",
        restoration("hello", 2, 2),
        "invalid",
    );
    reject(
        &mut db,
        "restoreText",
        restoration("hello", 1, 1),
        "conflict",
    );
    reject(
        &mut db,
        "lineHistory",
        json!({"id":"p","lineId":"hello","revision":3}),
        "not_found",
    );
    reject(
        &mut db,
        "lineHistory",
        json!({"id":"p","lineId":"hello","revision":2,"before":0}),
        "invalid",
    );
    assert_eq!(events(&mut db, "missing", 2), json!({"entries":[]}));
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), latest);
    call(&mut db, "archive", json!({"id":"p","revision":2}));
    reject(
        &mut db,
        "restoreText",
        restoration("hello", 3, 1),
        "not_found",
    );
    reject(
        &mut db,
        "lineHistory",
        json!({"id":"p","lineId":"hello","revision":2}),
        "not_found",
    );
}

fn page(db: &mut Store, at: i64, before: i64) -> Value {
    call(
        db,
        "lineHistory",
        json!({"id":"p","revision":at,"lineId":"hello","before":before}),
    )
}

#[test]
fn pinned_history_keeps_exclusive_boundaries_after_a_newer_writer_commits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = project();
    for i in 1..=57 {
        doc["scenes"][0]["blocks"][1]["text"] = json!(format!("Version {i}"));
        doc = save(&mut db, doc);
    }
    let first = events(&mut db, "hello", 57);
    assert_eq!(revisions(&first), (34..=57).rev().collect::<Vec<_>>());
    assert_eq!(first["nextBefore"], 34);
    doc["scenes"][0]["blocks"][1]["text"] = json!("Future");
    save(&mut db, doc);
    assert_eq!(first, page(&mut db, 57, 1000));
    let second = page(&mut db, 57, 34);
    assert_eq!(revisions(&second), (10..=33).rev().collect::<Vec<_>>());
    let last = page(&mut db, 57, second["nextBefore"].as_i64().unwrap());
    assert_eq!(revisions(&last), (1..=9).rev().collect::<Vec<_>>());
    assert!(last.get("nextBefore").is_none());
    assert_eq!(page(&mut db, 57, 1), json!({"entries":[]}));
}

#[test]
fn pre_index_projects_and_gaps_are_read_in_bounded_windows_without_losing_events() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("pre-index.sqlite");
    let mut db = Store::open(&file).unwrap();
    let mut doc = save(&mut db, project());
    for i in 2..=53 {
        doc["title"] = json!(format!("Name {i}"));
        if i == 4 || i == 28 {
            doc["scenes"][0]["blocks"][1]["text"] = json!(format!("Wording {i}"));
        }
        doc = save(&mut db, doc);
    }
    let indexed = events(&mut db, "hello", 53);
    assert_eq!(revisions(&indexed), [28, 4, 1]);
    drop(db);
    let inspect = Connection::open(&file).unwrap();
    inspect
        .execute_batch("DROP TABLE line_history_events; DROP TABLE line_history_ranges;")
        .unwrap();
    let mut db = Store::open(&file).unwrap();
    let first = events(&mut db, "hello", 53);
    assert_eq!(first, json!({"entries":[],"nextBefore":30}));
    let second = page(&mut db, 53, 30);
    assert_eq!(revisions(&second), [28]);
    assert_eq!(second["entries"][0], indexed["entries"][0]);
    let third = page(&mut db, 53, second["nextBefore"].as_i64().unwrap());
    assert_eq!(revisions(&third), [4, 1]);
    assert_eq!(third["entries"][0], indexed["entries"][1]);
    assert_eq!(third["entries"][1], indexed["entries"][2]);
    let mut fresh = call(&mut db, "restoreText", restoration("hello", 53, 1));
    fresh["scenes"][0]["blocks"][1]["text"] = json!("Record after old client");
    fresh = save(&mut db, fresh);
    inspect
        .execute_batch(
            "DELETE FROM line_history_events WHERE revision=55;
        UPDATE line_history_ranges SET last_revision=54 WHERE first_revision=54;",
        )
        .unwrap();
    fresh["scenes"][0]["blocks"][1]["text"] = json!("Back in current client");
    save(&mut db, fresh);
    let mixed = events(&mut db, "hello", 56);
    assert_eq!(revisions(&mixed), [56, 55, 54]);
    assert_eq!(
        mixed["entries"][1]["line"]["text"],
        "Record after old client"
    );
    assert!(mixed["nextBefore"].is_i64());
}

#[test]
fn failed_index_insert_rolls_back_the_revision_with_its_head_and_provenance() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("rollback.sqlite");
    let mut db = Store::open(&file).unwrap();
    let mut doc = save(&mut db, project());
    doc["scenes"][0]["blocks"][1]["text"] = json!("A second wording");
    let head = save(&mut db, doc);
    let earlier = call(&mut db, "history", json!({"id":"p"}));
    let inspect = Connection::open(&file).unwrap();
    inspect
        .execute_batch(
            "CREATE TRIGGER stop_index BEFORE INSERT ON line_history_events
        WHEN NEW.revision=3 BEGIN SELECT RAISE(ABORT,'test index failure'); END;",
        )
        .unwrap();
    reject(
        &mut db,
        "restoreText",
        restoration("hello", 2, 1),
        "storage",
    );
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), head);
    assert_eq!(call(&mut db, "history", json!({"id":"p"})), earlier);
    assert_eq!(revisions(&events(&mut db, "hello", 2)), [2, 1]);
    inspect.execute_batch("DROP TRIGGER stop_index;").unwrap();
    let restored = call(&mut db, "restoreText", restoration("hello", 2, 1));
    assert_eq!(restored["revision"], 3);
    assert_eq!(revisions(&events(&mut db, "hello", 3)), [3, 2, 1]);
}

#[test]
fn sparse_lookup_decompresses_only_the_requested_changes_and_checks_id_integrity() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("sparse.sqlite");
    let mut db = Store::open(&file).unwrap();
    let mut doc = save(&mut db, project());
    doc["title"] = json!("Only the title changed");
    doc = save(&mut db, doc);
    doc["scenes"][0]["blocks"][1]["text"] = json!("Current");
    save(&mut db, doc);
    let other = save(
        &mut db,
        json!({"id":"other","revision":0,"updatedAt":0,"title":"Do not show",
        "characters":[],"scenes":[{"id":"s","title":"Other","status":"draft","heading":"","synopsis":"","notes":"","blocks":[],"choices":[]}]}),
    );
    assert_eq!(other["id"], "other");
    let inspect = Connection::open(&file).unwrap();
    inspect
        .execute_batch("UPDATE revisions SET document=x'00' WHERE id='p' AND revision=2;")
        .unwrap();
    assert_eq!(revisions(&events(&mut db, "hello", 3)), [3, 1]);
    inspect.execute_batch("UPDATE revisions SET document=(SELECT document FROM revisions WHERE id='other' AND revision=1)
        WHERE id='p' AND revision=1;").unwrap();
    reject(
        &mut db,
        "lineHistory",
        json!({"id":"p","lineId":"hello","revision":3}),
        "storage",
    );
    reject(
        &mut db,
        "restoreText",
        restoration("hello", 3, 1),
        "storage",
    );
    assert_eq!(call(&mut db, "get", json!({"id":"p"}))["revision"], 3);
}

#[test]
fn one_edit_in_a_large_scene_adds_a_single_event_without_cascading_moves() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("large.sqlite");
    let mut db = Store::open(&file).unwrap();
    let mut doc = project();
    let blocks = doc["scenes"][0]["blocks"].as_array_mut().unwrap();
    blocks.extend((0..5000).map(|i|json!({"id":format!("n-{i}"),"kind":"dialogue","text":format!("Line {i}"),"speaker":"a"})));
    let mut doc = save(&mut db, doc);
    doc["scenes"][0]["blocks"].as_array_mut().unwrap().insert(
        0,
        json!({"id":"added","kind":"action","text":"Fog","speaker":""}),
    );
    doc = save(&mut db, doc);
    doc["scenes"][0]["blocks"][5003]["text"] = json!("The end.");
    save(&mut db, doc);
    let inspect = Connection::open(&file).unwrap();
    for (revision, expected) in [(1, 5004), (2, 1), (3, 1)] {
        let n: i64 = inspect
            .query_row(
                "SELECT COUNT(*) FROM line_history_events WHERE id='p' AND revision=?1",
                [revision],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(n, expected);
    }
    let recent = events(&mut db, "n-4999", 3);
    assert_eq!(revisions(&recent), [3, 1]);
    assert_eq!(recent["entries"][0]["line"]["text"], "The end.");
}
