use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::sync::{Arc, Barrier};

fn project() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Night crossing",
        "titlePage":{"authors":"Ada","contact":"Hidden office"},
        "characters":[],"scenes":[
            {"id":"a","title":"Departure","heading":"INT. CABIN","status":"draft",
             "notes":"Private note","synopsis":"","choices":[],
             "blocks":[{"id":"l1","kind":"action","speaker":"","text":"The light recedes."}]},
            {"id":"b","title":"Arrival","heading":"EXT. DECK","status":"draft",
             "notes":"","synopsis":"","choices":[],"pageBreakBefore":true,"productionNumber":"02B",
             "blocks":[{"id":"l2","kind":"action","speaker":"","text":"The fog lifts."}]},
            {"id":"c","title":"Secret title","heading":"EXT. SECRET","status":"draft",
             "notes":"","synopsis":"","choices":[],"productionNumber":"3","omitted":true,
             "blocks":[{"id":"l3","kind":"action","speaker":"","text":"Secret action."}]}
        ]
    })
}

fn proposal(revision: i64, latest: i64) -> Value {
    json!({"id":"p","revision":revision,"latest":latest,
        "base":(latest != 0).then_some(latest),"name":"  Shooting draft  ",
        "color":"white","date":"2024-02-29","paper":"a4","includeTitle":true,"showNumbers":true})
}

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn save(db: &mut Store, project: Value) -> Value {
    call(db, "save", json!({"project":project}))
}

fn list(db: &mut Store) -> Value {
    call(db, "editionList", json!({"id":"p"}))
}

fn read(db: &mut Store, seq: i64) -> Value {
    call(db, "editionRead", json!({"id":"p","seq":seq}))
}

fn invalid(db: &mut Store, action: &str, payload: Value) {
    let result = db.call(action, payload.clone());
    assert_eq!(result.unwrap_err().code(), "invalid", "{action} {payload}");
}

#[test]
fn original_is_private_immutable_and_reprintable_after_edits_restores_and_restart() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    let mut script = save(&mut db, project());
    let planned = call(&mut db, "editionPlan", proposal(1, 0));
    assert_eq!(list(&mut db), json!([]));
    let first = call(&mut db, "editionCreate", proposal(1, 0));
    let summary = &first["summary"];
    assert_eq!(planned["layout"], first["layout"]);
    assert_eq!(planned["changes"], first["changes"]);
    assert_eq!(planned["summary"]["seq"], 1);
    assert_eq!(summary["name"], "Shooting draft");
    assert_eq!(summary["seq"], 1);
    assert_eq!(summary["revision"], 1);
    assert_eq!(summary["pageCount"], 3);
    assert_eq!(summary["changed"], 3);
    assert_eq!(summary["renderer"], 1);
    assert!(summary.get("author").is_none());
    assert!(summary["createdAt"].as_i64().unwrap() > 0);
    assert_eq!(summary.get("base"), Some(&Value::Null));
    assert_eq!(first["layout"]["pages"][0]["label"], "Title");
    assert_eq!(
        first["scenes"],
        json!([
            {"id":"a","title":"Departure"},
            {"id":"b","title":"Arrival","productionNumber":"02B"},
            {"id":"c","title":"OMITTED","productionNumber":"3"}
        ])
    );
    for (n, change) in first["changes"].as_array().unwrap().iter().enumerate() {
        assert_eq!(
            *change,
            json!({"number":n,"kind":"original","marks":0,"issued":1})
        );
    }
    let text = first.to_string().to_lowercase();
    for hidden in ["hidden office", "private note", "secret"] {
        assert!(!text.contains(hidden));
    }
    assert_eq!(list(&mut db), json!([summary]));
    assert_eq!(read(&mut db, 1), first);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), script);
    assert_eq!(
        call(&mut db, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let print = json!({"id":"p","seq":1});
    let pdf = call(&mut db, "editionPdf", print.clone());
    let bytes = STANDARD.decode(pdf.as_str().unwrap()).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    assert!(String::from_utf8_lossy(&bytes).contains("/Count 3 /Kids"));
    script["scenes"][0]["title"] = json!("Another title");
    script["scenes"][0]["heading"] = json!("INT. COURTHOUSE");
    save(&mut db, script);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(read(&mut db, 1), first);
    assert_eq!(call(&mut db, "editionPdf", print), pdf);
    call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(read(&mut db, 1), first);
    assert_eq!(list(&mut db), json!([summary]));
}

#[test]
fn locked_issues_retain_the_stamp_of_each_surviving_page_and_reject_no_op() {
    let mut db = Store::open(":memory:").unwrap();
    let mut current = save(&mut db, project());
    let first = call(&mut db, "editionCreate", proposal(1, 0));
    current["titlePage"]["contact"] = json!("Another office");
    current["scenes"][1]["notes"] = json!("Not printed");
    current = save(&mut db, current);
    let mut second = proposal(2, 1);
    second["color"] = json!("blue");
    let plan = call(&mut db, "editionPlan", second.clone());
    assert_eq!(plan["summary"]["changed"], 0);
    assert_eq!(plan["summary"]["seq"], 2);
    assert_eq!(plan["layout"], first["layout"]);
    invalid(&mut db, "editionCreate", second.clone());
    assert_eq!(list(&mut db), json!([first["summary"]]));
    current["scenes"][0]["blocks"][0]["text"] = json!("The light returns.");
    current = save(&mut db, current);
    second["revision"] = json!(3);
    let blue = call(&mut db, "editionCreate", second);
    assert_eq!(blue["summary"]["changed"], 1);
    assert_eq!(
        blue["changes"][1],
        json!({"number":1,"kind":"revised","marks":1,"issued":2})
    );
    assert_eq!(blue["changes"][2]["kind"], "unchanged");
    assert_eq!(blue["changes"][2]["issued"], 1);
    assert_eq!(blue["layout"]["pages"][2], first["layout"]["pages"][2]);
    current["titlePage"]["authors"] = json!("Ada and Jo");
    save(&mut db, current);
    let mut third = proposal(4, 2);
    third["color"] = json!("pink");
    let pink = call(&mut db, "editionCreate", third);
    assert_eq!(pink["summary"]["changed"], 1);
    assert_eq!(pink["changes"][0]["issued"], 3);
    assert_eq!(pink["changes"][1]["issued"], 2);
    assert_eq!(pink["changes"][1]["marks"], 1);
    assert_eq!(pink["changes"][2]["issued"], 1);
    assert_eq!(pink["layout"]["pages"][1], blue["layout"]["pages"][1]);
    assert_eq!(
        list(&mut db),
        json!([pink["summary"], blue["summary"], first["summary"]])
    );
    let mut fresh = proposal(4, 3);
    fresh["base"] = Value::Null;
    fresh["paper"] = json!("letter");
    fresh["includeTitle"] = json!(false);
    fresh["showNumbers"] = json!(false);
    let new_series = call(&mut db, "editionCreate", fresh);
    assert_eq!(new_series["summary"]["seq"], 4);
    assert_eq!(new_series["summary"]["changed"], 2);
    assert_eq!(new_series["changes"][0]["kind"], "original");
    // Hidden printed numbers still retain a supplied production identifier.
    assert_eq!(new_series["scenes"][1]["productionNumber"], "02B");
    let csv = call(&mut db, "editionCsv", json!({"id":"p","seq":4}));
    assert!(!csv.as_str().unwrap().contains("02B"));
}

#[test]
fn selected_sheet_rows_use_verified_historical_stamps_and_only_printed_numbers() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = save(&mut db, project());
    call(&mut db, "editionCreate", proposal(1, 0));
    script["scenes"][1]["blocks"][0]["text"] = json!("An unfamiliar voice.");
    script = save(&mut db, script);
    let mut blue = proposal(2, 1);
    blue["date"] = json!("2024-03-02");
    blue["color"] = json!("blue");
    call(&mut db, "editionCreate", blue);
    script["titlePage"]["authors"] = json!("Noa");
    script = save(&mut db, script);
    let mut third = proposal(3, 2);
    third["name"] = json!("=Résumé");
    third["date"] = json!("2024-03-04");
    third["color"] = json!("pink");
    let editor = account("lead", Role::Editor);
    db.workspace_call(Some(&editor), "editionCreate", third)
        .unwrap();
    let query = json!({"id":"p","seq":3,"pages":[0,2]});
    let csv = call(&mut db, "editionCsv", query.clone());
    assert_eq!(
        csv,
        concat!(
            "\u{feff}page,edition,seq,revision,date,kind,marks,issued,stamp_color,stamp_date,scene_numbers\r\n",
            "\"Title\",\"\t=Résumé\",\"3\",\"3\",\"2024-03-04\",\"revised\",\"1\",\"3\",\"pink\",\"2024-03-04\",\"\"\r\n",
            "\"2\",\"\t=Résumé\",\"3\",\"3\",\"2024-03-04\",\"unchanged\",\"1\",\"2\",\"blue\",\"2024-03-02\",\"02B, 3\"\r\n",
        )
    );
    let full = call(&mut db, "editionCsv", json!({"id":"p","seq":3}));
    let rows = full.as_str().unwrap().lines().collect::<Vec<_>>();
    assert_eq!(rows.len(), 4);
    assert!(rows[2].ends_with(r#""unchanged","0","1","white","2024-02-29","""#));
    script["scenes"][1]["productionNumber"] = json!("99");
    save(&mut db, script);
    assert_eq!(call(&mut db, "editionCsv", query), csv);
    invalid(&mut db, "editionCsv", json!({"id":"p","seq":3,"scenes":[]}));
}

#[test]
fn scene_index_tracks_the_issued_number_across_insertion_without_modifying_metadata() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = project();
    script["scenes"].as_array_mut().unwrap().pop();
    script["scenes"][1]
        .as_object_mut()
        .unwrap()
        .remove("productionNumber");
    let mut script = save(&mut db, script);
    let first = call(&mut db, "editionCreate", proposal(1, 0));
    script["scenes"].as_array_mut().unwrap().insert(
        1,
        json!({
            "id":"i","title":"The turn","heading":"INT. ENGINE ROOM","status":"draft",
            "notes":"","synopsis":"","choices":[],"blocks":[]
        }),
    );
    let revised = save(&mut db, script);
    let next = call(&mut db, "editionCreate", proposal(2, 1));
    assert_eq!(next["scenes"][0]["productionNumber"], "01");
    assert_eq!(next["scenes"][1]["productionNumber"], "01A");
    assert_eq!(next["scenes"][2]["productionNumber"], "02");
    assert_eq!(next["scenes"][2], first["scenes"][1]);
    assert_eq!(read(&mut db, 2), next);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), revised);
    assert!(revised["scenes"][1].get("productionNumber").is_none());
}

#[test]
fn locked_overflow_and_removal_keep_the_next_page_and_its_issue_identity() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = project();
    script["scenes"].as_array_mut().unwrap().pop();
    script["scenes"][1]
        .as_object_mut()
        .unwrap()
        .remove("productionNumber");
    let mut script = save(&mut db, script);
    let first = call(&mut db, "editionCreate", proposal(1, 0));
    assert_eq!(first["scenes"][0]["productionNumber"], "01");
    assert_eq!(first["scenes"][1]["productionNumber"], "02");
    script["scenes"][0]["blocks"][0]["text"] = json!("A step.\n".repeat(75));
    let mut script = save(&mut db, script);
    let overflow = call(&mut db, "editionCreate", proposal(2, 1));
    assert_eq!(overflow["layout"]["pages"][2]["label"], "1A");
    assert_eq!(overflow["changes"][2]["kind"], "inserted");
    assert_eq!(overflow["changes"][3]["issued"], 1);
    assert_eq!(overflow["layout"]["pages"][3]["label"], "2");
    assert_eq!(read(&mut db, 2), overflow);
    script["scenes"][0]["blocks"][0]["text"] = json!("One step.");
    save(&mut db, script);
    let shorter = call(&mut db, "editionCreate", proposal(3, 2));
    assert_eq!(shorter["layout"]["pages"][2]["label"], "1A");
    assert_eq!(shorter["changes"][2]["kind"], "omitted");
    assert_eq!(shorter["changes"][3]["issued"], 1);
    assert_eq!(shorter["layout"]["pages"][3]["label"], "2");
    let csv = call(&mut db, "editionCsv", json!({"id":"p","seq":2,"pages":[2]}));
    let rows = csv.as_str().unwrap().lines().collect::<Vec<_>>();
    assert_eq!(rows.len(), 2);
    assert!(rows[1].starts_with(r#""1A","#));
    assert!(rows[1].ends_with(r#","01""#));
    let selected = call(&mut db, "editionPdf", json!({"id":"p","seq":2,"pages":[2]}));
    let bytes = STANDARD.decode(selected.as_str().unwrap()).unwrap();
    // The UTF-16BE prefix keeps the issued label "1A" on a one-page reprint.
    assert!(String::from_utf8_lossy(&bytes).contains("/P <FEFF00310041>"));
    let unchanged = call(&mut db, "editionPlan", proposal(3, 3));
    assert_eq!(unchanged["summary"]["changed"], 0);
    assert_eq!(unchanged["layout"], shorter["layout"]);
    assert_eq!(read(&mut db, 1), first);
}

#[test]
fn validate_calendar_settings_explicit_base_and_request_shape_before_writing() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, project());
    for (field, value) in [
        ("date", json!("1900-02-29")),
        ("date", json!("2025-02-29")),
        ("date", json!("2024-04-31")),
        ("date", json!("2024-01-00")),
        ("date", json!("2024-00-01")),
        ("date", json!("0000-01-01")),
        ("date", json!("2024-2-29")),
        ("date", json!("2024-月-01")),
        ("name", json!(" ")),
        ("name", json!("\nReprint")),
        ("name", json!("É".repeat(49))),
        ("name", json!("\u{7f}")),
        ("color", json!("red")),
        ("paper", json!("legal")),
        ("revision", json!(0)),
        ("latest", json!(-1)),
        ("base", json!(0)),
        ("author", json!("Claimed")),
        ("layout", json!({})),
        ("seq", json!(1)),
        ("project", project()),
        ("includeContact", json!(true)),
    ] {
        let mut req = proposal(1, 0);
        req[field] = value;
        invalid(&mut db, "editionPlan", req.clone());
        invalid(&mut db, "editionCreate", req);
    }
    let mut omitted = proposal(1, 0);
    omitted.as_object_mut().unwrap().remove("base");
    invalid(&mut db, "editionCreate", omitted);
    let mut valid = proposal(1, 0);
    valid["name"] = json!("É".repeat(48));
    valid["date"] = json!("2000-02-29");
    call(&mut db, "editionCreate", valid);
    for (key, value) in [
        ("includeTitle", json!(false)),
        ("showNumbers", json!(false)),
        ("paper", json!("letter")),
        ("base", json!(2)),
    ] {
        let mut req = proposal(1, 1);
        req[key] = value;
        invalid(&mut db, "editionPlan", req.clone());
        invalid(&mut db, "editionCreate", req);
    }
    assert_eq!(list(&mut db).as_array().unwrap().len(), 1);
}

#[test]
fn partial_print_rejects_bad_selections_and_only_requires_glyphs_on_requested_pages() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = project();
    script["scenes"][0]["heading"] = json!("🚀");
    save(&mut db, script);
    call(&mut db, "editionCreate", proposal(1, 0));
    let req = json!({"id":"p","seq":1});
    assert_eq!(
        db.call("editionPdf", req.clone()).unwrap_err().code(),
        "spGlyphs"
    );
    for pages in [
        json!([]),
        json!(null),
        json!([null]),
        json!([3]),
        json!([-1]),
        json!([2, 0]),
        json!([2, 2]),
    ] {
        let mut bad = req.clone();
        bad["pages"] = pages;
        invalid(&mut db, "editionPdf", bad.clone());
        invalid(&mut db, "editionCsv", bad);
    }
    invalid(&mut db, "editionPdf", json!({"id":"p","seq":1,"layout":{}}));
    invalid(
        &mut db,
        "editionRead",
        json!({"id":"p","seq":1,"revision":0}),
    );
    let pdf = call(
        &mut db,
        "editionPdf",
        json!({"id":"p","seq":1,"pages":[0,2]}),
    );
    let bytes = STANDARD.decode(pdf.as_str().unwrap()).unwrap();
    let file = String::from_utf8_lossy(&bytes);
    assert!(file.contains("/Count 2 /Kids"));
    assert!(!file.contains("D83DDE80"));
}

#[test]
fn independent_project_sequences_do_not_leak_and_archive_suspends_all_access() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, project());
    let first = call(&mut db, "editionCreate", proposal(1, 0));
    let mut other = project();
    other["id"] = json!("other");
    other["title"] = json!("Independent");
    save(&mut db, other);
    assert_eq!(
        call(&mut db, "editionList", json!({"id":"other"})),
        json!([])
    );
    for action in ["editionRead", "editionPdf", "editionCsv"] {
        assert_eq!(
            db.call(action, json!({"id":"other","seq":1}))
                .unwrap_err()
                .code(),
            "not_found"
        );
    }
    let mut locked = proposal(1, 1);
    locked["id"] = json!("other");
    assert_eq!(
        db.call("editionCreate", locked).unwrap_err().code(),
        "conflict"
    );
    let mut fresh = proposal(1, 0);
    fresh["id"] = json!("other");
    let other = call(&mut db, "editionCreate", fresh);
    assert_eq!(other["summary"]["seq"], 1);
    assert_ne!(other["layout"], first["layout"]);
    call(&mut db, "archive", json!({"id":"p","revision":1}));
    for (action, req) in commands() {
        assert_eq!(
            db.call(action, req).unwrap_err().code(),
            "not_found",
            "{action}"
        );
    }
    call(&mut db, "unarchive", json!({"id":"p","revision":2}));
    assert_eq!(read(&mut db, 1), first);
}

fn packet(seq: i64, base: Option<i64>, focus: &str, ids: &[&str]) -> Value {
    json!({"id":"p","seq":seq,"base":base,"focus":focus,"ids":ids})
}

fn voices() -> Value {
    let mut p = project();
    p["characters"] = json!([
        {"id":"ari","name":"Ari","color":"#b9cfdf","description":"Personal details"},
        {"id":"lea","name":"Lea","color":"#b0a090","description":""}
    ]);
    p["scenes"][0]["blocks"] = json!([
        {"id":"l1","kind":"dialogue","speaker":"ari","text":"We're late."},
        {"id":"l3","kind":"dialogue","speaker":"lea","dualWith":"l1","text":"Don't wait."}
    ]);
    p["scenes"][1]["blocks"] =
        json!([{"id":"l2","kind":"dialogue","speaker":"ari","text":"Listen."}]);
    p["scenes"].as_array_mut().unwrap().pop();
    p
}

#[test]
fn skipped_issues_use_the_old_stamp_and_print_only_changed_sheets_in_locked_order() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = save(&mut db, voices());
    call(&mut db, "editionCreate", proposal(1, 0));
    script["scenes"][1]["blocks"][0]["text"] = json!("Listen!\n".repeat(75));
    script = save(&mut db, script);
    call(&mut db, "editionCreate", proposal(2, 1));
    script["scenes"][0]["blocks"][0]["text"] = json!("Hurry!");
    script = save(&mut db, script);
    let mut last = proposal(3, 2);
    last["name"] = json!("=Pink");
    call(&mut db, "editionCreate", last);
    let q = packet(3, Some(1), "all", &[]);
    let result = call(&mut db, "editionPacket", q.clone());
    assert_eq!(
        result["rows"],
        json!([
            {"label":"Title","action":"keep","number":null,"before":1,"issued":1},
            {"label":"1","action":"replace","number":1,"before":1,"issued":3},
            {"label":"2","action":"replace","number":2,"before":1,"issued":2},
            {"label":"2A","action":"insert","number":3,"before":null,"issued":2}
        ])
    );
    let actors = packet(3, Some(1), "roles", &["lea", "ari"]);
    assert_eq!(
        call(&mut db, "editionPacket", actors.clone())["rows"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
    let scenes = packet(3, Some(1), "scenes", &["b"]);
    let scene_rows = call(&mut db, "editionPacket", scenes.clone());
    assert_eq!(
        scene_rows["rows"].as_array().unwrap(),
        &result["rows"].as_array().unwrap()[2..]
    );
    assert!(
        scene_rows["choices"][1]["current"]
            .as_str()
            .unwrap()
            .contains("02B")
    );
    let pdf = call(
        &mut db,
        "editionPdf",
        json!({"id":"p","seq":3,"pages":[1,2,3]}),
    );
    assert_eq!(call(&mut db, "editionPacketPdf", actors), pdf);
    let csv = call(&mut db, "editionPacketCsv", q.clone());
    let csv = csv.as_str().unwrap();
    assert!(
        csv.contains("\"insert\",\"2A\",\"1\",\"3\",\"\t=Pink\",\"2024-02-29\",\"\",\"2\"\r\n")
    );
    assert_eq!(csv.lines().count(), 5);
    for confidential in [
        "Personal details",
        "Hidden office",
        "Private note",
        "Hurry",
        "Listen",
        "Lea",
        "Ari",
    ] {
        assert!(!csv.contains(confidential));
    }
    script["characters"][0]["name"] = json!("Edited later");
    save(&mut db, script);
    assert_eq!(call(&mut db, "editionPacketPdf", q), pdf);
    let recent = packet(3, Some(2), "scenes", &["b"]);
    invalid(&mut db, "editionPacketPdf", recent.clone());
    assert_eq!(
        call(&mut db, "editionPacket", recent)["rows"][0]["action"],
        "keep"
    );
    let first = packet(3, None, "roles", &["lea"]);
    assert_eq!(
        call(&mut db, "editionPacket", first)["rows"],
        json!([
            {"label":"1","action":"insert","number":1,"before":null,"issued":3}
        ])
    );
}

#[test]
fn role_and_scene_changes_do_not_distribute_unrelated_replacement_text() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = save(&mut db, voices());
    call(&mut db, "editionCreate", proposal(1, 0));
    script["characters"].as_array_mut().unwrap().pop();
    script["characters"][0]["name"] = json!("Ariel");
    script["scenes"][0]["blocks"].as_array_mut().unwrap().pop();
    script["scenes"][1]["omitted"] = json!(true);
    save(&mut db, script);
    call(&mut db, "editionCreate", proposal(2, 1));
    let q = packet(2, Some(1), "roles", &["lea"]);
    let result = call(&mut db, "editionPacket", q.clone());
    assert_eq!(
        result["choices"],
        json!([
            {"id":"ari","previous":"Ari","current":"Ariel"},
            {"id":"lea","previous":"Lea"}
        ])
    );
    assert_eq!(
        result["rows"],
        json!([
            {"label":"1","action":"withdraw","number":null,"before":1,"issued":null}
        ])
    );
    invalid(&mut db, "editionPacketPdf", q.clone());
    assert!(
        call(&mut db, "editionPacketCsv", q)
            .as_str()
            .unwrap()
            .contains("\"withdraw\",\"1\"")
    );
    let scenes = packet(2, Some(1), "scenes", &["b"]);
    assert_eq!(
        call(&mut db, "editionPacket", scenes.clone())["rows"][0]["action"],
        "withdraw"
    );
    invalid(&mut db, "editionPacketPdf", scenes);
    let ari = packet(2, Some(1), "roles", &["ari"]);
    let pdf = call(&mut db, "editionPdf", json!({"id":"p","seq":2,"pages":[1]}));
    assert_eq!(call(&mut db, "editionPacketPdf", ari), pdf);
}

#[test]
fn packets_fail_closed_for_ambiguous_selections_and_incompatible_series() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, project());
    call(&mut db, "editionCreate", proposal(1, 0));
    let mut reset = proposal(1, 1);
    reset["base"] = Value::Null;
    call(&mut db, "editionCreate", reset);
    p["scenes"][0]["blocks"][0]["text"] = json!("Night falls.");
    save(&mut db, p);
    call(&mut db, "editionCreate", proposal(2, 2));
    let empty = packet(3, Some(2), "scenes", &[]);
    let plan = call(&mut db, "editionPacket", empty.clone());
    assert_eq!(plan["rows"], json!([]));
    assert!(!plan.to_string().contains("Secret"));
    for action in ["editionPacketCsv", "editionPacketPdf"] {
        invalid(&mut db, action, empty.clone());
    }
    for bad in [
        json!({"id":"p","seq":3,"focus":"all","ids":[]}),
        packet(3, Some(1), "all", &[]),
        packet(3, Some(3), "all", &[]),
        packet(2, Some(3), "all", &[]),
        packet(3, Some(2), "scenes", &["a", "a"]),
        packet(3, Some(2), "scenes", &["a", "unknown"]),
        packet(3, None, "all", &["a"]),
        packet(3, None, "roles", &["a"]),
        packet(3, None, "other", &[]),
    ] {
        for action in ["editionPacket", "editionPacketCsv", "editionPacketPdf"] {
            invalid(&mut db, action, bad.clone());
        }
    }
}

fn commands() -> [(&'static str, Value); 10] {
    [
        ("scriptEditionCover", json!({"id":"p","revision":1})),
        ("editionList", json!({"id":"p"})),
        ("editionPlan", proposal(1, 0)),
        ("editionCreate", proposal(1, 0)),
        ("editionRead", json!({"id":"p","seq":1})),
        ("editionPdf", json!({"id":"p","seq":1})),
        ("editionCsv", json!({"id":"p","seq":1})),
        ("editionPacket", packet(1, None, "all", &[])),
        ("editionPacketCsv", packet(1, None, "all", &[])),
        ("editionPacketPdf", packet(1, None, "all", &[])),
    ]
}

fn account(name: &str, role: Role) -> Account {
    Account {
        username: name.into(),
        display_name: format!("Writer {name}"),
        role,
    }
}

#[test]
fn named_and_managed_authority_is_editor_only_and_attribution_is_server_side() {
    let mut db = Store::open(":memory:").unwrap();
    let users = [
        account("admin", Role::Admin),
        account("editor", Role::Editor),
        account("reader", Role::Reviewer),
        account("guest", Role::Editor),
    ];
    save(&mut db, project());
    let shared = db
        .workspace_call(None, "editionPlan", proposal(1, 0))
        .unwrap();
    assert!(shared["summary"].get("author").is_none());
    let named = db
        .workspace_call(Some(&users[1]), "editionPlan", proposal(1, 0))
        .unwrap();
    assert_eq!(named["summary"]["author"], "Writer editor");
    for (action, req) in commands() {
        assert_eq!(
            db.workspace_call(Some(&users[2]), action, req)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    let grants = |version, access| {
        json!({"id":"p","version":version,"owner":null,"members":[
            {"username":"editor","access":access},{"username":"reader","access":"reviewer"}
        ]})
    };
    db.managed_call(
        &users[0],
        &users,
        "updateProjectAccess",
        grants(0, "editor"),
    )
    .unwrap();
    let first = db
        .managed_call(&users[1], &users, "editionCreate", proposal(1, 0))
        .unwrap();
    assert_eq!(first["summary"]["author"], "Writer editor");
    let admin = db
        .managed_call(&users[0], &users, "editionRead", json!({"id":"p","seq":1}))
        .unwrap();
    assert_eq!(admin, first);
    db.managed_call(
        &users[0],
        &users,
        "updateProjectAccess",
        grants(1, "reviewer"),
    )
    .unwrap();
    for user in &users[1..] {
        for (action, req) in commands() {
            assert_eq!(
                db.managed_call(user, &users, action, req)
                    .unwrap_err()
                    .code(),
                "forbidden",
                "{action}"
            );
        }
    }
}

#[test]
fn concurrent_issue_has_one_winner_and_pending_plans_must_match_both_heads() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    let mut script = save(&mut db, project());
    let gate = Arc::new(Barrier::new(2));
    let writers = [Store::open(&path).unwrap(), Store::open(&path).unwrap()].map(|mut writer| {
        let gate = Arc::clone(&gate);
        std::thread::spawn(move || {
            writer.call("editionPlan", proposal(1, 0)).unwrap();
            gate.wait();
            writer.call("editionCreate", proposal(1, 0))
        })
    });
    let results = writers.map(|w| w.join().unwrap());
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results.into_iter().find_map(Result::err).unwrap().code(),
        "conflict"
    );
    let pending = proposal(1, 1);
    call(&mut db, "editionPlan", pending.clone());
    script["title"] = json!("Morning crossing");
    save(&mut db, script);
    for req in [pending, proposal(2, 0)] {
        for action in ["editionCreate", "editionPlan"] {
            assert_eq!(db.call(action, req.clone()).unwrap_err().code(), "conflict");
        }
    }
    assert_eq!(list(&mut db).as_array().unwrap().len(), 1);
    assert_eq!(
        call(&mut db, "editionCreate", proposal(2, 1))["summary"]["seq"],
        2
    );
}

#[test]
fn damaged_proof_or_summary_never_prints_or_becomes_a_locked_base() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    save(&mut db, project());
    let original = call(&mut db, "editionCreate", proposal(1, 0));
    let raw = Connection::open(path).unwrap();
    raw.execute("UPDATE script_editions SET proof = x'010203'", [])
        .unwrap();
    assert_eq!(list(&mut db), json!([original["summary"]]));
    for action in ["editionRead", "editionPdf", "editionCsv"] {
        assert_eq!(
            db.call(action, json!({"id":"p","seq":1}))
                .unwrap_err()
                .code(),
            "storage"
        );
    }
    assert_eq!(
        db.call("editionCreate", proposal(1, 1)).unwrap_err().code(),
        "storage"
    );
    raw.execute("UPDATE script_editions SET summary = '{}'", [])
        .unwrap();
    assert_eq!(
        db.call("editionList", json!({"id":"p"}))
            .unwrap_err()
            .code(),
        "storage"
    );
}

#[test]
fn locked_prints_and_distribution_follow_the_issued_revision_through_growth_and_return() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("archive.sqlite");
    let mut db = Store::open(&path).unwrap();
    let mut script = save(&mut db, voices());
    let first = call(&mut db, "editionCreate", proposal(1, 0));
    let white = call(&mut db, "editionPdf", json!({"id":"p","seq":1}));
    script["scenes"][1]["blocks"][0]["text"] = json!("Listen!\n".repeat(75));
    script["scenes"][1]["blocks"][0]["meta"] = json!({
        "translations":{"fr":{"text":"Private translation","status":"final"}}
    });
    let mut notes = Vec::new();
    for i in 0..165 {
        let id = format!("tail{i}");
        let before = format!("Private note {i} {}", "x".repeat(53_000));
        notes.push(json!({"id":id,"before":before,"after":""}));
        script["scenes"].as_array_mut().unwrap().push(json!({
            "id":id,"title":format!("Stop {i}"),"heading":"EXT. STATION","status":"draft",
            "notes":before,"synopsis":"","choices":[],
            "blocks":[{"id":format!("extra{i}"),"kind":"action","speaker":"","text":format!("Stop {i}.")}]
        }));
    }
    assert!(serde_json::to_vec(&script).unwrap().len() > 8 * 1024 * 1024);
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":script}),
    );
    let cover = call(
        &mut db,
        "scriptEditionCover",
        json!({"id":"p","revision":2}),
    );
    assert_eq!(
        cover,
        json!({"id":"p","revision":2,"title":"Night crossing","titlePage":{"authors":"Ada"}})
    );
    assert_eq!(read(&mut db, 1), first);
    assert_eq!(
        call(&mut db, "editionPdf", json!({"id":"p","seq":1})),
        white
    );
    let mut blue = proposal(2, 1);
    blue["color"] = json!("blue");
    let plan = call(&mut db, "editionPlan", blue.clone());
    assert_eq!(list(&mut db).as_array().unwrap().len(), 1);
    let second = call(&mut db, "editionCreate", blue.clone());
    assert_eq!(plan["layout"], second["layout"]);
    assert_eq!(plan["changes"], second["changes"]);
    assert_eq!(second["summary"]["revision"], 2);
    assert_eq!(second["changes"][1]["issued"], 1);
    assert_eq!(second["changes"][2]["issued"], 2);
    for secret in [
        "Hidden office",
        "Private translation",
        "Private note",
        "Personal details",
    ] {
        assert!(!second.to_string().contains(secret));
    }
    assert_eq!(
        db.call("editionCreate", blue).unwrap_err().code(),
        "conflict"
    );
    let performer = packet(2, Some(1), "roles", &["ari"]);
    let products = [
        ("editionPdf", json!({"id":"p","seq":2})),
        ("editionCsv", json!({"id":"p","seq":2})),
        ("editionPacket", performer.clone()),
        ("editionPacketCsv", performer.clone()),
        ("editionPacketPdf", performer),
    ]
    .map(|(action, req)| (action, req.clone(), call(&mut db, action, req)));
    call(
        &mut db,
        "saveScriptCards",
        json!({"id":"p","revision":2,"notes":notes}),
    );
    assert_eq!(
        db.call("editionPlan", proposal(2, 2)).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        db.call("scriptEditionCover", json!({"id":"p","revision":2}))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let current = call(&mut db, "editionPlan", proposal(3, 2));
    assert_eq!(current["summary"]["changed"], 0);
    invalid(&mut db, "editionCreate", proposal(3, 2));
    let mut compact = call(&mut db, "compactScript", json!({"id":"p","revision":3}));
    assert_eq!(compact["titlePage"]["contact"], "Hidden office");
    assert_eq!(
        compact["scenes"][1]["blocks"][0]["meta"]["translations"]["fr"]["text"],
        "Private translation"
    );
    compact["scenes"][0]["blocks"][0]["text"] = json!("Move now!");
    compact["characters"][0]["name"] = json!("New name");
    save(&mut db, compact);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(read(&mut db, 2), second);
    for (action, req, expected) in products {
        assert_eq!(call(&mut db, action, req), expected, "{action}");
    }
    let third = call(&mut db, "editionCreate", proposal(5, 2));
    assert_eq!(third["summary"]["base"], 2);
    assert_eq!(third["changes"][1]["issued"], 3);
    // The renamed speaker appears on both dialogue pages. The later
    // action-only pages must retain the second edition's stamp.
    assert_eq!(third["changes"][2]["issued"], 3);
    assert_eq!(
        third["changes"].as_array().unwrap().last().unwrap()["issued"],
        2
    );
}
