use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const PREVIEW: &str = "sceneInsertPreview";
const APPLY: &str = "sceneInsertApply";

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Flood watch",
    "characters":[{"id":"anna","name":"Anna","description":"","color":"#9ab9fc"}],
    "storylines":[{"id":"river","title":"The river","color":"#9ab9fc","summary":"","status":"draft",
        "beats":[{"id":"storm","title":"Storm warning","description":"The river rises","status":"draft"},
        {"id":"arrival","title":"Arrival","description":"","sceneId":"port","status":"draft"}]}],
    "outline":[{"type":"group","id":"a","kind":"act","title":"Morning","summary":"","children":[{"type":"scene","id":"port"}]},
    {"type":"group","id":"b","kind":"act","title":"Night","summary":"","children":[{"type":"scene","id":"bank"}]}],
    "scenes":[
        {"id":"port","title":"Port","productionNumber":"1","heading":"","synopsis":"","notes":"","status":"final","section":"Morning",
        "blocks":[{"id":"line","kind":"dialogue","text":"Hurry!","speaker":"anna","meta":{"voice":"recorded"}}],
        "choices":[
            {"id":"ferry","target":"bank","label":"By ferry","effect":"paid","condition":"!late","once":true,
            "translations":{"fr":{"status":"final","text":"En ferry"}}},
            {"id":"road","target":"bank","label":"By road","condition":"","effect":"",
            "translations":{"fr":{"status":"final","text":"En voiture"}}}
        ]},
        {"id":"bank","title":"Bank","productionNumber":"2","heading":"","synopsis":"","notes":"","status":"draft","section":"Night","blocks":[],
            "choices":[{"id":"back","target":"port","label":"Return","condition":"","effect":"",
                "prior":{"mode":"all","tests":[{"choice":"ferry","taken":true}]}}]}
    ]})
}

fn setup() -> (Store, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let p = db.call("save", json!({"project":project()})).unwrap();
    (db, p)
}
fn request() -> Value {
    json!({"id":"p","revision":1,"choiceId":"ferry","targetId":"bank"})
}
fn inspect(db: &mut Store, mut req: Value) -> Value {
    let plan = db.call(PREVIEW, req.clone()).unwrap();
    req["insert"] = json!({"stamp":plan["stamp"],"choices":[req["choiceId"]],"beforeTarget":false,"title":"Storm warning",
        "heading":"EXT. RIVER - NIGHT","productionNumber":"1A","speaker":"anna","text":"We have an hour.","beatId":"storm"});
    req
}
fn case(db: &mut Store, name: &str, path: Value) -> Value {
    db.call("storyTestSave",json!({"id":"p","revision":1,"name":name,"notes":"","route":{"start":"","initial":[],"initialValues":{},"path":path}})).unwrap()
}

#[test]
fn one_route_keeps_its_identity_approvals_and_test_history() {
    let (mut db, p) = setup();
    let saved = case(&mut db, "Round trip", json!(["ferry", "back", "road"]));
    let plan = db.call(PREVIEW, request()).unwrap();
    assert_eq!(plan["tests"][0]["counts"], json!({"ferry":1,"road":1}));
    let req = inspect(&mut db, request());
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    let next = db.call(APPLY, req.clone()).unwrap();
    assert_eq!(next["revision"], 2);
    let s = &next["scenes"][1];
    let mut original = p["scenes"][0].clone();
    original["choices"][0]["target"] = s["id"].clone();
    original["choices"][0]["translations"]["fr"]["status"] = json!("review");
    assert_eq!(next["scenes"][0], original);
    assert_eq!(s["section"], "Morning");
    assert_eq!(s["productionNumber"], "1A");
    assert_eq!(s["blocks"][0]["kind"], "dialogue");
    assert_eq!(s["blocks"][0]["speaker"], "anna");
    assert_eq!(s["blocks"][0]["text"], "We have an hour.");
    assert_eq!(
        s["choices"],
        json!([{"id":s["choices"][0]["id"],"target":"bank","label":"","condition":"","effect":""}])
    );
    assert_eq!(s["storylineIds"], json!(["river"]));
    assert_eq!(s["synopsis"], "The river rises");
    assert_eq!(next["storylines"][0]["beats"][0]["sceneId"], s["id"]);
    assert_eq!(next["scenes"][2], p["scenes"][1]);
    assert_eq!(next["outline"][0]["children"][1]["id"], s["id"]);
    assert_eq!(
        db.call("storyTestList", json!({"id":"p","revision":2}))
            .unwrap(),
        json!([saved])
    );
    let proposal = db
        .call(
            "storyTestReconnectPreview",
            json!({"id":"p","revision":2,"tests":[{"testId":saved["testId"],"version":1}]}),
        )
        .unwrap();
    assert_eq!(
        proposal[0]["links"],
        json!([{"at":1,"before":s["id"],"link":s["choices"][0]["id"]}])
    );
    assert!(proposal[0]["stamp"].is_string());
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
}

#[test]
fn several_paths_can_share_a_scene_in_the_destination_group() {
    let (mut db, _) = setup();
    let mut req = inspect(&mut db, request());
    req["insert"]["beforeTarget"] = json!(true);
    req["insert"]["choices"] = json!(["road", "ferry"]);
    for key in ["speaker", "productionNumber", "beatId"] {
        req["insert"].as_object_mut().unwrap().remove(key);
    }
    let next = db.call(APPLY, req).unwrap();
    let s = &next["scenes"][1];
    assert_eq!(s["section"], "Night");
    assert_eq!(next["outline"][1]["children"][0]["id"], s["id"]);
    assert_eq!(s["blocks"][0]["kind"], "action");
    assert_eq!(s["blocks"][0]["speaker"], "");
    for choice in next["scenes"][0]["choices"].as_array().unwrap() {
        assert_eq!(choice["target"], s["id"]);
        assert_eq!(choice["translations"]["fr"]["status"], "review");
    }
}
#[test]
fn inserting_before_the_opening_does_not_change_the_entry() {
    let (mut db, _) = setup();
    let mut req = inspect(
        &mut db,
        json!({"id":"p","revision":1,"choiceId":"back","targetId":"port"}),
    );
    req["insert"]["beforeTarget"] = json!(true);
    let next = db.call(APPLY, req).unwrap();
    assert_eq!(next["scenes"][0]["choices"][0]["target"], "port");
    assert_eq!(next["startSceneId"], "port");
    assert_eq!(
        next["scenes"][2]["choices"][0]["target"],
        next["scenes"][0]["id"]
    );
}

#[test]
fn invalid_or_stale_previews_cannot_reroute_any_choices() {
    let (mut db, p) = setup();
    let req = inspect(&mut db, request());
    for (field, value) in [
        ("choices", json!([])),
        ("choices", json!(["road"])),
        ("choices", json!(["ferry", "ferry"])),
        ("choices", json!(["ferry", "back"])),
        ("speaker", json!("unknown")),
        ("productionNumber", json!("2")),
        ("beatId", json!("arrival")),
        ("title", json!(" ")),
        ("stamp", json!("x")),
        ("heading", json!("a\nb")),
    ] {
        let mut bad = req.clone();
        bad["insert"][field] = value;
        assert!(db.call(APPLY, bad).is_err(), "{field}");
    }
    assert!(db.call(PREVIEW, req.clone()).is_err());
    assert!(db.call(APPLY, request()).is_err());
    case(&mut db, "New test", json!(["road"]));
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn previews_and_changes_respect_project_permissions() {
    let (mut db, _) = setup();
    let req = inspect(&mut db, request());
    let a = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    for (action, payload) in [
        (PREVIEW, request()),
        ("sceneInsertImpact", req.clone()),
        (APPLY, req.clone()),
        ("beatSequencePreview", sequence()),
        ("beatSequenceApply", sequence()),
    ] {
        assert_eq!(
            db.workspace_call(Some(&a[2]), action, payload)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(
        &a[0],
        &a,
        "updateProjectAccess",
        json!({"id":"p","owner":null,"version":0,"members":[
        {"username":"writer","access":"editor"},{"username":"reader","access":"reviewer"}]}),
    )
    .unwrap();
    for (action, payload) in [
        (PREVIEW, request()),
        ("sceneInsertImpact", req.clone()),
        ("beatSequencePreview", sequence()),
        (APPLY, req),
    ] {
        for member in &a[2..] {
            assert_eq!(
                db.managed_call(member, &a, action, payload.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        db.managed_call(&a[1], &a, action, payload).unwrap();
    }
}

fn sequence() -> Value {
    json!({"id":"p","revision":1,"sequence":{"anchorId":"port","before":false,
    "route":{"kind":"through","choiceId":"ferry","targetId":"bank"},
    "scenes":[
        {"title":"The squall","heading":"EXT. RIVER - NIGHT","synopsis":"The river rises",
         "beats":[{"kind":"existing","id":"storm"},
                  {"kind":"new","storyId":"river","title":"Lightning","description":"A flash"}]},
        {"title":"A landing","heading":"","synopsis":"An empty quay",
         "beats":[{"kind":"new","storyId":"river","title":"Silence","description":""}]}
    ]}})
}

#[test]
fn stage_multiple_scenes_on_one_route_and_replay_existing_tests_before_a_single_save() {
    let (mut db, p) = setup();
    let trip = case(&mut db, "The last boat", json!(["ferry", "back"]));
    let mut req = sequence();
    let review = db.call("beatSequencePreview", req.clone()).unwrap();
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    assert_eq!(review["tests"][0]["original"]["passed"], true);
    assert_eq!(review["tests"][0]["draft"]["passed"], false);
    assert_eq!(review["draft"]["scenes"][1]["title"], "The squall");
    req["stamp"] = review["stamp"].clone();
    let result = db.call("beatSequenceApply", req.clone()).unwrap();
    assert_eq!(result["revision"], 2);
    assert!(db.call("beatSequenceApply", req).is_err());
    let s = &result["scenes"];
    assert_eq!(s.as_array().unwrap().len(), 4);
    let mut entry = p["scenes"][0].clone();
    entry["choices"][0]["target"] = s[1]["id"].clone();
    entry["choices"][0]["translations"]["fr"]["status"] = json!("review");
    assert_eq!(s[0], entry);
    assert_eq!(s[1]["choices"][0]["target"], s[2]["id"]);
    assert_eq!(s[2]["choices"][0]["target"], "bank");
    assert_eq!(s[3], p["scenes"][1]);
    assert_eq!(s[1]["blocks"][0]["text"], "");
    assert_eq!(s[1]["storylineIds"], json!(["river"]));
    assert_eq!(s[1]["section"], "Morning");
    assert_eq!(result["outline"][0]["children"][2]["id"], s[2]["id"]);
    let beats = &result["storylines"][0]["beats"];
    assert_eq!(beats[0]["sceneId"], s[1]["id"]);
    assert_eq!(beats[1], p["storylines"][0]["beats"][1]);
    assert_eq!(beats[2]["sceneId"], s[1]["id"]);
    assert_eq!(beats[2]["description"], "A flash");
    assert_eq!(beats[3]["sceneId"], s[2]["id"]);
    assert_eq!(
        db.call("storyTestList", json!({"id":"p","revision":2}))
            .unwrap(),
        json!([trip])
    );
}

#[test]
fn weave_two_storylines_before_the_opening_without_altering_the_playable_story() {
    let mut db = Store::open(":memory:").unwrap();
    let mut original = project();
    original["storylines"].as_array_mut().unwrap().push(json!({
        "id":"watch","title":"Lookout","status":"draft","color":"#abe456","summary":"",
        "beats":[{"id":"whistle","title":"Warning","description":"Two short blasts","status":"review",
        "payoff":{"mode":"all","required":true,"setups":["storm"],"origins":{"storm":"river"}}}]
    }));
    let p = db.call("save", json!({"project":original})).unwrap();
    let mut req = sequence();
    req["sequence"]["route"] = json!({"kind":"script"});
    req["sequence"]["before"] = json!(true);
    req["sequence"]["scenes"][0]["beats"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"existing","id":"whistle"}));
    req["stamp"] = db.call("beatSequencePreview", req.clone()).unwrap()["stamp"].clone();
    let next = db.call("beatSequenceApply", req).unwrap();
    assert_eq!(next["startSceneId"], "port");
    let s = &next["scenes"];
    assert_eq!(s[0]["choices"], json!([]));
    assert_eq!(s[1]["choices"], json!([]));
    assert_eq!(s[0]["storylineIds"], json!(["river", "watch"]));
    assert_eq!(s[2], p["scenes"][0]);
    assert_eq!(s[3], p["scenes"][1]);
    let mut beat = p["storylines"][1]["beats"][0].clone();
    beat["sceneId"] = s[0]["id"].clone();
    assert_eq!(next["storylines"][1]["beats"][0], beat);
}

#[test]
fn extending_an_ending_makes_only_the_last_new_scene_an_ending() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1]["choices"] = json!([]);
    db.call("save", json!({"project":p})).unwrap();
    let mut req = sequence();
    req["sequence"]["anchorId"] = json!("bank");
    req["sequence"]["route"] = json!({"kind":"extend"});
    req["stamp"] = db.call("beatSequencePreview", req.clone()).unwrap()["stamp"].clone();
    let result = db.call("beatSequenceApply", req).unwrap();
    let scenes = &result["scenes"];
    assert_eq!(scenes[1]["choices"][0]["target"], scenes[2]["id"]);
    assert_eq!(scenes[2]["choices"][0]["target"], scenes[3]["id"]);
    assert_eq!(scenes[3]["choices"], json!([]));
    assert_eq!(scenes[3]["section"], "Night");
}

#[test]
fn reject_stale_or_ambiguous_beat_placements_without_leaving_partial_edits() {
    let (mut db, p) = setup();
    let mut req = sequence();
    for (key, value) in [
        ("/before", json!(true)),
        ("/anchorId", json!("missing")),
        ("/route", json!({"kind":"extend"})),
        ("/route/targetId", json!("port")),
        ("/scenes", json!([])),
        ("/scenes/0/title", json!("  ")),
        ("/scenes/1/heading", json!("heading\ntext")),
        ("/scenes/1/beats", json!([])),
        ("/scenes/0/beats/0/id", json!("arrival")),
        ("/scenes/1/beats/0", json!({"kind":"existing","id":"storm"})),
        ("/scenes/1/beats/0/storyId", json!("missing")),
    ] {
        let mut bad = req.clone();
        *bad["sequence"].pointer_mut(key).unwrap() = value;
        assert!(db.call("beatSequencePreview", bad).is_err(), "{key}");
    }
    assert!(db.call("beatSequenceApply", req.clone()).is_err());
    req["stamp"] = db.call("beatSequencePreview", req.clone()).unwrap()["stamp"].clone();
    let mut changed = req.clone();
    changed["sequence"]["scenes"][1]["title"] = json!("Changed");
    assert_eq!(
        db.call("beatSequenceApply", changed).unwrap_err().code(),
        "conflict"
    );
    case(&mut db, "New coverage", json!(["road"]));
    assert_eq!(
        db.call("beatSequenceApply", req).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}

fn variant_request() -> Value {
    let mut req = request();
    req["variant"] = json!(true);
    req
}

fn prepare_variant(db: &mut Store, req: Value, chosen: Value, extras: bool) -> Value {
    let plan = db.call(PREVIEW, req.clone()).unwrap();
    let mut req = req;
    req["insert"] = json!({"stamp":plan["stamp"],"choices":chosen,"beforeTarget":true,"title":"Ferry arrival",
        "heading":"EXT. SHORE","text":"","productionNumber":"1A","copy":{"shots":extras,"breakdown":extras}});
    req
}

#[test]
fn impact_follows_the_temporary_insert_or_fork_and_never_saves_it() {
    let (mut db, p) = setup();
    case(&mut db, "Loop", json!(["ferry", "back", "road"]));
    case(&mut db, "Direct", json!(["road"]));
    let before = db
        .call("storyTestList", json!({"id":"p","revision":1}))
        .unwrap();
    let insert = inspect(&mut db, request());
    let fork = prepare_variant(&mut db, variant_request(), json!(["ferry"]), false);
    for req in [&insert, &fork] {
        let plan = db.call("sceneInsertImpact", req.clone()).unwrap();
        let tests = &plan["tests"];
        assert_eq!(tests[1]["original"]["visits"], json!([0, 1, 0, 1]));
        assert_eq!(tests[0]["draft"]["visits"], json!([0, 2]));
        assert_eq!(tests[0]["draft"]["passed"], true);
        assert_eq!(tests[1]["draft"]["visits"], json!([0, 1]));
        assert_eq!(tests[1]["draft"]["steps"], 1);
        assert_eq!(
            tests[1]["draft"]["first"]["actual"],
            plan["draft"]["scenes"][1]["id"]
        );
        assert_eq!(
            plan["draft"]["scenes"][0]["choices"][0]["target"],
            plan["draft"]["scenes"][1]["id"]
        );
        assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
        assert_eq!(
            db.call("storyTestList", json!({"id":"p","revision":1}))
                .unwrap(),
            before
        );
    }
    case(&mut db, "Later", json!(["ferry"]));
    assert_eq!(
        db.call("sceneInsertImpact", fork).unwrap_err().code(),
        "conflict"
    );
    assert!(db.call("sceneInsertImpact", request()).is_err());
}

fn shared() -> Value {
    let mut p = project();
    p["variables"] = json!([{"id":"time","name":"Time","description":"","kind":"number","initial":0,"min":0,"max":3}]);
    p["scenes"][0]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"walk","label":"Walk","condition":"","effect":"","target":"bank",
            "prior":{"mode":"all","tests":[{"choice":"ask","taken":true}]}
        }));
    let s = &mut p["scenes"][1];
    s["status"] = json!("final");
    s["pageBreakBefore"] = json!(true);
    s["castIds"] = json!(["anna"]);
    s["blocks"] = json!([
        {"id":"call","kind":"dialogue","speaker":"anna","text":"Rope!",
         "emphasis":[{"start":0,"end":4,"bold":true}],"timing":{"durationMs":1200},
         "meta":{"voice":"recorded","status":"final","assignee":"Editor","direction":"From the bridge",
             "translations":{"fr":{"text":"Corde !","status":"final"}}}},
        {"id":"echo","kind":"dialogue","speaker":"anna","text":"Now!","dualWith":"call"}
    ]);
    s["choices"][0]["prior"]["tests"] =
        json!([{"choice":"ferry","taken":true},{"choice":"ask","taken":true}]);
    s["choices"].as_array_mut().unwrap().push(json!({
        "id":"ask","target":"bank","label":"Ask again","condition":"","effect":"asked","once":true,
        "logic":{"mode":"all","tests":[],"effects":[{"variable":"time","op":"add","value":1}]},
        "translations":{"fr":{"text":"Redemander","status":"final"}}
    }));
    s["shots"] = json!([{"id":"s1","title":"Pier","framing":"Wide","movement":"","lens":"","setup":"","minutes":4,
        "notes":"","castIds":["anna"],"panels":[{"id":"p1","action":"","durationMs":1000,"lineId":"call"},
        {"id":"p2","action":"","durationMs":200,"lineId":"missing"}]}]);
    p["elements"] = json!([{"id":"rope","category":"Props","name":"Rope","owner":"","notes":"","status":"planned"}]);
    p["breakdown"] = json!([
        {"id":"tag1","elementId":"rope","quantity":2,"notes":"Dry","anchor":{"sceneId":"port","blockId":"call","start":0,"quote":"Rope"}},
        {"id":"tag2","elementId":"rope","quantity":1,"notes":"","anchor":{"sceneId":"bank"}},
        {"id":"tag3","elementId":"rope","quantity":1,"notes":"","anchor":{"sceneId":"bank","blockId":"line","start":0,"quote":"Hurry"}}
    ]);
    p
}

#[test]
fn independent_reply_remaps_internal_decisions_and_leaves_outside_references_on_the_original() {
    let mut db = Store::open(":memory:").unwrap();
    let before = db.call("save", json!({"project":shared()})).unwrap();
    let saved = case(
        &mut db,
        "Late ferry",
        json!(["ferry", "ask", "back", "road"]),
    );
    let plan = db.call(PREVIEW, variant_request()).unwrap();
    assert_eq!(
        plan["variant"],
        json!({"tags":2,"retain":["ferry","road","walk"]})
    );
    assert_eq!(plan["tests"][0]["counts"], json!({"ferry":1,"road":1}));
    let req = prepare_variant(&mut db, variant_request(), json!(["ferry", "walk"]), true);
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), before);
    let p = db.call(APPLY, req.clone()).unwrap();
    assert_eq!(p["revision"], 2);
    assert_eq!(p["scenes"][2], before["scenes"][1]);
    assert_eq!(p["storylines"], before["storylines"]);
    assert_eq!(
        db.call("storyTestList", json!({"id":"p","revision":2}))
            .unwrap(),
        json!([saved])
    );
    let s = &p["scenes"][1];
    let source = &p["scenes"][0]["choices"];
    assert_eq!(source[0]["target"], s["id"]);
    assert_eq!(source[1], before["scenes"][0]["choices"][1]);
    assert_eq!(source[2]["target"], s["id"]);
    assert_eq!(source[2]["prior"]["tests"][0]["choice"], "ask");
    assert_eq!(source[0]["translations"]["fr"]["status"], "review");
    assert_eq!(p["outline"][1]["children"][0]["id"], s["id"]);
    assert_eq!(s["section"], "Night");
    assert_eq!(s["status"], "draft");
    assert_eq!(s["productionNumber"], "1A");
    assert!(s["pageBreakBefore"].is_null());
    assert_eq!(s["castIds"], json!(["anna"]));
    let back = &s["choices"][0];
    let ask = &s["choices"][1];
    assert_ne!(ask["id"], "ask");
    assert_ne!(back["id"], "back");
    assert_eq!(ask["target"], s["id"]);
    assert_eq!(ask["once"], true);
    assert_eq!(ask["translations"]["fr"]["status"], "draft");
    assert_eq!(back["target"], "port");
    assert_eq!(back["prior"]["tests"][0]["choice"], "ferry");
    assert_eq!(back["prior"]["tests"][1]["choice"], ask["id"]);
    let mut play = |path: Value| db.call("play", json!({"project":p,"path":path})).unwrap();
    assert_eq!(play(json!(["ferry"]))["available"], json!([ask["id"]]));
    let repeated = play(json!(["ferry", ask["id"]]));
    assert_eq!(repeated["available"], json!([back["id"]]));
    assert_eq!(repeated["values"]["time"], 1);
    assert_eq!(play(json!(["road"]))["available"], json!(["ask"]));
    let returned = play(json!(["ferry", ask["id"], back["id"]]));
    assert_eq!(returned["available"], json!(["road"]));
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
}

#[test]
fn copy_keeps_dialogue_pairing_and_resets_approvals_and_optional_production_links() {
    for extras in [true, false] {
        let mut db = Store::open(":memory:").unwrap();
        let original = db.call("save", json!({"project":shared()})).unwrap();
        let req = prepare_variant(&mut db, variant_request(), json!(["ferry"]), extras);
        let p = db.call(APPLY, req).unwrap();
        let s = &p["scenes"][1];
        let line = &s["blocks"][0];
        assert_ne!(line["id"], "call");
        assert_eq!(s["blocks"][1]["dualWith"], line["id"]);
        assert_eq!(line["meta"]["status"], "draft");
        assert_eq!(
            line["meta"]["translations"]["fr"],
            json!({"text":"Corde !","status":"draft"})
        );
        assert_eq!(line["meta"]["voice"], "pending");
        assert_eq!(line["meta"]["direction"], "From the bridge");
        assert!(line["meta"]["assignee"].is_null());
        assert_eq!(line["timing"]["durationMs"], 1200);
        assert_eq!(
            line["emphasis"],
            original["scenes"][1]["blocks"][0]["emphasis"]
        );
        if extras {
            assert_ne!(s["shots"][0]["id"], "s1");
            let panels = &s["shots"][0]["panels"];
            assert_ne!(panels[0]["id"], "p1");
            assert_eq!(panels[0]["lineId"], line["id"]);
            assert!(panels[1]["lineId"].is_null());
            assert_eq!(p["breakdown"].as_array().unwrap().len(), 5);
            assert_eq!(p["breakdown"][3]["anchor"]["sceneId"], s["id"]);
            assert_eq!(p["breakdown"][3]["anchor"]["blockId"], line["id"]);
            assert_eq!(p["breakdown"][3]["quantity"], 2);
            assert_eq!(p["breakdown"][4]["anchor"], json!({"sceneId":s["id"]}));
            let checked = db.call("breakdownCheck", json!({"project":p})).unwrap();
            assert_eq!(checked["rows"][3]["state"], "exact");
        } else {
            assert!(s["shots"].is_null());
            assert_eq!(p["breakdown"], original["breakdown"]);
        }
    }
}

#[test]
fn reply_cannot_strand_the_original_or_reuse_an_insertion_preview_and_must_recheck_changed_tests() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = shared();
    let mut isolated = p["scenes"][0].clone();
    isolated["id"] = json!("detached");
    isolated["productionNumber"] = json!("5");
    isolated["blocks"] = json!([]);
    isolated["choices"] =
        json!([{"id":"away","condition":"","effect":"","target":"bank","label":"Detached"}]);
    p["scenes"].as_array_mut().unwrap().push(isolated);
    p["outline"]
        .as_array_mut()
        .unwrap()
        .push(json!({"type":"scene","id":"detached"}));
    let before = db.call("save", json!({"project":p})).unwrap();
    let req = prepare_variant(&mut db, variant_request(), json!(["ferry"]), false);
    let mut bad = req.clone();
    bad["insert"]["choices"] = json!(["ferry", "road", "walk"]);
    assert_eq!(db.call(APPLY, bad).unwrap_err().code(), "invalid");
    let mut bad = req.clone();
    bad["insert"]["choices"] = json!(["ferry", "ask"]);
    assert_eq!(db.call(APPLY, bad).unwrap_err().code(), "invalid");
    let mut bad = req.clone();
    bad["insert"]["stamp"] = db.call(PREVIEW, request()).unwrap()["stamp"].clone();
    assert_eq!(db.call(APPLY, bad).unwrap_err().code(), "conflict");
    let mut bad = req.clone();
    bad["insert"]["copy"] = Value::Null;
    assert_eq!(db.call(APPLY, bad).unwrap_err().code(), "invalid");
    case(&mut db, "Changed", json!(["ferry"]));
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), before);
}

#[test]
fn returning_to_a_variant_of_the_opening_keeps_the_original_start() {
    let (mut db, _) = setup();
    let request = json!({"id":"p","revision":1,"variant":true,"targetId":"port","choiceId":"back"});
    let req = prepare_variant(&mut db, request, json!(["back"]), false);
    let p = db.call(APPLY, req).unwrap();
    assert_eq!(p["startSceneId"], "port");
    assert_eq!(p["scenes"][2]["choices"][0]["target"], p["scenes"][0]["id"]);
    assert_eq!(p["scenes"][0]["choices"][0]["target"], "bank");
    assert_eq!(p["scenes"][1]["id"], "port");
}

#[test]
fn revise_the_variant_in_the_same_edit_and_reject_cross_scene_or_duplicate_edits() {
    let mut db = Store::open(":memory:").unwrap();
    let p = db.call("save", json!({"project":shared()})).unwrap();
    let mut req = prepare_variant(&mut db, variant_request(), json!(["ferry"]), true);
    for edits in [
        json!([{"id":"call","text":"Line"},{"id":"call","text":"Other"}]),
        json!([{"id":"line","text":"Other scene"}]),
        json!([{"id":"call","text":"Call"},{"id":"echo","text":"\u{0000}"}]),
        json!([{"id":"call","text":"x".repeat(65537)}]),
    ] {
        req["insert"]["copy"]["edits"] = edits;
        assert_eq!(db.call(APPLY, req.clone()).unwrap_err().code(), "invalid");
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    req["insert"]["copy"]["edits"] =
        json!([{"id":"echo","text":"Keep going."},{"id":"call","text":"🛟 Rope!"}]);
    let next = db.call(APPLY, req).unwrap();
    let s = &next["scenes"][1];
    assert_eq!(s["blocks"][0]["text"], "🛟 Rope!");
    assert_eq!(s["blocks"][0]["emphasis"][0]["start"], 3);
    assert_eq!(s["blocks"][1]["text"], "Keep going.");
    assert_eq!(next["scenes"][2], p["scenes"][1]);
    let checked = db.call("breakdownCheck", json!({"project":next})).unwrap();
    assert_eq!(checked["rows"][3]["state"], "shifted");
    assert_eq!(checked["rows"][3]["start"], 3);
}

fn joined() -> Value {
    let mut p = shared();
    for choice in p["scenes"][0]["choices"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .take(2)
    {
        choice["target"] = json!("stairs");
    }
    p["outline"][0]["children"].as_array_mut().unwrap().extend([
        json!({"type":"scene","id":"stairs"}),
        json!({"type":"scene","id":"pier"}),
    ]);
    p["scenes"].as_array_mut().unwrap().splice(1..1,[
        json!({"id":"stairs","title":"Steps","status":"draft","notes":"","heading":"","synopsis":"",
            "blocks":[{"id":"drops","text":"Water falls from the roof.","kind":"action","speaker":""}],
            "choices":[
                {"id":"climb","target":"pier","label":"Climb","effect":"up","condition":"","once":true},
                {"id":"jump","target":"pier","label":"Jump","effect":"","condition":""},
                {"id":"wait","target":"stairs","label":"Wait","effect":"","condition":""}
            ]}),
        json!({"id":"pier","title":"Pier","status":"draft","notes":"","heading":"","synopsis":"",
            "blocks":[],"choices":[{"id":"callout","target":"bank","label":"Call","effect":"","condition":"up",
            "prior":{"mode":"all","tests":[{"choice":"climb","taken":true}]}}]})
    ]);
    p["breakdown"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"tag4","elementId":"rope","quantity":3,
        "notes":"","anchor":{"sceneId":"stairs","blockId":"drops","start":0,"quote":"Water"}}));
    p["scenes"][3]["choices"][0]["prior"]["tests"] =
        json!([{"choice":"climb","taken":true},{"choice":"ferry","taken":true}]);
    p
}
fn paired() -> Value {
    let mut req = variant_request();
    req["fork"] = json!({"path":["ferry","climb","callout"],"keep":["road","climb","callout"]});
    req
}
fn fork_draft(db: &mut Store) -> Value {
    let mut req = prepare_variant(db, paired(), json!(["ferry"]), true);
    req["insert"]["copy"]["transitions"] = json!(["Other steps", "Other pier"]);
    req["insert"]["copy"]["edits"] = json!([{"id":"call","text":"Hold on!"}]);
    req
}

#[test]
fn fork_plays_both_arrivals_and_keeps_side_exits_and_production_references_intact() {
    let mut db = Store::open(":memory:").unwrap();
    let old = db.call("save", json!({"project":joined()})).unwrap();
    case(&mut db, "New route", paired()["fork"]["path"].clone());
    case(&mut db, "Keep", paired()["fork"]["keep"].clone());
    let preview = db.call(PREVIEW, paired()).unwrap();
    assert_eq!(preview["variant"]["tags"], 3);
    assert_eq!(preview["tests"].as_array().unwrap().len(), 1);
    assert_eq!(preview["tests"][0]["counts"], json!({"ferry":1}));
    let req = fork_draft(&mut db);
    let impact = db.call("sceneInsertImpact", req.clone()).unwrap();
    assert_eq!(impact["tests"].as_array().unwrap().len(), 2);
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), old);
    let simulated = db
        .call(
            "play",
            json!({"project":impact["draft"],"path":impact["path"]}),
        )
        .unwrap();
    assert_eq!(simulated["sceneId"], impact["draft"]["scenes"][5]["id"]);
    let saved = db.call(APPLY, req).unwrap();
    assert_eq!(saved["revision"], 2);
    let s = &saved["scenes"];
    assert_eq!(s.as_array().unwrap().len(), 7);
    assert_eq!(s[1], old["scenes"][1]);
    assert_eq!(s[2], old["scenes"][2]);
    assert_eq!(s[6], old["scenes"][3]);
    assert_eq!(s[0]["choices"][0]["target"], s[3]["id"]);
    assert_eq!(s[0]["choices"][1]["target"], "stairs");
    assert_eq!(s[3]["title"], "Other steps");
    assert_eq!(s[3]["section"], "Night");
    assert_eq!(s[4]["title"], "Other pier");
    assert_eq!(s[5]["blocks"][0]["text"], "Hold on!");
    assert_ne!(s[5]["id"], simulated["sceneId"]);
    assert_eq!(s[3]["choices"][0]["target"], s[4]["id"]);
    assert_eq!(s[3]["choices"][1]["target"], "pier");
    assert_eq!(s[3]["choices"][2]["target"], s[3]["id"]);
    assert_eq!(s[4]["choices"][0]["target"], s[5]["id"]);
    assert_eq!(
        s[4]["choices"][0]["prior"]["tests"][0]["choice"],
        s[3]["choices"][0]["id"]
    );
    assert_eq!(saved["outline"][1]["children"][2]["id"], s[5]["id"]);
    assert_eq!(
        saved["breakdown"][4]["anchor"]["blockId"],
        s[3]["blocks"][0]["id"]
    );
    assert_eq!(saved["breakdown"].as_array().unwrap().len(), 7);
    assert_eq!(
        s[5]["shots"][0]["panels"][0]["lineId"],
        s[5]["blocks"][0]["id"]
    );
    let path = json!(["ferry", s[3]["choices"][0]["id"], s[4]["choices"][0]["id"]]);
    let frame = db
        .call("play", json!({"project":saved,"path":path}))
        .unwrap();
    assert_eq!(frame["sceneId"], s[5]["id"]);
    assert_eq!(frame["available"][0], s[5]["choices"][0]["id"]);
    assert_eq!(frame["flags"], json!(["paid", "up"]));
    let kept = db
        .call(
            "play",
            json!({"project":saved,"path":paired()["fork"]["keep"]}),
        )
        .unwrap();
    assert_eq!(kept["sceneId"], "bank");
    assert_eq!(kept["available"], json!(["ask"]));
}

#[test]
fn refuse_a_false_or_changed_split_without_touching_the_original() {
    let mut db = Store::open(":memory:").unwrap();
    let before = db.call("save", json!({"project":joined()})).unwrap();
    for (field, value) in [
        ("keep", json!(["ferry", "climb", "callout"])),
        ("path", json!(["ferry", "jump", "callout"])),
        ("path", json!(["ferry", "wait", "climb", "callout"])),
        ("keep", json!(["road", "climb"])),
        ("path", json!([])),
        ("keep", json!(["road", "climb", "callout", "ask"])),
    ] {
        let mut bad = paired();
        bad["fork"][field] = value;
        assert!(db.call(PREVIEW, bad).is_err(), "{field}");
    }
    let req = fork_draft(&mut db);
    for (field, value) in [
        ("choices", json!(["road", "ferry"])),
        ("copy", json!({"shots":false,"breakdown":false})),
        (
            "copy",
            json!({"shots":false,"breakdown":false,"transitions":["A","B"],"edits":[{"id":"drops","text":"Rewrite"}]}),
        ),
        (
            "copy",
            json!({"shots":false,"breakdown":false,"transitions":["","B"]}),
        ),
    ] {
        let mut bad = req.clone();
        bad["insert"][field] = value;
        assert!(db.call(APPLY, bad).is_err(), "{field}");
    }
    case(&mut db, "Another writer", paired()["fork"]["path"].clone());
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), before);
}

fn paged_route() -> Store {
    let mut store = Store::open(":memory:").unwrap();
    store
        .call("createPagedScript", json!({"project":project()}))
        .unwrap();
    store
}

fn proposed_route(db: &mut Store) -> Value {
    let preview = db.call("scriptRoutePreview", request()).unwrap();
    let mut proposal = request();
    proposal["insert"] = json!({"stamp":preview["stamp"],"choices":["ferry"],"beforeTarget":false,"title":"Storm warning",
        "heading":"EXT. RIVER - NIGHT","productionNumber":"1A","speaker":"anna","text":"We have an hour.","beatId":"storm"});
    proposal
}

#[test]
fn paged_route_previews_test_outcomes_and_preserves_choice_and_translation_identity() {
    let mut db = paged_route();
    let saved = case(&mut db, "Round trip", json!(["ferry", "back", "road"]));
    case(&mut db, "Direct", json!(["road"]));
    let preview = db.call("scriptRoutePreview", request()).unwrap();
    assert_eq!(preview["locales"], json!({"ferry":["fr"],"road":["fr"]}));
    assert_eq!(
        preview["project"]["scenes"][0]["choices"][1]["menuPosition"],
        2
    );
    assert!(!preview.to_string().contains("En ferry"));
    assert!(!preview.to_string().contains("Hurry!"));
    let mut proposal = proposed_route(&mut db);
    let impact = db.call("scriptRouteImpact", proposal.clone()).unwrap();
    let tests = impact["tests"].as_array().unwrap();
    let original = tests
        .iter()
        .find(|t| t["testId"] == saved["testId"])
        .unwrap();
    assert_eq!(original["original"]["visits"], json!([0, 1, 0, 1]));
    assert_eq!(original["draft"]["visits"], json!([0, 1]));
    assert_eq!(
        original["draft"]["first"]["actual"],
        impact["draft"]["scenes"][1]["id"]
    );
    assert_eq!(
        tests.iter().find(|t| t["name"] == "Direct").unwrap()["draft"]["passed"],
        true
    );
    proposal["requestId"] = json!("780c17b2-82f7-41bb-ac3e-83d7870649fa");
    let result = db.call("applyScriptRoute", proposal.clone()).unwrap();
    assert_eq!(
        db.call("applyScriptRoute", proposal.clone()).unwrap(),
        result
    );
    proposal["insert"]["title"] = json!("Changed");
    assert!(db.call("applyScriptRoute", proposal).is_err());
    let saved_tests = db
        .call("storyTestList", json!({"id":"p","revision":2}))
        .unwrap();
    assert!(saved_tests.as_array().unwrap().contains(&saved));
    let next = db
        .call("compactScript", json!({"id":"p","revision":2}))
        .unwrap();
    assert_eq!(next["scenes"][1]["id"], result["sceneId"]);
    assert_eq!(next["scenes"][1]["section"], "Morning");
    assert_eq!(next["scenes"][1]["blocks"][0]["speaker"], "anna");
    assert_eq!(next["scenes"][1]["choices"][0]["target"], "bank");
    assert_eq!(
        next["storylines"][0]["beats"][0]["sceneId"],
        result["sceneId"]
    );
    let mut port = project()["scenes"][0].clone();
    port["choices"][0]["target"] = result["sceneId"].clone();
    port["choices"][0]["translations"]["fr"]["status"] = json!("review");
    assert_eq!(next["scenes"][0], port);
    assert_eq!(next["scenes"][2], project()["scenes"][1]);
}

#[test]
fn paged_route_rechecks_saved_tests_and_redirects_multiple_arrivals_together() {
    let mut db = paged_route();
    let old = proposed_route(&mut db);
    case(&mut db, "New test", json!(["road"]));
    for action in ["applyScriptRoute", "scriptRouteImpact"] {
        assert_eq!(db.call(action, old.clone()).unwrap_err().code(), "conflict");
    }
    let mut draft = proposed_route(&mut db);
    draft["insert"]["choices"] = json!(["ferry", "back"]);
    assert!(db.call("applyScriptRoute", draft.clone()).is_err());
    draft["insert"]["choices"] = json!(["road", "ferry"]);
    draft["insert"]["beforeTarget"] = json!(true);
    let result = db.call("applyScriptRoute", draft).unwrap();
    let next = db
        .call("compactScript", json!({"id":"p","revision":2}))
        .unwrap();
    assert_eq!(next["scenes"][1]["section"], "Night");
    assert_eq!(next["outline"][1]["children"][0]["id"], result["sceneId"]);
    for c in next["scenes"][0]["choices"].as_array().unwrap() {
        assert_eq!(c["target"], result["sceneId"]);
        assert_eq!(c["translations"]["fr"]["status"], "review");
    }
}

#[test]
fn draft_playback_replays_prior_choices_and_returns_to_real_scenes_without_writing() {
    let mut db = paged_route();
    let draft = proposed_route(&mut db);
    let impact = db.call("scriptRouteImpact", draft.clone()).unwrap();
    let mut play = json!({"id":"p","revision":1,"insertion":draft,"setup":true,"history":true,
        "route":{"start":"","initial":[],"initialValues":{},"path":["ferry"]}});
    let arrival = db.call("scriptRoutePlay", play.clone()).unwrap();
    assert_eq!(arrival["scene"]["id"], impact["draft"]["scenes"][1]["id"]);
    assert_eq!(arrival["scene"]["blocks"][0]["text"], "We have an hour.");
    assert_eq!(arrival["speakers"]["anna"], "Anna");
    let link = &arrival["scene"]["choices"][0]["id"];
    play["route"]["path"] = json!(["ferry", link]);
    let bank = db.call("scriptRoutePlay", play.clone()).unwrap();
    assert_eq!(bank["scene"]["id"], "bank");
    assert_eq!(bank["position"], 2);
    assert_eq!(bank["history"]["prompts"]["ferry"], "By ferry");
    play["route"]["path"] = json!(["ferry", link, "back"]);
    let port = db.call("scriptRoutePlay", play.clone()).unwrap();
    assert_eq!(port["scene"]["id"], "port");
    assert_eq!(
        port["scene"]["choices"][0]["target"],
        arrival["scene"]["id"]
    );
    assert_eq!(port["scene"]["choices"][1]["target"], "bank");
    assert!(port["scene"]["choices"][0].get("translations").is_none());
    assert!(port["scene"]["blocks"][0].get("meta").is_none());
    play["route"]["path"] = json!(["ferry", link, "back", "ferry"]);
    assert!(db.call("scriptRoutePlay", play.clone()).is_err());
    play["route"]["path"] = json!(["road", "back"]);
    assert!(db.call("scriptRoutePlay", play.clone()).is_err());
    play["route"]["path"] = json!([]);
    play["insertion"]["id"] = json!("other");
    assert!(db.call("scriptRoutePlay", play).is_err());
    let saved = db
        .call("compactScript", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(saved["scenes"], project()["scenes"]);
}

#[test]
fn paged_route_checks_readers_and_source_reservations_before_rerouting() {
    let mut db = paged_route();
    let proposal = proposed_route(&mut db);
    let people = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    db.enable_project_access().unwrap();
    db.managed_call(&people[0],&people,"updateProjectAccess",json!({"id":"p","owner":null,"version":0,
        "members":[{"username":"writer","access":"editor"},{"username":"reader","access":"reviewer"}]})).unwrap();
    for action in [
        "scriptLeadIns",
        "scriptLeadCues",
        "scriptRoutePreview",
        "scriptRouteImpact",
        "scriptRoutePlay",
        "applyScriptRoute",
    ] {
        for member in &people[2..] {
            assert_eq!(
                db.managed_call(member, &people, action, proposal.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    db.managed_call(
        &people[0],
        &people,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"port","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    assert_eq!(
        db.managed_call(&people[1], &people, "applyScriptRoute", proposal.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    let saved = db
        .managed_call(&people[0], &people, "applyScriptRoute", proposal)
        .unwrap();
    assert_eq!(saved["revision"], 2);
}

#[test]
fn paged_reply_preview_replays_a_local_loop_and_saves_independent_production_data() {
    let mut db = Store::open(":memory:").unwrap();
    let mut source = shared();
    source["scenes"][1]["notes"] = json!("Private set notes");
    db.call("createPagedScript", json!({"project":source}))
        .unwrap();
    let original = case(
        &mut db,
        "Round trip",
        json!(["ferry", "ask", "back", "road"]),
    );
    let context = db
        .call(
            "scriptChoiceContext",
            json!({"id":"p","revision":1,"sceneId":"port","position":0,"choiceId":"ferry"}),
        )
        .unwrap();
    assert_eq!(context["sharedReply"], true);
    let mut draft = variant_request();
    let plan = db.call("scriptRoutePreview", draft.clone()).unwrap();
    assert_eq!(
        plan["variant"],
        json!({"tags":2,"shots":1,"retain":["ferry","road","walk"]})
    );
    assert_eq!(plan["project"]["scenes"][1]["blocks"][0]["text"], "Rope!");
    assert_eq!(plan["project"]["scenes"][0]["blocks"], json!([]));
    for secret in [
        "Private set notes",
        "From the bridge",
        "Corde !",
        "Redemander",
    ] {
        assert!(!plan.to_string().contains(secret));
    }
    draft["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    draft["insert"] = json!({"stamp":plan["stamp"],"choices":["ferry","walk"],"beforeTarget":true,
        "title":"Ferry arrival","heading":"EXT. SHORE","text":"","productionNumber":"1A",
        "copy":{"shots":true,"breakdown":true,"edits":[{"id":"echo","text":"Hurry now!"}]}});
    let mut bad = draft.clone();
    bad["insert"]["choices"] = json!(["ferry", "walk", "road"]);
    assert!(db.call("applyScriptRoute", bad).is_err());
    let mut simulate = draft.clone();
    simulate.as_object_mut().unwrap().remove("requestId");
    let impact = db.call("scriptRouteImpact", simulate.clone()).unwrap();
    let mut play = json!({"id":"p","revision":1,"insertion":simulate,"history":true,
        "route":{"start":"","initial":[],"initialValues":{},"path":["ferry"]}});
    let arrival = db.call("scriptRoutePlay", play.clone()).unwrap();
    let temp = &arrival["scene"]["id"];
    assert_eq!(temp, &impact["draft"]["scenes"][1]["id"]);
    assert_eq!(arrival["scene"]["blocks"][1]["text"], "Hurry now!");
    let back = &arrival["scene"]["choices"][0]["id"];
    let ask = &arrival["scene"]["choices"][1]["id"];
    assert_ne!(ask, "ask");
    play["route"]["path"] = json!(["ferry", ask]);
    let again = db.call("scriptRoutePlay", play.clone()).unwrap();
    assert_eq!(again["scene"]["id"], *temp);
    assert_eq!(again["scene"]["choices"][0]["id"], *back);
    play["route"]["path"] = json!(["ferry", ask, back, "road"]);
    let outside = db.call("scriptRoutePlay", play).unwrap();
    assert_eq!(outside["scene"]["id"], "bank");
    assert_eq!(outside["scene"]["blocks"][1]["text"], "Now!");
    let saved = db.call("applyScriptRoute", draft.clone()).unwrap();
    assert_eq!(db.call("applyScriptRoute", draft).unwrap(), saved);
    assert_ne!(&saved["sceneId"], temp);
    assert_eq!(
        db.call("storyTestList", json!({"id":"p","revision":2}))
            .unwrap(),
        json!([original])
    );
    let book = db
        .call("compactScript", json!({"id":"p","revision":2}))
        .unwrap();
    let copy = &book["scenes"][1];
    let line = &copy["blocks"][0];
    assert_eq!(copy["id"], saved["sceneId"]);
    assert_eq!(book["scenes"][2], source["scenes"][1]);
    assert_eq!(book["scenes"][0]["choices"][1]["target"], "bank");
    assert_eq!(
        book["scenes"][0]["choices"][0]["translations"]["fr"]["status"],
        "review"
    );
    assert_eq!(copy["blocks"][1]["dualWith"], line["id"]);
    assert_eq!(copy["blocks"][1]["text"], "Hurry now!");
    assert_eq!(line["meta"]["voice"], "pending");
    assert_eq!(
        line["meta"]["translations"]["fr"],
        json!({"text":"Corde !","status":"draft"})
    );
    assert_eq!(line["timing"]["durationMs"], 1200);
    assert_eq!(copy["choices"][1]["translations"]["fr"]["status"], "draft");
    assert_eq!(copy["choices"][1]["target"], copy["id"]);
    assert_eq!(
        copy["choices"][0]["prior"]["tests"][1]["choice"],
        copy["choices"][1]["id"]
    );
    assert_eq!(copy["shots"][0]["panels"][0]["lineId"], line["id"]);
    assert_eq!(book["breakdown"][3]["anchor"]["blockId"], line["id"]);
}

#[test]
fn paged_fork_compares_and_rehearses_both_paths_without_saved_tests() {
    for before in [true, false] {
        let mut db = Store::open(":memory:").unwrap();
        let mut source = joined();
        source["scenes"][1]["notes"] = json!("Private steps");
        source["scenes"][1]["choices"][0]["translations"] =
            json!({"fr":{"text":"Monter","status":"final"}});
        let full = db
            .call("sceneLeadIns", json!({"project":source,"sceneId":"bank"}))
            .unwrap();
        db.call("createPagedScript", json!({"project":source}))
            .unwrap();
        let lookup = json!({"id":"p","revision":1,"sceneId":"bank"});
        let leads = db.call("scriptLeadIns", lookup.clone()).unwrap();
        assert_eq!(leads["report"], full);
        assert_eq!(leads["project"]["scenes"][1]["blocks"], json!([]));
        let readings = json!({"id":"p","revision":1,"positions":[1,3]});
        let cues = db.call("scriptLeadCues", readings.clone()).unwrap();
        assert_eq!(cues[0]["blocks"][0]["text"], "Water falls from the roof.");
        assert_eq!(cues[1]["blocks"][1]["dualWith"], "call");
        for bad in [json!([]), json!([3, 1]), json!([1, 1]), json!([4])] {
            assert!(
                db.call(
                    "scriptLeadCues",
                    json!({"id":"p","revision":1,"positions":bad})
                )
                .is_err()
            );
        }
        let mut request = paired();
        let plan = db.call("scriptRoutePreview", request.clone()).unwrap();
        assert_eq!(plan["variant"]["tags"], 3);
        assert_eq!(plan["variant"]["shots"], 1);
        assert_eq!(plan["project"]["scenes"][1]["blocks"][0]["id"], "drops");
        assert_eq!(plan["project"]["scenes"][0]["choices"][0]["id"], "ferry");
        request["insert"] = json!({"stamp":plan["stamp"],"choices":["ferry"],"beforeTarget":before,"title":"Other shore",
            "heading":"EXT. SHORE","text":"","copy":{"shots":true,"breakdown":true,
            "transitions":["Other steps","Other pier"],"edits":[{"id":"call","text":"Hold on!"}]}});
        let impact = db.call("scriptRouteImpact", request.clone()).unwrap();
        assert_eq!(impact["tests"], json!([]));
        for data in [&leads, &cues, &plan, &impact] {
            for secret in ["Private steps", "Monter", "Corde !", "Redemander"] {
                assert!(!data.to_string().contains(secret));
            }
        }
        let mut play = json!({"id":"p","revision":1,"insertion":request,"history":true,
            "route":{"start":"","initial":[],"initialValues":{},"path":["ferry"]}});
        let steps = db.call("scriptRoutePlay", play.clone()).unwrap();
        assert_eq!(steps["scene"]["title"], "Other steps");
        let choices = &steps["scene"]["choices"];
        assert_eq!(choices[0]["id"], impact["path"][1]);
        play["route"]["path"] = json!(["ferry", choices[1]["id"]]);
        assert_eq!(
            db.call("scriptRoutePlay", play.clone()).unwrap()["scene"]["id"],
            "pier"
        );
        play["route"]["path"] = json!(["ferry", choices[0]["id"]]);
        assert_eq!(
            db.call("scriptRoutePlay", play.clone()).unwrap()["scene"]["title"],
            "Other pier"
        );
        play["route"]["path"] = impact["path"].clone();
        let answer = db.call("scriptRoutePlay", play.clone()).unwrap();
        assert_eq!(answer["scene"]["blocks"][0]["text"], "Hold on!");
        play["route"]["path"] = paired()["fork"]["keep"].clone();
        assert_eq!(
            db.call("scriptRoutePlay", play).unwrap()["scene"]["id"],
            "bank"
        );
        request["requestId"] = json!(uuid::Uuid::new_v4().to_string());
        let saved = db.call("applyScriptRoute", request.clone()).unwrap();
        assert_eq!(db.call("applyScriptRoute", request).unwrap(), saved);
        for (action, payload) in [("scriptLeadIns", lookup), ("scriptLeadCues", readings)] {
            assert_eq!(db.call(action, payload).unwrap_err().code(), "conflict");
        }
        let book = db
            .call("compactScript", json!({"id":"p","revision":2}))
            .unwrap();
        let s = &book["scenes"];
        let at = if before { 3 } else { 1 };
        assert_eq!(s[at + 2]["id"], saved["sceneId"]);
        assert_ne!(saved["sceneId"], answer["scene"]["id"]);
        assert_eq!(s[0]["choices"][0]["target"], s[at]["id"]);
        assert_eq!(s[0]["choices"][1]["target"], "stairs");
        assert_eq!(s[at]["choices"][0]["translations"]["fr"]["status"], "draft");
        assert_eq!(s[at]["choices"][1]["target"], "pier");
        assert_eq!(
            s[at + 1]["choices"][0]["prior"]["tests"][0]["choice"],
            s[at]["choices"][0]["id"]
        );
        assert_eq!(
            s[at + 2]["shots"][0]["panels"][0]["lineId"],
            s[at + 2]["blocks"][0]["id"]
        );
        assert_eq!(book["breakdown"].as_array().unwrap().len(), 7);
        assert_eq!(s[if before { 1 } else { 4 }], source["scenes"][1]);
        assert_eq!(s[6], source["scenes"][3]);
    }
}

#[test]
fn paged_fork_rechecks_spoken_transitions_and_changed_tests() {
    let mut db = Store::open(":memory:").unwrap();
    let mut source = joined();
    source["scenes"][1]["blocks"][0]["kind"] = json!("dialogue");
    db.call("createPagedScript", json!({"project":source}))
        .unwrap();
    assert!(db.call("scriptRoutePreview", paired()).is_err());
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":joined()}))
        .unwrap();
    let mut req = paired();
    let stamp = db.call("scriptRoutePreview", paired()).unwrap();
    req["insert"] = json!({"stamp":stamp["stamp"],"choices":["ferry"],"beforeTarget":true,
        "title":"Other shore","heading":"","text":"","copy":{"shots":false,"breakdown":false,
        "transitions":["Other steps","Other pier"]}});
    case(&mut db, "New crossing", paired()["fork"]["path"].clone());
    assert_eq!(
        db.call("scriptRouteImpact", req.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        db.call("applyScriptRoute", req).unwrap_err().code(),
        "conflict"
    );
}
