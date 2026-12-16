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
    check_access("storyPacing", &p, json!({"project":p}));
    check_access("pacingCsv", &p, json!({"project":p,"storylineId":"plot"}));
    check_access(
        "planPath",
        &p,
        json!({"project":p, "stops":[{"choice":"retry"}]}),
    );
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
    call(owner, "save", json!({"project":p})).unwrap();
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
    let r = plan(
        &mut db,
        &p,
        json!({"stops":[{"choice":"tick"},{"scene":"end"}]}),
    );
    assert_eq!(r["outcome"], "limit");
    assert_eq!(r["steps"], json!([0]));
    assert_eq!(r["path"], json!(["tick"]));
}
