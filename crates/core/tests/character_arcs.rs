use plotema_core::{Account, Role, Store, build_runtime};
use serde_json::{Value, json};

fn point(id: &str, scene: &str) -> Value {
    json!({"id":id,"sceneId":scene,"title":"At the gate","motivation":"",
        "action":"","outcome":"","value":5,"expected":-5})
}

fn arc(id: &str, person: &str) -> Value {
    json!({"id":id,"characterId":person,"storylineId":"story","title":"Trust",
        "low":"Wary","high":"Open","initial":-5,"description":"A private arc.",
        "points":[point("first","gallery"),point("draft",""),point("second","")]})
}

fn project() -> Value {
    let scene = |id| {
        json!({"id":id,"title":"A scene","heading":"INT. BOOTH","synopsis":"",
        "notes":"","status":"draft","choices":[],"blocks":[]})
    };
    let mut entry = scene("entry");
    entry["blocks"] = json!([{"id":"line","kind":"dialogue","text":"Hello.","speaker":"a"}]);
    json!({"id":"p","revision":0,"updatedAt":0,"title":"The gate",
        "characters":[
            {"id":"a","name":"Una","description":"","color":"#010203"},
            {"id":"b","name":"The guard","description":"","color":"#112233"}
        ],
        "storylines":[{"id":"story","title":"Trust","summary":"","status":"draft","color":"#aaaaaa","beats":[]}],
        "scenes":[entry,scene("gallery"),scene("exit")],
        "characterArcs":[arc("one","b")]})
}

fn call(db: &mut Store, action: &str, request: Value) -> Value {
    db.call(action, request)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn save(db: &mut Store, p: &Value) -> Value {
    call(db, "save", json!({"project":p}))
}

#[test]
fn legacy_save_round_trip_import_and_restore_keep_sparse_fields() {
    let mut db = Store::open(":memory:").unwrap();
    let mut legacy = project();
    legacy.as_object_mut().unwrap().remove("characterArcs");
    let mut p = save(&mut db, &legacy);
    assert!(p.get("characterArcs").is_none());
    // Point IDs and occupied scenes are local to an arc. Multiple independent
    // arcs may even follow the same character in one storyline.
    p["characterArcs"] = json!([arc("one", "b"), arc("two", "b"), arc("empty", "a")]);
    p["characterArcs"][1]["points"][0]["expected"] = json!(0);
    p["characterArcs"][1]["points"][1] = json!({"id":"draft","title":"Unplaced",
        "motivation":"First\r\nSecond","action":"Travel\talone","outcome":"","value":0});
    p["characterArcs"][1]["storylineId"] = json!("");
    p["characterArcs"][2] = json!({"id":"empty","characterId":"a","title":"Trust",
        "description":"","low":"","high":"","initial":5,"points":[]});
    let saved = save(&mut db, &p);
    assert_eq!(saved["characterArcs"], p["characterArcs"]);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), saved);
    let text = call(&mut db, "export", json!({"project":saved,"format":"json"}));
    let imported = call(
        &mut db,
        "import",
        json!({"text":text,"title":"Copy","format":"json"}),
    );
    assert_ne!(imported["id"], "p");
    assert_eq!(imported["revision"], 0);
    assert_eq!(imported["characterArcs"], p["characterArcs"]);
    let old = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert!(old.get("characterArcs").is_none());
    let new = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":3,"fromRevision":2}),
    );
    assert_eq!(new["characterArcs"], p["characterArcs"]);
    assert_eq!(call(&mut db, "get", json!({"id":"p","revision":2})), saved);
}

#[test]
fn reject_bad_identifiers_missing_fields_repeated_placements_and_noninteger_scores() {
    let mut db = Store::open(":memory:").unwrap();
    let mut reject = |p: Value| {
        assert_eq!(
            db.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid",
            "{p}"
        );
        assert_eq!(
            db.call(
                "import",
                json!({"title":"Import","format":"json","text":p.to_string()})
            )
            .unwrap_err()
            .code(),
            "invalid",
            "{p}"
        );
    };
    let mut duplicate = project();
    duplicate["characterArcs"] = json!([arc("one", "a"), arc("one", "b")]);
    reject(duplicate);
    for bad in [
        Value::Null,
        json!([["one", "b", "story", "Title", "", "", "", 0, []]]),
    ] {
        let mut p = project();
        p["characterArcs"] = bad;
        reject(p);
    }
    for (where_, value) in [
        ("id", json!("bad/id")),
        ("characterId", json!("")),
        ("characterId", json!("missing")),
        ("storylineId", json!("lost")),
        ("storylineId", Value::Null),
        ("title", json!(" ")),
        ("description", json!("hidden\0")),
        ("low", json!("low\nline")),
        ("high", json!("line\u{2028}break")),
        ("points/1/id", json!("first")),
        ("points/1/id", json!("")),
        ("points/1/sceneId", json!("gallery")),
        ("points/1/sceneId", Value::Null),
        ("points/0/expected", Value::Null),
        ("points/2/sceneId", json!("missing")),
        ("points/1/title", json!("\t")),
        ("points/1/action", json!("\u{7f}")),
        ("points/1/outcome", json!("bad\0")),
        ("points/1/motivation", json!("\u{85}")),
        ("points", json!({})),
        (
            "points",
            json!([["first", "gallery", "Title", "", "", "", 0, 0]]),
        ),
    ] {
        let mut p = project();
        *p["characterArcs"][0]
            .pointer_mut(&format!("/{where_}"))
            .unwrap() = value;
        reject(p);
    }
    for path in ["/initial", "/points/0/value", "/points/0/expected"] {
        for bad in [
            json!(-6),
            json!(6),
            json!(0.5),
            json!("4"),
            json!(false),
            json!(65536),
        ] {
            let mut p = project();
            *p["characterArcs"][0].pointer_mut(path).unwrap() = bad;
            reject(p);
        }
    }
    for (path, fields) in [
        (
            "",
            &[
                "id",
                "characterId",
                "title",
                "description",
                "low",
                "high",
                "initial",
                "points",
            ][..],
        ),
        (
            "/points/0",
            &["id", "title", "motivation", "action", "outcome", "value"][..],
        ),
    ] {
        for field in fields {
            let mut p = project();
            p["characterArcs"][0]
                .pointer_mut(path)
                .unwrap()
                .as_object_mut()
                .unwrap()
                .remove(*field);
            reject(p);
        }
        let mut p = project();
        p["characterArcs"][0].pointer_mut(path).unwrap()["other"] = json!(1);
        reject(p);
    }
    assert_eq!(call(&mut db, "list", json!({})), json!([]));
}

#[test]
fn authoring_limits_count_utf8_bytes_and_keep_multiline_prose() {
    let mut db = Store::open(":memory:").unwrap();
    for (field, limit) in [
        ("title", 512),
        ("low", 128),
        ("high", 128),
        ("description", 16_384),
        ("points/0/title", 512),
        ("points/0/motivation", 4096),
        ("points/0/action", 4096),
        ("points/0/outcome", 4096),
    ] {
        let path = format!("/characterArcs/0/{field}");
        let mut p = project();
        let text = "\u{1f3a5}".repeat(limit / 4);
        *p.pointer_mut(&path).unwrap() = json!(text);
        call(&mut db, "validate", json!({"project":p}));
        *p.pointer_mut(&path).unwrap() = json!(format!("{text}x"));
        assert_eq!(
            db.call("validate", json!({"project":p}))
                .unwrap_err()
                .code(),
            "invalid",
            "{field}"
        );
    }
}

#[test]
fn count_limits_are_per_project_and_per_arc_even_for_unplaced_points() {
    let mut db = Store::open(":memory:").unwrap();
    let mut check = |arcs: Vec<Value>, valid: bool| {
        let mut req = json!({"project":project()});
        req["project"]["characterArcs"] = Value::Array(arcs);
        let result = db.call("validate", req);
        if valid {
            result.unwrap();
        } else {
            assert_eq!(result.unwrap_err().code(), "invalid");
        }
    };
    let rows = |count| {
        (0..count)
            .map(|id| {
                let mut item = arc(&format!("a{id}"), "a");
                item["points"] = json!([]);
                item
            })
            .collect()
    };
    check(rows(2000), true);
    check(rows(2001), false);
    let large = |sizes: &[usize]| {
        sizes
            .iter()
            .enumerate()
            .map(|(i, &n)| {
                let mut item = arc(&format!("a{i}"), "b");
                item["points"]=Value::Array((0..n).map(|j|json!({
            "id":j.to_string(),"title":"A","motivation":"","action":"","outcome":"","value":0
        })).collect());
                item
            })
            .collect()
    };
    check(large(&[10_001]), false);
    check(large(&[10_000; 5]), true);
    check(large(&[10_000, 10_000, 10_000, 10_000, 10_000, 1]), false);
}

#[test]
fn cast_consolidation_redirects_each_arc_once_without_collapsing_distinct_progressions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["characterArcs"] = json!([arc("one", "a"), arc("two", "b"), arc("three", "b")]);
    let before = save(&mut db, &p);
    let req = json!({"id":"p","revision":1,"keepId":"a","removeIds":["b"]});
    let plan = call(&mut db, "castMergePreview", req.clone());
    assert_eq!(plan["impact"]["characterArcs"], 2);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), before);
    let after = call(&mut db, "castMergeApply", req);
    assert_eq!(
        after["characterArcs"],
        json!([arc("one", "a"), arc("two", "a"), arc("three", "a")])
    );
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(before["characterArcs"], restored["characterArcs"]);
}

fn merge(local: &Value, latest: &Value, path: Option<Value>, side: &str) -> Value {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, &project());
    let mut head = latest.clone();
    head["revision"] = json!(1);
    let saved = save(&mut db, &head);
    let mut req = json!({"project":local,"latestRevision":2});
    req["project"]["revision"] = json!(1);
    let preview = call(&mut db, "mergePreview", req.clone());
    assert!(preview["problem"].is_null(), "{preview}");
    let conflicts = preview["conflicts"].as_array().unwrap();
    if let Some(path) = path {
        assert_eq!(conflicts.len(), 1, "{preview}");
        let conflict = &conflicts[0];
        assert_eq!(conflict["path"], path);
        assert!(db.call("mergeApply", req.clone()).is_err());
        assert_eq!(call(&mut db, "get", json!({"id":"p"})), saved);
        let mut pick = json!({"id":conflict["id"],"side":side});
        if side == "custom" {
            assert_eq!(conflict["editable"], true);
            pick["text"] = json!("Reconciled");
        }
        req["resolutions"] = json!([pick]);
    } else {
        assert!(conflicts.is_empty(), "{preview}");
    }
    let result = call(&mut db, "mergePreview", req.clone());
    assert!(result["problem"].is_null(), "{result}");
    let merged = call(&mut db, "mergeApply", req);
    assert_eq!(merged["characterArcs"], result["result"]["characterArcs"]);
    assert_eq!(merged, call(&mut db, "get", json!({"id":"p"})));
    merged
}

fn points(p: &mut Value) -> &mut Vec<Value> {
    p["characterArcs"][0]["points"].as_array_mut().unwrap()
}

fn find<'a>(p: &'a Value, id: &str) -> &'a Value {
    p["characterArcs"][0]["points"]
        .as_array()
        .unwrap()
        .iter()
        .find(|pt| pt["id"] == id)
        .unwrap()
}

#[test]
fn nested_stable_ids_keep_new_arcs_reordered_points_and_independent_fields() {
    let mut left = project();
    let mut right = project();
    left["characterArcs"][0]["low"] = json!("Guarded");
    left["characterArcs"]
        .as_array_mut()
        .unwrap()
        .push(arc("another", "a"));
    points(&mut left)[0]["motivation"] = json!("Find the key");
    points(&mut left)[1]["sceneId"] = json!("entry");
    points(&mut left).reverse();
    right["characterArcs"][0]["initial"] = json!(0);
    points(&mut right)[0]["value"] = json!(-1);
    points(&mut right)[1]["expected"] = json!(-1);
    let merged = merge(&left, &right, None, "");
    assert_eq!(merged["characterArcs"][0]["low"], "Guarded");
    assert_eq!(merged["characterArcs"][0]["initial"], 0);
    assert_eq!(merged["characterArcs"][0]["points"][0]["id"], "second");
    assert_eq!(merged["characterArcs"][1], arc("another", "a"));
    assert_eq!(find(&merged, "first")["motivation"], "Find the key");
    assert_eq!(find(&merged, "first")["value"], -1);
    assert_eq!(find(&merged, "draft")["sceneId"], "entry");
    assert_eq!(find(&merged, "draft")["expected"], -1);
    points(&mut right)[0]["motivation"] = json!("Protect the gate");
    let merged = merge(
        &left,
        &right,
        Some(json!([
            "characterArcs",
            "one",
            "points",
            "first",
            "motivation"
        ])),
        "custom",
    );
    assert_eq!(find(&merged, "first")["motivation"], "Reconciled");
}

#[test]
fn one_scene_slot_conflict_retains_both_new_drafts_and_unrelated_placements() {
    let mut left = project();
    let mut right = project();
    points(&mut left).push(point("left", "exit"));
    points(&mut right).push(point("right", "exit"));
    points(&mut right)[1]["sceneId"] = json!("entry");
    for (side, winner, other) in [("local", "left", "right"), ("latest", "right", "left")] {
        let merged = merge(
            &left,
            &right,
            Some(json!(["characterArcs", "one", "points", "$placement"])),
            side,
        );
        assert_eq!(find(&merged, winner)["sceneId"], "exit");
        assert!(find(&merged, other).get("sceneId").is_none());
        assert_eq!(find(&merged, "draft")["sceneId"], "entry");
        assert_eq!(find(&merged, "first")["sceneId"], "gallery");
    }
}

#[test]
fn deleting_a_scene_or_storyline_detaches_only_the_reference_on_the_chosen_side() {
    for (area, index, id) in [("scenes", 1, "gallery"), ("storylines", 0, "story")] {
        let mut removed = project();
        removed[area].as_array_mut().unwrap().remove(index);
        if area == "scenes" {
            points(&mut removed)[0]
                .as_object_mut()
                .unwrap()
                .remove("sceneId");
        } else {
            removed["characterArcs"][0]
                .as_object_mut()
                .unwrap()
                .remove("storylineId");
        }
        points(&mut removed)[2]["action"] = json!("Hide");
        let mut kept = project();
        points(&mut kept)[0]["outcome"] = json!("The gate shuts.");
        for (left, right) in [(&removed, &kept), (&kept, &removed)] {
            for (side, chosen) in [("local", left), ("latest", right)] {
                let result = merge(left, right, Some(json!([area, id, "$references"])), side);
                assert_eq!(
                    result[area].as_array().unwrap().len(),
                    chosen[area].as_array().unwrap().len()
                );
                assert_eq!(
                    find(&result, "first")["sceneId"],
                    find(chosen, "first")["sceneId"]
                );
                assert_eq!(
                    result["characterArcs"][0]["storylineId"],
                    chosen["characterArcs"][0]["storylineId"]
                );
                assert_eq!(find(&result, "first")["outcome"], "The gate shuts.");
                assert_eq!(find(&result, "second")["action"], "Hide");
            }
        }
    }
}

#[test]
fn deleted_character_and_edited_arc_survive_or_disappear_together() {
    let mut removed = project();
    removed["characters"].as_array_mut().unwrap().pop();
    removed.as_object_mut().unwrap().remove("characterArcs");
    let mut edited = project();
    points(&mut edited)[0]["outcome"] = json!("An ally appears.");
    for (side, winner) in [("local", &removed), ("latest", &edited)] {
        let merged = merge(
            &removed,
            &edited,
            Some(json!(["characters", "b", "$references"])),
            side,
        );
        assert_eq!(merged["characters"], winner["characters"]);
        assert_eq!(merged["characterArcs"], winner["characterArcs"]);
    }
}

#[test]
fn new_points_referencing_a_deleted_scene_survive_as_drafts() {
    let mut deleted = project();
    deleted["scenes"].as_array_mut().unwrap().pop();
    let mut edited = project();
    points(&mut edited).push(point("new", "exit"));
    let mut another = arc("two", "a");
    another["points"] = json!([point("new", "exit")]);
    edited["characterArcs"]
        .as_array_mut()
        .unwrap()
        .push(another);
    for side in ["local", "latest"] {
        let result = merge(
            &deleted,
            &edited,
            Some(json!(["scenes", "exit", "$references"])),
            side,
        );
        assert_eq!(result["characterArcs"].as_array().unwrap().len(), 2);
        for arc in result["characterArcs"].as_array().unwrap() {
            let new = arc["points"]
                .as_array()
                .unwrap()
                .iter()
                .find(|p| p["id"] == "new")
                .unwrap();
            if side == "local" {
                assert!(new.get("sceneId").is_none());
            } else {
                assert_eq!(new["sceneId"], "exit");
            }
            assert_eq!(new["value"], 5);
        }
    }
}

#[test]
fn reviewer_and_performer_views_do_not_expose_authoring_arcs() {
    let mut db = Store::open(":memory:").unwrap();
    let p = save(&mut db, &project());
    let mut redacted = p.clone();
    redacted.as_object_mut().unwrap().remove("characterArcs");
    assert_eq!(db.review_project("p").unwrap(), redacted);
    let build = |script: &Value| {
        build_runtime(json!({"project":script,"emit":true,"options":{
            "startSceneId":"","reachableOnly":false,"directions":true,"audio":false,
            "locales":[],"requireFinal":true,"allowFallback":true
        }}))
        .unwrap()
    };
    let runtime = build(&p);
    assert!(runtime["content"].is_string());
    assert_eq!(runtime, build(&redacted));
    for format in ["fdx", "fountain", "csv"] {
        let export = call(&mut db, "export", json!({"project":p,"format":format}));
        assert_eq!(
            export,
            call(
                &mut db,
                "export",
                json!({"project":redacted,"format":format})
            )
        );
    }
    let req = json!({"id":"p","revision":1,"plan":{
        "characterId":"a","title":"Audition","role":"Guest","recipient":"",
        "paper":"letter","includeHeadings":false,"revealCast":false,"highlight":true,
        "excerpts":[{"sceneId":"entry","firstId":"line","lastId":"line","direction":""}]
    }});
    for action in ["sidesPreview", "sidesText"] {
        let public = call(&mut db, action, req.clone()).to_string();
        assert!(!public.contains("A private arc.") && !public.contains("At the gate"));
    }
    let accounts = [
        ("Lead", Role::Admin),
        ("Writer", Role::Editor),
        ("Reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    db.enable_project_access().unwrap();
    db.managed_call(
        &accounts[0],
        &accounts,
        "updateProjectAccess",
        json!({
        "id":"p","version":0,"owner":null,"members":[
            {"username":"Writer","access":"reviewer"},{"username":"Reader","access":"reviewer"}
        ]}),
    )
    .unwrap();
    for account in &accounts {
        let expected = if account.role == Role::Admin {
            &p
        } else {
            &redacted
        };
        for command in ["get", "openProject"] {
            let result = db
                .managed_call(account, &accounts, command, json!({"id":"p"}))
                .unwrap();
            assert_eq!(result.get("project").unwrap_or(&result), expected);
        }
    }
}
