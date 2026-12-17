use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn call(db: &mut Store, action: &str, request: Value) -> Value {
    db.call(action, request)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn save(db: &mut Store, project: &Value) -> Value {
    call(db, "save", json!({"project":project}))
}

fn scene(id: &str, targets: &[&str]) -> Value {
    let choices = targets
        .iter()
        .map(|to| {
            json!({
                "id":format!("{id}-{to}"),"target":to,"label":"Continue","effect":"","condition":""
            })
        })
        .collect::<Vec<_>>();
    json!({"title":id,"id":id,"heading":"","status":"draft","synopsis":"","notes":"","blocks":[],"choices":choices})
}

fn turn(id: &str, scene: &str) -> Value {
    json!({"id":id,"sceneId":scene,"label":"PRIVATE turning point","description":"PRIVATE context","tone":"tense"})
}

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Bridges","startSceneId":"start",
        "characters":[
            {"id":"a","name":"Oak","description":"","color":"#000000"},
            {"id":"b","name":"Ash","description":"","color":"#ffffff"}
        ],
        "scenes":[scene("outside",&["end"]),scene("start",&["left","right","end"]),
          scene("left",&["end"]),scene("right",&["end"]),scene("end",&[])],
        "relationships":[{"id":"link","from":"a","to":"b","label":"PRIVATE friendship","description":"PRIVATE story",
          "tone":"warm","turns":[turn("one","left"),turn("two","right"),turn("three","")]}]
    })
}

fn turns(p: &mut Value) -> &mut Vec<Value> {
    p["relationships"][0]["turns"].as_array_mut().unwrap()
}

fn find<'a>(p: &'a Value, id: &str) -> &'a Value {
    p["relationships"][0]["turns"]
        .as_array()
        .unwrap()
        .iter()
        .find(|t| t["id"] == id)
        .unwrap()
}

fn paths(db: &mut Store, p: &Value, scene: &str) -> Value {
    call(
        db,
        "relationshipPaths",
        json!({"project":p,"sceneId":scene}),
    )
}

#[test]
fn legacy_relationships_remain_unchanged_and_turns_survive_json_and_history() {
    let mut db = Store::open(":memory:").unwrap();
    let mut old = project();
    let link = old["relationships"][0].as_object_mut().unwrap();
    link.remove("tone");
    link.remove("turns");
    let mut saved = save(&mut db, &old);
    assert_eq!(saved["relationships"], old["relationships"]);
    assert_eq!(
        paths(&mut db, &saved, "end"),
        json!({"variants":[],"truncated":false})
    );
    saved["relationships"] = project()["relationships"].take();
    turns(&mut saved)[0]["tone"] = json!("mixed");
    turns(&mut saved)[1]["tone"] = json!("neutral");
    turns(&mut saved)[2] = json!({"id":"three","description":"","label":"🟢".repeat(240)});
    turns(&mut saved).push(turn("four", ""));
    let updated = save(&mut db, &saved);
    assert_eq!(updated["relationships"], saved["relationships"]);
    let text = call(
        &mut db,
        "export",
        json!({"format":"json","project":updated}),
    );
    let imported = call(&mut db, "import", json!({"format":"json","text":text}));
    assert_eq!(imported["relationships"], saved["relationships"]);
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["relationships"], old["relationships"]);
    let latest = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":3,"fromRevision":2}),
    );
    assert_eq!(latest["relationships"], saved["relationships"]);
}

#[test]
fn invalid_tones_turns_and_unknown_scene_queries_are_rejected() {
    let mut db = Store::open(":memory:").unwrap();
    for (field, bad) in [
        ("tone", "cold"),
        ("label", "   "),
        ("label", "line\nbreak"),
        ("label", &"x".repeat(241)),
        ("id", "one"),
        ("id", "invalid id"),
        ("sceneId", "left"),
        ("sceneId", "absent"),
    ] {
        let mut p = project();
        turns(&mut p)[1][field] = json!(bad);
        for action in ["save", "relationshipPaths"] {
            let mut input = json!({"project":p});
            if action == "relationshipPaths" {
                input["sceneId"] = json!("end");
            }
            assert_eq!(
                db.call(action, input).unwrap_err().code(),
                "invalid",
                "{field} {bad}"
            );
        }
    }
    let mut p = project();
    p["relationships"][0]["tone"] = json!("other");
    assert!(db.call("save", json!({"project":p})).is_err());
    let mut p = project();
    let mut other = p["relationships"][0].clone();
    other["id"] = json!("other");
    p["relationships"].as_array_mut().unwrap().push(other);
    assert!(db.call("save", json!({"project":p})).is_err());
    assert!(
        db.call(
            "relationshipPaths",
            json!({"project":project(),"sceneId":"missing"})
        )
        .is_err()
    );
    assert_eq!(call(&mut db, "list", json!({})), json!([]));
}

#[test]
fn incoming_states_are_last_placed_turns_not_target_changes_or_unreachable_origins() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1]["choices"][0]["condition"] = json!("locked");
    turns(&mut p).extend([turn("invisible", "outside"), turn("arrival", "end")]);
    let expected = json!({"variants":[{"relationshipId":"link","states":[
        {"path":["start-end"]},
        {"turnId":"one","path":["start-left","left-end"]},
        {"turnId":"two","path":["start-right","right-end"]}
    ]}],"truncated":false});
    assert_eq!(paths(&mut db, &p, "end"), expected);
    assert!(
        db.call("play", json!({"project":p,"path":["start-left"]}))
            .is_err()
    );
    for id in ["start", "outside", "left", "right"] {
        assert_eq!(
            paths(&mut db, &p, id),
            json!({"variants":[],"truncated":false})
        );
    }
    turns(&mut p).push(turn("initial", "start"));
    let report = paths(&mut db, &p, "end");
    assert_eq!(
        report["variants"][0]["states"][0],
        json!({"turnId":"initial","path":["start-end"]})
    );
    p["scenes"][1] = scene("start", &["left"]);
    assert_eq!(
        paths(&mut db, &p, "end"),
        json!({"variants":[],"truncated":false})
    );
}

fn checked(db: &mut Store, p: &Value, target: &str) -> Value {
    call(
        db,
        "relationshipPaths",
        json!({"project":p,"sceneId":target,"playable":true}),
    )
}

#[test]
fn blocked_shortcuts_keep_the_first_failed_step_and_the_shortest_playable_detour() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][3] = scene("right", &["end", "left"]);
    p["scenes"][3]["choices"][1]["effect"] = json!("key");
    let exit = &mut p["scenes"][2]["choices"][0];
    exit["condition"] = json!("key");
    exit["prior"] = json!({"mode":"all","tests":[{"choice":"start-right","taken":true}]});
    let report = checked(&mut db, &p, "end");
    assert_eq!(
        report,
        json!({"truncated":false,"variants":[{"relationshipId":"link","states":[
            {"path":["start-end"],"status":"playable"},
            {"turnId":"one","path":["start-left","left-end"],"blockedAt":1,"status":"playable",
            "alternative":["start-right","right-left","left-end"]},
            {"turnId":"two","path":["start-right","right-end"],"status":"playable"}
        ]}]})
    );
    for row in report["variants"][0]["states"].as_array().unwrap() {
        let path = row.get("alternative").unwrap_or(&row["path"]);
        let frame = call(&mut db, "play", json!({"project":p,"path":path}));
        assert_eq!(frame["sceneId"], "end");
    }
    // A reachable scene via another origin does not unlock this one.
    p["scenes"][3]["choices"][1]["effect"] = json!("");
    let report = checked(&mut db, &p, "end");
    assert_eq!(
        report["variants"][0]["states"][1],
        json!({
            "path":["start-left","left-end"],"turnId":"one","blockedAt":1,"status":"locked"
        })
    );
    assert_eq!(report["truncated"], false);

    // All three arrivals now have the exact same gameplay state. The last
    // turn still distinguishes the longer route from the direct one.
    p["scenes"][1]["choices"][0]["condition"] = json!("never");
    p["scenes"][2] = scene("left", &["end"]);
    let restored = checked(&mut db, &p, "end");
    assert_eq!(
        restored["variants"][0]["states"][1],
        json!({
            "turnId":"one","path":["start-left","left-end"],"status":"playable",
            "blockedAt":0,"alternative":["start-right","right-left","left-end"]
        })
    );
}

#[test]
fn checked_arrivals_keep_identical_game_states_separate_and_include_return_visits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1] = scene("start", &["start", "right", "end"]);
    p["scenes"][1]["choices"][0]["condition"] = json!("never");
    p["scenes"][3] = scene("right", &["left"]);
    p["scenes"][2] = scene("left", &["start"]);
    turns(&mut p).push(turn("return", "start"));
    let report = checked(&mut db, &p, "start");
    let states = &report["variants"][0]["states"];
    assert_eq!(states[0], json!({"path":[],"status":"playable"}));
    assert_eq!(states[1]["status"], "locked");
    assert_eq!(
        states[2],
        json!({"turnId":"one","path":["start-right","right-left","left-start"],"status":"playable"})
    );
    // Focus includes a single origin and ignores unrelated relationships.
    let req = json!({"project":p,"sceneId":"right","playable":true,"relationshipId":"link"});
    let focused = call(&mut db, "relationshipPaths", req);
    assert_eq!(
        focused["variants"][0]["states"],
        json!([{"turnId":"return","status":"playable","path":["start-right"]}])
    );
    assert!(
        db.call(
            "relationshipPaths",
            json!({"project":p,"sceneId":"end","relationshipId":"missing"})
        )
        .is_err()
    );
}

#[test]
fn numeric_gates_once_only_choices_and_exhaustion_do_not_confuse_absence_with_a_limit() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["variables"] = json!([{"id":"time","kind":"number","name":"Time","description":"","min":0,"max":100000,"initial":0}]);
    p["scenes"][1] = scene("start", &["left", "end", "start"]);
    p["scenes"][1]["choices"][2]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"time","op":"add","value":1}]});
    p["scenes"][1]["choices"][0]["logic"] =
        json!({"mode":"all","tests":[{"variable":"time","op":"eq","value":2}],"effects":[]});
    let report = checked(&mut db, &p, "end");
    assert_eq!(report["truncated"], false);
    assert_eq!(
        report["variants"][0]["states"][1]["alternative"],
        json!(["start-start", "start-start", "start-left", "left-end"])
    );
    p["scenes"][1]["choices"][2]["once"] = json!(true);
    assert_eq!(
        checked(&mut db, &p, "end")["variants"][0]["states"][1]["status"],
        "locked"
    );
    p["scenes"][1]["choices"][2]["once"] = json!(false);
    p["scenes"][1]["choices"][0]["logic"]["tests"][0]["value"] = json!(100000);
    let report = checked(&mut db, &p, "end");
    assert_eq!(report["truncated"], true);
    assert_eq!(report["variants"][0]["states"][0]["status"], "playable");
    assert_eq!(report["variants"][0]["states"][1]["status"], "unknown");
    assert_eq!(report["variants"][0]["states"][1]["blockedAt"], 0);
}

#[test]
fn initial_entry_and_later_loops_have_distinct_incoming_relationships() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1] = scene("start", &["left", "start", "end"]);
    p["scenes"][2] = scene("left", &["start"]);
    turns(&mut p).push(turn("return", "start"));
    let result = paths(&mut db, &p, "start");
    assert_eq!(
        result,
        json!({"variants":[{"relationshipId":"link","states":[
        {"path":[]},{"turnId":"return","path":["start-start"]},
        {"turnId":"one","path":["start-left","left-start"]}
    ]}],"truncated":false})
    );
    assert_eq!(paths(&mut db, &p, "end")["variants"], json!([]));
    turns(&mut p).pop();
    assert_eq!(
        paths(&mut db, &p, "end")["variants"][0]["states"],
        json!([
            {"path":["start-end"]},{"turnId":"one","path":["start-left","left-start","start-end"]}
        ])
    );
    p["scenes"][4] = scene("end", &["end"]);
    turns(&mut p).push(turn("again", "end"));
    assert_eq!(
        paths(&mut db, &p, "end")["variants"][0]["states"][1],
        json!({"turnId":"again","path":["start-end","end-end"]})
    );
}

#[test]
fn exports_and_runtime_exclude_relationship_content() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][2]["blocks"] =
        json!([{"id":"line","kind":"dialogue","speaker":"a","text":"Hello."}]);
    for format in ["fdx", "fountain", "csv"] {
        let out = call(&mut db, "export", json!({"project":p,"format":format}));
        let text = out.as_str().unwrap();
        assert!(text.contains("Hello."));
        assert!(!text.contains("PRIVATE"));
    }
    let options = json!({"startSceneId":"","reachableOnly":false,"audio":false,"directions":true,
        "locales":[],"allowFallback":true,"requireFinal":true});
    let build = call(
        &mut db,
        "runtimeBuild",
        json!({"project":p,"options":options,"emit":true}),
    );
    assert!(build["content"].as_str().unwrap().contains("Hello."));
    let playback = call(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":options,"locale":"","path":["start-left"]}),
    );
    for result in [build, playback, paths(&mut db, &p, "end")] {
        assert!(!result.to_string().contains("PRIVATE"));
    }
}

#[test]
fn relationship_queries_require_editor_access_on_an_active_project() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    let req = json!({"project":project(),"sceneId":"end"});
    let action = "relationshipPaths";
    assert_eq!(
        db.workspace_call(Some(&users[2]), action, req.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    db.managed_call(&users[0], &users, "save", json!({"project":project()}))
        .unwrap();
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        db.managed_call(&users[0],&users,"updateProjectAccess",json!({
            "id":"p","version":version,"owner":"admin","members":[{"username":"writer","access":access}]
        })).unwrap();
        let response = db.managed_call(&users[1], &users, action, req.clone());
        if access == "editor" {
            assert_eq!(response.unwrap()["variants"][0]["relationshipId"], "link");
        } else {
            assert_eq!(response.unwrap_err().code(), "forbidden");
        }
    }
    db.managed_call(&users[0], &users, "archive", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(
        db.managed_call(&users[0], &users, action, req)
            .unwrap_err()
            .code(),
        "forbidden"
    );
}

fn merge(
    original: &Value,
    local: &Value,
    latest: &Value,
    path: Option<Value>,
    side: &str,
) -> Value {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, original);
    let mut head = latest.clone();
    head["revision"] = json!(1);
    let saved = save(&mut db, &head);
    let mut req = json!({"project":local,"latestRevision":2});
    req["project"]["revision"] = json!(1);
    let preview = call(&mut db, "mergePreview", req.clone());
    assert!(preview["problem"].is_null(), "{preview}");
    let conflicts = preview["conflicts"].as_array().unwrap();
    if let Some(expected) = path {
        assert_eq!(conflicts.len(), 1, "{preview}");
        let conflict = &conflicts[0];
        assert_eq!(conflict["path"], expected);
        assert!(db.call("mergeApply", req.clone()).is_err());
        assert_eq!(call(&mut db, "get", json!({"id":"p"})), saved);
        if side == "custom" {
            assert_eq!(conflict["editable"], true);
            req["resolutions"] = json!([{"id":conflict["id"],"side":side,"text":"United"}]);
        } else {
            req["resolutions"] = json!([{"id":conflict["id"],"side":side}]);
        }
    } else {
        assert!(conflicts.is_empty(), "{preview}");
    }
    let resolved = call(&mut db, "mergePreview", req.clone());
    assert!(resolved["problem"].is_null(), "{resolved}");
    let merged = call(&mut db, "mergeApply", req);
    assert_eq!(merged["relationships"], resolved["result"]["relationships"]);
    if merged == saved {
        assert_eq!(merged["revision"], 2);
    } else {
        assert_eq!(merged["revision"], 3);
    }
    merged
}

#[test]
fn disjoint_relationship_turn_edits_and_scene_assignments_merge_by_stable_id() {
    let p = project();
    let mut left = p.clone();
    let mut right = p.clone();
    left["relationships"][0]["tone"] = json!("mixed");
    turns(&mut left).reverse();
    turns(&mut left)[2]["label"] = json!("Allies");
    turns(&mut left)[0]["sceneId"] = json!("outside");
    turns(&mut right)[0]["description"] = json!("Temporary");
    turns(&mut right)[1]["tone"] = json!("warm");
    let result = merge(&p, &left, &right, None, "");
    assert_eq!(result["relationships"][0]["tone"], "mixed");
    assert_eq!(find(&result, "three")["sceneId"], "outside");
    assert_eq!(find(&result, "two")["tone"], "warm");
    assert_eq!(find(&result, "one")["description"], "Temporary");
    assert_eq!(find(&result, "one")["label"], "Allies");
    assert_eq!(result["relationships"][0]["turns"][0]["id"], "three");
    turns(&mut right)[0]["label"] = json!("Friends");
    let result = merge(
        &p,
        &left,
        &right,
        Some(json!(["relationships", "link", "turns", "one", "label"])),
        "custom",
    );
    assert_eq!(find(&result, "one")["label"], "United");
}

#[test]
fn concurrent_additions_at_one_scene_keep_both_drafts_and_resolve_only_the_placement() {
    let mut p = project();
    p["relationships"][0]
        .as_object_mut()
        .unwrap()
        .remove("turns");
    let mut left = p.clone();
    let mut right = p.clone();
    left["relationships"][0]["turns"] = json!([turn("one", "left"), turn("third", "end")]);
    right["relationships"][0]["turns"] = json!([turn("two", "left"), turn("fourth", "start")]);
    for (side, winner, loser) in [("local", "one", "two"), ("latest", "two", "one")] {
        let merged = merge(
            &p,
            &left,
            &right,
            Some(json!(["relationships", "link", "turns", "$placement"])),
            side,
        );
        assert_eq!(find(&merged, winner)["sceneId"], "left");
        assert!(find(&merged, loser).get("sceneId").is_none());
        assert_eq!(find(&merged, "third")["sceneId"], "end");
        assert_eq!(find(&merged, "fourth")["sceneId"], "start");
    }
    turns(&mut right)[0]["sceneId"] = json!("right");
    assert_eq!(
        merge(&p, &left, &right, None, "")["relationships"][0]["turns"]
            .as_array()
            .unwrap()
            .len(),
        4
    );
}

#[test]
fn competing_moves_resolve_contiguous_placements_without_losing_other_edits() {
    let p = project();
    let mut left = p.clone();
    let mut right = p.clone();
    turns(&mut left)[0]["sceneId"] = json!("end");
    turns(&mut left)[1]["label"] = json!("New label");
    turns(&mut right)[1]["sceneId"] = json!("end");
    turns(&mut right)[2]["sceneId"] = json!("right");
    turns(&mut right)[0]["tone"] = json!("neutral");
    for (side, winner) in [("local", &left), ("latest", &right)] {
        let merged = merge(
            &p,
            &left,
            &right,
            Some(json!(["relationships", "link", "turns", "$placement"])),
            side,
        );
        assert_eq!(find(&merged, "one")["tone"], "neutral");
        assert_eq!(find(&merged, "two")["label"], "New label");
        for id in ["one", "two", "three"] {
            let position = |p: &Value| {
                find(p, id)["sceneId"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned()
            };
            assert_eq!(position(&merged), position(winner));
        }
    }
    let mut right = p.clone();
    turns(&mut right)[0]["sceneId"] = json!("start");
    let result = merge(
        &p,
        &left,
        &right,
        Some(json!(["relationships", "link", "turns", "one", "sceneId"])),
        "latest",
    );
    assert_eq!(find(&result, "one")["sceneId"], "start");
}

#[test]
fn deleted_scene_and_edited_turn_reconcile_in_both_directions() {
    let mut p = project();
    turns(&mut p)[0]["sceneId"] = json!("outside");
    let mut deleted = p.clone();
    deleted["scenes"].as_array_mut().unwrap().remove(0);
    turns(&mut deleted)[0]
        .as_object_mut()
        .unwrap()
        .remove("sceneId");
    turns(&mut deleted)[1]["tone"] = json!("warm");
    let mut kept = p.clone();
    turns(&mut kept)[0]["label"] = json!("Rescued");
    turns(&mut kept)[2]["description"] = json!("Future");
    for (local, latest) in [(&deleted, &kept), (&kept, &deleted)] {
        for (side, winner) in [("local", local), ("latest", latest)] {
            let merged = merge(
                &p,
                local,
                latest,
                Some(json!(["scenes", "outside", "$references"])),
                side,
            );
            assert_eq!(merged["scenes"], winner["scenes"]);
            assert_eq!(
                find(&merged, "one")["sceneId"],
                find(winner, "one")["sceneId"]
            );
            assert_eq!(find(&merged, "one")["label"], "Rescued");
            assert_eq!(find(&merged, "two")["tone"], "warm");
            assert_eq!(find(&merged, "three")["description"], "Future");
        }
    }
}

#[test]
fn a_turn_added_to_a_deleted_scene_survives_as_an_unplaced_draft() {
    for new_relationship in [false, true] {
        let mut p = project();
        let mut kept = p.clone();
        turns(&mut kept).push(turn("new", "outside"));
        if new_relationship {
            p["relationships"] = json!([]);
        }
        let mut deleted = p.clone();
        deleted["scenes"].as_array_mut().unwrap().remove(0);
        for (side, winner) in [("local", &deleted), ("latest", &kept)] {
            let merged = merge(
                &p,
                &deleted,
                &kept,
                Some(json!(["scenes", "outside", "$references"])),
                side,
            );
            assert_eq!(merged["scenes"], winner["scenes"]);
            let added = find(&merged, "new");
            assert_eq!(added["label"], "PRIVATE turning point");
            if side == "local" {
                assert!(added.get("sceneId").is_none());
            } else {
                assert_eq!(added["sceneId"], "outside");
            }
        }
    }
}

#[test]
fn repeated_convergences_cap_observations_and_signal_partial_results() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["relationships"] = Value::Array(
        (0..270)
            .map(|i| {
                json!({
                    "id":format!("r{i}"),"from":"a","to":"b","label":"","description":"",
                    "turns":[turn(&format!("t{i}"),"left")]
                })
            })
            .collect(),
    );
    let result = paths(&mut db, &p, "end");
    assert_eq!(result["truncated"], true);
    assert_eq!(result["variants"].as_array().unwrap().len(), 256);
    assert_eq!(result["variants"][255]["relationshipId"], "r255");
    let mut chain = Vec::new();
    for i in 0..1000 {
        let source = format!("s{i}");
        let target = format!("s{}", i + 1);
        chain.push(scene(&source, &[&target]));
    }
    chain.push(scene("s1000", &["start"]));
    p["scenes"].as_array_mut().unwrap().extend(chain);
    p["startSceneId"] = json!("s0");
    p["relationships"].as_array_mut().unwrap().truncate(20);
    let result = paths(&mut db, &p, "end");
    assert_eq!(result["truncated"], true);
    let results = result["variants"].as_array().unwrap();
    assert_eq!(results.len(), 20);
    let paths = results
        .iter()
        .flat_map(|v| v["states"].as_array().unwrap())
        .filter_map(|s| s["path"].as_array())
        .collect::<Vec<_>>();
    assert!(paths.iter().map(|p| p.len()).sum::<usize>() <= 32_000);
    assert!(paths.len() < 40);
    assert_eq!(result["variants"][19]["states"][1]["turnId"], "t19");
}
