use plotema_core::Store;
use serde_json::{Value, json};

fn import(db: &mut Store, format: &str, text: &str) -> Value {
    db.call(
        "import",
        json!({"title":"Station","format":format,"text":text}),
    )
    .unwrap()
}

fn export(db: &mut Store, format: &str, project: &Value) -> String {
    db.call("export", json!({"format":format,"project":project}))
        .unwrap()
        .as_str()
        .unwrap()
        .to_string()
}

fn blocks(project: &Value) -> &[Value] {
    project["scenes"][0]["blocks"].as_array().unwrap()
}

fn compare(a: &Value, b: &Value) {
    assert_eq!(blocks(a).len(), blocks(b).len());
    for (a, b) in blocks(a).iter().zip(blocks(b)) {
        assert_eq!(a["kind"], b["kind"]);
        assert_eq!(a["text"], b["text"]);
        assert_eq!(a["emphasis"], b["emphasis"], "{}", a["text"]);
    }
}

#[test]
fn nested_crossing_and_escaped_fountain_marks_are_utf16_and_line_local() {
    let mut db = Store::open(":memory:").unwrap();
    let project = import(
        &mut db,
        "fountain",
        r#"!🪐 _A **B** C_!

!**one *two** three*

!_***all***_ and **\*42\***

!unmatched *words
on next line*

!Dial *10 or *21, then *30 and 45*.

!A * spaced * word \*literal\* and \_under\_.

!**A *B* C**"#,
    );
    let rows = blocks(&project);
    assert_eq!(rows[0]["text"], "🪐 A B C!");
    assert_eq!(
        rows[0]["emphasis"],
        json!([
            {"start":3,"end":5,"underline":true},
            {"start":5,"end":6,"underline":true,"bold":true},
            {"start":6,"end":8,"underline":true}
        ])
    );
    assert_eq!(rows[1]["text"], "one two three");
    assert_eq!(
        rows[1]["emphasis"],
        json!([
            {"start":0,"end":4,"bold":true},
            {"start":4,"end":7,"bold":true,"italic":true},
            {"start":7,"end":13,"italic":true}
        ])
    );
    assert_eq!(rows[2]["text"], "all and *42*");
    assert_eq!(
        rows[2]["emphasis"],
        json!([
            {"start":0,"end":3,"bold":true,"italic":true,"underline":true},
            {"start":8,"end":12,"bold":true}
        ])
    );
    assert_eq!(rows[3]["text"], "unmatched *words\non next line*");
    assert!(rows[3].get("emphasis").is_none());
    assert_eq!(rows[4]["text"], "Dial *10 or *21, then 30 and 45.");
    assert_eq!(rows[5]["text"], "A * spaced * word *literal* and _under_.");
    assert!(rows[5].get("emphasis").is_none());
    let out = export(&mut db, "fountain", &project);
    assert!(out.contains("**A *B* C**"));
    assert!(out.contains(r#"**\*42\***"#));
    compare(&project, &import(&mut db, "fountain", &out));
}

#[test]
fn fdx_styles_coalesce_across_nodes_but_not_across_notes_or_speakers() {
    let mut db = Store::open(":memory:").unwrap();
    let input = r#"<FinalDraft><Content>
    <Paragraph Type="Character"><Text Style="Bold">Sam</Text></Paragraph>
    <Paragraph Type="Dialogue">
    <Text>🌙 </Text><Text Style="Italic+Bold">A&amp;</Text><Text Style="Bold+Italic">B<!--x--><![CDATA[<]]></Text>
    <Text Style="underLINE+Bold+Italic+Strikeout">!</Text><Text Style="Normal">.</Text>
    <ScriptNote><Paragraph><Text Style="Bold">Internal</Text></Paragraph></ScriptNote>
    </Paragraph>
    <Paragraph Type="Transition"><Text Style="Underline">CUT TO:</Text></Paragraph>
    </Content></FinalDraft>"#;
    let project = import(&mut db, "fdx", input);
    let rows = blocks(&project);
    assert_eq!(rows[0]["text"], "🌙 A&B<!.");
    assert_eq!(
        rows[0]["emphasis"],
        json!([
            {"start":3,"end":7,"italic":true,"bold":true},
            {"start":7,"end":8,"italic":true,"bold":true,"underline":true}
        ])
    );
    assert_eq!(
        rows[1]["emphasis"],
        json!([{"start":0,"end":7,"underline":true}])
    );
    let out = export(&mut db, "fdx", &project);
    assert!(out.contains(r#"<Text Style="Bold+Italic">A&amp;B&lt;</Text>"#));
    assert!(out.contains(r#"<Text Style="Bold+Italic+Underline">!</Text>"#));
    assert!(!out.contains("Internal"));
    compare(&project, &import(&mut db, "fdx", &out));
    let out = export(&mut db, "fountain", &project);
    compare(&project, &import(&mut db, "fountain", &out));
}

#[test]
fn both_sides_of_dual_speech_survive_interchange_and_paste() {
    let mut db = Store::open(":memory:").unwrap();
    let p = import(
        &mut db,
        "fountain",
        "@Lee\n*No.*\n\n@Sam ^\n(_wait_)\n**Look!**",
    );
    let fdx = export(&mut db, "fdx", &p);
    let again = import(&mut db, "fdx", &fdx);
    compare(&p, &again);
    assert_eq!(blocks(&again)[2]["dualWith"], blocks(&again)[0]["id"]);
    let saved = db.call("save", json!({"project":p})).unwrap();
    let mut request = json!({"id":saved["id"],"revision":1,"sceneId":saved["scenes"][0]["id"],"format":"fdx","text":fdx,"position":"append","mode":"scenes"});
    let preview = db.call("pastePreview", request.clone()).unwrap();
    compare(&p, &preview);
    request["cast"] = Value::Array(
        preview["cast"]
            .as_array()
            .unwrap()
            .iter()
            .enumerate()
            .map(|(i, c)| json!({"cue":i,"mode":"existing","characterId":c["candidates"][0]}))
            .collect(),
    );
    let pasted = db.call("pasteApply", request).unwrap();
    assert_eq!(
        pasted["scenes"][1]["blocks"][2]["emphasis"],
        blocks(&p)[2]["emphasis"]
    );
}

#[test]
fn paste_edits_remap_and_transcripts_remain_literal() {
    let mut db = Store::open(":memory:").unwrap();
    let p = import(&mut db, "fountain", "!Door");
    let saved = db.call("save", json!({"project":p})).unwrap();
    let mut request = json!({"id":saved["id"],"revision":1,"sceneId":saved["scenes"][0]["id"],"format":"fountain","text":"!The *door*.","position":"append","mode":"blocks",
        "edits":[{"scene":0,"block":0,"kind":"action","text":"🌙 The door."}]});
    let preview = db.call("pastePreview", request.clone()).unwrap();
    assert_eq!(
        blocks(&preview)[0]["emphasis"],
        json!([{"start":7,"end":11,"italic":true}])
    );
    request["format"] = json!("plain");
    request["text"] = json!(r#"A *word* with _plain_ **stars** and C:\folder\file."#);
    request["edits"] = json!([]);
    let pasted = db.call("pasteApply", request.clone()).unwrap();
    assert_eq!(blocks(&pasted)[1]["text"], request["text"]);
    assert!(blocks(&pasted)[1].get("emphasis").is_none());
    let out = export(&mut db, "fountain", &pasted);
    compare(&pasted, &import(&mut db, "fountain", &out));
}

#[test]
fn passages_warn_for_lost_styles_and_project_added_parentheses() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = import(&mut db, "fountain", "@Lee\n(quiet)\nGo.");
    p["scenes"][0]["blocks"][0]["text"] = json!("quiet");
    p["scenes"][0]["blocks"][0]["emphasis"] = json!([{"start":0,"end":5,"bold":true}]);
    p["scenes"][0]["blocks"][1]["emphasis"] = json!([{"start":0,"end":2,"italic":true}]);
    let saved = db.call("save", json!({"project":p})).unwrap();
    let mut request = json!({"id":saved["id"],"revision":1,"sceneId":saved["scenes"][0]["id"],
        "blockIds":[blocks(&saved)[0]["id"],blocks(&saved)[1]["id"]],"format":"fountain"});
    let excerpt = db.call("passageExport", request.clone()).unwrap();
    assert_eq!(
        excerpt,
        json!({"text":"@Lee\n(**quiet**)\n*Go*.\n","pasteable":true})
    );
    request["format"] = json!("plain");
    let transcript = db.call("passageExport", request.clone()).unwrap();
    assert_eq!(
        transcript,
        json!({"text":"Lee: (quiet)\nLee: Go.\n","pasteable":false})
    );
    let out = export(&mut db, "fdx", &saved);
    let fdx = import(&mut db, "fdx", &out);
    assert_eq!(
        blocks(&fdx)[0]["emphasis"],
        json!([{"start":1,"end":6,"bold":true}])
    );
    let mut revised = saved;
    revised["scenes"][0]["blocks"][1]["text"] = json!("A B");
    db.call("save", json!({"project":revised})).unwrap();
    request["format"] = json!("fountain");
    request["revision"] = json!(2);
    let excerpt = db.call("passageExport", request).unwrap();
    assert_eq!(
        excerpt,
        json!({"text":"@Lee\n(**quiet**)\n*A* B\n","pasteable":false})
    );
}

#[test]
fn every_adjacent_style_transition_has_a_deterministic_round_trip() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = import(&mut db, "fountain", "!A🌙C");
    for left in 0..8 {
        for right in 0..8 {
            let mut marks: Vec<Value> = vec![];
            for (mask, start, end) in [(left, 0, 1), (right, 1, 3)] {
                if mask == 0 {
                    continue;
                }
                if start == 1 && left == right {
                    marks[0]["end"] = json!(3);
                    continue;
                }
                let mut m = json!({"start":start,"end":end});
                for (i, field) in ["bold", "italic", "underline"].iter().enumerate() {
                    if mask & (1 << i) != 0 {
                        m[*field] = json!(true);
                    }
                }
                marks.push(m);
            }
            if marks.is_empty() {
                continue;
            }
            p["scenes"][0]["blocks"][0]["emphasis"] = json!(marks);
            let out = export(&mut db, "fountain", &p);
            compare(&p, &import(&mut db, "fountain", &out));
        }
    }
}

#[test]
fn long_delimiter_runs_and_stars_adjacent_to_comments_are_safe() {
    let mut db = Store::open(":memory:").unwrap();
    let raw = format!("{} {}", "*".repeat(90_000), "_".repeat(700));
    let mut p = import(&mut db, "fountain", &format!("!{raw}"));
    assert_eq!(blocks(&p)[0]["text"], raw);
    p["scenes"][0]["blocks"][0]["text"] = json!("a/bc d/ *");
    p["scenes"][0]["blocks"][0]["emphasis"] = json!([
        {"start":2,"end":3,"italic":true},
        {"start":3,"end":4,"bold":true},
        {"start":5,"end":7,"bold":true,"italic":true}
    ]);
    let out = export(&mut db, "fountain", &p);
    assert!(!out.contains("/*"));
    let restored = import(&mut db, "fountain", &out);
    assert_eq!(blocks(&restored)[0]["text"], "a/bc d/ *");
    assert_eq!(
        blocks(&restored)[0]["emphasis"],
        json!([{"start":3,"end":4,"bold":true}])
    );
}

#[test]
fn fountain_reopens_on_each_line_and_fdx_retains_exact_whitespace() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = import(&mut db, "fountain", "!Before\nAfter");
    p["scenes"][0]["blocks"][0]["emphasis"] = json!([{"start":0,"end":12,"bold":true}]);
    let out = export(&mut db, "fountain", &p);
    assert!(out.contains("!**Before**\n**After**"));
    let restored = import(&mut db, "fountain", &out);
    assert_eq!(
        blocks(&restored)[0]["emphasis"],
        json!([
            {"start":0,"end":6,"bold":true},
            {"start":7,"end":12,"bold":true}
        ])
    );
    let out = export(&mut db, "fdx", &p);
    compare(&p, &import(&mut db, "fdx", &out));
}
