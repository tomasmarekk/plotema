use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn scene(id: &str, choices: &[(&str, &str)]) -> Value {
    let choices: Vec<_> = choices.iter().map(|(key, target)| {
        json!({"id":key,"target":target,"label":key,"condition":"","effect":""})
    }).collect();
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"",
        "status":"draft","blocks":[],"choices":choices})
}

fn project(scenes: Vec<Value>) -> Value {
    json!({"id":"story","revision":0,"updatedAt":0,"title":"Night train",
        "characters":[],"scenes":scenes})
}

fn path(report: &Value, row: &Value) -> Vec<String> {
    let mut i = row["witness"].as_u64().unwrap() as usize;
    let mut ids = Vec::new();
    while i != 0 {
        let step = &report["routes"][i];
        let parent = step["parent"].as_u64().unwrap() as usize;
        assert!(parent < i);
        ids.push(step["choice"].as_str().unwrap().to_owned());
        i = parent;
    }
    ids.reverse();
    ids
}

// Check every example by replaying the complete story state, including
// assignments the search could discard and unexpired history tokens.
fn report(p: &Value, id: &str) -> Value {
    let mut store = Store::open(":memory:").unwrap();
    let out = store
        .call("choicePaths", json!({"project":p,"choiceId":id}))
        .unwrap();
    for row in out["examples"].as_array().unwrap() {
        let ids = path(&out, row);
        let frame = store.call("play", json!({"project":p,"path":ids})).unwrap();
        let scene = p["scenes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == frame["sceneId"])
            .unwrap();
        let choice = scene["choices"]
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["id"] == id)
            .unwrap();
        assert_eq!(
            frame["available"].as_array().unwrap().contains(&json!(id)),
            row["allowed"].as_bool().unwrap()
        );
        for (i, v) in row["values"].as_array().unwrap().iter().enumerate() {
            let key = choice["logic"]["tests"][i]["variable"].as_str().unwrap();
            assert_eq!(v, &frame["values"][key]);
        }
    }
    out
}

fn loop_project(max: usize) -> Value {
    let mut p = project(vec![
        scene("hall", &[("tick", "hall"), ("board", "end")]),
        scene("end", &[]),
    ]);
    p["variables"] = json!([{"id":"time","kind":"number","name":"Time","description":"","min":0,"max":max,"initial":0}]);
    let c = &mut p["scenes"][0]["choices"];
    c[0]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"time","op":"add","value":1}]});
    c[1]["logic"] = json!({"mode":"any","tests":[{"variable":"time","op":"eq","value":max},{"variable":"time","op":"lt","value":1}],"effects":[]});
    p
}

#[test]
fn values_before_a_clamped_loop_and_first_shortest_examples_survive_grouping() {
    let p = loop_project(4);
    let r = report(&p, "board");
    assert_eq!(r["complete"], true);
    assert_eq!(r["available"], 2);
    assert_eq!(r["locked"], 1);
    let rows = r["examples"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert!(path(&r, &rows[0]).is_empty());
    assert_eq!(rows[0]["checks"]["tests"], json!([false, true]));
    assert_eq!(rows[0]["variablesPass"], true);
    assert_eq!(rows[1]["values"], json!([1, 1]));
    assert_eq!(rows[1]["variablesPass"], false);
    assert_eq!(path(&r, &rows[2]), vec!["tick"; 4]);
    assert_eq!(r["routes"].as_array().unwrap().len(), 5);
    assert_eq!(report(&p, "board"), r);
}

#[test]
fn independent_conditions_can_be_possible_without_ever_passing_together() {
    let mut p = loop_project(3);
    p["scenes"][0]["choices"][1]["logic"]["mode"] = json!("all");
    let r = report(&p, "board");
    assert_eq!(r["possible"]["tests"], json!([true, true]));
    assert_eq!(r["locked"], 3);
    assert_eq!(r["available"], 0);
    assert_eq!(r["complete"], true);
}

#[test]
fn flag_prior_and_consumed_checks_remain_independent_for_any_mode() {
    let mut p = project(vec![
        scene("unused", &[("shortcut", "gate")]),
        scene(
            "intro",
            &[("pass", "gate"), ("ticket", "gate"), ("sneak", "gate")],
        ),
        scene("gate", &[("board", "gate")]),
    ]);
    p["startSceneId"] = json!("intro");
    let c = &mut p["scenes"][1]["choices"];
    c[1]["effect"] = json!("paid");
    c[2]["effect"] = json!("paid");
    let c = &mut p["scenes"][2]["choices"][0];
    c["once"] = json!(true);
    c["condition"] = json!("paid");
    c["prior"] = json!({"mode":"any","tests":[{"choice":"ticket","taken":true},{"choice":"pass","taken":true}]});
    let r = report(&p, "board");
    assert_eq!(r["complete"], true);
    assert_eq!(r["available"], 1);
    assert_eq!(r["locked"], 3);
    let rows = &r["examples"];
    assert_eq!(rows[0]["checks"]["flag"], false);
    assert_eq!(rows[0]["priorPass"], true);
    assert_eq!(rows[1]["checks"]["prior"], json!([true, false]));
    assert_eq!(path(&r, &rows[1]), vec!["ticket"]);
    assert_eq!(rows[2]["priorPass"], false);
    assert_eq!(path(&r, &rows[3]), vec!["ticket", "board"]);
    assert_eq!(rows[3]["checks"]["unused"], false);
    let empty = report(&p, "shortcut");
    assert_eq!(empty["complete"], true);
    assert_eq!(empty["examples"], json!([]));
    assert_eq!(empty["possible"], Value::Null);
}

#[test]
fn report_limit_reserves_space_for_a_late_success_without_losing_counts() {
    let mut p = project(vec![scene("hub", &[("leave", "end")]), scene("end", &[])]);
    let mut prior = vec![];
    for i in 0..7 {
        let id = format!("ask{i}");
        p["scenes"][0]["choices"].as_array_mut().unwrap().push(
            json!({"id":id,"label":id,"target":"hub","condition":"","effect":"","once":true}),
        );
        prior.push(json!({"choice":id,"taken":true}));
    }
    p["scenes"][0]["choices"][0]["prior"] = json!({"mode":"all","tests":prior});
    let r = report(&p, "leave");
    assert_eq!(r["complete"], true);
    assert_eq!(r["locked"], 127);
    assert_eq!(r["available"], 1);
    assert_eq!(r["examples"].as_array().unwrap().len(), 65);
    assert_eq!(r["examples"][64]["allowed"], true);
    assert_eq!(path(&r, &r["examples"][64]).len(), 7);
}

#[test]
fn cutoff_keeps_witnesses_but_unrelated_cycles_do_not_spend_the_budget() {
    let mut p = loop_project(100_000);
    let r = report(&p, "board");
    assert_eq!(r["complete"], false);
    assert_eq!(r["available"], 1);
    assert_eq!(r["locked"], 1);
    p["scenes"]
        .as_array_mut()
        .unwrap()
        .push(scene("side", &[("outside", "end")]));
    let r = report(&p, "outside");
    assert_eq!(r["complete"], true);
    assert_eq!(r["states"], 1);
}

#[test]
fn unknown_targets_invalid_projects_and_simulated_start_overrides_are_rejected() {
    let p = loop_project(2);
    let mut store = Store::open(":memory:").unwrap();
    for req in [
        json!({"project":p,"choiceId":"absent"}),
        json!({"project":p,"choiceId":"board","initialValues":{"time":1}}),
        json!({"project":p,"choiceId":"board","start":"hall"}),
        json!({"project":{},"choiceId":"board"}),
    ] {
        assert_eq!(
            store.call("choicePaths", req).unwrap_err().code(),
            "invalid"
        );
    }
}

#[test]
fn managed_project_access_and_reviewer_restrictions_apply_to_choice_analysis() {
    let mut p = project(vec![scene("start", &[("retry", "start")])]);
    p["storylines"] = json!([{"id":"plot","title":"Plot","color":"#abcd12","summary":"","status":"draft","beats":[]}]);
    check_access("beatCoverage", &p, json!({"project":p}));
    check_access("storyPacing", &p, json!({"project":p}));
    check_access("pacingCsv", &p, json!({"project":p,"storylineId":"plot"}));
    check_access(
        "planPath",
        &p,
        json!({"project":p, "stops":[{"choice":"retry"}]}),
    );
    check_access(
        "scriptPlanPath",
        &p,
        json!({"id":"story","revision":1,"stops":[{"choice":"retry"}]}),
    );
    check_access(
        "scriptCards",
        &p,
        json!({"id":"story","revision":1,"offset":0,"planning":true}),
    );
    check_access("sceneLeadIns", &p, json!({"project":p,"sceneId":"start"}));
    check_access("choicePaths", &p, json!({"project":p, "choiceId":"retry"}));
    check_access(
        "scriptPath",
        &p,
        request(&p, &["retry"], &["start", "start"], 0),
    );
}

fn check_access(name: &str, p: &Value, req: Value) {
    let mut db = Store::open(":memory:").unwrap();
    let accounts = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [owner, writer, reader] = &accounts;
    assert_eq!(
        db.workspace_call(Some(reader), name, req.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        db.managed_call(actor, &accounts, action, payload)
    };
    assert_eq!(
        call(writer, name, req.clone()).unwrap_err().code(),
        "forbidden"
    );
    let create = if req.get("project").is_some() {
        "save"
    } else {
        "createPagedScript"
    };
    call(owner, create, json!({"project":p})).unwrap();
    let grant = |version, access| json!({"id":"story","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    call(writer, name, req.clone()).unwrap();
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for actor in [writer, reader] {
        assert_eq!(
            call(actor, name, req.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    call(owner, "archive", json!({"id":"story","revision":1})).unwrap();
    assert_eq!(call(owner, name, req).unwrap_err().code(), "forbidden");
}

fn request(p: &Value, path: &[&str], scenes: &[&str], visit: usize) -> Value {
    json!({"project":p, "route":{"start":"","initial":[],"initialValues":{},"path":path},"scenes":scenes,"visit":visit})
}

#[test]
fn script_path_keeps_repeated_visits_separate_and_matches_playback() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(4);
    p["scenes"][0]["choices"][1]["condition"] = json!("paid");
    p["scenes"][0]["choices"][1]["prior"] =
        json!({"mode":"all","tests":[{"choice":"tick","taken":true}]});
    let scenes = ["hall", "hall", "hall", "end"];
    let path = ["tick", "tick", "board"];
    for visit in 0..=path.len() {
        let mut req = request(&p, &path, &scenes, visit);
        req["route"]["initialValues"] = json!({"time":2});
        req["route"]["initial"] = json!(["paid"]);
        let report = db.call("scriptPath", req).unwrap();
        assert_eq!(report["through"], 3);
        assert!(report["stop"].is_null());
        let play=db.call("play",json!({"project":p,"path":&path[..visit],"initial":["paid"],"initialValues":{"time":2}})).unwrap();
        assert_eq!(report["menu"]["visit"], visit);
        for key in ["blocked", "available", "values"] {
            assert_eq!(report["menu"][key], play[key]);
        }
    }
}

#[test]
fn paged_story_path_stops_at_the_same_visit_as_full_after_script_changes() {
    let p = project(vec![
        scene("a", &[("visit", "b")]),
        scene("b", &[("repeat", "b"), ("leave", "c")]),
        scene("c", &[]),
        scene("elsewhere", &[]),
    ]);
    let request = request(&p, &["visit", "repeat", "leave"], &["a", "b", "b", "c"], 3);
    for (reason, through) in [
        ("start", -1),
        ("missing", 2),
        ("moved", 2),
        ("locked", 2),
        ("redirected", 2),
    ] {
        let mut db = Store::open(":memory:").unwrap();
        let mut next = db.call("save", json!({"project":p})).unwrap();
        let test = db
            .call(
                "storyTestSave",
                json!({"id":"story","revision":1,"name":"Loop",
            "notes":"Private reminder","route":request["route"]}),
            )
            .unwrap();
        match reason {
            "start" => next["startSceneId"] = json!("elsewhere"),
            "missing" => {
                next["scenes"][1]["choices"]
                    .as_array_mut()
                    .unwrap()
                    .remove(1);
            }
            "moved" => {
                let choice = next["scenes"][1]["choices"]
                    .as_array_mut()
                    .unwrap()
                    .remove(1);
                next["scenes"][3]["choices"] = json!([choice]);
            }
            "locked" => next["scenes"][1]["choices"][1]["condition"] = json!("ticket"),
            _ => next["scenes"][1]["choices"][1]["target"] = json!("a"),
        }
        let mut full = request.clone();
        full["project"] = next.clone();
        let expected = db.call("scriptPath", full).unwrap();
        assert_eq!(expected["stop"], reason);
        assert_eq!(expected["through"], through);
        db.call(
            "expandScript",
            json!({"id":"story","revision":1,"project":next}),
        )
        .unwrap();
        let q = json!({"id":"story","revision":2,
            "test":{"testId":test["testId"],"version":test["version"]}});
        let report = db.call("scriptStoryPath", q.clone()).unwrap();
        assert_eq!(
            report,
            json!({"revision":2,"through":through,"stop":reason})
        );
        let mut stale = q;
        stale["revision"] = json!(1);
        assert_eq!(
            db.call("scriptStoryPath", stale).unwrap_err().code(),
            "conflict"
        );
    }
}

#[test]
fn paged_story_path_checks_the_exact_saved_version_and_initial_conditions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(4);
    p["startSceneId"] = json!("end");
    p["scenes"][0]["choices"][1]["condition"] = json!("paid");
    p["scenes"][0]["choices"][1]["prior"] =
        json!({"mode":"all","tests":[{"choice":"tick","taken":true}]});
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let route = json!({"start":"hall","path":["tick","tick","board"],"initial":["paid"],"initialValues":{"time":2}});
    let test = db
        .call(
            "storyTestSave",
            json!({"id":"story","revision":1,"name":"With a ticket",
        "notes":"Private reminder","route":route}),
        )
        .unwrap();
    let mut q = json!({"id":"story","revision":1,"test":{"testId":test["testId"],"version":1}});
    let expected = json!({"revision":1,"through":3,"stop":null});
    assert_eq!(db.call("scriptStoryPath", q.clone()).unwrap(), expected);
    for fields in [
        json!({"route":route}),
        json!({"scenes":["hall"]}),
        json!({"visit":2}),
        json!({"test":null}),
        json!({"test":[test["testId"],1]}),
    ] {
        let mut bad = q.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        assert_eq!(
            db.call("scriptStoryPath", bad).unwrap_err().code(),
            "invalid"
        );
    }
    db.call(
        "storyTestUpdate",
        json!({"id":"story","revision":1,"testId":test["testId"],
        "version":1,"name":"Same route","notes":"","recapture":false}),
    )
    .unwrap();
    assert_eq!(
        db.call("scriptStoryPath", q.clone()).unwrap_err().code(),
        "conflict"
    );
    q["test"]["version"] = json!(2);
    assert_eq!(db.call("scriptStoryPath", q).unwrap(), expected);
}

#[test]
fn paged_story_path_at_the_test_limit_returns_only_the_verified_position() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project(vec![scene("hall", &[("tick", "hall")])]);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let capture = |count| {
        json!({"id":"story","revision":1,"name":"Loop","notes":"",
        "route":{"start":"","initial":[],"initialValues":{},"path":vec!["tick";count]}})
    };
    for count in [0, 10_000] {
        let test = db.call("storyTestSave", capture(count)).unwrap();
        let q = json!({"id":"story","revision":1,"test":{"testId":test["testId"],"version":1}});
        assert_eq!(
            db.call("scriptStoryPath", q).unwrap(),
            json!({"revision":1,"through":count,"stop":null})
        );
    }
    assert_eq!(
        db.call("storyTestSave", capture(10_001))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn editing_a_route_stops_at_the_first_invalid_step_and_keeps_earlier_visits_inspectable() {
    let mut p = project(vec![
        scene("a", &[("visit", "b")]),
        scene("b", &[("repeat", "b"), ("leave", "c")]),
        scene("c", &[]),
    ]);
    p["scenes"][1]["choices"][0]["once"] = json!(true);
    let mut db = Store::open(":memory:").unwrap();
    for (id, expected, reason) in [
        ("gone", "b", "missing"),
        ("repeat", "b", "locked"),
        ("visit", "b", "moved"),
        ("leave", "b", "redirected"),
    ] {
        for visit in [0, 3] {
            let report = db
                .call(
                    "scriptPath",
                    request(
                        &p,
                        &["visit", "repeat", id],
                        &["a", "b", "b", expected],
                        visit,
                    ),
                )
                .unwrap();
            assert_eq!(report["through"], 2);
            assert_eq!(report["stop"], reason);
            assert_eq!(report["menu"]["visit"], visit.min(2));
            if visit > 0 {
                assert_eq!(report["menu"]["blocked"][0]["consumed"], true);
                assert_eq!(report["menu"]["available"], json!(["leave"]));
            }
        }
    }
}

#[test]
fn script_path_detects_entry_changes_and_rejects_malformed_requests() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(3);
    p["startSceneId"] = json!("end");
    let mut req = request(&p, &["tick"], &["hall", "hall"], 0);
    assert_eq!(
        db.call("scriptPath", req.clone()).unwrap(),
        json!({"through":-1,"stop":"start","menu":null})
    );
    req["route"]["start"] = json!("hall");
    assert_eq!(db.call("scriptPath", req.clone()).unwrap()["through"], 1);
    req["route"]["initialValues"] = json!({"time":4});
    for bad in [
        req,
        request(&p, &[], &[], 0),
        request(&p, &[], &["end"], 1),
        request(&p, &["tick"], &["end"], 0),
    ] {
        assert_eq!(db.call("scriptPath", bad).unwrap_err().code(), "invalid");
    }
}

#[test]
fn script_path_only_returns_one_menu_for_a_long_loop() {
    let mut db = Store::open(":memory:").unwrap();
    let p = loop_project(3);
    let result = db
        .call(
            "scriptPath",
            request(&p, &vec!["tick"; 50_000], &vec!["hall"; 50_001], 49_999),
        )
        .unwrap();
    assert_eq!(result["through"], 50_000);
    assert_eq!(result["menu"]["values"]["time"], 3);
    assert!(result.to_string().len() < 300);
}

#[test]
fn arrival_sources_exclude_later_choices_and_ignore_no_op_writes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(2);
    p["scenes"][0]["choices"][0]["effect"] = json!("seen");
    p["scenes"][0]["choices"][1]["effect"] = json!("!seen");
    p["scenes"][0]["choices"][1]["logic"]["effects"] =
        json!([{"variable":"time","op":"set","value":0}]);
    let path = ["tick", "tick", "tick", "board"];
    let mut req = request(&p, &path, &["hall", "hall", "hall", "hall", "end"], 0);
    req["route"]["initial"] = json!(["visitor"]);
    req["route"]["initialValues"] = json!({"time":1});
    let plain = db.call("scriptPath", req.clone()).unwrap();
    assert!(plain["menu"].get("details").is_none());
    req["details"] = json!(true);
    for visit in 0..=4 {
        req["visit"] = json!(visit);
        let out = db.call("scriptPath", req.clone()).unwrap();
        let menu = &out["menu"];
        let details = &menu["details"];
        assert_eq!(out["through"], 4);
        assert_eq!(details["flags"]["visitor"], json!({"on":true,"step":null}));
        assert_eq!(menu["values"]["time"], [1, 2, 2, 2, 0][visit]);
        assert_eq!(
            details["valueSteps"]["time"],
            json!([null, 0, 0, 0, 3])[visit]
        );
        match visit {
            0 => assert!(details["flags"].get("seen").is_none()),
            4 => assert_eq!(details["flags"]["seen"], json!({"on":false,"step":3})),
            _ => assert_eq!(details["flags"]["seen"], json!({"on":true,"step":0})),
        }
    }
}

#[test]
fn arrival_journal_preserves_play_order_and_stops_before_a_redirect() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(1);
    p["objectives"] = json!([{"id":"train","published":false,"title":"Catch the train","notes":"", "stages":[
      {"id":"start","title":"Start","text":"Start","notes":"","mode":"all","requires":[],"outcome":"active","trigger":{"kind":"scene","target":"hall"}},
      {"id":"wait","title":"Wait","text":"Wait","notes":"","mode":"all","requires":["start"],"outcome":"active","trigger":{"kind":"choice","target":"tick"}},
      {"id":"boarded","title":"On board","text":"On board","notes":"","mode":"all","requires":["wait"],"outcome":"completed","trigger":{"kind":"scene","target":"end"}}
    ]}]);
    let mut req = request(&p, &["tick", "board"], &["hall", "hall", "end"], 2);
    req["details"] = json!(true);
    let journey = json!([
        {"id":"start","step":0,"outcome":"active"},
        {"id":"wait","step":1,"outcome":"active"},
        {"id":"boarded","step":2,"outcome":"completed"}
    ]);
    for visit in 0..=2 {
        req["visit"] = json!(visit);
        let out = db.call("scriptPath", req.clone()).unwrap();
        assert_eq!(
            out["menu"]["details"]["journal"],
            json!(&journey.as_array().unwrap()[..=visit])
        );
    }
    req["scenes"][2] = json!("hall");
    let out = db.call("scriptPath", req).unwrap();
    assert_eq!(out["stop"], "redirected");
    assert_eq!(out["menu"]["visit"], 1);
    assert_eq!(
        out["menu"]["details"]["journal"],
        json!(&journey.as_array().unwrap()[..2])
    );
}

#[test]
fn path_details_do_not_grow_with_repeated_writes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut req = request(
        &loop_project(5),
        &vec!["tick"; 50_000],
        &vec!["hall"; 50_001],
        49_999,
    );
    req["details"] = json!(true);
    let out = db.call("scriptPath", req).unwrap();
    assert_eq!(out["menu"]["details"]["valueSteps"]["time"], 4);
    assert!(out.to_string().len() < 400);
}

fn plan(db: &mut Store, p: &Value, options: Value) -> Value {
    let mut req = options;
    req["project"] = p.clone();
    let result = db.call("planPath", req.clone()).unwrap();
    // Independently replay the suggestion using the writing inspector.
    if result["states"] != 0 {
        let mut replay = match req.get("prefix") {
            Some(prefix) => prefix.clone(),
            None => {
                json!({"scenes":[p.get("startSceneId").unwrap_or(&p["scenes"][0]["id"])],"route":{"start":"","initial":[],"initialValues":{},"path":[]}})
            }
        };
        let mut at = replay["scenes"].as_array().unwrap().last().unwrap().clone();
        for choice in result["path"].as_array().unwrap() {
            let src = p["scenes"]
                .as_array()
                .unwrap()
                .iter()
                .find(|x| x["id"] == at)
                .unwrap();
            let c = src["choices"]
                .as_array()
                .unwrap()
                .iter()
                .find(|c| c["id"] == *choice)
                .unwrap();
            at = c["target"].clone();
            replay["scenes"].as_array_mut().unwrap().push(at.clone());
            replay["route"]["path"]
                .as_array_mut()
                .unwrap()
                .push(choice.clone());
        }
        replay["visit"] = json!(replay["route"]["path"].as_array().unwrap().len());
        replay["project"] = p.clone();
        let actual = db.call("scriptPath", replay.clone()).unwrap();
        assert_eq!(actual["through"], replay["visit"]);
        assert!(actual["stop"].is_null());
    }
    result
}

fn compare_plan(db: &mut Store, p: &Value, mut req: Value) -> Value {
    let mut expected = plan(db, p, req.clone());
    expected["revision"] = json!(1);
    req["id"] = p["id"].clone();
    req["revision"] = json!(1);
    let result = db.call("scriptPlanPath", req).unwrap();
    assert_eq!(result, expected);
    result
}

#[test]
fn paged_planner_matches_full_across_pages_and_rechecks_the_entry_after_an_edit() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(4);
    p["startSceneId"] = json!("hall");
    p["variables"][0]["description"] = json!("Private variable description");
    let hall = &mut p["scenes"][0];
    hall["productionNumber"] = json!("7A");
    hall["heading"] = json!("INT. MAIN HALL");
    hall["notes"] = json!("Private notes");
    hall["synopsis"] = json!("Private synopsis");
    hall["blocks"] = json!([{"id":"line","kind":"action","speaker":"","text":"Private text"}]);
    hall["choices"][0]["effect"] = json!("paid");
    hall["choices"][1]["condition"] = json!("paid");
    hall["choices"][1]["prior"] = json!({"mode":"all","tests":[{"choice":"tick","taken":true}]});
    hall["choices"][1]["once"] = json!(true);
    hall["choices"][1]["translations"] =
        json!({"fr":{"text":"Private translation","status":"final"}});
    p["scenes"]
        .as_array_mut()
        .unwrap()
        .splice(0..0, (0..255).map(|i| scene(&format!("extra{i}"), &[])));
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let page = |offset| json!({"id":"story","revision":1,"offset":offset,"planning":true});
    let first = db.call("scriptCards", page(0)).unwrap();
    assert_eq!(first["total"], 257);
    assert_eq!(first["rows"].as_array().unwrap().len(), 256);
    assert_eq!(first["catalog"]["startSceneId"], "hall");
    assert_eq!(first["catalog"]["variables"][0]["initial"], 0);
    assert!(first["catalog"].get("characters").is_none());
    assert!(!first.to_string().contains("Private"));
    let mut menu = p["scenes"][255]["choices"].clone();
    menu[1].as_object_mut().unwrap().remove("translations");
    assert_eq!(
        first["rows"][255],
        json!({"stats":{"id":"hall"},"scene":{"id":"hall","title":"hall",
            "productionNumber":"7A","heading":"INT. MAIN HALL","blocks":[],"choices":menu}})
    );
    let tail = db.call("scriptCards", page(256)).unwrap();
    assert!(tail.get("catalog").is_none());
    assert_eq!(tail["rows"][0]["scene"]["id"], "end");

    let mut req = json!({"stops":[{"scene":"hall"},{"choice":"tick"},{"scene":"hall"},
        {"scene":"hall"},{"choice":"board"},{"scene":"end"}],"ending":true});
    let result = compare_plan(&mut db, &p, req.clone());
    assert_eq!(result["outcome"], "found");
    assert_eq!(result["steps"], json!([0, 0, 1, 2, 4, 5]));
    let route = json!({"start":"","initial":[],"initialValues":{},"path":result["path"]});
    let replay = db
        .call(
            "scriptPlay",
            json!({"id":"story","revision":1,"route":route}),
        )
        .unwrap();
    assert_eq!(replay["scene"]["id"], "end");
    let saved = db
        .call(
            "storyTestSave",
            json!({"id":"story","revision":1,"name":"Loop",
        "notes":"","route":route}),
        )
        .unwrap();
    assert_eq!(
        saved["scenes"],
        json!(["hall", "hall", "hall", "hall", "hall", "end"])
    );
    req["avoid"] = json!([{"choice":"board"}]);
    let partial = compare_plan(&mut db, &p, req);
    assert_eq!(partial["outcome"], "unreachable");
    assert_eq!(partial["steps"], json!([0, 0, 1, 2]));
    assert_eq!(partial["path"], json!(["tick", "tick"]));
    db.call(
        "saveScriptCards",
        json!({"id":"story","revision":1,"startSceneId":"end"}),
    )
    .unwrap();
    let mut ending = json!({"id":"story","revision":1,"stops":[],"ending":true});
    for (name, query) in [
        ("scriptPlanPath", ending.clone()),
        ("scriptCards", page(256)),
    ] {
        assert_eq!(db.call(name, query).unwrap_err().code(), "conflict");
    }
    ending["revision"] = json!(2);
    assert_eq!(
        db.call("scriptPlanPath", ending).unwrap(),
        json!({"outcome":"found","path":[],"steps":[],"states":1,"revision":2})
    );
}

#[test]
fn paged_planning_rejects_foreign_rules_and_mixed_catalogs() {
    let mut db = Store::open(":memory:").unwrap();
    let p = loop_project(4);
    let req = json!({"id":"story","revision":1,"stops":[{"scene":"end"}]});
    db.call("save", json!({"project":p})).unwrap();
    assert_eq!(
        db.call("scriptPlanPath", req.clone()).unwrap_err().code(),
        "invalid"
    );
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    for (key, value) in [
        ("project", p),
        (
            "prefix",
            json!({"route":{"start":"","initial":[],"initialValues":{},"path":[]},"scenes":["hall"]}),
        ),
        ("stops", json!([{"scene":"missing"}])),
        ("avoid", json!([{"choice":"missing"}])),
        ("avoid", json!(vec![json!({"choice":"tick"}); 33])),
    ] {
        let mut bad = req.clone();
        bad[key] = value;
        assert_eq!(
            db.call("scriptPlanPath", bad).unwrap_err().code(),
            "invalid"
        );
    }
    for key in ["structure", "conversation", "delivery"] {
        let mut bad = json!({"id":"story","revision":1,"offset":0,"planning":true});
        bad[key] = json!(true);
        assert_eq!(db.call("scriptCards", bad).unwrap_err().code(), "invalid");
    }
}

#[test]
fn the_shortest_complete_plan_can_need_a_longer_first_leg() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project(vec![
        scene("start", &[("express", "gate"), ("walk", "desk")]),
        scene("desk", &[("buy", "gate")]),
        scene("gate", &[("depart", "train")]),
        scene("train", &[]),
    ]);
    p["scenes"][1]["choices"][0]["effect"] = json!("paid");
    p["scenes"][2]["choices"][0]["condition"] = json!("paid");
    let mut req = json!({"stops":[{"scene":"start"},{"scene":"gate"},{"choice":"depart"},{"scene":"train"}],"ending":true});
    let r = plan(&mut db, &p, req.clone());
    assert_eq!(r["outcome"], "found");
    assert_eq!(r["path"], json!(["walk", "buy", "depart"]));
    assert_eq!(r["steps"], json!([0, 2, 2, 3]));
    for avoid in [json!({"scene":"desk"}), json!({"choice":"buy"})] {
        req["avoid"] = json!([avoid]);
        let partial = plan(&mut db, &p, req.clone());
        assert_eq!(partial["outcome"], "unreachable");
        assert_eq!(partial["path"], json!(["express"]));
        assert_eq!(partial["steps"], json!([0, 1]));
    }
    assert_eq!(
        plan(
            &mut db,
            &p,
            json!({"stops":[],"avoid":[{"scene":"start"}],"ending":true})
        )["states"],
        0
    );
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn separate_arrivals_and_departures_survive_loops_and_identical_destinations() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project(vec![
        scene("hub", &[("wait", "hub"), ("ask", "hub"), ("leave", "end")]),
        scene("end", &[]),
    ]);
    p["scenes"][0]["choices"][1]["once"] = json!(true);
    p["scenes"][0]["choices"][2]["prior"] =
        json!({"mode":"all","tests":[{"choice":"ask","taken":true}]});
    let r = plan(
        &mut db,
        &p,
        json!({"stops":[{"scene":"hub"},{"scene":"hub"},{"choice":"ask"},{"scene":"hub"}],"ending":true}),
    );
    assert_eq!(r["path"], json!(["wait", "ask", "leave"]));
    assert_eq!(r["steps"], json!([0, 1, 1, 2]));
    let r = plan(
        &mut db,
        &p,
        json!({"stops":[{"choice":"ask"},{"choice":"ask"}]}),
    );
    assert_eq!(r["outcome"], "unreachable");
    assert_eq!(r["steps"], json!([0]));
    let r = plan(
        &mut db,
        &p,
        json!({"stops":[],"ending":true,"avoid":[{"choice":"ask"}]}),
    );
    assert_eq!(r["outcome"], "unreachable");
    let prefix = json!({"route":{"start":"","path":["ask"],"initial":[],"initialValues":{}},"scenes":["hub","hub"]});
    let r = plan(
        &mut db,
        &p,
        json!({"prefix":prefix,"stops":[{"scene":"hub"}],"avoid":[{"choice":"ask"}],"ending":true}),
    );
    assert_eq!(r["path"], json!(["wait", "leave"]));
    assert_eq!(r["steps"], json!([2]));
    assert_eq!(
        plan(
            &mut db,
            &p,
            json!({"prefix":prefix,"stops":[{"choice":"ask"}]})
        )["outcome"],
        "unreachable"
    );
}

#[test]
fn extending_a_custom_start_retains_overrides_and_rejects_stale_destinations() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(5);
    p["startSceneId"] = json!("end");
    p["scenes"][0]["choices"][1]["condition"] = json!("ticket");
    let prefix = json!({"route":{"start":"hall","path":["tick"],"initial":["ticket"],"initialValues":{"time":2}},"scenes":["hall","hall"]});
    let mut req = json!({"prefix":prefix,"stops":[{"choice":"board"}],"ending":true});
    let r = plan(&mut db, &p, req.clone());
    assert_eq!(r["path"], json!(["tick", "tick", "board"]));
    assert_eq!(r["steps"], json!([3]));
    req["prefix"]["scenes"][1] = json!("end");
    for mut bad in [
        req,
        json!({"stops":[]}),
        json!({"stops":[{"scene":"missing"}]}),
        json!({"stops":[],"ending":true,"avoid":[{"choice":"missing"}]}),
        json!({"stops":vec![json!({"scene":"end"});33]}),
        json!({"stops":[{"choice":"board","scene":"end"}]}),
    ] {
        bad["project"] = p.clone();
        assert_eq!(db.call("planPath", bad).unwrap_err().code(), "invalid");
    }
    assert_eq!(
        plan(&mut db, &p, json!({"stops":[],"ending":true})),
        json!({"outcome":"found","path":[],"states":1,"steps":[]})
    );
}

#[test]
fn a_budget_cutoff_is_not_proof_of_unreachability() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(60_000);
    p["scenes"][0]["choices"][1]["logic"]["tests"]
        .as_array_mut()
        .unwrap()
        .pop();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let r = compare_plan(
        &mut db,
        &p,
        json!({"stops":[{"choice":"tick"},{"scene":"end"}]}),
    );
    assert_eq!(r["outcome"], "limit");
    assert_eq!(r["steps"], json!([0]));
    assert_eq!(r["path"], json!(["tick"]));
}

fn protect(p: &Value, id: &str, keep: &[&str]) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call(
            "choicePaths",
            json!({"project":p,"choiceId":id,"keep":keep}),
        )
        .unwrap()
}

#[test]
fn locked_choice_separates_always_failing_rules_from_a_joint_conflict_and_keeps_real_routes() {
    let mut p = loop_project(4);
    let board = &mut p["scenes"][0]["choices"][1];
    board["logic"]["mode"] = json!("all");
    board["condition"] = json!("ticket");
    board["once"] = json!(true);
    let r = report(&p, "board");
    let d = &r["diagnosis"];
    assert_eq!(d["never"], json!(["flag"]));
    assert_eq!(d["conflict"], json!(["t0", "t1"]));
    let options = d["options"].as_array().unwrap();
    assert_eq!(options.len(), 2);
    assert_eq!(options[0]["remove"], json!(["flag", "t0"]));
    assert_eq!(options[1]["remove"], json!(["flag", "t1"]));
    assert_eq!(options[0]["opened"], 1);
    assert_eq!(path(&r, &options[0]), Vec::<String>::new());
    assert_eq!(path(&r, &options[1]), vec!["tick"; 4]);
    for (i, option) in options.iter().enumerate() {
        let mut draft = p.clone();
        let c = &mut draft["scenes"][0]["choices"][1];
        c["condition"] = json!("");
        c["logic"]["tests"].as_array_mut().unwrap().remove(i);
        let mut choices = path(&r, option);
        choices.push("board".into());
        let play = Store::open(":memory:")
            .unwrap()
            .call("play", json!({"project":draft,"path":choices}))
            .unwrap();
        assert_eq!(play["sceneId"], "end");
    }
    let fixed = protect(&p, "board", &["t0"]);
    assert_eq!(fixed["diagnosis"]["options"].as_array().unwrap().len(), 1);
    assert_eq!(
        fixed["diagnosis"]["options"][0]["remove"],
        json!(["flag", "t1"])
    );
    assert_eq!(
        protect(&p, "board", &["flag"])["diagnosis"]["options"],
        json!([])
    );
    assert_eq!(
        protect(&p, "board", &["t0", "t1"])["diagnosis"]["options"],
        json!([])
    );
    assert_eq!(protect(&p, "board", &[])["diagnosis"], *d);
}

#[test]
fn every_pair_can_pass_but_the_full_set_cannot_and_a_redundant_requirement_is_excluded() {
    let mut p = project(vec![
        scene(
            "hub",
            &[("left", "gate"), ("right", "gate"), ("front", "gate")],
        ),
        scene("gate", &[("open", "end")]),
        scene("end", &[]),
    ]);
    for c in p["scenes"][0]["choices"].as_array_mut().unwrap() {
        c["effect"] = json!("here");
    }
    let c = &mut p["scenes"][1]["choices"][0];
    c["condition"] = json!("here");
    c["prior"] = json!({"mode":"all","tests":[{"choice":"left","taken":false},{"choice":"right","taken":false},{"choice":"front","taken":false}]});
    let r = report(&p, "open");
    assert_eq!(r["diagnosis"]["never"], json!([]));
    assert_eq!(r["diagnosis"]["conflict"], json!(["p0", "p1", "p2"]));
    assert_eq!(r["diagnosis"]["options"].as_array().unwrap().len(), 3);
    for (i, id) in ["left", "right", "front"].iter().enumerate() {
        let opt = &r["diagnosis"]["options"][i];
        assert_eq!(opt["remove"], json!([format!("p{i}")]));
        assert_eq!(path(&r, opt), vec![*id]);
    }
}

#[test]
fn disjunctions_are_atomic_and_dominated_removals_are_excluded() {
    let mut p = project(vec![
        scene("start", &[("a", "gate"), ("b", "gate"), ("c", "gate")]),
        scene("gate", &[("board", "end")]),
        scene("end", &[]),
    ]);
    p["variables"] = json!([{"id":"age","name":"Age","description":"","kind":"number","min":0,"max":2,"initial":0}]);
    for i in 0..2 {
        let c = &mut p["scenes"][0]["choices"][i];
        c["effect"] = json!("known");
        c["logic"] =
            json!({"mode":"all","tests":[],"effects":[{"variable":"age","op":"add","value":i+1}]});
    }
    let c = &mut p["scenes"][1]["choices"][0];
    c["condition"] = json!("!known");
    c["prior"] =
        json!({"mode":"any","tests":[{"choice":"a","taken":true},{"choice":"b","taken":true}]});
    c["logic"] = json!({"mode":"any","tests":[{"variable":"age","op":"eq","value":1},{"variable":"age","op":"eq","value":2}],"effects":[]});
    let r = report(&p, "board");
    let d = &r["diagnosis"];
    assert_eq!(d["clauses"], json!(["flag", "prior", "variables"]));
    assert_eq!(d["conflict"], json!(["flag", "prior"]));
    assert_eq!(d["options"].as_array().unwrap().len(), 2);
    assert_eq!(d["options"][0]["remove"], json!(["flag"]));
    assert_eq!(d["options"][0]["opened"], 2);
    assert_eq!(path(&r, &d["options"][0]), vec!["a"]);
    assert_eq!(d["options"][1]["remove"], json!(["prior", "variables"]));
    let r = protect(&p, "board", &["flag"]);
    assert_eq!(path(&r, &r["diagnosis"]["options"][0]), vec!["c"]);
    let mut store = Store::open(":memory:").unwrap();
    for bad in [
        json!(["flag", "flag"]),
        json!(["t0"]),
        json!(["p1"]),
        json!(["once"]),
        json!(["other"]),
    ] {
        assert_eq!(
            store
                .call(
                    "choicePaths",
                    json!({"project":p,"choiceId":"board","keep":bad})
                )
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    p["scenes"][0]["choices"][1]["logic"]["effects"][0]["value"] = json!(0);
    let reduced = report(&p, "board");
    assert_eq!(reduced["diagnosis"]["options"].as_array().unwrap().len(), 2);
    assert_eq!(reduced["diagnosis"]["options"][0]["opened"], 1);
}

#[test]
fn late_sample_can_dominate_every_visible_proposal_but_partial_search_never_makes_a_claim() {
    let mut p = project(vec![
        scene("hub", &[("board", "end")]),
        scene("end", &[]),
        scene("outside", &[("missing", "end")]),
    ]);
    let mut prior = vec![];
    for i in 0..7 {
        p["scenes"][0]["choices"].as_array_mut().unwrap().push(json!({"id":format!("ask{i}"),"label":"Ask","condition":"","effect":"","target":"hub","once":true}));
        prior.push(json!({"choice":format!("ask{i}"),"taken":true}));
    }
    p["scenes"][0]["choices"][0]["condition"] = json!("sealed");
    p["scenes"][0]["choices"][0]["prior"] = json!({"mode":"all","tests":prior});
    let r = report(&p, "board");
    assert_eq!(r["locked"], 128);
    assert_eq!(r["examples"].as_array().unwrap().len(), 64);
    let d = &r["diagnosis"];
    assert_eq!(d["options"].as_array().unwrap().len(), 1);
    assert_eq!(d["options"][0]["remove"], json!(["flag"]));
    assert_eq!(path(&r, &d["options"][0]).len(), 7);
    assert!(report(&p, "missing")["diagnosis"].is_null());
    assert!(report(&p, "ask0")["diagnosis"].is_null());
    let mut p = loop_project(100_000);
    p["scenes"][0]["choices"][1]["condition"] = json!("sealed");
    let r = report(&p, "board");
    assert_eq!(r["complete"], false);
    assert_eq!(r["available"], 0);
    assert!(r["diagnosis"].is_null());
}

#[test]
fn all_sixty_five_requirements_and_late_preserved_alternatives_are_addressable() {
    let mut p = project(vec![
        scene("start", &[]),
        scene("gate", &[("board", "end")]),
        scene("end", &[]),
    ]);
    let mut prior = vec![];
    for i in 0..32 {
        p["scenes"][0]["choices"].as_array_mut().unwrap().push(json!({"id":format!("enter{i}"),"label":"Enter","target":"gate","condition":"","effect":""}));
        prior.push(json!({"choice":format!("enter{i}"),"taken":false}));
    }
    p["variables"] = json!([{"id":"time","name":"Time","description":"","kind":"number","min":0,"max":32,"initial":0}]);
    let c = &mut p["scenes"][1]["choices"][0];
    c["condition"] = json!("known");
    c["prior"] = json!({"mode":"all","tests":prior});
    c["logic"] = json!({"mode":"all","tests":vec![json!({"variable":"time","op":"gt","value":0});32],"effects":[]});
    let r = report(&p, "board");
    let d = &r["diagnosis"];
    assert_eq!(d["clauses"].as_array().unwrap().len(), 65);
    assert_eq!(d["never"].as_array().unwrap().len(), 33);
    assert_eq!(d["never"][32], "t31");
    assert_eq!(d["conflict"].as_array().unwrap().len(), 32);
    assert_eq!(d["more"], true);
    assert_eq!(d["options"].as_array().unwrap().len(), 12);
    let keep: Vec<_> = (0..31).map(|i| format!("p{i}")).collect();
    let filtered = Store::open(":memory:")
        .unwrap()
        .call(
            "choicePaths",
            json!({"project":p,"choiceId":"board","keep":keep}),
        )
        .unwrap();
    assert_eq!(filtered["diagnosis"]["more"], false);
    assert_eq!(
        path(&filtered, &filtered["diagnosis"]["options"][0]),
        vec!["enter31"]
    );
}

fn leads(p: &Value, target: &str) -> Value {
    let mut db = Store::open(":memory:").unwrap();
    let out = db
        .call("sceneLeadIns", json!({"project":p,"sceneId":target}))
        .unwrap();
    for row in out["examples"].as_array().unwrap() {
        let steps = path(&out, row);
        let frame = db.call("play", json!({"project":p,"path":steps})).unwrap();
        assert_eq!(frame["sceneId"], target);
        let departure = path(&out, &json!({"witness":row["departure"]}));
        assert!(steps.starts_with(&departure));
        assert_eq!(steps.is_empty(), departure.is_empty());
    }
    out
}

fn speech(id: &str, text: &str) -> Value {
    json!([{"id":id,"kind":"dialogue","speaker":"","text":text}])
}

#[test]
fn scene_lead_ins_keep_different_prompts_through_silence_and_skip_locked_links() {
    let mut p = project(vec![
        scene("unused", &[("shortcut", "reply")]),
        scene(
            "start",
            &[("ask", "hall"), ("insist", "hall"), ("cross", "office")],
        ),
        scene(
            "hall",
            &[("door", "reply"), ("gate", "reply"), ("wait", "hall")],
        ),
        scene("office", &[("warn", "hall")]),
        scene("reply", &[]),
    ]);
    p["startSceneId"] = json!("start");
    p["scenes"][1]["blocks"] = speech("question", "Why?");
    p["scenes"][2]["blocks"] = speech("empty", " \t\n");
    p["scenes"][2]["choices"][1]["condition"] = json!("key");
    p["scenes"][3]["blocks"] = speech("other", "Run.");
    p["scenes"][3]["choices"][0]["effect"] = json!("key");
    p["scenes"][4]["blocks"] = speech("answer", "No.");
    let out = leads(&p, "reply");
    assert_eq!(out["complete"], true);
    let rows = out["examples"].as_array().unwrap();
    assert_eq!(rows.len(), 4);
    for (row, expected) in rows.iter().zip([
        vec!["ask", "door"],
        vec!["insist", "door"],
        vec!["cross", "warn", "door"],
        vec!["cross", "warn", "gate"],
    ]) {
        assert_eq!(path(&out, row), expected);
        assert_eq!(
            out["routes"][row["departure"].as_u64().unwrap() as usize]["choice"],
            expected[expected.len() - 2]
        );
    }
    // The root, two direct paths and a shared two-choice prefix for the last pair.
    assert_eq!(out["routes"].as_array().unwrap().len(), 9);
    assert_eq!(
        leads(&p, "unused"),
        json!({"complete":true,"examples":[],"routes":[]})
    );
    // One new speech closes the preceding context, even for an unassigned voice.
    p["scenes"][2]["blocks"] = speech("new", "Hush.");
    let out = leads(&p, "reply");
    assert_eq!(out["examples"].as_array().unwrap().len(), 2);
    assert_eq!(path(&out, &out["examples"][0]), ["ask", "door"]);
    assert_eq!(path(&out, &out["examples"][1]), ["cross", "warn", "gate"]);
    for row in out["examples"].as_array().unwrap() {
        assert_eq!(row["witness"], row["departure"]);
    }
}

#[test]
fn scene_lead_ins_preserve_the_opening_and_shortest_legal_returns() {
    let mut p = project(vec![
        scene("start", &[("inspect", "start"), ("enter", "room")]),
        scene("room", &[("leave", "start")]),
    ]);
    p["scenes"][0]["blocks"] = speech("line", "Ready?");
    p["scenes"][0]["choices"][0]["once"] = json!(true);
    p["scenes"][1]["choices"][0]["prior"] =
        json!({"mode":"all","tests":[{"choice":"inspect","taken":true}]});
    let out = leads(&p, "start");
    let rows = out["examples"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0], json!({"witness":0,"departure":0}));
    assert_eq!(path(&out, &rows[1]), ["inspect"]);
    assert_eq!(path(&out, &rows[2]), ["inspect", "enter", "leave"]);
    assert_eq!(out["complete"], true);
}

#[test]
fn silent_opening_and_different_middle_paths_share_the_shortest_example() {
    let mut p = project(vec![
        scene("start", &[("go", "hall")]),
        scene(
            "hall",
            &[("long", "detour"), ("short", "exit"), ("tie", "exit")],
        ),
        scene("detour", &[("back", "exit")]),
        scene("exit", &[("arrive", "end")]),
        scene("end", &[]),
    ]);
    p["scenes"][0]["blocks"] =
        json!([{"id":"rain","kind":"action","speaker":"","text":"Rain falls."}]);
    let out = leads(&p, "end");
    let rows = out["examples"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(path(&out, &rows[0]), ["go", "short", "arrive"]);
    assert_eq!(rows[0]["departure"], 1);
    assert_eq!(out, leads(&p, "end"));
}

#[test]
fn scene_lead_ins_validate_the_draft_and_mark_limited_searches() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = loop_project(2);
    for q in [
        json!({"project":p,"sceneId":"missing"}),
        json!({"project":p,"sceneId":"hall","path":[]}),
    ] {
        assert_eq!(db.call("sceneLeadIns", q).unwrap_err().code(), "invalid");
    }
    let hall = &mut p["scenes"][0];
    hall["blocks"] = speech("hello", "Welcome.");
    hall["choices"]=json!((0..8193).map(|i|json!({"id":format!("c{i}"),"label":"Go","target":"end","condition":"","effect":""})).collect::<Vec<_>>());
    let r = db
        .call("sceneLeadIns", json!({"project":p,"sceneId":"end"}))
        .unwrap();
    assert_eq!(r["complete"], false);
    assert_eq!(r["examples"].as_array().unwrap().len(), 8192);
    assert_eq!(path(&r, &r["examples"][8191]), ["c8191"]);
}
