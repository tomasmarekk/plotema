use plotema_core::Store;
use serde_json::{Value, json};

fn character(id: &str, actor: &str) -> Value {
    json!({"id":id,"name":id,"color":"#010203","description":"",
        "profile":{"actor":actor,"notes":"Private profile"}})
}

fn scene(id: &str) -> Value {
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"Private notes",
        "status":"draft","blocks":[],"choices":[]})
}

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Counterpoint",
        "characters":[character("a","  René   Woods "),character("b","renE\u{301} WOODS"),
            character("c","René Woods"),character("d"," "),character("e",""),
            character("f","Uncredited"),character("g","")],
        "scenes":[scene("first"),scene("next")]})
}

fn save(db: &mut Store, project: &Value) -> Value {
    db.call("save", json!({"project":project})).unwrap()
}

fn overview(db: &mut Store) -> Value {
    db.call("castPresence", json!({"id":"p","revision":1}))
        .unwrap()
}

fn capture(db: &mut Store, route: Value) -> Value {
    let test = db
        .call(
            "storyTestSave",
            json!({"id":"p","revision":1,
        "name":"Test","notes":"Private test notes","route":route}),
        )
        .unwrap();
    json!({"testId":test["testId"],"version":test["version"]})
}

fn visit(db: &mut Store, revision: i64, test: &Value) -> Value {
    let report = db
        .call(
            "castPresence",
            json!({"id":"p","revision":revision,"test":test}),
        )
        .unwrap();
    let suite = db
        .call(
            "storyTestRun",
            json!({"id":"p","revision":revision,"tests":[test]}),
        )
        .unwrap();
    let mut expected = suite["results"][0].clone();
    assert_eq!(expected["testId"], test["testId"]);
    expected.as_object_mut().unwrap().remove("testId");
    assert_eq!(report["result"], expected);
    report
}

#[test]
fn roles_are_sparse_sorted_by_snapshot_and_never_repeat_private_material() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let first = &mut p["scenes"][0];
    first["castIds"] = json!(["e", "c", "a"]);
    first["shots"] = json!([{"id":"s","title":"","framing":"","movement":"","lens":"",
        "setup":"","minutes":1,"notes":"","castIds":["missing","f","a"],
        "panels":[{"id":"pan","durationMs":500,"action":""}]}]);
    first["blocks"] = json!([
        {"id":"1","kind":"action","speaker":"g","text":"Private action","meta":{"listener":"g"}},
        {"id":"2","kind":"dialogue","speaker":"a","text":"Déjà vu!","meta":{"listener":"c",
           "translations":{"fr":{"status":"final","text":"Private translation"}}},"timing":{"durationMs":2500}},
        {"id":"3","kind":"dialogue","speaker":"b","text":"Go.","dualWith":"2","meta":{"listener":"b"},
            "timing":{"durationMs":1600,"gapMs":-800}},
        {"id":"4","kind":"dialogue","speaker":"a","text":"...","timing":{"durationMs":1000}},
        {"id":"5","kind":"parenthetical","speaker":"g","text":"quiet","meta":{"listener":"b"}},
        {"id":"6","kind":"dialogue","speaker":"g","text":" \n  ","meta":{"listener":"f"}},
        {"id":"7","kind":"dialogue","speaker":"","text":"Who?","meta":{"listener":"c"}},
        {"id":"8","kind":"dialogue","speaker":"d","text":"One"}
    ]);
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["castIds"] = json!(["c"]);
    p["scenes"][1]["blocks"] = json!([
        {"id":"9","kind":"dialogue","speaker":"a","text":"Once","timing":{"durationMs":1200}},
        {"id":"10","kind":"dialogue","speaker":"a","text":"Again","timing":{"durationMs":1500,"gapMs":-700}}
    ]);
    let saved = save(&mut db, &p);
    let timing = db
        .call("sceneTiming", json!({"project":saved,"sceneId":"first"}))
        .unwrap();
    let report = overview(&mut db);
    assert_eq!(
        report,
        json!({"revision":1,"visits":["first","next"],"scenes":[
            {"sceneId":"first","durationMs":timing["durationMs"],"omitted":false,"estimated":true,
             "unassigned":1,"cast":[
                {"person":0,"listed":true,"shot":true,"lines":2,"words":2,"speechMs":3500,"paired":true},
                {"person":1,"lines":1,"words":1,"speechMs":1600,"paired":true},
                {"person":2,"listed":true,"listens":2},
                {"person":3,"lines":1,"words":1,"speechMs":1000,"estimated":true},
                {"person":4,"listed":true},{"person":5,"shot":true}
             ]},
            {"sceneId":"next","durationMs":2000,"omitted":true,"estimated":false,"unassigned":0,
             "cast":[{"person":0,"lines":2,"words":2,"speechMs":2700},{"person":2,"listed":true}]}
        ]})
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
}

#[test]
fn actor_reuse_counts_distinct_speakers_and_ignores_empty_actor_names() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let ids = ["a", "a", "b", "c", "d", "e", "f", "g"];
    p["scenes"][1]["blocks"] = Value::Array(ids.iter().enumerate().map(|(i,id)|
        json!({"kind":"dialogue","speaker":id,"text":"Word","id":format!("n{i}")})
    ).collect());
    save(&mut db, &p);
    let report = overview(&mut db);
    assert_eq!(
        report["scenes"][0],
        json!({"sceneId":"first","omitted":false,
        "unassigned":0,"durationMs":0,"estimated":false,"cast":[]})
    );
    let cast = report["scenes"][1]["cast"].as_array().unwrap();
    assert_eq!(cast.len(), 7);
    for (i, c) in cast.iter().enumerate() {
        assert_eq!(c["person"], i);
        assert_eq!(c["paired"] == true, i < 3);
    }
}

fn route_project() -> Value {
    let mut p = project();
    p["scenes"] = json!([scene("end"), scene("hub"), scene("path"), scene("other")]);
    p["startSceneId"] = json!("hub");
    p["variables"] =
        json!([{"id":"key","name":"Key","kind":"switch","initial":0,"description":""}]);
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["productionNumber"] = json!("02");
    p["scenes"][1]["castIds"] = json!(["a"]);
    p["scenes"][1]["choices"] = json!([
        {"id":"ask","label":"","target":"path","condition":"ready","effect":"","once":true,
            "logic":{"mode":"all","tests":[{"variable":"key","op":"eq","value":1}],"effects":[]}},
        {"id":"leave","label":"","target":"end","condition":"","effect":"",
            "prior":{"mode":"all","tests":[{"choice":"ask","taken":true}]}}
    ]);
    p["scenes"][2]["choices"] = json!([
        {"id":"back","label":"","target":"hub","condition":"","effect":""}
    ]);
    p
}

fn route() -> Value {
    json!({"start":"","initial":["ready"],"initialValues":{"key":1},"path":["ask","back","leave"]})
}

#[test]
fn repeated_visits_and_omissions_follow_actual_play_after_a_divergence() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, &route_project());
    let case = capture(&mut db, route());
    let report = visit(&mut db, 1, &case);
    assert_eq!(report["visits"], json!(["hub", "path", "hub", "end"]));
    assert_eq!(report["result"]["passed"], true);
    assert_eq!(report["scenes"].as_array().unwrap().len(), 3);
    assert_eq!(report["scenes"][0]["sceneId"], "end");
    assert_eq!(report["scenes"][1]["omitted"], true);

    p["scenes"][1]["choices"][0]["effect"] = json!("seen");
    p["scenes"][1]["choices"][1]["target"] = json!("other");
    p["scenes"][1]["castIds"] = json!(["b"]);
    p = save(&mut db, &p);
    let divergent = visit(&mut db, 2, &case);
    assert_eq!(divergent["result"]["first"]["code"], "flag");
    assert_eq!(divergent["result"]["steps"], 3);
    assert_eq!(divergent["visits"], json!(["hub", "path", "hub", "other"]));
    assert_eq!(
        divergent["scenes"][0]["cast"],
        json!([{"person":1,"listed":true}])
    );
    assert_eq!(divergent["scenes"][2]["sceneId"], "other");

    p["scenes"][2]["choices"][0]["condition"] = json!("locked");
    save(&mut db, &p);
    let stopped = visit(&mut db, 3, &case);
    assert_eq!(stopped["result"]["first"]["code"], "locked");
    assert_eq!(stopped["result"]["status"], "blocked");
    assert_eq!(stopped["visits"], json!(["hub", "path"]));
    assert_eq!(stopped["scenes"].as_array().unwrap().len(), 2);
}

#[test]
fn invalid_custom_starts_and_overrides_have_no_phantom_credits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, &route_project());
    let case = capture(&mut db, route());
    let custom = capture(
        &mut db,
        json!({"start":"other","initial":[],"initialValues":{},"path":[]}),
    );
    assert_eq!(visit(&mut db, 1, &custom)["visits"], json!(["other"]));
    p["scenes"].as_array_mut().unwrap().pop();
    p["scenes"][1]["choices"][0]
        .as_object_mut()
        .unwrap()
        .remove("logic");
    p["variables"] = json!([]);
    save(&mut db, &p);
    for (key, code) in [(case, "initial"), (custom, "start")] {
        let report = visit(&mut db, 2, &key);
        assert_eq!(report["result"]["status"], "invalid");
        assert_eq!(report["result"]["first"]["code"], code);
        assert_eq!(report["visits"], json!([]));
        assert_eq!(report["scenes"], json!([]));
    }
}

#[test]
fn a_long_loop_does_not_repeat_the_cast_rows_in_the_response() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["choices"] =
        json!([{"id":"loop","label":"","target":"first","condition":"","effect":""}]);
    p["scenes"][0]["castIds"] = json!(["a", "b", "c", "d", "e", "f", "g"]);
    save(&mut db, &p);
    let case = capture(
        &mut db,
        json!({"start":"","initial":[],"initialValues":{},"path":vec!["loop";10_000]}),
    );
    let report = visit(&mut db, 1, &case);
    assert_eq!(report["visits"].as_array().unwrap().len(), 10_001);
    assert_eq!(report["scenes"].as_array().unwrap().len(), 1);
    assert_eq!(report["scenes"][0]["cast"].as_array().unwrap().len(), 7);
    assert!(report.to_string().len() < 81_000);
}

#[test]
fn credits_over_budget_fail_without_publishing_a_partial_summary() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let ids: Vec<_> = (0..400).map(|i| format!("c{i}")).collect();
    p["characters"] = Value::Array(ids.iter().map(|id| character(id, "")).collect());
    p["scenes"] = Value::Array(
        (0..501)
            .map(|i| {
                let mut s = scene(&format!("scene-{i}"));
                s["castIds"] = json!(ids);
                s
            })
            .collect(),
    );
    save(&mut db, &p);
    let error = db
        .call("castPresence", json!({"id":"p","revision":1}))
        .unwrap_err();
    assert_eq!(error.code(), "invalid");
}

#[test]
fn same_project_presence_matches_after_growth_with_sparse_routes_and_real_credits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = route_project();
    p["scenes"][1]["blocks"] = json!([
        {"id":"a1","kind":"dialogue","speaker":"a","text":"First reply.","meta":{"listener":"c","translations":{"fr":{"status":"final","text":"Private translation"}}}},
        {"id":"a2","kind":"dialogue","speaker":"b","text":"Other reply.","meta":{"listener":"c"}},
        {"id":"a3","kind":"dialogue","speaker":"a","text":"Third reply.","meta":{"listener":"c"}},
        {"id":"a4","kind":"dialogue","speaker":"","text":"Who said that?"},
        {"id":"a5","kind":"dialogue","speaker":"b","text":" ","meta":{"listener":"a"}}
    ]);
    p["scenes"][2]["shots"] = json!([{"id":"s","title":"","framing":"","movement":"","lens":"",
        "setup":"","minutes":1,"notes":"","castIds":["missing","f","a"],
        "panels":[{"id":"pan","durationMs":500,"action":""}]}]);
    let saved = save(&mut db, &p);
    let case = capture(&mut db, route());
    let mut expected = overview(&mut db);
    let mut replay = visit(&mut db, 1, &case);
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    expected["revision"] = json!(2);
    replay["revision"] = json!(2);
    assert_eq!(
        db.call("castPresence", json!({"id":"p","revision":2}))
            .unwrap(),
        expected
    );
    assert_eq!(visit(&mut db, 2, &case), replay);
    let page = db
        .call(
            "scriptPresenceCatalog",
            json!({"id":"p","revision":2,"offset":0}),
        )
        .unwrap();
    assert_eq!(page["rows"][1]["castIds"], json!(["a"]));
    assert_eq!(
        page["rows"][1]["exchanges"],
        json!([["a", "c", 2], ["b", "c", 1]])
    );
    for part in ["Private", "reply.", "Who said", "blocks", "choices"] {
        assert!(!page.to_string().contains(part));
    }
    let request = json!({"id":"p","revision":2,"requestId":"b9d1c856-ab97-4def-b8f8-07a1e2d72213",
        "characterId":"b","sceneIds":["hub","path"],"listed":true});
    for ids in [json!([]), json!(["hub", "hub"]), json!(["hub", "lost"])] {
        let mut bad = request.clone();
        bad["sceneIds"] = ids;
        assert!(db.call("saveScriptPresence", bad).is_err());
    }
    let receipt = db.call("saveScriptPresence", request.clone()).unwrap();
    assert_eq!(receipt["revision"], 3);
    assert_eq!(
        db.call("saveScriptPresence", request.clone()).unwrap(),
        receipt
    );
    assert!(
        db.call(
            "scriptPresenceCatalog",
            json!({"id":"p","revision":2,"offset":0})
        )
        .is_err()
    );
    let report = visit(&mut db, 3, &case);
    assert_eq!(report["scenes"][1]["cast"][1]["listed"], true);
    assert_eq!(report["scenes"][1]["cast"][1]["lines"], 1);
    assert_eq!(
        report["scenes"][2]["cast"][1],
        json!({"person":1,"listed":true})
    );
    db.call(
        "restoreScriptRevision",
        json!({"id":"p","revision":3,"fromRevision":2}),
    )
    .unwrap();
    assert!(db.call("saveScriptPresence", request).is_err());
    expected["revision"] = json!(4);
    assert_eq!(
        db.call("castPresence", json!({"id":"p","revision":4}))
            .unwrap(),
        expected
    );
    let full = db
        .call("compactScript", json!({"id":"p","revision":4}))
        .unwrap();
    assert_eq!(full["scenes"], saved["scenes"]);
}

#[test]
fn presence_beyond_full_limit_counts_late_cast_and_updates_only_listed_members() {
    use std::fmt::Write;
    let count = 10037;
    let mut p = project();
    p["scenes"] = json!([]);
    let mut input = json!({"format":"plotema-script/1","sceneCount":count,"project":p}).to_string();
    for i in 0..count {
        let mut s = scene(&format!("scene-{i}"));
        s["blocks"] = json!([{"id":format!("line-{i}"),"kind":"dialogue","speaker":"a",
            "text":format!("Wait at stop {i}. {}","港の灯り, encore. ".repeat(i%12))}]);
        s["castIds"] = json!(["g"]);
        write!(&mut input, "\n{s}").unwrap();
    }
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(std::io::Cursor::new(input)).unwrap();
    let first = overview(&mut db);
    assert_eq!(first["scenes"].as_array().unwrap().len(), count);
    assert_eq!(first["scenes"][count - 1]["cast"][1]["listed"], true);
    let page = db
        .call(
            "scriptPresenceCatalog",
            json!({"id":"p","revision":1,"offset":9984}),
        )
        .unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len(), 53);
    db.call(
        "saveScriptPresence",
        json!({"id":"p","revision":1,"characterId":"g",
        "sceneIds":["scene-0","scene-10036"],"listed":false}),
    )
    .unwrap();
    let report = db
        .call("castPresence", json!({"id":"p","revision":2}))
        .unwrap();
    for pos in [0, count - 1] {
        assert_eq!(report["scenes"][pos]["cast"].as_array().unwrap().len(), 1);
        assert_eq!(report["scenes"][pos]["cast"][0]["lines"], 1);
    }
    assert_eq!(report["scenes"][count - 2], first["scenes"][count - 2]);
}

#[test]
fn presence_requests_observe_roles_reservations_and_user_bound_receipts() {
    use plotema_core::{Account, Role};
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":project()}))
        .unwrap();
    db.enable_project_access().unwrap();
    let people = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("other", Role::Editor),
        ("review", Role::Reviewer),
        ("outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, writer, other, review, outside] = &people;
    db.managed_call(admin,&people,"updateProjectAccess",json!({"id":"p","version":0,"owner":"writer",
        "members":[{"username":"other","access":"editor"},{"username":"review","access":"reviewer"}]})).unwrap();
    db.managed_call(
        writer,
        &people,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"next","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let request = json!({"id":"p","revision":1,"requestId":"b9d1c856-ab97-4def-b8f8-07a1e2d72213",
        "characterId":"a","sceneIds":["first","next"],"listed":true});
    for user in [review, outside] {
        for (action, data) in [
            (
                "scriptPresenceCatalog",
                json!({"id":"p","revision":1,"offset":0}),
            ),
            ("castPresence", json!({"id":"p","revision":1})),
            ("saveScriptPresence", request.clone()),
        ] {
            assert_eq!(
                db.managed_call(user, &people, action, data)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    assert_eq!(
        db.managed_call(other, &people, "saveScriptPresence", request.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    let clean = db
        .managed_call(
            other,
            &people,
            "scriptPresenceCatalog",
            json!({"id":"p","revision":1,"offset":0}),
        )
        .unwrap();
    assert!(clean["rows"][0]["castIds"].is_null());
    assert!(clean["rows"][1]["castIds"].is_null());
    let saved = db
        .managed_call(writer, &people, "saveScriptPresence", request.clone())
        .unwrap();
    assert_eq!(
        db.managed_call(writer, &people, "saveScriptPresence", request.clone())
            .unwrap(),
        saved
    );
    assert_eq!(
        db.managed_call(other, &people, "saveScriptPresence", request)
            .unwrap_err()
            .code(),
        "conflict"
    );
}
