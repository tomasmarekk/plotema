use plotema_core::Store;
use serde_json::{Value, json};

fn read(models: Value) -> Value {
    json!({"text":json!({
        "Project":{"Name":"Night shift","Guid":"21a947cd-d94c-487c-8ed0-27b69285cb07"},
        "Packages":[{"Name":"Harbour","Models":models}],
        "ObjectDefinitions":[{"Type":"SpokenLine","Class":"DialogueFragment"},
                             {"Type":"Crew","Class":"Entity"}]
    }).to_string()})
}

fn dialogue() -> Value {
    json!([
        {"Type":"SpokenLine","Properties":{"Id":"0x01","TechnicalName":"Opening","Speaker":"0xaa",
            "Text":"Where is the ferry?","StageDirections":"Point to the quay.",
            "InputPins":[{"Id":"0x11"}],
            "OutputPins":[{"Id":"0x12","Connections":[{"Target":"0x02","TargetPin":"0x21","Label":"Ask again"},
                {"Target":"0x03","TargetPin":"0x31"}]}]}},
        {"Type":"DialogueFragment","Properties":{"Id":"0x02","Speaker":"0xaa","MenuText":"Stay",
            "Text":"Wait for the bell.","InputPins":[{"Id":"0x21"}],
            "OutputPins":[{"Id":"0x22","Connections":[{"Target":"0x01","TargetPin":"0x11"}]}]}},
        {"Type":"DialogueFragment","Properties":{"Id":"0x03","Speaker":"0xbb","MenuText":"Leave",
            "Text":"We should go.","InputPins":[{"Id":"0x31"}]}},
        {"Type":"Crew","Properties":{"Id":"0xaa","DisplayName":"Jo","Text":"Captain"}},
        {"Type":"Entity","Properties":{"Id":"0xbb","DisplayName":"Jo","Text":"Lookout"}},
        {"Type":"Asset","Properties":{"Id":"0xff","Filename":"background.png"}}
    ])
}

#[test]
fn named_distinct_speakers_menu_labels_and_ids_survive_a_new_export() {
    let mut db = Store::open(":memory:").unwrap();
    let result = db.call("articyRead", read(dialogue())).unwrap();
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
    let project = &result["project"];
    let scenes = &project["scenes"];
    assert_eq!(project["title"], "Night shift");
    assert_eq!(scenes.as_array().unwrap().len(), 3);
    assert_eq!(project["characters"].as_array().unwrap().len(), 2);
    assert_eq!(project["characters"][0]["description"], "Captain");
    assert_ne!(
        scenes[0]["blocks"][0]["speaker"],
        scenes[2]["blocks"][0]["speaker"]
    );
    assert_eq!(
        scenes[0]["blocks"][0]["meta"]["direction"],
        "Point to the quay."
    );
    assert_eq!(scenes[0]["choices"][0]["label"], "Ask again");
    assert_eq!(scenes[0]["choices"][1]["label"], "Leave");
    assert_eq!(scenes[1]["choices"][0]["target"], scenes[0]["id"]);
    assert_eq!(scenes[2]["choices"], json!([]));
    assert_eq!(result["excluded"], 1);
    let mut updated = dialogue();
    updated[0]["Properties"]["Text"] = json!("A new line.");
    updated.as_array_mut().unwrap().swap(0, 2);
    let other = db.call("articyRead", read(updated)).unwrap();
    let first = &other["project"]["scenes"][2];
    assert_ne!(project["id"], other["project"]["id"]);
    assert_eq!(scenes[0]["id"], first["id"]);
    assert_eq!(scenes[0]["choices"], first["choices"]);
    assert_eq!(scenes[0]["blocks"][0]["id"], first["blocks"][0]["id"]);
    let saved = db.call("save", json!({"project":project})).unwrap();
    let reopened = db.call("get", json!({"id":saved["id"]})).unwrap();
    assert_eq!(reopened["scenes"], *scenes);
}

#[test]
fn input_and_output_routes_in_a_container_remain_separate_and_jumps_follow_the_pin_owner() {
    let result=Store::open(":memory:").unwrap().call("articyRead",read(json!([
        {"Type":"Dialogue","Properties":{"Id":"0x01","DisplayName":"Arrival","InputPins":[
          {"Id":"0x11","Connections":[{"Target":"0x02","TargetPin":"0x21"}]},
          {"Id":"0x13","Connections":[{"Target":"0x03","TargetPin":"0x31"}]}],
          "OutputPins":[{"Id":"0x12","Connections":[{"Target":"0x04","TargetPin":"0x41"}]}]}},
        {"Type":"DialogueFragment","Properties":{"Id":"0x02","Parent":"0x01","Text":"Come in.",
            "InputPins":[{"Id":"0x21"}],"OutputPins":[{"Id":"0x22","Connections":[{"Target":"0x01","TargetPin":"0x12"}]}]}},
        {"Type":"DialogueFragment","Properties":{"Id":"0x03","Parent":"0x01","Text":"Locked.","InputPins":[{"Id":"0x31"}]}},
        {"Type":"Jump","Properties":{"Id":"0x04","InputPins":[{"Id":"0x41"}],"TargetPin":"0x13"}}
    ]))).unwrap();
    let p = &result["project"];
    let scenes = p["scenes"].as_array().unwrap();
    assert_eq!(scenes.len(), 6);
    let mut node = &scenes[0];
    let mut words = vec![];
    for _ in 0..6 {
        if let Some(text) = node["blocks"][0]["text"].as_str() {
            words.push(text);
        }
        if node["choices"] == json!([]) {
            break;
        }
        assert_eq!(node["choices"].as_array().unwrap().len(), 1);
        let target = &node["choices"][0]["target"];
        node = scenes.iter().find(|s| s["id"] == *target).unwrap();
    }
    assert_eq!(words, ["Come in.", "Locked."]);
    assert_eq!(p["storylines"][0]["title"], "Arrival");
    assert_eq!(node["storylineIds"][0], p["storylines"][0]["id"]);
}

#[test]
fn no_condition_instruction_dangling_reference_or_scripted_pin_is_opened_as_a_static_route() {
    let mut source = dialogue();
    source[1]["Properties"]["InputPins"][0]["Text"] = json!("State.HasTicket");
    source[1]["Properties"]["OutputPins"][0]["Text"] = json!("State.Paid = true");
    source[0]["Properties"]["OutputPins"][0]["Connections"][1]["TargetPin"] = json!("0x99");
    source[2]["Properties"]["Speaker"] = json!("0xdead");
    source.as_array_mut().unwrap().push(json!({"Type":"Condition","Properties":{"Id":"0xcd",
        "Expression":"flag","OutputPins":[{"Id":"0x55","Connections":[{"Target":"0x01","TargetPin":"0x11"}]}]}}));
    source.as_array_mut().unwrap().push(json!({"Type":"Instruction","Properties":{"Id":"0xef",
        "Expression":"run()","OutputPins":[{"Id":"0x56","Connections":[{"Target":"0x01","TargetPin":"0x11"}]}]}}));
    let result = Store::open(":memory:")
        .unwrap()
        .call("articyRead", read(source))
        .unwrap();
    let p = &result["project"];
    assert!(
        p["scenes"]
            .as_array()
            .unwrap()
            .iter()
            .all(|s| s["choices"] == json!([]))
    );
    assert_eq!(p["scenes"][2]["blocks"][0]["speaker"], "");
    assert_eq!(result["blocked"], 5);
    assert_eq!(
        result["nodes"][0]["issues"][0]["destination"],
        p["scenes"][1]["id"]
    );
    assert!(result["nodes"][0]["issues"][1].get("destination").is_none());
    assert!(result["nodes"].to_string().contains("State.HasTicket"));
    assert!(result["nodes"].to_string().contains("0xdead"));
    assert!(!p.to_string().contains("State.HasTicket"));
    assert!(!p.to_string().contains("run()"));
}

#[test]
fn duplicate_ids_unsupported_files_and_pin_owner_mismatches_fail_without_writing() {
    let mut db = Store::open(":memory:").unwrap();
    let mut duplicate = dialogue();
    duplicate[1]["Properties"]["Id"] = json!("0x01");
    let mut pin = dialogue();
    pin[0]["Properties"]["InputPins"][0]["Owner"] = json!("0x02");
    for q in [
        read(duplicate),
        read(pin),
        read(json!([])),
        json!({"text":"{}"}),
        json!({"text":"["}),
    ] {
        assert!(db.call("articyRead", q).is_err());
    }
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn localized_exports_wait_for_all_values_and_reject_bad_workbooks() {
    let mut db = Store::open(":memory:").unwrap();
    let mut data:Value=serde_json::from_str(read(json!([
        {"Type":"DialogueFragment","Properties":{"Id":"0x01","Text":"A.Text","MenuText":"A.PreviewText","StageDirections":"A.Direction"}}
    ]))["text"].as_str().unwrap()).unwrap();
    data["Settings"] = json!({"set_Localization":"True"});
    let missing = db
        .call("articyRead", json!({"text":data.to_string()}))
        .unwrap();
    assert!(missing.get("project").is_none());
    assert_eq!(missing["missingCount"], 3);
    for books in [vec!["bad"], vec![""; 17]] {
        assert!(
            db.call(
                "articyRead",
                json!({"text":data.to_string(),"workbooks":books})
            )
            .is_err()
        );
    }
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn entry_prefers_a_connected_root_and_a_guarded_input_is_still_guarded_without_a_pin_reference() {
    let mut source = dialogue();
    source[1]["Properties"]["OutputPins"] = json!([]);
    source[1]["Properties"]["InputPins"][0]["Text"] = json!("ready");
    source[0]["Properties"]["OutputPins"][0]["Connections"][0]
        .as_object_mut()
        .unwrap()
        .remove("TargetPin");
    source.as_array_mut().unwrap().swap(0, 1);
    let result = Store::open(":memory:")
        .unwrap()
        .call("articyRead", read(source))
        .unwrap();
    let p = &result["project"];
    assert_eq!(p["startSceneId"], p["scenes"][1]["id"]);
    assert_eq!(result["blocked"], 1);
    assert_eq!(p["scenes"][1]["choices"].as_array().unwrap().len(), 1);
}

fn scripted(models: Value) -> Value {
    let mut export: Value = serde_json::from_str(read(models)["text"].as_str().unwrap()).unwrap();
    export["Settings"] = json!({"set_UseScriptSupport":"True"});
    export["GlobalVariables"] = json!([{"Namespace":"Gate","Variables":[
        {"Variable":"Open","Type":"Boolean","Value":"False","Description":"Door sensor"},
        {"Variable":"Coins","Type":"Integer","Value":"2"},
        {"Variable":"Phrase","Type":"String","Value":"Private"}
    ]}]);
    json!({"text":export.to_string(),"rules":true})
}
fn branch() -> Value {
    json!([
      {"Type":"DialogueFragment","Properties":{"Id":"0x1","Text":"Try the gate.",
        "OutputPins":[{"Id":"0x10","Text":"Gate.Coins -= 1; Gate.Open = true;",
          "Connections":[{"Target":"0x2","TargetPin":"0x20"}]}]}},
      {"Type":"Condition","Properties":{"Id":"0x2","Expression":"Gate.Open && Gate.Coins >= 1",
        "InputPins":[{"Id":"0x20","Text":"Gate.Coins >= 0 && Gate.Open"}],
        "OutputPins":[{"Id":"0x21","Connections":[{"Target":"0x3"}]},
          {"Id":"0x22","Connections":[{"Target":"0x4"}]}]}},
      {"Type":"Instruction","Properties":{"Id":"0x3","Expression":"Gate.Open = !Gate.Open; Gate.Coins += 2;",
          "OutputPins":[{"Id":"0x31","Connections":[{"Target":"0x1"}]}]}},
      {"Type":"DialogueFragment","Properties":{"Id":"0x4","Text":"Last coin."}}
    ])
}

#[test]
fn optional_rule_translation_replays_both_condition_outputs_and_checks_the_destination_after_writing()
 {
    let mut db = Store::open(":memory:").unwrap();
    let source = scripted(branch());
    let mut safe = source.clone();
    safe["rules"] = json!(false);
    let preview = db.call("articyRead", safe).unwrap();
    assert_eq!(preview["blocked"], 4);
    assert!(preview["project"]["variables"].is_null());
    let mapped = db.call("articyRead", source).unwrap();
    assert_eq!(mapped["blocked"], 0);
    let p = &mapped["project"];
    let vars = &p["variables"];
    assert_eq!(vars.as_array().unwrap().len(), 2);
    assert_eq!(vars[0]["name"], "Gate.Open");
    assert_eq!(vars[0]["description"], "Door sensor");
    assert_eq!(vars[1]["kind"], "number");
    assert!(!mapped.to_string().contains("Private"));
    let open = vars[0]["id"].as_str().unwrap();
    let coins = vars[1]["id"].as_str().unwrap();
    let edge = |i: usize, j: usize| p["scenes"][i]["choices"][j]["id"].clone();
    let enter = edge(0, 0);
    let yes = edge(1, 0);
    let no = edge(1, 1);
    let reset = edge(2, 0);
    let mut play = |amount: i32, path: Value| {
        db.call(
            "play",
            json!({"project":p,"initialValues":{(coins):amount},"path":path}),
        )
        .unwrap()
    };
    assert_eq!(play(0, json!([]))["available"], json!([]));
    assert_eq!(play(1, json!([enter]))["available"], json!([no]));
    assert_eq!(play(2, json!([enter]))["available"], json!([yes]));
    let again = play(2, json!([enter, yes, reset]));
    assert_eq!(again["values"][coins], 3);
    assert_eq!(again["values"][open], 0);
    assert_eq!(again["available"], json!([enter]));
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn unsupported_code_unknown_names_or_overlapping_writes_never_apply_a_partial_effect() {
    let mut db = Store::open(":memory:").unwrap();
    for code in [
        "Gate.Open = true; launch();",
        "Gate.Open = 7",
        "Gate.Unknown = true",
        "Gate.Phrase = 0",
        "Gate.Coins += 1; Gate.Coins = 0",
        "Gate.Coins = 9999999999",
        "Gate.Open = true; if (x) {}",
    ] {
        let mut m = branch();
        m[0]["Properties"]["OutputPins"][0]["Text"] = json!(code);
        let result = db.call("articyRead", scripted(m)).unwrap();
        assert_eq!(
            result["project"]["scenes"][0]["choices"],
            json!([]),
            "{code}"
        );
        assert!(result["nodes"][0]["issues"].to_string().contains(code));
        assert!(!result["project"].to_string().contains(code));
    }
}

#[test]
fn terminal_instructions_commit_exactly_once_in_editor_and_runtime() {
    let mut db = Store::open(":memory:").unwrap();
    let result=db.call("articyRead",scripted(json!([
        {"Type":"Instruction","Properties":{"Id":"0x44","Expression":"Gate.Coins++;","OutputPins":[{"Id":"0x45"}]}}
    ]))).unwrap();
    let p = &result["project"];
    assert_eq!(p["scenes"].as_array().unwrap().len(), 2);
    let id = p["variables"][1]["id"].as_str().unwrap();
    let next = &p["scenes"][0]["choices"][0]["id"];
    let opts = json!({"startSceneId":"","reachableOnly":true,"audio":false,"directions":false,
        "locales":[],"allowFallback":false,"requireFinal":false});
    for (path, n) in [(json!([]), 2), (json!([next]), 3)] {
        let editor = db.call("play", json!({"project":p,"path":path})).unwrap();
        assert_eq!(editor["values"][id], n);
        let runtime = db
            .call(
                "runtimePlay",
                json!({"project":p,"path":path,"options":opts,"locale":""}),
            )
            .unwrap();
        assert_eq!(runtime["sceneId"], editor["sceneId"]);
        assert_eq!(runtime["values"][id], n);
    }
    assert!(
        db.call("play", json!({"project":p,"path":[next,next]}))
            .is_err()
    );
}

#[test]
fn disabled_script_support_and_duplicate_or_unknown_variables_never_enable_a_branch() {
    let mut db = Store::open(":memory:").unwrap();
    let source = scripted(branch());
    let export: Value = serde_json::from_str(source["text"].as_str().unwrap()).unwrap();
    let mut plain = export.clone();
    plain["Settings"]["set_UseScriptSupport"] = json!("False");
    let load = |v: &Value| json!({"text":v.to_string(),"rules":true});
    assert!(db.call("articyRead", load(&plain)).is_err());
    let mut ambiguous = export.clone();
    ambiguous["GlobalVariables"][0]["Variables"][1]["Variable"] = json!("OPEN");
    assert!(db.call("articyRead", load(&ambiguous)).is_err());
    let mut invalid = export.clone();
    invalid["GlobalVariables"][0]["Variables"][1]["Value"] = json!("9000000");
    let result = db.call("articyRead", load(&invalid)).unwrap();
    assert_eq!(result["blocked"], 4);
    assert_eq!(result["omitted"], json!(["Gate.Coins", "Gate.Phrase"]));
}

#[test]
fn nesting_negation_and_reordered_variables_keep_identity_and_reject_unrepresentable_guards() {
    let mut db = Store::open(":memory:").unwrap();
    let mut data = branch();
    data[1]["Properties"]["Expression"] = json!("!(Gate.Coins < 3 OR !Gate.Open) /* both */");
    let first = db.call("articyRead", scripted(data.clone())).unwrap();
    let p = &first["project"];
    assert_eq!(p["scenes"][1]["choices"][0]["logic"]["mode"], "all");
    assert_eq!(p["scenes"][1]["choices"][1]["logic"]["mode"], "any");
    let mut export: Value =
        serde_json::from_str(scripted(data.clone())["text"].as_str().unwrap()).unwrap();
    export["GlobalVariables"][0]["Variables"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    let second = db
        .call(
            "articyRead",
            json!({"text":export.to_string(),"rules":true}),
        )
        .unwrap();
    assert_eq!(
        second["project"]["variables"][1]["id"],
        p["variables"][0]["id"]
    );
    assert_eq!(second["project"]["scenes"], p["scenes"]);
    for condition in [
        "!Gate.Coins >= 2",
        "Gate.Coins >= 0 && Gate.Open || Gate.Coins == -1",
        "Gate.Open || doSomething()",
        "Gate.Coins<2 junk",
        "Gate.Coins",
        "Gate.Open == 1",
    ] {
        data[1]["Properties"]["Expression"] = json!(condition);
        let output = db.call("articyRead", scripted(data.clone())).unwrap();
        assert_eq!(
            output["project"]["scenes"][1]["choices"],
            json!([]),
            "{condition}"
        );
    }
}

#[test]
fn a_container_checks_its_entry_once_and_applies_its_exit_effect_before_the_destination() {
    let mut db = Store::open(":memory:").unwrap();
    let source = scripted(json!([
        {"Type":"Hub","Properties":{"Id":"0x1","OutputPins":[{"Id":"0x11","Connections":[{"TargetPin":"0x20"}]}]}},
        {"Type":"Dialogue","Properties":{"Id":"0x2","InputPins":[{"Id":"0x20","Text":"Gate.Coins >= 2","Connections":[{"Target":"0x3"}]}],
            "OutputPins":[{"Id":"0x21","Text":"Gate.Coins = Gate.Coins - 2;","Connections":[{"TargetPin":"0x40"}]}]}},
        {"Type":"DialogueFragment","Properties":{"Parent":"0x2","Id":"0x3","Text":"Come in.",
            "OutputPins":[{"Id":"0x31","Connections":[{"TargetPin":"0x21"}]}]}},
        {"Type":"DialogueFragment","Properties":{"Id":"0x4","InputPins":[{"Id":"0x40","Text":"Gate.Coins == 0"}],"Text":"Thanks."}}
    ]));
    let preview = db.call("articyRead", source).unwrap();
    assert_eq!(preview["blocked"], 0);
    let p = &preview["project"];
    let id = p["variables"][1]["id"].as_str().unwrap();
    let mut path = vec![];
    for expected in [2, 2, 2, 2, 0] {
        let frame = db.call("play", json!({"project":p,"path":path})).unwrap();
        assert_eq!(frame["values"][id], expected);
        if expected > 0 {
            assert_eq!(frame["available"].as_array().unwrap().len(), 1);
            path.push(frame["available"][0].clone());
        } else {
            assert_eq!(frame["sceneId"], p["scenes"][4]["id"]);
        }
    }
    let blocked = db
        .call(
            "play",
            json!({"project":p,"path":[],"initialValues":{(id):1}}),
        )
        .unwrap();
    assert_eq!(blocked["available"], json!([]));
}
