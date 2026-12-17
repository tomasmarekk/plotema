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

fn fdx(content: &str) -> Value {
    json!({"format":"fdx","title":"Drift","text":format!("<FinalDraft><Content>{content}</Content></FinalDraft>")})
}

#[test]
fn fdx_outline_and_notes_follow_their_scenes_and_never_become_action() {
    let mut store = Store::open(":memory:").unwrap();
    let input = fdx(r#"
        <Paragraph Type="Scene Heading"><Text>EXT. SHORE</Text></Paragraph>
        <Paragraph Type="Outline 1" StartsNewPage="Yes"><Text>Act </Text><Text>Two</Text></Paragraph>
        <Paragraph Type="Summary"><Text>Setup</Text></Paragraph>
        <Paragraph Type="Note"><Text>Question</Text></Paragraph>
        <Paragraph Type="Outline 3"><Text>Harbor</Text></Paragraph>
        <Paragraph Type="Summary"><Text>Tide</Text><ScriptNote><Paragraph><Text>Research</Text></Paragraph></ScriptNote></Paragraph>
        <Paragraph Type="Summary"><Text>Storm</Text></Paragraph>
        <Paragraph Type="Scene Heading" Number="3B"><SceneProperties Title="Float"><Summary><Paragraph><Text>Clouds</Text></Paragraph></Summary></SceneProperties><Text>EXT. PIER</Text></Paragraph>
        <Paragraph Type="Summary"><Text>Wind</Text></Paragraph>
        <Paragraph Type="Character"><Text>FINN</Text></Paragraph>
        <Paragraph Type="Note"><Text>Whisper</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text Style="Bold">Run.</Text></Paragraph>
        <Paragraph Type="Outline 2"><Text>Inland</Text></Paragraph>
        <Paragraph Type="Action"><Text>Sunrise.</Text></Paragraph>
        <Paragraph Type="Omitted Scene" Number="4"><Text>Missing</Text></Paragraph>
        <Paragraph Type="Summary"><Text>Secret</Text></Paragraph>
        <Paragraph Type="Note"><Text>Secret</Text></Paragraph>"#);
    let p = store.call("import", input).unwrap();
    let scenes = p["scenes"].as_array().unwrap();
    assert_eq!(scenes.len(), 4);
    assert_eq!(scenes[0]["notes"], "");
    let group = &p["outline"][1];
    assert_eq!(group["title"], "Act Two");
    assert_eq!(group["summary"], "Setup");
    assert_eq!(group["children"][0]["summary"], "Tide\nStorm");
    assert_eq!(scenes[1]["section"], "Harbor");
    assert_eq!(scenes[1]["productionNumber"], "3B");
    assert_ne!(scenes[1]["pageBreakBefore"], true);
    assert_eq!(scenes[1]["notes"], "Question\nResearch\nWhisper");
    assert_eq!(scenes[1]["synopsis"], "Clouds\nWind");
    assert_eq!(scenes[1]["blocks"].as_array().unwrap().len(), 1);
    assert_eq!(scenes[1]["blocks"][0]["text"], "Run.");
    assert_eq!(scenes[1]["blocks"][0]["speaker"], p["characters"][0]["id"]);
    assert_eq!(scenes[2]["section"], "Inland");
    assert_eq!(scenes[2]["blocks"][0]["text"], "Sunrise.");
    assert_eq!(scenes[3]["omitted"], true);
    assert!(!p.to_string().contains("Secret"));
}

#[test]
fn outline_only_drafts_start_with_one_editable_scene_and_paste_inherits_the_destination() {
    let mut store = Store::open(":memory:").unwrap();
    let plan = r#"<Paragraph Type="Outline 1"><Text>North</Text></Paragraph>
        <Paragraph Type="Outline 2"><Text>Pier</Text></Paragraph>
        <Paragraph Type="Summary"><Text>Plan</Text></Paragraph>"#;
    for source in [fdx(plan), upload("# North\n## Pier\n= Plan")] {
        let project = store.call("import", source).unwrap();
        assert_eq!(project["scenes"].as_array().unwrap().len(), 1);
        assert_eq!(project["scenes"][0]["blocks"], json!([]));
        assert_eq!(project["scenes"][0]["section"], "Pier");
        assert_eq!(project["outline"][0]["children"][0]["summary"], "Plan");
    }
    let dest = store
        .call("import", upload("# Home\n\nEXT. OUTPOST"))
        .unwrap();
    let saved = store.call("save", json!({"project":dest})).unwrap();
    let mut request = fdx(&format!(
        r#"{plan}
        <Paragraph Type="Scene Heading"><Text>EXT. DOCK</Text></Paragraph>
        <Paragraph Type="Summary"><Text>Arrival</Text></Paragraph>
        <Paragraph Type="Action"><Text>A horn sounds.</Text></Paragraph>"#
    ));
    request.as_object_mut().unwrap().remove("title");
    request["id"] = saved["id"].clone();
    request["revision"] = saved["revision"].clone();
    request["sceneId"] = saved["scenes"][0]["id"].clone();
    request["position"] = json!("append");
    request["mode"] = json!("scenes");
    let p = store.call("pasteApply", request).unwrap();
    assert_eq!(p["scenes"][1]["section"], "Home");
    assert_eq!(p["scenes"][1]["synopsis"], "Arrival");
    assert_eq!(p["scenes"][1]["blocks"][0]["text"], "A horn sounds.");
    assert!(!p.to_string().contains("Plan"));
}

#[test]
fn writers_choose_what_travels_with_a_linear_copy() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = store.call("import", upload("EXT. SAND - DAY\n\n# North & South\n= Opening\n= Depart\n\n## Pier\n= Dock\n\nINT. CABIN #2B#\n\n= First <tide>\n= Last wave\n\n[[Internal]]\n\n@Finn\nGo.\n\n.OMITTED #3#\n\n# Future\n= Return")).unwrap();
    p["scenes"][0]["choices"][0]["label"] = json!("Embark");
    p["scenes"][2]["synopsis"] = json!("Hidden");
    for format in ["fdx", "fountain"] {
        let send = |store: &mut Store, options: Value| {
            let data = store
                .call(
                    "export",
                    json!({"format":format,"project":p,"screenplay":options}),
                )
                .unwrap();
            let text = data.as_str().unwrap();
            assert!(!text.contains("Internal") && !text.contains("Hidden"));
            store
                .call(
                    "import",
                    json!({"title":"Draft","format":format,"text":text}),
                )
                .unwrap()
        };
        let default = send(&mut store, json!({}));
        assert!(default.get("outline").is_none());
        assert!(
            default["scenes"][0]["notes"]
                .as_str()
                .unwrap()
                .contains("Embark")
        );
        assert_eq!(default["scenes"][1]["synopsis"], "");
        let scenes = send(&mut store, json!({"summaries":true}));
        assert!(scenes.get("outline").is_none());
        assert_eq!(scenes["scenes"][1]["synopsis"], "First <tide>\nLast wave");
        let titles = send(&mut store, json!({"sections":true}));
        assert_eq!(titles["outline"][1]["summary"], "");
        assert_eq!(titles["scenes"][1]["synopsis"], "");
        let copy = send(
            &mut store,
            json!({"sections":true,"summaries":true,"branchNotes":false}),
        );
        assert_eq!(copy["outline"][0]["type"], "scene");
        assert_eq!(copy["outline"][1]["title"], "North & South");
        assert_eq!(copy["outline"][1]["summary"], "Opening\nDepart");
        assert_eq!(copy["outline"][1]["children"][0]["summary"], "Dock");
        assert_eq!(copy["outline"][2]["summary"], "Return");
        assert_eq!(copy["outline"][2]["children"], json!([]));
        assert_eq!(copy["scenes"][0]["notes"], "");
        assert_eq!(copy["scenes"][1]["section"], "Pier");
        assert_eq!(copy["scenes"][1]["productionNumber"], "2B");
        assert_eq!(copy["scenes"][1]["synopsis"], "First <tide>\nLast wave");
        assert_eq!(copy["scenes"][1]["blocks"][0]["text"], "Go.");
        assert_eq!(copy["scenes"][2]["omitted"], true);
    }
}

#[test]
fn unsafe_outline_conversions_fail_without_blocking_plain_exports() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = store
        .call(
            "import",
            upload("# One\n## Two\n### Three\n#### Four\nEXT. DAY\n\nEXT. NIGHT"),
        )
        .unwrap();
    let request = |project: &Value, format: &str| json!({"format":format,"project":project,"screenplay":{"sections":true,"summaries":true}});
    assert!(store.call("export", request(&p, "fdx")).is_err());
    assert!(store.call("export", request(&p, "json")).is_err());
    assert!(store.call("export", request(&p, "fountain")).is_ok());
    p["scenes"][0]["synopsis"] = json!("Open [[");
    assert!(store.call("export", request(&p, "fountain")).is_err());
    p["scenes"][0]["synopsis"] = json!("");
    p["outline"] = json!([{"type":"group","id":"a","kind":"act","title":"Opening","summary":"","children":[{"type":"scene","id":p["scenes"][0]["id"]}]},{"type":"scene","id":p["scenes"][1]["id"]}]);
    for format in ["fdx", "fountain"] {
        assert!(store.call("export", request(&p, format)).is_err());
        assert!(
            store
                .call("export", json!({"project":p,"format":format}))
                .is_ok()
        );
    }
    p.as_object_mut().unwrap().remove("outline");
    p["scenes"][1]["section"] = json!("New");
    let text = store.call("export", request(&p, "fountain")).unwrap();
    assert!(text.as_str().unwrap().contains("# New"));
}
