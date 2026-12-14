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
