use plotema_core::Store;
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"p","title":"River & Rain","revision":0,"updatedAt":0,
        "characters":[{"id":"c","name":"Eva","description":"","color":"#000000"}],
        "scenes":[
            {"id":"a","title":"Dawn","heading":"INT. BOAT - DAY","notes":"","synopsis":"","status":"draft",
             "blocks":[
                 {"id":"first","kind":"action","speaker":"","text":"Wake."},
                 {"id":"cue","kind":"parenthetical","speaker":"","text":"(quietly)"},
                 {"id":"one","kind":"dialogue","speaker":"c","text":"Are we there?"},
                 {"id":"two","kind":"dialogue","speaker":"c","text":"Wait."}
             ],"choices":[{"id":"to","label":"Stay","target":"b","condition":"","effect":""}]},
            {"id":"b","title":"Bridge","heading":"EXT. BRIDGE","notes":"","synopsis":"","status":"draft",
             "blocks":[{"id":"end","kind":"transition","speaker":"","text":"CUT TO:"}],"choices":[]}
        ]
    })
}

fn page() -> Value {
    json!({"authors":"Chloé\nMichał","credit":"Written by","source":"Based on <Drift> & Rain",
        "draftDate":"2027-01-21","contact":"Email: writer@example.org\n\nStudio 3",
        "notes":"Yellow\tpages\n日本語"})
}

fn save(store: &mut Store, p: &Value) -> Value {
    store.call("save", json!({"project":p})).unwrap()
}

fn export(store: &mut Store, p: &Value, format: &str) -> String {
    store
        .call("export", json!({"project":p,"format":format}))
        .unwrap()
        .as_str()
        .unwrap()
        .into()
}

fn import(store: &mut Store, value: &str, format: &str) -> Value {
    store
        .call(
            "import",
            json!({"text":value,"format":format,"title":"Fallback"}),
        )
        .unwrap()
}

#[test]
fn legacy_documents_stay_sparse_and_screenplay_fields_survive_backup_restore() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = save(&mut store, &project());
    assert!(p.get("titlePage").is_none());
    for key in ["productionNumber", "omitted", "pageBreakBefore"] {
        assert!(p["scenes"][0].get(key).is_none());
    }
    assert!(p["scenes"][0]["blocks"][0].get("pageBreakBefore").is_none());
    p["titlePage"] = page();
    p["scenes"][0]["productionNumber"] = json!("003b_-.");
    p["scenes"][0]["omitted"] = json!(true);
    p["scenes"][0]["pageBreakBefore"] = json!(true);
    p["scenes"][0]["blocks"][0]["pageBreakBefore"] = json!(true);
    let saved = save(&mut store, &p);
    let backup = export(&mut store, &saved, "json");
    let copy = import(&mut store, &backup, "json");
    assert_eq!(copy["scenes"], p["scenes"]);
    assert_eq!(copy["titlePage"], page());
    let old = store
        .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
        .unwrap();
    assert!(old.get("titlePage").is_none());
    let restored = store
        .call("restore", json!({"id":"p","revision":3,"fromRevision":2}))
        .unwrap();
    assert_eq!(restored["titlePage"], page());
    assert_eq!(restored["scenes"], p["scenes"]);
}

#[test]
fn validation_limits_and_case_insensitive_numbers_are_enforced_on_save_and_import() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["titlePage"] = json!({"contact":"🌧".repeat(512),"source":"A\tB\nC\rD"});
    p["scenes"][0]["productionNumber"] = json!("0000123456789-xA");
    for (field, value) in [
        ("contact", json!("🌧".repeat(513))),
        ("authors", json!("bad\u{7f}")),
        ("secret", json!("no")),
        ("credit", json!(false)),
    ] {
        let mut bad = p.clone();
        bad["titlePage"][field] = value;
        assert_eq!(
            store
                .call("save", json!({"project":bad}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    for label in [
        "",
        " 12",
        "A#",
        ".X",
        "_1",
        "2/2",
        "-1",
        "12 3",
        "É",
        "0000123456789-xAB",
        "0000123456789-Xa",
    ] {
        let mut bad = p.clone();
        bad["scenes"][1]["productionNumber"] = json!(label);
        assert_eq!(
            store
                .call("import", json!({"format":"json","text":bad.to_string()}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    p["scenes"][1]["omitted"] = json!(true);
    assert_eq!(
        store.call("save", json!({"project":p})).unwrap_err().code(),
        "invalid"
    );
    p["scenes"][1]["productionNumber"] = json!("1");
    assert_eq!(save(&mut store, &p)["titlePage"], p["titlePage"]);
}

#[test]
fn duplicate_labels_are_explained_when_importing_screenplays() {
    let mut store = Store::open(":memory:").unwrap();
    for (format, text) in [
        ("fountain", "INT. STUDIO #01a#\n\n.OMITTED #01A#"),
        (
            "fdx",
            r#"<FinalDraft><Content><Paragraph Type="Scene Heading" Number="01A"><Text>INT. ROOM</Text></Paragraph>
            <Paragraph Type="Scene Heading" Number="01a"><Text>EXT. STREET</Text></Paragraph></Content></FinalDraft>"#,
        ),
    ] {
        let err = store
            .call("import", json!({"format":format,"text":text}))
            .unwrap_err();
        assert_eq!(err.code(), "invalid");
        assert!(err.to_string().contains("Duplicate production number"));
    }
}

#[test]
fn breaks_numbers_and_multiline_title_metadata_round_trip_both_formats() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["titlePage"] = page();
    p["scenes"][0]["productionNumber"] = json!("00b.4-x_1");
    p["scenes"][1]["pageBreakBefore"] = json!(true);
    for (s, b) in [(0, 0), (0, 1), (0, 3), (1, 0)] {
        p["scenes"][s]["blocks"][b]["pageBreakBefore"] = json!(true);
    }
    for format in ["fdx", "fountain"] {
        let text = store
            .call(
                "export",
                json!({"project":p,"format":format,"firstSceneNumber":18}),
            )
            .unwrap();
        let text = text.as_str().unwrap();
        let marker = if format == "fountain" {
            "==="
        } else {
            "StartsNewPage=\"Yes\""
        };
        assert_eq!(text.matches(marker).count(), 5);
        let copy = import(&mut store, text, format);
        assert_eq!(copy["title"], p["title"]);
        assert_eq!(copy["titlePage"], page());
        assert_eq!(copy["scenes"][0]["productionNumber"], "00b.4-x_1");
        assert_eq!(copy["scenes"][0]["heading"], "INT. BOAT - DAY");
        assert!(copy["scenes"][1].get("productionNumber").is_none());
        for (i, s) in p["scenes"].as_array().unwrap().iter().enumerate() {
            let other = &copy["scenes"][i];
            assert_eq!(other["pageBreakBefore"], s["pageBreakBefore"]);
            for (j, b) in s["blocks"].as_array().unwrap().iter().enumerate() {
                for key in ["kind", "text", "pageBreakBefore"] {
                    assert_eq!(other["blocks"][j][key], b[key], "{format} {i} {j} {key}");
                }
            }
        }
        assert_eq!(
            copy["scenes"][0]["blocks"][3]["speaker"],
            copy["characters"][0]["id"]
        );
    }
}

#[test]
fn omission_redacts_scene_and_cross_references_without_changing_canonical_work() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    let scene = &mut p["scenes"][1];
    scene["productionNumber"] = json!("0a");
    scene["omitted"] = json!(true);
    scene["pageBreakBefore"] = json!(true);
    for key in ["heading", "synopsis", "notes", "title"] {
        scene[key] = json!(format!("CONFIDENTIAL {key}"));
    }
    scene["blocks"][0]["text"] = json!("CONFIDENTIAL BLOCK");
    scene["choices"] = json!([{"id":"hide","label":"CONFIDENTIAL DECISION","target":"a","condition":"","effect":""}]);
    let mut saved = save(&mut store, &p);
    for format in ["fdx", "fountain"] {
        let out = export(&mut store, &saved, format);
        assert!(!out.contains("CONFIDENTIAL"));
        assert!(out.contains("Stay → OMITTED"));
        let copy = import(&mut store, &out, format);
        let s = &copy["scenes"][1];
        assert_eq!(s["omitted"], true);
        assert_eq!(s["productionNumber"], "0a");
        assert_eq!(s["pageBreakBefore"], true);
        assert_eq!(s["blocks"], json!([]));
        assert_eq!(s["notes"], "");
        assert_eq!(s["synopsis"], "");
    }
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), saved);
    saved["scenes"][1]["omitted"] = json!(false);
    assert!(export(&mut store, &saved, "fdx").contains("CONFIDENTIAL BLOCK"));
}

#[test]
fn fountain_consumes_real_indentation_and_page_breaks_without_needing_empty_lines() {
    let mut store = Store::open(":memory:").unwrap();
    let text = "Title:\r\n    The Lake\r\n    Part II\r\nCredit: by\nAuthor:\n\tRenée\n\tJ.\nDraft date: 2030\nContact:\n    Room 3\n    City\n\nINT. OFFICE #002# [[setup]]\n\n!Bell\n=====\n!Door\n===\nOMITTED #002a#\n\n= Secret\n\n@Secret\nSecret\n\n[[Secret]]\n\n.Outside #B7#";
    let p = import(&mut store, text, "fountain");
    assert_eq!(p["title"], "The Lake Part II");
    assert_eq!(
        p["titlePage"],
        json!({"authors":"Renée\nJ.","credit":"by","contact":"Room 3\nCity","draftDate":"2030"})
    );
    assert_eq!(p["scenes"][0]["productionNumber"], "002");
    assert_eq!(p["scenes"][0]["notes"], "setup");
    assert_eq!(p["scenes"][0]["blocks"][1]["pageBreakBefore"], true);
    assert_eq!(p["scenes"][1]["pageBreakBefore"], true);
    assert_eq!(p["scenes"][1]["omitted"], true);
    assert_eq!(p["scenes"][2]["productionNumber"], "B7");
    assert!(!p.to_string().contains("Secret"));
}

#[test]
fn fdx_accepts_untyped_aligned_title_runs_and_skips_stored_omissions() {
    let mut store = Store::open(":memory:").unwrap();
    let input = r#"<FinalDraft><Content>
    <Paragraph Type="Scene Heading"><SceneProperties Number="002a" Title="Secret">
        <Summary><Paragraph><Text>Secret</Text></Paragraph></Summary></SceneProperties>
        <OmittedScene><Paragraph Type="Action"><Text>Secret</Text></Paragraph></OmittedScene>
        <ScriptNote><Paragraph><Text>Secret</Text></Paragraph></ScriptNote>
        <Text>INT. SECRET</Text></Paragraph>
    <Paragraph Type="Scene Heading" StartsNewPage="Yes" Number="003"><Text>EXT. RIVER</Text></Paragraph>
    <Paragraph Type="Character" StartsNewPage="Yes"><Text>NORA</Text></Paragraph>
    <Paragraph Type="Dialogue"><Text>Stay.</Text></Paragraph></Content>
    <TitlePage><HeaderAndFooter><Header><Paragraph Type="Title"><Text>Secret</Text></Paragraph></Header></HeaderAndFooter>
    <Content><Paragraph Alignment="Center"><Text/></Paragraph>
    <Paragraph Alignment="Center"><Text>Early </Text><Text Style="Bold">Rain</Text></Paragraph>
    <Paragraph Alignment="Center"><Text>Written by</Text></Paragraph>
    <Paragraph Alignment="Center"><Text>Kai</Text></Paragraph>
    <Paragraph Alignment="Left"><Text>Studio A</Text></Paragraph>
    <Paragraph Alignment="Right"><Text>2026</Text></Paragraph></Content></TitlePage></FinalDraft>"#;
    let p = import(&mut store, input, "fdx");
    assert!(!p.to_string().to_ascii_lowercase().contains("secret"));
    assert_eq!(p["title"], "Early Rain");
    assert_eq!(
        p["titlePage"],
        json!({"credit":"Written by","authors":"Kai","draftDate":"2026","contact":"Studio A"})
    );
    assert_eq!(p["scenes"][0]["productionNumber"], "002a");
    assert_eq!(p["scenes"][0]["omitted"], true);
    assert_eq!(p["scenes"][1]["pageBreakBefore"], true);
    assert_eq!(p["scenes"][1]["blocks"][0]["pageBreakBefore"], true);
}

#[test]
fn merge_number_and_omission_together_but_title_fields_and_breaks_independently() {
    for clear in [true, false] {
        for choice in ["local", "latest"] {
            let mut store = Store::open(":memory:").unwrap();
            let mut original = project();
            original["scenes"][0]["productionNumber"] = json!("07");
            let mut latest = save(&mut store, &original);
            let mut local = latest.clone();
            local["scenes"][0]["omitted"] = json!(true);
            local["scenes"][0]["pageBreakBefore"] = json!(true);
            local["titlePage"] = json!({"credit":"Story by","authors":"Nik"});
            latest["titlePage"] = json!({"draftDate":"2030","authors":"Ada"});
            if clear {
                latest["scenes"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("productionNumber");
            } else {
                latest["scenes"][0]["productionNumber"] = json!("08");
            }
            latest["scenes"][0]["blocks"][2]["pageBreakBefore"] = json!(true);
            latest["scenes"][0]["blocks"][2]["text"] = json!("Another look.");
            save(&mut store, &latest);
            let mut req = json!({"project":local,"latestRevision":2});
            let preview = store.call("mergePreview", req.clone()).unwrap();
            let conflicts = preview["conflicts"].as_array().unwrap();
            assert_eq!(conflicts.len(), 2, "{conflicts:?}");
            let number = conflicts
                .iter()
                .find(|c| c["path"] == json!(["scenes", "a", "$production"]))
                .unwrap();
            assert_eq!(number["editable"], false);
            assert_eq!(
                number["local"],
                json!({"productionNumber":"07","omitted":true})
            );
            assert_eq!(number["base"], json!({"productionNumber":"07"}));
            let author = conflicts
                .iter()
                .find(|c| c["path"] == json!(["titlePage", "authors"]))
                .unwrap();
            assert_eq!(author["editable"], true);
            req["resolutions"] = json!([{"id":number["id"],"side":choice},{"id":author["id"],"side":"custom","text":"Nik\nAda"}]);
            let merged = store.call("mergeApply", req).unwrap();
            let scene = &merged["scenes"][0];
            assert_eq!(scene["pageBreakBefore"], true);
            assert_eq!(scene["blocks"][2]["pageBreakBefore"], true);
            assert_eq!(scene["blocks"][2]["text"], "Another look.");
            assert_eq!(
                merged["titlePage"],
                json!({"authors":"Nik\nAda","draftDate":"2030","credit":"Story by"})
            );
            let source = if choice == "local" { &local } else { &latest };
            assert_eq!(
                scene["productionNumber"],
                source["scenes"][0]["productionNumber"]
            );
            assert_eq!(scene["omitted"], source["scenes"][0]["omitted"]);
        }
    }
}

#[test]
fn concurrent_assignments_to_distinct_scenes_never_commit_a_duplicate_number() {
    let mut store = Store::open(":memory:").unwrap();
    let mut latest = save(&mut store, &project());
    let mut local = latest.clone();
    local["scenes"][0]["productionNumber"] = json!("11a");
    latest["scenes"][1]["productionNumber"] = json!("11A");
    let head = save(&mut store, &latest);
    let req = json!({"project":local,"latestRevision":2});
    let preview = store.call("mergePreview", req.clone()).unwrap();
    assert!(
        preview["problem"]
            .as_str()
            .unwrap()
            .contains("Duplicate production number")
    );
    assert!(preview["result"].is_null());
    assert_eq!(store.call("mergeApply", req).unwrap_err().code(), "invalid");
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), head);
}

#[test]
fn restoring_a_line_preserves_its_current_layout_and_history_tracks_production_only() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = save(&mut store, &project());
    p["scenes"][0]["productionNumber"] = json!("1A");
    p = save(&mut store, &p);
    p["scenes"][0]["omitted"] = json!(true);
    p = save(&mut store, &p);
    p["scenes"][0]["pageBreakBefore"] = json!(true);
    p = save(&mut store, &p);
    p["scenes"][0]["blocks"][2]["pageBreakBefore"] = json!(true);
    p = save(&mut store, &p);
    p["titlePage"] = page();
    p = save(&mut store, &p);
    p["scenes"][0]["blocks"][2]["text"] = json!("Something else.");
    save(&mut store, &p);
    let history = store
        .call("lineHistory", json!({"id":"p","revision":7,"lineId":"one"}))
        .unwrap();
    let entries = history["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 6);
    assert_eq!(entries[0]["changes"], json!(["text"]));
    for entry in &entries[1..5] {
        assert_eq!(entry["changes"], json!(["production"]));
        assert_ne!(entry["revision"], 6);
    }
    let restored = store
        .call(
            "restoreText",
            json!({"id":"p","revision":7,"lineId":"one","fromRevision":1}),
        )
        .unwrap();
    p["scenes"][0]["blocks"][2]["text"] = json!("Are we there?");
    assert_eq!(restored["scenes"], p["scenes"]);
    assert_eq!(restored["titlePage"], p["titlePage"]);
}

fn setup_row(id: &str, number: &str, omitted: bool, page_break: bool) -> Value {
    json!({"id":id,"number":number,"omitted":omitted,"pageBreak":page_break})
}

fn setup_read(revision: i64) -> Value {
    json!({"id":"p","revision":revision,"offset":0})
}

fn paged_proof(revision: i64, paper: &str) -> Value {
    json!({"id":"p","revision":revision,"start":0,"end":2,
        "options":{"includeTitle":true,"showNumbers":true,"paper":paper}})
}

#[test]
fn setup_changes_only_selected_headers_and_survives_retry_undo_and_compaction() {
    let mut db = Store::open(":memory:").unwrap();
    let mut input = project();
    input["scenes"][0]["blocks"][2]["meta"] =
        json!({"voice":"recorded","translations":{"fr":{"status":"final","text":"Arrivée"}}});
    input["scenes"][0]["choices"][0]["translations"] =
        json!({"fr":{"text":"Rester","status":"final"}});
    input["scenes"][0]["productionNumber"] = json!("10");
    input["scenes"][1]["productionNumber"] = json!("11A");
    input["scenes"][0]["heading"] = json!("A".repeat(396));
    let original = save(&mut db, &input);
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    let before = db.call("scriptSetup", setup_read(2)).unwrap();
    assert_eq!(before["rows"][0]["heading"], input["scenes"][0]["heading"]);
    assert!(!before.to_string().contains("Rester"));
    assert!(before["rows"][0].get("blocks").is_none());
    let mut request = json!({"id":"p","revision":2,
        "requestId":"b9d1c856-ab97-4def-b8f8-07a1e2d72213","titlePage":page(),
        "rows":[setup_row("b","10",false,true),setup_row("a","11A",true,false)]});
    let receipt = db.call("saveScriptSetup", request.clone()).unwrap();
    assert_eq!(receipt["revision"], 3);
    assert_eq!(
        db.call("saveScriptSetup", request.clone()).unwrap(),
        receipt
    );
    request["rows"][0]["omitted"] = json!(true);
    assert_eq!(
        db.call("saveScriptSetup", request.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    let changed = db.call("scriptSetup", setup_read(3)).unwrap();
    assert_eq!(changed["titlePage"], page());
    assert_eq!(changed["rows"][1]["pageBreakBefore"], true);
    assert_eq!(changed["rows"][0]["omitted"], true);
    let list = db.call("scriptPage", json!({"id":"p"})).unwrap();
    assert_eq!(list["rows"][0]["omitted"], true);
    assert_eq!(list["rows"][1]["number"], "10");
    let mut preview = setup_read(3);
    preview["proof"] = json!(true);
    let safe = db.call("scriptSetup", preview).unwrap();
    assert_eq!(safe["hasContact"], true);
    assert!(safe.get("titlePage").is_none());
    assert_eq!(safe["rows"][0]["title"], "OMITTED");
    assert_eq!(safe["rows"][0]["heading"], "");
    for rev in [3, 4] {
        db.call(
            "restoreScriptRevision",
            json!({"id":"p","revision":rev,"fromRevision":rev-1}),
        )
        .unwrap();
        let data = db.call("scriptSetup", setup_read(rev + 1)).unwrap();
        let expected = if rev == 3 { &before } else { &changed };
        assert_eq!(data["rows"], expected["rows"]);
        assert_eq!(data["titlePage"], expected["titlePage"]);
    }
    request["rows"][0]["omitted"] = json!(false);
    assert_eq!(
        db.call("saveScriptSetup", request).unwrap_err().code(),
        "conflict"
    );
    let restored = db
        .call("compactScript", json!({"id":"p","revision":5}))
        .unwrap();
    let mut expected = original["scenes"].clone();
    expected[0]["productionNumber"] = json!("11A");
    expected[0]["omitted"] = json!(true);
    expected[1]["productionNumber"] = json!("10");
    expected[1]["pageBreakBefore"] = json!(true);
    assert_eq!(restored["scenes"], expected);
    assert_eq!(restored["titlePage"], page());
    for line in [
        json!("one"),
        original["scenes"][0]["choices"][0]["id"].clone(),
    ] {
        let history = db
            .call("lineHistory", json!({"id":"p","revision":6,"lineId":line}))
            .unwrap();
        let entries = history["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 4);
        for (entry, rev) in entries.iter().zip([5, 4, 3]) {
            assert_eq!(entry["revision"], rev);
            assert_eq!(entry["changes"], json!(["production"]));
        }
        assert_eq!(entries[3]["revision"], 1);
    }
}

#[test]
fn setup_checks_global_numbers_omissions_title_limits_and_stale_revisions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["productionNumber"] = json!("12A");
    p["titlePage"] = page();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let a = setup_row("a", "13", false, false);
    for rows in [
        json!([]),
        json!([a, a]),
        json!([setup_row("missing", "14", false, false)]),
        json!([setup_row("b", "12a", false, false)]),
        json!([setup_row("b", "", true, false)]),
        json!([setup_row("a", "#", false, false)]),
        json!([setup_row("b", "0".repeat(17).as_str(), false, false)]),
        json!([{"id":"b","number":"23","omitted":false,"pageBreak":false,"blocks":[]}]),
    ] {
        assert!(
            db.call(
                "saveScriptSetup",
                json!({"id":"p","revision":1,"rows":rows})
            )
            .is_err()
        );
    }
    for details in [
        json!({"credit":"📝".repeat(513)}),
        json!({"extra":"x"}),
        json!({"notes":"\u{7f}"}),
    ] {
        assert!(
            db.call(
                "saveScriptSetup",
                json!({"id":"p","revision":1,"rows":[a],"titlePage":details})
            )
            .is_err()
        );
    }
    let unchanged = db.call("scriptSetup", setup_read(1)).unwrap();
    assert_eq!(unchanged["titlePage"], page());
    assert_eq!(unchanged["rows"][0]["productionNumber"], "12A");
    let result = db
        .call(
            "saveScriptSetup",
            json!({"id":"p","revision":1,"rows":[setup_row("a","12A",false,false)]}),
        )
        .unwrap();
    assert_eq!(result["revision"], 1);
    db.call(
        "saveScriptSetup",
        json!({"id":"p","revision":1,"rows":[],"titlePage":{}}),
    )
    .unwrap();
    assert!(
        db.call("scriptSetup", setup_read(2))
            .unwrap()
            .get("titlePage")
            .is_none()
    );
    for (action, data) in [
        ("scriptSetup", setup_read(1)),
        ("scriptProof", paged_proof(1, "a4")),
        ("scriptProofPdf", paged_proof(1, "letter")),
        ("scriptReadingCopy", reading_request(0, 1, "fdx")),
        ("saveScriptSetup", json!({"id":"p","revision":1,"rows":[a]})),
    ] {
        assert_eq!(db.call(action, data).unwrap_err().code(), "conflict");
    }
}

#[test]
fn paged_proof_and_pdf_match_full_layout_and_withhold_contact_and_omissions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["productionNumber"] = json!("7");
    p["scenes"][0]["omitted"] = json!(true);
    p["scenes"][1]["pageBreakBefore"] = json!(true);
    p["titlePage"] =
        json!({"authors":"Jordan","contact":"Withheld address","notes":"Second draft"});
    db.call("createPagedScript", json!({"project":p})).unwrap();
    for paper in ["a4", "letter"] {
        let mut read = paged_proof(1, paper);
        let layout = db.call("scriptProof", read.clone()).unwrap();
        let mut clean = p.clone();
        clean["titlePage"]
            .as_object_mut()
            .unwrap()
            .remove("contact");
        let mut full =
            json!({"project":clean,"paper":paper,"includeTitle":true,"showNumbers":true});
        assert_eq!(layout, db.call("paginate", full.clone()).unwrap());
        assert_eq!(layout["pages"].as_array().unwrap().len(), 3);
        assert!(layout.to_string().contains("OMITTED"));
        for secret in ["Withheld address", "Wake.", "Dawn", "INT. BOAT"] {
            assert!(!layout.to_string().contains(secret));
        }
        let mut contact = read.clone();
        contact["options"]["contact"] = json!(true);
        assert!(
            db.call("scriptProof", contact)
                .unwrap()
                .to_string()
                .contains("Withheld address")
        );
        for pages in [json!([0]), json!([1, 2]), json!([2])] {
            read["pages"] = pages.clone();
            full["pages"] = pages;
            let file = db.call("scriptProofPdf", read.clone()).unwrap();
            assert_eq!(file, db.call("screenplayPdf", full.clone()).unwrap());
        }
    }
    let mut subset = paged_proof(1, "letter");
    subset["start"] = json!(1);
    subset["options"]["includeTitle"] = json!(false);
    let part = db.call("scriptProof", subset.clone()).unwrap();
    assert_eq!(part["pages"].as_array().unwrap().len(), 1);
    assert!(!part.to_string().contains("\"kind\":\"number\""));
    assert!(part.to_string().contains("EXT. BRIDGE"));
    for pages in [json!([0]), json!([1, 1]), json!([2, 1]), json!([])] {
        subset["pages"] = pages;
        assert!(db.call("scriptProofPdf", subset.clone()).is_err());
    }
    assert!(db.call("scriptProof", subset).is_err());
    for (a, b) in [(0, 0), (1, 3), (2, 1)] {
        let mut query = paged_proof(1, "a4");
        query["start"] = json!(a);
        query["end"] = json!(b);
        assert!(db.call("scriptProof", query).is_err());
    }
}

#[test]
fn screenplay_requests_observe_roles_reservations_and_user_bound_receipts() {
    use plotema_core::{Account, Role};
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":project()}))
        .unwrap();
    db.enable_project_access().unwrap();
    let people = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("other", Role::Editor),
        ("review", Role::Reviewer),
        ("outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, writer, other, review, outside] = &people;
    db.managed_call(admin,&people,"updateProjectAccess",json!({"id":"p","version":0,"owner":"writer",
        "members":[{"username":"other","access":"editor"},{"username":"review","access":"reviewer"}]})).unwrap();
    db.managed_call(
        writer,
        &people,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"a","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let request = json!({"id":"p","revision":1,"requestId":"b9d1c856-ab97-4def-b8f8-07a1e2d72213",
        "rows":[setup_row("b","14",false,true),setup_row("a","13",true,false)],"titlePage":page()});
    for user in [review, outside] {
        for (action, data) in [
            ("scriptSetup", setup_read(1)),
            ("scriptProof", paged_proof(1, "a4")),
            ("scriptProofPdf", paged_proof(1, "letter")),
            ("scriptReadingCopy", reading_request(0, 1, "fdx")),
            ("saveScriptSetup", request.clone()),
        ] {
            assert_eq!(
                db.managed_call(user, &people, action, data)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    assert_eq!(
        db.managed_call(other, &people, "saveScriptSetup", request.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    let clean = db
        .managed_call(other, &people, "scriptSetup", setup_read(1))
        .unwrap();
    assert!(clean["rows"][1].get("productionNumber").is_none());
    assert!(clean.get("titlePage").is_none());
    let saved = db
        .managed_call(writer, &people, "saveScriptSetup", request.clone())
        .unwrap();
    assert_eq!(
        db.managed_call(writer, &people, "saveScriptSetup", request.clone())
            .unwrap(),
        saved
    );
    assert_eq!(
        db.managed_call(other, &people, "saveScriptSetup", request)
            .unwrap_err()
            .code(),
        "conflict"
    );
}

#[test]
fn proof_can_print_a_scene_range_past_the_full_editor_limit() {
    use std::fmt::Write;
    let count = 10_037;
    let mut p = project();
    p["scenes"] = json!([]);
    let mut input = json!({"format":"plotema-script/1","sceneCount":count,"project":p}).to_string();
    for i in 0..count {
        let scene = json!({"id":format!("s{i}"),"title":format!("Stop {i}"),"heading":format!("INT. CAR {i}"),
            "notes":format!("Log {:x} {}",i*7951,"岸辺, teatro, محطة. ".repeat(i%61)),
            "synopsis":"","status":"draft","choices":[],"blocks":[{"kind":"dialogue","id":format!("line{i}"),
                "speaker":"c","text":format!("The next stop is {}. {}",i,"Signal. ".repeat(i%8))}]});
        write!(&mut input, "\n{scene}").unwrap();
    }
    assert!(input.len() > 8 * 1024 * 1024);

    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(std::io::Cursor::new(input)).unwrap();
    let mut setup = setup_read(1);
    let first = db.call("scriptSetup", setup.clone()).unwrap();
    assert_eq!(first["total"], count);
    assert_eq!(first["rows"].as_array().unwrap().len(), 256);
    assert!(!first.to_string().contains("next stop"));
    setup["offset"] = json!(9984);
    let tail = db.call("scriptSetup", setup).unwrap();
    assert_eq!(tail["rows"].as_array().unwrap().len(), 53);
    let mut read = paged_proof(1, "a4");
    read["start"] = json!(count - 2);
    read["end"] = json!(count);
    let proof = db.call("scriptProof", read.clone()).unwrap().to_string();
    assert!(proof.contains("10036") && proof.contains("10037") && proof.contains("INT. CAR 10035"));
    assert!(!proof.contains("INT. CAR 10034"));
    for format in ["fdx", "fountain"] {
        let copy = db
            .call(
                "scriptReadingCopy",
                reading_request(count - 2, count, format),
            )
            .unwrap();
        let text = copy.as_str().unwrap();
        assert!(text.contains("10036") && text.contains("10037"));
        assert!(text.contains("INT. CAR 10035") && text.contains("INT. CAR 10036"));
        assert!(!text.contains("INT. CAR 10034") && !text.contains("Log "));
    }
    let changes: Vec<_> = (0..count)
        .map(|i| {
            setup_row(
                &format!("s{i}"),
                &format!("S{i}"),
                i + 2 == count,
                i + 1 == count,
            )
        })
        .collect();
    db.call(
        "saveScriptSetup",
        json!({"id":"p","revision":1,"rows":changes}),
    )
    .unwrap();
    read["revision"] = json!(2);
    let updated = db.call("scriptProof", read).unwrap().to_string();
    assert!(
        updated.contains("S10035") && updated.contains("S10036") && updated.contains("OMITTED")
    );
    assert!(!updated.contains("INT. CAR 10035"));
}

fn reading_request(start: usize, end: usize, format: &str) -> Value {
    json!({"id":"p","revision":1,"start":start,"end":end,"format":format})
}

#[test]
fn saved_reading_copy_matches_the_clean_full_script_at_the_same_position() {
    for issued in [false, true] {
        let mut p = project();
        p["titlePage"] = page();
        p["scenes"][0]["notes"] = json!("PRIVATE BLOCKING");
        p["scenes"][0]["synopsis"] = json!("PRIVATE SYNOPSIS");
        p["scenes"][0]["choices"][0]["label"] = json!("PRIVATE BRANCH");
        p["scenes"][0]["blocks"][2]["cueExtension"] = json!("(V.O.)");
        p["scenes"][1]["pageBreakBefore"] = json!(true);
        if issued {
            p["scenes"][0]["productionNumber"] = json!("42B");
        }
        let mut db = Store::open(":memory:").unwrap();
        db.call("createPagedScript", json!({"project":p})).unwrap();
        for (start, end) in [(0, 2), (0, 1), (1, 2)] {
            let mut projected = p.clone();
            projected["titlePage"]
                .as_object_mut()
                .unwrap()
                .remove("contact");
            projected["scenes"][0]["choices"] = json!([]);
            projected["scenes"][0]["notes"] = json!("");
            projected["scenes"][0]["synopsis"] = json!("");
            projected["scenes"] = json!(&projected["scenes"].as_array().unwrap()[start..end]);
            for format in ["fdx", "fountain"] {
                let actual = db
                    .call("scriptReadingCopy", reading_request(start, end, format))
                    .unwrap();
                let mut expected = json!({"project":projected,"format":format});
                if !issued {
                    expected["firstSceneNumber"] = json!(start + 1);
                }
                assert_eq!(actual, db.call("export", expected).unwrap());
                let text = actual.as_str().unwrap();
                assert!(!text.contains("PRIVATE") && !text.contains("writer@example.org"));
                assert_eq!(text.contains("Wake."), start == 0);
                assert_eq!(text.contains("EXT. BRIDGE"), end == 2);
            }
        }
    }
}

#[test]
fn active_numbered_headings_cannot_be_mistaken_for_omitted_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["heading"] = json!("  oMiTtEd  ");
    p["scenes"][0]["productionNumber"] = json!("02");
    db.call("createPagedScript", json!({"project":p})).unwrap();
    for format in ["fountain", "fdx"] {
        let request = json!({"project":p,"format":format});
        let err = db.call("export", request).unwrap_err();
        assert_eq!(err.code(), "spOmittedHeading");
        let err = db
            .call("scriptReadingCopy", reading_request(0, 1, format))
            .unwrap_err();
        assert_eq!(err.code(), "spOmittedHeading");
        // A bad heading outside the selected range cannot block the rest.
        let other = db
            .call("scriptReadingCopy", reading_request(1, 2, format))
            .unwrap();
        assert!(other.as_str().unwrap().contains("EXT. BRIDGE"));

        let mut fallback = project();
        fallback["scenes"][0]["heading"] = json!("");
        fallback["scenes"][0]["title"] = json!("Omitted");
        let auto = json!({"project":fallback,"format":format,"firstSceneNumber":1});
        assert_eq!(
            db.call("export", auto).unwrap_err().code(),
            "spOmittedHeading"
        );
        let plain = export(&mut db, &fallback, format);
        let copy = import(&mut db, &plain, format);
        assert_eq!(copy["scenes"][0]["blocks"][0]["text"], "Wake.");
        assert_ne!(copy["scenes"][0]["omitted"], true);

        let mut renamed = p.clone();
        renamed["scenes"][0]["heading"] = json!("INT. OMITTED");
        let output = export(&mut db, &renamed, format);
        let copy = import(&mut db, &output, format);
        assert_eq!(copy["scenes"][0]["productionNumber"], "02");
        assert_eq!(copy["scenes"][0]["blocks"][0]["text"], "Wake.");
    }
}

#[test]
fn legacy_fountain_numbers_only_reserve_omitted_when_read_as_numbers() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["heading"] = json!("Omitted #02# ");
    let request = json!({"project":p,"format":"fountain"});
    assert_eq!(
        db.call("export", request).unwrap_err().code(),
        "spOmittedHeading"
    );
    let fdx = export(&mut db, &p, "fdx");
    assert_eq!(
        import(&mut db, &fdx, "fdx")["scenes"][0]["blocks"][0]["text"],
        "Wake."
    );
    p["scenes"][0]["productionNumber"] = json!("7B");
    for format in ["fountain", "fdx"] {
        let request = json!({"project":p,"format":format});
        assert_eq!(
            db.call("export", request).unwrap_err().code(),
            "spOmittedHeading"
        );
    }
}

#[test]
fn fountain_keeps_the_next_scene_separate_after_an_omission() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["productionNumber"] = json!("01");
    p["scenes"][0]["omitted"] = json!(true);
    p["scenes"][1]["productionNumber"] = json!("02");
    for heading in [".INT. DVŮR", "...Za soumraku"] {
        p["scenes"][1]["heading"] = json!(heading);
        let text = export(&mut db, &p, "fountain");
        let copy = import(&mut db, &text, "fountain");
        assert_eq!(copy["scenes"][0]["omitted"], true);
        assert_eq!(copy["scenes"][0]["blocks"], json!([]));
        assert_eq!(copy["scenes"][1]["heading"], heading);
        assert_eq!(copy["scenes"][1]["productionNumber"], "02");
        assert_eq!(copy["scenes"][1]["blocks"][0]["text"], "CUT TO:");
    }
    // Fountain removes these markers before deciding which scenes to omit.
    for heading in ["Omi[[note]]tted", "Omitted /*comment*/"] {
        p["scenes"][1]["heading"] = json!(heading);
        let request = json!({"project":p,"format":"fountain"});
        assert_eq!(
            db.call("export", request).unwrap_err().code(),
            "spHeadingMarkup"
        );
        let text = export(&mut db, &p, "fdx");
        let copy = import(&mut db, &text, "fdx");
        assert_eq!(copy["scenes"][1]["heading"], heading);
        assert_eq!(copy["scenes"][1]["blocks"][0]["text"], "CUT TO:");
    }
}

#[test]
fn reading_copy_fails_closed_and_withholds_omitted_scene_text() {
    let mut p = project();
    p["scenes"][0]["productionNumber"] = json!("42B");
    p["scenes"][0]["omitted"] = json!(true);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    for format in ["fdx", "fountain"] {
        let value = db
            .call("scriptReadingCopy", reading_request(0, 1, format))
            .unwrap();
        let text = value.as_str().unwrap();
        assert!(text.contains("42B") && text.contains("OMITTED"));
        for fragment in ["Wake.", "Dawn", "INT. BOAT", "Wait.", "EXT. BRIDGE"] {
            assert!(!text.contains(fragment));
        }
    }
    let mut extra = reading_request(0, 1, "fdx");
    extra["contact"] = json!(true);
    for bad in [
        extra,
        reading_request(0, 1, "json"),
        reading_request(1, 1, "fdx"),
        reading_request(0, 3, "fountain"),
        reading_request(2, 1, "fdx"),
    ] {
        assert!(db.call("scriptReadingCopy", bad).is_err());
    }
}

#[test]
fn played_visits_keep_order_and_hide_issued_numbers_in_proofs_and_reading_copies() {
    let mut p = project();
    p["titlePage"] = page();
    p["scenes"][0]["productionNumber"] = json!("42B");
    p["scenes"][1]["productionNumber"] = json!("54C");
    p["scenes"][1]["notes"] = json!("PRIVATE");
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let a = json!({"position":0,"sceneId":"a"});
    let b = json!({"position":1,"sceneId":"b"});
    let route = json!([b, a, b]);
    for format in ["fdx", "fountain"] {
        let mut query = reading_request(0, 3, format);
        query["visits"] = route.clone();
        let copy = db.call("scriptReadingCopy", query).unwrap();
        let text = copy.as_str().unwrap();
        let (first, last) = text.split_once("Wake.").unwrap();
        assert_eq!(first.matches("EXT. BRIDGE").count(), 1);
        assert_eq!(last.matches("EXT. BRIDGE").count(), 1);
        for hidden in ["PRIVATE", "42B", "54C", "writer@example.org", "Stay"] {
            assert!(!text.contains(hidden));
        }
    }
    let mut query = paged_proof(1, "letter");
    query["end"] = json!(3);
    query["visits"] = route;
    let layout = db.call("scriptProof", query.clone()).unwrap().to_string();
    assert_eq!(layout.matches("EXT. BRIDGE").count(), 2);
    for hidden in ["PRIVATE", "42B", "54C", "writer@example.org"] {
        assert!(!layout.contains(hidden));
    }
    assert!(
        db.call("scriptProofPdf", query.clone())
            .unwrap()
            .as_str()
            .unwrap()
            .starts_with("JVBER")
    );
    query["revision"] = json!(0);
    assert_eq!(
        db.call("scriptProof", query).unwrap_err().code(),
        "conflict"
    );

    let options = json!({"headings":true,"action":true,"directions":true,"transitions":true});
    let cues = json!({"id":"p","revision":1,"offset":0,"end":2,"options":options,"visits":[b,a]});
    let summary = db.call("scriptTableRead", cues.clone()).unwrap();
    assert_eq!(summary["rows"][0]["sceneId"], "b");
    assert_eq!(summary["rows"][1]["sceneId"], "a");
    assert!(!summary.to_string().contains("Wake."));
    for (action, mut req) in [
        ("scriptTableRead", cues),
        ("scriptReadingCopy", reading_request(0, 2, "fdx")),
        ("scriptProof", paged_proof(1, "a4")),
    ] {
        for visits in [
            Value::Null,
            json!([]),
            json!([b]),
            json!([a,{"position":0,"sceneId":"b"}]),
            json!([b,{"position":2,"sceneId":"a"}]),
        ] {
            req["visits"] = visits;
            assert!(db.call(action, req.clone()).is_err(), "{action}");
        }
    }
}
