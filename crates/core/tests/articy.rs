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
