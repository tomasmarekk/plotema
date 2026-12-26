use plotema_core::{Account, Role, Store, build_runtime};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

fn project() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Signals","startSceneId":"dock",
        "titlePage":{"contact":"PRIVATE contact","notes":"PRIVATE note"},
        "characters":[
            {"id":"a","name":"Ari","color":"#fedcba","description":"PRIVATE biography","profile":{"actor":"PRIVATE performer"}},
            {"id":"b","name":"Bo","color":"#fedcba","description":""},
            {"id":"unused","name":"PRIVATE extra","color":"#fedcba","description":""}
        ],
        "variables":[
            {"id":"n","name":"Count","description":"PRIVATE count","kind":"number","initial":1,"min":0,"max":5},
            {"id":"v","name":"Seen","description":"PRIVATE switch","kind":"switch","initial":0},
            {"id":"m","name":"Mood","description":"PRIVATE enum","kind":"enum","initial":0,"options":["Cold","Warm"]}
        ],
        "scenes":[
            {"id":"outside","title":"PRIVATE isolated","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[{"id":"secret","kind":"dialogue","text":"PRIVATE text","speaker":"unused"}],"choices":[]},
            {"id":"dock","title":"Departure","heading":"PRIVATE heading","synopsis":"PRIVATE plot","notes":"PRIVATE notes",
             "status":"draft","blocks":[
                {"id":"action","kind":"action","speaker":"","text":"Stage direction","timing":{"durationMs":1250,"gapMs":500},
                 "meta":{"translations":{"Pt-BR":{"text":"Action translation","status":"final"}}}},
                {"id":"line","kind":"dialogue","speaker":"a","text":"Ready?","timing":{"durationMs":3250,"gapMs":-250},
                 "meta":{"listener":"b","direction":"PRIVATE direction","assignee":"PRIVATE name","voice":"pickup",
                    "translations":{"PT-br":{"text":"Target","status":"final"},"fr":{"text":"PRIVATE draft","status":"review"}}}},
                {"id":"aside","kind":"parenthetical","speaker":"","text":"(quietly)"},
                {"id":"cut","kind":"transition","speaker":"","text":"CUT TO:"}
             ],
             "choices":[
                {"id":"stay","target":"dock","label":"Stay","condition":" !away ","effect":" visited ",
                  "translations":{"pt-BR":{"text":"Remain","status":"final"},"fr":{"text":"Stay translation","status":"final"}},
                  "logic":{"mode":"all","tests":[],"effects":[
                    {"variable":"n","op":"add","value":3},{"variable":"v","op":"toggle","value":0},
                    {"variable":"m","op":"set","value":1}]}},
                {"id":"leave","target":"end","label":"Leave","condition":"visited","effect":"!visited",
                  "translations":{"pt-br":{"text":"PRIVATE pending choice","status":"draft"}},
                  "logic":{"mode":"any","tests":[{"variable":"n","op":"ge","value":5},
                     {"variable":"m","op":"eq","value":1}],"effects":[]}},
                {"id":"alternate","target":"stop","label":"","condition":"","effect":"",
                   "translations":{"pt-br":{"text":"PRIVATE blank","status":"final"}}}
             ]},
            {"id":"end","title":"End","heading":"","synopsis":"","notes":"","status":"final","blocks":[],"choices":[]},
            {"id":"stop","title":"Stop","heading":"","synopsis":"","notes":"","status":"draft","blocks":[],
             "choices":[{"id":"return","target":"dock","label":"","condition":"away","effect":""}]}
        ]
    })
}

fn options() -> Value {
    json!({"startSceneId":"","reachableOnly":true,"audio":false,"directions":false,
           "locales":["pt-BR","FR"],"allowFallback":true,"requireFinal":true})
}

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn invalid(db: &mut Store, action: &str, payload: Value) {
    assert_eq!(db.call(action, payload).unwrap_err().code(), "invalid");
}

fn package(result: &Value) -> Value {
    serde_json::from_str(result["content"].as_str().unwrap()).unwrap()
}

fn build(p: &Value, opts: &Value) -> Value {
    build_runtime(json!({"project":p,"options":opts,"emit":true})).unwrap()
}

#[test]
fn a_playtest_note_must_match_its_own_visit_and_language_before_exposing_the_review() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project();
    let opts = options();
    let hash = build(&p, &opts)["report"]["sha256"].clone();
    let mut request = json!({"project":p,"options":opts,"path":["alternate"],"locale":"",
        "feedback":{"sha256":hash,"notes":[
            {"path":[],"locale":"pt-br","kind":"line","target":"line","tag":"question","body":"What target?"},
            {"path":["stay"],"locale":"pt-br","kind":"choice","target":"leave","tag":"problem","body":"Missing translation"}
        ]}
    });
    let result = call(&mut db, "runtimePlay", request.clone());
    assert_eq!(result["sceneId"], "stop");
    assert_eq!(result["contexts"][0]["sceneId"], "dock");
    assert_eq!(result["contexts"][0]["excerpt"], "Target");
    assert_eq!(result["contexts"][1]["excerpt"], "Leave");
    assert_eq!(result["contexts"][1]["fallback"], true);
    request["feedback"]["notes"][1]["path"] = json!([]);
    invalid(&mut db, "runtimePlay", request.clone());
    request["feedback"]["notes"][1]["path"] = json!(["stay"]);
    request["feedback"]["sha256"] = json!("foreign");
    invalid(&mut db, "runtimePlay", request);
}

fn with_objectives() -> Value {
    let mut p = project();
    p["objectives"] = json!([
        {"id":"line","title":"Catch the ferry","notes":"PRIVATE note","published":true,"characterId":"unused",
          "translations":{"PT-br":{"text":"A balsa","status":"final"},"fr":{"text":"PRIVATE title","status":"review"}},
          "stages":[
            {"id":"stay","title":"PRIVATE summary","notes":"PRIVATE stage","text":"Wait on shore","mode":"all","requires":[],"outcome":"active","trigger":{"kind":"scene","target":"dock"},
              "translations":{"pt-BR":{"text":"Espere","status":"final"},"FR":{"text":"Attendez","status":"final"}}},
            {"id":"depart","title":"PRIVATE final","notes":"","text":"Boarded","mode":"all","requires":["stay"],"outcome":"completed","trigger":{"kind":"choice","target":"leave"},
              "translations":{"PT-BR":{"text":"PRIVATE boarding","status":"draft"}}}
          ]},
        {"id":"draft","title":"PRIVATE objective","published":false,"notes":"PRIVATE notes",
          "stages":[{"id":"internal","title":"PRIVATE","notes":"","text":"PRIVATE journal","outcome":"active","mode":"any","requires":[],"trigger":{"kind":"scene","target":"dock"}},
          {"id":"unplaced","title":"PRIVATE","notes":"","text":"","outcome":"failed","mode":"all","requires":[]}]}
    ]);
    p
}

#[test]
fn journal_projection_keeps_only_explicit_text_and_selected_approved_locales() {
    let mut p = with_objectives();
    let opts = options();
    let result = build(&p, &opts);
    assert!(!result["content"].as_str().unwrap().contains("PRIVATE"));
    let doc = package(&result);
    assert_eq!(
        doc["objectives"],
        json!([
          {"id":"line","title":"Catch the ferry","translations":{"pt-br":"A balsa"},"stages":[
            {"id":"stay","text":"Wait on shore","mode":"all","requires":[],"outcome":"active","trigger":{"kind":"scene","target":"dock"},"translations":{"pt-br":"Espere","fr":"Attendez"}},
            {"id":"depart","text":"Boarded","mode":"all","requires":["stay"],"outcome":"completed","trigger":{"kind":"choice","target":"leave"}}
          ]}
        ])
    );
    assert_eq!(doc["strings"]["line"], "Ready?");
    assert_eq!(doc["strings"]["stay"], "Stay");
    assert_eq!(result["report"]["objectives"], 1);
    assert_eq!(result["report"]["stages"], 2);
    assert_eq!(
        result["report"]["coverage"],
        json!([
            {"locale":"pt-br","total":6,"translated":6,"final":4,"fallback":2},
            {"locale":"fr","total":6,"translated":4,"final":2,"fallback":4}
        ])
    );
    let issues = result["report"]["issues"].as_array().unwrap();
    assert!(issues.contains(
        &json!({"code":"unapproved","sceneId":"dock","objectiveId":"line","locale":"fr"})
    ));
    assert!(issues.contains(&json!({"code":"unapproved","sceneId":"dock","objectiveId":"line","stageId":"depart","locale":"pt-br"})));
    assert!(issues.contains(&json!({"code":"missing","sceneId":"dock","objectiveId":"line","stageId":"depart","locale":"fr"})));
    let mut strict = opts.clone();
    strict["allowFallback"] = json!(false);
    assert!(build(&p, &strict).get("content").is_none());
    let mut source = opts.clone();
    source["locales"] = json!([]);
    assert!(
        !package(&build(&p, &source))["objectives"]
            .to_string()
            .contains("translations")
    );
    p["objectives"][0]["published"] = json!(false);
    assert_eq!(build(&p, &opts), build(&project(), &opts));
}

#[test]
fn editor_and_runtime_interleave_choice_and_destination_on_the_same_step() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = with_objectives();
    let opts = options();
    let path = json!(["stay", "stay", "leave"]);
    let editor = call(&mut db, "play", json!({"project":p,"path":path}));
    assert_eq!(editor["journal"].as_array().unwrap().len(), 3);
    assert_eq!(editor["journal"][1]["stageId"], "internal");
    let fr = call(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":opts,"path":path,"locale":"fr"}),
    );
    assert_eq!(
        fr["journal"],
        json!([
            {"objectiveId":"line","stageId":"stay","text":"Attendez","title":"Catch the ferry","outcome":"active","step":0},
            {"objectiveId":"line","stageId":"depart","text":"Boarded","title":"Catch the ferry","outcome":"completed","step":3}
        ])
    );
    let pt = call(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":opts,"path":path,"locale":"pt-BR"}),
    );
    assert_eq!(pt["journal"][0]["title"], "A balsa");
    assert_eq!(pt["journal"][0]["text"], "Espere");
    p["objectives"].as_array_mut().unwrap().pop();
    for path in [json!([]), json!(["stay"]), path, json!(["alternate"])] {
        let expected = call(&mut db, "play", json!({"project":p,"path":path}));
        let shipped = call(
            &mut db,
            "runtimePlay",
            json!({"project":p,"options":opts,"path":path,"locale":""}),
        );
        assert_eq!(shipped["journal"], expected["journal"]);
    }
    p["objectives"][0]["published"] = json!(false);
    assert!(
        call(
            &mut db,
            "runtimePlay",
            json!({"project":p,"options":opts,"path":[],"locale":""})
        )
        .get("journal")
        .is_none()
    );
    assert!(
        call(&mut db, "play", json!({"project":project(),"path":[]}))
            .get("journal")
            .is_none()
    );
}

#[test]
fn reachable_only_prunes_dependent_stages_without_unlocking_new_routes() {
    let mut p = with_objectives();
    let stages = &mut p["objectives"][0]["stages"];
    stages.as_array_mut().unwrap().pop();
    for (id, scene, mode, requires) in [
        ("hidden", "outside", "all", json!([])),
        ("both", "dock", "all", json!(["stay", "hidden"])),
        ("one", "dock", "any", json!(["stay", "hidden"])),
        ("none", "dock", "any", json!(["both", "hidden"])),
        ("chained", "end", "all", json!(["none"])),
    ] {
        stages.as_array_mut().unwrap().push(json!({"id":id,"title":"stage","text":id,"notes":"","trigger":{"kind":"scene","target":scene},"mode":mode,"outcome":"active","requires":requires}));
    }
    let opts = options();
    let doc = package(&build(&p, &opts));
    let stages = doc["objectives"][0]["stages"].as_array().unwrap();
    assert_eq!(stages.len(), 2);
    assert_eq!(stages[1]["id"], "one");
    assert_eq!(stages[1]["requires"], json!(["stay"]));
    let mut all = opts.clone();
    all["reachableOnly"] = json!(false);
    assert_eq!(build(&p, &all)["report"]["stages"], 6);
    let mut only_end = opts.clone();
    only_end["startSceneId"] = json!("end");
    assert!(package(&build(&p, &only_end)).get("objectives").is_none());
}

#[test]
fn incomplete_published_journal_or_excessive_title_expansion_blocks_emission() {
    let mut p = with_objectives();
    p["objectives"][1]["published"] = json!(true);
    p["objectives"][0]["stages"][1]["text"] = json!("  ");
    p["objectives"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"empty","title":"Empty","notes":"","published":true,"stages":[]}));
    let result = build(&p, &options());
    assert_eq!(result["report"]["blocked"], true);
    assert!(result.get("content").is_none());
    let issues = result["report"]["issues"].as_array().unwrap();
    for issue in [
        json!({"code":"objectiveTrigger","sceneId":"","objectiveId":"empty"}),
        json!({"code":"objectiveTrigger","sceneId":"","objectiveId":"draft","stageId":"unplaced"}),
        json!({"code":"objectiveText","sceneId":"dock","objectiveId":"line","stageId":"depart"}),
    ] {
        assert!(issues.contains(&issue), "{issue}");
    }
    let mut large = with_objectives();
    let goal = &mut large["objectives"][0];
    goal["translations"] = json!({"pt-br":{"text":"a".repeat(65536),"status":"final"}});
    let stage = goal["stages"][0].clone();
    goal["stages"] = (0..129)
        .map(|id| {
            let mut s = stage.clone();
            s["id"] = json!(format!("item{id}"));
            s
        })
        .collect();
    let result = build(&large, &options());
    assert_eq!(result["report"]["blocked"], true);
    assert!(
        result["report"]["issues"]
            .as_array()
            .unwrap()
            .contains(&json!({"code":"objectiveLimit","sceneId":"","objectiveId":"line"}))
    );
    assert!(result.get("content").is_none());
}

#[test]
fn package_is_deterministic_private_and_matches_the_report_and_cli_boundary() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project();
    let opts = options();
    let result = build(&p, &opts);
    let mut req = json!({"project":p,"options":opts,"emit":true});
    assert_eq!(call(&mut db, "runtimeBuild", req.clone()), result);
    req["emit"] = json!(false);
    let preview = call(&mut db, "runtimeBuild", req);
    assert_eq!(preview, json!({"report":result["report"]}));
    let report = &result["report"];
    let json = result["content"].as_str().unwrap();
    let digest = Sha256::digest(json.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect::<Vec<_>>()
        .join("");
    assert_eq!(report["bytes"], json.len());
    assert_eq!(report["sha256"], digest);
    assert_eq!(report["blocked"], false);
    assert_eq!(report["scenes"], 3);
    assert_eq!(report["excluded"], 1);
    assert_eq!(report["characters"], 2);
    assert_eq!(report["dialogue"], 1);
    assert_eq!(report["lines"], 1);
    assert_eq!(report["choices"], 4);
    assert_eq!(report["audio"], 0);
    assert_eq!(
        report["coverage"],
        json!([
            {"locale":"pt-br","total":3,"translated":3,"final":2,"fallback":1},
            {"locale":"fr","total":3,"translated":2,"final":1,"fallback":2}
        ])
    );
    for hidden in [
        "PRIVATE",
        "Stage direction",
        "quietly",
        "CUT TO:",
        "voice",
        "pickup",
        "description",
        "notes",
        "status",
        "assignee",
        "heading",
        "profile",
    ] {
        assert!(!json.contains(hidden), "exposed {hidden}");
    }
    let doc = package(&result);
    assert_eq!(doc["format"], "plotema-runtime-1");
    assert_eq!(doc["startSceneId"], "dock");
    assert_eq!(doc["projectId"], "p");
    assert_eq!(
        doc["characters"],
        json!([{"id":"a","name":"Ari"},{"id":"b","name":"Bo"}])
    );
    assert_eq!(
        doc["scenes"][0]["lines"],
        json!([{"id":"line","kind":"dialogue","speaker":"a","listener":"b","startMs":1500,"durationMs":3250}])
    );
    assert_eq!(doc["scenes"][0]["choices"][0]["condition"], "!away");
    assert_eq!(
        doc["strings"],
        json!({"line":"Ready?","stay":"Stay","leave":"Leave","alternate":"","return":""})
    );
    assert_eq!(
        doc["translations"],
        json!({"pt-br":{"line":"Target","stay":"Remain"},"fr":{"stay":"Stay translation"}})
    );
    let mut reversed = opts.clone();
    reversed["locales"] = json!(["fr", "PT-br"]);
    assert_eq!(build(&p, &reversed)["content"], result["content"]);
}

#[test]
fn runtime_player_matches_editor_for_flags_typed_logic_loops_endings_and_blocked_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project();
    let opts = options();
    for (path, status) in [
        (json!([]), "playing"),
        (json!(["stay"]), "playing"),
        (json!(["stay", "stay"]), "playing"),
        (json!(["stay", "stay", "leave"]), "ending"),
        (json!(["alternate"]), "blocked"),
    ] {
        let expected = call(&mut db, "play", json!({"project":p,"path":path}));
        let actual = call(
            &mut db,
            "runtimePlay",
            json!({"project":p,"options":opts,"path":path,"locale":"pt-bR"}),
        );
        for field in ["sceneId", "flags", "values", "available"] {
            assert_eq!(actual[field], expected[field], "{field} at {path}");
        }
        assert_eq!(actual["status"], status);
        if path == json!([]) {
            assert_eq!(
                actual["choices"],
                json!([
                    {"id":"stay","text":"Remain","target":"dock","fallback":false},
                    {"id":"leave","text":"Leave","target":"end","fallback":true},
                    {"id":"alternate","text":"","target":"stop","fallback":false}
                ])
            );
            assert_eq!(
                actual["lines"],
                json!([
                    {"id":"line","text":"Target","kind":"dialogue","speaker":"a","listener":"b",
                     "startMs":1500,"durationMs":3250,"fallback":false}
                ])
            );
        }
    }
    for path in [
        json!(["leave"]),
        json!(["alternate", "return"]),
        json!(["unknown"]),
        json!(["stay", "leave", "stay"]),
    ] {
        invalid(
            &mut db,
            "runtimePlay",
            json!({"project":p,"options":opts,"path":path,"locale":""}),
        );
    }
    invalid(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":opts,"path":[],"locale":"it"}),
    );
    let source = call(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":opts,"path":[],"locale":""}),
    );
    assert_eq!(source["lines"][0]["text"], "Ready?");
    assert_eq!(source["lines"][0]["fallback"], false);
}

#[test]
fn strict_coverage_and_explicit_fallback_apply_to_all_selected_text_kinds() {
    let mut opts = options();
    opts["allowFallback"] = json!(false);
    let p = project();
    let blocked = build(&p, &opts);
    assert_eq!(blocked["report"]["blocked"], true);
    assert_eq!(blocked["report"]["bytes"], 0);
    assert_eq!(blocked["report"]["sha256"], "");
    assert!(blocked.get("content").is_none());
    assert_eq!(
        blocked["report"]["issues"],
        json!([
            {"code":"unapproved","sceneId":"dock","lineId":"line","locale":"fr"},
            {"code":"unapproved","sceneId":"dock","lineId":"leave","locale":"pt-br"},
            {"code":"missing","sceneId":"dock","lineId":"leave","locale":"fr"}
        ])
    );
    let mut db = Store::open(":memory:").unwrap();
    invalid(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":opts,"path":[],"locale":""}),
    );
    opts["requireFinal"] = json!(false);
    opts["locales"] = json!(["PT-BR"]);
    let loose = build(&p, &opts);
    assert_eq!(loose["report"]["issues"], json!([]));
    assert_eq!(
        package(&loose)["translations"]["pt-br"]["leave"],
        "PRIVATE pending choice"
    );
    opts["directions"] = json!(true);
    opts["allowFallback"] = json!(true);
    let all = build(&p, &opts);
    assert_eq!(all["report"]["lines"], 4);
    assert_eq!(
        all["report"]["coverage"],
        json!([{"locale":"pt-br","total":6,"translated":4,"final":3,"fallback":2}])
    );
    assert_eq!(
        package(&all)["translations"]["pt-br"]["action"],
        "Action translation"
    );
    assert_eq!(package(&all)["scenes"][0]["lines"][1]["startMs"], 1500);
}

#[test]
fn entry_override_controls_scope_and_included_omissions_are_reported() {
    let mut p = project();
    p["scenes"][0]["omitted"] = json!(true);
    p["scenes"][0]["productionNumber"] = json!("01");
    let mut opts = options();
    opts["startSceneId"] = json!("outside");
    opts["locales"] = json!([]);
    let result = build(&p, &opts);
    assert_eq!(
        result["report"]["issues"],
        json!([{"code":"omitted","sceneId":"outside"}])
    );
    assert_eq!(result["report"]["excluded"], 3);
    assert_eq!(
        package(&result)["strings"],
        json!({"secret":"PRIVATE text"})
    );
    opts["reachableOnly"] = json!(false);
    let result = build(&p, &opts);
    assert_eq!(result["report"]["excluded"], 0);
    assert_eq!(result["report"]["scenes"], 4);
    assert_eq!(package(&result)["startSceneId"], "outside");
    let mut db = Store::open(":memory:").unwrap();
    let frame = call(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":opts,"locale":"","path":[]}),
    );
    assert_eq!(frame["sceneId"], "outside");
    assert_eq!(frame["status"], "ending");
    opts["startSceneId"] = json!("missing");
    invalid(
        &mut db,
        "runtimeBuild",
        json!({"project":p,"options":opts,"emit":false}),
    );
}

#[test]
fn audio_is_an_opt_in_reference_without_storage_paths_or_bytes() {
    let mut p = project();
    let hash = "a".repeat(64);
    p["assets"] = json!([{"id":"audiofile","name":"PRIVATE.clip","description":"PRIVATE metadata","mime":"audio/wav","bytes":123,"hash":hash}]);
    let blocks = &mut p["scenes"][1]["blocks"];
    blocks[0]["timing"]["audioId"] = json!("audiofile");
    blocks[1]["timing"]["audioId"] = json!("audiofile");
    blocks[1]["timing"]["offsetMs"] = json!(170);
    let mut opts = options();
    assert!(
        !build(&p, &opts)["content"]
            .as_str()
            .unwrap()
            .contains(&hash)
    );
    opts["audio"] = json!(true);
    opts["directions"] = json!(true);
    let result = build(&p, &opts);
    assert_eq!(result["report"]["audio"], 1);
    let doc = package(&result);
    assert_eq!(
        doc["scenes"][0]["lines"][0]["audio"],
        json!({"hash":hash,"mime":"audio/wav","offsetMs":0})
    );
    assert_eq!(
        doc["scenes"][0]["lines"][1]["audio"],
        json!({"hash":hash,"mime":"audio/wav","offsetMs":170})
    );
    for hidden in ["PRIVATE", "audiofile", "bytes", "offset_ms"] {
        assert!(!result["content"].as_str().unwrap().contains(hidden));
    }
}

#[test]
fn delivery_checks_each_spoken_line_and_filters_only_its_audio_reference() {
    let mut p = project();
    let hash = "b".repeat(64);
    p["assets"] = json!([{"id":"mic","name":"source.wav","description":"","mime":"audio/wav","bytes":180,"hash":hash}]);
    let blocks = &mut p["scenes"][1]["blocks"];
    blocks[0]["timing"]["audioId"] = json!("mic");
    blocks[1]["timing"]["audioId"] = json!("mic");
    blocks[1]["timing"]["offsetMs"] = json!(90);
    for (id, text, voice, linked) in [
        ("other", "Again", "recorded", true),
        ("open", "Wait", "pending", true),
        ("unlinked", "Enough", "recorded", false),
        ("silent", "   ", "recorded", false),
    ] {
        let mut block =
            json!({"id":id,"kind":"dialogue","speaker":"a","text":text,"meta":{"voice":voice}});
        if linked {
            block["timing"] = json!({"audioId":"mic"});
        }
        blocks.as_array_mut().unwrap().push(block);
    }
    let mut opts = options();
    opts["locales"] = json!([]);
    assert!(build(&p, &opts)["report"].get("voice").is_none());
    opts["audio"] = json!(true);
    opts["directions"] = json!(true);
    let legacy = build(&p, &opts);
    let mut expected = package(&legacy);
    let lines = &mut expected["scenes"][0]["lines"];
    assert_eq!(lines[1]["audio"]["offsetMs"], 90);
    assert_eq!(lines[5]["audio"]["hash"], hash);
    for n in [1, 5] {
        lines[n].as_object_mut().unwrap().remove("audio");
    }
    opts["audioPolicy"] = json!("recorded");
    let result = build(&p, &opts);
    assert_eq!(
        package(&result),
        expected,
        "keep directions, wording, durations and the shared recorded clip"
    );
    let report = &result["report"];
    assert_eq!(report["audio"], 1);
    assert_eq!(
        report["voice"],
        json!({"ready":1,"total":4,"pending":1,"missing":1,"pickup":1})
    );
    assert_eq!(report["blocked"], false);
    for (code, line) in [
        ("voicePickup", "line"),
        ("voicePending", "open"),
        ("voiceMissing", "unlinked"),
    ] {
        assert!(
            report["issues"]
                .as_array()
                .unwrap()
                .contains(&json!({"code":code,"lineId":line,"sceneId":"dock"}))
        );
    }
    opts["audioPolicy"] = json!("complete");
    let strict = build(&p, &opts);
    assert_eq!(strict["report"]["voice"], report["voice"]);
    assert_eq!(strict["report"]["blocked"], true);
    assert_eq!(strict["report"]["sha256"], "");
    assert!(strict.get("content").is_none());
    let mut db = Store::open(":memory:").unwrap();
    invalid(
        &mut db,
        "runtimePlay",
        json!({"project":p,"options":opts,"path":[],"locale":""}),
    );
    let blocks = &mut p["scenes"][1]["blocks"];
    for n in [1, 5, 6] {
        blocks[n]["meta"]["voice"] = json!("recorded");
        blocks[n]["timing"]["audioId"] = json!("mic");
    }
    let ready = build(&p, &opts);
    assert_eq!(ready["report"]["voice"]["ready"], 4);
    assert_eq!(ready["report"]["audio"], 1);
    assert_eq!(
        package(&ready)["scenes"][0]["lines"][1]["audio"]["offsetMs"],
        90
    );
    opts["reachableOnly"] = json!(false);
    let outside = build(&p, &opts);
    assert_eq!(outside["report"]["voice"]["missing"], 1);
    assert!(outside.get("content").is_none());
}

#[test]
fn strict_audio_cannot_fall_back_or_disappear_behind_other_notes() {
    let mut p = project();
    p["scenes"][1]["blocks"] = Value::Array(
        (0..530)
            .map(|n| json!({"id":format!("blank{n}"), "kind":"dialogue","speaker":"a","text":""}))
            .collect(),
    );
    p["scenes"][1]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"last","kind":"dialogue","speaker":"a","text":"Once more","meta":{"voice":"pickup"}
        }));
    let mut opts = options();
    opts["audioPolicy"] = json!("complete");
    assert!(build_runtime(json!({"project":p,"options":opts,"emit":true})).is_err());
    opts["audio"] = json!(true);
    let result = build(&p, &opts);
    let report = &result["report"];
    assert!(result.get("content").is_none());
    assert_eq!(report["blocked"], true);
    assert_eq!(report["truncated"], true);
    assert_eq!(report["voice"]["pickup"], 1);
    assert_eq!(
        report["issues"][499],
        json!({"sceneId":"dock","lineId":"last","code":"voicePickup"})
    );
    opts["audioPolicy"] = json!("typo");
    assert!(build_runtime(json!({"project":p,"options":opts,"emit":false})).is_err());
}

#[test]
fn warnings_do_not_block_but_invalid_conditions_block_even_beyond_the_issue_cap() {
    let mut p = project();
    let mut opts = options();
    opts["locales"] = json!([]);
    p["scenes"][1]["blocks"][1]["speaker"] = json!("");
    p["scenes"][1]["blocks"][1]["text"] = json!(" \r\n");
    let result = build(&p, &opts);
    assert_eq!(result["report"]["blocked"], false);
    assert_eq!(
        result["report"]["issues"],
        json!([
            {"code":"speaker","sceneId":"dock","lineId":"line"},
            {"code":"empty","sceneId":"dock","lineId":"line"}
        ])
    );
    p["scenes"][1]["choices"][0]["condition"] = json!("not a flag");
    let result = build(&p, &opts);
    assert_eq!(result["report"]["issues"][2]["code"], "flag");
    p["scenes"][1]["blocks"] = Value::Array(
        (0..600)
            .map(|i| {
                json!({
                    "id":format!("n-{i}"),"kind":"dialogue","text":"Hello","speaker":""
                })
            })
            .collect(),
    );
    opts["locales"] = json!(["it"]);
    let result = build(&p, &opts);
    assert_eq!(result["report"]["issues"].as_array().unwrap().len(), 500);
    assert_eq!(result["report"]["coverage"][0]["fallback"], 602);
    assert_eq!(result["report"]["issues"][499]["code"], "flag");
    assert_eq!(result["report"]["truncated"], true);
    assert_eq!(result["report"]["blocked"], true);
    assert!(result.get("content").is_none());
}

#[test]
fn invalid_locales_and_malformed_choice_translations_are_rejected() {
    let mut db = Store::open(":memory:").unwrap();
    for bad in [
        json!(["a"]),
        json!(["fr", "FR"]),
        json!(["pt_br"]),
        json!([""]),
        json!(vec!["nl"; 17]),
    ] {
        let mut opts = options();
        opts["locales"] = bad;
        invalid(
            &mut db,
            "runtimeBuild",
            json!({"project":project(),"options":opts,"emit":true}),
        );
    }
    let draft = json!({"text":"Draft","status":"draft"});
    let many = (0..129)
        .map(|i| (format!("en-{i}"), draft.clone()))
        .collect::<serde_json::Map<_, _>>();
    for targets in [
        json!({"PT-br":draft,"pt-BR":draft}),
        json!({"1":draft}),
        json!({"fr":{"text":"a".repeat(65537),"status":"final"}}),
        json!({"fr":{"text":"word","status":"other"}}),
        Value::Object(many),
    ] {
        let mut p = project();
        p["scenes"][1]["choices"][0]["translations"] = targets;
        invalid(&mut db, "save", json!({"project":p}));
        invalid(
            &mut db,
            "runtimeBuild",
            json!({"project":p,"options":options(),"emit":true}),
        );
    }
}

#[test]
fn choice_translations_roundtrip_through_project_snapshots_and_selective_restore() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = call(&mut db, "save", json!({"project":project()}));
    let text = call(&mut db, "export", json!({"project":p,"format":"json"}));
    let imported = call(&mut db, "import", json!({"format":"json","text":text}));
    assert_eq!(imported["scenes"], p["scenes"]);
    let text = "Updated\nlabel";
    p["scenes"][1]["choices"][0]["translations"] = json!({"PT-br":{"text":text,"status":"final"}});
    p["scenes"][1]["choices"][0]["label"] = json!("Remain here");
    call(&mut db, "save", json!({"project":p}));
    let history = call(
        &mut db,
        "lineHistory",
        json!({"id":"p","revision":2,"lineId":"stay"}),
    );
    assert_eq!(
        history["entries"][0]["changes"],
        json!(["text", "translations"])
    );
    assert_eq!(
        history["entries"][0]["line"]["translations"]["PT-br"]["text"],
        text
    );
    let current = call(
        &mut db,
        "restoreText",
        json!({"id":"p","revision":2,"lineId":"stay","fromRevision":1}),
    );
    let c = &current["scenes"][1]["choices"][0];
    assert_eq!(c["label"], "Stay");
    assert_eq!(
        c["translations"]["PT-br"],
        json!({"text":text,"status":"review"})
    );
    let translated = call(
        &mut db,
        "restoreText",
        json!({"id":"p","revision":3,"lineId":"stay","fromRevision":1,"locale":"pt-BR"}),
    );
    let c = &translated["scenes"][1]["choices"][0];
    assert_eq!(
        c["translations"],
        json!({"PT-br":{"text":"Remain","status":"review"}})
    );
    assert_eq!(c["logic"], p["scenes"][1]["choices"][0]["logic"]);
}

#[test]
fn merge_locales_match_case_insensitively_and_stale_approval_does_not_ship() {
    let mut db = Store::open(":memory:").unwrap();
    let mut local = call(&mut db, "save", json!({"project":project()}));
    let mut latest = local.clone();
    local["scenes"][1]["choices"][0]["label"] = json!("Wait");
    latest["scenes"][1]["choices"][0]["translations"]["fr"]["text"] =
        json!("Target for old wording");
    call(&mut db, "save", json!({"project":latest}));
    let req = json!({"project":local,"latestRevision":2});
    let preview = call(&mut db, "mergePreview", req.clone());
    assert_eq!(preview["conflicts"], json!([]));
    assert_eq!(
        preview["notices"],
        json!([{"lineId":"stay","status":false,"pickup":false,"locales":["fr","pt-BR"]}])
    );
    let mut merged = call(&mut db, "mergeApply", req);
    let result = build(&merged, &options());
    assert!(package(&result)["translations"]["fr"].get("stay").is_none());
    let mut local = merged.clone();
    local["scenes"][1]["choices"][0]["translations"] =
        json!({"PT-Br":{"text":"L","status":"review"}});
    merged["scenes"][1]["choices"][0]["translations"]["pt-BR"]["text"] = json!("R");
    call(&mut db, "save", json!({"project":merged}));
    let preview = call(
        &mut db,
        "mergePreview",
        json!({"project":local,"latestRevision":4}),
    );
    assert_eq!(preview["conflicts"].as_array().unwrap().len(), 1);
    assert_eq!(
        preview["conflicts"][0]["path"],
        json!([
            "scenes",
            "dock",
            "choices",
            "stay",
            "translations",
            "pt-BR",
            "text"
        ])
    );
    assert_eq!(preview["conflicts"][0]["editable"], true);
}

#[test]
fn building_and_replaying_require_editor_permissions_even_with_a_supplied_project() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    let p = project();
    let requests = [
        (
            "runtimeBuild",
            json!({"project":p,"options":options(),"emit":true}),
        ),
        (
            "runtimePlay",
            json!({"project":p,"options":options(),"locale":"fr","path":[]}),
        ),
    ];
    for (action, req) in &requests {
        assert_eq!(
            db.workspace_call(Some(&users[2]), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(&users[0], &users, "save", json!({"project":p}))
        .unwrap();
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        db.managed_call(&users[0],&users,"updateProjectAccess",json!({
            "id":"p","version":version,"owner":"admin","members":[{"username":"writer","access":access}]
        })).unwrap();
        for (action, req) in &requests {
            let result = db.managed_call(&users[1], &users, action, req.clone());
            if access == "editor" {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code(), "forbidden");
            }
        }
    }
    db.managed_call(&users[0], &users, "archive", json!({"id":"p","revision":1}))
        .unwrap();
    for (action, req) in requests {
        assert_eq!(
            db.managed_call(&users[0], &users, action, req)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn updates_only_deliver_changes_between_authorized_saved_exports() {
    let accounts = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("guest", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    let first = call(&mut db, "save", json!({"project":project()}));
    let mut edited = first.clone();
    edited["scenes"][1]["blocks"][1]["text"] = json!("Ready to board?");
    let current = call(&mut db, "save", json!({"project":edited}));
    let before = build(&first, &options());
    let after = build(&current, &options());
    let request = json!({"id":"p","fromRevision":1,"revision":2,"options":options(),
        "sha256":after["report"]["sha256"],"emit":true});
    let mut preview = request.clone();
    preview["emit"] = json!(false);
    let report = call(&mut db, "runtimeUpdate", preview);
    assert_eq!(report["status"], "ready");
    assert_eq!(report["baseSha256"], before["report"]["sha256"]);
    assert_eq!(report["targetBytes"], after["report"]["bytes"]);
    assert!(report.get("content").is_none());
    for (key, wrong) in [("sha256", json!("old")), ("revision", json!(3))] {
        let mut stale = request.clone();
        stale[key] = wrong;
        assert_eq!(
            db.call("runtimeUpdate", stale).unwrap_err().code(),
            "conflict"
        );
    }
    for rev in [0, 2, 3] {
        let mut unordered = request.clone();
        unordered["fromRevision"] = json!(rev);
        invalid(&mut db, "runtimeUpdate", unordered);
    }
    assert_eq!(
        db.workspace_call(Some(&accounts[3]), "runtimeUpdate", request.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let acl = db
        .managed_call(&accounts[0], &accounts, "projectAccess", json!({"id":"p"}))
        .unwrap();
    db.managed_call(&accounts[0],&accounts,"updateProjectAccess",json!({
        "id":"p","version":acl["version"],"owner":"owner","members":[{"username":"writer","access":"editor"},{"username":"guest","access":"reviewer"}]
    })).unwrap();
    for user in &accounts[2..] {
        assert_eq!(
            db.managed_call(user, &accounts, "runtimeUpdate", request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    let result = db
        .managed_call(&accounts[1], &accounts, "runtimeUpdate", request)
        .unwrap();
    let update = result["content"].as_str().unwrap();
    assert!(!update.contains("PRIVATE"));
    assert_eq!(report["updateBytes"], update.len());
    let (bytes, _) = plotema_runtime::update::apply(
        before["content"].as_str().unwrap().as_bytes(),
        update.as_bytes(),
    )
    .unwrap();
    assert_eq!(bytes, after["content"].as_str().unwrap().as_bytes());
}

#[test]
fn an_unbuildable_baseline_never_changes_the_selected_export_options() {
    let mut db = Store::open(":memory:").unwrap();
    let mut previous = call(&mut db, "save", json!({"project":project()}));
    previous["scenes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"new","title":"New entry",
        "heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]}));
    let current = call(&mut db, "save", json!({"project":previous}));
    let mut opts = options();
    opts["startSceneId"] = json!("new");
    let after = build(&current, &opts);
    let request = json!({"id":"p","fromRevision":1,"revision":2,"options":opts,
        "sha256":after["report"]["sha256"],"emit":true});
    assert_eq!(
        call(&mut db, "runtimeUpdate", request),
        json!({"status":"baseBlocked"})
    );
}

#[test]
fn a_small_export_recommends_the_full_file_without_emitting_a_larger_update() {
    let mut db = Store::open(":memory:").unwrap();
    let mut script = project();
    script["startSceneId"] = json!("end");
    script["variables"] = json!([]);
    let ending = script["scenes"][2].clone();
    script["scenes"] = json!([ending]);
    let mut first = call(&mut db, "save", json!({"project":script}));
    first["scenes"][0]["notes"] = json!("Internal note");
    let latest = call(&mut db, "save", json!({"project":first}));
    let mut opts = options();
    opts["locales"] = json!([]);
    let hash = build(&latest, &opts)["report"]["sha256"].clone();
    let result = call(
        &mut db,
        "runtimeUpdate",
        json!({
            "id":"p","fromRevision":1,"revision":2,"sha256":hash,"options":opts,"emit":true
        }),
    );
    assert_eq!(result["status"], "full");
    assert!(result["updateBytes"].as_u64().unwrap() >= result["targetBytes"].as_u64().unwrap());
    assert!(result.get("content").is_none());
}

fn script_export(db: &mut Store, revision: i64, opts: &Value) -> Value {
    call(
        db,
        "scriptRuntimeBuild",
        json!({"id":"p","revision":revision,"options":opts,"emit":true}),
    )
}

#[test]
fn dubbed_coverage_counts_final_spoken_lines_in_scope_without_shipping_their_audio() {
    let mut db = Store::open(":memory:").unwrap();
    let mut clip = call(
        &mut db,
        "putAsset",
        json!({"mime":"audio/wav","base64":"UklGRjAwMDBXQVZFAQ=="}),
    );
    clip["id"] = json!("private-dub");
    clip["name"] = json!("Booth.wav");
    clip["description"] = json!("");
    let mut p = project();
    p["assets"] = json!([clip]);
    let meta = &mut p["scenes"][1]["blocks"][1]["meta"];
    for locale in ["it", "es", "de"] {
        meta["translations"][locale] = json!({"text":"Ready","status":"final"});
    }
    let recorded = json!({"voice":"recorded","audioId":"private-dub"});
    meta["voiceTracks"] = json!({
        "pt-br":recorded,"fr":recorded,"pt":recorded,
        "it":{"voice":"pickup","audioId":"private-dub"},
        "es":{"voice":"recorded"},"de":{"audioId":"private-dub"}
    });
    p["scenes"][0]["blocks"][0]["meta"] = json!({
        "translations":{"pt-BR":{"text":"Fora","status":"final"},"fr":{"text":"Dehors","status":"final"}},
        "voiceTracks":{"pt-br":recorded,"fr":recorded}
    });
    let mut p = call(&mut db, "save", json!({"project":p}));
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    p["revision"] = json!(2);
    let mut compare = |opts: &Value| {
        let full = build(&p, opts);
        let paged = script_export(&mut db, 2, opts);
        assert_eq!(paged["report"], full["report"]);
        assert_eq!(paged["content"], full["content"]);
        full
    };
    let mut opts = options();
    opts["locales"] = json!(["pt-BR", "FR", "pt", "it", "es", "de"]);
    // A draft may ship as text but cannot qualify its performance.
    opts["requireFinal"] = json!(false);
    let silent = compare(&opts);
    for row in silent["report"]["coverage"].as_array().unwrap() {
        assert!(row.get("dubbed").is_none());
    }
    opts["audio"] = json!(true);
    let branch = compare(&opts);
    opts["reachableOnly"] = json!(false);
    let with = compare(&opts);
    for (report, extra) in [(&branch["report"], 0), (&with["report"], 1)] {
        assert_eq!(report["voice"]["total"], 1 + extra);
        assert_eq!(report["voice"]["pickup"], 1);
        let coverage = report["coverage"].as_array().unwrap();
        assert_eq!(coverage.len(), 6);
        for (row, count) in coverage.iter().zip([1 + extra, extra, 0, 0, 0, 0]) {
            assert_eq!(row["dubbed"], count, "{}", row["locale"]);
        }
    }
    for (scene, block) in [(0, 0), (1, 1)] {
        let meta = &mut p["scenes"][scene]["blocks"][block]["meta"];
        meta.as_object_mut().unwrap().remove("voiceTracks");
    }
    let without = build(&p, &opts);
    assert_eq!(with["content"], without["content"]);
    assert_eq!(with["report"]["sha256"], without["report"]["sha256"]);
    assert_eq!(with["report"]["voice"], without["report"]["voice"]);
    assert_eq!(with["report"]["audio"], 0);
    let content = with["content"].as_str().unwrap();
    let hash = clip["hash"].as_str().unwrap();
    for hidden in ["voiceTracks", "private-dub", "Booth.wav", hash] {
        assert!(!content.contains(hidden));
    }
}

#[test]
fn paged_build_and_simulation_match_the_same_full_revision_in_every_scope() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = call(&mut db, "save", json!({"project":with_objectives()}));
    call(&mut db, "expandScript", json!({"id":"p","revision":1}));
    p["revision"] = json!(2);
    let list = call(
        &mut db,
        "scriptCards",
        json!({"id":"p","revision":2,"offset":0,"delivery":true}),
    );
    let dock = &list["rows"][1];
    assert_eq!(dock["scene"]["blocks"], json!([]));
    assert!(dock["locales"].as_array().unwrap().contains(&json!("fr")));
    for word in [
        "PRIVATE notes",
        "PRIVATE draft",
        "PRIVATE performer",
        "PRIVATE biography",
        "PRIVATE name",
        "PRIVATE switch",
        "Ready?",
        "Remain",
    ] {
        assert!(!list.to_string().contains(word), "{word}");
    }
    let opts = options();
    for (field, setting) in [
        ("directions", true),
        ("reachableOnly", false),
        ("requireFinal", false),
        ("allowFallback", false),
        ("directions", false),
    ] {
        let mut o = opts.clone();
        o[field] = json!(setting);
        let expected = build(&p, &o);
        let preview = call(
            &mut db,
            "scriptRuntimeBuild",
            json!({"id":"p","revision":2,"options":o,"emit":false}),
        );
        assert_eq!(preview["report"], expected["report"]);
        assert!(preview.get("content").is_none());
        let actual = script_export(&mut db, 2, &o);
        assert_eq!(actual["content"], expected["content"], "{field}");
        if !setting && field == "allowFallback" {
            assert_eq!(actual["report"]["blocked"], true);
            invalid(
                &mut db,
                "scriptRuntimePlay",
                json!({"id":"p","revision":2,"options":o,"path":[],"locale":""}),
            );
        }
    }
    let report = script_export(&mut db, 2, &opts);
    assert!(!report["content"].as_str().unwrap().contains("PRIVATE"));
    assert!(
        report["excerpts"]
            .as_array()
            .unwrap()
            .iter()
            .any(|b| b["text"] == "Ready?" && b["sceneId"] == "dock")
    );
    for locale in ["", "pt-br", "fr"] {
        for path in [
            json!([]),
            json!(["stay"]),
            json!(["stay", "leave"]),
            json!(["alternate"]),
        ] {
            let expected = call(
                &mut db,
                "runtimePlay",
                json!({"project":p,"options":opts,"path":path,"locale":locale}),
            );
            let mut actual = call(
                &mut db,
                "scriptRuntimePlay",
                json!({"id":"p","revision":2,"options":opts,"path":path,"locale":locale}),
            );
            let labels = actual.as_object_mut().unwrap().remove("choiceLabels");
            if locale == "pt-br" && path == json!(["stay"]) {
                assert_eq!(labels.unwrap()["stay"], "Remain");
            }
            assert_eq!(actual, expected);
        }
    }
    let request = json!({"id":"p","revision":2,"options":opts,"path":["stay"],"locale":"pt-br",
    "feedback":{"sha256":report["report"]["sha256"],"notes":[
        {"path":[],"locale":"pt-br","kind":"line","target":"line","tag":"question","body":"Where?"}
    ]}});
    let accepted = call(&mut db, "scriptRuntimePlay", request.clone());
    assert_eq!(accepted["contexts"].as_array().unwrap().len(), 1);
    let mut invalid_note = request.clone();
    invalid_note["feedback"]["notes"][0]["target"] = json!("secret");
    invalid(&mut db, "scriptRuntimePlay", invalid_note);
    let mut payload = json!({"id":"p","revision":2,"options":opts,"emit":true});
    payload["project"] = p;
    invalid(&mut db, "scriptRuntimeBuild", payload);
    call(
        &mut db,
        "saveScriptCards",
        json!({"id":"p","revision":2,"edits":[{"id":"dock","title":"Departure tomorrow"}]}),
    );
    for (action, body) in [
        ("scriptRuntimePlay", request),
        (
            "scriptRuntimeBuild",
            json!({"id":"p","revision":2,"options":opts,"emit":false}),
        ),
    ] {
        assert_eq!(db.call(action, body).unwrap_err().code(), "conflict");
    }
    assert_eq!(
        package(&script_export(&mut db, 3, &opts))["scenes"][0]["title"],
        "Departure tomorrow"
    );
}

#[test]
fn a_package_update_crosses_both_storage_boundaries_without_replaying_effects() {
    use plotema_runtime::Story;
    let mut db = Store::open(":memory:").unwrap();
    let mut p = with_objectives();
    p["scenes"][1]["choices"][0]["once"] = json!(true);
    let first = call(&mut db, "save", json!({"project":p}));
    let opts = options();
    let mut previous = build(&first, &opts);
    for revision in 2..=4 {
        let next = match revision {
            2 => {
                call(&mut db, "expandScript", json!({"id":"p","revision":1}));
                script_export(&mut db, 2, &opts)
            }
            3 => {
                call(
                    &mut db,
                    "saveScriptCards",
                    json!({"id":"p","revision":2,"edits":[{"id":"dock","title":"Morning ferry"}]}),
                );
                script_export(&mut db, 3, &opts)
            }
            _ => {
                let full = call(&mut db, "compactScript", json!({"id":"p","revision":3}));
                build(&full, &opts)
            }
        };
        let report = call(
            &mut db,
            "runtimeUpdate",
            json!({"id":"p","fromRevision":revision-1,"revision":revision,"options":opts,"sha256":next["report"]["sha256"],"emit":true}),
        );
        assert_eq!(report["status"], "ready");
        assert_eq!(report["baseSha256"], previous["report"]["sha256"]);
        let base = previous["content"].as_str().unwrap().as_bytes();
        let data = report["content"].as_str().unwrap();
        assert!(!data.contains("PRIVATE"));
        let (bytes, story) = plotema_runtime::update::apply(base, data.as_bytes()).unwrap();
        assert_eq!(bytes, next["content"].as_str().unwrap().as_bytes());
        let old = Story::from_json(base).unwrap();
        let mut player = old.start();
        player.set_locale("pt-br").unwrap();
        player.choose("stay").unwrap();
        let checkpoint = player.save().unwrap();
        assert!(story.resume(&checkpoint).is_err());
        let resumed = old.resume(&checkpoint).unwrap();
        let mut migrated = resumed.migrate(&story).unwrap();
        assert_eq!(migrated.values(), player.values());
        assert_eq!(migrated.taken(), player.taken());
        assert_eq!(migrated.flags(), player.flags());
        assert_eq!(migrated.locale(), player.locale());
        assert_eq!(json!(migrated.journal()), json!(player.journal()));
        assert_eq!(migrated.available(), player.available());
        migrated.choose("leave").unwrap();
        assert_eq!(migrated.scene().id, "end");
        assert_eq!(player.save().unwrap(), checkpoint);
        previous = next;
    }
}

#[test]
#[ignore = "large paged manuscript with variable multilingual source and translations"]
fn paged_delivery_above_full_limits_uses_the_selected_branch_and_its_original_translations() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = call(&mut db, "save", json!({"project":with_objectives()}));
    let mut expected = p.clone();
    expected["revision"] = json!(2);
    let scenes = p["scenes"].as_array_mut().unwrap();
    for i in scenes.len()..10_037 {
        let marker = (i as u64).wrapping_mul(2654435761);
        let text = format!(
            "{} · {marker:x} {}",
            i,
            "岸辺, teatro, محطة. ".repeat(i % 41)
        );
        let fr = format!("Arrivée {marker:x} {}", "à la gare. ".repeat(i % 61));
        scenes.push(json!({
            "id":format!("s{i}"),"title":format!("Platform {i}"),"heading":"","synopsis":"",
            "notes":"","status":"draft","choices":[],"blocks":[{
                "id":format!("b{i}"),"kind":"dialogue","text":text,"speaker":"a",
                "meta":{"translations":{"fr":{"status":"final","text":fr}}}
            }]
        }));
    }
    assert!(p.to_string().len() > 8 * 1024 * 1024);
    let last = p["scenes"][10036]["blocks"][0].clone();
    call(
        &mut db,
        "expandScript",
        json!({"id":"p","revision":1,"project":p}),
    );
    let mut opts = options();
    let first = script_export(&mut db, 2, &opts);
    assert_eq!(first["content"], build(&expected, &opts)["content"]);
    opts["startSceneId"] = json!("s10036");
    let story = package(&script_export(&mut db, 2, &opts));
    assert_eq!(story["scenes"].as_array().unwrap().len(), 1);
    assert_eq!(story["strings"]["b10036"], last["text"]);
    assert_eq!(
        story["translations"]["fr"]["b10036"],
        last["meta"]["translations"]["fr"]["text"]
    );
    opts["reachableOnly"] = json!(false);
    let error = db
        .call(
            "scriptRuntimeBuild",
            json!({"id":"p","revision":2,"options":opts,"emit":true}),
        )
        .unwrap_err();
    assert_eq!(error.code(), "invalid");
    assert!(error.to_string().contains("10,000 scenes"), "{error}");

    // Ship only the reachable branch, then play without access to the store.
    let opts = options();
    let base = first["content"].as_str().unwrap().as_bytes();
    let original = plotema_runtime::Story::from_json(base).unwrap();
    let mut player = original.start();
    player.set_locale("pt-br").unwrap();
    player.choose("stay").unwrap();
    let save = player.save().unwrap();
    call(
        &mut db,
        "saveScriptCards",
        json!({"id":"p","revision":2,"edits":[{"id":"dock","title":"Morning ferry"}]}),
    );
    let next = script_export(&mut db, 3, &opts);
    let update = call(
        &mut db,
        "runtimeUpdate",
        json!({"id":"p","fromRevision":2,"revision":3,"options":opts,
            "sha256":next["report"]["sha256"],"emit":true}),
    );
    assert_eq!(update["status"], "ready");
    call(
        &mut db,
        "saveScriptChoice",
        json!({"id":"p","revision":3,"position":1,"sceneId":"dock",
            "change":{"kind":"remove","id":"stay"}}),
    );
    let changed = script_export(&mut db, 4, &opts);
    drop(db);

    let (bytes, patched) =
        plotema_runtime::update::apply(base, update["content"].as_str().unwrap().as_bytes())
            .unwrap();
    assert_eq!(bytes, next["content"].as_str().unwrap().as_bytes());
    let restored = original.resume(&save).unwrap();
    let mut migrated = restored.migrate(&patched).unwrap();
    assert_eq!(migrated.values(), player.values());
    assert_eq!(migrated.locale(), player.locale());
    assert_eq!(json!(migrated.journal()), json!(player.journal()));
    migrated.choose("leave").unwrap();
    assert_eq!(migrated.scene().id, "end");

    let incompatible =
        plotema_runtime::Story::from_json(changed["content"].as_str().unwrap().as_bytes()).unwrap();
    assert!(restored.migrate(&incompatible).is_err());
    assert_eq!(restored.save().unwrap(), save);
    let mut fallback = original.resume(&save).unwrap();
    fallback.choose("leave").unwrap();
    assert_eq!(fallback.scene().id, "end");
}
