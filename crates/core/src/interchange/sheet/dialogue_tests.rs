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
