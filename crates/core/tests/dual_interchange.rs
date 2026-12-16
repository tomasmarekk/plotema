use plotema_core::Store;
use serde_json::{Value, json};

const PAIR: &str =
    "@Ren\nStay.\nHere.\n(holds breath)\n\n@Zoë ^\n(softly)\n(one breath)\nCome & see.\nPlease.\n";

fn import(store: &mut Store, format: &str, text: &str) -> Value {
    store
        .call(
            "import",
            json!({"title":"Bridge","format":format,"text":text}),
        )
        .unwrap()
}

fn export(store: &mut Store, format: &str, project: &Value) -> String {
    store
        .call("export", json!({"project":project,"format":format}))
        .unwrap()
        .as_str()
        .unwrap()
        .into()
}

fn saved(store: &mut Store, text: &str) -> Value {
    let p = import(store, "fountain", text);
    store.call("save", json!({"project":p})).unwrap()
}

fn anchors(blocks: &Value) -> Vec<(usize, usize)> {
    let lines = blocks.as_array().unwrap();
    lines
        .iter()
        .enumerate()
        .filter_map(|(i, b)| {
            let id = b.get("dualWith")?;
            assert_eq!(b["kind"], "dialogue");
            let left = lines.iter().position(|row| row["id"] == *id).unwrap();
            assert_eq!(lines[left]["kind"], "dialogue");
            Some((i, left))
        })
        .collect()
}

#[test]
fn fountain_and_fdx_pair_last_left_with_first_right_through_directions_and_breaks() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = import(
        &mut store,
        "fountain",
        &format!(
            "INT. BRIDGE\n\n===\n\n{PAIR}\n!The radio clicks.\n\nREN\nDown.\n\nANGEL^\nToo late.\n"
        ),
    );
    project["scenes"][0]["blocks"][1]["meta"] = json!({"direction":"Internal voice note"});
    // A chain of unassigned parentheticals inherits its following speaker.
    for index in [3, 4] {
        project["scenes"][0]["blocks"][index]["speaker"] = json!("");
    }
    for format in ["fdx", "fountain", "fdx"] {
        let blocks = &project["scenes"][0]["blocks"];
        assert_eq!(anchors(blocks), [(5, 1), (9, 8)]);
        assert_eq!(blocks[0]["pageBreakBefore"], true);
        assert_eq!(project["characters"][1]["name"], "Zoë");
        assert_eq!(blocks[5]["text"], "Come & see.");
        let text = export(&mut store, format, &project);
        assert!(!text.contains("Internal voice note"));
        assert!(!text.contains(blocks[1]["id"].as_str().unwrap()));
        if format == "fdx" {
            let doc = roxmltree::Document::parse(&text).unwrap();
            let pairs: Vec<_> = doc
                .descendants()
                .filter(|n| n.has_tag_name("DualDialogue"))
                .collect();
            assert_eq!(pairs.len(), 2);
            assert_eq!(
                pairs[0].parent().unwrap().attribute("StartsNewPage"),
                Some("Yes")
            );
            let kinds: Vec<_> = pairs[0]
                .children()
                .filter_map(|row| row.attribute("Type"))
                .collect();
            assert_eq!(
                kinds,
                [
                    "Character",
                    "Dialogue",
                    "Dialogue",
                    "Parenthetical",
                    "Character",
                    "Parenthetical",
                    "Parenthetical",
                    "Dialogue",
                    "Dialogue"
                ]
            );
            assert!(text.contains("Come &amp; see."));
        } else {
            assert!(text.contains(PAIR));
            assert!(text.contains("@ANGEL ^\nToo late."));
        }
        project = import(&mut store, format, &text);
    }
    assert_eq!(anchors(&project["scenes"][0]["blocks"]), [(5, 1), (9, 8)]);
}

#[test]
fn fdx_reads_wrapped_and_direct_groups_without_speaking_editorial_metadata() {
    let mut store = Store::open(":memory:").unwrap();
    let pair = r#"<DualDialogue>
        <Paragraph Type="Character"><Text>Ren</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Go</Text><Text> now.</Text>
            <ScriptNote><Paragraph Type="Dialogue"><Text>Editorial note</Text></Paragraph></ScriptNote></Paragraph>
        <Paragraph Type="Character"><Text>Jules</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Wait.</Text></Paragraph>
    </DualDialogue>"#;
    let input = format!(
        r#"<FinalDraft><Content>
        <Paragraph Type="Scene Heading"><Text>INT. ROOM</Text>
            <SceneProperties><Summary><Paragraph>{pair}</Paragraph></Summary></SceneProperties>
            <ScriptNote><Paragraph>{pair}</Paragraph></ScriptNote>
        </Paragraph>
        <Paragraph>{pair}</Paragraph>
        <Paragraph Type="Dialogue"><Text>Unassigned.</Text></Paragraph>
        {pair}
        <Paragraph Type="Omitted Scene" Number="03"><Text>Private</Text></Paragraph>
        <Paragraph>{pair}</Paragraph>
    </Content></FinalDraft>"#
    );
    let p = import(&mut store, "fdx", &input);
    let blocks = &p["scenes"][0]["blocks"];
    assert_eq!(blocks.as_array().unwrap().len(), 5);
    assert_eq!(anchors(blocks), [(1, 0), (4, 3)]);
    assert_eq!(blocks[0]["text"], "Go now.");
    assert_eq!(blocks[2]["speaker"], "");
    assert!(
        p["scenes"][0]["notes"]
            .as_str()
            .unwrap()
            .contains("Editorial note")
    );
    assert_eq!(p["scenes"][1]["blocks"], json!([]));
    let out = export(&mut store, "fdx", &p);
    assert!(!out.contains("Editorial note") && !out.contains("Private"));
}

#[test]
fn malformed_fdx_keeps_intervening_action_without_a_pair() {
    let mut store = Store::open(":memory:").unwrap();
    let input = r#"<FinalDraft><Content><Paragraph Type="General"><DualDialogue>
        <Paragraph Type="Character"><Text>Ren</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Run!</Text></Paragraph>
        <Paragraph Type="Action"><Text>The roof falls in.</Text></Paragraph>
        <Paragraph Type="Character"><Text>Zoë</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Where?</Text></Paragraph>
    </DualDialogue></Paragraph></Content></FinalDraft>"#;
    let p = import(&mut store, "fdx", input);
    let blocks = &p["scenes"][0]["blocks"];
    assert_eq!(blocks[1]["kind"], "action");
    assert_eq!(blocks[1]["text"], "The roof falls in.");
    assert!(anchors(blocks).is_empty());
}

#[test]
fn orphaned_or_ineligible_cues_never_attach_to_unrelated_lines() {
    let mut store = Store::open(":memory:").unwrap();
    for input in [
        "@Right ^\nOnly.",
        "LEFT\nOnly.\n\n!Wind.\n\nRIGHT ^\nAfter.",
        "LEFT\nOnly.\n\n===\n\nRIGHT ^\nAfter.",
        "LEFT\nOnly.\n\n@Left ^\nAfter.",
        "LEFT\nOnly.\n\nRIGHT ^\n(parenthetical only)\n\nNEXT\nAfter.",
        "LEFT\nOnly.\n\nINT. SOMEWHERE\n\nRIGHT ^\nAfter.",
        "LEFT\nOnly.\n\nMIDDLE\n(parenthetical only)\n\nRIGHT ^\nAfter.",
        "LEFT\nOnly.\n\n@ ^\nAfter.",
    ] {
        let project = import(&mut store, "fountain", input);
        for scene in project["scenes"].as_array().unwrap() {
            assert!(anchors(&scene["blocks"]).is_empty(), "{input}");
        }
        assert!(!export(&mut store, "fdx", &project).contains("<DualDialogue>"));
    }
    let project = import(&mut store, "fountain", "A\nA.\n\nB ^\nB.\n\nC ^\nC.");
    assert_eq!(anchors(&project["scenes"][0]["blocks"]), [(1, 0)]);
    let broken = r#"<FinalDraft><Content>
        <Paragraph Type="Character"><Text>Previous</Text></Paragraph>
        <Paragraph Type="Dialogue"><Text>Previous.</Text></Paragraph>
        <Paragraph><DualDialogue>
            <Paragraph Type="Character"><Text>First</Text></Paragraph>
            <Paragraph Type="Character"><Text>Second</Text></Paragraph>
            <Paragraph Type="Dialogue"><Text>After.</Text></Paragraph>
        </DualDialogue></Paragraph>
    </Content></FinalDraft>"#;
    let p = import(&mut store, "fdx", broken);
    assert!(anchors(&p["scenes"][0]["blocks"]).is_empty());
}

#[test]
fn passages_require_both_anchor_lines_and_never_look_beyond_the_selection() {
    let mut store = Store::open(":memory:").unwrap();
    let p = saved(
        &mut store,
        &format!("@Ren\nEarly.\n\n@Zoë ^\nNow.\n\n!Pause.\n\n{PAIR}"),
    );
    let scene = &p["scenes"][0];
    let blocks = scene["blocks"].as_array().unwrap();
    let mut passage = |range: std::ops::Range<usize>, format: &str| {
        let ids: Vec<_> = blocks[range].iter().map(|b| &b["id"]).collect();
        store
            .call(
                "passageExport",
                json!({"id":p["id"],"revision":1,"sceneId":scene["id"],
            "blockIds":ids,"format":format}),
            )
            .unwrap()
    };
    assert_eq!(
        passage(3..10, "fountain"),
        json!({"text":PAIR,"pasteable":true})
    );
    assert_eq!(
        passage(4..9, "fountain"),
        json!({"text":"@Ren\nHere.\n(holds breath)\n\n@Zoë ^\n(softly)\n(one breath)\nCome & see.\n","pasteable":true})
    );
    assert_eq!(
        passage(6..10, "fountain"),
        json!({"text":"@Zoë\n(softly)\n(one breath)\nCome & see.\nPlease.\n","pasteable":true})
    );
    assert!(
        !passage(3..8, "fountain")["text"]
            .as_str()
            .unwrap()
            .contains('^')
    );
    assert_eq!(passage(0..2, "plain")["pasteable"], false);
    assert_eq!(passage(0..1, "plain")["pasteable"], true);
}

fn paste_request(p: &Value, format: &str, text: &str) -> Value {
    json!({"id":p["id"],"revision":1,"sceneId":p["scenes"][0]["id"],"position":"append",
        "mode":"blocks","format":format,"text":text,
        "cast":[{"cue":0,"mode":"existing","characterId":p["characters"][0]["id"]},
            {"cue":1,"mode":"existing","characterId":p["characters"][1]["id"]}]})
}

#[test]
fn paste_rebuilds_local_ids_and_marks_only_the_first_right_dialogue() {
    for format in ["fountain", "fdx"] {
        let mut store = Store::open(":memory:").unwrap();
        let p = saved(&mut store, "@One\nHello.\n\n@Two\nWhy?\n\n!Lights.");
        let cue = "@Ren\nTalk.\n\n@Zoë (O.S.) ^\n(quietly)\nJust now.\nWait.";
        let text = if format == "fountain" {
            cue.to_string()
        } else {
            let import = import(&mut store, "fountain", cue);
            let fdx = export(&mut store, "fdx", &import);
            let first = fdx.find("<Paragraph Type=\"Character\"").unwrap();
            let last = fdx.find("</DualDialogue>").unwrap();
            format!(
                "<FinalDraft><Content><Paragraph><DualDialogue>{}</DualDialogue></Paragraph></Content></FinalDraft>",
                &fdx[first..last]
            )
        };
        let request = paste_request(&p, format, &text);
        let preview = store.call("pastePreview", request.clone()).unwrap();
        assert_eq!(preview["canApply"], true);
        let lines = preview["scenes"][0]["blocks"].as_array().unwrap();
        assert_eq!(lines.len(), 5);
        assert_eq!(lines[1]["text"], "(O.S.)");
        assert_eq!(lines[2]["text"], "(quietly)");
        for (i, line) in lines.iter().enumerate() {
            assert_eq!(
                line.get("dualDialogue").and_then(Value::as_bool),
                (i == 3).then_some(true)
            );
            assert!(line.get("dualWith").is_none());
        }
        let next = store.call("pasteApply", request).unwrap();
        let saved = &next["scenes"][0]["blocks"];
        assert_eq!(anchors(saved), [(6, 3)]);
        assert_eq!(saved[3]["speaker"], p["characters"][0]["id"]);
        assert_eq!(saved[6]["speaker"], p["characters"][1]["id"]);
    }
}

#[test]
fn corrections_and_recasting_cannot_leave_invisible_pair_references() {
    for mode in ["one", "none", "action"] {
        let mut store = Store::open(":memory:").unwrap();
        let p = saved(&mut store, "@One\nHello.\n\n@Two\nWhy?");
        let mut request = paste_request(&p, "fountain", "REN\nTalk.\n\nJULES ^\nI know.");
        match mode {
            "one" => request["cast"][1]["characterId"] = p["characters"][0]["id"].clone(),
            "none" => request["cast"][0] = json!({"cue":0,"mode":"none"}),
            _ => {
                request["edits"] =
                    json!([{"scene":0,"block":1,"kind":"action","text":"She turns."}])
            }
        }
        let preview = store.call("pastePreview", request.clone()).unwrap();
        assert_eq!(preview["canApply"], true);
        assert!(!preview.to_string().contains("dualDialogue"));
        let next = store.call("pasteApply", request).unwrap();
        assert!(anchors(&next["scenes"][0]["blocks"]).is_empty());
    }
}

#[test]
fn voice_changes_split_speeches_without_splitting_the_cast_or_spoken_text() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = import(
        &mut store,
        "fountain",
        "INT. STUDIO\n\nMARA\nHello.\n\nMARA (V.O.)\n(quietly)\nOne.\nTwo.\n\n@Ren (on radio) (CONT'D) ^\nNow.\n\n@MARA (O.S.)\nThree.\n\nMARA\nFour.\n\n@MARA (YOUNG)\nFive.",
    );
    for format in ["fdx", "fountain", "fdx", "fountain"] {
        let b = &p["scenes"][0]["blocks"];
        assert_eq!(p["characters"].as_array().unwrap().len(), 3);
        assert_eq!(p["characters"][0]["name"], "MARA");
        assert_eq!(p["characters"][1]["name"], "Ren");
        assert_eq!(p["characters"][2]["name"], "MARA (YOUNG)");
        assert_eq!(b.as_array().unwrap().len(), 8);
        assert_eq!(anchors(b), [(4, 3)]);
        for i in [1, 2, 3, 5, 6] {
            assert_eq!(b[i]["speaker"], b[0]["speaker"]);
        }
        for i in [0, 1, 6, 7] {
            assert!(b[i].get("cueExtension").is_none());
        }
        assert_eq!(b[1]["text"], "(quietly)");
        assert_eq!(b[1]["kind"], "parenthetical");
        assert_eq!(b[2]["text"], "One.");
        for i in [2, 3] {
            assert_eq!(b[i]["cueExtension"], "(V.O.)");
        }
        assert_eq!(b[4]["cueExtension"], "(on radio) (CONT'D)");
        assert_eq!(b[5]["cueExtension"], "(O.S.)");
        let text = export(&mut store, format, &p);
        assert_eq!(text.matches("MARA (V.O.)").count(), 1);
        if format == "fountain" {
            assert!(
                text.contains("@MARA (V.O.)\n(quietly)\nOne.\nTwo.\n\n@Ren (on radio) (CONT'D) ^")
            );
            assert!(text.contains("@MARA (O.S.)\nThree.\n\n@MARA\nFour."));
        }
        p = import(&mut store, format, &text);
    }
    let csv = export(&mut store, "csv", &p);
    assert!(csv.contains("(V.O.) · (quietly)"));
}

#[test]
fn an_actor_cannot_be_paired_with_their_own_voice_and_unknown_roles_stay_distinct() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = import(
        &mut store,
        "fountain",
        "MARA\nHere.\n\nMARA (V.O.) ^\nAgain.\n\n!Lights.",
    );
    let b = &p["scenes"][0]["blocks"];
    assert_eq!(p["characters"].as_array().unwrap().len(), 1);
    assert!(anchors(b).is_empty());
    assert!(!export(&mut store, "fdx", &p).contains("DualDialogue"));
    for (index, bad) in [
        (1, ""),
        (1, "(YOUNG)"),
        (1, "(V.O.)\n(O.S.)"),
        (1, "(O.S.) bystander"),
        (2, "(O.S.)"),
    ] {
        p["scenes"][0]["blocks"][index]["cueExtension"] = json!(bad);
        assert!(store.call("save", json!({"project":p})).is_err());
        p["scenes"][0]["blocks"][index]
            .as_object_mut()
            .unwrap()
            .remove("cueExtension");
    }
}

#[test]
fn inline_paste_preserves_cues_when_recasting_and_drops_them_on_conversion() {
    let mut store = Store::open(":memory:").unwrap();
    let p = saved(&mut store, "@One\nHello.\n\n@Two\nWhy?");
    let mut req = paste_request(
        &p,
        "plain",
        "Ren (O.S.): (whisper) Talk.\nZoe (ON PHONE): Now.",
    );
    req["keepCueExtensions"] = json!(true);
    let preview = store.call("pastePreview", req.clone()).unwrap();
    let b = &preview["scenes"][0]["blocks"];
    assert_eq!(b.as_array().unwrap().len(), 3);
    assert_eq!(b[0]["text"], "(whisper)");
    assert_eq!(b[1]["cueExtension"], "(O.S.)");
    assert_eq!(b[2]["cueExtension"], "(ON PHONE)");
    req["edits"] = json!([{"scene":0,"block":1,"kind":"action","text":"Footsteps."}]);
    let applied = store.call("pasteApply", req).unwrap();
    let b = &applied["scenes"][0]["blocks"];
    assert!(b[3].get("cueExtension").is_none());
    assert_eq!(b[4]["cueExtension"], "(ON PHONE)");
    assert_eq!(b[4]["speaker"], p["characters"][1]["id"]);
}
