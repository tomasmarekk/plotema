use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn req(text: &str, columns: &[&str]) -> Value {
    let columns = columns
        .iter()
        .enumerate()
        .filter(|(_, r)| !r.is_empty())
        .map(|(i, r)| {
            if let Some((role, name)) = r.split_once(':') {
                json!({"index":i,"role":role,"name":name})
            } else {
                json!({"index":i,"role":r})
            }
        })
        .collect::<Vec<_>>();
    json!({"title":"After Hours","header":1,"columns":columns,"source":{"data":STANDARD.encode(text),"format":"auto"},"linear":false,"fillDown":false,"edits":[]})
}
fn build(input: Value) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call("sheetBuild", input)
        .unwrap()
}

#[test]
fn branches_cast_locations_custom_columns_and_drafts_survive_save() {
    let mut store = Store::open(":memory:").unwrap();
    let input = req(
        "id,scene,title,kind,name,to,text,target,dir,place,studio,fr,hidden\n\
    001,hall,The arrival,dialogue,Lee,Kit,\"Yes,\nreally.\",,whisper,Bank,Booth 4,Oui.,private\n\
    002,hall,,choice,,,Open door,roof,,,,Ouvrir,secret\n\
    003,roof,Rooftop,,KIT,Lee,Really?,,,Bank,Booth 6,Vraiment?,secret\n\
    004,hall,The arrival,choice,,,Stay,hall,,,,,private",
        &[
            "lineId",
            "sceneId",
            "scene",
            "type",
            "speaker",
            "listener",
            "text",
            "target",
            "direction",
            "location",
            "field:Studio",
            "translation:fr",
            "",
        ],
    );
    let answer = store.call("sheetBuild", input).unwrap();
    assert_eq!(answer["issueCount"], 0);
    assert_eq!(answer["regrouped"], true);
    assert_eq!(answer["rows"], 4);
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
    let p = &answer["project"];
    assert_eq!(p["revision"], 0);
    let p = store.call("save", json!({"project":p})).unwrap();
    assert_eq!(p, store.call("get", json!({"id":p["id"]})).unwrap());
    assert_eq!(p["revision"], 1);
    assert_eq!(p["characters"].as_array().unwrap().len(), 2);
    assert_eq!(p["characters"][1]["name"], "Kit");
    assert_eq!(p["locations"].as_array().unwrap().len(), 1);
    assert_eq!(p["locations"][0]["name"], "Bank");
    let hall = &p["scenes"][0];
    assert_eq!(hall["id"], "hall");
    assert_eq!(hall["locationId"], p["locations"][0]["id"]);
    assert_eq!(hall["title"], "The arrival");
    let line = &hall["blocks"][0];
    assert_eq!(line["text"], "Yes,\nreally.");
    assert_eq!(line["id"], "001");
    assert_eq!(line["speaker"], p["characters"][0]["id"]);
    assert_eq!(
        line["meta"]["listener"],
        p["scenes"][1]["blocks"][0]["speaker"]
    );
    assert_eq!(line["meta"]["direction"], "whisper");
    assert_eq!(
        line["meta"]["translations"]["fr"],
        json!({"text":"Oui.","status":"draft"})
    );
    assert_eq!(p["lineFields"][0]["name"], "Studio");
    let key = p["lineFields"][0]["id"].as_str().unwrap();
    assert_eq!(line["meta"]["values"][key], "Booth 4");
    assert_eq!(hall["choices"][0]["target"], "roof");
    assert_eq!(hall["choices"][0]["translations"]["fr"]["status"], "draft");
    assert_eq!(hall["choices"][1]["target"], "hall");
    assert_eq!(p["scenes"][1]["choices"], json!([]));
    assert!(!answer.to_string().contains("private"));
    assert!(!answer.to_string().contains("secret"));
}

#[test]
fn conflicts_include_original_row_numbers_and_corrections_only_affect_the_preview() {
    let original = req(
        "id,scene,kind,text,to\n01,west,action,Wait,\n\n01,west,dialogue,Hello,\n03,west,choice,Leave,east\n04,west,song,Music,",
        &["lineId", "scene", "type", "text", "target"],
    );
    let answer = build(original.clone());
    assert!(answer["project"].is_null());
    assert_eq!(answer["issueCount"], 3);
    assert_eq!(
        answer["issues"][0],
        json!({"row":4,"index":0,"code":"duplicate","other":2})
    );
    assert_eq!(
        answer["issues"][1],
        json!({"row":6,"index":2,"code":"badType"})
    );
    assert_eq!(
        answer["issues"][2],
        json!({"row":5,"index":4,"code":"badTarget"})
    );
    let mut fixed = original.clone();
    fixed["edits"] = json!([{"n":4,"index":0,"value":"02"},{"n":6,"index":1,"value":"east"},{"n":6,"index":2,"value":"action"}]);
    let result = build(fixed);
    let project = &result["project"];
    assert_eq!(
        project["scenes"][0]["choices"][0]["target"],
        project["scenes"][1]["id"]
    );
    assert_eq!(project["scenes"][1]["title"], "east");
    assert_eq!(project["scenes"][0]["blocks"][1]["id"], "02");
    assert_eq!(build(original), answer);
}

#[test]
fn no_header_fill_forward_and_automatic_transitions_are_explicit() {
    let mut input = req(
        "One,Jo,A\n,,Hold.\nTwo,Jo,B\nTwo,Jo,B",
        &["scene", "speaker", "text"],
    );
    input["header"] = json!(0);
    assert_eq!(build(input.clone())["issues"][0]["code"], "missingScene");
    input["fillDown"] = json!(true);
    assert_eq!(
        build(input.clone())["project"]["scenes"][0]["choices"],
        json!([])
    );
    input["linear"] = json!(true);
    let result = build(input);
    let a = &result["project"]["scenes"][0];
    let b = &result["project"]["scenes"][1];
    assert_eq!(a["blocks"][0]["kind"], "dialogue");
    assert_eq!(a["blocks"][1]["kind"], "action");
    assert_eq!(a["choices"][0]["target"], b["id"]);
    assert_eq!(a["choices"][0]["label"], "");
    assert_eq!(b["choices"], json!([]));
    assert_ne!(b["blocks"][0]["id"], b["blocks"][1]["id"]);
}

#[test]
fn no_ambiguous_destinations_or_silently_discarded_line_data() {
    for (row, code) in [
        ("r,1,West,choice,Jo,Wait,1", "choiceMeta"),
        ("r,1,West,action,,Wait,1", "extraTarget"),
        ("r,1,West,choice,,Exit,", "badTarget"),
        ("r,1,West,action,Jo,Wait,", "extraSpeaker"),
        ("r,1,West,dialogue,,Wait,", "noSpeaker"),
        ("bad id,1,West,,,,", "badId"),
        ("r,1,West,action,,,", "emptyText"),
        ("r,1,East,action,,Stop,", "conflict"),
    ] {
        let text =
            format!("id,key,scene,type,speaker,text,target\nstart,1,West,,Kit,Welcome,\n{row}");
        let result = build(req(
            &text,
            &[
                "lineId", "sceneId", "scene", "type", "speaker", "text", "target",
            ],
        ));
        assert!(result["project"].is_null());
        assert_eq!(result["issues"][0]["code"], code);
    }
}

#[test]
fn malformed_mappings_duplicate_edits_and_mixed_link_modes_fail() {
    let mut db = Store::open(":memory:").unwrap();
    for columns in [
        ["scene", "speaker", "type"],
        ["text", "scene", "scene"],
        ["text", "translation:en", "translation:EN"],
        ["text", "field:Studio", "field:studio"],
        ["text", "speaker", "target"],
        ["text", "translation:!", ""],
    ] {
        assert!(
            db.call("sheetBuild", req("first,second,third\na,b,c", &columns))
                .is_err()
        )
    }
    let input = req("scene,text,to\nHall,Go,Hall", &["scene", "text", "target"]);
    for (field, data) in [
        ("linear", json!(true)),
        ("header", json!(3)),
        ("edits", json!([{"n":1,"index":1,"value":"new"}])),
        ("edits", json!([{"n":2,"index":9,"value":"new"}])),
        (
            "edits",
            json!([{"n":2,"index":1,"value":"a"},{"n":2,"index":1,"value":"b"}]),
        ),
    ] {
        let mut bad = input.clone();
        bad[field] = data;
        assert!(db.call("sheetBuild", bad).is_err())
    }
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]))
}

#[test]
fn reviewers_cannot_read_or_prepare_workbooks_in_either_workspace() {
    let mut db = Store::open(":memory:").unwrap();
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
    let [_, editor, reader] = &users;
    let input = req("text\nHello", &["text"]);
    let requests = [
        ("sheetRead", input["source"].clone()),
        ("sheetBuild", input),
    ];
    for (action, payload) in &requests {
        assert_eq!(
            db.workspace_call(Some(reader), action, payload.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.workspace_call(Some(editor), action, payload.clone())
            .unwrap();
    }
    db.enable_project_access().unwrap();
    for (action, payload) in requests {
        assert_eq!(
            db.managed_call(reader, &users, action, payload.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.managed_call(editor, &users, action, payload).unwrap();
    }
}

#[test]
fn late_duplicates_block_a_large_import_and_review_reports_are_bounded() {
    let mut source = String::from("id,scene,speaker,text\n");
    for i in 0..10_000 {
        source.push_str(&format!("{i},Scene {},Ren,Again.\n", i / 20));
    }
    let roles = ["lineId", "scene", "speaker", "text"];
    let result = build(req(&source, &roles));
    assert_eq!(result["rows"], 10000);
    assert_eq!(result["project"]["scenes"].as_array().unwrap().len(), 500);
    source.push_str(&"3,Scene 499,Ren,Stop!\n".repeat(101));
    let result = build(req(&source, &roles));
    assert_eq!(result["issueCount"], 101);
    assert_eq!(result["issues"].as_array().unwrap().len(), 100);
    assert_eq!(result["issues"][0]["row"], 10002);
    assert!(result["project"].is_null());
}
