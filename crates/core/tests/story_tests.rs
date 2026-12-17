use plotema_core::{Account, Role, Store, run_story_tests};
use serde_json::{Value, json};
use std::fs;
use std::io::Write;
use std::process::{Command, Output, Stdio};
use std::sync::{Arc, Barrier};

fn project(id: &str) -> Value {
    json!({"id":id,"revision":0,"updatedAt":0,"title":"The station","characters":[],
        "scenes":[
            {"id":"start","title":"Platform","heading":"","synopsis":"","notes":"Staff notes",
                "status":"draft","blocks":[{"id":"line","kind":"action","speaker":"","text":"A whistle blows."}],
                "choices":[{"id":"go","label":"Board the train","target":"finish","condition":"","effect":"ticket"}]},
            {"id":"finish","title":"Arrival","heading":"","synopsis":"","notes":"",
                "status":"draft","blocks":[],"choices":[]}]})
}

fn setup(db: &mut Store) -> Value {
    db.call("save", json!({"project":project("p")})).unwrap()
}

fn head(revision: i64) -> Value {
    json!({"id":"p","revision":revision})
}

fn create() -> Value {
    json!({"id":"p","revision":1,"name":"  Morning departure  ","notes":"Private reminder",
        "route":{"start":"","initial":[],"initialValues":{},"path":["go"]}})
}

fn key(case: &Value) -> Value {
    json!({"testId":case["testId"],"version":case["version"]})
}
fn select(revision: i64, case: &Value) -> Value {
    json!({"id":"p","revision":revision,"tests":[key(case)]})
}

fn edit(revision: i64, case: &Value, recapture: bool) -> Value {
    json!({"id":"p","revision":revision,"testId":case["testId"],"version":case["version"],
        "name":"New name","notes":"Updated reminder","recapture":recapture})
}
fn remove(revision: i64, case: &Value) -> Value {
    json!({"id":"p","revision":revision,"testId":case["testId"],"version":case["version"]})
}
fn export(db: &mut Store, revision: i64, case: &Value) -> Value {
    let out = db.call("storyTestExport", select(revision, case)).unwrap();
    serde_json::from_str(out.as_str().unwrap()).unwrap()
}

fn impact(draft: &Value) -> Value {
    json!({"id":"p","revision":draft["revision"],"draft":draft})
}

fn arc_project() -> Value {
    let mut p = project("p");
    p["characters"] = json!([
        {"id":"a","name":"Conductor","description":"","color":"#112233"},
        {"id":"b","name":"Driver","description":"","color":"#331122"}
    ]);
    p["characterArcs"] = json!([{"id":"trust","characterId":"a","title":"Guarded hope",
    "initial":0,"description":"","low":"","high":"","points":[
        {"id":"first","sceneId":"start","title":"A suspicion","motivation":"Private motive","action":"","outcome":"","value":-4},
        {"id":"last","sceneId":"finish","title":"Relief","motivation":"","action":"","outcome":"","value":2,"expected":4}
    ]}]);
    p
}

fn checkpoint(expected: bool) -> Value {
    let mut req = create();
    req["turn"] = json!({"step":1,"arcId":"trust","pointId":"last","useExpected":expected});
    req
}

fn ensemble() -> Value {
    let mut p = arc_project();
    let mut resolve = p["characterArcs"][0].clone();
    resolve["id"] = json!("resolve");
    resolve["characterId"] = json!("b");
    resolve["initial"] = json!(1);
    resolve["points"][0]["value"] = json!(3);
    resolve["points"][1]["value"] = json!(-2);
    p["characterArcs"].as_array_mut().unwrap().push(resolve);
    p
}

fn sequence() -> Value {
    let mut req = create();
    req["turns"] = json!([
        {"step":1,"arcId":"trust","pointId":"last","useExpected":true},
        {"step":1,"arcId":"resolve","pointId":"last","useExpected":false},
        {"step":0,"arcId":"resolve","pointId":"first","useExpected":false}
    ]);
    req
}

#[test]
fn simultaneous_turns_preserve_independent_intent_and_retime_together() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":ensemble()})).unwrap();
    let case = db.call("storyTestSave", sequence()).unwrap();
    assert!(case.get("turn").is_none());
    assert_eq!(
        case["turns"],
        json!([
            {"step":0,"arcId":"resolve","pointId":"first","characterId":"b","arrival":1,"after":3},
            {"step":1,"arcId":"resolve","pointId":"last","characterId":"b","arrival":3,"after":-2},
            {"step":1,"arcId":"trust","pointId":"last","characterId":"a","arrival":4,"after":2}
        ])
    );
    let suite = export(&mut db, 1, &case);
    let report = run_story_tests(p.clone(), suite.clone()).unwrap();
    let result = &report["results"][0];
    assert_eq!(result["first"]["turn"], case["turns"][2]);
    assert_eq!(
        result["turns"],
        json!([
            {"arrival":1,"after":3},{"arrival":3,"after":-2,"sourceStep":0},{"arrival":-4,"after":2,"sourceStep":0}
        ])
    );
    let mut other = Store::open(":memory:").unwrap();
    other.call("save", json!({"project":ensemble()})).unwrap();
    let rows = preview(&mut other, &suite);
    let imported = other
        .call("storyTestImport", import_request(&suite, &rows, &[0]))
        .unwrap();
    assert_eq!(imported["tests"][0]["turns"], case["turns"]);
    assert_eq!(imported["run"]["results"][0]["turns"], result["turns"]);

    p["characterArcs"][1]["initial"] = json!(-1);
    p["characterArcs"][1]["points"][1]["value"] = json!(0);
    let draft = db.call("storyTestImpact", impact(&p)).unwrap();
    assert_eq!(draft[0]["draft"]["first"]["at"], 0);
    assert_eq!(draft[0]["draft"]["turns"][1]["after"], 0);
    assert_eq!(draft[0]["draft"]["turns"][2]["arrival"], -4);
    let mut p = db.call("save", json!({"project":p})).unwrap();
    let accepted = db.call("storyTestUpdate", edit(2, &case, true)).unwrap();
    assert_eq!(accepted["turns"][0]["arrival"], -1);
    assert_eq!(accepted["turns"][1]["after"], 0);
    assert_eq!(accepted["turns"][2]["arrival"], -4);
    detour(&mut p, 0, "extra", "goNext");
    db.call("save", json!({"project":p})).unwrap();
    let req = select(3, &accepted);
    let rows = db.call(PREVIEW_LINKS, req.clone()).unwrap();
    let fixed = db.call(APPLY_LINKS, approve(req, &rows)).unwrap();
    let turns = &fixed["tests"][0]["turns"];
    assert_eq!(turns[0]["step"], 0);
    assert_eq!(turns[1]["step"], 2);
    assert_eq!(turns[2]["step"], 2);
    assert_eq!(fixed["run"]["results"][0]["passed"], true);
}

#[test]
fn a_missing_check_does_not_shift_later_results_or_allow_partial_recapture() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":ensemble()})).unwrap();
    let case = db.call("storyTestSave", sequence()).unwrap();
    p["characterArcs"][1]["points"][1]["id"] = json!("replacement");
    let mut p = db.call("save", json!({"project":p})).unwrap();
    let run = db.call("storyTestRun", select(2, &case)).unwrap();
    let result = &run["results"][0];
    assert_eq!(result["first"]["code"], "arcTurn");
    assert_eq!(
        result["turns"],
        json!([{"arrival":1,"after":3},null,{"arrival":-4,"after":2,"sourceStep":0}])
    );
    assert!(db.call("storyTestUpdate", edit(2, &case, true)).is_err());
    p["scenes"][0]["choices"] = json!([]);
    db.call("save", json!({"project":p})).unwrap();
    let run = db.call("storyTestRun", select(3, &case)).unwrap();
    assert_eq!(
        run["results"][0]["turns"],
        json!([{"arrival":1,"after":3},null,null])
    );
    assert!(db.call("storyTestUpdate", edit(3, &case, true)).is_err());
    assert_eq!(db.call("storyTestList", head(3)).unwrap()[0], case);
}

#[test]
fn a_loop_can_check_each_visit_but_rejects_inconsistent_or_duplicate_targets() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = ensemble();
    p["scenes"][1]["choices"] =
        json!([{"id":"again","label":"Return","target":"start","condition":"","effect":""}]);
    let p = db.call("save", json!({"project":p})).unwrap();
    let mut req = sequence();
    let entry = req["turns"][2].clone();
    for values in [
        json!([]),
        json!([entry, entry]),
        Value::Array(vec![entry.clone(); 2049]),
    ] {
        req["turns"] = values;
        assert!(db.call("storyTestSave", req.clone()).is_err());
    }
    req["turns"] = json!([entry]);
    req["turn"] = checkpoint(true)["turn"].clone();
    assert!(db.call("storyTestSave", req.clone()).is_err());
    req.as_object_mut().unwrap().remove("turn");
    let single = db.call("storyTestSave", req.clone()).unwrap();
    assert_eq!(single["turn"]["arrival"], 1);
    assert!(single.get("turns").is_none());
    req["route"]["path"] = json!(["go", "again"]);
    req["turns"] = json!([entry, entry]);
    req["turns"][1]["step"] = json!(2);
    let case = db.call("storyTestSave", req).unwrap();
    let suite = export(&mut db, 1, &case);
    let result = run_story_tests(p.clone(), suite.clone()).unwrap();
    assert_eq!(result["results"][0]["passed"], true);
    assert_eq!(
        result["results"][0]["turns"][1],
        json!({"arrival":-2,"after":3,"sourceStep":1})
    );
    for (field, value) in [
        ("pointId", json!("other")),
        ("characterId", json!("a")),
        ("step", json!(0)),
        ("after", json!(1)),
    ] {
        let mut bad = suite.clone();
        bad["tests"][0]["baseline"]["turns"][1][field] = value;
        assert!(run_story_tests(p.clone(), bad).is_err(), "{field}");
    }
    let mut bad = suite.clone();
    bad["tests"][0]["baseline"]["turns"]
        .as_array_mut()
        .unwrap()
        .reverse();
    assert!(run_story_tests(p, bad).is_err());
}

#[test]
fn authored_and_observed_arrivals_remain_independent_across_edits_and_transfers() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project": arc_project()})).unwrap();
    let intent = db.call("storyTestSave", checkpoint(true)).unwrap();
    let actual = db.call("storyTestSave", checkpoint(false)).unwrap();
    let old = db.call("storyTestSave", create()).unwrap();
    assert!(old.get("turn").is_none());
    assert_eq!(
        intent["turn"],
        json!({"step":1,"arcId":"trust","pointId":"last","characterId":"a","arrival":4,"after":2})
    );
    assert_eq!(actual["turn"]["arrival"], -4);
    let req = json!({"id":"p","revision":1,"tests":[key(&intent),key(&actual),key(&old)]});
    let suite: Value = serde_json::from_str(
        db.call("storyTestExport", req.clone())
            .unwrap()
            .as_str()
            .unwrap(),
    )
    .unwrap();
    for private in ["Private motive", "Conductor", "Guarded hope", "Relief"] {
        assert!(!suite.to_string().contains(private));
    }
    let run = db.call("storyTestRun", req).unwrap();
    let result = &run["results"][0];
    assert_eq!(result["first"]["code"], "arcArrival");
    assert_eq!(result["first"]["turn"], intent["turn"]);
    assert_eq!(result["first"]["at"], 1);
    assert_eq!(result["first"]["expected"], "4");
    assert_eq!(result["first"]["actual"], "-4");
    assert_eq!(
        result["turn"],
        json!({"arrival":-4,"after":2,"sourceStep":0})
    );
    assert_eq!(run["results"][1]["passed"], true);
    assert_eq!(run["results"][2]["passed"], true);
    assert_eq!(run["results"][2].get("turn"), None);

    p["characterArcs"][0]["points"][1]["expected"] = json!(-4);
    p["characterArcs"][0]["points"][0]["value"] = json!(4);
    let impact = db.call("storyTestImpact", impact(&p)).unwrap();
    assert_eq!(impact[2]["draft"]["passed"], true);
    assert_eq!(impact[1]["draft"]["first"]["actual"], "4");
    assert_eq!(impact[0]["draft"]["passed"], true);
    let mut other = Store::open(":memory:").unwrap();
    p["revision"] = json!(0);
    let saved = other.call("save", json!({"project":p})).unwrap();
    let report = preview(&mut other, &suite);
    let imported = other
        .call(
            "storyTestImport",
            import_request(&suite, &report, &[0, 1, 2]),
        )
        .unwrap();
    let imported_case = |i: usize| {
        imported["tests"]
            .as_array()
            .unwrap()
            .iter()
            .find(|case| case["testId"] == imported["run"]["results"][i]["testId"])
            .unwrap()
    };
    assert_eq!(imported_case(0)["turn"], intent["turn"]);
    assert_eq!(imported_case(1)["turn"], actual["turn"]);
    assert!(imported_case(2).get("turn").is_none());
    assert_eq!(run_story_tests(saved, suite).unwrap()["failed"], 1);
    let item = imported_case(1);
    let renamed = other.call("storyTestUpdate", edit(1, item, false)).unwrap();
    assert_eq!(renamed["turn"], actual["turn"]);
    let accepted = other
        .call("storyTestUpdate", edit(1, &renamed, true))
        .unwrap();
    assert_eq!(accepted["turn"], intent["turn"]);
    assert_eq!(
        other.call("storyTestRun", select(1, &accepted)).unwrap()["results"][0]["passed"],
        true
    );
}

#[test]
fn a_turn_uses_the_selected_visit_including_entry_and_repeated_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = arc_project();
    p["scenes"][1]["choices"] =
        json!([{"id":"again","label":"Return","target":"start","condition":"","effect":""}]);
    let mut saved = db.call("save", json!({"project":p})).unwrap();
    let mut request = checkpoint(false);
    request["route"]["path"] = json!(["go", "again", "go"]);
    request["turn"]["pointId"] = json!("first");
    request["turn"]["step"] = json!(0);
    let initial = db.call("storyTestSave", request.clone()).unwrap();
    request["turn"]["step"] = json!(2);
    let second = db.call("storyTestSave", request).unwrap();
    assert_eq!(initial["turn"]["arrival"], 0);
    assert_eq!(second["turn"]["arrival"], 2);
    saved["characterArcs"][0]["points"][1]["value"] = json!(-5);
    db.call("save", json!({"project":saved})).unwrap();
    let first = db.call("storyTestRun", select(2, &initial)).unwrap();
    assert_eq!(first["results"][0]["passed"], true);
    assert_eq!(first["results"][0]["turn"], json!({"arrival":0,"after":-4}));
    let next = db.call("storyTestRun", select(2, &second)).unwrap();
    assert_eq!(next["results"][0]["first"]["at"], 2);
    assert_eq!(
        next["results"][0]["turn"],
        json!({"arrival":-5,"after":-4,"sourceStep":1})
    );
    assert_eq!(next["results"][0]["steps"], 3);
}

#[test]
fn a_checkpoint_requires_the_same_person_point_and_scene_even_on_recapture() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = db.call("save", json!({"project":arc_project()})).unwrap();
    let case = db.call("storyTestSave", checkpoint(false)).unwrap();
    let suite = export(&mut db, 1, &case);
    let mut p = saved.clone();
    p["characterArcs"][0]["points"][1]["value"] = json!(-1);
    let run = run_story_tests(p.clone(), suite.clone()).unwrap();
    assert_eq!(run["results"][0]["first"]["code"], "arcAfter");
    p["scenes"][0]["choices"][0]["effect"] = json!("different");
    let run = run_story_tests(p, suite.clone()).unwrap();
    assert_eq!(run["results"][0]["first"]["code"], "flag");
    assert_eq!(run["results"][0]["turn"]["after"], -1);
    for (i, (field, value)) in [
        ("/characterArcs/0/characterId", "b"),
        ("/characterArcs/0/points/1/id", "replacement"),
        ("/characterArcs/0/points/1/sceneId", ""),
    ]
    .into_iter()
    .enumerate()
    {
        let mut p = saved.clone();
        *p.pointer_mut(field).unwrap() = json!(value);
        p["revision"] = json!(i + 1);
        db.call("save", json!({"project":p})).unwrap();
        let rev = i as i64 + 2;
        let report = db.call("storyTestRun", select(rev, &case)).unwrap();
        assert_eq!(report["results"][0]["first"]["code"], "arcTurn");
        assert!(report["results"][0].get("turn").is_none());
        assert!(db.call("storyTestUpdate", edit(rev, &case, true)).is_err());
        assert_eq!(db.call("storyTestList", head(rev)).unwrap()[0], case);
    }
}

#[test]
fn checkpoints_reject_forged_levels_invalid_visits_and_malformed_suites() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = db.call("save", json!({"project":arc_project()})).unwrap();
    for (field, value) in [
        ("step", json!(2)),
        ("step", json!(0)),
        ("arcId", json!("unknown")),
        ("pointId", json!("first")),
        ("arrival", json!(3)),
        ("after", json!(4)),
        ("useExpected", Value::Null),
    ] {
        let mut req = checkpoint(false);
        req["turn"][field] = value;
        assert!(db.call("storyTestSave", req).is_err(), "{field}");
    }
    let mut req = checkpoint(true);
    req["turn"]["step"] = json!(0);
    req["turn"]["pointId"] = json!("first");
    assert!(db.call("storyTestSave", req).is_err());
    let case = db.call("storyTestSave", checkpoint(false)).unwrap();
    let suite = export(&mut db, 1, &case);
    for (field, value) in [
        ("step", json!(2)),
        ("arrival", json!(-6)),
        ("after", json!(6)),
        ("arcId", json!("")),
        ("pointId", json!("wrong type")),
        ("characterId", json!("!")),
    ] {
        let mut bad = suite.clone();
        bad["tests"][0]["baseline"]["turn"][field] = value;
        assert!(run_story_tests(saved.clone(), bad).is_err(), "{field}");
    }
}

#[test]
fn an_inserted_scene_retimes_the_checkpoint_without_accepting_a_changed_arrival() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":arc_project()})).unwrap();
    let case = db.call("storyTestSave", checkpoint(false)).unwrap();
    detour(&mut p, 0, "extra", "keep-going");
    p["characterArcs"][0]["points"].as_array_mut().unwrap().push(json!({"id":"added","sceneId":"extra","title":"A change","motivation":"","action":"","outcome":"","value":3}));
    let mut p = db.call("save", json!({"project":p})).unwrap();
    let bad = db.call(PREVIEW_LINKS, select(2, &case)).unwrap();
    assert!(bad[0]["stamp"].is_null());
    assert_eq!(bad[0]["result"]["first"]["code"], "arcArrival");
    assert_eq!(bad[0]["result"]["first"]["at"], 2);
    p["characterArcs"][0]["points"]
        .as_array_mut()
        .unwrap()
        .pop();
    db.call("save", json!({"project":p})).unwrap();
    let req = select(3, &case);
    let good = db.call(PREVIEW_LINKS, req.clone()).unwrap();
    let fixed = db.call(APPLY_LINKS, approve(req, &good)).unwrap();
    assert_eq!(fixed["tests"][0]["turn"]["step"], 2);
    assert_eq!(fixed["run"]["results"][0]["passed"], true);
}

#[test]
fn impact_replays_the_same_recordings_against_the_head_and_the_draft_without_writes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut draft = setup(&mut db);
    assert_eq!(
        db.call("storyTestImpact", impact(&draft)).unwrap(),
        json!([])
    );
    let take = db.call("storyTestSave", create()).unwrap();
    let mut visit = create();
    visit["name"] = json!("Observe the menu");
    visit["route"]["path"] = json!([]);
    db.call("storyTestSave", visit).unwrap();
    let mut custom = create();
    custom["name"] = json!("Already paid");
    custom["route"]["initial"] = json!(["paid"]);
    db.call("storyTestSave", custom).unwrap();
    let before = db.call("storyTestList", head(1)).unwrap();
    draft["scenes"][0]["choices"][0]["condition"] = json!("paid");
    let report = db.call("storyTestImpact", impact(&draft)).unwrap();
    assert_eq!(report.as_array().unwrap().len(), 3);
    for (row, case) in report
        .as_array()
        .unwrap()
        .iter()
        .zip(before.as_array().unwrap())
    {
        assert_eq!(row["testId"], case["testId"]);
        assert_eq!(row["original"]["passed"], true);
    }
    assert_eq!(report[0]["draft"]["passed"], true);
    assert_eq!(report[0]["draft"]["visits"], json!([0, 1]));
    assert_eq!(report[1]["draft"]["first"]["code"], "status");
    assert_eq!(report[2]["draft"]["first"]["code"], "locked");
    assert_eq!(report[2]["draft"]["visits"], json!([0]));
    assert_eq!(report[2]["testId"], take["testId"]);
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), before);
    let mut fix = db.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(fix["revision"], 1);
    let saved = db.call("save", json!({"project":draft})).unwrap();
    assert_eq!(
        db.call("storyTestImpact", impact(&draft))
            .unwrap_err()
            .code(),
        "conflict"
    );
    fix["revision"] = json!(2);
    let repaired = db.call("storyTestImpact", impact(&fix)).unwrap();
    assert_eq!(repaired[2]["original"], report[2]["draft"]);
    assert_eq!(repaired[2]["draft"], report[2]["original"]);
    assert_eq!(db.call("storyTestList", head(2)).unwrap(), before);
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
}

#[test]
fn impact_checks_ids_revisions_and_draft_graph_before_reading_tests() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = setup(&mut db);
    db.call("storyTestSave", create()).unwrap();
    let mut req = impact(&saved);
    req["draft"]["id"] = json!("elsewhere");
    assert_eq!(
        db.call("storyTestImpact", req.clone()).unwrap_err().code(),
        "conflict"
    );
    req["draft"]["id"] = json!("p");
    req["draft"]["revision"] = json!(2);
    assert_eq!(
        db.call("storyTestImpact", req).unwrap_err().code(),
        "conflict"
    );
    let mut req = impact(&saved);
    req["draft"]["scenes"][0]["choices"][0]["target"] = json!("unknown");
    assert!(db.call("storyTestImpact", req).is_err());
    let mut req = impact(&saved);
    req["tests"] = json!([]);
    assert!(db.call("storyTestImpact", req).is_err());
}

fn journal_project() -> Value {
    let mut p = project("p");
    p["objectives"] = json!([{"id":"train","title":"Catch the train","published":false,"notes":"Confidential notes","stages":[
        {"id":"arrive","title":"First step","notes":"","text":"Waiting at the platform","outcome":"active","mode":"all","requires":[],"trigger":{"kind":"scene","target":"start"}},
        {"id":"ticket","title":"Second step","notes":"","text":"Ticket ready","outcome":"active","mode":"any","requires":[],"trigger":{"kind":"scene","target":"start"}},
        {"id":"board","title":"Third step","notes":"","text":"On board","outcome":"completed","mode":"all","requires":["ticket","arrive"],"trigger":{"kind":"choice","target":"go"}}
    ]}]);
    p
}

#[test]
fn journal_assertions_record_behavior_without_editor_or_reader_text() {
    let mut db = Store::open(":memory:").unwrap();
    let mut saved = db
        .call("save", json!({"project":journal_project()}))
        .unwrap();
    let case = db.call("storyTestSave", create()).unwrap();
    let suite = export(&mut db, 1, &case);
    let events = &suite["tests"][0]["baseline"]["journal"];
    assert_eq!(
        events,
        &json!([
            {"objectiveId":"train","stageId":"arrive","step":0,"outcome":"active"},
            {"objectiveId":"train","stageId":"ticket","step":0,"outcome":"active"},
            {"objectiveId":"train","stageId":"board","step":1,"outcome":"completed"}
        ])
    );
    for excluded in [
        "First step",
        "Catch the train",
        "Confidential notes",
        "Waiting at the platform",
        "On board",
    ] {
        assert!(!suite.to_string().contains(excluded));
    }
    let run = |p: &Value| run_story_tests(p.clone(), suite.clone()).unwrap()["results"][0].clone();
    assert_eq!(run(&saved)["passed"], true);
    saved["objectives"][0]["stages"][2]["text"] = json!("Boarding now");
    saved["objectives"][0]["published"] = json!(true);
    assert_eq!(run(&saved)["passed"], true);
    let mut reordered = saved.clone();
    reordered["objectives"][0]["stages"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    assert_eq!(
        run(&reordered)["first"],
        json!({"at":0,"code":"journalOrder","objectiveId":"train","key":"arrive","expected":"arrive","actual":"ticket"})
    );
    let mut changed = saved.clone();
    changed["objectives"][0]["stages"][2]["outcome"] = json!("failed");
    let diff = json!({"at":1,"code":"journal","objectiveId":"train","key":"board","expected":"completed","actual":"failed"});
    assert_eq!(run(&changed)["first"], diff);
    db.call("save", json!({"project":changed})).unwrap();
    let online = db.call("storyTestRun", select(2, &case)).unwrap();
    assert_eq!(online["results"][0]["first"], diff);
    saved["objectives"][0]["stages"][2]
        .as_object_mut()
        .unwrap()
        .remove("trigger");
    assert_eq!(
        run(&saved)["first"],
        json!({"at":1,"code":"journal","objectiveId":"train","key":"board","expected":"completed","actual":"missing"})
    );
    saved["objectives"] = json!([]);
    assert_eq!(run(&saved)["first"]["key"], "arrive");

    for (field, value) in [
        ("outcome", json!("failed")),
        ("stageId", json!("ticket")),
        ("step", json!(1)),
        ("objectiveId", json!("board")),
        ("text", json!("unexpected")),
    ] {
        let mut malformed = suite.clone();
        malformed["tests"][0]["baseline"]["journal"][0][field] = value;
        assert_eq!(
            run_story_tests(saved.clone(), malformed)
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
}

#[test]
fn older_tests_keep_their_contract_but_captured_empty_journals_detect_new_progress() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let case = db.call("storyTestSave", create()).unwrap();
    let old = export(&mut db, 1, &case);
    assert!(old["tests"][0]["baseline"].get("journal").is_none());
    let p = journal_project();
    assert_eq!(run_story_tests(p.clone(), old).unwrap()["passed"], 1);

    let mut incomplete = p.clone();
    incomplete["objectives"][0]["stages"] = json!([]);
    let mut db = Store::open(":memory:").unwrap();
    db.call("save", json!({"project":incomplete})).unwrap();
    let case = db.call("storyTestSave", create()).unwrap();
    let tracked = export(&mut db, 1, &case);
    assert_eq!(tracked["tests"][0]["baseline"]["journal"], json!([]));
    let first = run_story_tests(p, tracked).unwrap()["results"][0]["first"].clone();
    assert_eq!(
        first,
        json!({"at":0,"code":"journal","objectiveId":"train","key":"arrive","expected":"missing","actual":"active"})
    );
}

#[test]
fn stage_suggestions_track_progress_on_identical_graph_states_and_exclude_closed_outcomes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = journal_project();
    p["scenes"][0]["choices"].as_array_mut().unwrap().push(json!({
        "id":"wait","label":"Stay for another minute","target":"start","condition":"","effect":""
    }));
    let stages = &mut p["objectives"][0]["stages"];
    stages[1]["trigger"] = json!({"kind":"choice","target":"wait"});
    stages.as_array_mut().unwrap().extend([
        json!({"id":"late","title":"Leave early","notes":"","text":"","mode":"all","requires":["ticket"],"trigger":{"kind":"scene","target":"finish"},"outcome":"failed"}),
        json!({"id":"pending","title":"Draft","notes":"","text":"","mode":"all","requires":[],"outcome":"active"})
    ]);
    let saved = db.call("save", json!({"project":p})).unwrap();
    for (target, route) in [
        ("arrive", json!([])),
        ("ticket", json!(["wait"])),
        ("board", json!(["wait", "go"])),
        ("late", json!(null)),
        ("pending", json!(null)),
    ] {
        let result = db
            .call(
                "storyTestSuggest",
                json!({"id":"p","revision":1,"stageId":target}),
            )
            .unwrap();
        assert_eq!(result, json!({"path":route,"complete":true}), "{target}");
        if !route.is_null() {
            let frame = db
                .call("play", json!({"project":saved,"path":route}))
                .unwrap();
            assert!(
                frame["journal"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|entry| entry["stageId"] == target)
            );
        }
    }
    for payload in [
        json!({"id":"p","revision":1,"stageId":"train"}),
        json!({"id":"p","revision":1,"sceneId":"start","stageId":"ticket"}),
        json!({"id":"p","revision":1,"choiceId":"go","stageId":"board"}),
    ] {
        assert_eq!(
            db.call("storyTestSuggest", payload).unwrap_err().code(),
            "invalid"
        );
    }
}

#[test]
fn shared_cases_survive_reopen_and_never_enter_script_history_or_workspace_exports() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("suite.db");
    let mut db = Store::open(&path).unwrap();
    let saved = setup(&mut db);
    db.call("save", json!({"project":project("q")})).unwrap();
    let history = db.call("history", head(1)).unwrap();
    let case = db.call("storyTestSave", create()).unwrap();
    assert_eq!(
        case,
        json!({
            "testId":case["testId"],"name":"Morning departure","version":1,"revision":1,"author":"Desktop",
            "notes":"Private reminder","route":create()["route"],"scenes":["start","finish"],"status":"ending"
        })
    );
    assert!(uuid::Uuid::parse_str(case["testId"].as_str().unwrap()).is_ok());
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([case]));
    let other = json!({"id":"q","revision":1});
    assert_eq!(db.call("storyTestList", other).unwrap(), json!([]));
    let mut cross = select(1, &case);
    cross["id"] = json!("q");
    assert_eq!(
        db.call("storyTestExport", cross).unwrap_err().code(),
        "conflict"
    );
    let mut extra = create();
    extra["route"]["start"] = json!("finish");
    extra["route"]["path"] = json!([]);
    let second = db.workspace_call(None, "storyTestSave", extra).unwrap();
    assert_ne!(case["testId"], second["testId"]);
    assert_eq!(second["author"], "Shared workspace");
    let report = db
        .call(
            "storyTestRun",
            json!({"id":"p","revision":1,"tests":[key(&second),key(&case)]}),
        )
        .unwrap();
    assert_eq!(report["results"][0]["testId"], second["testId"]);
    assert_eq!(report["results"][1]["testId"], case["testId"]);
    assert_eq!(report["results"][0]["steps"], 0);
    assert_eq!(report["results"][1]["passed"], true);
    assert_eq!(report["coverage"]["taken"], json!(["go"]));
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
    assert_eq!(db.call("history", head(1)).unwrap(), history);
    let editable = db
        .call("export", json!({"project":saved,"format":"json"}))
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(editable.as_str().unwrap()).unwrap(),
        saved
    );
    let suite = export(&mut db, 1, &case);
    assert_eq!(suite["format"], "plotema-tests-1");
    assert_eq!(suite["projectId"], "p");
    assert_eq!(suite["revision"], 1);
    assert_eq!(suite["tests"].as_array().unwrap().len(), 1);
    let bytes = suite.to_string();
    for excluded in [
        "Private reminder",
        "Desktop",
        "Staff notes",
        "A whistle blows.",
        "Board the train",
        "Platform",
        "\"author\"",
        "\"notes\"",
        "\"version\"",
    ] {
        assert!(
            !bytes.contains(excluded),
            "Unexpected export field {excluded}"
        );
    }
}

#[test]
fn recapture_keeps_the_route_and_updates_attribution_only_when_explicit() {
    let mut db = Store::open(":memory:").unwrap();
    let mut saved = setup(&mut db);
    let writer = &users()[2];
    let case = db
        .workspace_call(Some(writer), "storyTestSave", create())
        .unwrap();
    assert_eq!(case["author"], writer.display_name);
    let old_suite = export(&mut db, 1, &case);
    assert!(!old_suite.to_string().contains(&writer.display_name));
    saved["scenes"][0]["choices"][0]["effect"] = json!("aboard");
    db.call("save", json!({"project":saved})).unwrap();
    let changed = db.call("storyTestUpdate", edit(2, &case, false)).unwrap();
    assert_eq!(changed["author"], writer.display_name);
    assert_eq!(changed["name"], "New name");
    assert_eq!(changed["revision"], 1);
    assert_eq!(changed["version"], 2);
    let result = db.call("storyTestRun", select(2, &changed)).unwrap();
    assert_eq!(result["results"][0]["passed"], false);
    assert_eq!(result["results"][0]["first"]["code"], "flag");
    assert_eq!(
        export(&mut db, 2, &changed)["tests"][0]["baseline"],
        old_suite["tests"][0]["baseline"]
    );
    let mut altered = edit(2, &changed, true);
    altered["route"] = json!({"start":"finish","path":[],"initial":[],"initialValues":{}});
    assert_eq!(
        db.call("storyTestUpdate", altered).unwrap_err().code(),
        "invalid"
    );
    let updated = db
        .workspace_call(None, "storyTestUpdate", edit(2, &changed, true))
        .unwrap();
    assert_eq!(updated["route"], case["route"]);
    assert_eq!(updated["revision"], 2);
    assert_eq!(updated["version"], 3);
    assert_eq!(updated["author"], "Shared workspace");
    assert_eq!(
        db.call("storyTestRun", select(2, &updated)).unwrap()["results"][0]["passed"],
        true
    );
}

#[test]
fn obsolete_routes_are_reported_and_failed_recapture_rolls_back() {
    let mut db = Store::open(":memory:").unwrap();
    let mut saved = setup(&mut db);
    let case = db.call("storyTestSave", create()).unwrap();
    let recommendation = db
        .call(
            "storyTestSuggest",
            json!({"id":"p","revision":1,"sceneId":"finish"}),
        )
        .unwrap();
    assert_eq!(recommendation["path"], json!(["go"]));
    assert_eq!(recommendation["complete"], true);
    let link = db
        .call(
            "storyTestSuggest",
            json!({"id":"p","revision":1,"sceneId":"start","choiceId":"go"}),
        )
        .unwrap();
    assert_eq!(link["path"], json!(["go"]));
    saved["scenes"][0]["choices"][0]["condition"] = json!("closed");
    let locked = db.call("save", json!({"project":saved})).unwrap();
    for (action, request) in operations(&case) {
        assert_eq!(
            db.call(action, request).unwrap_err().code(),
            "conflict",
            "{action}"
        );
    }
    let report = db.call("storyTestRun", select(2, &case)).unwrap();
    assert_eq!(report["results"][0]["status"], "blocked");
    assert_eq!(report["results"][0]["first"]["code"], "locked");
    assert_eq!(report["coverage"]["denied"], json!(["go"]));
    assert_eq!(
        db.call("storyTestUpdate", edit(2, &case, true))
            .unwrap_err()
            .code(),
        "invalid"
    );
    assert_eq!(db.call("storyTestList", head(2)).unwrap(), json!([case]));
    let mut removed = locked;
    removed["scenes"][0]["choices"] = json!([]);
    db.call("save", json!({"project":removed})).unwrap();
    let broken = db.call("storyTestRun", select(3, &case)).unwrap();
    assert_eq!(broken["results"][0]["first"]["code"], "choice");
    assert_eq!(broken["results"][0]["first"]["actual"], "missing");
    assert_eq!(broken["results"][0]["status"], "ending");
    assert_eq!(
        db.call("storyTestDelete", remove(3, &case)).unwrap(),
        Value::Null
    );
    for (action, request) in [
        ("storyTestUpdate", edit(3, &case, false)),
        ("storyTestExport", select(3, &case)),
        ("storyTestRun", select(3, &case)),
        ("storyTestDelete", remove(3, &case)),
    ] {
        assert_eq!(db.call(action, request).unwrap_err().code(), "conflict")
    }
}

const PREVIEW_LINKS: &str = "storyTestReconnectPreview";
const APPLY_LINKS: &str = "storyTestReconnect";

fn split_after(project: &mut Value, index: usize, target: &str, bridge: &str) {
    let source = &mut project["scenes"][index];
    let choices = source["choices"].take();
    source["choices"] =
        json!([{"id":bridge,"target":target,"label":"","condition":"","effect":""}]);
    project["scenes"].as_array_mut().unwrap().push(json!({
        "id":target,"title":"Continuation","heading":"","synopsis":"","notes":"",
        "status":"draft","blocks":[],"choices":choices
    }));
}

fn approve(mut request: Value, rows: &Value) -> Value {
    request["approvals"] = Value::Array(
        rows.as_array()
            .unwrap()
            .iter()
            .map(|r| r["stamp"].clone())
            .collect(),
    );
    request
}

fn detour(project: &mut Value, index: usize, scene: &str, via: &str) {
    let source = &mut project["scenes"][0]["choices"][index];
    let target = source["target"].take();
    source["target"] = json!(scene);
    project["scenes"].as_array_mut().unwrap().push(json!({
        "id":scene,"title":"Cutaway","heading":"","synopsis":"","notes":"",
        "status":"draft","blocks":[],"choices":[{"id":via,"label":"","condition":"","effect":"","target":target}]
    }));
}

fn two_triggers() -> Value {
    let mut p = journal_project();
    p["objectives"][0]["stages"][2]["outcome"] = json!("active");
    p["objectives"][0]["stages"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"land","title":"Arrival","text":"Home","notes":"","mode":"all",
            "trigger":{"kind":"scene","target":"finish"},"requires":["board"],"outcome":"completed"
        }));
    p
}

#[test]
fn inserted_scenes_keep_choice_effects_and_destination_progress_at_separate_steps() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":two_triggers()})).unwrap();
    let case = db.call("storyTestSave", create()).unwrap();
    detour(&mut p, 0, "car", "arrive-home");
    detour(&mut p, 0, "gate", "pass");
    split_after(&mut p, 1, "lobby", "enter");
    let p = db.call("save", json!({"project":p})).unwrap();
    let request = select(2, &case);
    let old = export(&mut db, 2, &case);
    let plan = db.call(PREVIEW_LINKS, request.clone()).unwrap();
    assert_eq!(
        plan[0]["links"],
        json!([
            {"at":1,"before":"gate","link":"pass"},
            {"at":1,"before":"car","link":"arrive-home"},
            {"at":1,"link":"enter"}
        ])
    );
    assert_eq!(plan[0]["result"]["passed"], true);
    assert_eq!(export(&mut db, 2, &case), old);
    let ok = db.call(APPLY_LINKS, approve(request, &plan)).unwrap();
    let suite = export(&mut db, 2, &ok["tests"][0]);
    let b = &suite["tests"][0]["baseline"];
    assert_eq!(
        b["route"]["path"],
        json!(["go", "pass", "arrive-home", "enter"])
    );
    assert_eq!(b["frames"][1]["flag"], "ticket");
    assert!(b["frames"][3]["flag"].is_null());
    assert_eq!(b["journal"][2]["step"], 1);
    assert_eq!(b["journal"][3]["step"], 3);
    assert_eq!(
        run_story_tests(p, suite).unwrap()["results"][0]["passed"],
        true
    );
}

#[test]
fn inserted_scenes_preserve_loops_and_check_original_variable_deltas() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("p");
    p["variables"] = json!([{"id":"n","name":"Trust","description":"","kind":"number","initial":0,"min":0,"max":5}]);
    p["scenes"][0]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"wait","target":"start","label":"Stay","condition":"","effect":"",
            "logic":{"mode":"all","tests":[],"effects":[{"variable":"n","op":"add","value":1}]}
        }));
    let mut p = db.call("save", json!({"project":p})).unwrap();
    let mut req = create();
    req["route"]["path"] = json!(["wait", "wait", "go"]);
    let case = db.call("storyTestSave", req).unwrap();
    detour(&mut p, 1, "look", "return");
    let mut p = db.call("save", json!({"project":p})).unwrap();
    let plan = db.call(PREVIEW_LINKS, select(2, &case)).unwrap();
    assert_eq!(
        plan[0]["links"],
        json!([
            {"at":1,"before":"look","link":"return"},
            {"at":2,"before":"look","link":"return"}
        ])
    );
    assert!(plan[0]["stamp"].is_string());
    p["scenes"][0]["choices"][1]["logic"]["effects"][0]["value"] = json!(2);
    db.call("save", json!({"project":p})).unwrap();
    let mismatch = db.call(PREVIEW_LINKS, select(3, &case)).unwrap();
    assert!(mismatch[0]["stamp"].is_null());
    assert_eq!(mismatch[0]["result"]["first"]["at"], 1);
}

#[test]
fn intermediate_scenes_cannot_hide_a_changed_trigger_or_an_interactive_branch() {
    for change in [
        "choice",
        "scene",
        "moved",
        "conditional",
        "loop",
        "labeled",
        "branch",
        "flag",
        "lost",
        "new",
    ] {
        let mut db = Store::open(":memory:").unwrap();
        let mut p = db.call("save", json!({"project":two_triggers()})).unwrap();
        let case = db.call("storyTestSave", create()).unwrap();
        detour(&mut p, 0, "hall", "through");
        let s = &mut p["scenes"][2]["choices"];
        match change {
            "conditional" => s[0]["condition"] = json!("ticket"),
            "loop" => s[0]["target"] = json!("hall"),
            "lost" => s[0]["target"] = json!("start"),
            "labeled" => s[0]["label"] = json!("Go inside"),
            "branch" => s.as_array_mut().unwrap().push(
                json!({"id":"alt","target":"start","label":"Go back","condition":"","effect":""}),
            ),
            "choice" => {
                p["objectives"][0]["stages"][2]["trigger"] =
                    json!({"kind":"scene","target":"finish"})
            }
            "scene" => {
                p["objectives"][0]["stages"][3]["trigger"] = json!({"kind":"choice","target":"go"})
            }
            "moved" => {
                p["objectives"][0]["stages"][2]["trigger"] = json!({"kind":"scene","target":"hall"})
            }
            "flag" => p["scenes"][0]["choices"][0]["effect"] = json!("new"),
            "new" => p["objectives"][0]["stages"][0]["trigger"]["target"] = json!("hall"),
            _ => unreachable!(),
        }
        db.call("save", json!({"project":p})).unwrap();
        let req = select(2, &case);
        let plan = db.call(PREVIEW_LINKS, req.clone()).unwrap();
        assert_eq!(plan[0]["result"]["passed"], false, "{change} {plan}");
        assert!(plan[0]["stamp"].is_null(), "{change} {plan}");
        assert_eq!(db.call("storyTestList", head(2)).unwrap(), json!([case]));
    }
}

#[test]
fn reconnect_repeated_visits_and_endings_without_recapturing_script_state() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = journal_project();
    p["variables"] = json!([{"id":"n","name":"Trust","description":"","kind":"number","initial":0,"min":0,"max":5}]);
    p["scenes"][0]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"wait","target":"start","label":"Stay","condition":"","effect":"",
            "logic":{"mode":"all","tests":[],"effects":[{"variable":"n","op":"add","value":1}]}
        }));
    let mut p = db.call("save", json!({"project":p})).unwrap();
    let mut req = create();
    req["route"] =
        json!({"start":"start","initial":["rain"],"initialValues":{"n":2},"path":["wait","go"]});
    let case = db.call("storyTestSave", req).unwrap();
    split_after(&mut p, 0, "stairs", "up");
    split_after(&mut p, 2, "platform", "forward");
    split_after(&mut p, 1, "exit", "leave");
    let p = db.call("save", json!({"project":p})).unwrap();
    let req = select(2, &case);
    let old = export(&mut db, 2, &case);
    let preview = db.call(PREVIEW_LINKS, req.clone()).unwrap();
    assert_eq!(
        preview[0]["links"],
        json!([
            {"at":0,"link":"up"},{"at":0,"link":"forward"},
            {"at":1,"link":"up"},{"at":1,"link":"forward"},{"at":2,"link":"leave"}
        ])
    );
    assert_eq!(preview[0]["result"]["passed"], true);
    assert_eq!(export(&mut db, 2, &case), old);
    assert!(!preview.to_string().contains("Private reminder"));
    let apply = approve(req, &preview);
    let receipt = db.call(APPLY_LINKS, apply.clone()).unwrap();
    let new = &receipt["tests"][0];
    assert_eq!(new["testId"], case["testId"]);
    assert_eq!(new["notes"], case["notes"]);
    assert_eq!(new["version"], 2);
    assert_eq!(new["revision"], 2);
    assert_eq!(new["route"]["start"], "start");
    assert_eq!(new["route"]["initial"], json!(["rain"]));
    assert_eq!(new["route"]["initialValues"], json!({"n":2}));
    assert_eq!(
        new["route"]["path"],
        json!(["up", "forward", "wait", "up", "forward", "go", "leave"])
    );
    assert_eq!(
        new["scenes"],
        json!([
            "start", "stairs", "platform", "start", "stairs", "platform", "finish", "exit"
        ])
    );
    let suite = export(&mut db, 2, new);
    let base = &suite["tests"][0]["baseline"];
    assert_eq!(base["frames"][3]["values"]["n"], 3);
    assert_eq!(base["frames"][6]["flag"], "ticket");
    assert_eq!(base["journal"][2]["step"], 6);
    assert_eq!(base["journal"][0]["step"], 0);
    assert_eq!(
        run_story_tests(p.clone(), suite).unwrap()["results"][0]["passed"],
        true
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
    assert_eq!(db.call(APPLY_LINKS, apply).unwrap_err().code(), "conflict");
    let unchanged = db.call(PREVIEW_LINKS, select(2, new)).unwrap();
    assert_eq!(unchanged[0]["links"], json!([]));
    assert!(unchanged[0]["stamp"].is_null());
}

#[test]
fn reconnection_never_accepts_new_behavior_or_skips_a_real_decision() {
    for kind in [
        "label",
        "condition",
        "once",
        "effect",
        "extra",
        "cycle",
        "menu",
        "locked",
        "target",
        "flag",
        "journal",
        "newGoal",
    ] {
        let mut db = Store::open(":memory:").unwrap();
        let p = if kind == "newGoal" {
            project("p")
        } else {
            journal_project()
        };
        let mut p = db.call("save", json!({"project":p})).unwrap();
        let t = db.call("storyTestSave", create()).unwrap();
        split_after(&mut p, 0, "more", "next");
        let s = &mut p["scenes"];
        match kind {
            "label"=>s[0]["choices"][0]["label"]=json!("Continue"),
            "condition"=>s[0]["choices"][0]["condition"]=json!("!rain"),
            "once"=>s[0]["choices"][0]["once"]=json!(true),
            "effect"=>s[0]["choices"][0]["effect"]=json!("!rain"),
            "extra"|"menu"=>s[if kind=="extra"{0}else{2}]["choices"].as_array_mut().unwrap().push(json!({"id":"alt","target":"finish","label":"Fly","effect":"","condition":"rain"})),
            "cycle"=>s[0]["choices"][0]["target"]=json!("start"),
            "locked"=>s[2]["choices"][0]["condition"]=json!("rain"),
            "target"=>s[2]["choices"][0]["target"]=json!("start"),
            "flag"=>s[2]["choices"][0]["effect"]=json!("rain"),
            "journal"=>p["objectives"][0]["stages"][2]["outcome"]=json!("failed"),
            "newGoal"=>p["objectives"]=journal_project()["objectives"].clone(),
            _=>unreachable!()
        }
        db.call("save", json!({"project":p})).unwrap();
        let req = select(2, &t);
        let rows = db.call(PREVIEW_LINKS, req.clone()).unwrap();
        assert!(rows[0]["stamp"].is_null(), "{kind} {rows}");
        assert_eq!(rows[0]["result"]["passed"], false, "{kind}");
        let mut bad = req;
        bad["approvals"] = json!(["no"]);
        assert!(db.call(APPLY_LINKS, bad).is_err());
        assert_eq!(db.call("storyTestList", head(2)).unwrap(), json!([t]));
    }
}

#[test]
fn reconnect_is_selective_and_atomic_across_tests_and_concurrent_writers() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = setup(&mut db);
    let first = db.call("storyTestSave", create()).unwrap();
    let mut partial = create();
    partial["name"] = json!("Before boarding");
    partial["route"]["path"] = json!([]);
    let second = db.call("storyTestSave", partial).unwrap();
    split_after(&mut p, 0, "new", "next");
    let mut p = db.call("save", json!({"project":p})).unwrap();
    let req = json!({"id":"p","revision":2,"tests":[key(&first),key(&second)]});
    let old = db.call("storyTestList", head(2)).unwrap();
    let rows = db.call(PREVIEW_LINKS, req.clone()).unwrap();
    assert!(
        rows.as_array()
            .unwrap()
            .iter()
            .all(|r| r["stamp"].is_string())
    );
    let both = approve(req.clone(), &rows);
    let mut wrong = both.clone();
    wrong["approvals"][1] = json!("changed");
    for invalid in [
        wrong,
        req.clone(),
        json!({"id":"p","revision":2,"tests":[key(&first),key(&first)],"approvals":["x","x"]}),
    ] {
        assert!(db.call(APPLY_LINKS, invalid).is_err());
        assert_eq!(db.call("storyTestList", head(2)).unwrap(), old);
    }
    db.call("storyTestUpdate", edit(2, &second, false)).unwrap();
    assert_eq!(db.call(APPLY_LINKS, both).unwrap_err().code(), "conflict");
    let only = approve(select(2, &first), &json!([rows[0]]));
    let done = db.call(APPLY_LINKS, only).unwrap();
    assert_eq!(done["tests"].as_array().unwrap().len(), 1);
    let list = db.call("storyTestList", head(2)).unwrap();
    assert_eq!(list[0]["route"]["path"], json!([]));
    let stale = select(2, &list[0]);
    let preview = db.call(PREVIEW_LINKS, stale.clone()).unwrap();
    p["title"] = json!("Next");
    db.call("save", json!({"project":p})).unwrap();
    assert_eq!(
        db.call(APPLY_LINKS, approve(stale, &preview))
            .unwrap_err()
            .code(),
        "conflict"
    );
}

#[test]
fn reconnect_multiple_cases_together_and_check_the_updated_export_after_reopening() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("suite.db");
    let mut db = Store::open(&path).unwrap();
    let mut p = setup(&mut db);
    let cases: Vec<_> = (0..40)
        .map(|i| {
            let mut req = create();
            req["name"] = json!(format!("Train {i}"));
            req["route"]["initial"] = json!([format!("traveler{i}")]);
            db.call("storyTestSave", req).unwrap()
        })
        .collect();
    split_after(&mut p, 0, "further", "forward");
    let p = db.call("save", json!({"project":p})).unwrap();
    let mut req = head(2);
    req["tests"] = Value::Array(cases.iter().map(key).collect());
    let rows = db.call(PREVIEW_LINKS, req.clone()).unwrap();
    let result = db.call(APPLY_LINKS, approve(req, &rows)).unwrap();
    assert_eq!(result["run"]["coverage"]["taken"], json!(["forward", "go"]));
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let tests = db.call("storyTestList", head(2)).unwrap();
    let tests = tests.as_array().unwrap();
    assert_eq!(tests.len(), 40);
    assert!(
        tests
            .iter()
            .all(|t| t["version"] == 2 && t["route"]["path"] == json!(["forward", "go"]))
    );
    let suite = db
        .call(
            "storyTestExport",
            json!({"id":"p","revision":2,
        "tests":tests.iter().map(key).collect::<Vec<_>>()}),
        )
        .unwrap();
    let report =
        run_story_tests(p, serde_json::from_str(suite.as_str().unwrap()).unwrap()).unwrap();
    assert_eq!(report["results"].as_array().unwrap().len(), 40);
    assert!(
        report["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["passed"] == true)
    );
}

fn users() -> [Account; 5] {
    [
        ("manager", Role::Admin),
        ("lead", Role::Editor),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
        ("guest", Role::Editor),
    ]
    .map(|(username, role)| Account {
        role,
        username: username.into(),
        display_name: format!("Script {username}"),
    })
}
fn operations(case: &Value) -> [(&'static str, Value); 15] {
    [
        ("storyTestList", head(1)),
        (
            "storyTestCapturePreview",
            json!({"id":"p","revision":1,"route":create()["route"]}),
        ),
        ("storyTestImpact", head(1)),
        (
            "storyTestPlan",
            json!({"id":"p","revision":1,"focus":"choices"}),
        ),
        ("storyTestPlanSave", head(1)),
        ("storyTestSave", create()),
        ("storyTestRun", select(1, case)),
        ("storyTestExport", select(1, case)),
        ("storyTestImportPreview", head(1)),
        ("storyTestImport", head(1)),
        ("storyTestReconnectPreview", select(1, case)),
        ("storyTestReconnect", select(1, case)),
        ("storyTestUpdate", edit(1, case, true)),
        ("storyTestDelete", remove(1, case)),
        (
            "storyTestSuggest",
            json!({"id":"p","revision":1,"sceneId":"finish"}),
        ),
    ]
}

#[test]
fn project_access_is_rechecked_after_revocation_and_archive_even_on_an_open_connection() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("access.db");
    let mut db = Store::open(&path).unwrap();
    let mut other = Store::open(&path).unwrap();
    let people = users();
    db.enable_project_access().unwrap();
    db.managed_call(&people[1], &people, "save", json!({"project":project("p")}))
        .unwrap();
    let acl = json!({"id":"p","version":1,"owner":"lead","members":[{"username":"writer","access":"editor"},{"username":"reader","access":"reviewer"},{"username":"guest","access":"reviewer"}]});
    db.managed_call(&people[1], &people, "updateProjectAccess", acl)
        .unwrap();
    let case = other
        .managed_call(&people[2], &people, "storyTestSave", create())
        .unwrap();
    assert_eq!(case["author"], people[2].display_name);
    for actor in &people[0..3] {
        assert_eq!(
            db.managed_call(actor, &people, "storyTestList", head(1))
                .unwrap(),
            json!([case])
        );
    }
    for actor in &people[3..5] {
        for (action, payload) in operations(&case) {
            assert_eq!(
                other
                    .managed_call(actor, &people, action, payload)
                    .unwrap_err()
                    .code(),
                "forbidden",
                "{action}"
            );
        }
    }
    db.managed_call(
        &people[1],
        &people,
        "updateProjectAccess",
        json!({"id":"p","version":2,"owner":"lead","members":[]}),
    )
    .unwrap();
    for (action, payload) in operations(&case) {
        assert_eq!(
            other
                .managed_call(&people[2], &people, action, payload.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        assert_eq!(other.call(action, payload).unwrap_err().code(), "forbidden");
    }
    db.managed_call(&people[1], &people, "archive", head(1))
        .unwrap();
    for (action, mut payload) in operations(&case) {
        payload["revision"] = json!(2);
        for actor in &people[0..2] {
            assert_eq!(
                other
                    .managed_call(actor, &people, action, payload.clone())
                    .unwrap_err()
                    .code(),
                "forbidden",
                "{action}"
            );
        }
    }
    db.managed_call(&people[1], &people, "unarchive", head(2))
        .unwrap();
    other
        .managed_call(&people[0], &people, "storyTestDelete", remove(3, &case))
        .unwrap();
    assert_eq!(
        db.managed_call(&people[1], &people, "storyTestList", head(3))
            .unwrap(),
        json!([])
    );
}

#[test]
fn legacy_reviewers_and_archived_projects_have_no_story_test_access() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let case = db.call("storyTestSave", create()).unwrap();
    let reader = &users()[3];
    for (action, payload) in operations(&case) {
        assert_eq!(
            db.workspace_call(Some(reader), action, payload)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.call("archive", head(1)).unwrap();
    for (action, mut request) in operations(&case) {
        request["revision"] = json!(2);
        assert_eq!(
            db.call(action, request).unwrap_err().code(),
            "not_found",
            "{action}"
        );
    }
    db.call("unarchive", head(2)).unwrap();
    assert_eq!(db.call("storyTestList", head(3)).unwrap(), json!([case]));
}

#[test]
fn concurrent_edits_use_one_transaction_and_reject_a_stale_selector() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("two-writers.db");
    let mut db = Store::open(&path).unwrap();
    setup(&mut db);
    let case = db.call("storyTestSave", create()).unwrap();
    let barrier = Arc::new(Barrier::new(2));
    let handles = ["Signal", "Ticket"].map(|name| {
        let mut writer = Store::open(&path).unwrap();
        let gate = Arc::clone(&barrier);
        let mut patch = edit(1, &case, false);
        patch["name"] = json!(name);
        std::thread::spawn(move || {
            gate.wait();
            writer.call("storyTestUpdate", patch).map_err(|e| e.code())
        })
    });
    let changes = handles.map(|thread| thread.join().unwrap());
    assert_eq!(changes.iter().filter(|v| v.is_ok()).count(), 1);
    assert_eq!(
        changes
            .iter()
            .filter_map(|v| v.as_ref().err())
            .copied()
            .collect::<Vec<_>>(),
        ["conflict"]
    );
    let accepted = changes.into_iter().find_map(|v| v.ok()).unwrap();
    assert_eq!(accepted["version"], 2);
    assert_eq!(
        db.call("storyTestList", head(1)).unwrap(),
        json!([accepted])
    );
    for (action, request) in [
        ("storyTestRun", select(1, &case)),
        ("storyTestDelete", remove(1, &case)),
        ("storyTestExport", select(1, &case)),
    ] {
        assert_eq!(db.call(action, request).unwrap_err().code(), "conflict");
    }
    assert_eq!(
        db.call("storyTestRun", select(1, &accepted)).unwrap()["results"][0]["passed"],
        true
    );
}

#[test]
fn names_and_notes_count_unicode_scalars_and_save_rejects_spoofing() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let mut input = create();
    input["name"] = json!("🌊".repeat(120));
    input["notes"] = json!("波".repeat(2000));
    let case = db.call("storyTestSave", input.clone()).unwrap();
    assert_eq!(case["notes"], input["notes"]);
    assert_eq!(case["name"], input["name"]);
    for (field, bad) in [
        ("name", json!("🌊".repeat(121))),
        ("name", json!("  ")),
        ("name", json!("Two\nlines")),
        ("notes", json!("🌊".repeat(2001))),
        ("notes", json!("abc\u{0}def")),
        ("author", json!("Spoof")),
        ("version", json!(0)),
        ("testId", json!("set")),
        ("baseline", json!({})),
        ("revision", json!(0)),
        ("project", project("other")),
        ("route", json!(["", [], {}, ["go"]])),
    ] {
        let mut attempt = create();
        attempt[field] = bad;
        assert_eq!(
            db.call("storyTestSave", attempt).unwrap_err().code(),
            "invalid",
            "{field}"
        );
    }
    for (field, bad) in [
        ("start", json!("unknown")),
        ("initial", json!(["flag", "flag"])),
        ("initialValues", json!({"missing":1})),
        ("path", json!(["removed"])),
        ("path", json!(vec!["go"; 10001])),
    ] {
        let mut attempt = create();
        attempt["route"][field] = bad;
        assert_eq!(
            db.call("storyTestSave", attempt).unwrap_err().code(),
            "invalid"
        );
    }
    for invalid in [
        json!([]),
        json!([key(&case), key(&case)]),
        json!([[case["testId"], 1]]),
        json!([{"version":0,"testId":case["testId"]}]),
        json!([{"testId":"bad id","version":1}]),
    ] {
        let request = json!({"id":"p","revision":1,"tests":invalid});
        for action in ["storyTestRun", "storyTestExport"] {
            assert_eq!(
                db.call(action, request.clone()).unwrap_err().code(),
                "invalid"
            );
        }
    }
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([case]));
}

#[test]
fn project_capacity_excludes_an_edited_case_and_deletion_releases_its_slot() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let mut keys = Vec::new();
    for _ in 0..128 {
        keys.push(db.call("storyTestSave", create()).unwrap())
    }
    assert_eq!(
        db.call("storyTestSave", create()).unwrap_err().code(),
        "invalid"
    );
    let changed = db.call("storyTestUpdate", edit(1, &keys[0], true)).unwrap();
    assert_eq!(changed["version"], 2);
    db.call("storyTestDelete", remove(1, &keys[1])).unwrap();
    let fresh = db.call("storyTestSave", create()).unwrap();
    assert_ne!(fresh["testId"], keys[1]["testId"]);
    assert_eq!(
        db.call("storyTestList", head(1))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        128
    );
}

#[test]
fn offline_suite_rejects_ambiguous_cases_impossible_frames_and_other_projects() {
    let mut db = Store::open(":memory:").unwrap();
    let saved = setup(&mut db);
    let case = db.call("storyTestSave", create()).unwrap();
    let suite = export(&mut db, 1, &case);
    let entry = &suite["tests"][0];
    for (path, bad) in [
        ("/format", json!("plotema-tests-99")),
        ("/projectId", json!("another")),
        ("/revision", json!(0)),
        ("/tests", json!([])),
        ("/tests", json!([entry, entry])),
        ("/tests/0/name", json!("")),
        ("/tests/0/revision", json!(2)),
        ("/tests/0/testId", json!("unsafe/id")),
        ("/tests/0/baseline/frames/0/menu", json!(900)),
        ("/tests/0/baseline/route/path", json!([])),
        ("/tests/0/baseline/menus/0/blocked", json!(["go"])),
        ("/tests/0/baseline/route", json!(["", [], {}, ["go"]])),
    ] {
        let mut damaged = suite.clone();
        *damaged.pointer_mut(path).unwrap() = bad;
        assert_eq!(
            run_story_tests(saved.clone(), damaged).unwrap_err().code(),
            "invalid",
            "{path}"
        );
    }
    let mut polluted = suite.clone();
    polluted["tests"][0]["notes"] = json!("Must not be accepted");
    assert_eq!(
        run_story_tests(saved.clone(), polluted).unwrap_err().code(),
        "invalid"
    );
    let mut edited = saved;
    edited["scenes"][0]["blocks"][0]["text"] = json!("A different description");
    edited["scenes"][0]["choices"][0]["label"] = json!("Another label");
    assert_eq!(run_story_tests(edited, suite).unwrap()["passed"], 1);
}

fn cli() -> Command {
    Command::new(env!("CARGO_BIN_EXE_plotema-test"))
}
fn report(out: Output, code: i32) -> Value {
    assert_eq!(
        out.status.code(),
        Some(code),
        "{}",
        String::from_utf8_lossy(&out.stderr)
    );
    assert!(out.stderr.is_empty());
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn test_cli_replays_editable_portable_and_stdin_snapshots_and_distinguishes_invalid_input() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("story.json");
    let tests = dir.path().join("tests.json");
    let bundle = dir.path().join("story.plotema");
    let mut db = Store::open(":memory:").unwrap();
    let mut saved = setup(&mut db);
    let case = db.call("storyTestSave", create()).unwrap();
    let suite = export(&mut db, 1, &case);
    let expected = run_story_tests(saved.clone(), suite.clone()).unwrap();
    assert_eq!(
        expected["coverageTotals"],
        json!({"scenes":2,"choices":1,"visited":2,"taken":1,"allowed":1,"denied":0})
    );
    assert_eq!(expected["results"][0]["name"], case["name"]);
    assert_eq!(expected["results"][0]["testId"], case["testId"]);
    assert_eq!(expected["projectId"], "p");
    assert_eq!(expected["revision"], 1);
    assert_eq!(expected["total"], 1);
    assert_eq!(expected["failed"], 0);
    fs::write(&file, format!("\u{feff}{saved}")).unwrap();
    fs::write(&tests, serde_json::to_string_pretty(&suite).unwrap()).unwrap();
    fs::write(
        &bundle,
        json!({"format":"plotema-1","project":saved,"media":{}}).to_string(),
    )
    .unwrap();
    for source in [&file, &bundle] {
        let out = cli()
            .arg(source)
            .arg("--suite")
            .arg(&tests)
            .output()
            .unwrap();
        assert_eq!(report(out, 0), expected);
    }
    saved["scenes"][0]["choices"][0]["condition"] = json!("other");
    saved["revision"] = json!(2);
    let mut child = cli()
        .args(["-", "--suite"])
        .arg(&tests)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(saved.to_string().as_bytes())
        .unwrap();
    let result = report(child.wait_with_output().unwrap(), 1);
    assert_eq!(result["failed"], 1);
    assert_eq!(result["passed"], 0);
    assert_eq!(result["revision"], 2);
    assert_eq!(
        result["results"][0]["first"],
        json!({"at":0,"code":"locked","key":"go","expected":"available","actual":"blocked"})
    );
    assert_eq!(result["coverageTotals"]["denied"], 1);
    assert_eq!(result["coverageTotals"]["taken"], 0);
    assert_eq!(result, run_story_tests(saved, suite).unwrap());
    for bytes in [
        b"not json".to_vec(),
        b"{}".to_vec(),
        vec![b' '; 16 * 1024 * 1024 + 1],
    ] {
        fs::write(&tests, bytes).unwrap();
        let out = cli()
            .arg(&file)
            .arg("--suite")
            .arg(&tests)
            .output()
            .unwrap();
        assert_eq!(out.status.code(), Some(2));
        assert!(out.stdout.is_empty());
        assert!(!out.stderr.is_empty());
    }
    assert_eq!(cli().arg(&file).output().unwrap().status.code(), Some(2));
    for arg in ["--version", "--help"] {
        assert!(cli().arg(arg).output().unwrap().status.success());
    }
}

fn incoming() -> Value {
    let mut src = Store::open(":memory:").unwrap();
    let mut p = setup(&mut src);
    p["title"] = json!("The passenger");
    src.call("save", json!({"project":p})).unwrap();
    let mut input = create();
    input["revision"] = json!(2);
    let first = src.call("storyTestSave", input.clone()).unwrap();
    input["route"]["path"] = json!([]);
    input["name"] = json!("Wait on the platform");
    let other = src.call("storyTestSave", input).unwrap();
    let out = src
        .call(
            "storyTestExport",
            json!({"id":"p","revision":2,"tests":[key(&first),key(&other)]}),
        )
        .unwrap();
    serde_json::from_str(out.as_str().unwrap()).unwrap()
}

fn preview(db: &mut Store, suite: &Value) -> Value {
    db.call(
        "storyTestImportPreview",
        json!({"id":"p","revision":1,"text":suite.to_string()}),
    )
    .unwrap()
}
fn import_request(suite: &Value, report: &Value, picks: &[usize]) -> Value {
    let picks = picks
        .iter()
        .map(|&i| suite["tests"][i]["testId"].clone())
        .collect::<Vec<_>>();
    json!({"id":"p","revision":1,"text":suite.to_string(),"stamp":report["stamp"],"picks":picks,"allowCopy":false})
}

#[test]
fn an_imported_test_never_borrows_local_journal_triggers_for_an_inserted_scene() {
    let mut origin = Store::open(":memory:").unwrap();
    origin
        .call("save", json!({"project":two_triggers()}))
        .unwrap();
    let test = origin.call("storyTestSave", create()).unwrap();
    let suite = export(&mut origin, 1, &test);
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":two_triggers()})).unwrap();
    let report = preview(&mut db, &suite);
    let imported = db
        .call("storyTestImport", import_request(&suite, &report, &[0]))
        .unwrap();
    let foreign = &imported["tests"][0];
    assert_eq!(foreign["sourceRevision"], 1);
    detour(&mut p, 0, "hall", "through");
    db.call("save", json!({"project":p})).unwrap();
    let plan = db.call(PREVIEW_LINKS, select(2, foreign)).unwrap();
    assert!(plan[0]["stamp"].is_null());
    assert_eq!(plan[0]["result"]["passed"], false);
}

#[test]
fn import_retains_foreign_expectations_across_a_rewrite_until_recapture() {
    let mut suite = incoming();
    suite["projectId"] = json!("old");
    let mut p = project("p");
    p["scenes"][0]["choices"][0]["effect"] = json!("changed");
    let mut db = Store::open(":memory:").unwrap();
    let saved = db.call("save", json!({"project":p})).unwrap();
    let local = db.call("storyTestSave", create()).unwrap();
    let report = preview(&mut db, &suite);
    assert_eq!(report["foreign"], true);
    assert_eq!(report["rows"][0]["result"]["passed"], false);
    assert_eq!(report["rows"][1]["result"]["passed"], true);
    assert_eq!(report["rows"][0]["target"], "Morning departure (2)");
    assert_eq!(report["remaining"]["count"], 127);
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([local]));
    let mut apply = import_request(&suite, &report, &[0]);
    assert_eq!(
        db.call("storyTestImport", apply.clone())
            .unwrap_err()
            .code(),
        "invalid"
    );
    apply["allowCopy"] = json!(true);
    let imported = db.call("storyTestImport", apply.clone()).unwrap();
    assert_eq!(imported["tests"].as_array().unwrap().len(), 2);
    assert_eq!(imported["tests"][1], local);
    let added = &imported["tests"][0];
    assert_ne!(added["testId"], suite["tests"][0]["testId"]);
    assert_eq!(added["name"], "Morning departure (2)");
    assert_eq!(added["revision"], 1);
    assert_eq!(added["sourceRevision"], 2);
    assert_eq!(added["author"], "Desktop");
    assert_eq!(added["notes"], "");
    assert_eq!(imported["run"]["results"][0]["passed"], false);
    assert_eq!(imported["run"]["results"][0]["testId"], added["testId"]);
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
    assert_eq!(
        db.call("storyTestImport", apply).unwrap_err().code(),
        "conflict"
    );
    let duplicate = preview(&mut db, &suite);
    assert_eq!(duplicate["rows"][0]["duplicate"], added["name"]);
    assert!(duplicate["rows"][1]["duplicate"].is_null());
    let portable = export(&mut db, 1, added);
    assert_eq!(
        portable["tests"][0]["baseline"],
        suite["tests"][0]["baseline"]
    );
    assert!(portable["tests"][0].get("sourceRevision").is_none());
    assert_eq!(run_story_tests(saved, portable).unwrap()["failed"], 1);
    let renamed = db.call("storyTestUpdate", edit(1, added, false)).unwrap();
    assert_eq!(renamed["sourceRevision"], 2);
    assert_eq!(preview(&mut db, &suite)["rows"][0]["duplicate"], "New name");
    let updated = db.call("storyTestUpdate", edit(1, &renamed, true)).unwrap();
    assert!(updated.get("sourceRevision").is_none());
    assert_eq!(
        db.call("storyTestRun", select(1, &updated)).unwrap()["results"][0]["passed"],
        true
    );
}

#[test]
fn reject_obsolete_imports_and_duplicate_or_unrelated_rows_before_any_write() {
    let mut suite = incoming();
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let report = preview(&mut db, &suite);
    let mut apply = import_request(&suite, &report, &[0, 1]);
    let mut changed = suite.clone();
    changed["tests"][1]["name"] = json!("Altered");
    apply["text"] = json!(changed.to_string());
    assert_eq!(
        db.call("storyTestImport", apply).unwrap_err().code(),
        "conflict"
    );
    for picks in [&[][..], &[0, 0][..]] {
        assert_eq!(
            db.call("storyTestImport", import_request(&suite, &report, picks))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let mut repeated = suite["tests"][0].clone();
    repeated["testId"] = json!("another");
    suite["tests"].as_array_mut().unwrap().push(repeated);
    let report = preview(&mut db, &suite);
    assert_eq!(report["rows"][2]["repeat"], "Morning departure");
    assert_eq!(
        db.call("storyTestImport", import_request(&suite, &report, &[1, 2]))
            .unwrap_err()
            .code(),
        "invalid"
    );
    let mut unknown = import_request(&suite, &report, &[0, 1]);
    unknown["picks"][1] = json!("gone");
    assert_eq!(
        db.call("storyTestImport", unknown).unwrap_err().code(),
        "invalid"
    );
    let mut unrelated = suite.clone();
    unrelated["projectId"] = json!("elsewhere");
    unrelated["tests"][1]["baseline"]["frames"][0]["sceneId"] = json!("another_scene");
    let remote = preview(&mut db, &unrelated);
    assert_eq!(remote["rows"][1]["disconnected"], true);
    let mut bad = import_request(&unrelated, &remote, &[0, 1]);
    bad["allowCopy"] = json!(true);
    assert_eq!(
        db.call("storyTestImport", bad).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([]));
    let local = db.call("storyTestSave", create()).unwrap();
    assert_eq!(
        db.call("storyTestImport", import_request(&suite, &report, &[1]))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let report = preview(&mut db, &suite);
    assert_eq!(report["rows"][0]["duplicate"], local["name"]);
    assert_eq!(
        db.call("storyTestImport", import_request(&suite, &report, &[1, 0]))
            .unwrap_err()
            .code(),
        "invalid"
    );
    db.call("storyTestUpdate", edit(1, &local, false)).unwrap();
    assert_eq!(
        db.call("storyTestImport", import_request(&suite, &report, &[1]))
            .unwrap_err()
            .code(),
        "conflict"
    );
}

#[test]
fn import_preserves_atomicity_when_the_second_insert_fails_and_keeps_source_after_reopen() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("import.db");
    let suite = incoming();
    let mut db = Store::open(&path).unwrap();
    setup(&mut db);
    let sql = rusqlite::Connection::open(&path).unwrap();
    let apply = import_request(&suite, &preview(&mut db, &suite), &[0, 1]);
    sql.execute_batch("CREATE TRIGGER stop_batch BEFORE INSERT ON story_tests WHEN (SELECT count(*) FROM story_tests)=1 BEGIN SELECT RAISE(ABORT,'interrupted'); END;").unwrap();
    assert!(db.call("storyTestImport", apply.clone()).is_err());
    let sources = || {
        sql.query_row("SELECT count(*) FROM story_test_sources", [], |row| {
            row.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert_eq!(sources(), 0);
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([]));
    sql.execute_batch("DROP TRIGGER stop_batch").unwrap();
    let saved = db.call("storyTestImport", apply).unwrap();
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let rows = db.call("storyTestList", head(1)).unwrap();
    assert_eq!(rows, saved["tests"]);
    assert_eq!(sources(), 2);
    for row in rows.as_array().unwrap() {
        assert_eq!(row["sourceRevision"], 2);
        db.call("storyTestDelete", remove(1, row)).unwrap();
    }
    assert_eq!(sources(), 0);
}

#[test]
fn original_suite_bytes_must_be_named_and_unambiguous() {
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let suite = incoming().to_string();
    let check = |db: &mut Store, s: String| {
        db.call(
            "storyTestImportPreview",
            json!({"id":"p","revision":1,"text":s}),
        )
    };
    check(&mut db, format!("\u{feff}{suite}")).unwrap();
    for invalid in [
        suite.replacen(
            r#""projectId":"p""#,
            r#""projectId":"old","projectId":"p""#,
            1,
        ),
        suite.replacen(
            r#""initialValues":{}"#,
            r#""initialValues":{"x":1,"x":1}"#,
            1,
        ),
        suite.replacen(
            r#""initialValues":{}"#,
            r#""initialValues":{},"notes":"forged""#,
            1,
        ),
        format!("[{suite}]"),
        " ".repeat(16 * 1024 * 1024 + 1),
    ] {
        assert_ne!(invalid, suite);
        assert_eq!(check(&mut db, invalid).unwrap_err().code(), "invalid");
    }
}

fn network() -> Value {
    let mut p = journal_project();
    p["scenes"][0]["choices"] = json!([
        {"id":"shop","label":"At the kiosk","target":"kiosk","condition":"","effect":""},
        {"id":"go","label":"Board","target":"finish","condition":"ticket","effect":""},
        {"id":"miss","label":"Miss the train","target":"finish","condition":"","effect":""},
        {"id":"moon","label":"Fly away","target":"lost","condition":"magic","effect":""}
    ]);
    p["scenes"].as_array_mut().unwrap().extend([
        json!({"id":"kiosk","title":"Kiosk","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],
            "choices":[{"id":"buy","label":"Buy ticket","target":"start","condition":"","effect":"ticket","once":true},
                       {"id":"return","label":"Return","target":"start","condition":"","effect":""}]}),
        json!({"id":"lost","title":"Moon","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]})
    ]);
    p
}

fn plan(db: &mut Store, focus: &str) -> Value {
    db.call(
        "storyTestPlan",
        json!({"id":"p","revision":1,"focus":focus}),
    )
    .unwrap()
}

fn planned(report: &Value, indices: &[usize]) -> Value {
    let picks = indices
        .iter()
        .map(|i| json!({"index":i,"name":format!("Route {i}")}))
        .collect::<Vec<_>>();
    json!({"id":"p","revision":1,"focus":report["focus"],"stamp":report["stamp"],"picks":picks})
}

#[test]
fn planning_covers_join_edges_cycles_and_endings_with_real_replay() {
    let mut db = Store::open(":memory:").unwrap();
    let original = db.call("save", json!({"project":network()})).unwrap();
    let report = plan(&mut db, "choices");
    assert_eq!(report, plan(&mut db, "choices"));
    assert_eq!(report["complete"], true);
    assert!(!report.to_string().contains("Staff notes"));
    assert!(!report.to_string().contains("Board"));
    let rows = report["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["path"], json!(["shop", "buy", "go"]));
    assert_eq!(rows[0]["hits"], json!([0, 1, 4]));
    assert_eq!(rows[0]["visits"], json!([0, 2, 1]));
    assert_eq!(rows[0]["status"], "ending");
    assert_eq!(rows[1]["path"], json!(["miss"]));
    assert_eq!(rows[2]["path"], json!(["shop", "return"]));
    assert_eq!(rows[2]["hits"], json!([0, 5]));
    assert_eq!(
        report["targets"][3],
        json!({"kind":"taken","id":"moon","covered":false,"found":false})
    );
    let endings = plan(&mut db, "endings");
    assert_eq!(endings["targets"].as_array().unwrap().len(), 2);
    assert_eq!(endings["rows"][0]["path"], json!(["miss"]));
    assert_eq!(endings["targets"][1]["found"], false);
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([]));
    let receipt = db
        .call("storyTestPlanSave", planned(&report, &[0, 2]))
        .unwrap();
    assert_eq!(receipt["tests"].as_array().unwrap().len(), 2);
    assert_eq!(
        receipt["run"]["coverage"]["taken"],
        json!(["shop", "go", "buy", "return"])
    );
    assert!(
        receipt["run"]["results"]
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r["passed"] == true)
    );
    let board = receipt["tests"]
        .as_array()
        .unwrap()
        .iter()
        .find(|test| test["name"] == "Route 0")
        .unwrap();
    let suite = export(&mut db, 1, board);
    assert_eq!(
        suite["tests"][0]["baseline"]["journal"][2]["stageId"],
        "board"
    );
    assert_eq!(
        run_story_tests(original.clone(), suite).unwrap()["results"][0]["passed"],
        true
    );
    let update = plan(&mut db, "choices");
    assert_eq!(update["existing"], 2);
    assert_eq!(update["remaining"]["count"], 126);
    assert_eq!(update["rows"].as_array().unwrap().len(), 1);
    assert_eq!(update["rows"][0]["path"], json!(["miss"]));
    assert_eq!(plan(&mut db, "scenes")["rows"], json!([]));
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
}

#[test]
fn guards_record_both_results_without_taking_the_choice_or_counting_an_override() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("save", json!({"project":network()})).unwrap();
    let mut manual = create();
    manual["route"]["initial"] = json!(["magic"]);
    manual["route"]["path"] = json!(["moon"]);
    db.call("storyTestSave", manual).unwrap();
    let before = plan(&mut db, "guards");
    assert_eq!(before["custom"], 1);
    assert_eq!(before["existing"], 1);
    assert_eq!(before["targets"].as_array().unwrap().len(), 6);
    assert_eq!(
        before["targets"][2],
        json!({"kind":"allowed","id":"moon","covered":false,"found":false})
    );
    assert_eq!(before["rows"][0]["path"], json!(["shop", "buy", "shop"]));
    assert_eq!(before["rows"][0]["hits"], json!([0, 1, 3, 4, 5]));
    assert_eq!(before["rows"][0]["visits"], json!([2, 0, 0, 1, 3]));
    let made = db
        .call("storyTestPlanSave", planned(&before, &[0]))
        .unwrap();
    assert_eq!(
        made["run"]["coverage"]["denied"],
        json!(["go", "moon", "buy"])
    );
    assert_eq!(made["run"]["coverage"]["taken"], json!(["shop", "buy"]));
    assert_eq!(plan(&mut db, "guards")["rows"], json!([]));
    assert_eq!(plan(&mut db, "choices")["targets"][3]["covered"], false);
}

#[test]
fn a_plan_rechecks_the_revision_and_entire_suite_before_inserting_any_test() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":network()})).unwrap();
    let report = plan(&mut db, "choices");
    let save = planned(&report, &[0, 1]);
    let mut forged = save.clone();
    forged["picks"][0]["path"] = json!(["moon"]);
    let mut wrong = save.clone();
    wrong["focus"] = json!("scenes");
    for (req, code) in [
        (forged, "invalid"),
        (wrong, "conflict"),
        (planned(&report, &[1, 1]), "invalid"),
        (planned(&report, &[0, 3]), "invalid"),
        (planned(&report, &[]), "invalid"),
    ] {
        assert_eq!(db.call("storyTestPlanSave", req).unwrap_err().code(), code);
    }
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([]));
    let saved = db
        .call("storyTestPlanSave", planned(&report, &[2]))
        .unwrap();
    assert_eq!(
        db.call("storyTestPlanSave", save).unwrap_err().code(),
        "conflict"
    );
    let fresh = plan(&mut db, "choices");
    db.call("storyTestUpdate", edit(1, &saved["tests"][0], false))
        .unwrap();
    assert_eq!(
        db.call("storyTestPlanSave", planned(&fresh, &[0]))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let fresh = plan(&mut db, "choices");
    p["scenes"][2]["choices"][1]["condition"] = json!("ticket");
    db.call("save", json!({"project":p})).unwrap();
    assert_eq!(
        db.call("storyTestPlanSave", planned(&fresh, &[0]))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let revised = db
        .call(
            "storyTestPlan",
            json!({"id":"p","revision":2,"focus":"choices"}),
        )
        .unwrap();
    assert_eq!(revised["failed"], 1);
    assert_eq!(revised["targets"][0]["covered"], true);
    assert_eq!(revised["targets"][5]["covered"], false);
    assert_eq!(
        db.call("storyTestList", head(2))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn plan_can_record_the_first_menu_and_distinguish_a_blocked_state_from_an_ending() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("p");
    p["scenes"][0]["choices"][0]["condition"] = json!("never");
    db.call("save", json!({"project":p})).unwrap();
    let report = plan(&mut db, "guards");
    assert_eq!(report["rows"][0]["path"], json!([]));
    assert_eq!(report["rows"][0]["status"], "blocked");
    assert_eq!(plan(&mut db, "endings")["rows"], json!([]));
    let made = db
        .call("storyTestPlanSave", planned(&report, &[0]))
        .unwrap();
    assert_eq!(made["run"]["results"][0]["passed"], true);
    assert_eq!(plan(&mut db, "scenes")["rows"], json!([]));
}

#[test]
fn selection_is_bounded_and_a_failed_second_write_preserves_the_suite() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("plans.sqlite3");
    let mut db = Store::open(&path).unwrap();
    let mut p = project("p");
    p["scenes"][0]["choices"]=Value::Array((0..19).map(|i|json!({"id":format!("go-{i}"),"label":"Travel","target":"finish","condition":"","effect":""})).collect());
    db.call("save", json!({"project":p})).unwrap();
    let before = plan(&mut db, "choices");
    assert_eq!(before["rows"].as_array().unwrap().len(), 16);
    assert!(
        before["targets"]
            .as_array()
            .unwrap()
            .iter()
            .all(|t| t["found"] == true)
    );
    let db2 = rusqlite::Connection::open(&path).unwrap();
    db2.execute_batch("CREATE TRIGGER reject_second BEFORE INSERT ON story_tests WHEN (SELECT COUNT(*) FROM story_tests)=1 BEGIN SELECT RAISE(ABORT,'Stop'); END;").unwrap();
    let request = planned(&before, &[0, 1]);
    assert_eq!(
        db.call("storyTestPlanSave", request.clone())
            .unwrap_err()
            .code(),
        "storage"
    );
    assert_eq!(plan(&mut db, "choices"), before);
    db2.execute_batch("DROP TRIGGER reject_second").unwrap();
    db.call("storyTestPlanSave", request).unwrap();
    let next = plan(&mut db, "choices");
    assert_eq!(next["rows"][0]["path"], json!(["go-2"]));
    assert_eq!(next["rows"][15]["path"], json!(["go-17"]));
}

#[test]
fn cli_continuity_can_fail_a_green_suite_without_changing_its_recording() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":arc_project()})).unwrap();
    let case = db.call("storyTestSave", create()).unwrap();
    let suite = export(&mut db, 1, &case);
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("story.json");
    let cases = temp.path().join("checks.json");
    fs::write(&file, p.to_string()).unwrap();
    fs::write(&cases, suite.to_string()).unwrap();
    let command = || {
        let mut cmd = cli();
        cmd.arg(&file).arg("--suite").arg(&cases);
        cmd
    };
    let plain = report(command().output().unwrap(), 0);
    assert!(plain.get("continuity").is_none());
    let audited = report(command().arg("--continuity").output().unwrap(), 1);
    assert_eq!(audited["passed"], 1);
    assert_eq!(audited["results"], plain["results"]);
    assert_eq!(audited["continuity"]["failed"], 1);
    assert!(!audited.to_string().contains("Private motive"));
    p["characterArcs"][0]["points"][1]["expected"] = json!(-4);
    fs::write(&file, p.to_string()).unwrap();
    let audited = report(command().arg("--continuity").output().unwrap(), 0);
    assert_eq!(audited["continuity"]["passed"], 1);
    for flags in [vec!["--continuity", "--continuity"], vec!["--extra"]] {
        assert_eq!(
            command().args(flags).output().unwrap().status.code(),
            Some(2)
        );
    }
}

#[test]
fn paged_cli_matches_the_editable_report_and_checks_continuity_on_stdin() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("draft.JSONL");
    let tests = dir.path().join("checks.tests.json");
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":arc_project()})).unwrap();
    let case = db.call("storyTestSave", create()).unwrap();
    let suite = export(&mut db, 1, &case);
    fs::write(&tests, suite.to_string()).unwrap();
    let mut source = Vec::new();
    db.export_paged("p", Some(1), &mut source).unwrap();
    fs::write(&script, &source).unwrap();
    let command = || {
        let mut cmd = cli();
        cmd.arg(&script).arg("--suite").arg(&tests);
        cmd
    };
    let mut expected = run_story_tests(p.clone(), suite.clone()).unwrap();
    expected["revision"] = json!(0);
    assert_eq!(report(command().output().unwrap(), 0), expected);
    let audited = report(command().arg("--continuity").output().unwrap(), 1);
    let mut expected_audit = plotema_core::audit_story_tests(p.clone(), suite.clone()).unwrap();
    expected_audit["revision"] = json!(0);
    assert_eq!(audited, expected_audit);
    assert_eq!(audited["failed"], 0);
    assert_eq!(audited["continuity"]["failed"], 1);
    assert!(!audited.to_string().contains("Private motive"));

    p["scenes"][0]["choices"][0]["condition"] = json!("ticket");
    let changed = db.call("save", json!({"project":p})).unwrap();
    let mut revised = Vec::new();
    db.export_paged("p", Some(2), &mut revised).unwrap();
    let mut child = cli()
        .arg("-")
        .arg("--suite")
        .arg(&tests)
        .arg("--paged")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap();
    child.stdin.take().unwrap().write_all(&revised).unwrap();
    let result = report(child.wait_with_output().unwrap(), 1);
    let mut changed_report = run_story_tests(changed, suite).unwrap();
    changed_report["revision"] = json!(0);
    assert_eq!(result, changed_report);
    assert_eq!(result["results"][0]["first"]["code"], "locked");
    assert_eq!(fs::read(&script).unwrap(), source);
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}

#[test]
fn paged_cli_rejects_damaged_or_unrelated_sources_before_publishing_any_results() {
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("draft.data");
    let tests = dir.path().join("checks.json");
    let mut db = Store::open(":memory:").unwrap();
    setup(&mut db);
    let mut request = create();
    request["route"]["path"] = json!([]);
    let case = db.call("storyTestSave", request).unwrap();
    let suite = export(&mut db, 1, &case).to_string();
    fs::write(&tests, &suite).unwrap();
    let mut bytes = Vec::new();
    db.export_paged("p", Some(1), &mut bytes).unwrap();
    let original = String::from_utf8(bytes).unwrap();
    let mut lines = original
        .lines()
        .map(|s| serde_json::from_str::<Value>(s).unwrap())
        .collect::<Vec<_>>();
    let encode = |rows: &[Value]| {
        rows.iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\r\n")
    };
    let command = || {
        let mut cmd = cli();
        cmd.arg(&script).arg("--suite").arg(&tests).arg("--paged");
        cmd
    };
    fs::write(&script, encode(&lines)).unwrap();
    assert_eq!(report(command().output().unwrap(), 0)["passed"], 1);
    let reject = |out: Output| {
        assert_eq!(out.status.code(), Some(2));
        assert!(out.stdout.is_empty());
        let error = String::from_utf8(out.stderr).unwrap();
        assert!(!error.contains("Confidential line"));
        assert!(!error.contains("Staff notes"));
    };
    reject(command().arg("--paged").output().unwrap());
    lines[2]["blocks"] = json!([{"id":"unreached","kind":"action","speaker":"","text":"Confidential line",
        "meta":{"translations":{"it":{"text":"Not reviewed","status":"unknown"}}}}]);
    for invalid in [
        encode(&lines),
        encode(&lines[..2]),
        format!("{original}{{}}\n"),
        format!("{original}{}\n", " ".repeat(4 * 1024 * 1024 + 1)),
        original.replace("\"id\":\"p\"", "\"id\":\"unrelated\""),
        original.replace("\"revision\":0", "\"revision\":1"),
    ] {
        fs::write(&script, invalid).unwrap();
        reject(command().output().unwrap());
    }
    fs::write(&script, &original).unwrap();
    fs::write(
        &tests,
        suite.replacen("\"format\":", "\"format\":\"duplicate\",\"format\":", 1),
    )
    .unwrap();
    reject(command().output().unwrap());
    fs::write(&tests, [0xff, 0xfe]).unwrap();
    reject(command().output().unwrap());
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
}
