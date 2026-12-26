use plotema_core::Store;
use serde_json::{Value, json};

fn legacy() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Night","characters":[{"id":"actor","name":"Rain","description":"","color":"#fefefe"}],
        "scenes":[{"id":"s","title":"Lake","status":"final","heading":"","synopsis":"","notes":"","choices":[],
            "blocks":[{"id":"first","kind":"dialogue","text":"Look!","speaker":"actor"},
                {"id":"second","kind":"dialogue","text":"There!","speaker":"actor"}]}]})
}

fn project() -> Value {
    let mut doc = legacy();
    doc["lineFields"] = json!([
        {"id":"slate","kind":"text","name":"Slate"},
        {"id":"seconds","kind":"number","name":"Seconds"},
        {"id":"done","kind":"switch","name":"Delivered"},
        {"id":"venue","kind":"list","name":"Studio","options":[
            {"id":"a","name":"East"},{"id":"b","name":"West"},{"id":"c","name":"Remote"}
        ]}
    ]);
    doc
}

fn block(doc: &mut Value) -> &mut Value {
    &mut doc["scenes"][0]["blocks"][0]
}

fn values(doc: &mut Value) -> &mut Value {
    &mut block(doc)["meta"]["values"]
}

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn save(db: &mut Store, doc: &Value) -> Value {
    call(db, "save", json!({"project":doc}))
}

fn invalid(db: &mut Store, doc: &Value) {
    for command in ["validate", "save"] {
        assert_eq!(
            db.call(command, json!({"project":doc})).unwrap_err().code(),
            "invalid",
            "{doc}"
        );
    }
}

fn preview(base: &Value, local: &Value, latest: &Value) -> (Store, Value, Value) {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, base);
    let mut newer = latest.clone();
    newer["revision"] = json!(1);
    assert_eq!(save(&mut db, &newer)["revision"], 2);
    let mut payload = json!({"project":local,"latestRevision":2});
    payload["project"]["revision"] = json!(1);
    let proposal = call(&mut db, "mergePreview", payload.clone());
    (db, payload, proposal)
}

fn apply(base: &Value, local: &Value, latest: &Value, side: &str, expected: Value) -> Value {
    let (mut db, mut request, proposal) = preview(base, local, latest);
    assert!(proposal["problem"].is_null(), "{proposal}");
    assert_eq!(
        proposal["conflicts"].as_array().unwrap().len(),
        1,
        "{proposal}"
    );
    let issue = &proposal["conflicts"][0];
    assert_eq!(issue["path"], expected);
    assert_eq!(issue["editable"], false);
    assert_eq!(
        db.call("mergeApply", request.clone()).unwrap_err().code(),
        "invalid"
    );
    request["resolutions"] = json!([{"id":issue["id"],"side":side}]);
    let resolved = call(&mut db, "mergePreview", request.clone());
    assert_eq!(proposal["conflicts"], resolved["conflicts"]);
    let mut expected = resolved["result"].clone();
    let result = call(&mut db, "mergeApply", request);
    expected["revision"] = result["revision"].clone();
    expected["updatedAt"] = result["updatedAt"].clone();
    assert_eq!(result, expected);
    result
}

#[test]
fn legacy_rows_remain_unchanged_and_json_preserves_typed_cells_even_after_changing_kind() {
    let mut db = Store::open(":memory:").unwrap();
    let old = save(&mut db, &legacy());
    assert!(old.get("lineFields").is_none());
    assert!(old["scenes"][0]["blocks"][0].get("meta").is_none());
    let mut doc = project();
    doc["revision"] = json!(1);
    *values(&mut doc) = json!({"slate":"文字 🌕\tline\nline","done":false,"seconds":0,"venue":"b"});
    let first = save(&mut db, &doc);
    let mut changed = first.clone();
    block(&mut changed)["kind"] = json!("action");
    block(&mut changed)["speaker"] = json!("");
    changed["lineFields"][3]["options"][1]["name"] = json!("Renamed stage");
    changed["lineFields"].as_array_mut().unwrap().reverse();
    let next = save(&mut db, &changed);
    assert_eq!(
        next["scenes"][0]["blocks"][0]["meta"],
        first["scenes"][0]["blocks"][0]["meta"]
    );
    let text = call(&mut db, "export", json!({"project":next,"format":"json"}));
    let imported = call(
        &mut db,
        "import",
        json!({"format":"json","text":text,"title":""}),
    );
    assert_ne!(imported["id"], next["id"]);
    assert_eq!(imported["scenes"], next["scenes"]);
    assert_eq!(imported["lineFields"], next["lineFields"]);
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":3,"fromRevision":2}),
    );
    assert_eq!(restored["lineFields"], first["lineFields"]);
    assert_eq!(restored["scenes"], first["scenes"]);
}

#[test]
fn schema_checks_unicode_lengths_stable_ids_and_case_insensitive_scoped_names() {
    let mut db = Store::open(":memory:").unwrap();
    let mut exact = project();
    exact["lineFields"][0]["name"] = json!("🎬".repeat(64));
    let options = exact["lineFields"][3]["options"].as_array_mut().unwrap();
    options[0]["name"] = json!("🎬".repeat(64));
    options
        .extend((3..64).map(|i| json!({"id":format!("option-{i}"),"name":format!("Option {i}")})));
    exact["lineFields"].as_array_mut().unwrap().extend(
        (4..32)
            .map(|i| json!({"id":format!("field-{i}"),"name":format!("Field {i}"),"kind":"text"})),
    );
    *values(&mut exact) = json!({"slate":"🌕".repeat(4096),"seconds":-1_000_000_000,"venue":"option-63","done":false});
    call(&mut db, "validate", json!({"project":exact}));
    values(&mut exact)["seconds"] = json!(1_000_000_000);
    values(&mut exact)["slate"] = json!("");
    call(&mut db, "validate", json!({"project":exact}));
    let mut excess = exact.clone();
    excess["lineFields"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"extra","name":"Extra","kind":"number"}));
    invalid(&mut db, &excess);
    exact["lineFields"][3]["options"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"extra","name":"Extra"}));
    invalid(&mut db, &exact);
    for (path, bad) in [
        ("/lineFields/0/name", json!("🎬".repeat(65))),
        ("/lineFields/0/name", json!("  seConDS ")),
        ("/lineFields/0/name", json!(" ")),
        ("/lineFields/0/name", json!("Invalid\nlabel")),
        ("/lineFields/0/id", json!("seconds")),
        ("/lineFields/0/id", json!("../x")),
        ("/lineFields/2/kind", json!("paragraph")),
        ("/lineFields/3/options", json!([{"id":"a","name":"A"}])),
        ("/lineFields/3/options/1/name", json!("🌕".repeat(65))),
        ("/lineFields/3/options/1/name", json!(" east ")),
        ("/lineFields/3/options/1/id", json!("a")),
        ("/lineFields/3/options/1/id", json!("")),
    ] {
        let mut bad_doc = project();
        *bad_doc.pointer_mut(path).unwrap() = bad;
        invalid(&mut db, &bad_doc);
    }
    let mut doc = project();
    doc["lineFields"][0]["options"] = json!([]);
    invalid(&mut db, &doc);
    let mut doc = project();
    doc["lineFields"][3]
        .as_object_mut()
        .unwrap()
        .remove("options");
    invalid(&mut db, &doc);
    assert_eq!(call(&mut db, "list", json!({})), json!([]));
}

#[test]
fn invalid_or_stale_cells_cannot_be_saved_or_imported() {
    let mut db = Store::open(":memory:").unwrap();
    for (id, value) in [
        ("other", json!("Unknown")),
        ("slate", json!("🌕".repeat(4097))),
        ("slate", json!("invalid\u{0000}")),
        ("slate", json!(true)),
        ("slate", json!({})),
        ("slate", json!(null)),
        ("seconds", json!(1.5)),
        ("seconds", json!(-1_000_000_001)),
        ("seconds", json!(1_000_000_001)),
        ("seconds", json!("5")),
        ("seconds", json!(false)),
        ("done", json!(1)),
        ("done", json!("false")),
        ("venue", json!("East")),
        ("venue", json!("missing")),
        ("venue", json!([])),
    ] {
        let mut bad = project();
        values(&mut bad)[id] = value;
        invalid(&mut db, &bad);
        assert_eq!(
            db.call(
                "import",
                json!({"format":"json","text":bad.to_string(),"title":"Import"})
            )
            .unwrap_err()
            .code(),
            "invalid"
        );
    }
    let mut old = legacy();
    values(&mut old)["slate"] = json!("A");
    invalid(&mut db, &old);
}

#[test]
fn only_actual_cell_changes_create_production_events_and_text_restoration_keeps_them() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = save(&mut db, &project());
    values(&mut doc)["venue"] = json!("a");
    doc = save(&mut db, &doc);
    doc["lineFields"][3]["options"][0]["name"] = json!("Stage A");
    doc = save(&mut db, &doc);
    values(&mut doc)["seconds"] = json!(0);
    values(&mut doc)["done"] = json!(false);
    doc = save(&mut db, &doc);
    block(&mut doc)["text"] = json!("Rewrite");
    doc = save(&mut db, &doc);
    let restored = call(
        &mut db,
        "restoreText",
        json!({"id":"p","lineId":"first","revision":5,"fromRevision":1}),
    );
    assert_eq!(
        restored["scenes"][0]["blocks"][0]["meta"]["values"],
        *values(&mut doc)
    );
    let history = call(
        &mut db,
        "lineHistory",
        json!({"id":"p","lineId":"first","revision":6}),
    );
    let rows = history["entries"].as_array().unwrap();
    assert_eq!(
        rows.iter()
            .map(|r| r["revision"].as_i64().unwrap())
            .collect::<Vec<_>>(),
        [6, 5, 4, 2, 1]
    );
    for row in &rows[2..4] {
        assert_eq!(row["changes"], json!(["production"]));
    }
    let unaffected = call(
        &mut db,
        "lineHistory",
        json!({"id":"p","lineId":"second","revision":6}),
    );
    assert_eq!(unaffected["entries"].as_array().unwrap().len(), 1);
}

#[test]
fn independent_columns_merge_on_one_line_including_after_clearing_last_metadata() {
    let mut a = project();
    let mut b = project();
    values(&mut a)["slate"] = json!("A");
    values(&mut b)["seconds"] = json!(75);
    let (mut db, req, p) = preview(&project(), &a, &b);
    assert_eq!(p["conflicts"], json!([]));
    let mut merged = call(&mut db, "mergeApply", req);
    assert_eq!(*values(&mut merged), json!({"slate":"A","seconds":75}));
    let mut edit = a.clone();
    values(&mut edit)["done"] = json!(false);
    block(&mut edit)["meta"]["assignee"] = json!("Director");
    let (mut db, req, p) = preview(&a, &project(), &edit);
    assert_eq!(p["conflicts"], json!([]));
    let mut merged = call(&mut db, "mergeApply", req);
    assert_eq!(*values(&mut merged), json!({"done":false}));
    assert_eq!(block(&mut merged)["meta"]["assignee"], "Director");
}

#[test]
fn custom_text_resolution_is_limited_to_text_cells() {
    let mut local = project();
    let mut latest = project();
    *values(&mut local) = json!({"slate":"A","venue":"a"});
    *values(&mut latest) = json!({"slate":"B","venue":"b"});
    let (mut db, mut req, p) = preview(&project(), &local, &latest);
    let issues = p["conflicts"].as_array().unwrap();
    assert_eq!(issues.len(), 2);
    assert_eq!(
        issues[0]["path"],
        json!(["scenes", "s", "blocks", "first", "meta", "values", "slate"])
    );
    assert_eq!(issues[0]["editable"], true);
    assert_eq!(issues[1]["editable"], false);
    req["resolutions"] = json!([{"id":issues[0]["id"],"side":"custom","text":"Mix"},
        {"id":issues[1]["id"],"side":"custom","text":"c"}]);
    assert_eq!(
        db.call("mergeApply", req.clone()).unwrap_err().code(),
        "invalid"
    );
    req["resolutions"][1] = json!({"id":issues[1]["id"],"side":"latest"});
    let mut merged = call(&mut db, "mergeApply", req);
    assert_eq!(*values(&mut merged), json!({"slate":"Mix","venue":"b"}));
}

#[test]
fn deleted_option_versus_fresh_use_resolves_one_dependency_in_both_directions() {
    let mut deleted = project();
    let mut edited = project();
    deleted["lineFields"][3]["options"]
        .as_array_mut()
        .unwrap()
        .remove(1);
    deleted["lineFields"][3]["options"][0]["name"] = json!("Renamed East");
    values(&mut deleted)["slate"] = json!("Take 1");
    values(&mut edited)["venue"] = json!("b");
    values(&mut edited)["done"] = json!(true);
    edited["scenes"][0]["blocks"][1]["meta"] = json!({"values":{"venue":"c"}});
    block(&mut edited)["text"] = json!("A rewritten line");
    for (a, b, keep, remove) in [
        (&deleted, &edited, "latest", "local"),
        (&edited, &deleted, "local", "latest"),
    ] {
        for choice in [keep, remove] {
            let mut merged = apply(
                &project(),
                a,
                b,
                choice,
                json!(["lineFields", "venue", "$values"]),
            );
            let opts = merged["lineFields"][3]["options"].as_array().unwrap();
            assert_eq!(opts[0]["name"], "Renamed East");
            assert_eq!(opts.iter().any(|o| o["id"] == "b"), choice == keep);
            assert_eq!(values(&mut merged).get("venue").is_some(), choice == keep);
            assert_eq!(values(&mut merged)["done"], true);
            assert_eq!(values(&mut merged)["slate"], "Take 1");
            assert_eq!(block(&mut merged)["text"], "A rewritten line");
            assert_eq!(
                merged["scenes"][0]["blocks"][1]["meta"]["values"]["venue"],
                "c"
            );
        }
    }
}

#[test]
fn deleted_column_conflicts_with_use_even_on_new_line_and_keeps_that_lines_words() {
    let mut deleted = project();
    deleted["lineFields"].as_array_mut().unwrap().remove(2);
    let mut edited = project();
    edited["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({
        "id":"new","kind":"action","speaker":"","text":"Clouds",
        "meta":{"tags":"Night","values":{"done":true,"slate":"C"}}}));
    for side in ["latest", "local"] {
        let result = apply(
            &project(),
            &deleted,
            &edited,
            side,
            json!(["lineFields", "done", "$values"]),
        );
        let b = &result["scenes"][0]["blocks"][2];
        assert_eq!(b["text"], "Clouds");
        assert_eq!(b["meta"]["tags"], "Night");
        assert_eq!(b["meta"]["values"]["slate"], "C");
        assert_eq!(b["meta"]["values"].get("done").is_some(), side == "latest");
    }
}

#[test]
fn renamed_field_or_option_follows_its_ids_without_a_cell_rewrite() {
    let mut renamed = project();
    renamed["lineFields"][3]["options"][2]["name"] = json!("Virtual");
    renamed["lineFields"][3]["name"] = json!("Place");
    let mut edited = project();
    values(&mut edited)["venue"] = json!("c");
    let (mut db, req, p) = preview(&project(), &renamed, &edited);
    assert_eq!(p["conflicts"], json!([]));
    let mut result = call(&mut db, "mergeApply", req);
    assert_eq!(result["lineFields"][3], renamed["lineFields"][3]);
    assert_eq!(values(&mut result)["venue"], "c");
    let mut removed = edited.clone();
    block(&mut removed).as_object_mut().unwrap().remove("meta");
    removed["lineFields"][3]["options"]
        .as_array_mut()
        .unwrap()
        .pop();
    values(&mut renamed)["venue"] = json!("c");
    let mut retained = apply(
        &edited,
        &removed,
        &renamed,
        "latest",
        json!(["lineFields", "venue", "$values"]),
    );
    assert_eq!(values(&mut retained)["venue"], "c");
    assert_eq!(retained["lineFields"][3], renamed["lineFields"][3]);
}

#[test]
fn changing_type_and_concurrent_edit_choose_a_coherent_column_and_values() {
    let mut base = project();
    values(&mut base)["seconds"] = json!(10);
    let mut retyped = base.clone();
    retyped["lineFields"][1]["kind"] = json!("text");
    values(&mut retyped)["seconds"] = json!("Ten");
    let mut edited = base.clone();
    edited["lineFields"][1]["name"] = json!("Length");
    values(&mut edited)["seconds"] = json!(15);
    values(&mut edited)["done"] = json!(true);
    for (side, kind, word) in [
        ("latest", "number", json!(15)),
        ("local", "text", json!("Ten")),
    ] {
        let mut result = apply(
            &base,
            &retyped,
            &edited,
            side,
            json!(["lineFields", "seconds", "$values"]),
        );
        assert_eq!(result["lineFields"][1]["name"], "Length");
        assert_eq!(result["lineFields"][1]["kind"], kind);
        assert_eq!(values(&mut result)["seconds"], word);
        assert_eq!(values(&mut result)["done"], true);
    }
}

#[test]
fn competing_new_columns_with_same_id_select_matching_values() {
    let mut local = legacy();
    let mut latest = legacy();
    local["lineFields"] = json!([{"id":"f","kind":"switch","name":"Ready"}]);
    latest["lineFields"] = json!([{"id":"f","kind":"number","name":"Length"}]);
    values(&mut local)["f"] = json!(true);
    values(&mut latest)["f"] = json!(99);
    for (side, expected) in [("local", &local), ("latest", &latest)] {
        let mut result = apply(&legacy(), &local, &latest, side, json!(["lineFields", "f"]));
        assert_eq!(result["lineFields"], expected["lineFields"]);
        assert_eq!(
            *values(&mut result),
            expected["scenes"][0]["blocks"][0]["meta"]["values"]
        );
    }
}

#[test]
fn conflicting_names_in_distinct_fields_fail_without_a_history_bump() {
    let mut local = project();
    let mut latest = project();
    local["lineFields"][0]["name"] = json!("Sound");
    latest["lineFields"][1]["name"] = json!("sound");
    let (mut db, req, p) = preview(&project(), &local, &latest);
    assert!(p["result"].is_null());
    assert_eq!(p["problem"], "Duplicate production label");
    assert_eq!(db.call("mergeApply", req).unwrap_err().code(), "invalid");
    assert_eq!(call(&mut db, "get", json!({"id":"p"}))["revision"], 2);
}

#[test]
fn same_id_added_for_different_options_cannot_silently_change_the_meaning_of_used_cells() {
    let mut local = project();
    let mut latest = project();
    local["lineFields"][3]["options"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"new","name":"South"}));
    latest["lineFields"][3]["options"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"new","name":"North"}));
    values(&mut local)["venue"] = json!("new");
    latest["scenes"][0]["blocks"][1]["meta"] = json!({"values":{"venue":"new"}});
    for side in ["local", "latest"] {
        let combined = apply(
            &project(),
            &local,
            &latest,
            side,
            json!(["lineFields", "venue", "$values"]),
        );
        assert_eq!(
            combined["lineFields"][3]["options"][3]["name"],
            if side == "local" { "South" } else { "North" }
        );
        let lines = &combined["scenes"][0]["blocks"];
        assert_eq!(
            lines[0]["meta"]["values"]["venue"] == "new",
            side == "local"
        );
        assert_eq!(
            lines[1]["meta"]["values"]["venue"] == "new",
            side == "latest"
        );
    }
}

#[test]
fn restoring_an_option_reordered_by_the_other_writer_restores_its_original_usage() {
    let mut base = project();
    values(&mut base)["venue"] = json!("a");
    let mut deleted = project();
    deleted["lineFields"][3]["options"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    let mut reordered = base.clone();
    reordered["lineFields"][3]["options"]
        .as_array_mut()
        .unwrap()
        .rotate_left(1);
    let mut merged = apply(
        &base,
        &deleted,
        &reordered,
        "latest",
        json!(["lineFields", "venue", "$values"]),
    );
    assert_eq!(
        merged["lineFields"][3]["options"],
        reordered["lineFields"][3]["options"]
    );
    assert_eq!(values(&mut merged)["venue"], "a");
}

fn production_request(revision: i64) -> Value {
    json!({"id":"p","revision":revision,"omitted":true,"production":{
        "collation":"en-US","onLabel":"On","offLabel":"Off",
        "settings":{"query":"","locale":"","speaker":"","voice":"","status":"",
            "columns":[{"id":"id","width":120,"pinned":true},{"id":"field/venue","width":220,"pinned":false}],
            "groups":[],"sorts":[{"column":"field/seconds","direction":"descending"}]}}})
}

#[test]
fn shared_dialogue_view_keeps_global_order_and_typed_reports_after_growth() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut lines = vec![];
    for i in 1..=94 {
        let mut scene = p["scenes"][0].clone();
        scene["id"] = json!(format!("sc{i}"));
        scene["title"] = json!(format!("Pier {i}"));
        scene["notes"] = json!("Private director notes");
        let text = format!("Shot {i} 海");
        let b = json!({"id":format!("line{i}"),"kind":"dialogue","text":text,"speaker":"actor",
            "meta":{"values":{"seconds":i,"venue":if i%2==0 {"a"} else {"b"},"done":i%3==0,
                "slate":format!("Slate {i}")}}});
        scene["blocks"] = json!([b]);
        lines.push(scene);
    }
    p["scenes"] = json!(lines);
    let p = save(&mut db, &p);
    let mut req = production_request(2);
    req["production"]["settings"]["groups"] = json!([
       {"rules":[{"column":"field/seconds","op":"gte","value":"5"},{"column":"speaker","op":"is","value":"actor"}]},
       {"rules":[{"column":"scene","op":"is","value":"sc2"}]}
    ]);
    let saved = call(
        &mut db,
        "viewSave",
        json!({"id":"p","viewId":"stages","version":0,"shared":true,
        "name":"Recording stages","settings":req["production"]["settings"]}),
    );
    let full = call(
        &mut db,
        "lineReport",
        json!({"project":p,"lineIds":["line94","line12","line2"],
        "columns":["id","field/seconds","field/venue","field/done","text"]}),
    );
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":p}),
    );
    assert_eq!(call(&mut db, "viewList", json!({"id":"p"})), json!([saved]));
    let cat = call(
        &mut db,
        "scriptDialogue",
        json!({"id":"p","revision":2,"omitted":true,"catalog":true}),
    );
    assert_eq!(cat["scenes"].as_array().unwrap().len(), 94);
    assert_eq!(cat["characters"], json!([{"id":"actor","name":"Rain"}]));
    assert_eq!(cat["lineFields"], p["lineFields"]);
    assert!(!cat.to_string().contains("Private director notes"));
    let first = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(first["total"], 91);
    assert_eq!(first["rows"][0]["id"], "line94");
    assert_eq!(first["rows"][0]["values"]["done"], false);
    assert_eq!(first["nextEditable"], "line54");
    req["offset"] = json!(40);
    let next = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(next["previousEditable"], "line55");
    assert_eq!(next["rows"][0]["id"], "line54");
    req["offset"] = json!(0);
    req["resume"] =
        json!({"anchor":"line2","lineIds":["line94","line1","line2"],"includePage":true});
    let last = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(last["offset"], 80);
    assert_eq!(last["unavailable"], json!(["line1"]));
    assert_eq!(last["page"]["rows"][10]["id"], "line2");
    req.as_object_mut().unwrap().remove("resume");
    req["pasteScope"] = json!(["line2", "line12", "line94"]);
    let selected = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(selected["lineIds"], json!(["line94", "line12", "line2"]));
    req.as_object_mut().unwrap().remove("pasteScope");
    req["csv"] = json!({"bytes":0,"maxRows":2,"lineIds":["line2","line12","line94"],
        "columns":["id","field/seconds","field/venue","field/done","text"]});
    let a = call(&mut db, "scriptDialogue", req.clone());
    req["offset"] = json!(2);
    req["csv"]["bytes"] = a["bytes"].clone();
    let b = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(
        full,
        format!(
            "{}{}",
            a["text"].as_str().unwrap(),
            b["text"].as_str().unwrap()
        )
    );
    req["csv"]["columns"] = json!(["id", "id"]);
    assert_eq!(
        db.call("scriptDialogue", req).unwrap_err().code(),
        "invalid"
    );
    let mut req = production_request(2);
    req["production"]["settings"]["sorts"] =
        json!([{"column":"field/slate","direction":"ascending"}]);
    req["idsOnly"] = json!(true);
    let sorted = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(sorted["lineIds"][1], "line2");
    assert_eq!(sorted["lineIds"][9], "line10");
    req["query"] = json!("West");
    req["production"]["settings"]["query"] = json!("West");
    let list = call(&mut db, "scriptDialogue", req);
    assert_eq!(list["total"], 47);
    assert_eq!(list["lineIds"][1], "line3");
}

#[test]
fn production_filters_check_option_identity_empty_values_and_checkpoint_changes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    block(&mut p)["meta"] = json!({"translations":{"pt-BR":{"text":"Olhe.","status":"review"}},"values":{"seconds":0,"done":false,"venue":"a"}});
    let mut p = save(&mut db, &p);
    p["scenes"][0]["blocks"].as_array_mut().unwrap().insert(
        0,
        json!({"id":"new","kind":"action","speaker":"","text":"Cables move."}),
    );
    p["scenes"][0]["blocks"][2]["meta"] = json!({"assignee":"Taylor"});
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":p}),
    );
    let mut req = production_request(2);
    req["production"]["settings"]["since"] = json!(1);
    let delta = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(delta["total"], 1);
    assert_eq!(delta["rows"][0]["id"], "second");
    req["production"]["settings"]["since"] = json!(2);
    assert_eq!(call(&mut db, "scriptDialogue", req.clone())["total"], 0);
    req["production"]["settings"]
        .as_object_mut()
        .unwrap()
        .remove("since");
    req["production"]["settings"]["groups"] = json!([{"rules":[
        {"column":"field/seconds","op":"is","value":"0"},{"column":"field/done","op":"is","value":"false"},
        {"column":"field/venue","op":"is","value":"a"}]}]);
    req["production"]["settings"]["locale"] = json!("pt-br");
    req["production"]["settings"]["status"] = json!("review");
    req["lineFilter"] = json!({"locale":"pt-br"});
    let one = call(&mut db, "scriptDialogue", req.clone());
    assert_eq!(one["total"], 1);
    assert_eq!(one["rows"][0]["translation"], "Olhe.");
    for rule in [
        json!({"column":"field/gone","op":"is","value":"x"}),
        json!({"column":"field/venue","op":"is","value":"East"}),
        json!({"column":"field/done","op":"gt","value":"1"}),
        json!({"column":"field/seconds","op":"gte","value":"NaN"}),
        json!({"column":"scene","op":"is","value":"removed"}),
    ] {
        let mut bad = req.clone();
        bad["production"]["settings"]["groups"][0]["rules"] = json!([rule]);
        assert_eq!(
            db.call("scriptDialogue", bad).unwrap_err().code(),
            "invalid"
        );
    }
    req["production"]["settings"]["status"] = json!("missing");
    req["production"]["settings"]["groups"] =
        json!([{"rules":[{"column":"field/seconds","op":"empty","value":""}]}]);
    assert_eq!(
        call(&mut db, "scriptDialogue", req.clone())["rows"][0]["id"],
        "second"
    );
    req["revision"] = json!(1);
    assert_eq!(
        db.call("scriptDialogue", req).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn production_order_and_resume_span_id_batches_with_variable_dialogue() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"] = json!([]);
    let count = 1041_usize;
    let mut stream =
        json!({"format":"plotema-script/1","sceneCount":count,"project":p}).to_string();
    let mut order = Vec::new();
    for scene in 0..count {
        let blocks: Vec<_> = (0..100)
            .map(|index| {
                let n = 100 * scene + index;
                let seconds = (n * 97 + scene * 13) % 409;
                let studio = if n % 3 == 0 { "a" } else { "b" };
                // The first key repeats across scenes. Equal pairs must
                // retain manuscript order even at an ID batch boundary.
                if seconds > 12 {
                    order.push((std::cmp::Reverse(seconds), studio, n));
                }
                let mut seed = n as u64 + 73;
                let mut text = format!("Cue {n}: ");
                let words = if n % 991 == 0 {
                    2048
                } else {
                    1 + (n * 73 + scene) % 45
                };
                for _ in 0..words {
                    seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1);
                    text.push_str(
                        [
                            "quay ",
                            "雪",
                            "جسر ",
                            "e\u{301}cho ",
                            "🎧 ",
                            "‘No.’ ",
                            "¿sí? ",
                            "— ",
                        ][(seed >> 61) as usize],
                    );
                }
                json!({"id":format!("cue{n}"),"kind":"dialogue","text":text,"speaker":"actor",
                  "meta":{"values":{"seconds":seconds,"venue":studio}}})
            })
            .collect();
        stream.push('\n');
        stream.push_str(
            &json!({"id":format!("room{scene}"),"title":format!("Stage {scene}"),
            "status":"draft","heading":"","synopsis":"","notes":"","choices":[],"blocks":blocks})
            .to_string(),
        );
    }
    // Compare a live draft against a cue beyond the full editor's line limit.
    let mut last: Value = serde_json::from_str(stream.lines().next_back().unwrap()).unwrap();
    db.import_paged(std::io::Cursor::new(stream)).unwrap();
    last["blocks"][99]["text"] = json!("Rewritten at the microphone");
    let draft = json!({"id":"p","revision":1,"scenes":[last]});
    assert_eq!(
        call(&mut db, "dialogueCheckpoint", draft),
        json!([["cue104099"]])
    );
    order.sort_unstable();
    assert!(order.len() > 100_000);
    let catalog = call(
        &mut db,
        "scriptDialogue",
        json!({"id":"p","revision":1,"omitted":true,"catalog":true,"offset":640}),
    );
    assert_eq!(catalog["total"], count);
    assert_eq!(catalog["scenes"].as_array().unwrap().len(), count - 640);
    assert_eq!(catalog["scenes"][0]["id"], "room640");
    assert!(catalog.get("characters").is_none());
    let mut req = production_request(1);
    req["production"]["settings"]["groups"] =
        json!([{"rules":[{"column":"field/seconds","op":"gt","value":"12"}]}]);
    req["production"]["settings"]["sorts"]
        .as_array_mut()
        .unwrap()
        .push(json!({"column":"field/venue","direction":"ascending"}));
    req["idsOnly"] = json!(true);
    for (i, part) in order.chunks(32_000).enumerate() {
        req["offset"] = json!(i * 32_000);
        let batch = call(&mut db, "scriptDialogue", req.clone());
        assert_eq!(batch["total"], order.len());
        let ids = batch["lineIds"].as_array().unwrap();
        assert_eq!(ids.len(), part.len());
        for (id, (_, _, n)) in ids.iter().zip(part) {
            assert_eq!(id, &format!("cue{n}"));
        }
    }
    req.as_object_mut().unwrap().remove("idsOnly");
    let at = order.len() - 61;
    let anchor = format!("cue{}", order[at].2);
    req["resume"] = json!({"anchor":anchor,"lineIds":[anchor,"cue0"],"includePage":true});
    let result = call(&mut db, "scriptDialogue", req);
    assert_eq!(result["unavailable"], json!(["cue0"]));
    assert_eq!(result["offset"], at / 40 * 40);
    assert_eq!(result["page"]["rows"][at % 40]["id"], anchor);
}

fn field_book() -> Value {
    let mut p = project();
    values(&mut p).clone_from(&json!({"done":false,"seconds":0,"venue":"a","slate":""}));
    p["scenes"][0]["blocks"][1]["meta"] = json!({"values":{"done":true},"tags":"Keep"});
    let mut other = p["scenes"][0].clone();
    other["id"] = json!("remote");
    other["blocks"] = json!([
        {"id":"third","kind":"dialogue","text":"","speaker":"actor","meta":{"values":{"venue":"b"}}},
        {"id":"detail","kind":"action","text":"Crossing","speaker":"","meta":{"values":{"venue":"c","slate":"Private note"}}}
    ]);
    p["scenes"].as_array_mut().unwrap().push(other);
    p
}

#[test]
fn paged_columns_protect_used_options_in_every_paragraph_and_replay_once() {
    let mut p = field_book();
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["productionNumber"] = json!("2B");
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "createPagedScript", json!({"project":p}));
    let read = json!({"id":"p","revision":1});
    let snapshot = call(&mut db, "scriptLineFields", read.clone());
    assert_eq!(snapshot["total"], 4);
    assert_eq!(
        snapshot["counts"]["venue"]["options"],
        json!({"a":1,"b":1,"c":1})
    );
    assert!(!snapshot.to_string().contains("Private note"));
    assert!(snapshot["counts"]["seconds"].get("value").is_none());
    let mut req = json!({"id":"p","revision":1,"fields":p["lineFields"],"requestId":"3f6b14b4-feb9-4eba-b1fb-5fb20d261654"});
    let mut bad = req.clone();
    bad["fields"][3]["options"].as_array_mut().unwrap().pop();
    assert_eq!(
        db.call("saveScriptLineFields", bad).unwrap_err().code(),
        "invalid"
    );
    for replacement in [
        json!({"id":"venue","kind":"text","name":"Stage"}),
        json!({"id":"new","kind":"text","name":"Stage"}),
        json!({"id":"new","kind":"number","name":"Delivered"}),
    ] {
        let mut bad = req.clone();
        bad["fields"][3] = replacement;
        assert_eq!(
            db.call("saveScriptLineFields", bad).unwrap_err().code(),
            "invalid"
        );
    }
    let omitted = json!({"id":"p","revision":1,"lineIds":["third","first"],"change":{"values":{"done":true}}});
    assert_eq!(
        call(&mut db, "previewScriptDialogue", omitted.clone())["omitted"],
        1
    );
    assert_eq!(
        db.call("applyScriptDialogue", omitted).unwrap_err().code(),
        "invalid"
    );
    req["fields"][3]["name"] = json!("  Location  ");
    req["fields"][3]["options"][2]["name"] = json!("New hall");
    req["fields"].as_array_mut().unwrap().reverse();
    req["fields"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"cost","kind":"number","name":"Cost"}));
    let saved = call(&mut db, "saveScriptLineFields", req.clone());
    assert_eq!(saved["revision"], 2);
    assert_eq!(saved, call(&mut db, "saveScriptLineFields", req.clone()));
    assert_eq!(
        db.call("scriptLineFields", read).unwrap_err().code(),
        "conflict"
    );
    let mut stale = req.clone();
    stale.as_object_mut().unwrap().remove("requestId");
    assert_eq!(
        db.call("saveScriptLineFields", stale).unwrap_err().code(),
        "conflict"
    );
    let full = call(&mut db, "compactScript", json!({"id":"p","revision":2}));
    req["fields"][0]["name"] = json!("Location");
    assert_eq!(full["lineFields"], req["fields"]);
    assert_eq!(full["scenes"], p["scenes"]);
}

#[test]
fn dialogue_approval_points_to_the_first_selected_placeholder_mismatch_in_script_order() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = legacy();
    let line = |id: &str, text: &str| {
        json!({
            "id":id,"kind":"dialogue","text":"Hello {name}","speaker":"actor",
            "meta":{"translations":{"pt-BR":{"text":text,"status":"review"}}}
        })
    };
    let bad = |id| line(id, "Private translation");
    let mut cut = p["scenes"][0].clone();
    cut["id"] = json!("cut");
    cut["omitted"] = json!(true);
    cut["productionNumber"] = json!("1A");
    cut["blocks"] = json!([bad("omitted")]);
    let mut first = p["scenes"][0].clone();
    first["blocks"] = json!([
        bad("unselected"),
        line("ok", "Olá {name}"),
        bad("z"),
        bad("a")
    ]);
    let mut last = p["scenes"][0].clone();
    last["id"] = json!("last");
    last["blocks"] = json!([bad("later")]);
    p["scenes"] = json!([cut, first, last]);
    call(&mut db, "createPagedScript", json!({"project":p}));
    let mut req = json!({"id":"p","revision":1,"lineIds":["later","a","omitted","ok","z"],
        "change":{"translation":{"locale":"PT-br","status":"final"}}});
    let preview = call(&mut db, "previewScriptDialogue", req.clone());
    assert_eq!(
        preview,
        json!({"selected":5,"changed":1,"scenes":1,"omitted":1,
        "empty":0,"missing":0,"approved":0,"placeholders":3,"limited":false,
        "firstPlaceholderId":"z"})
    );
    req["lineIds"] = json!(["later", "ok"]);
    assert_eq!(
        db.call("applyScriptDialogue", req.clone())
            .unwrap_err()
            .code(),
        "invalid"
    );
    let mut review = req.clone();
    review["change"]["translation"]["status"] = json!("draft");
    let preview = call(&mut db, "previewScriptDialogue", review);
    assert_eq!(preview["placeholders"], 0);
    assert!(preview.get("firstPlaceholderId").is_none());
    req["lineIds"] = json!(["ok"]);
    let preview = call(&mut db, "previewScriptDialogue", req);
    assert_eq!(preview["changed"], 1);
    assert!(preview.get("firstPlaceholderId").is_none());
}

#[test]
fn paged_typed_changes_are_atomic_and_distinguish_zero_false_empty_and_clear() {
    let mut p = field_book();
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "createPagedScript", json!({"project":p}));
    let read = json!({"id":"p","revision":1,"lineIds":["third","first"]});
    let summary = call(&mut db, "scriptLineFields", read.clone());
    assert_eq!(summary["total"], 2);
    assert_eq!(summary["counts"]["venue"]["mixed"], true);
    assert!(summary["counts"]["venue"].get("value").is_none());
    assert_eq!(summary["counts"]["seconds"]["filled"], 1);
    let one = call(
        &mut db,
        "scriptLineFields",
        json!({"id":"p","revision":1,"lineIds":["first"]}),
    );
    for (key, value) in [
        ("done", json!(false)),
        ("slate", json!("")),
        ("seconds", json!(0)),
    ] {
        assert_eq!(one["counts"][key]["value"], value);
        assert_eq!(one["counts"][key]["mixed"], false);
    }
    for ids in [
        json!([]),
        json!(["missing"]),
        json!(["detail"]),
        json!(["first", "first"]),
    ] {
        let mut bad = read.clone();
        bad["lineIds"] = ids;
        assert_eq!(
            db.call("scriptLineFields", bad).unwrap_err().code(),
            "invalid"
        );
    }
    for invalid in [
        json!({}),
        json!({"unknown":null}),
        json!({"venue":"East"}),
        json!({"seconds":"42"}),
        json!({"done":0}),
        json!({"done":false,"seconds":1.5}),
        json!({"slate":"x".repeat(4097)}),
    ] {
        let mut bad = read.clone();
        bad["change"] = json!({"values":invalid});
        for action in ["previewScriptDialogue", "applyScriptDialogue"] {
            assert_eq!(db.call(action, bad.clone()).unwrap_err().code(), "invalid");
        }
    }
    let mut req = read;
    req["change"] = json!({"values":{"venue":"c","done":false,"seconds":null,"slate":""}});
    let preview = call(&mut db, "previewScriptDialogue", req.clone());
    assert_eq!(preview["scenes"], 2);
    assert_eq!(preview["changed"], 2);
    assert_eq!(preview["empty"], 0);
    let receipt = call(&mut db, "applyScriptDialogue", req.clone());
    assert_eq!(receipt["revision"], 2);
    assert_eq!(
        db.call("applyScriptDialogue", req.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    req["revision"] = json!(2);
    assert_eq!(call(&mut db, "applyScriptDialogue", req), receipt);
    let full = call(&mut db, "compactScript", json!({"id":"p","revision":2}));
    for i in [0, 1] {
        p["scenes"][i]["blocks"][0]["meta"]["values"] =
            json!({"venue":"c","done":false,"slate":""});
    }
    assert_eq!(full["scenes"], p["scenes"]);
}

#[test]
fn production_fields_recheck_roles_and_reservations_before_publication() {
    use plotema_core::{Account, Role};
    let people = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run = |who: usize, action: &str, body: Value| {
        db.managed_call(&people[who], &people, action, body)
    };
    let p = field_book();
    run(0, "createPagedScript", json!({"project":p})).unwrap();
    let grant = |version, access: &str| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    run(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    let read = json!({"id":"p","revision":1,"lineIds":["first","third"]});
    let edit = json!({"change":{"values":{"seconds":14}},"id":"p","revision":1,"lineIds":["first","third"]});
    run(1, "scriptLineFields", read.clone()).unwrap();
    assert_eq!(
        run(1, "previewScriptDialogue", edit.clone()).unwrap()["changed"],
        2
    );
    run(
        0,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"remote","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    assert_eq!(
        run(1, "applyScriptDialogue", edit.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    run(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, body) in [
        ("scriptLineFields", read),
        (
            "saveScriptLineFields",
            json!({"id":"p","revision":1,"fields":p["lineFields"]}),
        ),
        ("previewScriptDialogue", edit.clone()),
        ("applyScriptDialogue", edit),
    ] {
        assert_eq!(run(1, action, body).unwrap_err().code(), "forbidden");
    }
    let one = run(
        0,
        "scriptLineFields",
        json!({"id":"p","revision":1,"lineIds":["first"]}),
    )
    .unwrap();
    assert_eq!(one["counts"]["seconds"]["value"], 0);
}

#[test]
fn clearing_the_last_paged_field_matches_full_and_frees_the_column() {
    let mut p = project();
    let mut db = Store::open(":memory:").unwrap();
    values(&mut p)["slate"] = json!("Open");
    call(&mut db, "createPagedScript", json!({"project":p}));
    call(
        &mut db,
        "applyScriptDialogue",
        json!({"id":"p","revision":1,"lineIds":["first"],"change":{"values":{"slate":null}}}),
    );
    let saved = call(
        &mut db,
        "saveScriptLineFields",
        json!({"id":"p","revision":2,"fields":[]}),
    );
    assert_eq!(saved["revision"], 3);
    let full = call(&mut db, "compactScript", json!({"id":"p","revision":3}));
    assert_eq!(full["scenes"], project()["scenes"]);
    assert_eq!(full["lineFields"], json!([]));
}

#[test]
fn dialogue_checkpoint_compares_unsaved_scenes_in_order_without_mutating_the_revision() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = field_book();
    p["scenes"][0]["blocks"].as_array_mut().unwrap().insert(
        0,
        json!({"id":"cue","kind":"parenthetical","text":"(quietly)","speaker":""}),
    );
    let saved = save(&mut db, &p);
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":saved}),
    );
    let request = |scenes: &Value, revision| json!({"id":"p","revision":revision,"scenes":scenes});
    let action = "dialogueCheckpoint";
    let original = &saved["scenes"];
    let mut draft = original.clone();
    draft[0]["blocks"][0]["text"] = json!("(shouting)");
    draft[1]["blocks"][0]["meta"]["values"]["venue"] = json!("a");
    draft[1]["blocks"][1]["text"] = json!("Background only");
    draft.as_array_mut().unwrap().reverse();
    for revision in [1, 2] {
        assert_eq!(
            call(&mut db, action, request(&draft, revision)),
            json!([["third"], ["first"]])
        );
        assert_eq!(
            call(&mut db, action, request(original, revision)),
            json!([[], []])
        );
    }
    let mut scene = original[0].clone();
    let blocks = scene["blocks"].as_array_mut().unwrap();
    blocks.insert(
        1,
        json!({"id":"extra","kind":"action","speaker":"","text":"Fade."}),
    );
    let query = |s: &Value| request(&json!([s]), 2);
    assert_eq!(call(&mut db, action, query(&scene)), json!([["first"]]));
    scene["blocks"].as_array_mut().unwrap().swap(2, 3);
    assert_eq!(
        call(&mut db, action, query(&scene)),
        json!([["second", "first"]])
    );
    scene["blocks"].as_array_mut().unwrap().remove(1);
    scene["id"] = json!("newscene");
    assert_eq!(
        call(&mut db, action, query(&scene)),
        json!([["second", "first"]])
    );
    assert_eq!(
        db.call(action, request(original, 3)).unwrap_err().code(),
        "not_found"
    );
    assert_eq!(
        call(&mut db, "compactScript", json!({"id":"p","revision":2}))["scenes"],
        *original
    );
}

#[test]
fn dialogue_checkpoint_rejects_ambiguous_or_unbounded_input() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = save(&mut db, &legacy());
    let q = json!({"id":"p","revision":1,"scenes":saved["scenes"]});
    let reject = |db: &mut Store, payload| {
        assert_eq!(
            db.call("dialogueCheckpoint", payload).unwrap_err().code(),
            "invalid"
        );
    };
    for (field, value) in [
        ("revision", json!(0)),
        ("scenes", json!([])),
        ("scenes", json!([q["scenes"][0], q["scenes"][0]])),
        ("project", saved),
    ] {
        let mut bad = q.clone();
        bad[field] = value;
        reject(&mut db, bad);
    }
    let mut bad = q.clone();
    bad["scenes"][0]["blocks"][0]["id"] = json!("second");
    reject(&mut db, bad);
    let mut large = q;
    large["scenes"][0]["blocks"][0]["text"] = json!("x".repeat(8 * 1024 * 1024));
    reject(&mut db, large);
}

#[test]
fn dialogue_checkpoint_rechecks_grants_and_archive_state_on_cache_hits() {
    use plotema_core::{Account, Role};
    let people = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let mut db = Store::open(":memory:").unwrap();
    let p = legacy();
    let q = json!({"id":"p","revision":1,"scenes":p["scenes"]});
    let action = "dialogueCheckpoint";
    db.enable_project_access().unwrap();
    let mut run = |who: usize, action: &str, body: Value| {
        db.managed_call(&people[who], &people, action, body)
    };
    run(0, "createPagedScript", json!({"project":p})).unwrap();
    let grant = |version, access: &str| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    run(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    assert_eq!(run(1, action, q.clone()).unwrap(), json!([[]]));
    run(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    assert_eq!(run(1, action, q.clone()).unwrap_err().code(), "forbidden");
    assert_eq!(run(0, action, q.clone()).unwrap(), json!([[]]));
    run(0, "archive", json!({"id":"p","revision":1})).unwrap();
    assert_eq!(run(0, action, q).unwrap_err().code(), "forbidden");
}
