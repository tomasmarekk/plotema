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
    let p = project(vec![scene("start", &[])], &[]);
    let req = request(&p, "start");
    assert_eq!(
        db.workspace_call(Some(reader), "arcPaths", req.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        db.managed_call(actor, &accounts, action, payload)
    };
    assert_eq!(
        call(writer, "arcPaths", req.clone()).unwrap_err().code(),
        "forbidden"
    );
    call(owner, "save", json!({"project":p})).unwrap();
    let grant = |version, access| json!({"id":"story","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    call(writer, "arcPaths", req.clone()).unwrap();
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for actor in [writer, reader] {
        assert_eq!(
            call(actor, "arcPaths", req.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    call(owner, "archive", json!({"id":"story","revision":1})).unwrap();
    assert_eq!(
        call(owner, "arcPaths", req).unwrap_err().code(),
        "forbidden"
    );
}
