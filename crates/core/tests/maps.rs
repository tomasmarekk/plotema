use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn call(db: &mut Store, action: &str, input: Value) -> Value {
    db.call(action, input)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn project() -> Value {
    let make_scene = |id: &str| {
        json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":[{"id":format!("line-{id}"),"kind":"action","speaker":"","text":"Wait."}],
        "choices":[],"locationId":"hotel","pin":{"x":0.1,"y":0.75}})
    };
    let mut scene = make_scene("upstairs");
    scene["floorId"] = json!("loft");
    json!({"id":"story","title":"The hotel","revision":0,"updatedAt":0,
    "characters":[{"id":"ivy","name":"Ivy","color":"#010203","description":""},
        {"id":"sam","name":"Sam","color":"#010203","description":""}],
    "scenes":[scene,make_scene("lobby")],
    "locations":[{"id":"hotel","name":"Hotel","description":""},{"id":"ivy","name":"Garden","description":""}],
    "world":{"templates":[{"id":"prop","name":"Prop","color":"#112233","fields":[]}],
        "entries":[{"id":"ivy","templateId":"prop","name":"Vine","aliases":"","description":"",
            "tags":"","values":{},"assetIds":[],"links":[],"status":"draft"}]},
    "floors":[{"id":"loft","locationId":"hotel","name":"Private attic"},
        {"id":"roof","locationId":"hotel","name":"Roof"}],
    "mapMarks":[
        {"id":"door","locationId":"hotel","floorId":"loft","label":"Secret door","notes":"Private latch",
            "kind":"spot","points":[{"x":0,"y":0.25}],"color":"#f2dE88","link":{"kind":"character","target":"ivy"}},
        {"id":"exit","locationId":"hotel","label":"Exit","notes":"","kind":"path",
            "points":[{"x":0,"y":0},{"x":1,"y":1}],"color":"#334455","link":{"kind":"location","target":"ivy"}},
        {"id":"desk","locationId":"hotel","label":"Desk","notes":"","kind":"zone",
            "points":[{"x":0,"y":0},{"x":1,"y":1},{"x":1,"y":0}],"color":"#112233","link":{"kind":"entry","target":"ivy"}}
    ]})
}

fn image(db: &mut Store, suffix: &str) -> Value {
    let data = format!(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII{suffix}"
    );
    let mut asset = call(db, "putAsset", json!({"mime":"image/png","base64":data}));
    asset["id"] = json!("photo");
    asset["name"] = json!("Window");
    asset["description"] = json!("");
    asset
}

fn save(db: &mut Store, p: &Value) -> Value {
    call(db, "save", json!({"project":p}))
}

fn reject(db: &mut Store, p: Value) {
    let err = db.call("validate", json!({"project":p})).unwrap_err();
    assert_eq!(err.code(), "invalid");
}

fn clear_map(p: &mut Value) {
    for key in ["mapMarks", "floors", "assets"] {
        p.as_object_mut().unwrap().remove(key);
    }
    p["scenes"][0].as_object_mut().unwrap().remove("floorId");
}

#[test]
fn legacy_pin_and_named_plan_survive_portable_export_history_and_restore() {
    let mut db = Store::open(":memory:").unwrap();
    let mut original = project();
    clear_map(&mut original);
    // Historic projects may have an unbound pin after removing the location.
    original["scenes"][0]["locationId"] = json!("");
    let legacy = save(&mut db, &original);
    assert_eq!(save(&mut db, &legacy), legacy);
    assert!(legacy.get("floors").is_none() && legacy.get("mapMarks").is_none());
    let mut current = project();
    current["revision"] = json!(1);
    current["assets"] = json!([image(&mut db, "=")]);
    current["floors"][0]["assetId"] = json!("photo");
    let saved = save(&mut db, &current);
    let backup = call(&mut db, "export", json!({"project":saved,"format":"json"}));
    let mut fresh = Store::open(":memory:").unwrap();
    let imported = call(&mut fresh, "import", json!({"text":backup,"format":"json"}));
    assert_ne!(saved["id"], imported["id"]);
    for field in ["scenes", "floors", "mapMarks"] {
        assert_eq!(imported[field], saved[field]);
    }
    assert_eq!(
        fresh
            .call("save", json!({"project":imported}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    image(&mut fresh, "=");
    let new = save(&mut fresh, &imported);
    assert_eq!(new["revision"], 1);
    let old = call(
        &mut db,
        "restore",
        json!({"id":"story","fromRevision":1,"revision":2}),
    );
    assert_eq!(old["scenes"], legacy["scenes"]);
    assert!(old.get("floors").is_none());
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"story","fromRevision":2,"revision":3}),
    );
    for field in ["scenes", "floors", "mapMarks", "assets"] {
        assert_eq!(restored[field], saved[field]);
    }
    assert_eq!(
        call(&mut db, "get", json!({"id":"story","revision":2})),
        saved
    );
}

#[test]
fn shape_and_reference_validation_rejects_bad_maps_without_advancing_head() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = save(&mut db, &project());
    for (path, bad) in [
        ("/floors", Value::Null),
        ("/floors/0", json!(["loft", "hotel", "Name"])),
        ("/floors/0/locationId", json!("ivy")),
        ("/floors/0/name", json!(" \t ")),
        ("/floors/0/name", json!("name\u{2028}line")),
        ("/floors/1/name", json!("  PRIVATE ATTIC ")),
        ("/floors/1/id", json!("loft")),
        ("/scenes/0/floorId", json!("missing")),
        ("/scenes/0/locationId", json!("ivy")),
        ("/mapMarks/0/locationId", json!("ivy")),
        ("/mapMarks/0/floorId", json!("missing")),
        ("/mapMarks/1/id", json!("door")),
        ("/mapMarks/1/id", json!("a/b")),
        ("/mapMarks/0/kind", json!({"spot":null})),
        ("/mapMarks/0/label", json!("é".repeat(129))),
        ("/mapMarks/0/notes", json!("x".repeat(4097))),
        ("/mapMarks/0/notes", json!("bad\u{0}text")),
        ("/mapMarks/0/color", json!("#feedfe;")),
        ("/mapMarks/0/link", json!(["scene", "lobby"])),
        (
            "/mapMarks/0/link",
            json!({"kind":"storyline","target":"ivy"}),
        ),
        (
            "/mapMarks/0/link",
            json!({"kind":"character","target":"ivy","title":"other"}),
        ),
        ("/mapMarks/0/link", Value::Null),
        ("/mapMarks/0/link/target", json!("absent")),
        ("/mapMarks/0/points", json!([])),
        ("/mapMarks/0/points/0", json!([0, 0.5])),
        ("/mapMarks/0/points/0/x", json!("0")),
        ("/mapMarks/0/points/0/y", json!(1.0001)),
        ("/mapMarks/1/points/0/x", json!(-0.2)),
        ("/mapMarks/1/points/0", json!({"x":1.0,"y":1})),
        ("/mapMarks/1/kind", json!("zone")),
        ("/mapMarks/1/kind", json!("spot")),
        (
            "/mapMarks/2/points",
            json!([{"x":0,"y":0},{"x":1,"y":0},{"x":0,"y":0},{"x":1,"y":0}]),
        ),
        (
            "/mapMarks/2/points",
            json!([{"x":0,"y":0},{"x":1,"y":0},{"x":1,"y":1},{"x":0,"y":0}]),
        ),
    ] {
        let mut p = saved.clone();
        *p.pointer_mut(path).unwrap() = bad;
        assert_eq!(
            db.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid",
            "{path}"
        );
    }
    let mut bad = saved.clone();
    bad["floors"][0]["assetId"] = json!("unknown");
    reject(&mut db, bad.clone());
    let mut sound = call(
        &mut db,
        "putAsset",
        json!({"mime":"audio/wav","base64":"UklGRjAwMDBXQVZFMQ=="}),
    );
    sound["id"] = json!("unknown");
    sound["description"] = json!("");
    sound["name"] = json!("Bell");
    bad["assets"] = json!([sound]);
    reject(&mut db, bad);
    let mut dup = saved.clone();
    dup["floors"][0]["name"] = json!("Café");
    dup["floors"][1]["name"] = json!(" CAFE\u{301}");
    reject(&mut db, dup);
    assert_eq!(call(&mut db, "get", json!({"id":"story"})), saved);
}

#[test]
fn aggregate_limits_are_checked_in_addition_to_individual_rows() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    for i in 2..64 {
        p["floors"].as_array_mut().unwrap().push(
            json!({"id":format!("level{i}"),"locationId":"hotel","name":format!("Floor {i}")}),
        );
    }
    p["scenes"][0].as_object_mut().unwrap().remove("pin");
    p["mapMarks"][0]["label"] = json!("é".repeat(128));
    p["mapMarks"][0]["notes"] = json!("\t\r\n".repeat(1365));
    call(&mut db, "validate", json!({"project":p}));
    p["floors"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"upper","locationId":"hotel","name":"Upper"}));
    reject(&mut db, p);
    let mut p = project();
    let points: Vec<_> = (0..128).map(|i| json!({"x":i%2,"y":1})).collect();
    let mut path = p["mapMarks"][1].clone();
    path["points"] = json!(points);
    let paths: Vec<_> = (0..782)
        .map(|i| {
            let mut row = path.clone();
            row["id"] = json!(format!("path{i}"));
            row
        })
        .collect();
    p["mapMarks"] = Value::Array(paths);
    p["mapMarks"][781]["points"] = json!(&points[..32]);
    call(&mut db, "validate", json!({"project":p}));
    p["mapMarks"][781]["points"] = json!(&points[..33]);
    reject(&mut db, p);
}

#[test]
fn private_drawings_never_reach_reviewers_runtime_or_world_transfers() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["assets"] = json!([image(&mut db, "=")]);
    p["floors"][0]["assetId"] = json!("photo");
    let saved = save(&mut db, &p);
    let runtime = call(
        &mut db,
        "runtimeBuild",
        json!({"project":saved,"options":{
        "startSceneId":"","reachableOnly":false,"directions":true,"audio":true,
        "locales":[],"requireFinal":true,"allowFallback":true},"emit":true}),
    );
    let package = runtime["content"].as_str().unwrap();
    assert!(
        package.contains("Wait.") && !package.contains("Private") && !package.contains("floorId")
    );
    let source = call(
        &mut db,
        "worldCopySource",
        json!({"id":"story","revision":1}),
    );
    assert_eq!(source["assets"], json!([]));
    assert!(source.get("floors").is_none() && source.get("mapMarks").is_none());
    let review = db.review_project("story").unwrap();
    assert!(!review.to_string().contains("Private"));
    assert!(review["scenes"][0].get("pin").is_none());
    assert!(review["scenes"][0].get("floorId").is_none());
    assert_eq!(review["scenes"][1]["pin"], p["scenes"][1]["pin"]);
    let accounts =
        [("host", Role::Admin), ("reader", Role::Reviewer)].map(|(name, role)| Account {
            username: name.into(),
            display_name: name.into(),
            role,
        });
    let [host, reader] = &accounts;
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut api = |actor: &Account, action: &str, payload: Value| {
        db.managed_call(actor, &accounts, action, payload)
    };
    api(host, "save", json!({"project":project()})).unwrap();
    api(host,"updateProjectAccess",json!({"id":"story","version":1,"owner":"host","members":[{"username":"reader","access":"reviewer"}]})).unwrap();
    let review = api(reader, "get", json!({"id":"story"})).unwrap();
    assert!(!review.to_string().contains("Private"));
    assert_eq!(review["scenes"][1]["pin"], p["scenes"][1]["pin"]);
    assert_eq!(
        api(
            reader,
            "referenceRead",
            json!({"id":"story","kind":"location","targetId":"hotel"})
        )
        .unwrap_err()
        .code(),
        "forbidden"
    );
    assert!(api(host, "get", json!({"id":"story"})).unwrap()["mapMarks"].is_array());
}

#[test]
fn location_search_routes_to_the_specific_mark_or_floor() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, &project());
    for (query, field, id, editable) in [
        ("Private attic", "floorName", "loft", false),
        ("Secret door", "markLabel", "door", false),
        ("Private latch", "markNotes", "door", true),
    ] {
        let r = call(
            &mut db,
            "projectSearch",
            json!({"id":"story","revision":1,"query":{"text":query,"areas":["locations"]}}),
        );
        let hits = r["hits"].as_array().unwrap();
        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0]["field"], field);
        assert_eq!(hits[0]["kind"], "location");
        assert_eq!(hits[0]["id"], "hotel");
        assert_eq!(hits[0]["parentId"], id);
        assert_eq!(hits[0]["editable"], editable);
    }
}

#[test]
fn historical_references_use_the_right_floor_and_typed_backlinks() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["assets"] = json!([image(&mut db, "=")]);
    p["floors"][0]["assetId"] = json!("photo");
    let mut scene_mark = p["mapMarks"][0].clone();
    scene_mark["id"] = json!("street");
    scene_mark["link"] = json!({"kind":"scene","target":"lobby"});
    p["mapMarks"].as_array_mut().unwrap().push(scene_mark);
    p["scenes"][1].as_object_mut().unwrap().remove("locationId");
    let mut current = save(&mut db, &p);
    clear_map(&mut current);
    current["assets"] = p["assets"].clone();
    save(&mut db, &current);
    let mut context = |k: &str, id: &str, revision: u32| {
        call(
            &mut db,
            "referenceRead",
            json!({"id":"story","revision":revision,"kind":k,"targetId":id}),
        )["context"]
            .clone()
    };
    let location = context("location", "hotel", 1);
    assert_eq!(location["floors"], p["floors"]);
    assert_eq!(location["assets"], p["assets"]);
    assert!(context("location", "hotel", 2).get("floors").is_none());
    let has = |c: &Value, k: &str, id: &str| {
        c["labels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|label| label["kind"] == k && label["targetId"] == id)
    };
    for (k, id) in [
        ("character", "ivy"),
        ("location", "ivy"),
        ("entry", "ivy"),
        ("asset", "photo"),
        ("scene", "lobby"),
    ] {
        assert!(has(&location, k, id));
        assert!(has(&context(k, id, 1), "location", "hotel"), "{k}");
        assert!(!has(&context(k, id, 2), "location", "hotel"), "{k}");
    }
}

#[test]
fn cast_consolidation_updates_character_targets_only() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = save(&mut db, &project());
    let mut req = json!({"id":"story","revision":1,"keepId":"sam","removeIds":["ivy"]});
    let preview = call(&mut db, "castMergePreview", req.clone());
    assert_eq!(preview["impact"]["mapMarks"], 1);
    req["acknowledge"] = json!(true);
    let merged = call(&mut db, "castMergeApply", req);
    assert_eq!(merged["mapMarks"][0]["link"]["target"], "sam");
    for i in 1..=2 {
        assert_eq!(merged["mapMarks"][i], saved["mapMarks"][i]);
    }
    assert_eq!(
        call(&mut db, "get", json!({"id":"story","revision":1})),
        saved
    );
}

fn resolve(db: &mut Store, local: &Value, latest: &Value, path: Value, choice: &str) -> Value {
    let updated = save(db, latest);
    assert_eq!(updated["revision"], 2);
    let mut request = json!({"project":local,"latestRevision":2});
    let first = call(db, "mergePreview", request.clone());
    if path.is_null() {
        assert_eq!(first["conflicts"], json!([]));
    } else {
        assert_eq!(first["conflicts"].as_array().unwrap().len(), 1, "{first}");
        let conflict = &first["conflicts"][0];
        assert_eq!(conflict["path"], path);
        assert_eq!(
            db.call("mergeApply", request.clone()).unwrap_err().code(),
            "invalid"
        );
        request["resolutions"] = json!([{"id":conflict["id"],"side":choice}]);
    }
    let preview = call(db, "mergePreview", request.clone());
    assert!(preview["problem"].is_null(), "{preview}");
    let result = call(db, "mergeApply", request);
    for field in ["scenes", "locations", "floors", "mapMarks", "assets"] {
        assert_eq!(result[field], preview["result"][field]);
    }
    assert_eq!(call(db, "get", json!({"id":"story"})), result);
    result
}

#[test]
fn disjoint_map_annotations_merge_by_identity_even_after_reordering() {
    let mut db = Store::open(":memory:").unwrap();
    let mut local = save(&mut db, &project());
    let mut latest = local.clone();
    local["mapMarks"][0]["label"] = json!("Repaired hatch");
    local["floors"][0]["name"] = json!("Mezzanine");
    latest["mapMarks"][0]["points"][0]["x"] = json!(0.33);
    latest["mapMarks"].as_array_mut().unwrap().swap(0, 1);
    latest["floors"].as_array_mut().unwrap().reverse();
    let merged = resolve(&mut db, &local, &latest, Value::Null, "");
    assert_eq!(merged["mapMarks"][1]["id"], "door");
    assert_eq!(merged["mapMarks"][1]["label"], "Repaired hatch");
    assert_eq!(merged["mapMarks"][1]["points"][0]["x"], 0.33);
    assert_eq!(merged["floors"][1]["name"], "Mezzanine");
}

#[test]
fn labels_and_notes_survive_atomic_geometry_and_link_decisions() {
    for choice in ["local", "latest"] {
        for field in ["scene", "shape", "link"] {
            let mut db = Store::open(":memory:").unwrap();
            let mut local = save(&mut db, &project());
            let mut latest = local.clone();
            local["mapMarks"][0]["notes"] = json!("Leave room for the crane");
            latest["mapMarks"][0]["label"] = json!("Open hatch");
            let path = match field {
                "scene" => {
                    local["scenes"][0]["floorId"] = json!("roof");
                    latest["scenes"][0]["pin"]["x"] = json!(0.6);
                    json!(["scenes", "upstairs", "$placement"])
                }
                "shape" => {
                    local["mapMarks"][0]["floorId"] = json!("roof");
                    latest["mapMarks"][0]["kind"] = json!("path");
                    latest["mapMarks"][0]["points"] = json!([{"x":0,"y":0},{"x":0,"y":1}]);
                    json!(["mapMarks", "door", "$placement"])
                }
                _ => {
                    local["mapMarks"][0]["link"] = json!({"kind":"character","target":"sam"});
                    latest["mapMarks"][0]["link"] = json!({"kind":"entry","target":"ivy"});
                    json!(["mapMarks", "door", "link"])
                }
            };
            let merged = resolve(&mut db, &local, &latest, path, choice);
            let chosen = if choice == "local" { &local } else { &latest };
            assert_eq!(merged["scenes"], chosen["scenes"]);
            let mark = &merged["mapMarks"][0];
            assert_eq!(mark["notes"], local["mapMarks"][0]["notes"]);
            assert_eq!(mark["label"], latest["mapMarks"][0]["label"]);
            for key in ["points", "kind", "floorId", "link"] {
                assert_eq!(mark[key], chosen["mapMarks"][0][key]);
            }
        }
    }
}

#[test]
fn changing_a_backdrop_only_conflicts_with_placements_on_that_plan() {
    for replace_bytes in [false, true] {
        for choice in ["local", "latest"] {
            let mut db = Store::open(":memory:").unwrap();
            let mut p = project();
            p["assets"] = json!([image(&mut db, "=")]);
            p["floors"][0]["assetId"] = json!("photo");
            let mut local = save(&mut db, &p);
            let mut latest = local.clone();
            let path = if replace_bytes {
                local["assets"][0] = image(&mut db, "A");
                json!(["assets", "photo", "$file"])
            } else {
                local["floors"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("assetId");
                local["assets"] = json!([]);
                json!(["floors", "loft", "$pins"])
            };
            local["floors"][0]["name"] = json!("Balcony");
            latest["mapMarks"][0]["points"][0]["x"] = json!(0.7);
            latest["mapMarks"][0]["notes"] = json!("A separate note");
            latest["scenes"][0]["pin"]["x"] = json!(0.55);
            latest["scenes"][1]["pin"]["y"] = json!(0.35);
            latest["mapMarks"][1]["points"][0]["x"] = json!(0.18);
            let merged = resolve(&mut db, &local, &latest, path, choice);
            let chosen = if choice == "local" { &local } else { &latest };
            assert_eq!(merged["assets"], chosen["assets"]);
            assert_eq!(merged["floors"][0]["name"], "Balcony");
            assert_eq!(
                merged["floors"][0]["assetId"],
                chosen["floors"][0]["assetId"]
            );
            assert_eq!(merged["mapMarks"][0]["notes"], "A separate note");
            assert_eq!(
                merged["mapMarks"][0]["points"],
                chosen["mapMarks"][0]["points"]
            );
            assert_eq!(merged["scenes"][0]["pin"], chosen["scenes"][0]["pin"]);
            assert_eq!(merged["scenes"][1], latest["scenes"][1]);
            assert_eq!(merged["mapMarks"][1], latest["mapMarks"][1]);
        }
    }
}

#[test]
fn main_map_replacement_does_not_conflict_with_other_floor_pins() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["assets"] = json!([image(&mut db, "=")]);
    let mut local = save(&mut db, &p);
    let mut latest = local.clone();
    local["locations"][0]["mapId"] = json!("photo");
    latest["mapMarks"][0]["points"][0]["x"] = json!(0.2);
    latest["scenes"][0]["pin"]["x"] = json!(0.3);
    let merged = resolve(&mut db, &local, &latest, Value::Null, "");
    assert_eq!(merged["locations"], local["locations"]);
    assert_eq!(merged["mapMarks"], latest["mapMarks"]);
    assert_eq!(merged["scenes"], latest["scenes"]);
}

#[test]
fn deleting_a_floor_vs_new_and_moved_pins_does_not_delete_new_script() {
    for choice in ["local", "latest"] {
        let mut db = Store::open(":memory:").unwrap();
        let mut local = save(&mut db, &project());
        let mut latest = local.clone();
        local["floors"].as_array_mut().unwrap().remove(0);
        local["mapMarks"].as_array_mut().unwrap().remove(0);
        for field in ["pin", "floorId"] {
            local["scenes"][0].as_object_mut().unwrap().remove(field);
        }
        latest["mapMarks"][0]["points"][0]["x"] = json!(0.78);
        let mut scene = latest["scenes"][0].clone();
        scene["id"] = json!("extra");
        scene["blocks"][0]["id"] = json!("bonus");
        scene["blocks"][0]["text"] = json!("A new scene.");
        latest["scenes"].as_array_mut().unwrap().push(scene);
        let merged = resolve(
            &mut db,
            &local,
            &latest,
            json!(["floors", "loft", "$references"]),
            choice,
        );
        let chosen = if choice == "local" { &local } else { &latest };
        assert_eq!(merged["floors"], chosen["floors"]);
        assert_eq!(merged["mapMarks"], chosen["mapMarks"]);
        assert_eq!(merged["scenes"][0], chosen["scenes"][0]);
        let extra = &merged["scenes"][2];
        assert_eq!(extra["blocks"][0]["text"], "A new scene.");
        assert_eq!(extra["locationId"], "hotel");
        assert_eq!(extra["pin"], chosen["scenes"][0]["pin"]);
        assert_eq!(extra["floorId"], chosen["scenes"][0]["floorId"]);
    }
}

#[test]
fn deleting_a_link_target_can_keep_the_new_annotation_without_the_link() {
    for choice in ["local", "latest"] {
        let mut db = Store::open(":memory:").unwrap();
        let mut local = save(&mut db, &project());
        let mut latest = local.clone();
        local["characters"].as_array_mut().unwrap().pop();
        let mut mark = latest["mapMarks"][0].clone();
        mark["id"] = json!("side");
        mark["label"] = json!("Side entrance");
        mark["link"]["target"] = json!("sam");
        latest["mapMarks"].as_array_mut().unwrap().push(mark);
        let merged = resolve(
            &mut db,
            &local,
            &latest,
            json!(["characters", "sam", "$references"]),
            choice,
        );
        assert_eq!(merged["mapMarks"][3]["label"], "Side entrance");
        assert_eq!(
            merged["mapMarks"][3].get("link").is_some(),
            choice == "latest"
        );
    }
}
