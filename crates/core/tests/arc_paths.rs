use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn scene(id: &str, choices: &[(&str, &str)]) -> Value {
    let choices: Vec<_> = choices.iter().map(|(key, target)| {
        json!({"id":key,"target":target,"label":key,"condition":"","effect":""})
    }).collect();
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"",
        "status":"draft","blocks":[],"choices":choices})
}

fn project(scenes: Vec<Value>, points: &[(&str, i8)]) -> Value {
    let points: Vec<_> = points
        .iter()
        .enumerate()
        .map(|(i, (scene, value))| {
            json!({"id":format!("beat{i}"),"sceneId":scene,"title":"Decision","motivation":"",
            "action":"","outcome":"","value":value})
        })
        .collect();
    json!({"id":"story","revision":0,"updatedAt":0,"title":"A change of heart",
        "characters":[{"id":"cast","name":"Jules","description":"","color":"#114477"}],
        "scenes":scenes,"characterArcs":[{"id":"trust","characterId":"cast","title":"Trust",
            "description":"","low":"Wary","high":"Open","initial":-1,"points":points}]
    })
}

fn request(p: &Value, id: &str) -> Value {
    json!({"project":p, "arcId":"trust", "sceneId":id})
}

// Independently replay the published IDs through the player, including the
// full set of flags, writes and history rather than the reduced search state.
fn report(p: &Value, id: &str) -> Value {
    let mut store = Store::open(":memory:").unwrap();
    let result = store.call("arcPaths", request(p, id)).unwrap();
    let arc = &p["characterArcs"][0];
    for row in result["states"].as_array().unwrap() {
        let frame = store
            .call("play", json!({"project":p, "path":row["path"]}))
            .unwrap();
        assert_eq!(frame["sceneId"], id);
        let prior = frame["trail"]
            .as_array()
            .unwrap()
            .iter()
            .rev()
            .skip(1)
            .find_map(|scene| {
                arc["points"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|pt| pt["sceneId"] == *scene)
            });
        assert_eq!(
            row["value"],
            prior.map_or(&arc["initial"], |pt| &pt["value"]).clone()
        );
        assert_eq!(row.get("fromSceneId"), prior.map(|pt| &pt["sceneId"]));
    }
    result
}

#[test]
fn converging_branches_keep_distinct_scores_and_the_first_shortest_witness() {
    let mut p = project(
        vec![
            scene("unused", &[("shortcut", "end")]),
            scene(
                "start",
                &[
                    ("long", "other"),
                    ("earlier", "trusting"),
                    ("later", "equivalent"),
                    ("reject", "wary"),
                    ("skip", "end"),
                ],
            ),
            scene("other", &[("detour", "trusting")]),
            scene("trusting", &[("follow", "hub")]),
            scene("equivalent", &[("follow2", "hub")]),
            scene("wary", &[("avoid", "hub")]),
            scene("hub", &[("final", "end")]),
            scene("end", &[]),
        ],
        &[
            ("unused", 0),
            ("end", 2),
            ("trusting", 5),
            ("wary", -5),
            ("equivalent", 5),
            ("", 4),
        ],
    );
    p["startSceneId"] = json!("start");
    // An editorial expectation does not disable a playable route.
    p["characterArcs"][0]["points"][2]["expected"] = json!(4);
    let expected = json!({"truncated":false,"states":[
        {"value":-5,"path":["reject","avoid","final"],"fromSceneId":"wary"},
        {"value":-1,"path":["skip"]},
        {"value":5,"path":["earlier","follow","final"],"fromSceneId":"trusting"}
    ]});
    assert_eq!(report(&p, "end"), expected);
    assert_eq!(report(&p, "end"), expected);
    assert_eq!(report(&p, "unused"), json!({"states":[],"truncated":false}));
}

#[test]
fn entry_and_reentry_are_observed_before_the_point_is_reapplied() {
    let p = project(
        vec![
            scene("start", &[("again", "start"), ("meet", "turn")]),
            scene("turn", &[("return", "start")]),
        ],
        &[("turn", 3), ("start", 1)],
    );
    assert_eq!(
        report(&p, "start"),
        json!({"truncated":false,"states":[
            {"value":-1,"path":[]},
            {"value":1,"path":["again"],"fromSceneId":"start"},
            {"value":3,"path":["meet","return"],"fromSceneId":"turn"}
        ]})
    );
    assert_eq!(
        report(&p, "turn"),
        json!({"truncated":false,"states":[
            {"value":1,"path":["meet"],"fromSceneId":"start"}
        ]})
    );
}

#[test]
fn flags_typed_conditions_and_clamped_effects_match_playback() {
    let mut p = project(
        vec![
            scene(
                "start",
                &[
                    ("locked", "end"),
                    ("malformed", "end"),
                    ("ask", "start"),
                    ("trust", "turn"),
                ],
            ),
            scene("turn", &[("leave", "end")]),
            scene("end", &[]),
        ],
        &[("turn", 4)],
    );
    p["variables"] = json!([{"id":"score","kind":"number","name":"Score","description":"","min":0,"max":5,"initial":2}]);
    let choices = &mut p["scenes"][0]["choices"];
    choices[0]["condition"] = json!("never");
    choices[1]["condition"] = json!("!wrong name");
    choices[2]["effect"] = json!("permission");
    choices[2]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"score","op":"add","value":2}]});
    choices[3]["condition"] = json!("permission");
    choices[3]["effect"] = json!("!permission");
    choices[3]["logic"] = json!({"mode":"any","tests":[
        {"variable":"score","op":"eq","value":0},{"variable":"score","op":"ge","value":5}
    ],"effects":[]});
    p["scenes"][1]["choices"][0]["condition"] = json!("!permission");
    assert_eq!(
        report(&p, "end"),
        json!({"truncated":false,"states":[
            {"value":4,"path":["ask","ask","trust","leave"],"fromSceneId":"turn"}
        ]})
    );
    p["scenes"][0]["choices"][2]["once"] = json!(true);
    assert_eq!(report(&p, "end"), json!({"truncated":false,"states":[]}));
}

#[test]
fn earlier_choices_are_remembered_across_scenes_until_the_last_reader() {
    let mut p = project(
        vec![
            scene(
                "intro",
                &[
                    ("promise", "intro"),
                    ("deny", "intro"),
                    ("continue", "hall"),
                ],
            ),
            scene("hall", &[("ask", "end")]),
            scene("end", &[]),
        ],
        &[],
    );
    p["scenes"][1]["choices"][0]["prior"] = json!({"mode":"all","tests":[
        {"choice":"promise","taken":true},{"choice":"deny","taken":false}
    ]});
    assert_eq!(
        report(&p, "end"),
        json!({"truncated":false,"states":[
            {"value":-1,"path":["promise","continue","ask"]}
        ]})
    );
    p["scenes"][0]["choices"][0]["prior"] =
        json!({"mode":"any","tests":[{"choice":"deny","taken":true}]});
    assert_eq!(report(&p, "end"), json!({"truncated":false,"states":[]}));
}

fn counter(threshold: usize) -> Value {
    let mut p = project(
        vec![
            scene(
                "wait",
                &[("tick", "wait"), ("now", "end"), ("late", "turn")],
            ),
            scene("turn", &[("arrive", "end")]),
            scene("end", &[]),
        ],
        &[("turn", 3)],
    );
    p["variables"] = json!([{"id":"clock","kind":"number","name":"Time","description":"","min":0,"max":threshold,"initial":0}]);
    let choices = &mut p["scenes"][0]["choices"];
    choices[0]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"variable":"clock","op":"add","value":1}]});
    choices[2]["logic"] = json!({"mode":"all","tests":[{"variable":"clock","op":"eq","value":threshold}],"effects":[]});
    p
}

#[test]
fn exhausted_search_keeps_verified_paths_without_inventing_later_arrivals() {
    let mut p = counter(100_000);
    assert_eq!(
        report(&p, "end"),
        json!({"truncated":true,"states":[{"value":-1,"path":["now"]}]})
    );
    // Removing the only edge out of the expensive cycle proves the target
    // unreachable structurally, without running down the search budget.
    p["scenes"][0]["choices"][1]["target"] = json!("wait");
    p["scenes"][0]["choices"][2]["target"] = json!("wait");
    assert_eq!(report(&p, "end"), json!({"truncated":false,"states":[]}));
}

#[test]
fn shared_prefixes_are_bounded_without_truncating_individual_paths() {
    let mut p = counter(25_000);
    p["scenes"][0]["choices"][1]["logic"] = p["scenes"][0]["choices"][2]["logic"].clone();
    let r = report(&p, "end");
    assert_eq!(r["truncated"], true);
    assert_eq!(r["states"].as_array().unwrap().len(), 1);
    let path = r["states"][0]["path"].as_array().unwrap();
    assert_eq!(path.len(), 25_001);
    assert_eq!(path.last().unwrap(), "now");
}

#[test]
fn requests_reject_unknown_references_overrides_and_invalid_projects() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project(vec![scene("start", &[])], &[]);
    for (field, value) in [
        ("sceneId", json!("missing")),
        ("arcId", json!("missing")),
        ("start", json!("start")),
        ("initial", json!(["open"])),
        ("initialValues", json!({})),
    ] {
        let mut req = request(&p, "start");
        req[field] = value;
        assert_eq!(db.call("arcPaths", req).unwrap_err().code(), "invalid");
    }
    let mut bad = request(&p, "start");
    bad["project"]["characterArcs"][0]["initial"] = json!(6);
    assert_eq!(db.call("arcPaths", bad).unwrap_err().code(), "invalid");
}

#[test]
fn managed_project_access_and_reviewer_restrictions_apply_to_arc_analysis() {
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
    let p = project(vec![scene("start", &[])], &[]);
    for (action, req) in [
        ("arcPaths", request(&p, "start")),
        ("arcReview", json!({"project":p})),
    ] {
        check_access(action, req, &accounts, &p);
    }
}

fn check_access(action: &str, req: Value, accounts: &[Account; 3], p: &Value) {
    let mut db = Store::open(":memory:").unwrap();
    let [owner, writer, reader] = accounts;
    assert_eq!(
        db.workspace_call(Some(reader), action, req.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        db.managed_call(actor, accounts, action, payload)
    };
    assert_eq!(
        call(writer, action, req.clone()).unwrap_err().code(),
        "forbidden"
    );
    call(owner, "save", json!({"project":p})).unwrap();
    let grant = |version, access| json!({"id":"story","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    call(writer, action, req.clone()).unwrap();
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for actor in [writer, reader] {
        assert_eq!(
            call(actor, action, req.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    call(owner, "archive", json!({"id":"story","revision":1})).unwrap();
    assert_eq!(call(owner, action, req).unwrap_err().code(), "forbidden");
}

fn review(p: &Value) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call("arcReview", json!({"project":p}))
        .unwrap()
}

fn steps(r: &Value, slot: &Value) -> Value {
    let mut at = slot.as_u64().unwrap() as usize;
    let mut path = Vec::new();
    while at > 0 {
        let step = &r["routes"][at];
        let parent = step["parent"].as_u64().unwrap() as usize;
        assert!(parent < at);
        path.push(step["choice"].clone());
        at = parent;
    }
    path.reverse();
    Value::Array(path)
}

#[test]
fn review_agrees_with_independent_player_checks_and_shares_routes_across_arcs() {
    let mut p = project(
        vec![
            scene(
                "intro",
                &[("enter", "hall"), ("silent", "trap"), ("stay", "intro")],
            ),
            scene("hall", &[("back", "intro"), ("leave", "exit")]),
            scene("trap", &[("meet", "exit")]),
            scene("exit", &[]),
        ],
        &[
            ("hall", 4),
            ("intro", 1),
            ("exit", 3),
            ("trap", -5),
            ("", 0),
        ],
    );
    p["scenes"][0]["choices"][1]["condition"] = json!("missing");
    p["scenes"][0]["choices"][2]["once"] = json!(true);
    p["scenes"][1]["productionNumber"] = json!("02");
    p["scenes"][1]["omitted"] = json!(true);
    p["characterArcs"][0]["points"][1]["expected"] = json!(-1);
    let mut second = p["characterArcs"][0].clone();
    second["id"] = json!("duty");
    second["initial"] = json!(0);
    second["points"][0]["value"] = json!(-4);
    p["characterArcs"].as_array_mut().unwrap().push(second);
    let r = review(&p);
    assert_eq!(r, review(&p));
    assert_eq!(r["complete"], true);
    assert_eq!(r["routes"].as_array().unwrap().len(), 5);
    for i in 0..2 {
        let arc = &p["characterArcs"][i];
        let result = &r["results"][i];
        assert_eq!(result["arcId"], arc["id"]);
        assert_eq!(result["complete"], true);
        assert_eq!(result["points"].as_array().unwrap().len(), 5);
        let mut one = p.clone();
        one["characterArcs"] = json!([arc]);
        one["characterArcs"][0]["id"] = json!("trust");
        for (point, row) in arc["points"]
            .as_array()
            .unwrap()
            .iter()
            .zip(result["points"].as_array().unwrap())
        {
            assert_eq!(row["pointId"], point["id"]);
            let id = point["sceneId"].as_str().unwrap();
            if id.is_empty() || id == "trap" {
                assert_eq!(row["arrivals"], json!({}));
                continue;
            }
            let isolated = report(&one, id);
            let states = isolated["states"].as_array().unwrap();
            assert_eq!(states.len(), row["arrivals"].as_object().unwrap().len());
            for state in states {
                let slot = &row["arrivals"][state["value"].to_string()];
                assert_eq!(steps(&r, slot), state["path"]);
            }
        }
    }
    let mut db = Store::open(":memory:").unwrap();
    let focused = db
        .call("arcReview", json!({"project":p,"arcId":"duty"}))
        .unwrap();
    assert_eq!(focused["results"], json!([r["results"][1]]));
    assert_eq!(focused["routes"], r["routes"]);
}

#[test]
fn review_preserves_partial_evidence_and_respects_new_conditions() {
    let mut p = counter(100_000);
    let mut end = p["characterArcs"][0]["points"][0].clone();
    end["id"] = json!("final");
    end["sceneId"] = json!("end");
    end["expected"] = json!(3);
    p["characterArcs"][0]["points"]
        .as_array_mut()
        .unwrap()
        .push(end);
    let r = review(&p);
    assert_eq!(r["complete"], false);
    assert_eq!(r["results"][0]["complete"], false);
    assert_eq!(r["results"][0]["points"][0]["arrivals"], json!({}));
    assert_eq!(r["results"][0]["points"][1]["arrivals"], json!({"-1":1}));
    assert_eq!(steps(&r, &json!(1)), json!(["now"]));
    p["scenes"][0]["choices"][0]["once"] = json!(true);
    let r = review(&p);
    assert_eq!(r["complete"], true);
    assert_eq!(r["results"][0]["points"][0]["arrivals"], json!({}));
}

#[test]
fn empty_review_skips_exploration_and_rejects_unsupported_inputs() {
    let mut p = counter(100_000);
    p["characterArcs"] = json!([]);
    assert_eq!(
        review(&p),
        json!({"results":[],"complete":true,"routes":[null]})
    );
    let mut db = Store::open(":memory:").unwrap();
    for bad in [
        json!({"project":p,"arcId":"absent"}),
        json!({"project":p,"initial":["open"]}),
    ] {
        assert_eq!(db.call("arcReview", bad).unwrap_err().code(), "invalid");
    }
}
