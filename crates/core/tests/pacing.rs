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
