use plotema_core::Store;
use serde_json::{Value, json};

fn project() -> Value {
    let scene = |id: &str, text: &str| {
        json!({
            "id":id, "title":text, "heading":"", "status":"draft", "synopsis":"", "notes":"",
            "choices":[], "blocks":[{"id":format!("line-{id}"),"kind":"action","speaker":"","text":text}]
        })
    };
    let mut doc = json!({
        "id":"a", "revision":0, "title":"The crossing", "updatedAt":0, "characters":[],
        "scenes":[scene("bonus","A hidden ending"),scene("bridge","Approach the bridge"),scene("dock","Leave by boat")]
    });
    doc["scenes"][0]["section"] = json!("Extras");
    doc["scenes"][1]["choices"] =
        json!([{"id":"forward","target":"dock","label":"Continue","condition":"","effect":""}]);
    doc
}

fn leaf(id: &str) -> Value {
    json!({"type":"scene","id":id})
}

fn group(id: &str, kind: &str, children: Vec<Value>) -> Value {
    json!({"type":"group","id":id,"kind":kind,"title":"The crossing","summary":"An optional note.","children":children})
}

fn structured() -> Value {
    let mut doc = project();
    doc["startSceneId"] = json!("bridge");
    doc["outline"] = json!([
        group("extras", "folder", vec![leaf("bonus")]),
        group(
            "act-1",
            "act",
            vec![
                group("meeting", "conversation", vec![]),
                group("task", "quest", vec![leaf("bridge")])
            ]
        ),
        leaf("dock")
    ]);
    doc
}

fn check(store: &mut Store, doc: &Value) -> Result<Value, plotema_core::Error> {
    store.call("validate", json!({"project":doc}))
}

#[test]
fn legacy_sections_stay_flat_and_default_entry_follows_scene_order() {
    let mut store = Store::open(":memory:").unwrap();
    let legacy = project();
    let saved = store.call("save", json!({"project":legacy})).unwrap();
    assert!(saved.get("outline").is_none());
    assert!(saved.get("startSceneId").is_none());
    assert_eq!(saved["scenes"], legacy["scenes"]);
    assert_eq!(
        store.call("play", json!({"project":saved})).unwrap()["trail"],
        json!(["bonus"])
    );
    let report = store.call("analyze", json!({"project":saved})).unwrap();
    assert_eq!(report["reachable"], 1);
    let mut moved = legacy;
    moved["scenes"].as_array_mut().unwrap().swap(0, 1);
    assert_eq!(
        store.call("play", json!({"project":moved})).unwrap()["sceneId"],
        "bridge"
    );
    assert_eq!(
        store.call("analyze", json!({"project":moved})).unwrap()["reachable"],
        2
    );
}

#[test]
fn configured_entry_drives_analysis_and_play_and_accepts_a_temporary_override() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = structured();
    let frame = store.call("play", json!({"project":doc})).unwrap();
    assert_eq!(frame["sceneId"], "bridge");
    assert_eq!(frame["available"], json!(["forward"]));
    assert_eq!(
        store
            .call("play", json!({"project":doc,"path":["forward"]}))
            .unwrap()["trail"],
        json!(["bridge", "dock"])
    );
    let other = store
        .call("play", json!({"project":doc,"start":"bonus"}))
        .unwrap();
    assert_eq!(other["sceneId"], "bonus");
    assert!(
        store
            .call(
                "play",
                json!({"project":doc,"start":"bonus","path":["forward"]})
            )
            .is_err()
    );
    let report = store.call("analyze", json!({"project":doc})).unwrap();
    assert_eq!(report["reachable"], 2);
    assert_eq!(report["endings"], 1);
    assert_eq!(report["issues"].as_array().unwrap().len(), 1);
    assert_eq!(report["issues"][0]["sceneId"], "bonus");
    assert_eq!(report["issues"][0]["code"], "unreachable");
    // The start scene is independent of whether the optional outline exists.
    doc.as_object_mut().unwrap().remove("outline");
    doc["scenes"][1]["choices"][0]["condition"] = json!("permit");
    let blocked = store.call("analyze", json!({"project":doc})).unwrap();
    assert_eq!(blocked["reachable"], 1);
    assert_eq!(blocked["endings"], 0);
    assert!(
        blocked["issues"]
            .as_array()
            .unwrap()
            .iter()
            .any(|issue| issue["code"] == "blocked" && issue["sceneId"] == "bridge")
    );
    let allowed = store
        .call(
            "play",
            json!({"project":doc,"initial":["permit"],"path":["forward"]}),
        )
        .unwrap();
    assert_eq!(allowed["sceneId"], "dock");
}

#[test]
fn outline_and_entry_round_trip_through_history_json_and_reopen() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("db");
    let mut store = Store::open(&file).unwrap();
    let doc = structured();
    let first = store.call("save", json!({"project":doc})).unwrap();
    assert_eq!(first["outline"], doc["outline"]);
    assert_eq!(first["startSceneId"], doc["startSceneId"]);
    assert_eq!(store.call("save", json!({"project":first})).unwrap(), first);
    let mut changed = first.clone();
    changed["outline"] = json!([leaf("bonus"), leaf("bridge"), leaf("dock")]);
    changed["startSceneId"] = json!("dock");
    assert_eq!(
        store.call("save", json!({"project":changed})).unwrap()["revision"],
        2
    );
    drop(store);
    let mut store = Store::open(&file).unwrap();
    assert_eq!(
        store.call("get", json!({"id":"a","revision":1})).unwrap(),
        first
    );
    let restored = store
        .call("restore", json!({"id":"a","revision":2,"fromRevision":1}))
        .unwrap();
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["outline"], first["outline"]);
    assert_eq!(restored["startSceneId"], "bridge");
    let text = store
        .call("export", json!({"project":restored,"format":"json"}))
        .unwrap();
    let mut imported = store
        .call("import", json!({"text":text,"format":"json"}))
        .unwrap();
    assert_ne!(imported["id"], doc["id"]);
    imported["id"] = doc["id"].clone();
    assert_eq!(imported, doc);
    // Linear exports still follow the script, including the out-of-path first scene.
    let script = store
        .call("export", json!({"project":restored,"format":"fountain"}))
        .unwrap();
    let script = script.as_str().unwrap();
    assert!(script.find("A hidden ending").unwrap() < script.find("Approach the bridge").unwrap());
    assert!(!script.contains("An optional note."));
}

#[test]
fn malformed_structure_is_rejected_before_save_or_import() {
    let mut store = Store::open(":memory:").unwrap();
    let first = store.call("save", json!({"project":structured()})).unwrap();
    for (path, bad) in [
        ("/outline", json!([])),
        (
            "/outline",
            json!([leaf("bonus"), leaf("dock"), leaf("bridge")]),
        ),
        ("/outline", json!([leaf("bonus"), leaf("bridge")])),
        (
            "/outline",
            json!([leaf("bonus"), leaf("bridge"), leaf("dock"), leaf("dock")]),
        ),
        ("/outline/0/children/0/id", json!("unknown")),
        ("/outline/1/children/1/children/0/id", json!("bonus")),
        ("/outline/1/children/1/id", json!("extras")),
        ("/outline/0/id", json!("invalid space")),
        ("/outline/0/title", json!(" ")),
        ("/outline/0/title", json!("two\nlines")),
        ("/outline/0/title", json!("x".repeat(1025))),
        ("/outline/0/kind", json!("unknown")),
        ("/outline/0/children", Value::Null),
        (
            "/outline/2",
            json!({"type":"scene","id":"dock","children":[]}),
        ),
        ("/outline/2/type", json!("location")),
        ("/startSceneId", json!("")),
        ("/startSceneId", json!("task")),
        ("/startSceneId", json!("missing")),
    ] {
        let mut invalid = first.clone();
        *invalid.pointer_mut(path).unwrap() = bad;
        assert_eq!(
            store
                .call("save", json!({"project":invalid}))
                .unwrap_err()
                .code(),
            "invalid",
            "{path}"
        );
        assert_eq!(
            store
                .call(
                    "import",
                    json!({"format":"json","text":invalid.to_string()})
                )
                .unwrap_err()
                .code(),
            "invalid",
            "{path}"
        );
    }
    assert_eq!(store.call("get", json!({"id":"a"})).unwrap(), first);
}

#[test]
fn all_kinds_allow_empty_groups_and_only_twelve_nested_levels() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    let mut items = vec![leaf("bonus"), leaf("bridge"), leaf("dock")];
    let kinds = [
        "folder",
        "chapter",
        "act",
        "episode",
        "sequence",
        "quest",
        "conversation",
    ];
    for n in 0..12 {
        items = vec![group(&format!("g{n}"), kinds[n % kinds.len()], items)];
    }
    doc["outline"] = Value::Array(items);
    assert_eq!(check(&mut store, &doc).unwrap(), Value::Null);
    let saved = store.call("save", json!({"project":doc})).unwrap();
    assert_eq!(store.call("get", json!({"id":"a"})).unwrap(), saved);
    doc["outline"] = json!([group(
        "thirteenth",
        "chapter",
        vec![doc["outline"][0].clone()]
    )]);
    assert_eq!(check(&mut store, &doc).unwrap_err().code(), "invalid");
    let mut empty: Vec<_> = kinds.iter().map(|kind| group(kind, kind, vec![])).collect();
    empty.extend([leaf("bonus"), leaf("bridge"), leaf("dock")]);
    doc["outline"] = Value::Array(empty);
    assert!(check(&mut store, &doc).is_ok());
}

#[test]
fn group_limit_counts_empty_and_nested_groups_across_the_whole_project() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    let mut groups: Vec<_> = (0..9999)
        .map(|i| group(&format!("g{i}"), "folder", vec![]))
        .collect();
    groups.extend([leaf("bonus"), leaf("bridge"), leaf("dock")]);
    doc["outline"] = Value::Array(vec![group("root", "episode", groups)]);
    assert!(check(&mut store, &doc).is_ok());
    doc["outline"]
        .as_array_mut()
        .unwrap()
        .push(group("extra", "chapter", vec![]));
    assert_eq!(check(&mut store, &doc).unwrap_err().code(), "invalid");
}

#[test]
fn selected_screenplay_ranges_keep_their_original_scene_numbers() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = structured();
    doc["scenes"][1]["heading"] = json!("EXT. BRIDGE - DUSK #7-A#");
    let mut export = |format: &str, first_scene_number: Option<usize>| {
        let mut payload = json!({"project":doc,"format":format});
        if let Some(first) = first_scene_number {
            payload["firstSceneNumber"] = json!(first);
        }
        store
            .call("export", payload)
            .unwrap()
            .as_str()
            .unwrap()
            .to_owned()
    };
    let fountain = export("fountain", Some(9));
    assert!(fountain.contains("\n.A hidden ending #09#\n"));
    assert!(fountain.contains("\nEXT. BRIDGE - DUSK #10#\n"));
    assert!(fountain.contains("\n.Leave by boat #11#\n"));
    let fdx = export("fdx", Some(9));
    let xml = roxmltree::Document::parse(&fdx).unwrap();
    let numbers: Vec<_> = xml
        .descendants()
        .filter_map(|node| {
            let number = node.attribute("Number")?;
            assert_eq!(node.attribute("Type"), Some("Scene Heading"));
            Some(number)
        })
        .collect();
    assert_eq!(numbers, ["09", "10", "11"]);
    assert!(fdx.contains("<Text>EXT. BRIDGE - DUSK</Text>"));
    assert!(export("fountain", None).contains("\nEXT. BRIDGE - DUSK #7-A#\n"));
    assert!(!export("fdx", None).contains(" Number="));
    assert!(export("fountain", Some(10_000)).contains("\n.A hidden ending #10000#\n"));
}

#[test]
fn scene_numbering_requires_a_valid_integer_and_a_screenplay_format() {
    let mut store = Store::open(":memory:").unwrap();
    for (format, first) in [
        ("fountain", json!(0)),
        ("fdx", json!(10_001)),
        ("fdx", json!(-1)),
        ("fountain", json!(2.5)),
        ("fountain", json!("1")),
        ("csv", json!(1)),
        ("json", json!(1)),
    ] {
        let request = json!({"project":structured(),"format":format,"firstSceneNumber":first});
        assert_eq!(store.call("export", request).unwrap_err().code(), "invalid");
    }
}
