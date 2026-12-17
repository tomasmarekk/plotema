use plotema_core::Store;
use serde_json::{Value, json};

fn scene(id: &str, exits: &[(&str, &str)]) -> Value {
    let choices: Vec<_> = exits
        .iter()
        .map(|(name, dest)| {
            json!({
                "id":name,"label":name,"target":dest,"condition":"","effect":""
            })
        })
        .collect();
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":choices})
}
fn beat(id: &str, scene: &str) -> Value {
    json!({"id":id,"title":id,"description":"","sceneId":scene,"status":"draft"})
}
fn exit(id: &str, scene: &str) -> Value {
    let mut b = beat(id, scene);
    b["anchor"] = json!({"kind":"choice","id":id});
    b
}
fn draft(scenes: Vec<Value>, beats: Vec<Value>) -> Value {
    json!({"id":"p","title":"Signal","updatedAt":0,"revision":0,"characters":[],"scenes":scenes,
        "storylines":[{"id":"s","title":"Evidence","summary":"","color":"#006688","status":"draft","beats":beats}]})
}
fn call(p: &Value, endings: &[&str], beat: Option<&str>) -> Value {
    let mut store = Store::open(":memory:").unwrap();
    let out = store
        .call(
            "beatCoverage",
            json!({"project":p,"endingIds":endings,"beatId":beat}),
        )
        .unwrap();
    for kind in ["withBeat", "withoutBeat"] {
        if let Some(path) = out[kind].as_array() {
            let replay = store
                .call("play", json!({"project":p,"path":path}))
                .unwrap();
            let last = &replay["sceneId"];
            if let Some(id) = endings.first() {
                assert_eq!(last, id);
            }
            assert!(
                p["scenes"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|s| s["id"] == *last && s["choices"] == json!([]))
            );
        }
    }
    out
}

#[test]
fn a_choice_is_not_an_arrival_even_when_exits_share_the_same_target() {
    let mut p = draft(
        vec![
            scene(
                "shore",
                &[("ask", "deck"), ("pass", "deck"), ("wait", "dawn")],
            ),
            scene("deck", &[("sail", "night")]),
            scene("dawn", &[]),
            scene("night", &[]),
        ],
        vec![
            beat("opening", "shore"),
            exit("ask", "shore"),
            beat("board", "deck"),
            beat("light", "dawn"),
            json!({"id":"plan","title":"Lost","description":"","status":"draft"}),
        ],
    );
    p["scenes"][1]["blocks"] =
        json!([{"id":"line","kind":"action","text":"A bell rings.","speaker":""}]);
    p["storylines"][0]["beats"][2]["anchor"] = json!({"kind":"line","id":"line"});
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    let r = call(&p, &["night", "dawn"], None);
    assert_eq!(r["complete"], true);
    let cells = |i: usize| r["results"][i]["cells"].clone();
    assert_eq!(cells(0), json!(["always", "always", "always"]));
    assert_eq!(cells(1), json!(["sometimes", "sometimes", "never"]));
    assert_eq!(cells(2), json!(["sometimes", "always", "never"]));
    assert_eq!(cells(3), json!(["sometimes", "never", "always"]));
    assert_eq!(cells(4), json!(["unplaced", "unplaced", "unplaced"]));
    let examples = call(&p, &["night"], Some("ask"));
    assert_eq!(examples["withBeat"], json!(["ask", "sail"]));
    assert_eq!(examples["withoutBeat"], json!(["pass", "sail"]));
    assert_eq!(call(&p, &[], Some("ask"))["withoutBeat"], json!(["wait"]));
}

#[test]
fn returns_and_gates_preserve_history_while_dead_ends_never_count() {
    let mut p = draft(
        vec![
            scene(
                "hub",
                &[
                    ("look", "hub"),
                    ("take", "hub"),
                    ("leave", "home"),
                    ("lose", "trap"),
                ],
            ),
            scene("trap", &[("locked", "home")]),
            scene("home", &[]),
            scene("island", &[]),
        ],
        vec![
            exit("look", "hub"),
            exit("take", "hub"),
            beat("trap", "trap"),
            beat("home", "home"),
        ],
    );
    let c = &mut p["scenes"][0]["choices"];
    c[0]["once"] = json!(true);
    c[1]["effect"] = json!("key");
    c[2]["condition"] = json!("key");
    c[2]["prior"] = json!({"mode":"all","tests":[{"choice":"take","taken":true}]});
    p["scenes"][1]["choices"][0]["condition"] = json!("missing");
    let r = call(&p, &["island", "home"], None);
    for (i, status) in ["sometimes", "always", "never", "always"]
        .iter()
        .enumerate()
    {
        assert_eq!(
            r["results"][i]["cells"],
            json!([status, "noEnding", status])
        );
    }
    let paths = call(&p, &["home"], Some("look"));
    assert_eq!(paths["status"], "sometimes");
    assert_eq!(paths["withBeat"], json!(["look", "take", "leave"]));
    assert_eq!(paths["withoutBeat"], json!(["take", "leave"]));
    assert_eq!(call(&p, &["island"], Some("home"))["status"], "noEnding");
}

#[test]
fn an_empty_route_finishes_at_the_entry_but_an_infinite_loop_does_not() {
    let p = draft(vec![scene("end", &[])], vec![beat("fade", "end")]);
    let proof = call(&p, &[], Some("fade"));
    assert_eq!(proof["withBeat"], json!([]));
    assert!(proof["withoutBeat"].is_null());
    let p = draft(
        vec![scene("end", &[("cycle", "end")])],
        vec![beat("fade", "end")],
    );
    assert_eq!(
        call(&p, &[], None)["results"][0]["cells"],
        json!(["noEnding"])
    );
}

#[test]
fn independent_placements_span_multiple_batches_including_shared_anchors() {
    let mut scenes = Vec::new();
    let mut beats = Vec::new();
    for i in 0..160 {
        let id = format!("s{i}");
        let next = format!("s{}", i + 1);
        let choice = format!("go{i}");
        scenes.push(scene(
            &id,
            &[(&choice, &next), (&format!("skip{i}"), &next)],
        ));
        beats.push(beat(&id, &id));
        beats.push(exit(&choice, &id));
        beats.push(beat(&format!("again{i}"), &id));
    }
    scenes.push(scene("s160", &[]));
    let p = draft(scenes, beats);
    let r = call(&p, &["s160"], None);
    assert_eq!(r["complete"], true);
    for (i, row) in r["results"].as_array().unwrap().iter().enumerate() {
        let value = if i % 3 == 1 { "sometimes" } else { "always" };
        assert_eq!(row["cells"], json!([value, value]));
    }
}

#[test]
fn limits_never_turn_missing_evidence_into_a_universal_claim() {
    let mut p = draft(
        vec![
            scene(
                "hub",
                &[("end", "safe"), ("again", "loop"), ("alt", "safe")],
            ),
            scene("loop", &[("tick", "loop")]),
            scene("safe", &[]),
        ],
        vec![
            beat("visit", "hub"),
            exit("end", "hub"),
            beat("lost", "loop"),
        ],
    );
    p["variables"] = json!([{"id":"time","kind":"number","name":"Time","description":"","min":0,"max":100000,"initial":0}]);
    p["scenes"][1]["choices"][0]["logic"] = json!({"mode":"all","tests":[{"variable":"time","op":"lt","value":100000}],"effects":[{"variable":"time","op":"add","value":1}]});
    let r = call(&p, &[], None);
    assert_eq!(r["complete"], false);
    assert_eq!(r["results"][0]["cells"], json!(["unknown"]));
    assert_eq!(r["results"][1]["cells"], json!(["sometimes"]));
    assert_eq!(r["results"][2]["cells"], json!(["unknown"]));
    let targeted = call(&p, &["safe"], Some("visit"));
    assert_eq!(targeted["complete"], true);
    assert_eq!(targeted["status"], "always");
}

#[test]
fn invalid_filters_and_simulated_start_overrides_are_rejected() {
    let p = draft(
        vec![scene("one", &[("go", "two")]), scene("two", &[])],
        vec![beat("b", "one")],
    );
    let mut store = Store::open(":memory:").unwrap();
    for mut request in [
        json!({"endingIds":["one"]}),
        json!({"endingIds":["missing"]}),
        json!({"endingIds":["two","two"]}),
        json!({"beatId":"missing"}),
        json!({"initial":["secret"]}),
        json!({"start":"two"}),
    ] {
        request["project"] = p.clone();
        assert_eq!(
            store.call("beatCoverage", request).unwrap_err().code(),
            "invalid"
        );
    }
}
