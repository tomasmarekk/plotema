use plotema_core::Store;
use serde_json::{Value, json};

fn variant(id: &str) -> Value {
    json!({"id":id,"lineIds":["line"],"priority":0,"once":false,"cooldownMs":0})
}
fn event(id: &str) -> Value {
    json!({"id":id,"key":format!("Harbor.Warning-{id}"),"description":"Operator notes",
      "policy":"ordered","cooldownMs":0,"variants":[]})
}
fn logic() -> Value {
    json!({"mode":"all","tests":[{"variable":"trust","op":"ge","value":2}],
         "effects":[{"variable":"trust","op":"add","value":-1}]})
}
fn script() -> Value {
    let mut trigger = event("fog");
    trigger["variants"] = json!([variant("first"), variant("second")]);
    json!({"id":"signal","revision":0,"updatedAt":0,"title":"Night shift",
        "characters":[{"id":"a","name":"Una","description":"","color":"#010203"}],
        "scenes":[{"id":"intro","title":"The harbor","heading":"","synopsis":"","notes":"",
            "status":"draft","choices":[],"blocks":[{"id":"line","kind":"dialogue","text":"Fog!","speaker":"a"}]}],
        "variables":[{"id":"trust","name":"Trust","description":"","kind":"number","min":0,"max":5,"initial":0}],
        "responses":[trigger,event("dawn")]})
}

fn call(db: &mut Store, action: &str, request: Value) -> Value {
    db.call(action, request)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}
fn save(db: &mut Store, project: &Value) -> Value {
    call(db, "save", json!({"project":project}))
}
fn reject(db: &mut Store, project: &Value) {
    assert_eq!(
        db.call("validate", json!({"project":project}))
            .unwrap_err()
            .code(),
        "invalid"
    )
}

#[test]
fn legacy_drafts_history_transfer_and_reviewer_view() {
    let mut db = Store::open(":memory:").unwrap();
    let mut old = script();
    old.as_object_mut().unwrap().remove("responses");
    let mut p = save(&mut db, &old);
    assert!(p.get("responses").is_none());
    p["responses"] = json!([]);
    p = save(&mut db, &p);
    assert_eq!(p["responses"], json!([]));
    p["responses"] = script()["responses"].take();
    p["responses"][0]["variants"][0]["logic"] = logic();
    p["responses"][0]["policy"] = json!("shuffle");
    p["responses"][1]["policy"] = json!("rotate");
    p["responses"][0]["variants"][1]["lineIds"] = json!(["absent", "line"]);
    p["responses"][0]["variants"][1]["once"] = json!(true);
    let saved = save(&mut db, &p);
    assert_eq!(saved["responses"], p["responses"]);
    assert!(
        db.review_project("signal")
            .unwrap()
            .get("responses")
            .is_none()
    );
    let text = call(&mut db, "export", json!({"project":saved,"format":"json"}));
    let copied = call(
        &mut db,
        "import",
        json!({"format":"json","text":text,"title":"Copy"}),
    );
    assert_ne!(copied["id"], saved["id"]);
    assert_eq!(copied["responses"], saved["responses"]);
    let mut cut = saved.clone();
    cut["scenes"][0]["blocks"] = json!([]);
    let cut = save(&mut db, &cut);
    assert_eq!(cut["responses"], saved["responses"]);
    assert_eq!(
        call(&mut db, "get", json!({"id":"signal","revision":3})),
        saved
    );
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"signal","revision":4,"fromRevision":3}),
    );
    assert_eq!(restored["responses"], saved["responses"]);
}

#[test]
fn strict_event_variant_and_logic_contract() {
    let mut db = Store::open(":memory:").unwrap();
    let mut original = script();
    original["responses"][0]["variants"][0]["logic"] = logic();
    for (field, invalid) in [
        ("", Value::Null),
        ("", json!({})),
        ("/0/id", json!("dawn")),
        ("/0/key", json!("")),
        ("/0/key", json!("1event")),
        ("/0/key", json!("x".repeat(97))),
        ("/0/key", json!("ok/door")),
        ("/0/key", json!("Café")),
        ("/0/key", json!("HARBOR.warning-DAWN")),
        ("/0/policy", json!("random")),
        ("/0/policy", json!({"rotate":null})),
        ("/0/description", json!("é".repeat(2049))),
        ("/0/description", json!("Bad\u{7}")),
        ("/0/cooldownMs", json!(86400001)),
        ("/0/cooldownMs", json!(1.5)),
        ("/1/variants", json!([variant("second")])),
        ("/0/variants/0/id", json!("bad/id")),
        ("/0/variants/0/lineIds", json!([])),
        ("/0/variants/0/lineIds", json!(["line", "line"])),
        ("/0/variants/0/lineIds", json!(["not an id"])),
        (
            "/0/variants/0/lineIds",
            json!((0..17).map(|id| id.to_string()).collect::<Vec<_>>()),
        ),
        ("/0/variants/0/priority", json!(1000)),
        ("/0/variants/0/priority", json!(-1)),
        ("/0/variants/0/once", json!("true")),
        ("/0/variants/0/cooldownMs", json!(86400001)),
        ("/0/variants/0/logic", Value::Null),
        ("/0/variants/0/logic/mode", json!("none")),
        ("/0/variants/0/logic/tests/0/variable", json!("gone")),
        ("/0/variants/0/logic/tests/0/value", json!(6)),
        ("/0/variants/0/logic/effects/0/op", json!("toggle")),
        (
            "/0/variants/0/logic/effects",
            json!([{"variable":"trust","op":"set","value":1},{"variable":"trust","op":"add","value":2}]),
        ),
    ] {
        let mut p = original.clone();
        *p["responses"].pointer_mut(field).unwrap() = invalid;
        reject(&mut db, &p);
    }
    let mut p = original.clone();
    p["responses"][0]["variants"][0]["unexpected"] = json!(true);
    reject(&mut db, &p);
    let mut p = original.clone();
    p["variables"] = json!([]);
    reject(&mut db, &p);
    let mut p = original.clone();
    p["variables"][0] =
        json!({"id":"trust","name":"Trust","description":"","kind":"switch","initial":0});
    reject(&mut db, &p);
    let mut p = original;
    let e = &mut p["responses"][0];
    e["description"] = json!("é".repeat(2048));
    e["key"] = json!("K".repeat(96));
    e["cooldownMs"] = json!(86400000);
    let v = &mut e["variants"][0];
    v["cooldownMs"] = json!(86400000);
    v["priority"] = json!(999);
    v["lineIds"] = json!((0..16).map(|n| n.to_string()).collect::<Vec<_>>());
    assert_eq!(save(&mut db, &p)["responses"], p["responses"]);
}

#[test]
fn total_and_nested_limits_are_independent() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = script();
    let events = (0..1000).map(|n| event(&n.to_string())).collect::<Vec<_>>();
    p["responses"] = Value::Array(events);
    call(&mut db, "validate", json!({"project":p}));
    p["responses"].as_array_mut().unwrap().push(event("over"));
    reject(&mut db, &p);
    p["responses"].as_array_mut().unwrap().truncate(21);
    p["responses"][0]["variants"] =
        Value::Array((0..501).map(|n| variant(&n.to_string())).collect());
    reject(&mut db, &p);
    for i in 0..20 {
        p["responses"][i]["variants"] =
            Value::Array((0..500).map(|n| variant(&format!("v{i}-{n}"))).collect());
    }
    call(&mut db, "validate", json!({"project":p}));
    p["responses"][20]["variants"] = json!([variant("one_more")]);
    reject(&mut db, &p);
}

fn merge(local: &Value, head: &Value, decision: Option<(Value, &str)>) -> Value {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, &script());
    let mut head = head.clone();
    head["revision"] = json!(1);
    save(&mut db, &head);
    let mut req = json!({"project":local,"latestRevision":2});
    req["project"]["revision"] = json!(1);
    let preview = call(&mut db, "mergePreview", req.clone());
    let conflicts = preview["conflicts"].as_array().unwrap();
    if let Some((path, side)) = decision {
        assert_eq!(conflicts.len(), 1, "{preview}");
        assert_eq!(conflicts[0]["path"], path);
        assert!(db.call("mergeApply", req.clone()).is_err());
        req["resolutions"] = json!([{"id":conflicts[0]["id"],"side":side}]);
    } else {
        assert!(conflicts.is_empty(), "{preview}");
    }
    let preview = call(&mut db, "mergePreview", req.clone());
    assert!(preview["problem"].is_null(), "{preview}");
    let saved = call(&mut db, "mergeApply", req);
    assert_eq!(saved["responses"], preview["result"]["responses"]);
    saved
}

#[test]
fn independent_event_edits_variant_moves_and_dangling_lines_survive_merge() {
    let mut local = script();
    let mut head = script();
    local["responses"][0]["policy"] = json!("rotate");
    local["responses"][0]["variants"][0]["logic"] = logic();
    local["responses"][0]["variants"][0]["lineIds"] = json!(["line", "other"]);
    head["responses"][0]["description"] = json!("Beacon");
    let mut moved = head["responses"][0]["variants"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    moved["priority"] = json!(9);
    head["responses"][1]["variants"] = json!([moved]);
    head["scenes"][0]["blocks"] = json!([]);
    let merged = merge(&local, &head, None);
    let rows = &merged["responses"];
    assert_eq!(rows[0]["policy"], "rotate");
    assert_eq!(rows[0]["description"], "Beacon");
    assert_eq!(rows[0]["variants"], json!([variant("second")]));
    let first = &rows[1]["variants"][0];
    assert_eq!(first["id"], "first");
    assert_eq!(first["priority"], 9);
    assert_eq!(first["logic"], logic());
    assert_eq!(first["lineIds"], json!(["line", "other"]));
    assert_eq!(merged["scenes"][0]["blocks"], json!([]));
}

#[test]
fn response_order_and_logic_require_explicit_competing_decisions() {
    let mut local = script();
    let mut head = script();
    for (p, id) in [(&mut local, "new"), (&mut head, "other")] {
        p["responses"][0]["variants"]
            .as_array_mut()
            .unwrap()
            .insert(1, variant(id));
    }
    let merged = merge(
        &local,
        &head,
        Some((json!(["responses", "fog", "variants", "$order"]), "local")),
    );
    assert_eq!(
        merged["responses"][0]["variants"].as_array().unwrap().len(),
        4
    );
    let mut local = script();
    let mut head = script();
    local["responses"][0]["variants"][0]["logic"] = logic();
    let mut other = logic();
    other["mode"] = json!("any");
    head["responses"][0]["variants"][0]["logic"] = other;
    let merged = merge(
        &local,
        &head,
        Some((
            json!(["responses", "fog", "variants", "first", "logic"]),
            "latest",
        )),
    );
    assert_eq!(merged["responses"], head["responses"]);
}

#[test]
fn two_authors_cannot_accidentally_publish_the_same_event_key() {
    let mut db = Store::open(":memory:").unwrap();
    let mut local = save(&mut db, &script());
    let mut head = local.clone();
    local["responses"][0]["key"] = json!("Signal.Repeat");
    head["responses"][1]["key"] = json!("signal.repeat");
    let latest = save(&mut db, &head);
    let request = json!({"project":local,"latestRevision":2});
    let preview = call(&mut db, "mergePreview", request.clone());
    assert!(preview["problem"].is_string());
    assert!(preview["result"].is_null());
    assert!(db.call("mergeApply", request).is_err());
    assert_eq!(call(&mut db, "get", json!({"id":"signal"})), latest);
}

#[test]
fn event_deletion_and_variable_edits_cannot_silently_discard_or_reinterpret_rules() {
    let mut local = script();
    local["responses"][0]["variants"][0]["logic"] = logic();
    for (field, value, path) in [
        (
            "responses",
            json!([event("dawn")]),
            json!(["responses", "fog", "$references"]),
        ),
        (
            "variables",
            json!([]),
            json!(["variables", "trust", "$references"]),
        ),
        (
            "variables",
            json!([{"id":"trust","name":"Trust","description":"","kind":"switch","initial":0}]),
            json!(["variables", "trust", "$logic"]),
        ),
    ] {
        let mut head = script();
        head[field] = value;
        for (side, winner) in [("local", &local), ("latest", &head)] {
            let merged = merge(&local, &head, Some((path.clone(), side)));
            assert_eq!(merged["responses"], winner["responses"]);
            assert_eq!(merged["variables"], winner["variables"]);
        }
    }
}
