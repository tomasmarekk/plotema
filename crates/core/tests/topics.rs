use plotema_core::{Store, build_runtime};
use plotema_runtime::Story;
use serde_json::{Value, json};

fn project() -> Value {
    let mut ask = choice("ask", "archive");
    ask["once"] = json!(true);
    ask["label"] = json!("Ask about the ship");
    let mut leave = choice("leave", "street");
    leave["prior"] = prior("ask", true);
    let mut silence = choice("silent", "end");
    silence["prior"] = prior("ask", false);
    let mut answer = choice("answer", "end");
    answer["prior"] = json!({"mode":"all","tests":[{"choice":"ask","taken":true},{"choice":"listen","taken":true}]});
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Port","characters":[],
    "scenes":[
        scene("desk", vec![ask,choice("listen","desk"),leave,silence]),
        scene("archive",vec![choice("back","desk")]),
        scene("street",vec![answer]),
        scene("end",vec![])
    ]})
}

fn scene(id: &str, choices: Vec<Value>) -> Value {
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":[{"id":format!("line-{id}"),"kind":"action","speaker":"","text":id}],"choices":choices})
}
fn choice(id: &str, to: &str) -> Value {
    json!({"id":id,"label":id,"target":to,"condition":"","effect":""})
}
fn prior(id: &str, taken: bool) -> Value {
    json!({"mode":"all","tests":[{"choice":id,"taken":taken}]})
}
fn options() -> Value {
    json!({"startSceneId":"","reachableOnly":true,"directions":true,"audio":false,
           "locales":[],"requireFinal":true,"allowFallback":false})
}
fn call(db: &mut Store, action: &str, request: Value) -> Value {
    db.call(action, request)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}
fn play(db: &mut Store, p: &Value, path: &[&str]) -> Value {
    call(db, "play", json!({"project":p,"path":path}))
}
fn invalid(db: &mut Store, action: &str, request: Value) {
    assert_eq!(db.call(action, request).unwrap_err().code(), "invalid");
}
fn package(p: &Value) -> String {
    build_runtime(json!({"project":p,"options":options(),"emit":true})).unwrap()["content"]
        .as_str()
        .unwrap()
        .into()
}

#[test]
fn choice_memory_is_per_run_and_only_tracks_observed_ids() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project();
    let first = play(&mut db, &p, &[]);
    assert!(first.get("taken").is_none());
    assert_eq!(first["available"], json!(["ask", "listen", "silent"]));
    assert_eq!(
        first["blocked"],
        json!([{"id":"leave","condition":"","flagBlocked":false,"priorFailed":[0]}])
    );
    let second = play(&mut db, &p, &["ask", "back"]);
    assert_eq!(second["available"], json!(["listen", "leave"]));
    assert_eq!(
        second["blocked"],
        json!([
            {"id":"ask","condition":"","flagBlocked":false,"consumed":true},
            {"id":"silent","condition":"","flagBlocked":false,"priorFailed":[0]}
        ])
    );
    assert_eq!(second["taken"], json!(["ask"]));
    assert_eq!(second["flags"], json!([]));
    assert_eq!(second["values"], json!({}));
    let street = play(&mut db, &p, &["ask", "back", "leave"]);
    assert_eq!(street["blocked"][0]["priorFailed"], json!([1]));
    let both = play(&mut db, &p, &["listen", "listen", "ask", "back", "leave"]);
    assert_eq!(both["taken"], json!(["ask", "listen"]));
    assert_eq!(both["available"], json!(["answer"]));
    for path in [
        json!(["ask", "back", "ask"]),
        json!(["ask", "back", "silent"]),
        json!(["leave"]),
    ] {
        invalid(&mut db, "play", json!({"project":p,"path":path}));
        invalid(
            &mut db,
            "runtimePlay",
            json!({"project":p,"options":options(),"path":path,"locale":""}),
        );
    }
    let fresh = call(
        &mut db,
        "play",
        json!({"project":p,"initial":["ask","listen"],"start":"street"}),
    );
    assert_eq!(fresh["blocked"][0]["priorFailed"], json!([0, 1]));
    assert_eq!(first, play(&mut db, &p, &[]));
}

#[test]
fn history_group_and_variable_group_are_independent_and_report_only_real_failures() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["variables"] =
        json!([{"id":"ask","name":"Mood","description":"","kind":"switch","initial":1}]);
    let gate = &mut p["scenes"][0]["choices"][2];
    gate["once"] = json!(true);
    gate["target"] = json!("desk");
    gate["condition"] = json!("met");
    gate["effect"] = json!("!met");
    gate["logic"] = json!({"mode":"any","tests":[{"variable":"ask","op":"eq","value":1},{"variable":"ask","op":"ne","value":1}],"effects":[]});
    gate["prior"] = json!({"mode":"any","tests":[{"choice":"listen","taken":true},{"choice":"ask","taken":true}]});
    let initial = play(&mut db, &p, &[]);
    assert_eq!(
        initial["blocked"][0],
        json!({"id":"leave","condition":"met","flagBlocked":true,"failed":[],"priorFailed":[0,1]})
    );
    let missing = play(&mut db, &p, &["listen"]);
    assert_eq!(
        missing["blocked"][0],
        json!({"id":"leave","condition":"met","flagBlocked":true,"failed":[]})
    );
    let after = call(
        &mut db,
        "play",
        json!({"project":p,"path":["listen","leave"],"initial":["met"]}),
    );
    assert_eq!(
        after["blocked"][0],
        json!({"id":"leave","condition":"met","flagBlocked":true,"failed":[],"consumed":true})
    );
    assert_eq!(after["taken"], json!(["leave", "listen"]));
}

#[test]
fn validates_earlier_later_and_global_choice_identity_and_group_bounds() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["choices"][1]["prior"] = prior("answer", false);
    let saved = call(&mut db, "save", json!({"project":p}));
    assert_eq!(saved["scenes"], p["scenes"]);
    for invalid_group in [
        prior("unknown", true),
        prior("line-desk", true),
        prior("desk", false),
        prior("listen", true),
        json!({"mode":"all","tests":[{"choice":"ask","taken":false},{"choice":"ask","taken":true}]}),
        json!({"mode":"any","tests":[]}),
        json!({"mode":"any","tests":[{"constant":true}]}),
        json!({"mode":"none","tests":[{"choice":"ask","taken":true}]}),
        json!({"mode":"all","tests":[{"choice":"ask","taken":1}]}),
        json!({"mode":"all","tests":[{"choice":"ask","taken":true,"extra":false}]}),
        json!({"mode":"all","tests":[{"choice":"ask"}]}),
    ] {
        p["scenes"][0]["choices"][1]["prior"] = invalid_group;
        invalid(&mut db, "analyze", json!({"project":p}));
    }
    let mut p = project();
    p["scenes"][0]["choices"][0]["once"] = json!(1);
    invalid(&mut db, "play", json!({"project":p}));
    let mut p = project();
    let tests = (0..33)
        .map(|i| {
            let id = format!("option{i}");
            p["scenes"][1]["choices"]
                .as_array_mut()
                .unwrap()
                .push(choice(&id, "end"));
            json!({"choice":id,"taken":false})
        })
        .collect::<Vec<_>>();
    p["scenes"][0]["choices"][0]["prior"] = json!({"mode":"all","tests":tests});
    invalid(&mut db, "analyze", json!({"project":p}));
    p["scenes"][0]["choices"][0]["prior"]["tests"]
        .as_array_mut()
        .unwrap()
        .pop();
    assert_eq!(play(&mut db, &p, &[])["available"][0], "ask");
}

#[test]
fn every_prefix_matches_runtime_including_blocked_and_ending() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project();
    let content = package(&p);
    assert_eq!(content, package(&p));
    let story = Story::from_json(content.as_bytes()).unwrap();
    for path in [
        vec!["silent"],
        vec!["ask", "back", "leave"],
        vec!["listen", "listen", "ask", "back", "leave", "answer"],
    ] {
        let mut player = story.start();
        for i in 0..=path.len() {
            let editor = play(&mut db, &p, &path[..i]);
            let preview = call(
                &mut db,
                "runtimePlay",
                json!({"project":p,"options":options(),"path":path[..i],"locale":""}),
            );
            for key in ["sceneId", "available", "flags", "values", "taken"] {
                assert_eq!(editor.get(key), preview.get(key), "{key}");
            }
            assert_eq!(json!(player.available()), editor["available"]);
            assert_eq!(preview["status"], player.status());
            if i == path.len() {
                assert_eq!(
                    player.status(),
                    if path.last() == Some(&"leave") {
                        "blocked"
                    } else {
                        "ending"
                    }
                );
            } else {
                player.choose(path[i]).unwrap();
                player = story.resume(&player.save().unwrap()).unwrap();
            }
        }
    }
}

#[test]
fn pruning_folds_excluded_topics_as_never_taken_without_id_or_label_leaks() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut hidden = choice("private-choice", "desk");
    hidden["label"] = json!("Private line");
    p["scenes"]
        .as_array_mut()
        .unwrap()
        .push(scene("private-scene", vec![hidden]));
    for mode in ["all", "any"] {
        for expected in [true, false] {
            p["scenes"][0]["choices"][2]["prior"] = json!({"mode":mode,"tests":[{"choice":"private-choice","taken":expected},{"choice":"listen","taken":true}]});
            let content = package(&p);
            assert!(!content.contains("private") && !content.contains("Private"));
            let compiled: Value = serde_json::from_str(&content).unwrap();
            assert_eq!(
                compiled["scenes"][0]["choices"][2]["prior"]["tests"][0],
                json!({"constant":!expected})
            );
            for path in [json!([]), json!(["listen"])] {
                let editor = call(&mut db, "play", json!({"project":p,"path":path}));
                let preview = call(
                    &mut db,
                    "runtimePlay",
                    json!({"project":p,"options":options(),"path":path,"locale":""}),
                );
                assert_eq!(editor["available"], preview["available"]);
                assert_eq!(editor.get("taken"), preview.get("taken"));
            }
        }
    }
}

fn witness(report: &Value, index: &Value) -> Vec<String> {
    let mut slot = index.as_u64().unwrap() as usize;
    let mut path = vec![];
    while slot > 0 {
        let edge = &report["routes"][slot];
        path.push(edge["choice"].as_str().unwrap().to_owned());
        let parent = edge["parent"].as_u64().unwrap() as usize;
        assert!(parent < slot);
        slot = parent;
    }
    path.reverse();
    path
}

#[test]
fn guarded_search_distinguishes_cross_conversation_callbacks_and_spent_hubs() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let report = call(&mut db, "analyze", json!({"project":p}));
    assert_eq!(report["complete"], true);
    assert_eq!(report["reachable"], 4);
    let blocked = report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["code"] == "blocked" && row["sceneId"] == "street")
        .unwrap();
    assert_eq!(
        witness(&report, &blocked["witness"]),
        ["ask", "back", "leave"]
    );
    assert!(
        !report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["code"] == "neverAvailable")
    );
    let saved = call(&mut db, "save", json!({"project":p}));
    let path = call(
        &mut db,
        "storyTestSuggest",
        json!({"id":"p","revision":1,"sceneId":"street","choiceId":"answer"}),
    );
    assert_eq!(path["complete"], true);
    assert_eq!(path["path"].as_array().unwrap().len(), 5);
    assert_eq!(
        call(
            &mut db,
            "play",
            json!({"project":saved,"path":path["path"]})
        )["sceneId"],
        "end"
    );
    // Both branches return to a menu. A spent one-use option is blocked,
    // even if its own scene was safe when the script began.
    p["scenes"] = json!([scene("hub", vec![choice("first", "hub")])]);
    p["scenes"][0]["choices"][0]["once"] = json!(true);
    let report = call(&mut db, "analyze", json!({"project":p}));
    assert_eq!(report["issues"][0]["code"], "blocked");
    assert_eq!(witness(&report, &report["issues"][0]["witness"]), ["first"]);
    assert_eq!(play(&mut db, &p, &["first"])["available"], json!([]));
}

#[test]
fn guarded_editorial_checks_use_the_same_route_constraints_and_proofs() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["characters"] = json!([{"id":"a","name":"Ari","color":"#abcd33","description":""}]);
    p["facts"] = json!([{"id":"f","title":"Ship","notes":"","initial":[],"events":[
        {"id":"first","kind":"learn","characterId":"a","blockId":"line-archive"},
        {"id":"then","kind":"knows","characterId":"a","blockId":"line-street"}]}]);
    p["storylines"] = json!([{"id":"arc","title":"Quiet","summary":"","status":"draft","color":"#222222","beats":[
        {"id":"setup","title":"Ask","description":"","status":"draft","sceneId":"archive"},
        {"id":"payoff","title":"Tell","description":"","status":"draft","sceneId":"street",
            "payoff":{"mode":"all","setups":["setup"],"required":true}}]}]);
    for action in ["continuity", "knowledge"] {
        let result = call(&mut db, action, json!({"project":p,"mode":"paths"}));
        assert_eq!(result["complete"], true);
        let target = if action == "knowledge" {
            &result["results"][1]
        } else {
            &result["results"][0]
        };
        assert!(target.get("issue").is_none());
        assert!(target.get("issues").is_none_or(|v| v == &json!([])));
        assert_eq!(
            witness(&result, &target["success"]),
            ["ask", "back", "leave"]
        );
    }
    invalid(
        &mut db,
        "knowledgeAt",
        json!({"project":p,"mode":"paths","path":["ask","back","ask"],"blockId":"line-archive"}),
    );
}

#[test]
fn recorded_routes_compare_hub_menus_and_cannot_replay_spent_choices() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut saved = call(&mut db, "save", json!({"project":p}));
    let route = json!({"start":"","initial":[],"initialValues":{},"path":["listen","listen","ask","back","leave","answer"]});
    let case = call(
        &mut db,
        "storyTestSave",
        json!({"id":"p","revision":1,"name":"All topics","notes":"","route":route}),
    );
    let tests = json!([{"testId":case["testId"],"version":case["version"]}]);
    let report = call(
        &mut db,
        "storyTestRun",
        json!({"id":"p","revision":1,"tests":tests}),
    );
    assert_eq!(report["results"][0]["passed"], true);
    assert!(
        report["coverage"]["denied"]
            .as_array()
            .unwrap()
            .contains(&json!("ask"))
    );
    saved["scenes"][0]["choices"][1]["once"] = json!(true);
    call(&mut db, "save", json!({"project":saved}));
    let report = call(
        &mut db,
        "storyTestRun",
        json!({"id":"p","revision":2,"tests":tests}),
    );
    assert_eq!(report["results"][0]["steps"], 1);
    let first = &report["results"][0]["first"];
    assert_eq!(
        (
            first["at"].as_u64(),
            first["code"].as_str(),
            first["key"].as_str()
        ),
        (Some(1), Some("locked"), Some("listen"))
    );
    p["scenes"][2]["choices"][0]["prior"] = prior("ask", false);
    let report = call(&mut db, "analyze", json!({"project":p}));
    assert!(
        report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["code"] == "neverAvailable" && row["choiceIds"] == json!(["answer"]))
    );
}

#[test]
fn sequential_hubs_expire_dead_memory_but_keep_a_remote_reader_alive() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut scenes = vec![];
    for i in 0..250 {
        let id = format!("s{i}");
        let mut topic = choice(&format!("t{i}"), &id);
        topic["once"] = json!(true);
        scenes.push(scene(
            &id,
            vec![topic, choice(&format!("move{i}"), &format!("s{}", i + 1))],
        ));
    }
    let mut callback = choice("callback", "done");
    callback["prior"] = prior("t0", true);
    scenes.push(scene("s250", vec![callback]));
    scenes.push(scene("done", vec![]));
    // Scene array order is deliberately unrelated to graph order.
    scenes.reverse();
    p["startSceneId"] = json!("s0");
    p["scenes"] = json!(scenes);
    let report = call(&mut db, "analyze", json!({"project":p}));
    assert_eq!(report["complete"], true);
    assert_eq!(report["reachable"], 252);
    let blocked = report["issues"]
        .as_array()
        .unwrap()
        .iter()
        .find(|row| row["code"] == "blocked" && row["sceneId"] == "s250")
        .unwrap();
    let path = witness(&report, &blocked["witness"]);
    assert_eq!(path.len(), 250);
    assert_eq!(
        call(&mut db, "play", json!({"project":p,"path":path}))["available"],
        json!([])
    );
    call(&mut db, "save", json!({"project":p}));
    let solution = call(
        &mut db,
        "storyTestSuggest",
        json!({"id":"p","revision":1,"sceneId":"done"}),
    );
    assert_eq!(solution["path"][0], "t0");
    assert_eq!(solution["path"].as_array().unwrap().len(), 252);
    assert_eq!(
        call(
            &mut db,
            "play",
            json!({"project":p,"path":solution["path"]})
        )["sceneId"],
        "done"
    );
}

#[test]
fn combinatorial_cutoff_does_not_invent_negatives_or_allow_invalid_routes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut menu = vec![];
    for i in 0..18 {
        let mut topic = choice(&format!("t{i}"), "hub");
        topic["once"] = json!(true);
        menu.push(topic);
    }
    p["scenes"] = json!([scene("hub", menu), scene("other", vec![])]);
    let result = call(&mut db, "analyze", json!({"project":p}));
    assert_eq!(result["complete"], false);
    assert_eq!(result["issues"].as_array().unwrap().len(), 1);
    assert_eq!(result["issues"][0]["code"], "capacity");
    call(&mut db, "save", json!({"project":p}));
    assert_eq!(
        call(
            &mut db,
            "storyTestSuggest",
            json!({"id":"p","revision":1,"sceneId":"other"})
        ),
        json!({"path":null,"complete":false})
    );
}

#[test]
fn snapshots_json_history_and_readable_exports_preserve_choice_identity() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    for choice in p["scenes"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .flat_map(|s| s["choices"].as_array_mut().unwrap())
    {
        choice.as_object_mut().unwrap().remove("once");
        choice.as_object_mut().unwrap().remove("prior");
    }
    let legacy = call(&mut db, "save", json!({"project":p}));
    assert_eq!(legacy["scenes"], p["scenes"]);
    let original = package(&legacy);
    assert!(!original.contains("\"once\"") && !original.contains("\"prior\""));
    let mut current = project();
    current["revision"] = json!(1);
    let saved = call(&mut db, "save", json!({"project":current}));
    for id in ["ask", "leave", "silent", "answer"] {
        let history = call(
            &mut db,
            "lineHistory",
            json!({"id":"p","revision":2,"lineId":id}),
        );
        assert_eq!(history["entries"][0]["changes"], json!(["rules"]));
    }
    let references = call(
        &mut db,
        "referenceRead",
        json!({"id":"p","revision":2,"kind":"choice","targetId":"leave"}),
    );
    assert!(
        references["context"]["labels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|r| r["kind"] == "choice"
                && r["targetId"] == "ask"
                && r["title"] == "Ask about the ship")
    );
    let text = call(&mut db, "export", json!({"project":saved,"format":"json"}));
    let imported = call(&mut db, "import", json!({"format":"json","text":text}));
    assert_eq!(imported["scenes"], saved["scenes"]);
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["scenes"], legacy["scenes"]);
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":3,"fromRevision":2}),
    );
    assert_eq!(restored["scenes"], saved["scenes"]);

    let mut p = project();
    p["scenes"][0]["choices"][2]["label"] = json!("");
    for format in ["csv", "fountain", "fdx"] {
        let text = call(&mut db, "export", json!({"project":p,"format":format}));
        let text = text.as_str().unwrap();
        assert!(text.contains("first use only"));
        assert!(text.contains("chose “Ask about the ship” [ask]"));
        assert!(text.contains("did not choose “Ask about the ship” [ask]"));
    }
    p["scenes"][0]["productionNumber"] = json!("1A");
    p["scenes"][0]["omitted"] = json!(true);
    for format in ["fountain", "fdx"] {
        let text = call(&mut db, "export", json!({"project":p,"format":format}));
        assert!(!text.as_str().unwrap().contains("Ask about the ship"));
    }
}

#[test]
fn predicates_are_atomic_but_once_labels_and_other_fields_merge_independently() {
    let mut db = Store::open(":memory:").unwrap();
    let mut mine = call(&mut db, "save", json!({"project":project()}));
    let mut other = mine.clone();
    mine["scenes"][2]["choices"][0]["prior"]["mode"] = json!("any");
    mine["scenes"][2]["choices"][0]["once"] = json!(true);
    other["scenes"][2]["choices"][0]["prior"]["tests"][0]["taken"] = json!(false);
    other["scenes"][2]["choices"][0]["label"] = json!("New wording");
    call(&mut db, "save", json!({"project":other}));
    let preview = call(&mut db, "mergePreview", json!({"project":mine}));
    let conflicts = preview["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 1);
    assert_eq!(
        conflicts[0]["path"],
        json!(["scenes", "street", "choices", "answer", "prior"])
    );
    assert_eq!(conflicts[0]["editable"], false);
    let merged = call(
        &mut db,
        "mergeApply",
        json!({"project":mine,"latestRevision":2,"resolutions":[{"id":conflicts[0]["id"],"side":"local"}]}),
    );
    let choice = &merged["scenes"][2]["choices"][0];
    assert_eq!(choice["label"], "New wording");
    assert_eq!(choice["once"], true);
    assert_eq!(choice["prior"], mine["scenes"][2]["choices"][0]["prior"]);
}

#[test]
fn concurrent_deletion_and_fresh_reference_resolve_together_in_either_direction() {
    for remove_locally in [true, false] {
        for keep in [true, false] {
            let mut db = Store::open(":memory:").unwrap();
            let mut base = project();
            base["scenes"][2]["choices"][0]["prior"] = prior("ask", true);
            let mut remove = call(&mut db, "save", json!({"project":base}));
            let mut keep_side = remove.clone();
            remove["scenes"][0]["choices"]
                .as_array_mut()
                .unwrap()
                .remove(1);
            remove["scenes"][2]["choices"][0]["label"] = json!("Independent edit");
            keep_side["scenes"][2]["choices"][0]["prior"] = prior("listen", true);
            let (mine, other) = if remove_locally {
                (&remove, &keep_side)
            } else {
                (&keep_side, &remove)
            };
            call(&mut db, "save", json!({"project":other}));
            let preview = call(&mut db, "mergePreview", json!({"project":mine}));
            assert_eq!(preview["conflicts"].as_array().unwrap().len(), 1);
            let conflict = &preview["conflicts"][0];
            assert_eq!(
                conflict["path"],
                json!(["scenes", "desk", "choices", "listen", "$references"])
            );
            let side = if keep == remove_locally {
                "latest"
            } else {
                "local"
            };
            let merged = call(
                &mut db,
                "mergeApply",
                json!({"project":mine,"latestRevision":2,"resolutions":[{"id":conflict["id"],"side":side}]}),
            );
            assert_eq!(
                merged["scenes"][0]["choices"].as_array().unwrap().len(),
                if keep { 4 } else { 3 }
            );
            let c = &merged["scenes"][2]["choices"][0];
            assert_eq!(c["label"], "Independent edit");
            assert_eq!(c["prior"], prior(if keep { "listen" } else { "ask" }, true));
        }
    }
}

fn topic_edit() -> Value {
    let mut reveal = choice("reveal", "cargo");
    reveal["prior"] = prior("tide", true);
    json!({"id":"p","revision":2,"requestId":uuid::Uuid::new_v4().to_string(),
    "conversation":{"sceneId":"desk",
     "menu":[{"add":{"id":"tide","label":"What time is high water?","target":"wharf","once":true,"condition":"","effect":""}},
         {"add":reveal},{"keep":{"id":"listen","once":true}},{"keep":{"id":"ask","once":false}},
         {"keep":{"id":"leave","once":false}},{"keep":{"id":"silent","once":false}},
         {"add":choice("finish","shore")}],
     "group":{"id":"sea","title":"By the quay"},
     "replies":[
         {"id":"wharf","title":"The tide","blockId":"line-wharf","text":"Three bells.","speaker":"pilot","back":{"id":"return1","label":"Ask again"}},
         {"id":"cargo","title":"The hold","blockId":"line-cargo","text":"The hatch opens.","speaker":"","back":{"id":"return2","label":"Ask again"}},
         {"id":"shore","title":"Go ashore","blockId":"line-shore","text":"","speaker":""}
     ]}})
}

#[test]
fn conversation_batches_preserve_original_routes_translations_and_the_rehearsed_path() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["characters"] =
        json!([{"id":"pilot","name":"Maël","color":"#578ccc","description":"Private biography"}]);
    p["scenes"][0]["section"] = json!("Arrival");
    p["scenes"][0]["notes"] = json!("Private instructions");
    p["scenes"][0]["blocks"][0]["meta"] =
        json!({"translations":{"fr":{"status":"final","text":"Table"}}});
    p["scenes"][0]["choices"][0]["translations"] =
        json!({"fr":{"status":"final","text":"Le bateau"}});
    p["scenes"][1]["blocks"].as_array_mut().unwrap().push(
        json!({"id":"distant","kind":"dialogue","speaker":"pilot","text":"The turning point"}),
    );
    call(&mut db, "save", json!({"project":p}));
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    let cards = |revision| json!({"id":"p","revision":revision,"offset":0,"conversation":true});
    let source = call(&mut db, "scriptCards", cards(2));
    assert_eq!(
        source["rows"][0]["scene"]["choices"][2]["prior"],
        prior("ask", true)
    );
    assert_eq!(source["rows"][1]["scene"]["firstSpeaker"], "pilot");
    assert_eq!(source["rows"][1]["scene"]["sourceBlockCount"], 2);
    for field in ["Private", "Le bateau", "Table", "turning point"] {
        assert!(!source.to_string().contains(field))
    }
    let search = |query: &str| json!({"id":"p","revision":2,"query":query,"on":"On","off":"Off","conversation":true});
    assert_eq!(
        call(&mut db, "scriptStructureSearch", search("maEl the turning"))["ids"],
        json!(["archive"])
    );
    assert_eq!(
        call(&mut db, "scriptStructureSearch", search("Private"))["ids"],
        json!([])
    );
    let edit = topic_edit();
    let saved = call(&mut db, "saveScriptCards", edit.clone());
    assert_eq!(saved["revision"], 3);
    assert_eq!(call(&mut db, "saveScriptCards", edit.clone()), saved);
    assert_eq!(
        db.call("saveScriptCards", topic_edit()).unwrap_err().code(),
        "conflict"
    );
    let board = call(&mut db, "scriptCards", cards(3));
    assert_eq!(board["total"], 7);
    assert_eq!(
        board["catalog"]["outline"][0]["children"][1]["kind"],
        "conversation"
    );
    assert_eq!(board["catalog"]["outline"][0]["children"][2]["id"], "shore");
    assert_eq!(board["rows"][1]["scene"]["blocks"][0]["kind"], "dialogue");
    assert_eq!(board["rows"][2]["scene"]["blocks"][0]["kind"], "action");
    let run = |path: Vec<&str>| json!({"id":"p","revision":3,"route":{"start":"desk","initial":[],"initialValues":{},"path":path}});
    let before = call(&mut db, "scriptPlay", run(vec![]));
    assert_eq!(
        before["frame"]["available"],
        json!(["tide", "listen", "ask", "silent", "finish"])
    );
    let path = ["tide", "return1"];
    let result = call(&mut db, "scriptPlay", run(path.to_vec()));
    assert_eq!(
        result["frame"]["available"],
        json!(["reveal", "listen", "ask", "silent", "finish"])
    );
    let full = call(&mut db, "compactScript", json!({"id":"p","revision":3}));
    assert_eq!(full["scenes"][0]["blocks"], p["scenes"][0]["blocks"]);
    assert_eq!(full["scenes"][0]["notes"], p["scenes"][0]["notes"]);
    assert_eq!(
        full["scenes"][0]["choices"][3]["translations"],
        p["scenes"][0]["choices"][0]["translations"]
    );
    assert_eq!(full["scenes"][0]["choices"][4]["prior"], prior("ask", true));
    assert_eq!(full["scenes"][1]["section"], "By the quay");
    assert_eq!(full["scenes"][3]["section"], "Arrival");
    assert_eq!(
        play(&mut db, &full, &path)["available"],
        result["frame"]["available"]
    );
    assert_eq!(
        db.call("saveScriptCards", edit).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn invalid_topics_cannot_remove_existing_choices_or_leave_half_a_conversation() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["characters"] = json!([{"id":"pilot","name":"Pilot","color":"#578ccc","description":""}]);
    call(&mut db, "save", json!({"project":p}));
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    for (path, bad) in [
        ("/conversation/menu/0/add/target", json!("end")),
        ("/conversation/menu/2/keep/id", json!("ask")),
        ("/conversation/replies/0/blockId", json!("line-desk")),
        ("/conversation/replies/1/id", json!("archive")),
        ("/conversation/replies/0/speaker", json!("unknown")),
        (
            "/conversation/menu/1/add/prior/tests/0/choice",
            json!("missing"),
        ),
        ("/conversation/replies/0/back/label", json!("  ")),
    ] {
        let mut q = topic_edit();
        *q.pointer_mut(path).unwrap() = bad;
        invalid(&mut db, "saveScriptCards", q);
    }
    let mut overwrite = topic_edit();
    overwrite["conversation"]["menu"]
        .as_array_mut()
        .unwrap()
        .remove(2);
    invalid(&mut db, "saveScriptCards", overwrite);
    let mut mixed = topic_edit();
    mixed["notes"] = json!([{"id":"desk","before":"","after":"new"}]);
    invalid(&mut db, "saveScriptCards", mixed);
    let result = call(&mut db, "compactScript", json!({"id":"p","revision":2}));
    assert_eq!(result["scenes"], p["scenes"]);
}
