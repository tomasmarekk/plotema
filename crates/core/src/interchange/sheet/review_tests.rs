use crate::{
    Account, Role, Store,
    office_package::{Archive, unpack_xml},
    office_reader::{PACKAGE, XML},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
const MAIN: &str = "xl/worksheets/sheet1.xml";

fn script() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Night service","titlePage":{"contact":"personal details"},
    "characters":[
      {"id":"jo","name":"Jo","description":"private bio","color":"#546677"},
      {"id":"kit","name":"Kit","description":"","color":"#ddeeff"}
    ],"scenes":[
     {"id":"hall","title":"The station","heading":"INT. HALL","notes":"private notes","synopsis":"private synopsis",
      "status":"draft","blocks":[
       {"id":"cue","kind":"parenthetical","text":"quietly","speaker":""},
       {"id":"001","kind":"dialogue","text":"Stop here.","speaker":"jo","emphasis":[{"start":0,"end":4,"bold":true}],"timing":{"durationMs":1520},
        "meta":{"listener":"kit","direction":"Above the wind","tags":"private tags","status":"final","voice":"recorded",
          "translations":{"fr":{"status":"final","text":"Arrêtez."},"es":{"status":"draft","text":"Alto."}}}},
       {"id":"b","kind":"dialogue","text":"=SUM(1) & _x0041_\r\n🌒","speaker":"kit"},
       {"id":"c","kind":"dialogue","text":"Unselected","speaker":"kit"}
      ],"choices":[]},
     {"id":"cut","title":"Cut","heading":"","notes":"","synopsis":"","productionNumber":"02","omitted":true,"status":"draft","blocks":[
       {"id":"hidden","kind":"dialogue","text":"Outtake","speaker":"jo"}
      ],"choices":[]}
    ]})
}
fn save(db: &mut Store, p: Value) -> Value {
    db.call("save", json!({"project":p})).unwrap()
}
pub(super) fn setup() -> (Store, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let p = save(&mut db, script());
    (db, p)
}
fn request() -> Value {
    json!({"id":"p","revision":1,"lineIds":["b","001"]})
}
fn export(db: &mut Store) -> String {
    db.call("workbookExport", request())
        .unwrap()
        .as_str()
        .unwrap()
        .to_string()
}
fn update(
    db: &mut Store,
    data: &str,
    rev: u32,
    ids: &[&str],
    overrides: &[&str],
) -> crate::Result<Value> {
    db.call(
        "workbookApply",
        json!({"id":"p","revision":rev,"data":data,"cells":ids,"overrides":overrides}),
    )
}
fn preview(db: &mut Store, data: &str, rev: u32) -> Value {
    db.call(
        "workbookPreview",
        json!({"id":"p","revision":rev,"data":data}),
    )
    .unwrap()
}
pub(super) fn returned(data: &str, edit: impl FnOnce(String) -> String) -> String {
    let mut files = unpack_xml(&STANDARD.decode(data).unwrap());
    let main = edit(files.remove(MAIN).unwrap());
    files.insert(MAIN.into(), main);
    let mut zip = Archive::new(PACKAGE, XML, "test");
    for path in [
        "[Content_Types].xml",
        "_rels/.rels",
        "xl/workbook.xml",
        "xl/_rels/workbook.xml.rels",
        "xl/styles.xml",
        MAIN,
        "xl/worksheets/sheet2.xml",
    ] {
        zip.part(path, |p| p.write(&files[path])).unwrap();
    }
    STANDARD.encode(zip.finish().unwrap())
}
fn replace(xml: String, coord: &str, xml_value: &str) -> String {
    let blank = format!(r#"<c r="{coord}" s="10"/>"#);
    assert!(xml.contains(&blank));
    xml.replace(&blank, &format!(r#"<c r="{coord}" {xml_value}</c>"#))
}
fn fill(xml: String, coord: &str, value: &str) -> String {
    replace(
        xml,
        coord,
        &format!(r#"t="inlineStr"><is><t>{value}</t></is>"#),
    )
}

#[test]
fn export_filters_by_id_preserves_literals_and_hides_internal_fields() {
    let (mut db, p) = setup();
    let data = export(&mut db);
    let files = unpack_xml(&STANDARD.decode(&data).unwrap());
    let xml = &files[MAIN];
    assert!(xml.contains("A1:I3") && xml.contains("frozen"));
    assert!(
        xml.contains("=SUM(1) &amp; _x005F_x0041_")
            && xml.contains("Above the wind")
            && !xml.contains("<f>")
    );
    for confidential in [
        "private",
        "personal details",
        "Arrêtez",
        "Unselected",
        "Outtake",
        "quietly",
    ] {
        assert!(!files.values().any(|file| file.contains(confidential)));
    }
    let grid = db
        .call("sheetRead", json!({"format":"xlsx","data":data}))
        .unwrap();
    assert_eq!(grid["sheets"], json!(["Dialogue", "Instructions"]));
    assert_eq!(grid["rows"][1]["cells"][4], "=SUM(1) & _x0041_\r\n🌒");
    assert_eq!(grid["rows"][2]["cells"][0], "001");
    let report = preview(&mut db, &data, 1);
    assert_eq!(report["rows"], json!([]));
    assert_eq!(report["unchanged"], 2);
    for ids in [
        vec![],
        vec!["001", "001"],
        vec!["hidden"],
        vec!["cue"],
        vec!["absent"],
    ] {
        assert!(
            db.call(
                "workbookExport",
                json!({"id":"p","revision":1,"lineIds":ids})
            )
            .is_err()
        )
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn each_proposal_is_independent_and_selected_changes_save_one_revision() {
    let (mut db, p) = setup();
    let data = returned(&export(&mut db), |xml| {
        fill(
            fill(fill(xml, "F2", "Next stop."), "F3", "Stop now."),
            "H3",
            "Rushed",
        )
    });
    let report = preview(&mut db, &data, 1);
    let rows = report["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert!(rows.iter().all(|r| r["state"] == "ready"));
    assert_eq!(rows[1]["cell"]["address"], "F3");
    assert_eq!(rows[2]["cell"]["field"], "direction");
    assert_eq!(rows[2]["recheck"], true);
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    let saved = update(&mut db, &data, 1, &["001:7", "b:5"], &[]).unwrap();
    let block = &saved["scenes"][0]["blocks"][1];
    assert_eq!(saved["revision"], 2);
    assert_eq!(block["text"], "Stop here.");
    assert_eq!(block["meta"]["direction"], "Rushed");
    assert_eq!(block["meta"]["tags"], "private tags");
    assert_eq!(block["meta"]["voice"], "pickup");
    assert_eq!(block["meta"]["status"], "review");
    assert_eq!(block["meta"]["translations"]["fr"]["status"], "review");
    assert_eq!(block["meta"]["translations"]["es"]["status"], "draft");
    assert_eq!(block["timing"], p["scenes"][0]["blocks"][1]["timing"]);
    assert_eq!(saved["scenes"][0]["blocks"][2]["text"], "Next stop.");
    let again = preview(&mut db, &data, 2);
    assert_eq!(again["rows"][0]["state"], "already");
    assert_eq!(again["rows"][1]["state"], "context");
    assert_eq!(again["rows"][2]["state"], "already");
    assert!(update(&mut db, &data, 2, &["001:7"], &["001:7"]).is_err());
}

#[test]
fn conflicts_need_explicit_current_approval_and_never_partially_apply() {
    let (mut db, mut local) = setup();
    let data = returned(&export(&mut db), |xml| {
        fill(
            fill(fill(xml, "F2", "Next stop."), "F3", "Stop now."),
            "H3",
            "Rushed",
        )
    });
    local["scenes"][0]["blocks"][1]["text"] = json!("Stop soon.");
    let p = save(&mut db, local);
    let report = preview(&mut db, &data, 2);
    assert_eq!(report["rows"][1]["state"], "conflict");
    assert_eq!(report["rows"][2]["state"], "context");
    assert_eq!(report["rows"][2]["context"][0][0], "text");
    assert_eq!(
        update(&mut db, &data, 1, &["b:5"], &[]).unwrap_err().code(),
        "conflict"
    );
    for (cells, overrides) in [
        (vec![], vec![]),
        (vec!["001:5", "b:5"], vec![]),
        (vec!["001:7"], vec![]),
        (vec!["001:5"], vec!["001:7"]),
        (vec!["b:5", "b:5"], vec![]),
        (vec!["b:5"], vec!["b:5"]),
        (vec!["b:5", "fake:5"], vec![]),
        (vec!["001:5", "001:7"], vec!["001:5", "001:5"]),
    ] {
        assert!(update(&mut db, &data, 2, &cells, &overrides).is_err());
        assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    }
    let saved = update(&mut db, &data, 2, &["001:5", "001:7"], &["001:5", "001:7"]).unwrap();
    let b = &saved["scenes"][0]["blocks"][1];
    assert_eq!(b["text"], "Stop now.");
    assert_eq!(b["meta"]["direction"], "Rushed");
    assert_eq!(b["emphasis"][0]["bold"], true);
    assert_eq!(saved["revision"], 3);
}

#[test]
fn changed_cue_recast_and_removed_dialogue_are_reported() {
    let (mut db, mut p) = setup();
    let data = returned(&export(&mut db), |xml| {
        fill(fill(xml, "F2", "New"), "F3", "Stop now.")
    });
    p["characters"][0]["name"] = json!("Jay");
    p["scenes"][0]["blocks"][0]["text"] = json!("shouting");
    p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(2);
    save(&mut db, p);
    let report = preview(&mut db, &data, 2);
    assert_eq!(report["rows"][0]["state"], "gone");
    assert_eq!(report["rows"][1]["state"], "context");
    assert_eq!(
        report["rows"][1]["context"],
        json!([
            ["parenthetical", "quietly", "shouting"],
            ["speaker", "Jo", "Jay"]
        ])
    );
    assert!(update(&mut db, &data, 2, &["b:5"], &["b:5"]).is_err());
}

#[test]
fn changed_references_formulas_and_converted_numbers_never_become_dialogue() {
    let (mut db, p) = setup();
    let data = returned(&export(&mut db), |xml| {
        let xml = replace(xml, "F2", r#"t="n"><f>1+1</f><v>2</v>"#);
        let xml = replace(xml, "H2", r#"t="n"><v>45142</v>"#);
        fill(
            xml.replace("Stop here.", "Edited the original"),
            "F3",
            "Stop now.",
        )
    });
    let report = preview(&mut db, &data, 1);
    let rows = report["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    for r in rows {
        let id = r["id"].as_str().unwrap();
        assert_eq!(r["state"], "unsupported");
        assert!(update(&mut db, &data, 1, &[id], &[id]).is_err());
    }
    assert_eq!(rows[0]["cell"]["invalid"], "literal");
    assert_eq!(rows[0]["proposed"], Value::Null);
    assert_eq!(rows[1]["proposed"], Value::Null);
    assert_eq!(rows[2]["cell"]["invalid"], "reference");
    assert_eq!(rows[2]["cell"]["address"], "E3");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn missing_and_filtered_rows_leave_the_source_intact() {
    let (mut db, p) = setup();
    let data = returned(&export(&mut db), |xml| {
        fill(fill(xml, "F2", "Exclude me"), "F3", "Stop now.")
            .replace(r#"<row r="2">"#, r#"<row r="2" hidden="1">"#)
    });
    let report = preview(&mut db, &data, 1);
    assert_eq!(
        report["workbook"],
        json!({"total":2,"returned":1,"hidden":1})
    );
    assert_eq!(report["rows"].as_array().unwrap().len(), 1);
    assert_eq!(report["rows"][0]["cell"]["address"], "F3");
    assert!(update(&mut db, &data, 1, &["b:5"], &[]).is_err());
    let saved = update(&mut db, &data, 1, &["001:5"], &[]).unwrap();
    assert_eq!(saved["scenes"][0]["blocks"][2], p["scenes"][0]["blocks"][2]);
    assert_eq!(saved["scenes"][0]["blocks"][1]["meta"]["voice"], "pickup");
}

#[test]
fn damaged_keys_foreign_projects_and_broken_headers_fail_before_writing() {
    let (mut db, p) = setup();
    let original = export(&mut db);
    let mut q = script();
    q["id"] = json!("q");
    save(&mut db, q);
    let bad = returned(&original, |xml| xml.replace(">001</t>", ">b</t>"));
    for data in [
        bad,
        returned(&original, |xml| xml.replacen("P1.", "P2.", 1)),
        returned(&original, |xml| xml.replace(">Speaker<", ">Performer<")),
        original[20..].into(),
    ] {
        assert!(update(&mut db, &data, 1, &["b:5"], &[]).is_err());
    }
    assert!(
        db.call(
            "workbookPreview",
            json!({"id":"q","revision":1,"data":original})
        )
        .is_err()
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn exporting_previewing_and_applying_require_editor_access_to_the_active_project() {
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
    let data = returned(&export(&mut db), |xml| fill(xml, "F3", "Stop now."));
    let commands = [
        ("workbookExport", request()),
        (
            "workbookPreview",
            json!({"id":"p","revision":1,"data":data}),
        ),
        (
            "workbookApply",
            json!({"id":"p","revision":1,"data":data,"cells":["001:5"]}),
        ),
    ];
    for (action, payload) in &commands {
        assert_eq!(
            db.workspace_call(Some(reader), action, payload.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(
        admin,
        &users,
        "updateProjectAccess",
        json!({
            "id":"p","version":0,"owner":"admin","members":[
                {"username":"writer","access":"editor"},{"username":"reader","access":"reviewer"},
                {"username":"guest","access":"reviewer"}
            ]
        }),
    )
    .unwrap();
    for (action, payload) in &commands {
        for denied in [reader, guest, outside] {
            assert_eq!(
                db.managed_call(denied, &users, action, payload.clone())
                    .unwrap_err()
                    .code(),
                "forbidden",
                "{action} by {}",
                denied.username
            );
        }
        db.managed_call(writer, &users, action, payload.clone())
            .unwrap();
    }
    let history = db
        .managed_call(writer, &users, "history", json!({"id":"p"}))
        .unwrap();
    assert_eq!(history[0]["author"]["username"], "writer");
    db.managed_call(admin, &users, "archive", json!({"id":"p","revision":2}))
        .unwrap();
    for (action, payload) in commands {
        assert_eq!(
            db.managed_call(admin, &users, action, payload)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}
#[test]
fn sorting_complete_rows_does_not_redirect_a_proposal() {
    let (mut db, p) = setup();
    let data = returned(&export(&mut db), |xml| {
        let xml = fill(xml, "F3", "Stop now.");
        let first = xml.find("<row r=\"2\"").unwrap();
        let second = xml.find("<row r=\"3\"").unwrap();
        let end = xml.find("</sheetData>").unwrap();
        let renumber = |s: &str, old: u8, new: u8| {
            let mut next = s.to_owned();
            for prefix in ["", "A", "B", "C", "D", "E", "F", "G", "H", "I"] {
                next = next.replace(
                    &format!(r#" r="{prefix}{old}""#),
                    &format!(r#" r="{prefix}{new}""#),
                );
            }
            next
        };
        format!(
            "{}{}{}{}",
            &xml[..first],
            renumber(&xml[second..end], 3, 2),
            renumber(&xml[first..second], 2, 3),
            &xml[end..]
        )
    });
    let report = preview(&mut db, &data, 1);
    assert_eq!(report["rows"][0]["cell"]["address"], "F2");
    let saved = update(&mut db, &data, 1, &["001:5"], &[]).unwrap();
    assert_eq!(saved["scenes"][0]["blocks"][1]["text"], "Stop now.");
    assert_eq!(saved["scenes"][0]["blocks"][2], p["scenes"][0]["blocks"][2]);
}
#[test]
fn large_batch_checks_even_the_last_proposal_and_keeps_scope_order() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = script();
    let ids = (0..10000).map(|i| format!("d{i}")).collect::<Vec<_>>();
    let blocks = ids
        .iter()
        .map(|id| json!({"id":id,"kind":"dialogue","text":"Are we there yet?","speaker":"kit"}))
        .collect::<Vec<_>>();
    p["scenes"][0]["blocks"] = json!(blocks);
    save(&mut db, p);
    let data = db
        .call(
            "workbookExport",
            json!({"id":"p","revision":1,"lineIds":ids}),
        )
        .unwrap();
    let edited = returned(data.as_str().unwrap(), |xml| {
        fill(xml, "H10001", "Barely audible.")
    });
    let report = preview(&mut db, &edited, 1);
    assert_eq!(report["unchanged"], 9999);
    assert_eq!(report["rows"][0]["cell"]["lineId"], "d9999");
    assert_eq!(report["rows"][0]["cell"]["address"], "H10001");
}

fn script_return(data: &str, revision: i64, cells: &[&str], overrides: &[&str]) -> Value {
    json!({"id":"p","revision":revision,"requestId":uuid::Uuid::new_v4().to_string(),"data":data,"cells":cells,"overrides":overrides})
}

#[test]
fn workbook_crosses_growth_and_compaction_and_only_updates_chosen_cells() {
    let (mut db, p) = setup();
    let data = returned(&export(&mut db), |xml| {
        fill(
            fill(fill(xml, "F2", "Next stop."), "F3", "Stop now."),
            "H3",
            "Rushed",
        )
    });
    let expected = preview(&mut db, &data, 1);
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    let mut report = preview(&mut db, &data, 2);
    let live = report.as_object_mut().unwrap().remove("live").unwrap();
    assert_eq!(live.as_array().unwrap().len(), 2);
    assert!(!live.to_string().contains("private"));
    assert!(!live.to_string().contains("Arrêtez"));
    assert_eq!(report, expected);
    assert!(update(&mut db, &data, 2, &["001:7"], &[]).is_err());
    let edit = script_return(&data, 2, &["001:7", "b:5"], &[]);
    let saved = db.call("applyScriptWorkbook", edit.clone()).unwrap();
    assert_eq!(saved["revision"], 3);
    assert!(saved.get("scenes").is_none());
    assert_eq!(db.call("applyScriptWorkbook", edit.clone()).unwrap(), saved);
    let mut other = edit.clone();
    other["cells"] = json!(["001:5"]);
    assert_eq!(
        db.call("applyScriptWorkbook", other).unwrap_err().code(),
        "conflict"
    );
    let issued = db
        .call(
            "workbookExport",
            json!({"id":"p","revision":3,"lineIds":["001"]}),
        )
        .unwrap();
    let second = returned(issued.as_str().unwrap(), |xml| {
        fill(xml, "F2", "Take the back stairs.")
    });
    let full = db
        .call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    let line = &full["scenes"][0]["blocks"][1];
    let base = &p["scenes"][0]["blocks"][1];
    assert_eq!(line["text"], base["text"]);
    assert_eq!(line["timing"], base["timing"]);
    assert_eq!(line["emphasis"], base["emphasis"]);
    assert_eq!(line["meta"]["tags"], base["meta"]["tags"]);
    assert_eq!(line["meta"]["voice"], "pickup");
    assert_eq!(line["meta"]["translations"]["fr"]["status"], "review");
    assert_eq!(
        line["meta"]["translations"]["fr"]["text"],
        base["meta"]["translations"]["fr"]["text"]
    );
    assert_eq!(line["meta"]["direction"], "Rushed");
    assert_eq!(full["scenes"][0]["blocks"][2]["text"], "Next stop.");
    assert_eq!(full["scenes"][0]["blocks"][3], p["scenes"][0]["blocks"][3]);
    assert_eq!(full["scenes"][1], p["scenes"][1]);
    assert_eq!(
        db.call("applyScriptWorkbook", edit).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(preview(&mut db, &second, 4)["rows"][0]["state"], "ready");
    let approved = update(&mut db, &second, 4, &["001:5"], &[]).unwrap();
    assert_eq!(
        approved["scenes"][0]["blocks"][1]["text"],
        "Take the back stairs."
    );
}

#[test]
fn paged_workbook_pins_the_original_and_compares_live_cues_context_and_conflicts() {
    let (mut db, mut p) = setup();
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    let issued = db
        .call(
            "workbookExport",
            json!({"id":"p","revision":2,"lineIds":["b","001"]}),
        )
        .unwrap();
    let data = returned(issued.as_str().unwrap(), |xml| {
        fill(fill(xml, "F2", "Next stop."), "F3", "Stop now.")
    });
    p["scenes"][0]["blocks"][0]["text"] = json!("loudly");
    p["scenes"][0]["blocks"][2]["text"] = json!("Different stop.");
    db.call(
        "saveScenes",
        json!({"id":"p","revision":2,"scenes":[p["scenes"][0]]}),
    )
    .unwrap();
    let report = preview(&mut db, &data, 3);
    assert_eq!(report["rows"][0]["state"], "conflict");
    assert_eq!(report["rows"][1]["state"], "context");
    assert_eq!(
        report["rows"][1]["context"][0],
        json!(["parenthetical", "quietly", "loudly"])
    );
    assert_eq!(report["live"][1]["block"]["text"], "Different stop.");
    assert_eq!(
        db.call(
            "applyScriptWorkbook",
            script_return(&data, 2, &["b:5"], &[])
        )
        .unwrap_err()
        .code(),
        "conflict"
    );
    assert!(
        db.call(
            "applyScriptWorkbook",
            script_return(&data, 3, &["b:5", "001:5"], &["b:5"])
        )
        .is_err()
    );
    assert_eq!(preview(&mut db, &data, 3), report);
    let result = db
        .call(
            "applyScriptWorkbook",
            script_return(&data, 3, &["b:5"], &["b:5"]),
        )
        .unwrap();
    assert_eq!(result["revision"], 4);
    let current = preview(&mut db, &data, 4);
    assert_eq!(current["rows"][0]["state"], "already");
    assert_eq!(current["rows"][1]["state"], "context");
}

#[test]
fn paged_workbook_uses_sheet_order_omissions_speaker_and_checked_identity() {
    let (mut db, _) = setup();
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    let scope = |scope: Value| json!({"id":"p","revision":2,"omitted":true,"workbookScope":scope});
    let view = db
        .call(
            "scriptDialogue",
            scope(json!({"lineIds":["hidden","b","001"]})),
        )
        .unwrap();
    assert_eq!(view["lineIds"], json!(["001", "b"]));
    assert_eq!(view["omitted"], 1);
    assert_eq!(view["scenes"], 1);
    assert_eq!(view["sample"][0]["name"], "Jo");
    assert!(!view.to_string().contains("private"));
    let one = db
        .call(
            "scriptDialogue",
            scope(json!({"speaker":"jo","sceneId":"hall"})),
        )
        .unwrap();
    assert_eq!(one["lineIds"], json!(["001"]));
    assert_eq!(one["omitted"], 0);
    for ids in [json!(["001", "001"]), json!(["missing"]), json!(["cue"])] {
        assert!(
            db.call("scriptDialogue", scope(json!({"lineIds":ids})))
                .is_err()
        );
    }
    assert!(
        db.call(
            "workbookExport",
            json!({"id":"p","revision":2,"lineIds":["hidden"]})
        )
        .is_err()
    );
}

#[test]
fn paged_workbook_respects_reservations_and_revoked_writers_across_scenes() {
    let (mut db, mut p) = setup();
    let mut second = p["scenes"][0].clone();
    second["id"] = json!("late");
    second["blocks"] = json!([p["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .pop()
        .unwrap()]);
    p["scenes"].as_array_mut().unwrap().push(second);
    db.call("expandScript", json!({"id":"p","revision":1,"project":p}))
        .unwrap();
    db.enable_project_access().unwrap();
    let users = [
        ("owner", Role::Editor),
        ("writer", Role::Editor),
        ("sam", Role::Reviewer),
        ("admin", Role::Admin),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut call = |actor: usize, action: &str, payload: Value| {
        db.managed_call(&users[actor], &users, action, payload)
    };
    let grant = |version, access: &str| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access},{"username":"sam","access":"reviewer"}]});
    call(3, "updateProjectAccess", grant(0, "editor")).unwrap();
    let export = json!({"id":"p","revision":2,"lineIds":["001","c"]});
    let issued = call(1, "workbookExport", export.clone()).unwrap();
    let data = returned(issued.as_str().unwrap(), |xml| {
        fill(fill(xml, "F2", "Here."), "F3", "Next stop.")
    });
    let cmd = script_return(&data, 2, &["001:5", "c:5"], &[]);
    let check = json!({"id":"p","revision":2,"data":data});
    for (name, request) in [
        ("workbookExport", export),
        ("workbookPreview", check.clone()),
        ("applyScriptWorkbook", cmd.clone()),
    ] {
        assert_eq!(call(2, name, request).unwrap_err().code(), "forbidden");
    }
    call(
        1,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"late","edit":{"kind":"reserve","revision":2}}),
    )
    .unwrap();
    assert_eq!(
        call(0, "applyScriptWorkbook", cmd.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    let preview = call(1, "workbookPreview", check).unwrap();
    assert_eq!(preview["rows"].as_array().unwrap().len(), 2);
    assert_eq!(
        call(1, "applyScriptWorkbook", cmd.clone()).unwrap()["revision"],
        3
    );
    assert_eq!(
        call(0, "applyScriptWorkbook", cmd.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    call(0, "updateProjectAccess", grant(1, "reviewer")).unwrap();
    assert_eq!(
        call(1, "applyScriptWorkbook", cmd).unwrap_err().code(),
        "forbidden"
    );
}
