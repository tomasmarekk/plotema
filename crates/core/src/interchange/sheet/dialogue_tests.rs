use super::review_tests::setup;
use crate::{Account, Role, Store};
use serde_json::{Value, json};

const PREVIEW: &str = "gridPastePreview";
const APPLY: &str = "gridPasteApply";

fn input(text: &str) -> Value {
    json!({"id":"p","revision":1,"lineIds":["001","b","c"],"ordered":false,"header":false,
        "columns":["id","text"],"locale":"","text":text})
}
fn head(db: &mut Store) -> Value {
    db.call("get", json!({"id":"p"})).unwrap()
}

#[test]
fn keyed_paste_reorders_by_identity_and_allows_only_changed_rows_to_commit() {
    let (mut db, p) = setup();
    let mut req = input(
        "Actor\tID\tNew\tCue\r\nKit\tc\t=1+2\t\r\nJo\t001\t\"Stop now.\nHe said \"\"wait\"\".\"\tQuietly\r\nKit\tb\t\t\r\n",
    );
    req["header"] = json!(true);
    req["columns"] = json!(["ignore", "id", "text", "direction"]);
    let report = db.call(PREVIEW, req.clone()).unwrap();
    assert_eq!(report["rows"][0]["lineId"], "c");
    assert_eq!(report["rows"][0]["changes"][0]["after"], "=1+2");
    let edit = &report["rows"][1];
    assert_eq!(edit["row"], 3);
    assert_eq!(edit["lineId"], "001");
    assert_eq!(edit["changes"][0]["before"], "Stop here.");
    assert_eq!(edit["changes"][0]["after"], "Stop now.\nHe said \"wait\".");
    assert_eq!(edit["changes"][1]["after"], "Quietly");
    assert_eq!(edit["pickup"], true);
    assert_eq!(edit["review"], true);
    assert_eq!(report["unchanged"], 1);
    for pick in [
        json!([]),
        json!(["001", "001"]),
        json!(["b"]),
        json!(["hidden"]),
        json!(["001", "other"]),
    ] {
        req["picks"] = pick;
        assert!(db.call(APPLY, req.clone()).is_err());
    }
    assert_eq!(head(&mut db), p);
    req["picks"] = json!(["001"]);
    let got = db.call(APPLY, req.clone()).unwrap();
    assert_eq!(got["revision"], 2);
    let b = &got["scenes"][0]["blocks"][1];
    assert_eq!(b["text"], edit["changes"][0]["after"]);
    assert_eq!(b["emphasis"][0]["end"], 4);
    assert_eq!(b["timing"]["durationMs"], 1520);
    assert_eq!(b["meta"]["voice"], "pickup");
    assert_eq!(b["meta"]["status"], "review");
    assert_eq!(b["meta"]["direction"], "Quietly");
    assert_eq!(b["meta"]["translations"]["fr"]["status"], "review");
    assert_eq!(got["scenes"][0]["blocks"][3]["text"], "Unselected");
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
}

#[test]
fn blank_positions_do_not_shift_translations_and_metadata_keeps_source_approval() {
    let (mut db, p) = setup();
    let mut req = input("Une autre\tA\tB\r\n\r\n\"Halte.\r\nIci.\"\tStudio\tTake 1\r\n");
    req["lineIds"] = json!(["c", "b", "001"]);
    req["ordered"] = json!(true);
    req["columns"] = json!(["translation", "assignee", "tags"]);
    req["locale"] = json!("FR");
    let report = db.call(PREVIEW, req.clone()).unwrap();
    assert_eq!(report["blanks"], 1);
    assert_eq!(report["rows"][1]["pickup"], false);
    assert_eq!(report["rows"][1]["review"], false);
    req["picks"] = json!(["c", "001"]);
    let got = db.call(APPLY, req).unwrap();
    let rows = &got["scenes"][0]["blocks"];
    assert_eq!(rows[2], p["scenes"][0]["blocks"][2]);
    assert_eq!(rows[3]["meta"]["translations"]["FR"]["text"], "Une autre");
    let meta = &rows[1]["meta"];
    assert_eq!(
        meta["translations"]["fr"],
        json!({"text":"Halte.\nIci.","status":"draft"})
    );
    assert!(meta["translations"].get("FR").is_none());
    assert_eq!(meta["status"], "final");
    assert_eq!(meta["voice"], "recorded");
    assert_eq!(meta["assignee"], "Studio");
    assert_eq!(meta["tags"], "Take 1");
}

#[test]
fn unexpected_dimensions_ids_or_values_never_partially_apply() {
    let (mut db, p) = setup();
    let mut bad_scope = input("001\tok");
    bad_scope["lineIds"] = json!(["001", "hidden"]);
    let mut invalid_setup = input("001\tok");
    invalid_setup["columns"] = json!(["text", "text"]);
    let mut short = input("One\nTwo");
    short["ordered"] = json!(true);
    short["columns"] = json!(["text"]);
    let mut extra = short.clone();
    extra["text"] = json!("One\nTwo\nThree\nFour");
    let mut outside = input("c\tno");
    outside["lineIds"] = json!(["001", "b"]);
    for (mut req, code) in [
        (input("001\tok\nz\toops"), "unknown"),
        (input("001\tStop here.\n001\tlater"), "duplicate"),
        (input("001\tok\nb\ttwo\tthree"), "width"),
        (input("001\tok\nb\t\"broken"), "quotes"),
        (input("001\tok\nb\tbad\0"), "value"),
        (input("001\tok\ncue\tbad"), "unknown"),
        (input(&format!("001\t{}", "a".repeat(65537))), "value"),
        (outside, "unknown"),
        (bad_scope, "scope"),
        (invalid_setup, "setup"),
        (short, "count"),
        (extra, "count"),
    ] {
        let r = db.call(PREVIEW, req.clone()).unwrap();
        assert_eq!(r["issue"]["code"], code);
        assert!(r.get("rows").is_none());
        req["picks"] = json!(["001"]);
        assert!(db.call(APPLY, req).is_err());
    }
    assert_eq!(head(&mut db), p);
}

#[test]
fn ten_thousand_lines_keep_the_original_order_when_the_table_is_reversed() {
    let (mut db, mut p) = setup();
    let ids = (0..10000).map(|i| format!("d{i}")).collect::<Vec<_>>();
    p["scenes"][0]["blocks"] = json!(
        ids.iter()
            .map(|id| json!({
                "id":id,"kind":"dialogue","text":"Original","speaker":"kit"
            }))
            .collect::<Vec<_>>()
    );
    db.call("save", json!({"project":p})).unwrap();
    let mut req = input(
        &ids.iter()
            .rev()
            .map(|id| format!("{id}\tText {id}\n"))
            .collect::<String>(),
    );
    req["lineIds"] = json!(ids);
    req["revision"] = json!(2);
    let report = db.call(PREVIEW, req.clone()).unwrap();
    assert_eq!(report["rows"].as_array().unwrap().len(), 10000);
    assert_eq!(report["rows"][9999]["lineId"], "d0");
    req["picks"] = json!(ids);
    let saved = db.call(APPLY, req).unwrap();
    assert_eq!(saved["revision"], 3);
    for (i, b) in saved["scenes"][0]["blocks"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
    {
        assert_eq!(b["id"], ids[i]);
        assert_eq!(b["text"], format!("Text d{i}"));
    }
}

#[test]
fn access_and_author_are_checked_for_each_paste_and_preview() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
        ("guest", Role::Editor),
        ("outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, writer, reader, guest, outside] = &users;
    let (mut db, _) = setup();
    db.enable_project_access().unwrap();
    db.managed_call(admin,&users,"updateProjectAccess",json!({"id":"p","version":0,"owner":"admin","members":[
        {"username":"writer","access":"editor"},{"username":"guest","access":"reviewer"},{"username":"reader","access":"reviewer"}]})).unwrap();
    let mut req = input("001\tStop now");
    for action in [PREVIEW, APPLY] {
        if action == APPLY {
            req["picks"] = json!(["001"])
        }
        for denied in [reader, guest, outside] {
            assert_eq!(
                db.managed_call(denied, &users, action, req.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        db.managed_call(writer, &users, action, req.clone())
            .unwrap();
    }
    let history = db
        .managed_call(writer, &users, "history", json!({"id":"p"}))
        .unwrap();
    assert_eq!(history[0]["author"]["username"], "writer");
    assert_eq!(history.as_array().unwrap().len(), 2);
}

const PAGED_PREVIEW: &str = "previewScriptPaste";
const PAGED_APPLY: &str = "applyScriptPaste";

fn paged_script() -> Value {
    let (_, mut script) = setup();
    script["revision"] = json!(0);
    script["updatedAt"] = json!(0);
    let last = script["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .pop()
        .unwrap();
    script["scenes"].as_array_mut().unwrap().push(json!({
        "id":"platform", "title":"Outside", "heading":"EXT. PLATFORM", "notes":"Private",
        "synopsis":"","status":"final","blocks":[last],"choices":[]
    }));
    script
}

fn paged_input(text: &str) -> Value {
    let mut body = input(text);
    body["view"] = json!({"query":"","omitted":true});
    body
}

#[test]
fn paste_previews_and_reopens_only_the_affected_recordings_in_both_editors() {
    for (create, preview, apply) in [
        ("save", PREVIEW, APPLY),
        ("createPagedScript", PAGED_PREVIEW, PAGED_APPLY),
    ] {
        let mut db = Store::open(":memory:").unwrap();
        let mut script = paged_script();
        let meta = &mut script["scenes"][0]["blocks"][1]["meta"];
        meta["voice"] = json!("pending");
        meta["translations"]["es"]["status"] = json!("final");
        meta["voiceTracks"] = json!({"fr":{"voice":"recorded"},"es":{"voice":"recorded"}});
        db.call(create, json!({"project":script})).unwrap();
        let mut req = input("001\tArrêtez.\tAlex");
        req["lineIds"] = json!(["001"]);
        req["columns"] = json!(["id", "translation", "assignee"]);
        req["locale"] = json!("FR");
        if preview == PAGED_PREVIEW {
            req["view"] = json!({"query":"","omitted":true,"lineFilter":{"locale":"fr"}});
        }
        let unchanged = db.call(preview, req.clone()).unwrap();
        assert_eq!(unchanged["rows"][0]["pickup"], false);
        req["text"] = json!("001\tHalte.\tAlex");
        let report = db.call(preview, req.clone()).unwrap();
        assert_eq!(report["rows"][0]["pickup"], true);
        assert_eq!(report["rows"][0]["review"], false);
        req["picks"] = json!(["001"]);
        db.call(apply, req).unwrap();
        let read = |db: &Store, revision| {
            let mut data = Vec::new();
            db.export_paged("p", Some(revision), &mut data).unwrap();
            let scene: Value =
                serde_json::from_slice(data.split(|b| *b == b'\n').nth(1).unwrap()).unwrap();
            scene["blocks"][1]["meta"].clone()
        };
        let saved = read(&db, 2);
        assert_eq!(saved["voice"], "pending");
        assert_eq!(saved["status"], "final");
        assert_eq!(
            saved["translations"]["fr"],
            json!({"text":"Halte.","status":"draft"})
        );
        assert_eq!(
            saved["voiceTracks"],
            json!({"fr":{"voice":"pickup"},"es":{"voice":"recorded"}})
        );

        // Only the Spanish recording is still approved when the source changes.
        let mut source = input("001\tStop now.");
        source["lineIds"] = json!(["001"]);
        source["revision"] = json!(2);
        if preview == PAGED_PREVIEW {
            source["view"] = json!({"query":"","omitted":true});
        }
        assert_eq!(
            db.call(preview, source.clone()).unwrap()["rows"][0]["pickup"],
            true
        );
        source["picks"] = json!(["001"]);
        db.call(apply, source).unwrap();
        assert_eq!(read(&db, 3)["voiceTracks"]["es"]["voice"], "pickup");
    }
}

#[test]
fn paged_paste_resolves_grid_order_with_omissions_and_blank_slots() {
    let mut db = Store::open(":memory:").unwrap();
    let script = paged_script();
    db.call("createPagedScript", json!({"project":script}))
        .unwrap();
    let scope = db
        .call(
            "scriptDialogue",
            json!({"id":"p","revision":1,"omitted":true,
        "pasteScope":["c","hidden","b","001"]}),
        )
        .unwrap();
    assert_eq!(
        scope,
        json!({"total":4,"omitted":1,"lineIds":["001","b","c"]})
    );
    let mut req = paged_input("Arrêt\tBooth 1\r\n\r\n\"Ma ligne\r\nà moi\"\tBooth 3");
    req["lineIds"] = scope["lineIds"].clone();
    req["view"]["lineFilter"] = json!({"locale":"fr"});
    req["locale"] = json!("FR");
    req["columns"] = json!(["translation", "assignee"]);
    req["ordered"] = json!(true);
    let review = db.call(PAGED_PREVIEW, req.clone()).unwrap();
    assert_eq!(review["blanks"], 1);
    assert_eq!(
        review["rows"][0]["context"],
        json!({"speaker":"Jo","scene":"The station","text":"Stop here."})
    );
    assert_eq!(review["rows"][1]["row"], 3);
    assert_eq!(review["rows"][1]["lineId"], "c");
    assert_eq!(review["rows"][1]["changes"][0]["after"], "Ma ligne\nà moi");
    req["picks"] = json!(["001", "c"]);
    let receipt = db.call(PAGED_APPLY, req).unwrap();
    assert_eq!(receipt["revision"], 2);
    let updated = db
        .call("compactScript", json!({"id":"p","revision":2}))
        .unwrap();
    let first = &updated["scenes"][0]["blocks"][1]["meta"];
    assert_eq!(first["voice"], "recorded");
    assert_eq!(first["status"], "final");
    assert_eq!(
        first["translations"]["fr"],
        json!({"text":"Arrêt","status":"draft"})
    );
    assert_eq!(first["assignee"], "Booth 1");
    assert_eq!(
        updated["scenes"][0]["blocks"][2],
        script["scenes"][0]["blocks"][2]
    );
    assert_eq!(updated["scenes"][1], script["scenes"][1]);
    assert_eq!(
        updated["scenes"][2]["blocks"][0]["meta"]["assignee"],
        "Booth 3"
    );
}

#[test]
fn pasted_rows_in_a_paged_view_retain_a_single_receipt_and_restore_verbatim() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":paged_script()}))
        .unwrap();
    let mut original = Vec::new();
    db.export_paged("p", Some(1), &mut original).unwrap();
    let mut req = paged_input("c\tEnd here\n001\tStop now.\nb\tLeave unchecked");
    req["lineIds"] = json!([]);
    let report = db.call(PAGED_PREVIEW, req.clone()).unwrap();
    assert_eq!(report["rows"][0]["lineId"], "c");
    assert_eq!(report["rows"][0]["context"]["scene"], "Outside");
    assert_eq!(report["rows"][0]["review"], true);
    assert_eq!(report["rows"][1]["pickup"], true);
    assert_eq!(report["rows"][1]["review"], true);
    assert!(!report.to_string().contains("private"));
    req["picks"] = json!(["001", "c"]);
    req["requestId"] = json!("85906c58-e0bb-4204-a637-b0cb0d53f36c");
    let receipt = db.call(PAGED_APPLY, req.clone()).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert!(receipt.get("scenes").is_none());
    assert_eq!(db.call(PAGED_APPLY, req.clone()).unwrap(), receipt);
    let mut other = req.clone();
    other["picks"] = json!(["c"]);
    assert_eq!(db.call(PAGED_APPLY, other).unwrap_err().code(), "conflict");
    let dialogue = db
        .call(
            "scriptDialogue",
            json!({"id":"p","revision":2,"omitted":false,"lineFilter":{"locale":"fr"}}),
        )
        .unwrap();
    let rows = &dialogue["rows"];
    assert_eq!(rows[0]["text"], "Stop now.");
    assert_eq!(rows[0]["voice"], "pickup");
    assert_eq!(rows[0]["status"], "review");
    assert_eq!(rows[0]["translationStatus"], "review");
    assert_eq!(rows[2]["text"], "End here");
    assert_eq!(rows[2]["status"], "review");
    assert_ne!(rows[1]["text"], "Leave unchecked");
    db.call(
        "restoreScriptRevision",
        json!({"id":"p","revision":2,"fromRevision":1}),
    )
    .unwrap();
    assert_eq!(db.call(PAGED_APPLY, req).unwrap_err().code(), "conflict");
    let mut restored = Vec::new();
    db.export_paged("p", Some(3), &mut restored).unwrap();
    assert_eq!(restored, original);
}

#[test]
fn pasted_rows_never_cross_a_filter_or_reinterpret_a_reversed_selection() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":paged_script()}))
        .unwrap();
    let mut original = Vec::new();
    db.export_paged("p", Some(1), &mut original).unwrap();
    let mut backwards = paged_input("Wrong one\nWrong two");
    backwards["ordered"] = json!(true);
    backwards["lineIds"] = json!(["c", "001"]);
    backwards["columns"] = json!(["text"]);
    let mut cut = paged_input("001\tok\nhidden\tNo");
    cut["lineIds"] = json!([]);
    let mut hidden = paged_input("001\tok\nc\tNo");
    hidden["view"]["query"] = json!("Stop");
    hidden["lineIds"] = json!([]);
    let mut speaker = paged_input("001\tok");
    speaker["view"]["lineFilter"] = json!({"speaker":"jo"});
    let mut wrong_locale = paged_input("001\tok");
    wrong_locale["columns"] = json!(["id", "translation"]);
    wrong_locale["view"]["lineFilter"] = json!({"locale":"fr"});
    wrong_locale["locale"] = json!("it");
    for mut bad in [
        backwards,
        cut,
        hidden,
        speaker,
        wrong_locale,
        paged_input("001\tFirst\n001\tSecond"),
    ] {
        let reply = db.call(PAGED_PREVIEW, bad.clone()).unwrap();
        assert!(reply.get("issue").is_some(), "{reply}");
        bad["picks"] = json!(["001"]);
        assert_eq!(db.call(PAGED_APPLY, bad).unwrap_err().code(), "invalid");
    }
    let mut edit = paged_input("001\tYes");
    for picks in [json!([]), json!(["001", "001"]), json!(["001", "c"])] {
        edit["picks"] = picks;
        assert!(db.call(PAGED_APPLY, edit.clone()).is_err());
    }
    let mut result = Vec::new();
    db.export_paged("p", None, &mut result).unwrap();
    assert_eq!(original, result);
}

#[test]
fn paged_paste_rechecks_scene_reservations_and_membership_after_preview() {
    let people = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run = |who: usize, action: &str, body: Value| {
        db.managed_call(&people[who], &people, action, body)
    };
    run(0, "createPagedScript", json!({"project":paged_script()})).unwrap();
    let grant = |version, access: &str| json!({"id":"p","owner":"owner","version":version,"members":[{"username":"writer","access":access}]});
    run(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    let req = paged_input("001\tQuiet\nc\tLoud");
    assert_eq!(
        run(1, PAGED_PREVIEW, req.clone()).unwrap()["rows"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    run(
        0,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"platform","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let mut apply = req.clone();
    apply["picks"] = json!(["001", "c"]);
    for (action, body) in [(PAGED_PREVIEW, &req), (PAGED_APPLY, &apply)] {
        assert_eq!(
            run(1, action, body.clone()).unwrap_err().code(),
            "sceneReserved"
        );
    }
    run(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, body) in [(PAGED_PREVIEW, &req), (PAGED_APPLY, &apply)] {
        assert_eq!(
            run(1, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    assert_eq!(run(0, PAGED_APPLY, apply).unwrap()["revision"], 2);
}

#[test]
fn keyed_paste_in_a_large_view_needs_only_the_incoming_lines() {
    let mut db = Store::open(":memory:").unwrap();
    let mut project = paged_script();
    let mut scenes = Vec::new();
    for scene in 0..201 {
        let blocks = (0..100)
            .map(|row| {
                let id = format!("cue-{scene}-{row}");
                json!({"id":id,"kind":"dialogue","text":format!("First line {id}"),"speaker":"jo"})
            })
            .collect::<Vec<_>>();
        scenes.push(
            json!({"id":format!("scene-{scene}"),"title":format!("Scene {scene}"),"heading":"",
            "notes":"","synopsis":"","status":"draft","blocks":blocks,"choices":[]}),
        );
    }
    project["scenes"] = json!(scenes);
    db.call("createPagedScript", json!({"project":project}))
        .unwrap();
    let view = db
        .call(
            "scriptDialogue",
            json!({"id":"p","revision":1,"omitted":false,"pasteScope":[]}),
        )
        .unwrap();
    assert_eq!(view, json!({"total":20100,"omitted":0,"lineIds":[]}));
    let mut req = paged_input("cue-200-99\tThe last line\ncue-0-0\tStart again");
    req["lineIds"] = json!([]);
    let report = db.call(PAGED_PREVIEW, req.clone()).unwrap();
    assert_eq!(
        report["rows"][0]["changes"][0]["before"],
        "First line cue-200-99"
    );
    assert_eq!(report["rows"][1]["context"]["scene"], "Scene 0");
    req["picks"] = json!(["cue-200-99"]);
    assert_eq!(db.call(PAGED_APPLY, req).unwrap()["revision"], 2);
    let response = db
        .call(
            "scriptDialogue",
            json!({"id":"p","revision":2,"omitted":false,"query":"First line"}),
        )
        .unwrap();
    assert_eq!(response["total"], 20099);
    assert_eq!(response["rows"][0]["text"], "First line cue-0-0");
    let last = db
        .call(
            "scriptDialogue",
            json!({"id":"p","revision":2,"omitted":false,"query":"The last line"}),
        )
        .unwrap();
    assert_eq!(last["total"], 1);
    assert_eq!(last["rows"][0]["id"], "cue-200-99");
}
