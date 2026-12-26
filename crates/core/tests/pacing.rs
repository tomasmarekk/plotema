use plotema_core::Store;
use serde_json::{Value, json};

fn draft() -> Value {
    let section = |id: &str, target: &str| {
        json!({
            "id":id,"productionNumber":id,"title":id,"heading":"","synopsis":"Private outline","notes":"Private note",
            "status":"draft","blocks":[],"choices":[{"id":format!("to-{target}"),"target":target,
            "label":"Take the other route","condition":"","effect":""}]
        })
    };
    let mut a = section("a", "b");
    a["title"] = json!("=Secret, \"Station\"");
    a["storylineIds"] = json!(["home"]);
    a["blocks"] = json!([
        {"id":"a1","kind":"action","speaker":"","text":"Come home.","timing":{"durationMs":5000}},
        {"id":"a2","kind":"dialogue","speaker":"kit","text":"I will.","timing":{"durationMs":1200,"gapMs":-2000}}
    ]);
    let mut b = section("b", "a");
    b["omitted"] = json!(true);
    b["storylineIds"] = json!(["other"]);
    b["blocks"] = json!([{"id":"b1","kind":"action","speaker":"","text":"Turns away."}]);
    let c = section("c", "c");
    let beat = |id: &str, scene: &str| json!({"id":id,"sceneId":scene,"title":id,"description":"Secret beat","status":"draft"});
    json!({"id":"story","revision":0,"updatedAt":0,"title":"Night train","characters":[
    {"id":"kit","name":"Kit","description":"","color":"#aaccee"}],
    "scenes":[a,b,c],
    "storylines":[
        {"id":"home","title":"Home","color":"#abcdef","summary":"","status":"draft","beats":[beat("b01","a"),beat("b02","a"),beat("b03","c"),beat("b04","")]},
        {"id":"other","title":"Other","color":"#abc123","summary":"","status":"draft","beats":[]}
    ]})
}

fn path() -> Value {
    json!({"route":{"start":"","initial":[],"initialValues":{},"path":["to-b","to-a"]},"scenes":["a","b","a"]})
}

#[test]
fn outline_uses_scene_timing_and_the_union_of_links_and_placed_beats() {
    let mut db = Store::open(":memory:").unwrap();
    let out = db.call("storyPacing", json!({"project":draft()})).unwrap();
    assert_eq!(out["sequence"], json!([0, 2]));
    assert_eq!(
        out["total"],
        json!({"visits":2,"durationMs":5000,"words":4,"estimated":false})
    );
    assert_eq!(
        out["tracks"][0],
        json!({"visits":2,"scenes":2,"beats":3,"words":4,"durationMs":5000,"estimated":false})
    );
    assert_eq!(out["tracks"][1]["visits"], 0);
    assert_eq!(out["scenes"][1]["estimated"], true);
    assert_eq!(out["scenes"][2]["durationMs"], 0);
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn choice_beats_count_only_on_verified_exits_including_on_return_visits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = draft();
    p["scenes"][0]["storylineIds"] = json!([]);
    p["storylines"][0]["beats"]
        .as_array_mut()
        .unwrap()
        .remove(1);
    p["storylines"][0]["beats"][0]["anchor"] = json!({"kind":"choice","id":"to-b"});
    let out = db
        .call("storyPacing", json!({"project":p,"path":path()}))
        .unwrap();
    assert_eq!(
        out["tracks"][0],
        json!({"scenes":1,"visits":1,"beats":1,"words":4,"durationMs":5000,"estimated":false})
    );
    let csv = db
        .call(
            "pacingCsv",
            json!({"project":p,"path":path(),"storylineId":"home"}),
        )
        .unwrap();
    let lines = csv.as_str().unwrap().lines().collect::<Vec<_>>();
    assert!(lines[1].ends_with(r#""home","true","1""#));
    assert!(lines[3].ends_with(r#""home","false","0""#));
    p["scenes"][0]["storylineIds"] = json!(["home"]);
    let out = db
        .call("storyPacing", json!({"project":p,"path":path()}))
        .unwrap();
    assert_eq!(out["tracks"][0]["visits"], 2);
    assert_eq!(out["tracks"][0]["beats"], 1);
    p["scenes"][0]["choices"][0]["condition"] = json!("locked");
    let out = db
        .call("storyPacing", json!({"project":p,"path":path()}))
        .unwrap();
    assert!(out["stop"].is_string());
    assert_eq!(out["tracks"][0]["beats"], 0);
    assert_eq!(out["tracks"][0]["visits"], 1);
}

#[test]
fn visits_count_again_but_beats_do_not_and_playback_keeps_omitted_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let req = json!({"project":draft(),"path":path()});
    let out = db.call("storyPacing", req).unwrap();
    assert_eq!(out["sequence"], json!([0, 1, 0]));
    assert_eq!(out["stop"], Value::Null);
    assert_eq!(out["total"]["words"], 10);
    assert_eq!(
        out["total"]["durationMs"],
        10000 + out["scenes"][1]["durationMs"].as_u64().unwrap()
    );
    assert_eq!(out["total"]["estimated"], true);
    assert_eq!(
        out["tracks"][0],
        json!({"scenes":1,"visits":2,"beats":2,"words":8,"durationMs":10000,"estimated":false})
    );
    assert_eq!(out["tracks"][1]["visits"], 1);
    let csv = db
        .call(
            "pacingCsv",
            json!({"project":draft(),"path":path(),"storylineId":"home"}),
        )
        .unwrap();
    let data = csv.as_str().unwrap();
    assert_eq!(data.lines().count(), 4);
    assert!(data.contains("\"\t=Secret, \"\"Station\"\"\""));
    assert!(
        data.lines()
            .nth(2)
            .unwrap()
            .ends_with("\"home\",\"false\",\"0\"")
    );
    assert!(
        data.lines()
            .nth(3)
            .unwrap()
            .ends_with("\"home\",\"true\",\"2\"")
    );
    assert!(
        !data.contains("Private") && !data.contains("Secret beat") && !data.contains("I will.")
    );
}

#[test]
fn edits_stop_the_trace_and_partial_or_empty_exports_are_refused() {
    let mut db = Store::open(":memory:").unwrap();
    for (reason, sequence) in [
        ("start", json!([])),
        ("locked", json!([0])),
        ("redirected", json!([0, 1])),
    ] {
        let mut p = draft();
        match reason {
            "start" => p["startSceneId"] = json!("c"),
            "locked" => p["scenes"][0]["choices"][0]["condition"] = json!("ready"),
            _ => p["scenes"][1]["choices"][0]["target"] = json!("c"),
        }
        let out = db
            .call("storyPacing", json!({"project":p,"path":path()}))
            .unwrap();
        assert_eq!(out["sequence"], sequence);
        assert_eq!(out["stop"], reason);
        assert!(
            db.call(
                "pacingCsv",
                json!({"project":p,"path":path(),"storylineId":"home"})
            )
            .is_err()
        );
    }
    let mut p = draft();
    assert!(
        db.call("pacingCsv", json!({"project":p,"storylineId":"missing"}))
            .is_err()
    );
    for s in p["scenes"].as_array_mut().unwrap() {
        s["omitted"] = json!(true);
    }
    let out = db.call("storyPacing", json!({"project":p})).unwrap();
    assert_eq!(out["sequence"], json!([]));
    assert!(
        db.call("pacingCsv", json!({"project":p,"storylineId":"home"}))
            .is_err()
    );
}

#[test]
fn a_long_loop_does_not_duplicate_scene_or_track_records() {
    let mut db = Store::open(":memory:").unwrap();
    let route =
        json!({"start":"","initial":[],"initialValues":{},"path":(["to-b","to-a"].repeat(50_000))});
    let mut scenes = ["a", "b"].repeat(50_000);
    scenes.push("a");
    let out = db
        .call(
            "storyPacing",
            json!({"project":draft(),"path":{"route":route,"scenes":scenes}}),
        )
        .unwrap();
    assert_eq!(out["sequence"].as_array().unwrap().len(), 100_001);
    assert_eq!(out["total"]["words"], 300_004);
    assert_eq!(out["tracks"][0]["beats"], 2);
    assert_eq!(out["tracks"][0]["visits"], 50_001);
    assert_eq!(out["scenes"].as_array().unwrap().len(), 3);
    assert!(out.to_string().len() < 210_000);
}

fn anchored() -> Value {
    let mut p = draft();
    p["storylines"][0]["beats"][0]["anchor"] = json!({"kind":"choice","id":"to-b"});
    p["storylines"][0]["beats"][1]["anchor"] = json!({"kind":"line","id":"a1"});
    p
}

fn capture() -> Value {
    json!({"id":"story","revision":1,"name":"Loop","notes":"Private test","route":path()["route"]})
}

fn query() -> Value {
    json!({"id":"story","revision":1,"storylineId":"home"})
}

fn saved(case: &Value) -> Value {
    let mut q = query();
    q["test"] = json!({"testId":case["testId"],"version":case["version"]});
    q
}

fn read(store: &mut Store, payload: &Value) -> Value {
    let data = store.call("scriptStoryPacing", payload.clone()).unwrap();
    let raw = data.to_string();
    for private in [
        "Private",
        "Secret beat",
        "Come home.",
        "I will.",
        "Take the other route",
    ] {
        assert!(!raw.contains(private));
    }
    data
}

#[test]
fn paged_outline_and_saved_path_match_full_with_repeats_gaps_and_choice_anchors() {
    let mut store = Store::open(":memory:").unwrap();
    let p = anchored();
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let case = store.call("storyTestSave", capture()).unwrap();
    assert_eq!(case["scenes"], path()["scenes"]);
    for playing in [false, true] {
        let mut req = json!({"project":p});
        let mut q = query();
        if playing {
            req["path"] = path();
            q = saved(&case);
        }
        let full = store.call("storyPacing", req).unwrap();
        let report = read(&mut store, &q);
        assert_eq!(report["revision"], 1);
        assert_eq!(report["total"], full["total"]);
        assert_eq!(report["track"], full["tracks"][0]);
        assert_eq!(report["stop"], Value::Null);
        assert!(!report.to_string().contains("Station"));
        let sequence = full["sequence"].as_array().unwrap();
        assert_eq!(report["visits"].as_array().unwrap().len(), sequence.len());
        for (i, index) in sequence.iter().enumerate() {
            let size = &full["scenes"][index.as_u64().unwrap() as usize];
            let hits = if i == 0 {
                2
            } else if index == 1 {
                0
            } else {
                1
            };
            assert_eq!(
                report["visits"][i],
                json!({
                    "position":index,"words":size["words"],"durationMs":size["durationMs"],
                    "estimated":size["estimated"],"direct":index == 0,"beats":hits
                })
            );
            q["visit"] = json!(i);
            let detail = read(&mut store, &q);
            assert_eq!(detail["matches"], hits);
            if i == 0 {
                assert_eq!(
                    detail["rows"],
                    json!([
                        {"id":"b01","title":"b01","index":0,"anchor":{"kind":"choice","id":"to-b"}},
                        {"id":"b02","title":"b02","index":1,"anchor":{"kind":"line","id":"a1"}}
                    ])
                );
            } else if hits == 1 {
                assert_eq!(detail["rows"][0]["id"], if playing { "b02" } else { "b03" });
            }
        }
        q["visit"] = json!(sequence.len());
        assert!(store.call("scriptStoryPacing", q).is_err());
    }
}

#[test]
fn paged_pacing_stops_before_an_unverified_exit_and_rechecks_both_versions() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = anchored();
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let first = store.call("storyTestSave", capture()).unwrap();
    let case = store
        .call(
            "storyTestUpdate",
            json!({
                "id":"story","revision":1,"testId":first["testId"],"version":1,
                "name":"New loop","notes":"","recapture":false
            }),
        )
        .unwrap();
    let mut q = saved(&case);
    assert_eq!(read(&mut store, &q)["visits"][0]["beats"], 2);
    let conflict = |store: &mut Store, stale: Value| {
        for args in [json!({}), json!({"visit":0}), json!({"positions":[0]})] {
            let mut request = stale.clone();
            request
                .as_object_mut()
                .unwrap()
                .extend(args.as_object().unwrap().clone());
            assert!(matches!(
                store.call("scriptStoryPacing", request),
                Err(plotema_core::Error::Conflict)
            ));
        }
    };
    conflict(&mut store, saved(&first));
    p["scenes"][0]["choices"][0]["target"] = json!("c");
    let full = store
        .call("storyPacing", json!({"project":p,"path":path()}))
        .unwrap();
    store
        .call(
            "saveScriptChoice",
            json!({"id":"story","revision":1,"position":0,"sceneId":"a",
                "change":{"kind":"update","index":0,"id":"to-b",
                "fields":{"target":"c","label":"Take the other route","condition":"","effect":""}}
            }),
        )
        .unwrap();
    conflict(&mut store, q.clone());
    q["revision"] = json!(2);
    let report = read(&mut store, &q);
    assert_eq!(report["stop"], "redirected");
    assert_eq!(report["total"], full["total"]);
    assert_eq!(report["track"], full["tracks"][0]);
    assert_eq!(report["visits"][0]["beats"], 1);
    q["visit"] = json!(0);
    let detail = read(&mut store, &q);
    assert_eq!(detail["matches"], 1);
    assert_eq!(detail["rows"][0]["id"], "b02");
    q["visit"] = json!(1);
    assert!(store.call("scriptStoryPacing", q).is_err());
}

#[test]
fn paged_pacing_pages_labels_by_position_and_anchors_by_verified_visit() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = anchored();
    for i in 3..=41 {
        let scene = json!({"id":format!("s{i}"),"title":format!("Scene {i}"),"heading":"Private",
            "synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]});
        p["scenes"].as_array_mut().unwrap().push(scene);
    }
    for i in 0..41 {
        let beat = json!({"id":format!("b-last-{i}"),"sceneId":"s41","title":"Farewell",
            "description":"Private","status":"draft"});
        p["storylines"][0]["beats"]
            .as_array_mut()
            .unwrap()
            .push(beat);
    }
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let report = read(&mut store, &query());
    assert_eq!(report["total"]["visits"], 41);
    assert_eq!(report["visits"][40]["position"], 41);
    assert_eq!(report["visits"][40]["beats"], 41);
    let mut q = query();
    q["positions"] = json!([41, 1, 41]);
    assert_eq!(
        read(&mut store, &q),
        json!({"revision":1,"scenes":[
            {"id":"b","title":"b","number":"b","position":1,"omitted":true},
            {"id":"s41","title":"Scene 41","number":null,"position":41,"omitted":false}
        ]})
    );
    let mut q = query();
    q["visit"] = json!(40);
    let first = read(&mut store, &q);
    assert_eq!(first["matches"], 41);
    assert_eq!(first["pageSize"], 40);
    assert_eq!(first["rows"].as_array().unwrap().len(), 40);
    q["offset"] = json!(40);
    assert_eq!(
        read(&mut store, &q),
        json!({"revision":1,"offset":40,"matches":41,
        "pageSize":40,"rows":[{"id":"b-last-40","title":"Farewell","index":44,"anchor":null}]})
    );
    for fields in [
        json!({"positions":[42]}),
        json!({"positions":vec![0;41]}),
        json!({"positions":[0],"visit":0}),
        json!({"offset":0}),
        json!({"storylineId":"unknown"}),
        json!({"path":path()}),
        json!({"scenes":["a"]}),
        json!({"route":path()["route"]}),
    ] {
        let mut bad = query();
        bad.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        assert!(store.call("scriptStoryPacing", bad).is_err());
    }
}

#[test]
fn paged_pacing_reopens_a_saved_route_beyond_the_full_document_limit() {
    let temp = tempfile::tempdir().unwrap();
    let workspace = temp.path().join("workspace.db");
    let mut store = Store::open(&workspace).unwrap();
    let mut p = anchored();
    let full = store
        .call("storyPacing", json!({"project":p,"path":path()}))
        .unwrap();
    let scenes = std::mem::take(p["scenes"].as_array_mut().unwrap());
    let mut data =
        json!({"format":"plotema-script/1","sceneCount":scenes.len(),"project":p}).to_string();
    for mut scene in scenes {
        scene["notes"] = json!("Private".repeat(420_000));
        data.push('\n');
        data.push_str(&scene.to_string());
    }
    assert!(data.len() > 8 * 1024 * 1024);
    store.import_paged(data.as_bytes()).unwrap();
    let mut q = saved(&store.call("storyTestSave", capture()).unwrap());
    drop(store);
    let mut store = Store::open(&workspace).unwrap();
    let report = read(&mut store, &q);
    assert_eq!(report["total"], full["total"]);
    assert_eq!(report["track"], full["tracks"][0]);
    assert!(report.to_string().len() < 1024);
    q["visit"] = json!(2);
    assert_eq!(read(&mut store, &q)["matches"], 1);
}

#[test]
fn paged_pacing_and_both_detail_views_require_current_edit_access() {
    use plotema_core::{Account, Role};
    let users = [("admin", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [admin, writer] = &users;
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &users, action, payload)
    };
    call(admin, "createPagedScript", json!({"project":anchored()})).unwrap();
    let grant = |version, access| {
        json!({"id":"story","version":version,"owner":"admin",
            "members":[{"username":"writer","access":access}]})
    };
    call(admin, "updateProjectAccess", grant(1, "editor")).unwrap();
    let case = call(writer, "storyTestSave", capture()).unwrap();
    let mut labels = saved(&case);
    labels["positions"] = json!([0]);
    let mut detail = saved(&case);
    detail["visit"] = json!(0);
    let requests = [query(), saved(&case), labels, detail];
    for q in &requests {
        call(writer, "scriptStoryPacing", q.clone()).unwrap();
    }
    call(admin, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for q in requests {
        assert_eq!(
            call(writer, "scriptStoryPacing", q).unwrap_err().code(),
            "forbidden"
        );
    }
}
