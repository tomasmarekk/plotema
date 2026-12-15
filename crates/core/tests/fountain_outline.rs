use plotema_core::Store;
use serde_json::{Value, json};

fn upload(text: &str) -> Value {
    json!({"title":"Drift","format":"fountain","text":text})
}

#[test]
fn nested_sections_keep_summaries_and_scene_order_across_save_and_reopen() {
    let mut store = Store::open(":memory:").unwrap();
    let script = "EXT. ICE - NIGHT\n\n= Before the storm.\n\n# First light\n= Follow the footprints.\n= Find the boat.\n\n===\n\nINT. HUT #2A#\n\n= The knot.\n\n### Inlet\n\n[[Listen]]\n\n.Cold water\n\n@Finn\nNo.\n\n## Inlet\n\nEXT. BAY - DAWN\n\n# Epilogue\n\n= Still to come.";
    let incoming = store
        .call("import", upload(&script.replace('\n', "\r\n")))
        .unwrap();
    let saved = store.call("save", json!({"project":incoming})).unwrap();
    let p = store.call("get", json!({"id":saved["id"]})).unwrap();
    assert_eq!(p["outline"], incoming["outline"]);
    let scenes = p["scenes"].as_array().unwrap();
    assert_eq!(scenes.len(), 4);
    let leaf = |i: usize| json!({"type":"scene","id":scenes[i]["id"]});
    let nodes = p["outline"].as_array().unwrap();
    assert_eq!(nodes.len(), 3);
    assert_eq!(nodes[0], leaf(0));
    assert!(scenes[0].get("section").is_none());
    assert_eq!(scenes[0]["synopsis"], "Before the storm.");
    let act = &nodes[1];
    assert_eq!(act["title"], "First light");
    assert_eq!(act["summary"], "Follow the footprints.\nFind the boat.");
    assert_eq!(act["children"][0], leaf(1));
    assert_eq!(scenes[1]["section"], "First light");
    assert_eq!(scenes[1]["productionNumber"], "2A");
    assert_eq!(scenes[1]["pageBreakBefore"], true);
    assert_eq!(scenes[1]["synopsis"], "The knot.");
    assert_eq!(scenes[1]["notes"], "");
    assert_eq!(scenes[2]["notes"], "Listen");
    let children = act["children"].as_array().unwrap();
    assert_eq!(children.len(), 3);
    assert_ne!(children[1]["id"], children[2]["id"]);
    for i in [1, 2] {
        assert_eq!(children[i]["title"], "Inlet");
        assert_eq!(children[i]["children"], json!([leaf(i + 1)]));
        assert_eq!(scenes[i + 1]["section"], "Inlet");
    }
    assert_eq!(nodes[2]["summary"], "Still to come.");
    assert_eq!(nodes[2]["children"], json!([]));
    for pair in scenes.windows(2) {
        assert_eq!(pair[0]["choices"][0]["target"], pair[1]["id"]);
    }
    for format in ["fdx", "fountain"] {
        let out = store
            .call("export", json!({"format":format,"project":p}))
            .unwrap();
        let text = out.as_str().unwrap();
        for editorial in [
            "First light",
            "Follow the footprints.",
            "Inlet",
            "Still to come.",
        ] {
            assert!(!text.contains(editorial));
        }
    }
}

#[test]
fn only_structural_markers_create_groups_and_unheaded_prose_stays_inside_them() {
    let mut store = Store::open(":memory:").unwrap();
    let plain = store
        .call(
            "import",
            upload("/*\n# Gone\n*/\n\n!# On a sign\n\n@Finn\n#12, please."),
        )
        .unwrap();
    assert!(plain.get("outline").is_none());
    assert_eq!(plain["scenes"][0]["blocks"][0]["text"], "# On a sign");
    assert_eq!(plain["scenes"][0]["blocks"][1]["text"], "#12, please.");
    let p = store
        .call(
            "import",
            upload("# Wake\nOne.\n\n# Drift\n\nTwo.\n\n## Dusk\n\n= Private.\n\nEXT. PIER - DUSK"),
        )
        .unwrap();
    assert_eq!(p["scenes"].as_array().unwrap().len(), 3);
    assert_eq!(p["scenes"][0]["blocks"][0]["text"], "One.");
    assert_eq!(p["scenes"][1]["blocks"][0]["text"], "Two.");
    assert_eq!(p["scenes"][1]["section"], "Drift");
    assert_eq!(p["outline"][1]["children"][1]["summary"], "Private.");
    assert_eq!(p["scenes"][2]["synopsis"], "");
}

#[test]
fn section_limits_apply_to_real_nesting_and_reject_oversized_names_before_copying() {
    let mut store = Store::open(":memory:").unwrap();
    let sections = |n| {
        let mut text = String::new();
        for level in 1..=n {
            text.push_str(&format!("{} Scene\n", "#".repeat(level)));
        }
        upload(&(text + "EXT. PIER"))
    };
    assert!(store.call("import", sections(12)).is_ok());
    for input in [
        sections(13),
        upload(&format!("# {}\nEXT. PIER", "🌙".repeat(257))),
        upload(&("# Later\n".repeat(10_001) + "EXT. PIER")),
    ] {
        assert_eq!(store.call("import", input).unwrap_err().code(), "invalid");
    }
    let deep_marker = format!("{} Missing levels\nEXT. PIER", "#".repeat(4096));
    let p = store.call("import", upload(&deep_marker)).unwrap();
    assert_eq!(p["outline"][0]["title"], "Missing levels");
}

#[test]
fn inserting_a_selection_inherits_its_destination_without_dummy_scenes_or_group_text() {
    let mut store = Store::open(":memory:").unwrap();
    let p = store
        .call("import", upload("# Home\n\nINT. HALL\n\nA sound."))
        .unwrap();
    let saved = store.call("save", json!({"project":p})).unwrap();
    let mut request = json!({
        "id":saved["id"], "revision":saved["revision"], "sceneId":saved["scenes"][0]["id"],
        "position":"append", "format":"fountain",
        "text":"# Away\n\n= An outer thought.\n\n## Elsewhere\n\n= Another.\n\nEXT. GATE\n\n= Keep this.\n\nA step."
    });
    let preview = store.call("pastePreview", request.clone()).unwrap();
    assert_eq!(preview["mode"], "scenes");
    assert_eq!(preview["canApply"], true);
    assert_eq!(preview["scenes"].as_array().unwrap().len(), 1);
    request["mode"] = json!("scenes");
    let result = store.call("pasteApply", request).unwrap();
    assert_eq!(
        result["outline"][0]["children"][1]["id"],
        result["scenes"][1]["id"]
    );
    assert_eq!(result["scenes"][1]["section"], "Home");
    assert_eq!(result["scenes"][1]["synopsis"], "Keep this.");
    assert_eq!(result["scenes"][1]["blocks"][0]["text"], "A step.");
    assert!(!result.to_string().contains("Elsewhere"));
}
