use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const CHECK: &str = "worldContinuity";
const AT: &str = "worldContinuityAt";

fn scene(id: &str, text: &[(&str, &str)], exits: &[(&str, &str)]) -> Value {
    let blocks: Vec<_> = text
        .iter()
        .map(|(id, line)| json!({"id":id,"kind":"action","speaker":"","text":line}))
        .collect();
    let choices: Vec<_> = exits
        .iter()
        .map(|(id, target)| json!({"id":id,"label":id,"condition":"","effect":"","target":target}))
        .collect();
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":blocks,"choices":choices})
}

fn project() -> Value {
    let key = json!({"id":"custody","title":"Keeper of the key","entryId":"brass","initial":"rack",
        "notes":"Private staging plan","states":[
            {"id":"rack","label":"Hook behind the clerk","link":{"kind":"location","target":"office"}},
            {"id":"pocket","label":"Inside Iris's coat","link":{"kind":"character","target":"iris"}},
            {"id":"box","label":"In the parcel","link":{"kind":"entry","target":"case"}}
        ],
        // Events can be planned out of order. Actions at a single paragraph remain ordered.
        "events":[
            {"id":"pack","blockId":"wrap","expected":"pocket","next":"box","note":"Private insert shot"},
            {"id":"inspect","blockId":"wrap","expected":"box","note":""},
            {"id":"collect","blockId":"lift","expected":"rack","next":"pocket","note":""}
        ]
    });
    let props = [("brass", "Brass key"), ("case", "Parcel")].map(|(id, name)| {
        json!({"id":id,"name":name,"templateId":"prop","aliases":"","description":"",
            "tags":"","values":{},"assetIds":[],"links":[],"status":"draft"})
    });
    json!({"id":"post","revision":0,"updatedAt":0,"title":"The last collection",
        "characters":[
            {"id":"iris","name":"Iris","color":"#3f658f","description":""},
            {"id":"lee","name":"Lee","color":"#aa6654","description":""}
        ],
        "locations":[{"id":"office","name":"Postal counter","description":""}],
        "world":{"templates":[{"id":"prop","name":"Prop","color":"#889977","fields":[]}],"entries":props},
        "scenes":[
            scene("hall",&[("wait","The last clerk waves Iris over.")],
                &[("queue","line"),("turn","counter"),("bypass","mail")]),
            scene("line",&[("delay","The queue inches forward.")],&[("walk","counter"),("leave","mail")]),
            scene("counter",&[("lift","Iris slips the brass key into her coat.")],&[("cross","mail")]),
            scene("mail",&[("desk","The parcel sits open on a table."),
                ("wrap","Iris drops the key in and checks inside."),("seal","The clerk seals it.")],&[])
        ],
        "worldTracks":[key]})
}

fn call(db: &mut Store, command: &str, payload: Value) -> Value {
    db.call(command, payload)
        .unwrap_or_else(|e| panic!("{command}: {e}"))
}

fn reject(db: &mut Store, command: &str, payload: Value) {
    assert_eq!(
        db.call(command, payload).unwrap_err().code(),
        "invalid",
        "{command}"
    );
}

fn report(p: &Value, mode: &str) -> Value {
    call(
        &mut Store::open(":memory:").unwrap(),
        CHECK,
        json!({"project":p,"mode":mode}),
    )
}

fn event<'a>(r: &'a Value, id: &str) -> &'a Value {
    r["results"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["eventId"] == id)
        .unwrap()
}

fn path(r: &Value, index: &Value) -> Vec<String> {
    let mut at = index.as_u64().unwrap() as usize;
    let mut route = Vec::new();
    assert!(r["routes"][0].is_null());
    while at != 0 {
        let step = &r["routes"][at];
        route.push(step["choice"].as_str().unwrap().to_owned());
        let parent = step["parent"].as_u64().unwrap() as usize;
        assert!(parent < at);
        at = parent;
    }
    route.reverse();
    route
}

fn snapshot(db: &mut Store, p: &Value, block: &str, route: &[&str]) -> Value {
    let output = call(
        db,
        AT,
        json!({"project":p,"mode":"paths","trackId":"custody","blockId":block,"path":route}),
    );
    assert_eq!(output["rows"].as_array().unwrap().len(), 1);
    output["rows"][0].clone()
}

#[test]
fn shortest_opposite_witnesses_both_replay_and_a_failed_check_still_changes_state() {
    let p = project();
    let report = report(&p, "paths");
    assert_eq!(report["complete"], true);
    let pack = event(&report, "pack");
    assert_eq!(pack["issue"], "mismatch");
    assert_eq!(pack["actual"], "rack");
    assert_eq!(path(&report, &pack["success"]), ["turn", "cross"]);
    assert_eq!(path(&report, &pack["failure"]), ["bypass"]);
    let inspect = event(&report, "inspect");
    assert_eq!(path(&report, &inspect["success"]), ["bypass"]);
    assert!(inspect.get("failure").is_none());
    let mut db = Store::open(":memory:").unwrap();
    // Independently replay the checker output in both the ordinary player and the state inspector.
    for e in p["worldTracks"][0]["events"].as_array().unwrap() {
        let id = e["id"].as_str().unwrap();
        let row = event(&report, id);
        for (result, passes) in [("success", true), ("failure", false)] {
            if let Some(slot) = row.get(result) {
                let route = path(&report, slot);
                let frame = call(&mut db, "play", json!({"project":p,"path":route}));
                assert_eq!(frame["sceneId"], row["sceneId"]);
                let at = call(
                    &mut db,
                    AT,
                    json!({"project":p,"mode":"paths","path":route,"blockId":e["blockId"]}),
                );
                let observed = at["rows"][0]["events"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .find(|x| x["eventId"] == id)
                    .unwrap();
                assert_eq!(observed["passed"], passes);
                if !passes {
                    assert_eq!(observed["before"], row["actual"]);
                }
            }
        }
    }
    let shortcut = snapshot(&mut db, &p, "wrap", &["bypass"]);
    assert_eq!(shortcut["before"], "rack");
    assert_eq!(shortcut["after"], "box");
    assert!(shortcut["events"][0].get("origin").is_none());
    assert_eq!(
        shortcut["events"][1]["origin"],
        json!({"eventId":"pack","step":1})
    );
}

#[test]
fn manuscript_order_skips_omissions_but_playable_paths_include_them_and_keep_unplaced_drafts() {
    let mut p = project();
    let outline = report(&p, "outline");
    assert_eq!(outline["routes"], json!([null]));
    assert_eq!(event(&outline, "pack")["success"], 0);
    assert!(event(&outline, "inspect").get("issue").is_none());
    p["worldTracks"][0]["events"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    let reordered = report(&p, "outline");
    assert_eq!(event(&reordered, "inspect")["actual"], "pocket");
    assert_eq!(event(&reordered, "inspect")["failure"], 0);
    assert_eq!(event(&reordered, "pack")["success"], 0);
    p["scenes"][2]["productionNumber"] = json!("2B");
    p["scenes"][2]["omitted"] = json!(true);
    let outline = report(&p, "outline");
    assert_eq!(event(&outline, "pack")["actual"], "rack");
    assert_eq!(event(&outline, "collect")["issue"], "unplaced");
    let paths = report(&p, "paths");
    assert_eq!(path(&paths, &event(&paths, "collect")["success"]), ["turn"]);
    let mut db = Store::open(":memory:").unwrap();
    reject(
        &mut db,
        AT,
        json!({"project":p,"mode":"outline","blockId":"lift"}),
    );
    let sealed = call(
        &mut db,
        AT,
        json!({"project":p,"mode":"outline","blockId":"seal"}),
    );
    assert_eq!(
        sealed["rows"][0]["origin"],
        json!({"eventId":"pack","step":2})
    );
    p["worldTracks"][0]["events"][2]
        .as_object_mut()
        .unwrap()
        .remove("blockId");
    let paths = report(&p, "paths");
    assert_eq!(event(&paths, "collect")["issue"], "unplaced");
    assert_eq!(event(&paths, "collect")["sceneId"], "");
    assert!(event(&paths, "pack").get("success").is_none());
}

#[test]
fn loop_reentry_carries_prior_changes_without_looking_past_the_cursor_or_counting_no_ops() {
    let mut p = project();
    p["scenes"] = json!([scene(
        "mail",
        &[
            ("desk", "The parcel is waiting."),
            ("wrap", "Iris opens the parcel."),
            ("seal", "She repacks the key.")
        ],
        &[("again", "mail")]
    )]);
    p["worldTracks"][0]["events"] = json!([
       {"id":"inspect","blockId":"desk","expected":"box","note":""},
       {"id":"open","blockId":"wrap","next":"pocket","note":""},
       {"id":"same","blockId":"wrap","next":"pocket","note":""},
       {"id":"hold","blockId":"wrap","expected":"pocket","note":""},
       {"id":"pack","blockId":"seal","next":"box","note":""}
    ]);
    let r = report(&p, "paths");
    assert_eq!(r["complete"], true);
    assert_eq!(event(&r, "inspect")["failure"], 0);
    assert_eq!(path(&r, &event(&r, "inspect")["success"]), ["again"]);
    let mut db = Store::open(":memory:").unwrap();
    let first = snapshot(&mut db, &p, "desk", &[]);
    assert_eq!(first["before"], "rack");
    assert_eq!(first["after"], "rack");
    assert!(first.get("origin").is_none());
    let route = ["again"; 3];
    let row = snapshot(&mut db, &p, "wrap", &route);
    assert_eq!(row["before"], "box");
    assert_eq!(row["after"], "pocket");
    let previous = json!({"eventId":"pack","step":2});
    assert_eq!(row["origin"], previous);
    assert_eq!(row["events"][0]["origin"], previous);
    assert_eq!(
        row["events"][2]["origin"],
        json!({"eventId":"open","step":3})
    );
    let later = snapshot(&mut db, &p, "seal", &route);
    assert_eq!(later["origin"], json!({"eventId":"open","step":3}));
    assert_eq!(later["after"], "box");
}

#[test]
fn different_attributes_of_the_same_object_are_independent_and_filterable() {
    let mut p = project();
    p["worldTracks"].as_array_mut().unwrap().push(json!({
        "id":"surface","entryId":"brass","title":"Finish","initial":"clean","notes":"",
        "states":[{"id":"clean","label":"Polished"},{"id":"salt","label":"Tarnished"}],
        "events":[{"id":"weather","blockId":"lift","next":"salt","note":""},
            {"id":"shine","blockId":"seal","expected":"clean","note":""}]
    }));
    let mut db = Store::open(":memory:").unwrap();
    let req = json!({"project":p,"mode":"paths","trackId":"surface"});
    let one = call(&mut db, CHECK, req);
    assert_eq!(one["results"].as_array().unwrap().len(), 2);
    let shine = event(&one, "shine");
    assert_eq!(path(&one, &shine["failure"]), ["turn", "cross"]);
    assert_eq!(path(&one, &shine["success"]), ["bypass"]);
    let all = call(
        &mut db,
        AT,
        json!({"project":p,"mode":"paths","blockId":"seal","path":["turn","cross"]}),
    );
    assert_eq!(all["rows"].as_array().unwrap().len(), 2);
    for (track, state) in [("surface", "salt"), ("custody", "box")] {
        let at = call(
            &mut db,
            AT,
            json!({"project":p,"mode":"paths","blockId":"seal","path":["turn","cross"],"trackId":track}),
        );
        let row = &at["rows"][0];
        assert_eq!(row["trackId"], track);
        assert_eq!(row["after"], state);
        assert!(all["rows"].as_array().unwrap().contains(row));
    }
}

#[test]
fn guarded_choices_custom_starts_and_stale_routes_agree_with_the_player() {
    let mut p = project();
    p["startSceneId"] = json!("hall");
    p["variables"] = json!([{"id":"coins","name":"Postage","description":"","kind":"number","initial":0,"min":0,"max":5}]);
    p["scenes"][0]["choices"][1]["condition"] = json!("stamp");
    p["scenes"][0]["choices"][1]["logic"] = json!({"mode":"all",
        "tests":[{"variable":"coins","op":"ge","value":2}],"effects":[]});
    p["scenes"][1]["choices"][0]["condition"] = json!("stamp");
    p["scenes"].as_array_mut().unwrap().swap(0, 2);
    let r = report(&p, "paths");
    assert_eq!(event(&r, "collect")["issue"], "unreachable");
    assert!(event(&r, "pack").get("success").is_none());
    let mut db = Store::open(":memory:").unwrap();
    for (flags, coins, allowed) in [
        (vec![], 3, false),
        (vec!["stamp"], 1, false),
        (vec!["stamp"], 3, true),
        (vec!["stamp"], 6, false),
    ] {
        let mut req = json!({"project":p,"initial":flags,"initialValues":{"coins":coins},"path":["turn","cross"]});
        assert_eq!(db.call("play", req.clone()).is_ok(), allowed);
        req["mode"] = json!("paths");
        req["blockId"] = json!("wrap");
        if allowed {
            assert_eq!(call(&mut db, AT, req)["rows"][0]["before"], "pocket");
        } else {
            reject(&mut db, AT, req);
        }
    }
    let visit = call(
        &mut db,
        AT,
        json!({"project":p,"mode":"paths","start":"counter","path":["cross"],"blockId":"desk"}),
    );
    assert_eq!(
        visit["rows"][0]["origin"],
        json!({"eventId":"collect","step":0})
    );
    // A once-only stamp can unlock a route that depends on taking that exact choice.
    p["scenes"][2]["choices"].as_array_mut().unwrap().push(json!({
        "id":"pay","label":"Buy a stamp","effect":"stamp","condition":"","once":true,"target":"hall",
        "logic":{"mode":"all","tests":[],"effects":[{"op":"add","variable":"coins","value":2}]}
    }));
    p["scenes"][2]["choices"][1]["prior"] =
        json!({"mode":"all","tests":[{"choice":"pay","taken":true}]});
    let r = report(&p, "paths");
    let route = path(&r, &event(&r, "pack")["success"]);
    assert_eq!(route, ["pay", "turn", "cross"]);
    let snapshot = json!({"project":p,"mode":"paths","path":route,"blockId":"wrap"});
    assert_eq!(
        call(&mut db, AT, snapshot.clone())["rows"][0]["before"],
        "pocket"
    );
    reject(
        &mut db,
        AT,
        json!({"project":p,"mode":"paths","path":["pay","pay"],"blockId":"wait"}),
    );
    p["scenes"][2]["choices"][1]["target"] = json!("line");
    let mut stale = snapshot;
    stale["project"] = p;
    reject(&mut db, AT, stale);
}

#[test]
fn inspector_rejects_wrong_scene_unknown_track_and_impossible_or_mixed_evidence() {
    let p = project();
    let mut db = Store::open(":memory:").unwrap();
    for mut req in [
        json!({"mode":"paths","blockId":"lift","path":["bypass"]}),
        json!({"mode":"paths","blockId":"lift","start":"missing"}),
        json!({"mode":"paths","blockId":"lift","path":["expired"]}),
        json!({"mode":"paths","blockId":"wait","trackId":"removed"}),
        json!({"mode":"paths","blockId":"queue"}),
        json!({"mode":"outline","blockId":"wrap","path":["bypass"]}),
    ] {
        req["project"] = p.clone();
        reject(&mut db, AT, req);
    }
    reject(
        &mut db,
        CHECK,
        json!({"project":p,"mode":"paths","trackId":"missing"}),
    );
    reject(
        &mut db,
        CHECK,
        json!({"project":p,"mode":"paths","initial":["stamp"]}),
    );
}

#[test]
fn budget_exhaustion_preserves_known_examples_and_leaves_unproven_events_open() {
    let mut p = project();
    p["scenes"][0] = scene(
        "hall",
        &[("wait", "The clock ticks.")],
        &[("bypass", "mail"), ("tick", "hall"), ("turn", "counter")],
    );
    p["variables"] = json!([{"id":"seconds","kind":"number","name":"Wait","description":"",
        "min":0,"max":100_000,"initial":0}]);
    p["scenes"][0]["choices"][1]["logic"] = json!({"mode":"all","tests":[],"effects":[
        {"op":"add","variable":"seconds","value":1}]});
    p["scenes"][0]["choices"][2]["logic"] = json!({"mode":"all","tests":[
        {"op":"eq","variable":"seconds","value":100_000}],"effects":[]});
    let r = report(&p, "paths");
    assert_eq!(r["complete"], false);
    let pack = event(&r, "pack");
    assert_eq!(pack["complete"], false);
    assert_eq!(path(&r, &pack["failure"]), ["bypass"]);
    assert_eq!(pack["issue"], "mismatch");
    assert!(pack.get("success").is_none());
    let collect = event(&r, "collect");
    assert_eq!(collect["complete"], false);
    assert!(collect.get("issue").is_none());
}

#[test]
fn many_checks_can_share_one_witness_but_visits_cannot_exhaust_the_inspector() {
    let mut p = project();
    p["scenes"][2] = scene(
        "counter",
        &[("lift", "The key hangs on its hook.")],
        &[("again", "counter")],
    );
    let checks: Vec<_> = (0..10_000)
        .map(|i| {
            json!({
                "id":format!("check{i}"),"expected":"rack","blockId":"lift","note":""
            })
        })
        .collect();
    p["worldTracks"][0]["events"] = json!(checks);
    let r = report(&p, "paths");
    assert_eq!(r["results"].as_array().unwrap().len(), 10_000);
    let slot = &event(&r, "check0")["success"];
    assert_eq!(path(&r, slot), ["turn"]);
    assert!(
        r["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|e| &e["success"] == slot)
    );
    let mut route = vec!["turn"];
    route.extend(["again"; 201]);
    let mut db = Store::open(":memory:").unwrap();
    reject(
        &mut db,
        AT,
        json!({"project":p,"mode":"paths","blockId":"lift","path":route}),
    );
    p["worldTracks"][0]["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({
        "id":"excess","expected":"rack","note":""}));
    reject(&mut db, "validate", json!({"project":p}));
}

fn track(n: usize, count: usize) -> Value {
    let states: Vec<_> = (0..count)
        .map(|i| json!({"id":format!("s{n}-{i}"),"label":format!("Stage {i}")}))
        .collect();
    json!({"id":format!("t{n}"),"title":format!("Wear {n}"),"entryId":"brass","notes":"",
        "initial":format!("s{n}-0"),"states":states,"events":[]})
}

#[test]
fn state_caps_apply_per_track_and_per_project_and_ids_are_globally_stable() {
    let mut p = project();
    let mut db = Store::open(":memory:").unwrap();
    p["worldTracks"] = json!([track(0, 65)]);
    reject(&mut db, "validate", json!({"project":p}));
    let tracks: Vec<_> = (0..1000).map(|i| track(i, 10)).collect();
    p["worldTracks"] = json!(tracks);
    call(&mut db, "validate", json!({"project":p}));
    p["worldTracks"][0] = track(0, 11);
    reject(&mut db, "validate", json!({"project":p}));
    p["worldTracks"][0] = track(0, 1);
    p["worldTracks"]
        .as_array_mut()
        .unwrap()
        .push(track(1000, 1));
    reject(&mut db, "validate", json!({"project":p}));
    let mut p = project();
    p["worldTracks"].as_array_mut().unwrap().push(track(1, 64));
    p["worldTracks"][1]["events"] =
        json!([{"id":"polish","blockId":"lift","next":"s1-63","note":""}]);
    call(&mut db, "validate", json!({"project":p}));
    for (ptr, value) in [
        ("/id", "custody"),
        ("/states/1/id", "pocket"),
        ("/events/0/id", "pack"),
        ("/events/0/next", "rack"),
        ("/initial", "box"),
    ] {
        let mut bad = p.clone();
        *bad["worldTracks"][1].pointer_mut(ptr).unwrap() = json!(value);
        reject(&mut db, "validate", json!({"project":bad}));
    }
}

#[test]
fn validation_rejects_ambiguous_or_dangling_data_and_checks_byte_lengths() {
    let mut p = project();
    let mut db = Store::open(":memory:").unwrap();
    p["worldTracks"][0]["title"] = json!("é".repeat(512));
    p["worldTracks"][0]["notes"] = json!("é".repeat(32768));
    p["worldTracks"][0]["events"][0]["note"] = json!("A\r\nB\tC");
    call(&mut db, "validate", json!({"project":p}));
    for (ptr, value) in [
        ("/entryId", json!("unknown")),
        ("/title", json!(" ")),
        ("/title", json!("é".repeat(513))),
        ("/notes", json!("é".repeat(32769))),
        ("/states", json!([])),
        ("/states/2/label", json!("  hOOK behind the CLERK  ")),
        ("/states/2/label", json!("x\ny")),
        ("/states/2/label", json!("é".repeat(513))),
        ("/states/2/link", json!({"kind":"entry","target":"brass"})),
        ("/states/2/link", json!({"kind":"scene","target":"mail"})),
        (
            "/states/2/link",
            json!({"kind":"character","target":"office"}),
        ),
        ("/states/2/link", Value::Null),
        ("/events/0/blockId", json!("turn")),
        ("/events/0/blockId", json!("")),
        ("/events/0/expected", Value::Null),
        ("/events/0/next", json!("")),
        ("/events/0/next", json!("missing")),
        ("/events/0/note", json!("bad\u{0}note")),
        (
            "/events/0",
            json!({"id":"pack","blockId":"wrap","note":"no check or change"}),
        ),
    ] {
        let mut bad = project();
        *bad["worldTracks"][0].pointer_mut(ptr).unwrap() = value;
        reject(&mut db, "save", json!({"project":bad}));
    }
    assert_eq!(call(&mut db, "list", json!({})), json!([]));
}

#[test]
fn legacy_projects_and_saved_history_keep_world_notes_out_of_shared_surfaces() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let tracks = p.as_object_mut().unwrap().remove("worldTracks").unwrap();
    assert_eq!(
        report(&p, "paths"),
        json!({"complete":true,"results":[],"routes":[null]})
    );
    let mut current = call(&mut db, "save", json!({"project":p}));
    assert!(current.get("worldTracks").is_none());
    current["worldTracks"] = tracks.clone();
    let saved = call(&mut db, "save", json!({"project":current}));
    assert_eq!(saved["worldTracks"], tracks);
    let backup = call(&mut db, "export", json!({"project":saved,"format":"json"}));
    let imported = call(&mut db, "import", json!({"text":backup,"format":"json"}));
    assert_eq!(imported["worldTracks"], tracks);
    let public = call(
        &mut db,
        "runtimeBuild",
        json!({"project":saved,"options":{
        "startSceneId":"","reachableOnly":false,"directions":true,"audio":true,
        "locales":[],"requireFinal":true,"allowFallback":true},"emit":true}),
    );
    let package = public["content"].as_str().unwrap();
    assert!(package.contains("The clerk seals it."));
    assert!(!package.contains("Private"));
    assert!(!package.contains("worldTracks"));
    for format in ["fountain", "fdx", "csv"] {
        let text = call(&mut db, "export", json!({"project":saved,"format":format}));
        assert!(!text.as_str().unwrap().contains("Private"));
    }
    let library = call(
        &mut db,
        "worldCopySource",
        json!({"id":"post","revision":2}),
    );
    assert!(!library.to_string().contains("Private"));
    assert!(library.get("worldTracks").is_none());
    let review = db.review_project("post").unwrap();
    assert_eq!(review["world"], saved["world"]);
    assert!(review.get("worldTracks").is_none());
    let old = call(
        &mut db,
        "restore",
        json!({"id":"post","revision":2,"fromRevision":1}),
    );
    assert!(old.get("worldTracks").is_none());
    let back = call(
        &mut db,
        "restore",
        json!({"id":"post","revision":3,"fromRevision":2}),
    );
    assert_eq!(back["worldTracks"], tracks);
}

#[test]
fn editorial_analysis_requires_edit_access_to_the_active_project() {
    let mut db = Store::open(":memory:").unwrap();
    let accounts = [
        ("host", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [host, writer, reader] = &accounts;
    let p = project();
    let commands = [
        (CHECK, json!({"project":p,"mode":"paths"})),
        (AT, json!({"project":p,"mode":"outline","blockId":"lift"})),
    ];
    for (name, request) in &commands {
        assert_eq!(
            db.workspace_call(Some(reader), name, request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    let mut access = |actor: &Account, name: &str, request: Value| {
        db.managed_call(actor, &accounts, name, request)
    };
    access(host, "save", json!({"project":p})).unwrap();
    for (name, request) in &commands {
        assert_eq!(
            access(writer, name, request.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    for (version, role) in [(1, "editor"), (2, "reviewer")] {
        access(
            host,
            "updateProjectAccess",
            json!({"id":"post","version":version,"owner":"host","members":[
                {"username":"writer","access":role},{"username":"reader","access":"reviewer"}
            ]}),
        )
        .unwrap();
        let data = access(writer, "get", json!({"id":"post"})).unwrap();
        assert_eq!(data.get("worldTracks").is_some(), role == "editor");
        for (name, request) in &commands {
            assert_eq!(
                access(reader, name, request.clone()).unwrap_err().code(),
                "forbidden"
            );
            let result = access(writer, name, request.clone());
            if role == "editor" {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code(), "forbidden");
            }
        }
    }
    access(host, "archive", json!({"id":"post","revision":1})).unwrap();
    for (name, request) in &commands {
        assert_eq!(
            access(host, name, request.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
}

fn image_asset(db: &mut Store, suffix: &str) -> Value {
    let bytes = format!(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII{suffix}"
    );
    let mut image = call(db, "putAsset", json!({"mime":"image/png","base64":bytes}));
    image["id"] = json!("reference");
    image["description"] = json!("Lighting reference");
    image["name"] = json!("Cover");
    image
}

#[test]
fn optional_image_is_a_real_project_asset_and_cannot_be_substituted_with_sound() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let image = image_asset(&mut db, "=");
    p["worldTracks"][0]["states"][0]["assetId"] = json!("reference");
    reject(&mut db, "validate", json!({"project":p}));
    p["assets"] = json!([image]);
    let saved = call(&mut db, "save", json!({"project":p}));
    assert_eq!(saved["worldTracks"], p["worldTracks"]);
    let mut unlinked = saved;
    unlinked.as_object_mut().unwrap().remove("worldTracks");
    call(&mut db, "save", json!({"project":unlinked}));
    let mut links = |kind: &str, id: &str, revision: u32| {
        let r = call(
            &mut db,
            "referenceRead",
            json!({"id":"post","revision":revision,"kind":kind,"targetId":id}),
        );
        r["context"]["labels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|x| {
                (
                    x["kind"].as_str().unwrap().to_owned(),
                    x["targetId"].as_str().unwrap().to_owned(),
                )
            })
            .collect::<Vec<_>>()
    };
    let owner = links("entry", "brass", 1);
    for (kind, id) in [
        ("entry", "case"),
        ("location", "office"),
        ("character", "iris"),
        ("asset", "reference"),
        ("block", "lift"),
        ("scene", "mail"),
    ] {
        if kind != "scene" {
            assert!(
                owner.contains(&(kind.to_owned(), id.to_owned())),
                "missing {kind}/{id}"
            );
        }
        let key = ("entry".to_owned(), "brass".to_owned());
        assert!(
            links(kind, id, 1).contains(&key),
            "missing reverse reference on {kind}/{id}"
        );
        assert!(
            !links(kind, id, 2).contains(&key),
            "stale reverse reference on {kind}/{id}"
        );
    }
    let mut audio = call(
        &mut db,
        "putAsset",
        json!({"mime":"audio/wav","base64":"UklGRjAwMDBXQVZFMQ=="}),
    );
    audio["id"] = json!("reference");
    audio["description"] = json!("");
    audio["name"] = json!("Bell");
    p["assets"] = json!([audio]);
    reject(&mut db, "validate", json!({"project":p}));
    p["worldTracks"][0]["states"][0]
        .as_object_mut()
        .unwrap()
        .remove("assetId");
    call(&mut db, "validate", json!({"project":p}));
}

#[test]
fn track_search_targets_the_entry_without_offering_bulk_replacement() {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":project()}));
    for (phrase, field) in [
        ("Keeper of the key", "title"),
        ("Private staging plan", "notes"),
        ("Inside Iris's coat", "label"),
        ("Private insert shot", "notes"),
    ] {
        let r = call(
            &mut db,
            "projectSearch",
            json!({"id":"post","revision":1,"query":{
                "text":phrase,"areas":["world"]
            }}),
        );
        let hits = r["hits"].as_array().unwrap();
        assert_eq!(hits.len(), 1, "{r}");
        let h = &hits[0];
        assert_eq!(h["kind"], "entry");
        assert_eq!(h["id"], "brass");
        assert_eq!(h["field"], field);
        assert_eq!(h["editable"], false);
    }
}

#[test]
fn anchors_follow_a_move_but_deletion_and_passage_copy_leave_the_original_identity_alone() {
    let mut db = Store::open(":memory:").unwrap();
    let before = call(&mut db, "save", json!({"project":project()}));
    let action = |verb, revision, from| {
        json!({"id":"post","revision":revision,"sceneId":from,
        "blockIds":["lift"],"action":verb,"acknowledge":true})
    };
    for (verb, revision) in [("duplicate", 1), ("move", 2)] {
        let mut req = action(verb, revision, "counter");
        req["destination"] = json!({"sceneId":"line"});
        let next = call(&mut db, "rangeApply", req);
        let location = if verb == "move" { "line" } else { "counter" };
        assert_eq!(
            event(&report(&next, "outline"), "collect")["sceneId"],
            location
        );
        assert_eq!(next["worldTracks"], before["worldTracks"]);
    }
    let req = action("delete", 3, "line");
    let preview = call(&mut db, "rangePreview", req.clone());
    assert_eq!(preview["impact"]["worldEvents"], 1);
    let deleted = call(&mut db, "rangeApply", req);
    assert_eq!(
        event(&report(&deleted, "paths"), "collect")["issue"],
        "unplaced"
    );
    let detached = &deleted["worldTracks"][0]["events"][2];
    assert!(detached.get("blockId").is_none());
    assert_eq!(detached["next"], "pocket");
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"post","revision":4,"fromRevision":1}),
    );
    assert_eq!(restored["worldTracks"], before["worldTracks"]);
}

#[test]
fn restoring_a_cut_warns_about_unplaced_events_and_preserves_manual_reassignment() {
    let mut db = Store::open(":memory:").unwrap();
    let before = call(&mut db, "save", json!({"project":project()}));
    let id = uuid::Uuid::new_v4().to_string();
    let mut cut = call(
        &mut db,
        "cutSave",
        json!({"id":"post","revision":1,"sceneId":"mail",
        "blockIds":["wrap"],"cutId":id,"title":"Wrapping","note":"","remove":true,"acknowledge":true}),
    );
    let restore = |revision| json!({"id":"post","revision":revision,"cutId":id,"version":1,"mode":"restore","acknowledge":true});
    let preview = call(&mut db, "cutInsertPreview", restore(2));
    assert_eq!(preview["impact"]["worldEvents"], 2);
    cut["worldTracks"][0]["events"][0]["blockId"] = json!("desk");
    call(&mut db, "save", json!({"project":cut}));
    let preview = call(&mut db, "cutInsertPreview", restore(3));
    assert_eq!(preview["impact"]["worldEvents"], 1);
    let restored = call(&mut db, "cutInsertApply", restore(3));
    assert_eq!(restored["scenes"], before["scenes"]);
    assert_eq!(restored["worldTracks"], cut["worldTracks"]);
}

#[test]
fn cast_merge_redirects_only_character_links_without_rewriting_history() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    // Location, linked entry and removed character intentionally share their ID.
    p["locations"][0]["id"] = json!("iris");
    p["world"]["entries"][1]["id"] = json!("iris");
    p["worldTracks"][0]["states"][0]["link"]["target"] = json!("iris");
    p["worldTracks"][0]["states"][2]["link"]["target"] = json!("iris");
    call(&mut db, "save", json!({"project":p}));
    let mut req = json!({"id":"post","revision":1,"keepId":"lee","removeIds":["iris"]});
    let preview = call(&mut db, "castMergePreview", req.clone());
    assert_eq!(preview["impact"]["worldStates"], 1);
    req["acknowledge"] = json!(true);
    let merged = call(&mut db, "castMergeApply", req);
    p["worldTracks"][0]["states"][1]["link"]["target"] = json!("lee");
    assert_eq!(merged["worldTracks"], p["worldTracks"]);
}

fn merge(left: fn(&mut Value), right: fn(&mut Value), path: Value, side: &str) -> Value {
    let mut db = Store::open(":memory:").unwrap();
    let mut local = call(&mut db, "save", json!({"project":project()}));
    let mut latest = local.clone();
    left(&mut local);
    right(&mut latest);
    resolve_merge(db, local, latest, path, side)
}

fn resolve_merge(mut db: Store, local: Value, latest: Value, path: Value, side: &str) -> Value {
    call(&mut db, "save", json!({"project":latest}));
    let mut input = json!({"project":local,"latestRevision":2});
    let preview = call(&mut db, "mergePreview", input.clone());
    let conflicts = preview["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 1, "{preview}");
    assert_eq!(conflicts[0]["path"], path);
    reject(&mut db, "mergeApply", input.clone());
    input["resolutions"] = json!([{"id":conflicts[0]["id"],"side":side}]);
    let review = call(&mut db, "mergePreview", input.clone());
    assert!(review["problem"].is_null(), "{review}");
    let result = call(&mut db, "mergeApply", input);
    assert_eq!(review["result"]["worldTracks"], result["worldTracks"]);
    assert_eq!(result, call(&mut db, "get", json!({"id":"post"})));
    result
}

#[test]
fn a_new_reference_cannot_silently_adopt_a_different_image_under_the_same_id() {
    for side in ["local", "latest"] {
        let mut db = Store::open(":memory:").unwrap();
        let mut p = project();
        let original = image_asset(&mut db, "=");
        let replacement = image_asset(&mut db, "A");
        assert_ne!(original["hash"], replacement["hash"]);
        p["assets"] = json!([original]);
        let mut local = call(&mut db, "save", json!({"project":p}));
        let mut latest = local.clone();
        local["assets"][0] = replacement.clone();
        let state = json!({"id":"hook","label":"On the spare hook","assetId":"reference"});
        latest["worldTracks"][0]["states"]
            .as_array_mut()
            .unwrap()
            .push(state);
        let merged = resolve_merge(
            db,
            local,
            latest,
            json!(["assets", "reference", "$file"]),
            side,
        );
        let saved = &merged["worldTracks"][0]["states"][3];
        assert_eq!(saved["label"], "On the spare hook");
        if side == "local" {
            assert_eq!(merged["assets"][0], replacement);
            assert!(saved.get("assetId").is_none());
        } else {
            assert_eq!(merged["assets"][0], original);
            assert_eq!(saved["assetId"], "reference");
        }
    }
}

#[test]
fn merging_one_sided_actions_never_builds_an_empty_event_or_a_hybrid_link() {
    for side in ["local", "latest"] {
        let p = merge(
            |p| {
                p["worldTracks"][0]["events"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("expected");
                p["worldTracks"][0]["title"] = json!("Chain of custody");
            },
            |p| {
                p["worldTracks"][0]["events"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("next");
                p["worldTracks"][0]["events"][0]["note"] = json!("Check with wardrobe.");
            },
            json!(["worldTracks", "custody", "events", "pack", "$action"]),
            side,
        );
        let track = &p["worldTracks"][0];
        assert_eq!(track["title"], "Chain of custody");
        let event = &track["events"][0];
        assert_eq!(event["note"], "Check with wardrobe.");
        assert_eq!(event.get("next").is_some(), side == "local");
        assert_eq!(event.get("expected").is_some(), side == "latest");
        let p = merge(
            |p| p["worldTracks"][0]["states"][1]["link"]["target"] = json!("lee"),
            |p| {
                p["worldTracks"][0]["states"][1]["link"] =
                    json!({"kind":"location","target":"office"})
            },
            json!(["worldTracks", "custody", "states", "pocket", "link"]),
            side,
        );
        let target = if side == "local" {
            json!({"kind":"character","target":"lee"})
        } else {
            json!({"kind":"location","target":"office"})
        };
        assert_eq!(p["worldTracks"][0]["states"][1]["link"], target);
    }
}

#[test]
fn resolving_a_concurrently_deleted_anchor_keeps_the_new_event_as_a_draft_or_restores_its_line() {
    for side in ["local", "latest"] {
        let p = merge(
            |p| {
                p["scenes"][3]["blocks"].as_array_mut().unwrap().remove(0);
            },
            |p| {
                let check = json!({"id":"before","blockId":"desk","expected":"pocket",
                    "note":"Check before wrapping."});
                p["worldTracks"][0]["events"]
                    .as_array_mut()
                    .unwrap()
                    .push(check);
            },
            json!(["scenes", "mail", "blocks", "desk", "$references"]),
            side,
        );
        let row = &p["worldTracks"][0]["events"][3];
        assert_eq!(row["note"], "Check before wrapping.");
        assert_eq!(row.get("blockId").is_some(), side == "latest");
        assert_eq!(
            p["scenes"][3]["blocks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|b| b["id"] == "desk"),
            side == "latest"
        );
    }
}

#[test]
fn deleting_a_state_resolves_new_required_references_with_it_and_keeps_unrelated_edits() {
    for side in ["local", "latest"] {
        let p = merge(
            |p| {
                let track = &mut p["worldTracks"][0];
                track["states"].as_array_mut().unwrap().remove(1);
                track["events"][0]["expected"] = json!("box");
                track["events"][2]["next"] = json!("box");
            },
            |p| {
                let track = &mut p["worldTracks"][0];
                track["notes"] = json!("Check the lining.");
                let check = json!({"id":"frisk","blockId":"desk","expected":"pocket","note":""});
                track["events"].as_array_mut().unwrap().push(check);
            },
            json!(["worldTracks", "custody", "states", "pocket", "$references"]),
            side,
        );
        let track = &p["worldTracks"][0];
        assert_eq!(track["notes"], "Check the lining.");
        let kept = side == "latest";
        assert_eq!(
            track["states"].as_array().unwrap().len(),
            if kept { 3 } else { 2 }
        );
        assert_eq!(
            track["events"].as_array().unwrap().len(),
            if kept { 4 } else { 3 }
        );
        let target = if kept { "pocket" } else { "box" };
        assert_eq!(track["events"][0]["expected"], target);
        assert_eq!(track["events"][2]["next"], target);
    }
}

#[test]
fn deleting_an_optional_location_link_never_discards_the_new_state_label() {
    for side in ["local", "latest"] {
        let p = merge(
            |p| {
                p["locations"] = json!([]);
                p["worldTracks"][0]["states"][0]
                    .as_object_mut()
                    .unwrap()
                    .remove("link");
            },
            |p| {
                let state = json!({"id":"drawer","label":"Locked in the till","link":{"kind":"location","target":"office"}});
                p["worldTracks"][0]["states"]
                    .as_array_mut()
                    .unwrap()
                    .push(state);
            },
            json!(["locations", "office", "$references"]),
            side,
        );
        let state = &p["worldTracks"][0]["states"][3];
        assert_eq!(state["label"], "Locked in the till");
        assert_eq!(state.get("link").is_some(), side == "latest");
    }
}

fn visiting() -> Value {
    let mut p = project();
    p["characterArcs"] = json!([{"id":"trust","characterId":"iris","title":"Trust","initial":-2,
    "low":"Low","high":"High","description":"Private arc","points":[
        {"id":"ship","sceneId":"mail","title":"Send","expected":4,"value":1,"motivation":"","action":"","outcome":""},
        {"id":"take","sceneId":"counter","title":"Take","value":4,"motivation":"","action":"","outcome":""}
    ]}]);
    p["relationships"] = json!([{"id":"trusts","from":"iris","to":"lee","label":"Unsure","description":"",
        "turns":[{"id":"t1","sceneId":"counter","label":"A friend","description":""}]}]);
    p["facts"] = json!([{"id":"code","title":"The safe code","notes":"Private fact","initial":["lee"],"events":[
        {"id":"share","kind":"tell","characterId":"lee","recipientId":"iris","blockId":"lift"},
        {"id":"relay","kind":"tell","characterId":"iris","recipientId":"lee","blockId":"wrap"},
        {"id":"check","kind":"knows","characterId":"iris","blockId":"desk"},
        {"id":"lost","kind":"forget","characterId":"iris","blockId":"seal"}
    ]}]);
    p["scenes"][2]["productionNumber"] = json!("3");
    p["scenes"][2]["omitted"] = json!(true);
    json!({"project":p,"route":{"start":"","initial":[],"initialValues":{},"path":["turn","cross"]},
        "scenes":["hall","counter","mail"],"visit":2,"continuity":true,"details":true})
}

#[test]
fn path_comparison_distinguishes_arrival_from_changes_in_the_selected_scene() {
    let mut db = Store::open(":memory:").unwrap();
    let mut req = visiting();
    let report = call(&mut db, "scriptPath", req.clone());
    let state = &report["continuity"];
    assert_eq!(state["arcs"], json!([{"prior":[1,1],"changes":[0]}]));
    assert_eq!(state["relationships"], json!([{"prior":[0,1]}]));
    assert_eq!(
        state["facts"],
        json!([{"iris":{"prior":[0,1],"changes":[3]}}])
    );
    assert_eq!(state["tracks"], json!([{"prior":[2,1],"changes":[0]}]));
    assert!(!state.to_string().contains("Private"));
    req["route"]["path"] = json!(["bypass"]);
    req["scenes"] = json!(["hall", "mail"]);
    req["visit"] = json!(1);
    let bypass = call(&mut db, "scriptPath", req.clone());
    let state = &bypass["continuity"];
    assert_eq!(state["arcs"], json!([{"changes":[0],"failed":[[0,null]]}]));
    assert_eq!(state["relationships"], json!([{}]));
    assert_eq!(
        state["facts"],
        json!([{"iris":{"failed":[[2,null],[1,null]]}}])
    );
    assert_eq!(
        state["tracks"],
        json!([{"changes":[0],"failed":[[0,null]]}])
    );
    req["continuity"] = json!(false);
    let normal = call(&mut db, "scriptPath", req);
    assert!(normal.get("continuity").is_none());
    assert_eq!(normal["menu"], bypass["menu"]);
}

#[test]
fn loops_keep_the_last_real_change_and_check_the_exact_paragraph_in_event_order() {
    let mut db = Store::open(":memory:").unwrap();
    let mut req = visiting();
    req["project"]["scenes"][2]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"again","target":"counter","label":"Again","condition":"","effect":""}));
    req["route"]["path"] = json!(["turn", "again", "cross"]);
    req["scenes"] = json!(["hall", "counter", "counter", "mail"]);
    req["visit"] = json!(3);
    req["project"]["worldTracks"][0]["events"][1]["expected"] = json!("pocket");
    let report = call(&mut db, "scriptPath", req.clone());
    let state = &report["continuity"];
    assert_eq!(state["arcs"][0]["prior"], json!([1, 2]));
    assert_eq!(state["relationships"][0]["prior"], json!([0, 2]));
    assert_eq!(state["facts"][0]["iris"]["prior"], json!([0, 1]));
    assert_eq!(
        state["tracks"],
        json!([{"prior":[2,1],"changes":[0],"failed":[[1,0]]}])
    );
    req["visit"] = json!(2);
    let repeated = call(&mut db, "scriptPath", req);
    assert_eq!(
        repeated["continuity"]["arcs"][0],
        json!({"prior":[1,1],"changes":[1]})
    );
    assert_eq!(
        repeated["continuity"]["tracks"][0],
        json!({"prior":[2,1],"failed":[[2,2]]})
    );
}

#[test]
fn a_redirect_never_exposes_an_unverified_visit_or_the_fallback_menu_as_that_visit() {
    let mut db = Store::open(":memory:").unwrap();
    let mut req = visiting();
    req["project"]["scenes"][2]["choices"][0]["target"] = json!("hall");
    let report = call(&mut db, "scriptPath", req.clone());
    assert_eq!(report["stop"], "redirected");
    assert_eq!(report["menu"]["visit"], 1);
    assert!(report.get("continuity").is_none());
    req["visit"] = json!(1);
    let verified = call(&mut db, "scriptPath", req);
    assert_eq!(
        verified["continuity"]["facts"],
        json!([{"iris":{"changes":[0]}}])
    );
}

fn audit_cases(db: &mut Store, p: &Value, routes: &[&[&str]]) -> (Value, Value) {
    let saved = call(db, "save", json!({"project":p}));
    let mut tests = Vec::new();
    for (i, path) in routes.iter().enumerate() {
        let case = call(
            db,
            "storyTestSave",
            json!({"id":saved["id"],"revision":1,"name":format!("Path {i}"),"notes":"",
            "route":{"start":"","initial":[],"initialValues":{},"path":path}}),
        );
        tests.push(json!({"testId":case["testId"],"version":case["version"]}));
    }
    (
        saved,
        json!({"id":p["id"],"revision":1,"tests":tests,"continuity":true}),
    )
}

#[test]
fn paged_comparison_keeps_both_routes_and_original_line_numbers_across_pages() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = visiting()["project"].take();
    p["variables"] = json!([{"id":"time","kind":"number","name":"Time",
        "description":"Private variable","min":0,"max":5,"initial":1}]);
    p["objectives"] = json!([{"id":"postage","published":false,"title":"Send the parcel",
        "notes":"Private objective","stages":[{"id":"paid","title":"Postage paid",
        "text":"Private message","notes":"","mode":"all","requires":[],"outcome":"active",
        "trigger":{"kind":"choice","target":"turn"}}]}]);
    p["scenes"][0]["choices"][1]["effect"] = json!("ready");
    p["scenes"][2]["choices"][0]["condition"] = json!("ready");
    p["scenes"][2]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"again","label":"Again","target":"counter","condition":"","effect":"",
            "logic":{"mode":"all","tests":[],"effects":[{"variable":"time","op":"add","value":1}]}
        }));
    p["scenes"][3]["blocks"].as_array_mut().unwrap().insert(
        1,
        json!({"id":"gap","kind":"action","speaker":"","text":"Private words"}),
    );
    p["characters"][0]["description"] = json!("Private biography");
    p["relationships"][0]["turns"][0]["description"] = json!("Private description");
    p["characterArcs"][0]["points"][1]["motivation"] = json!("Private motivation");
    p["world"]["entries"][0]["description"] = json!("Private world");
    p["facts"][0]["events"].as_array_mut().unwrap().insert(
        0,
        json!({"id":"planned","kind":"unaware","characterId":"iris","blockId":""}),
    );
    p["scenes"].as_array_mut().unwrap().splice(
        3..3,
        (0..253).map(|n| scene(&format!("extra{n}"), &[], &[])),
    );
    let (saved, q) = audit_cases(&mut db, &p, &[&["turn", "again", "cross"], &["bypass"]]);
    call(
        &mut db,
        "expandScript",
        json!({"id":"post","revision":1,"project":saved}),
    );
    let page = |offset| json!({"id":"post","revision":2,"comparison":true,"offset":offset});
    let first = call(&mut db, "scriptCards", page(0));
    let second = call(&mut db, "scriptCards", page(256));
    assert_eq!(first["total"], 257);
    assert_eq!(first["rows"][0]["scene"]["blocks"], json!([]));
    assert_eq!(
        first["rows"][2]["scene"]["blocks"],
        json!([{"id":"lift","lineIndex":0}])
    );
    assert_eq!(
        second["rows"][0]["scene"]["blocks"],
        json!([
            {"id":"desk","lineIndex":0},{"id":"wrap","lineIndex":2},{"id":"seal","lineIndex":3}
        ])
    );
    assert!(second.get("catalog").is_none());
    let catalog = &first["catalog"];
    assert_eq!(
        catalog["objectives"][0]["stages"],
        json!([{"id":"paid","title":"Postage paid"}])
    );
    assert_eq!(catalog["characters"][0], json!({"id":"iris","name":"Iris"}));
    assert_eq!(
        catalog["world"]["entries"],
        json!([{"id":"brass","name":"Brass key"}])
    );
    assert_eq!(
        catalog["worldTracks"][0]["states"][0],
        json!({"id":"rack","label":"Hook behind the clerk"})
    );
    assert_eq!(catalog["worldTracks"][0]["events"][2]["next"], "pocket");
    assert_eq!(catalog["characterArcs"][0]["points"][1]["value"], 4);
    assert_eq!(catalog["relationships"][0]["turns"][0]["label"], "A friend");
    assert_eq!(catalog["facts"][0]["events"], p["facts"][0]["events"]);
    for data in [first, second] {
        let body = data.to_string();
        assert!(!body.contains("Private"));
        assert!(!body.contains("Iris slips"));
        assert!(!body.contains("Iris drops"));
    }
    let cases = call(&mut db, "storyTestList", json!({"id":"post","revision":2}));
    for side in 0..2 {
        let case = cases
            .as_array()
            .unwrap()
            .iter()
            .find(|c| c["testId"] == q["tests"][side]["testId"])
            .unwrap();
        for visit in 0..case["scenes"].as_array().unwrap().len() {
            let mut expected = call(
                &mut db,
                "scriptPath",
                json!({"project":p,
                "route":case["route"],"scenes":case["scenes"],"visit":visit,
                "details":true,"continuity":true}),
            );
            expected["revision"] = json!(2);
            let result = call(
                &mut db,
                "scriptComparePaths",
                json!({
                    "id":"post","revision":2,"tests":q["tests"],"side":side,"visit":visit
                }),
            );
            assert_eq!(result, expected);
            if visit == 3 {
                assert_eq!(result["menu"]["details"]["flags"]["ready"]["step"], 0);
                assert_eq!(result["menu"]["details"]["valueSteps"]["time"], 1);
                assert_eq!(result["menu"]["details"]["journal"][0]["step"], 1);
                assert_eq!(
                    result["continuity"]["facts"][0]["iris"]["prior"],
                    json!([1, 1])
                );
                assert_eq!(result["continuity"]["arcs"][0]["prior"], json!([1, 2]));
            }
        }
    }
}

#[test]
fn paged_comparison_rechecks_both_test_versions_and_stops_before_a_redirect() {
    let mut db = Store::open(":memory:").unwrap();
    let mut full = visiting();
    let (mut saved, q) = audit_cases(
        &mut db,
        &full["project"],
        &[&["turn", "cross"], &["bypass"]],
    );
    let mut req = json!({"id":"post","revision":1,"tests":q["tests"],"side":0,"visit":2});
    reject(&mut db, "scriptComparePaths", req.clone());
    saved["scenes"][2]["choices"][0]["target"] = json!("hall");
    full["project"] = saved.clone();
    call(
        &mut db,
        "expandScript",
        json!({"id":"post","revision":1,"project":saved}),
    );
    assert_eq!(
        db.call("scriptComparePaths", req.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    req["revision"] = json!(2);
    for visit in [2, 1] {
        full["visit"] = json!(visit);
        req["visit"] = json!(visit);
        let mut expected = call(&mut db, "scriptPath", full.clone());
        expected["revision"] = json!(2);
        let result = call(&mut db, "scriptComparePaths", req.clone());
        assert_eq!(result, expected);
        assert_eq!(result["stop"], "redirected");
        assert_eq!(result.get("continuity").is_some(), visit == 1);
    }
    for (field, value) in [
        ("visit", json!(3)),
        ("side", json!(2)),
        ("route", full["route"].clone()),
        ("tests", json!([q["tests"][0]])),
        ("tests", json!([q["tests"][1], q["tests"][1]])),
    ] {
        let mut bad = req.clone();
        bad[field] = value;
        reject(&mut db, "scriptComparePaths", bad);
    }
    call(
        &mut db,
        "storyTestUpdate",
        json!({"id":"post","revision":2,
        "testId":q["tests"][1]["testId"],"version":1,"name":"Other","notes":"","recapture":false}),
    );
    assert_eq!(
        db.call("scriptComparePaths", req.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    req["tests"][1]["version"] = json!(2);
    assert_eq!(call(&mut db, "scriptComparePaths", req)["through"], 1);
}

fn check<'a>(report: &'a Value, id: &str) -> &'a Value {
    report["checks"]
        .as_array()
        .unwrap()
        .iter()
        .find(|v| v["eventId"] == id)
        .unwrap()
}

#[test]
fn compare_saved_routes_without_accepting_an_editorial_mismatch_as_a_regression() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = visiting()["project"].take();
    p["facts"][0]["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"future","kind":"unaware","characterId":"iris"}));
    let (saved, mut request) = audit_cases(&mut db, &p, &[&["turn", "cross"], &["bypass"]]);
    let report = call(&mut db, "storyTestRun", request.clone());
    assert!(
        report["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["passed"] == true)
    );
    let data = &report["continuity"];
    assert_eq!(data["complete"], true);
    assert_eq!(data["through"], json!([2, 1]));
    // Six checks on the detour, then the same-line inspection on both visits.
    assert_eq!(data["passed"], 8);
    assert_eq!(data["failed"], 4);
    assert_eq!(data["untested"], 1);
    assert_eq!(check(data, "future")["failed"], 0);
    assert_eq!(
        check(data, "ship")["success"],
        json!({"test":0,"step":2,"actual":4,"origin":{"id":"take","step":1}})
    );
    assert_eq!(
        check(data, "ship")["failure"],
        json!({"test":1,"step":1,"actual":-2})
    );
    assert_eq!(check(data, "check")["success"]["origin"]["id"], "share");
    assert_eq!(check(data, "relay")["failure"]["actual"], false);
    assert_eq!(check(data, "pack")["success"]["origin"]["id"], "collect");
    assert_eq!(check(data, "pack")["failure"]["actual"], "rack");
    assert_eq!(check(data, "inspect")["passed"], 2);
    assert_eq!(
        check(data, "inspect")["success"]["origin"],
        json!({"id":"pack","step":2})
    );
    assert!(!data.to_string().contains("Private"));
    request.as_object_mut().unwrap().remove("continuity");
    let plain = call(&mut db, "storyTestRun", request.clone());
    assert!(plain.get("continuity").is_none());
    assert_eq!(plain["results"], report["results"]);
    assert_eq!(plain["coverage"], report["coverage"]);
    let suite: Value = serde_json::from_str(
        call(&mut db, "storyTestExport", request.clone())
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(
        plotema_core::audit_story_tests(saved, suite).unwrap()["continuity"],
        *data
    );
    request["continuity"] = json!("yes");
    reject(&mut db, "storyTestRun", request);
}

#[test]
fn a_loop_can_supply_both_witnesses_and_a_redirect_cannot_silently_replace_them() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = visiting()["project"].take();
    p["scenes"][2]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"again","target":"counter","label":"Again","condition":"","effect":""}));
    let (mut saved, mut req) = audit_cases(&mut db, &p, &[&["turn", "again", "cross"]]);
    let result = call(&mut db, "storyTestRun", req.clone());
    let pickup = check(&result["continuity"], "collect");
    assert_eq!(
        pickup["success"],
        json!({"test":0,"step":1,"actual":"rack"})
    );
    assert_eq!(
        pickup["failure"],
        json!({"test":0,"step":2,"actual":"pocket","origin":{"id":"collect","step":1}})
    );
    assert_eq!(
        check(&result["continuity"], "check")["success"]["origin"]["step"],
        1
    );
    saved["scenes"][2]["choices"][1]["target"] = json!("mail");
    call(&mut db, "save", json!({"project":saved}));
    assert!(db.call("storyTestRun", req.clone()).is_err());
    req["revision"] = json!(2);
    let rerun = call(&mut db, "storyTestRun", req.clone());
    let data = &rerun["continuity"];
    assert_eq!(data["complete"], false);
    assert_eq!(data["through"], json!([1]));
    assert_eq!(check(data, "collect")["passed"], 1);
    assert_eq!(check(data, "collect")["failed"], 0);
    assert_eq!(check(data, "pack")["passed"], 0);
    assert_eq!(check(data, "pack")["failed"], 0);
    req["tests"][0]["version"] = json!(2);
    assert!(db.call("storyTestRun", req).is_err());
}

#[test]
fn an_expensive_suite_keeps_the_route_result_but_publishes_no_partial_rule_counts() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"wait_here","target":"hall","label":"Wait","condition":"","effect":""}));
    p["worldTracks"][0]["events"] = Value::Array(
        (0..1000)
            .map(|i| json!({"id":format!("look{i}"),"expected":"rack","blockId":"wait","note":""}))
            .collect(),
    );
    let (_, req) = audit_cases(&mut db, &p, &[&vec!["wait_here"; 2000]]);
    let result = call(&mut db, "storyTestRun", req);
    assert_eq!(result["results"][0]["passed"], true);
    assert_eq!(
        result["continuity"],
        json!({"limited":true,"complete":false})
    );
}

fn propose(db: &mut Store, revision: u64) -> Value {
    call(
        db,
        "storyTestPlan",
        json!({"id":"post","revision":revision,"focus":"continuity"}),
    )
}

fn proposal(report: &Value) -> Value {
    let picks = report["rows"]
        .as_array()
        .unwrap()
        .iter()
        .enumerate()
        .map(|(i, _)| json!({"index":i,"name":format!("Review {i}")}))
        .collect::<Vec<_>>();
    json!({"id":"post","revision":1,"focus":"continuity","stamp":report["stamp"],"picks":picks})
}

fn outcome(report: &Value, event: &str, kind: &str) -> usize {
    report["targets"]
        .as_array()
        .unwrap()
        .iter()
        .position(|r| r["rule"]["eventId"] == event && r["kind"] == kind)
        .unwrap()
}

#[test]
fn suggest_the_other_arrival_even_when_the_suite_already_visits_every_rule() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = visiting()["project"].take();
    // The short path already covers the passing examples, including the
    // same-paragraph state change. No normal test reaches the opposite side.
    audit_cases(&mut db, &p, &[&["turn", "cross"]]);
    call(
        &mut db,
        "storyTestSave",
        json!({"id":"post","revision":1,"name":"Skip to the end","notes":"",
              "route":{"start":"mail","initial":[],"initialValues":{},"path":[]}}),
    );
    let report = propose(&mut db, 1);
    assert_eq!(report, propose(&mut db, 1));
    assert_eq!(report["custom"], 1);
    assert_eq!(report["complete"], true);
    assert!(!report.to_string().contains("Private"));
    let rows = report["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0]["path"], json!(["bypass"]));
    assert_eq!(rows[0]["visits"], json!([1, 1, 1, 1]));
    for event in ["ship", "check", "relay", "pack"] {
        let met = outcome(&report, event, "met");
        let failure = outcome(&report, event, "mismatch");
        assert_eq!(report["targets"][met]["covered"], true);
        assert_eq!(report["targets"][failure]["covered"], false);
        assert!(
            rows[0]["hits"]
                .as_array()
                .unwrap()
                .contains(&json!(failure))
        );
    }
    assert!(
        !report["targets"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["kind"] == "mismatch" && r["rule"]["eventId"] == "inspect")
    );
    let slot = outcome(&report, "check", "mismatch").to_string();
    assert_eq!(rows[0]["mismatches"][&slot], json!({"actual":false}));
    let save = proposal(&report);
    let saved = call(&mut db, "storyTestPlanSave", save.clone());
    assert_eq!(saved["run"]["results"][0]["passed"], true);
    assert_eq!(saved["run"]["continuity"]["failed"], 4);
    assert_eq!(
        check(&saved["run"]["continuity"], "pack")["failure"]["actual"],
        "rack"
    );
    assert_eq!(propose(&mut db, 1)["rows"], json!([]));
    assert_eq!(
        db.call("storyTestPlanSave", save).unwrap_err().code(),
        "conflict"
    );
    p["revision"] = json!(1);
    p["scenes"][0]["choices"][2]["target"] = json!("counter");
    call(&mut db, "save", json!({"project":p}));
    let next = propose(&mut db, 2);
    let row = &next["rows"][0];
    assert_eq!(row["path"], json!(["queue", "leave"]));
    assert_eq!(next["failed"], 1);
}

#[test]
fn a_repeated_scene_can_cover_both_outcomes_in_one_test_and_a_locked_branch_is_excluded() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][2]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!(
          {"id":"repeat","target":"counter","label":"Repeat","condition":"","effect":""}
        ));
    p["scenes"][0]["choices"][2]["condition"] = json!("forbidden");
    p["scenes"][1]["choices"][1]["condition"] = json!("forbidden");
    p["worldTracks"][0]["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"later","expected":"pocket","note":""}));
    audit_cases(&mut db, &p, &[]);
    let report = propose(&mut db, 1);
    assert_eq!(report["complete"], true);
    assert_eq!(
        report["targets"][outcome(&report, "later", "met")]["found"],
        false
    );
    let rows = report["rows"].as_array().unwrap();
    let row = rows
        .iter()
        .find(|row| row["path"] == json!(["turn", "repeat"]))
        .unwrap();
    for (kind, visit) in [("met", 1), ("mismatch", 2)] {
        let index = outcome(&report, "collect", kind);
        let slot = row["hits"]
            .as_array()
            .unwrap()
            .iter()
            .position(|s| *s == index)
            .unwrap();
        assert_eq!(row["visits"][slot], visit);
    }
    assert!(rows.iter().all(|r| {
        !r["path"]
            .as_array()
            .unwrap()
            .iter()
            .any(|id| id == "bypass" || id == "leave")
    }));
    let slot = outcome(&report, "collect", "mismatch").to_string();
    assert_eq!(
        row["mismatches"][&slot],
        json!({"actual":"pocket","origin":{"step":1,"id":"collect"}})
    );
    let saved = call(&mut db, "storyTestPlanSave", proposal(&report));
    let audit = &saved["run"]["continuity"];
    assert_eq!(check(audit, "collect")["failure"]["step"], 2);
    assert_eq!(check(audit, "pack")["failed"], 0);
    assert_eq!(audit["untested"], 1);
    assert_eq!(propose(&mut db, 1)["rows"], json!([]));
}

#[test]
fn a_rule_on_the_first_line_can_produce_an_empty_path_and_stale_picks_are_rejected() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["worldTracks"][0]["events"] =
        json!([{"id":"before","blockId":"wait","expected":"pocket","note":""}]);
    let (mut saved, _) = audit_cases(&mut db, &p, &[]);
    let report = propose(&mut db, 1);
    assert_eq!(
        report["targets"][outcome(&report, "before", "met")]["found"],
        false
    );
    assert_eq!(report["rows"][0]["path"], json!([]));
    assert_eq!(report["rows"][0]["visits"], json!([0]));
    let mut choice = proposal(&report);
    saved["worldTracks"][0]["events"][0]["expected"] = json!("rack");
    call(&mut db, "save", json!({"project":saved}));
    assert_eq!(
        db.call("storyTestPlanSave", choice.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    choice["revision"] = json!(2);
    assert_eq!(
        db.call("storyTestPlanSave", choice).unwrap_err().code(),
        "conflict"
    );
    let fresh = propose(&mut db, 2);
    assert_eq!(fresh["existing"], 0);
    assert_eq!(fresh["targets"].as_array().unwrap().len(), 1);
    assert_eq!(fresh["targets"][0]["kind"], "met");
}

fn changes() -> Value {
    json!({"facts":[],"removeFacts":[],"tracks":[],"removeTracks":[]})
}

fn save_changes(revision: u64, changes: &Value) -> Value {
    json!({"id":"post","revision":revision,"requestId":uuid::Uuid::new_v4().to_string(),
        "templates":[],"entries":[],"removeEntries":[],"removeTemplates":[],"assets":[],"continuity":changes})
}

fn clue() -> Value {
    json!({"id":"clue","title":"The key","notes":"","initial":[],"events":[
        {"id":"heard","blockId":"lift","kind":"learn","characterId":"iris"},
        {"id":"tell","blockId":"wrap","kind":"tell","characterId":"iris","recipientId":"lee"},
        {"id":"aware","blockId":"seal","kind":"knows","characterId":"lee"}]})
}

#[test]
fn paged_line_reading_keeps_the_first_real_source_on_repeated_visits_and_undo() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut fact = clue();
    fact["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"read","kind":"learn","characterId":"iris","blockId":"seal"}));
    p["facts"] = json!([fact]);
    p["scenes"][3]["choices"] = json!([{
        "id":"wait-again","target":"mail","label":"Stay","condition":"","effect":""
    }]);
    call(&mut db, "createPagedScript", json!({"project":p}));
    let route = json!({"start":"","initial":[],"initialValues":{},
        "path":["bypass","wait-again","wait-again"]});
    let test = call(
        &mut db,
        "storyTestSave",
        json!({"id":"post","revision":1,"name":"Stay",
        "notes":"","route":route}),
    );
    let path_check = json!({"id":"post","revision":1,
        "test":{"testId":test["testId"],"version":test["version"]}});
    assert_eq!(
        call(&mut db, "scriptStoryPath", path_check),
        json!({"revision":1,"through":3,"stop":null})
    );
    let paged = |kind, query: &Value, edit: Value| {
        let mut query = query.clone();
        query["project"] = edit;
        json!({"id":"post","revision":1,"kind":kind,"query":query})
    };
    for (kind, origin, outline) in [("knowledgeAt", "read", "heard"), (AT, "pack", "collect")] {
        let mut query = json!({"blockId":"desk","mode":"outline"});
        if kind == "knowledgeAt" {
            query["characterId"] = json!("iris");
        }
        for visit in 0..=3 {
            if visit > 0 {
                query["mode"] = json!("paths");
                query["path"] = json!(&route["path"].as_array().unwrap()[..visit]);
            }
            let mut full = query.clone();
            full["project"] = p.clone();
            let expected = call(&mut db, kind, full);
            let result = call(
                &mut db,
                "scriptContinuityCheck",
                paged(kind, &query, changes()),
            );
            assert_eq!(result, expected);
            let source = &result["rows"][0]["origin"];
            match visit {
                0 => assert_eq!(*source, json!({"eventId":outline,"step":2})),
                1 => assert!(source.is_null()),
                _ => assert_eq!(*source, json!({"eventId":origin,"step":1})),
            }
        }
        // A draft correction moves the change to this line. Undo restores
        // its original before and after values without publishing a revision.
        let mut draft = p.clone();
        draft["facts"][0]["events"][3]["blockId"] = json!("desk");
        draft["worldTracks"][0]["events"][0]["blockId"] = json!("desk");
        let mut edit = changes();
        edit["facts"] = draft["facts"].clone();
        edit["tracks"] = draft["worldTracks"].clone();
        query["path"] = json!(["bypass"]);
        let previous = call(
            &mut db,
            "scriptContinuityCheck",
            paged(kind, &query, changes()),
        );
        let corrected = call(&mut db, "scriptContinuityCheck", paged(kind, &query, edit));
        let mut full = query.clone();
        full["project"] = draft;
        assert_eq!(corrected, call(&mut db, kind, full));
        assert_ne!(corrected["rows"][0]["after"], previous["rows"][0]["after"]);
        assert_eq!(corrected["rows"][0]["events"][0]["eventId"], origin);
        assert_eq!(
            call(
                &mut db,
                "scriptContinuityCheck",
                paged(kind, &query, changes())
            ),
            previous
        );
    }
    let view = call(
        &mut db,
        "scriptWorld",
        json!({"id":"post","revision":1,"continuity":true}),
    );
    assert_eq!(view["rows"][3]["blocks"][0]["id"], "wrap");
    assert_eq!(view["rows"][3]["blocks"][0]["lineIndex"], 1);
    assert_eq!(view["rows"][3]["blocks"][1]["id"], "seal");
    assert_eq!(view["rows"][3]["blocks"][1]["lineIndex"], 2);
}

#[test]
fn paged_evidence_matches_full_before_and_after_growth_including_unsaved_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("story.sqlite");
    let mut db = Store::open(&path).unwrap();
    let mut p = project();
    p["facts"] = json!([clue()]);
    p["scenes"][3]["blocks"][1]["meta"] =
        json!({"translations":{"fr":{"text":"La clé","status":"draft"}}});
    let source = call(&mut db, "save", json!({"project":p}));
    let mut expected = Vec::new();
    for (kind, query) in [
        ("knowledge", json!({"mode":"paths"})),
        ("knowledge", json!({"mode":"outline","factId":"clue"})),
        (
            "knowledgeAt",
            json!({"mode":"paths","path":["bypass"],"blockId":"wrap","factId":"clue","eventId":"tell"}),
        ),
        (
            "knowledgeAt",
            json!({"mode":"paths","path":["turn","cross"],"blockId":"seal","characterId":"lee"}),
        ),
        (CHECK, json!({"mode":"paths"})),
        (CHECK, json!({"mode":"outline","trackId":"custody"})),
        (
            AT,
            json!({"blockId":"wrap","path":["turn","cross"],"mode":"paths"}),
        ),
        (
            AT,
            json!({"blockId":"wrap","path":["bypass"],"mode":"paths"}),
        ),
    ] {
        let mut full = query.clone();
        full["project"] = source.clone();
        expected.push((kind, query, call(&mut db, kind, full)));
    }
    let mut expanded = source.clone();
    for i in 0..530 {
        let mut s = scene(
            &format!("scene{i}"),
            &[(&format!("line{i}"), "A different ending.")],
            &[],
        );
        s["notes"] = json!(format!("Recording log {i} / 夜 🌒 ").repeat(670));
        expanded["scenes"].as_array_mut().unwrap().push(s);
    }
    assert!(serde_json::to_vec(&expanded).unwrap().len() > 8 * 1024 * 1024);
    call(
        &mut db,
        "expandScript",
        json!({"id":"post","revision":1,"project":expanded}),
    );
    let check = |kind: &str, mut query: Value, changes: &Value| {
        query["project"] = changes.clone();
        json!({"id":"post","revision":2,"kind":kind,"query":query})
    };
    for (kind, query, full) in expected {
        assert_eq!(
            call(
                &mut db,
                "scriptContinuityCheck",
                check(kind, query, &changes())
            ),
            full,
            "{kind}"
        );
    }
    let browse = json!({"id":"post","revision":2,"continuity":true});
    let view = call(&mut db, "scriptWorld", browse.clone());
    assert_eq!(view["total"], 534);
    assert_eq!(view["rows"].as_array().unwrap().len(), 256);
    assert_eq!(view["rows"][3]["blocks"][0]["id"], "wrap");
    assert_eq!(view["rows"][3]["blocks"][0]["lineIndex"], 1);
    for hidden in [
        "Recording log",
        "A different ending.",
        "La clé",
        "The parcel sits open",
    ] {
        assert!(!view.to_string().contains(hidden));
    }
    let mut draft = changes();
    draft["facts"] = source["facts"].clone();
    draft["facts"][0]["initial"] = json!(["iris"]);
    draft["tracks"] = source["worldTracks"].clone();
    draft["tracks"][0]["events"][0]["expected"] = json!("rack");
    let facts = check("knowledge", json!({"mode":"paths"}), &draft);
    let known = call(&mut db, "scriptContinuityCheck", facts.clone());
    assert!(event(&known, "tell").get("failure").is_none());
    let tracks = call(
        &mut db,
        "scriptContinuityCheck",
        check(CHECK, json!({"mode":"paths"}), &draft),
    );
    assert_eq!(event(&tracks, "pack")["actual"], "pocket");
    assert_eq!(call(&mut db, "scriptWorld", browse), view);
    let write = save_changes(2, &draft);
    let receipt = call(&mut db, "saveScriptWorld", write.clone());
    assert_eq!(receipt["revision"], 3);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(call(&mut db, "saveScriptWorld", write), receipt);
    assert_eq!(
        db.call("scriptContinuityCheck", facts).unwrap_err().code(),
        "conflict"
    );
    let notes: Vec<_> = expanded["scenes"]
        .as_array()
        .unwrap()
        .iter()
        .skip(4)
        .take(365)
        .map(|s| json!({"id":s["id"],"before":s["notes"],"after":""}))
        .collect();
    call(
        &mut db,
        "saveScriptCards",
        json!({"id":"post","revision":3,"notes":notes}),
    );
    let full = call(&mut db, "compactScript", json!({"id":"post","revision":4}));
    assert_eq!(full["revision"], 5);
    assert_eq!(full["id"], "post");
    assert_eq!(full["facts"], draft["facts"]);
    assert_eq!(full["worldTracks"], draft["tracks"]);
    assert_eq!(full["scenes"][3], source["scenes"][3]);
}

#[test]
fn paged_placement_search_resumes_inside_a_scene_and_after_an_empty_page() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    for i in 0..130 {
        let mut s = scene(
            &format!("landing{i}"),
            &[(&format!("pass{i}"), "A different ending.")],
            &[],
        );
        if i == 129 {
            for j in 0..85 {
                s["blocks"].as_array_mut().unwrap().push(json!({
                    "id":format!("row{j}"), "kind":"dialogue","speaker":"iris",
                    "text":format!("{} Étoile {j}", "夜".repeat(780))
                }));
            }
        }
        p["scenes"].as_array_mut().unwrap().push(s);
    }
    call(&mut db, "createPagedScript", json!({"project":p}));
    let mut req = json!({"id":"post","revision":1,"query":"etoile"});
    let page = call(&mut db, "scriptContinuityLines", req.clone());
    assert_eq!(page["rows"], json!([]));
    assert_eq!(page["next"], json!([128, 0]));
    req["cursor"] = page["next"].clone();
    let first = call(&mut db, "scriptContinuityLines", req.clone());
    assert_eq!(first["rows"].as_array().unwrap().len(), 64);
    assert_eq!(first["rows"][0]["block"]["lineIndex"], 1);
    req["cursor"] = first["next"].clone();
    let second = call(&mut db, "scriptContinuityLines", req.clone());
    assert_eq!(second["rows"][0]["block"]["id"], "row64");
    assert_eq!(second["rows"].as_array().unwrap().len(), 21);
    assert!(second["next"].is_null());
    req["query"] = json!("Iris");
    req["scene"] = json!("landing129");
    assert_eq!(call(&mut db, "scriptContinuityLines", req.clone()), second);
    req["scene"] = json!("hall");
    reject(&mut db, "scriptContinuityLines", req);
}

#[test]
fn paged_checks_reject_untrusted_anchors_ambiguous_edits_and_revoked_readers() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["facts"] = json!([clue()]);
    call(&mut db, "createPagedScript", json!({"project":p}));
    let read = json!({"id":"post","revision":1,"continuity":true});
    let before = call(&mut db, "scriptWorld", read.clone());
    let check = |draft: &Value| json!({"id":"post","revision":1,"kind":"knowledge","query":{"project":draft,"mode":"paths"}});
    for (key, value) in [
        ("blockId", "bypass"),
        ("characterId", "nobody"),
        ("recipientId", "iris"),
    ] {
        let mut edit = changes();
        edit["facts"] = p["facts"].clone();
        edit["facts"][0]["events"][1][key] = json!(value);
        reject(&mut db, "saveScriptWorld", save_changes(1, &edit));
        reject(&mut db, "scriptContinuityCheck", check(&edit));
    }
    let mut edit = changes();
    edit["facts"] = p["facts"].clone();
    edit["removeFacts"] = json!(["clue"]);
    reject(&mut db, "saveScriptWorld", save_changes(1, &edit));
    edit = changes();
    edit["tracks"] = p["worldTracks"].clone();
    edit["tracks"][0]["events"][0]["expected"] = json!("unknown");
    reject(&mut db, "saveScriptWorld", save_changes(1, &edit));
    assert_eq!(call(&mut db, "scriptWorld", read.clone()), before);
    db.enable_project_access().unwrap();
    let users = [
        ("admin", Role::Admin),
        ("owner", Role::Editor),
        ("writer", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, _, writer] = &users;
    let grant = |version, access| json!({"id":"post","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    db.managed_call(admin, &users, "updateProjectAccess", grant(0, "editor"))
        .unwrap();
    let saved = db
        .managed_call(
            writer,
            &users,
            "storyTestSave",
            json!({"id":"post","revision":1,"name":"Bypass","notes":"",
            "route":{"start":"","initial":[],"initialValues":{},"path":["bypass"]}}),
        )
        .unwrap();
    let second = db
        .managed_call(
            writer,
            &users,
            "storyTestSave",
            json!({"id":"post","revision":1,"name":"Counter","notes":"",
            "route":{"start":"","initial":[],"initialValues":{},"path":["turn","cross"]}}),
        )
        .unwrap();
    let queries = [
        (
            "scriptComparePaths",
            json!({"id":"post","revision":1,"tests":[
                {"testId":saved["testId"],"version":saved["version"]},
                {"testId":second["testId"],"version":second["version"]}],"side":0,"visit":1}),
        ),
        (
            "scriptCards",
            json!({"id":"post","revision":1,"comparison":true,"offset":0}),
        ),
        (
            "scriptStoryPath",
            json!({"id":"post","revision":1,
            "test":{"testId":saved["testId"],"version":saved["version"]}}),
        ),
        ("scriptWorld", read),
        ("scriptContinuityCheck", check(&changes())),
        (
            "scriptContinuityLines",
            json!({"id":"post","revision":1,"query":"Iris"}),
        ),
    ];
    for (action, body) in &queries {
        db.managed_call(writer, &users, action, body.clone())
            .unwrap();
    }
    db.managed_call(admin, &users, "updateProjectAccess", grant(1, "reviewer"))
        .unwrap();
    for (action, body) in queries
        .into_iter()
        .chain([("saveScriptWorld", save_changes(1, &changes()))])
    {
        assert_eq!(
            db.managed_call(writer, &users, action, body)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}
