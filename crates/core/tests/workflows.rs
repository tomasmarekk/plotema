use plotema_core::Store;
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"a", "revision":0, "title":"The early train", "updatedAt":0,
        "characters":[{"id":"c", "name":"Hana", "description":"", "color":"#aaccee"}],
        "scenes":[
            {"id":"s1", "title":"At the station", "heading":"INT. PLATFORM - DAWN", "notes":"internal",
             "synopsis":"", "status":"draft",
             "blocks":[{"id":"b1", "kind":"action", "speaker":"", "text":"Whistle blows."}],
             "choices":[
                {"id":"take", "target":"s1", "label":"Take the key", "condition":"!key", "effect":"key"},
                {"id":"leave", "target":"s2", "label":"Leave", "condition":"key", "effect":"!key"}
             ]},
            {"id":"s2", "title":"Outside the window", "heading":"INT. TRAIN - MORNING", "notes":"",
             "synopsis":"", "status":"review",
             "blocks":[{"id":"b2", "kind":"parenthetical", "speaker":"", "text":"quietly"},
                       {"id":"b3", "kind":"dialogue", "speaker":"c", "text":"We’ve got time."}],
             "choices":[]}
        ]
    })
}

fn save(store: &mut Store, project: &Value) -> Value {
    store.call("save", json!({"project":project})).unwrap()
}

#[test]
fn persists_revisions_checks_stale_edits_and_restores_without_truncating() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("workspace.sqlite3");
    let mut store = Store::open(&file).unwrap();
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
    let first = save(&mut store, &project());
    assert_eq!(first["revision"], 1);
    assert!(first["updatedAt"].as_i64().unwrap() > 0);
    assert_eq!(save(&mut store, &first), first);
    let mut second_client = Store::open(&file).unwrap();
    let mut edit = first.clone();
    edit["title"] = json!("Second title");
    let second = save(&mut store, &edit);
    assert_eq!(second["revision"], 2);
    assert_eq!(
        second_client
            .call("save", json!({"project":first}))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        second_client
            .call("restore", json!({"id":"a","revision":1,"fromRevision":1}))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        second_client
            .call("get", json!({"id":"a","revision":1}))
            .unwrap(),
        first
    );
    let restored = second_client
        .call("restore", json!({"id":"a","revision":2,"fromRevision":1}))
        .unwrap();
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["title"], first["title"]);
    drop(second_client);
    drop(store);
    let mut reopen = Store::open(&file).unwrap();
    assert_eq!(reopen.call("get", json!({"id":"a"})).unwrap(), restored);
    let history = reopen.call("history", json!({"id":"a"})).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 3);
    assert_eq!(history[0]["revision"], 3);
    assert_eq!(history[1]["title"], "Second title");
    let repeated = reopen
        .call("restore", json!({"id":"a","revision":3,"fromRevision":1}))
        .unwrap();
    assert_eq!(
        repeated["revision"], 4,
        "an explicit restore must always leave an audit entry"
    );
}

#[test]
fn archive_is_reversible_and_cannot_be_overwritten() {
    let mut store = Store::open(":memory:").unwrap();
    save(&mut store, &project());
    let archived = store
        .call("archive", json!({"id":"a","revision":1}))
        .unwrap();
    assert_eq!(archived["revision"], 2);
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
    assert_eq!(
        store.call("list", json!({"archived":true})).unwrap()[0]["id"],
        "a"
    );
    assert_eq!(
        store
            .call("save", json!({"project":archived}))
            .unwrap_err()
            .code(),
        "conflict"
    );
    let unarchived = store
        .call("unarchive", json!({"id":"a","revision":2}))
        .unwrap();
    assert_eq!(unarchived["revision"], 3);
    assert_eq!(unarchived["scenes"], project()["scenes"]);
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 3);
}

#[test]
fn invalid_documents_never_write_rows() {
    let mut store = Store::open(":memory:").unwrap();
    for (field, value) in [
        ("/id", json!("")),
        ("/scenes/1/id", json!("s1")),
        ("/characters/0/color", json!("#FFE")),
        ("/scenes/1/blocks/1/id", json!("b1")),
        ("/scenes/0/choices/0/target", json!("absent")),
        ("/scenes/0/choices/0/id", json!("b1")),
        ("/scenes/1/blocks/1/speaker", json!("missing")),
        ("/scenes/0/status", json!("invalid")),
        ("/scenes", json!([])),
    ] {
        let mut p = project();
        *p.pointer_mut(field).unwrap() = value;
        assert_eq!(
            store.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid",
            "{field}"
        );
    }
    assert_eq!(
        store.call("get", json!({"id":"a"})).unwrap_err().code(),
        "not_found"
    );
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn replay_enforces_flags_and_scene_membership() {
    let mut store = Store::open(":memory:").unwrap();
    let p = project();
    let play = |path: &[&str]| json!({"project":p, "path":path});
    assert_eq!(
        store.call("play", play(&[])).unwrap(),
        json!({"sceneId":"s1","flags":[],"available":["take"],
            "blocked":[{"id":"leave","condition":"key"}],"trail":["s1"],"values":{},"lastChanges":[]})
    );
    assert_eq!(
        store.call("play", play(&["take"])).unwrap(),
        json!({"sceneId":"s1","flags":["key"],"available":["leave"],
            "blocked":[{"id":"take","condition":"!key"}],"trail":["s1","s1"],"values":{},"lastChanges":[]})
    );
    assert_eq!(
        store.call("play", play(&["take", "leave"])).unwrap(),
        json!({"sceneId":"s2","flags":[],"available":[],"blocked":[],"trail":["s1","s1","s2"],"values":{},"lastChanges":[]})
    );
    for path in [
        vec!["leave"],
        vec!["take", "take"],
        vec!["take", "leave", "take"],
        vec!["other"],
    ] {
        assert_eq!(
            store.call("play", play(&path)).unwrap_err().code(),
            "invalid"
        );
    }
    assert_eq!(
        store
            .call("play", json!({"project":p,"start":"s2"}))
            .unwrap()["sceneId"],
        "s2"
    );
    assert!(
        store
            .call("play", json!({"project":p,"start":"s3"}))
            .is_err()
    );
}

fn has_issue(analysis: &Value, code: &str, scene: &str) -> bool {
    analysis["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|issue| issue["code"] == code && issue["sceneId"] == scene)
}

#[test]
fn analysis_distinguishes_valid_loops_traps_blocked_choices_and_draft_issues() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut analyze = |p: &Value| store.call("analyze", json!({"project":p})).unwrap();
    assert_eq!(
        analyze(&p),
        json!({"complete":true,"endings":1,"reachable":2,"issues":[],"words":6})
    );
    p["scenes"][0]["choices"][0]["effect"] = json!("");
    let trapped = analyze(&p);
    assert!(has_issue(&trapped, "noExit", "s1"));
    assert!(has_issue(&trapped, "neverAvailable", "s1"));
    assert!(has_issue(&trapped, "unreachable", "s2"));
    assert_eq!(trapped["endings"], 0);
    p["scenes"][0]["choices"][0]["condition"] = json!("bad expression");
    p["scenes"][0]["choices"][1]["label"] = json!("  TAKE the key ");
    p["scenes"][0]["blocks"][0]["text"] = json!(" ");
    p["scenes"][1]["blocks"][1]["text"] = json!("");
    p["scenes"][1]["blocks"][1]["speaker"] = json!("");
    let report = analyze(&p);
    for code in ["emptyScene", "invalidFlag", "duplicateChoice", "blocked"] {
        assert!(has_issue(&report, code, "s1"), "{code}");
    }
    for code in ["missingSpeaker", "emptyBlock"] {
        assert!(has_issue(&report, code, "s2"), "{code}");
    }
}

#[test]
fn state_explosion_is_bounded_and_never_reported_as_unreachable() {
    let mut p = project();
    let mut choices = Vec::new();
    for i in 0..24 {
        choices.push(
            json!({"id":format!("set{i}"),"target":"s1","label":format!("Set {i}"),
            "condition":format!("!f{i}"),"effect":format!("f{i}")}),
        );
    }
    p["scenes"][0]["choices"] = json!(choices);
    let report = Store::open(":memory:")
        .unwrap()
        .call("analyze", json!({"project":p}))
        .unwrap();
    assert_eq!(report["complete"], false);
    assert_eq!(report["issues"].as_array().unwrap().len(), 1);
    assert!(has_issue(&report, "capacity", "s1"));
}

#[test]
fn long_linear_outline_is_checked_without_recursion() {
    let mut p = project();
    let mut scenes = Vec::new();
    for i in 0..10_000 {
        let next = if i == 9_999 {
            json!([])
        } else {
            json!([{"id":format!("e{i}"),"target":format!("s{}",i+1),
                "label":"","condition":"","effect":format!("read{i}")}])
        };
        scenes.push(json!({
            "id":format!("s{i}"),"title":format!("Scene {i}"),"heading":"","synopsis":"","notes":"",
            "status":"draft","choices":next,
            "blocks":[{"id":format!("l{i}"),"kind":"dialogue","text":"Hello.","speaker":"c"}]
        }));
    }
    p["scenes"] = Value::Array(scenes);
    let report = Store::open(":memory:")
        .unwrap()
        .call("analyze", json!({"project":p}))
        .unwrap();
    assert_eq!(
        report,
        json!({"issues":[],"reachable":10_000,"endings":1,"complete":true,"words":10_000})
    );
    // One blocked final scene makes every previous state unable to finish.
    // All ten thousand witnesses must share the same chain of route nodes.
    p["scenes"][9_999]["choices"] = json!([{
        "id":"return","target":"s0","label":"","condition":"absent","effect":""
    }]);
    let report = Store::open(":memory:")
        .unwrap()
        .call("analyze", json!({"project":p}))
        .unwrap();
    assert_eq!(report["complete"], true);
    assert_eq!(report["routes"].as_array().unwrap().len(), 10_000);
    let issues = report["issues"].as_array().unwrap();
    assert_eq!(issues.len(), 10_001);
    for (i, issue) in issues.iter().take(10_000).enumerate() {
        assert_eq!(issue["witness"], i);
        if i > 0 {
            assert_eq!(
                report["routes"][i],
                json!({"parent":i-1,"choice":format!("e{}",i-1)})
            );
        }
    }
    assert_eq!(issues[10_000]["witness"], 9_999);
    assert_eq!(issues[10_000]["choiceIds"], json!(["return"]));
    assert!(serde_json::to_vec(&report).unwrap().len() < 2 * 1024 * 1024);
}

fn export(store: &mut Store, p: &Value, format: &str) -> String {
    store
        .call("export", json!({"project":p,"format":format}))
        .unwrap()
        .as_str()
        .unwrap()
        .to_string()
}

fn import(store: &mut Store, text: &str, format: &str) -> Value {
    store
        .call(
            "import",
            json!({"text":text,"format":format,"title":"Fallback"}),
        )
        .unwrap()
}

#[test]
fn json_roundtrip_retains_logic_and_stable_ids_in_a_new_project() {
    let mut store = Store::open(":memory:").unwrap();
    let original = save(&mut store, &project());
    let text = export(&mut store, &original, "json");
    let copy = import(&mut store, &text, "json");
    assert_ne!(copy["id"], original["id"]);
    assert_eq!(copy["revision"], 0);
    assert_eq!(copy["updatedAt"], 0);
    for field in ["title", "scenes", "characters"] {
        assert_eq!(copy[field], original[field]);
    }
    assert_eq!(
        store
            .call("list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    save(&mut store, &copy);
    assert_eq!(
        store
            .call("list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn linear_exports_keep_screenplay_content_and_do_not_disclose_working_notes() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1]["blocks"][1]["text"] = json!("Me & you <3 \"now\".");
    for format in ["fdx", "fountain"] {
        let output = export(&mut store, &p, format);
        assert!(!output.contains("internal"));
        let copy = import(&mut store, &output, format);
        assert_eq!(copy["title"], p["title"]);
        assert_eq!(copy["characters"][0]["name"], "Hana");
        assert_eq!(
            copy["scenes"][0]["choices"][0]["target"],
            copy["scenes"][1]["id"]
        );
        assert_eq!(copy["scenes"][1]["blocks"][0]["kind"], "parenthetical");
        assert_eq!(
            copy["scenes"][1]["blocks"][1]["text"],
            p["scenes"][1]["blocks"][1]["text"]
        );
        assert_eq!(
            copy["scenes"][1]["blocks"][1]["speaker"],
            copy["characters"][0]["id"]
        );
        assert!(
            copy["scenes"][0]["notes"]
                .as_str()
                .unwrap()
                .contains("Take the key")
        );
    }
}

#[test]
fn fountain_handles_forced_and_natural_elements_unicode_and_omissions() {
    let mut store = Store::open(":memory:").unwrap();
    let text = "\u{feff}Title: Dawn\r\nAuthor: P.\r\n\r\nINT. ROOM - DAY\r\n\r\n/*omit*/!A bell.\n\nHANA\n(quietly)\nGood morning.\n\nCUT TO:\n\n.The yard\n\n@Hana\nおはよう。\n\n[[Look at this later]]";
    let p = import(&mut store, text, "fountain");
    assert_eq!(p["title"], "Dawn");
    assert_eq!(p["scenes"].as_array().unwrap().len(), 2);
    assert_eq!(p["scenes"][0]["blocks"][0]["text"], "A bell.");
    assert_eq!(p["scenes"][0]["blocks"][3]["kind"], "transition");
    assert_eq!(p["characters"].as_array().unwrap().len(), 1);
    assert_eq!(p["scenes"][1]["blocks"][0]["text"], "おはよう。");
    assert_eq!(p["scenes"][1]["notes"], "Look at this later");
}

#[test]
fn fdx_reads_rich_text_runs_and_rejects_doctypes_and_foreign_documents() {
    let mut store = Store::open(":memory:").unwrap();
    let content = r#"<FinalDraft><Content><Paragraph Type="Scene Heading"><Text>EXT. RIVER</Text></Paragraph>
        <Paragraph Type="Action"><Text>雨</Text><Text Style="Bold">の日</Text></Paragraph></Content></FinalDraft>"#;
    let p = import(&mut store, content, "fdx");
    assert_eq!(p["scenes"][0]["blocks"][0]["text"], "雨の日");
    for invalid in [
        format!("<!DOCTYPE FinalDraft [<!ENTITY name 'x'>]>{content}"),
        "<other/>".into(),
    ] {
        assert_eq!(
            store
                .call("import", json!({"text":invalid,"format":"fdx"}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
}

#[test]
fn csv_has_stable_ids_directions_choices_and_escaped_formula_like_text() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1]["blocks"][1]["text"] = json!("=test,\n\"quote\"");
    let csv = export(&mut store, &p, "csv");
    assert!(csv.contains("\"b3\",\"s2\",\"Outside the window\",\"dialogue\",\"c\",\"Hana\",\"quietly\",\"\t=test,\n\"\"quote\"\"\""));
    assert!(csv.contains("\"take\",\"s1\",\"At the station\",\"choice\""));
    assert!(!csv.contains("Whistle blows."));
    assert!(!csv.contains("internal"));
}

#[test]
fn fountain_notes_are_never_spoken_or_included_in_csv() {
    let mut store = Store::open(":memory:").unwrap();
    let input = "INT. STUDIO\n\n@Akira\n[[take two]]Hello.\n\nEXT. PARK [[setup]]\n\n@Akira\n文[[line\n\nnote]]字";
    let p = import(&mut store, input, "fountain");
    let csv = export(&mut store, &p, "csv");
    assert_eq!(p["scenes"][0]["notes"], "take two");
    assert_eq!(p["scenes"][1]["notes"], "setup\nline\n\nnote");
    assert_eq!(p["scenes"][1]["blocks"][0]["text"], "文字");
    assert!(!csv.contains("take two"));
    assert!(!csv.contains("note"));
    assert_eq!(
        store.call("analyze", json!({"project":p})).unwrap()["words"],
        3
    );
}

#[test]
fn fdx_does_not_assign_unknown_lines_to_previous_speaker() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][1]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"b4","kind":"dialogue","text":"Who said that?","speaker":""}));
    let fdx = export(&mut store, &p, "fdx");
    let p = import(&mut store, &fdx, "fdx");
    assert_eq!(p["scenes"][1]["blocks"][2]["speaker"], "");
}

#[test]
fn playback_can_reproduce_a_specific_state_without_changing_the_project() {
    let p = project();
    let mut store = Store::open(":memory:").unwrap();
    let run = |initial: Value, path: Value| json!({"project":p, "start":"s1", "initial":initial, "path":path});
    let first = store
        .call("play", run(json!(["key", "seen", "key"]), json!([])))
        .unwrap();
    assert_eq!(
        first,
        json!({
            "sceneId":"s1","flags":["key","seen"],"available":["leave"],
            "blocked":[{"id":"take","condition":"!key"}],"trail":["s1"],"values":{},"lastChanges":[]
        })
    );
    let final_frame = store
        .call("play", run(json!(["key", "seen"]), json!(["leave"])))
        .unwrap();
    assert_eq!(final_frame["flags"], json!(["seen"]));
    assert_eq!(final_frame["trail"], json!(["s1", "s2"]));
    for bad in [json!(["!key"]), json!([""]), json!(["bad input"])] {
        assert_eq!(
            store.call("play", run(bad, json!([]))).unwrap_err().code(),
            "invalid"
        );
    }
    let original = store.call("play", json!({"project":p})).unwrap();
    assert_eq!(original["flags"], json!([]));
    assert_eq!(original["available"], json!(["take"]));
}

fn production() -> Value {
    let mut p = project();
    p["characters"].as_array_mut().unwrap().push(json!({
        "id":"l","name":"Ivan","description":"","color":"#121212"
    }));
    p["scenes"][1]["section"] = json!("Act II");
    p["scenes"][1]["blocks"][1]["meta"] = json!({
        "listener":"l","direction":"slowly","assignee":"Bo","tags":"day, train",
        "status":"final","voice":"pickup",
        "translations":{"pt-BR":{"text":"Temos tempo.","status":"review"},
            "ja":{"text":"時間はある。","status":"draft"}}
    });
    p
}

#[test]
fn legacy_revision_and_production_metadata_roundtrip_without_shape_changes() {
    let mut store = Store::open(":memory:").unwrap();
    let old_text = serde_json::to_string(&project()).unwrap();
    let old = import(&mut store, &old_text, "json");
    assert_eq!(old["scenes"], project()["scenes"]);
    let old = save(&mut store, &old);
    let mut updated = production();
    updated["id"] = old["id"].clone();
    updated["revision"] = old["revision"].clone();
    let updated = save(&mut store, &updated);
    let read = store.call("get", json!({"id":old["id"]})).unwrap();
    assert_eq!(read, updated);
    let exported = export(&mut store, &read, "json");
    let copy = import(&mut store, &exported, "json");
    assert_eq!(copy["scenes"], production()["scenes"]);
    let restored = store
        .call(
            "restore",
            json!({"id":old["id"],"revision":2,"fromRevision":1}),
        )
        .unwrap();
    assert_eq!(restored["scenes"], old["scenes"]);
    assert_eq!(
        store
            .call("get", json!({"id":old["id"],"revision":2}))
            .unwrap(),
        updated
    );
}

#[test]
fn rejects_unknown_listener_malformed_translation_and_invalid_production_states() {
    let mut store = Store::open(":memory:").unwrap();
    for (field, value) in [
        ("listener", json!("absent")),
        ("status", json!("ok")),
        ("voice", json!("done")),
        ("direction", json!("x".repeat(16_385))),
        (
            "translations",
            json!({"__proto__":{"text":"x","status":"review"}}),
        ),
        (
            "translations",
            json!({"fr--CA":{"text":"x","status":"review"}}),
        ),
        ("translations", json!({"fr":{"text":"x","status":"bogus"}})),
        (
            "translations",
            json!({"fr":{"text":"x","status":"review"},"FR":{"text":"y","status":"draft"}}),
        ),
    ] {
        let mut p = production();
        p["scenes"][1]["blocks"][1]["meta"][field] = value;
        assert_eq!(
            store.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid",
            "{field}"
        );
    }
}

#[test]
fn csv_filters_exact_dialogue_ids_and_only_includes_requested_language() {
    let mut store = Store::open(":memory:").unwrap();
    let p = production();
    let request = |ids: Value| json!({"project":p,"format":"csv","lineIds":ids,"locale":"pt-BR"});
    let export = store.call("export", request(json!(["b3"]))).unwrap();
    let csv = export.as_str().unwrap();
    assert_eq!(csv.lines().count(), 2);
    assert!(csv.contains("section,listener_id,listener,assignee,tags,status,voice,locale,translation,translation_status"));
    assert!(csv.contains("\"quietly · slowly\",\"We’ve got time.\""));
    assert!(csv.contains("\"Act II\",\"l\",\"Ivan\",\"Bo\",\"day, train\",\"final\",\"pickup\",\"pt-BR\",\"Temos tempo.\",\"review\""));
    assert!(!csv.contains("Take the key"));
    assert!(!csv.contains("時間はある"));
    let header = store.call("export", request(json!([]))).unwrap();
    assert_eq!(header.as_str().unwrap().lines().count(), 1);
    for bad in [json!(["b1"]), json!(["nonexistent"]), json!(["take"])] {
        assert_eq!(
            store.call("export", request(bad)).unwrap_err().code(),
            "invalid"
        );
    }
    let legacy = store
        .call(
            "export",
            json!({"project":project(),"format":"csv","locale":"de"}),
        )
        .unwrap();
    assert!(
        legacy
            .as_str()
            .unwrap()
            .contains("\"review\",\"pending\",\"de\",\"\",\"missing\"")
    );
    assert_eq!(legacy.as_str().unwrap().lines().count(), 4);
    assert_eq!(
        store
            .call(
                "export",
                json!({"project":p,"format":"csv","locale":"bad tag"})
            )
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn scene_save_preserves_unrelated_content_history_and_approval_rules() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("workspace.sqlite3");
    let mut store = Store::open(&file).unwrap();
    let mut p = project();
    p["scenes"][1]["blocks"][1]["meta"] = json!({
        "translations":{"fr":{"text":"On a le temps.","status":"final"}}
    });
    let first = save(&mut store, &p);
    let mut scene = first["scenes"][1].clone();
    scene["blocks"][1]["text"] = json!("We are late.");
    let mut payload = json!({"id":"a","revision":1,"scenes":[scene]});
    let receipt = store.call("saveScenes", payload.clone()).unwrap();
    let second = store.call("get", json!({"id":"a"})).unwrap();
    assert_eq!(
        receipt,
        json!({"id":"a","revision":2,"updatedAt":second["updatedAt"]})
    );
    assert_eq!(second["scenes"][0], first["scenes"][0]);
    assert_eq!(second["characters"], first["characters"]);
    assert_eq!(second["scenes"][1]["blocks"][1]["text"], "We are late.");
    assert_eq!(
        second["scenes"][1]["blocks"][1]["meta"]["translations"]["fr"]["status"],
        "review"
    );
    assert_eq!(
        store
            .call("saveScenes", payload.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    payload["revision"] = json!(2);
    payload["scenes"][0] = second["scenes"][1].clone();
    assert_eq!(store.call("saveScenes", payload).unwrap(), receipt);

    // Both scenes change together, regardless of the order on the wire.
    let mut edited = second["scenes"].clone();
    let moved = edited[0]["blocks"].as_array_mut().unwrap().pop().unwrap();
    edited[1]["blocks"].as_array_mut().unwrap().push(moved);
    let receipt = store
        .call(
            "saveScenes",
            json!({"id":"a","revision":2,"scenes":[edited[1],edited[0]]}),
        )
        .unwrap();
    assert_eq!(receipt["revision"], 3);
    drop(store);
    let mut reopened = Store::open(&file).unwrap();
    assert_eq!(
        reopened.call("get", json!({"id":"a"})).unwrap()["scenes"],
        edited
    );
    assert_eq!(
        reopened
            .call("get", json!({"id":"a","revision":2}))
            .unwrap(),
        second
    );
    assert_eq!(
        reopened
            .call("get", json!({"id":"a","revision":1}))
            .unwrap(),
        first
    );
    assert_eq!(
        reopened
            .call("history", json!({"id":"a"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn invalid_scene_changes_never_commit_a_partial_revision() {
    let mut store = Store::open(":memory:").unwrap();
    let first = save(&mut store, &project());
    let mut a = first["scenes"][0].clone();
    a["title"] = json!("Must not stick");
    let mut b = first["scenes"][1].clone();
    b["blocks"][0]["id"] = json!("b1");
    let mut absent = b.clone();
    absent["id"] = json!("missing");
    for scenes in [
        json!([]),
        json!([a, a]),
        json!([a, absent]),
        json!([a, b]),
        json!([b]),
    ] {
        assert_eq!(
            store
                .call("saveScenes", json!({"id":"a","revision":1,"scenes":scenes}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    for extra in ["title", "project", "characters", "updatedAt"] {
        assert_eq!(
            store
                .call(
                    "saveScenes",
                    json!({"id":"a","revision":1,"scenes":[a],extra:"unexpected"})
                )
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    assert_eq!(store.call("get", json!({"id":"a"})).unwrap(), first);
    store
        .call("archive", json!({"id":"a","revision":1}))
        .unwrap();
    assert!(
        store
            .call("saveScenes", json!({"id":"a","revision":2,"scenes":[a]}))
            .is_err()
    );
    assert_eq!(
        store
            .call("history", json!({"id":"a"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn paged_dialogue_uses_the_same_rows_and_csv_as_the_full_editor() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = production();
    p["scenes"][1]["productionNumber"] = json!("2B");
    let mut cut = p["scenes"][1].clone();
    cut["id"] = json!("cut");
    cut["omitted"] = json!(true);
    cut["productionNumber"] = json!("2C");
    cut["blocks"] = json!([{"id":"extra","kind":"dialogue","text":"=1+2","speaker":"l"}]);
    p["scenes"].as_array_mut().unwrap().push(cut);
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let mut req = json!({"id":"a","revision":1,"omitted":false,"query":"TEMPO","lineFilter":{
        "kind":"dialogue","speaker":"l","listener":"c","bothWays":true,"voice":"pickup",
        "locale":"pt-BR","translation":"review"
    }});
    let page = store.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(page["total"], 1);
    let line = &page["rows"][0];
    assert_eq!(line["id"], "b3");
    assert_eq!(line["sceneId"], "s2");
    assert_eq!(line["productionNumber"], "2B");
    assert_eq!(line["speaker"], "Hana");
    assert_eq!(line["listener"], "Ivan");
    assert_eq!(line["direction"], "quietly · slowly");
    assert_eq!(line["position"], 1);
    assert_eq!(line["translation"], "Temos tempo.");
    assert!(!page.to_string().contains("時間はある"));
    req["lineFilter"]["bothWays"] = json!(false);
    assert_eq!(
        store.call("scriptDialogue", req.clone()).unwrap()["total"],
        0
    );
    req["lineFilter"]["bothWays"] = json!(true);
    req["csv"] = json!({"bytes":0});
    let part = store.call("scriptDialogue", req.clone()).unwrap();
    let full = store
        .call(
            "export",
            json!({"project":p,"format":"csv","lineIds":["b3"],"locale":"pt-BR"}),
        )
        .unwrap();
    assert_eq!(part["text"], full);
    assert_eq!(part["bytes"], full.as_str().unwrap().len());
    for ids in [
        json!([]),
        json!(["b3", "b3"]),
        json!(["extra", "b3"]),
        json!(["b2"]),
        json!(["unknown"]),
    ] {
        req["csv"]["lineIds"] = ids;
        assert_eq!(
            store
                .call("scriptDialogue", req.clone())
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    for locale in [Value::Null, json!("pt-BR")] {
        let mut req = json!({"id":"a","revision":1,"lineFilter":{"locale":locale},"omitted":true});
        let all = store.call("scriptDialogue", req.clone()).unwrap();
        assert_eq!(all["total"], 2);
        assert_eq!(all["rows"][1]["omitted"], true);
        req["csv"] = json!({"bytes":0,"lineIds":["extra","b3"]});
        let part = store.call("scriptDialogue", req).unwrap();
        let full = store
            .call(
                "export",
                json!({"project":p,"format":"csv","lineIds":["extra","b3"],"locale":locale}),
            )
            .unwrap();
        assert_eq!(part["text"], full);
        assert!(part["text"].as_str().unwrap().contains("\t=1+2"));
    }
}

#[test]
fn dialogue_csv_continues_across_pages_without_skips_or_duplicate_headers() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = production();
    let ids = (0..553).map(|i| format!("b{i:04}")).collect::<Vec<_>>();
    p["scenes"][1]["blocks"]=json!(ids.iter().enumerate().map(|(i,id)|{
        json!({"id":id,"kind":"dialogue","speaker":"c","text":format!("Frame {i}, \"{}\"\n{}", "雨".repeat(i%41), "♫".repeat(i%201))})
    }).collect::<Vec<_>>());
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut req = json!({"id":"a","revision":1,"omitted":false,"offset":520});
    let page = db.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len(), 33);
    assert_eq!(page["rows"][0]["id"], ids[520]);
    req["offset"] = json!(0);
    req["csv"] = json!({"bytes":0});
    let first = db.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(first["count"], 512);
    req["offset"] = first["count"].clone();
    req["csv"]["bytes"] = first["bytes"].clone();
    let second = db.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(second["count"], 41);
    let full = db
        .call("export", json!({"project":p,"format":"csv","lineIds":ids}))
        .unwrap();
    assert_eq!(
        first["text"].as_str().unwrap().to_owned() + second["text"].as_str().unwrap(),
        full.as_str().unwrap()
    );
    assert_eq!(second["bytes"], full.as_str().unwrap().len());

    let mut bulk = req.clone();
    bulk["offset"] = json!(0);
    assert_eq!(page["csvMaxRows"], 8192);
    bulk["csv"] = json!({"bytes":0,"maxRows":page["csvMaxRows"]});
    let part = db.call("scriptDialogue", bulk.clone()).unwrap();
    assert_eq!(part["count"], 553);
    assert_eq!(part["text"], full);
    assert_eq!(part["bytes"], second["bytes"]);
    bulk["csv"]["maxRows"] = json!(1);
    let one = db.call("scriptDialogue", bulk.clone()).unwrap();
    assert_eq!(one["count"], 1);
    assert!(
        full.as_str()
            .unwrap()
            .starts_with(one["text"].as_str().unwrap())
    );
    for limit in [json!(0), json!(8193), json!(-1), json!(1.5)] {
        bulk["csv"]["maxRows"] = limit;
        assert_eq!(
            db.call("scriptDialogue", bulk.clone()).unwrap_err().code(),
            "invalid"
        );
    }

    let mut stale = req.clone();
    stale["revision"] = json!(0);
    assert_eq!(
        db.call("scriptDialogue", stale).unwrap_err().code(),
        "conflict"
    );
    for extra in [
        json!({"csv":{"bytes":67108864}}),
        json!({"offset":0}),
        json!({"offset":553}),
        json!({"csv":null,"offset":1}),
        json!({"lineFilter":{"kind":"action"}}),
    ] {
        let mut bad = req.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert_eq!(
            db.call("scriptDialogue", bad).unwrap_err().code(),
            "invalid"
        );
    }
}

#[test]
fn dialogue_resume_follows_a_line_and_reports_unavailable_checks_in_order() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = production();
    p["scenes"][1]["blocks"] = json!((0..82).map(|i|{
        json!({"id":format!("car-{i}"),"kind":"dialogue","speaker":"c","text":format!("Train {i}")})
    }).collect::<Vec<_>>());
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut req = json!({"id":"a","revision":1,"omitted":false,"offset":80,"query":"train",
        "resume":{"anchor":"car-80","lineIds":["car-2","car-80","car-81"]}});
    let current = db.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(current, json!({"offset":80,"total":82,"unavailable":[]}));
    db.call(
        "saveParagraph",
        json!({"id":"a","revision":1,"sceneId":"s2","position":1,
        "lineId":"car-2","text":"Station"}),
    )
    .unwrap();
    assert_eq!(
        db.call("scriptDialogue", req.clone()).unwrap_err().code(),
        "conflict"
    );
    req["revision"] = json!(2);
    req["resume"]["lineIds"] = json!(["gone", "car-2", "car-80", "car-81", "b1"]);
    assert_eq!(
        db.call("scriptDialogue", req.clone()).unwrap(),
        json!({"offset":40,"total":81,"unavailable":["gone","car-2","b1"]})
    );
    req["resume"]["anchor"] = json!("car-2");
    req["offset"] = json!(160);
    assert_eq!(
        db.call("scriptDialogue", req.clone()).unwrap()["offset"],
        80
    );
    req["query"] = json!("no such line");
    assert_eq!(
        db.call("scriptDialogue", req.clone()).unwrap(),
        json!({"offset":0,"total":0,"unavailable":req["resume"]["lineIds"]})
    );
    for extra in [
        json!({"resume":{"lineIds":["car-2","car-2"]}}),
        json!({"resume":{"anchor":"invalid key","lineIds":[]}}),
        json!({"resume":{"lineIds":[""]}}),
        json!({"offset":0,"csv":{"bytes":0}}),
        json!({"offset":1}),
    ] {
        let mut bad = req.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert_eq!(
            db.call("scriptDialogue", bad).unwrap_err().code(),
            "invalid"
        );
    }
}

#[test]
fn dialogue_page_neighbors_follow_the_filter_across_entire_omitted_pages() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = production();
    let mut cut = p["scenes"][1].clone();
    cut["id"] = json!("cut");
    cut["omitted"] = json!(true);
    cut["productionNumber"] = json!("2C");
    p["scenes"].as_array_mut().unwrap().insert(1, cut);
    for (scene, range) in [(0, 0..39), (1, 39..121), (2, 121..164)] {
        p["scenes"][scene]["blocks"] =
            json!(range.map(|i| {
            let text = if i == 38 || i == 121 { "other" } else { "train" };
            json!({"id":format!("take-{i}"),"kind":"dialogue","speaker":"c","text":text})
        }).collect::<Vec<_>>());
    }
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut req = json!({"id":"a","revision":1,"omitted":true,"query":"train"});
    for (offset, before, after) in [
        (0, None, Some("take-122")),
        (40, Some("take-37"), Some("take-122")),
        (80, Some("take-37"), Some("take-122")),
        (120, Some("take-37"), Some("take-162")),
        (160, Some("take-161"), None),
    ] {
        req["offset"] = json!(offset);
        let page = db.call("scriptDialogue", req.clone()).unwrap();
        assert_eq!(page["previousEditable"], json!(before));
        assert_eq!(page["nextEditable"], json!(after));
        let mut resume = req.clone();
        resume["resume"] = json!({"anchor":"gone","lineIds":[],"includePage":true});
        assert_eq!(
            db.call("scriptDialogue", resume.clone()).unwrap()["page"],
            page
        );
        resume["resume"]["anchor"] = page["rows"][0]["id"].clone();
        resume["offset"] = json!(if offset == 0 { 120 } else { 0 });
        assert_eq!(db.call("scriptDialogue", resume).unwrap()["page"], page);
    }
    req["offset"] = json!(0);
    req["omitted"] = json!(false);
    let active = db.call("scriptDialogue", req).unwrap();
    assert_eq!(active["total"], 80);
    assert_eq!(active["nextEditable"], "take-124");
}

fn dialogue_book() -> Value {
    let mut p = production();
    let mut first = p["scenes"][1]["blocks"][1].clone();
    first["id"] = json!("first");
    first["meta"].as_object_mut().unwrap().remove("status");
    first["meta"].as_object_mut().unwrap().remove("voice");
    p["scenes"][0]["blocks"].as_array_mut().unwrap().push(first);
    p
}

#[test]
fn dialogue_production_edits_commit_once_and_keep_original_metadata_and_identity() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = dialogue_book();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let edit = |revision, change: Value| json!({"id":"a","revision":revision,"lineIds":["b3","first"],"change":change});
    let apply = "applyScriptDialogue";
    let preview = "previewScriptDialogue";
    let noop = json!({"id":"a","revision":1,"lineIds":["first"],"change":{"voice":"pending"}});
    assert_eq!(db.call(apply, noop).unwrap()["revision"], 1);
    let status = edit(1, json!({"status":"final"}));
    let counts = db.call(preview, status.clone()).unwrap();
    assert_eq!(counts["selected"], 2);
    assert_eq!(counts["changed"], 1);
    assert_eq!(counts["scenes"], 1);
    let mut request = status.clone();
    request["requestId"] = json!("1e69fe7b-cf58-40b1-ba18-1b9b9659b74e");
    let receipt = db.call(apply, request.clone()).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(db.call(apply, request.clone()).unwrap(), receipt);
    let mut changed = request.clone();
    changed["change"] = json!({"status":"draft"});
    for (action, body) in [(apply, changed), (preview, status.clone()), (apply, status)] {
        assert_eq!(db.call(action, body).unwrap_err().code(), "conflict");
    }
    let voice = edit(2, json!({"voice":"recorded"}));
    let counts = db.call(preview, voice.clone()).unwrap();
    assert_eq!(counts["changed"], 2);
    assert_eq!(counts["scenes"], 2);
    assert_eq!(db.call(apply, voice).unwrap()["revision"], 3);
    assert_eq!(db.call(apply, request).unwrap_err().code(), "conflict");
    db.call(
        apply,
        edit(
            3,
            json!({"translation":{"locale":"PT-br","status":"final"}}),
        ),
    )
    .unwrap();
    db.call(apply, edit(4, json!({"assignee":"  Sky  "})))
        .unwrap();
    db.call(
        apply,
        json!({"id":"a","revision":5,"lineIds":["b3"],"change":{"assignee":""}}),
    )
    .unwrap();
    let full = db
        .call("compactScript", json!({"id":"a","revision":6}))
        .unwrap();
    for scene in p["scenes"].as_array_mut().unwrap() {
        let meta = &mut scene["blocks"][1]["meta"];
        meta["status"] = json!("final");
        meta["voice"] = json!("recorded");
        meta["translations"]["pt-BR"]["status"] = json!("final");
        meta["assignee"] = json!("Sky");
    }
    p["scenes"][1]["blocks"][1]["meta"]
        .as_object_mut()
        .unwrap()
        .remove("assignee");
    assert_eq!(full["id"], "a");
    assert_eq!(full["scenes"], p["scenes"]);
}

#[test]
fn dialogue_removes_one_language_across_scenes_and_can_restore_exact_wording() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = dialogue_book();
    p["scenes"][1]["blocks"][1]["meta"]["translations"]["pt-BR"]["status"] = json!("final");
    p["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "id":"missing","kind":"dialogue","text":"No target yet.","speaker":"c"
        }));
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut original = Vec::new();
    db.export_paged("a", Some(1), &mut original).unwrap();
    let mut request = json!({
        "id":"a","revision":1,"lineIds":["first","missing","b3"],
        "change":{"removeTranslation":"PT-br"}
    });
    let preview = db.call("previewScriptDialogue", request.clone()).unwrap();
    assert_eq!(preview["selected"], 3);
    assert_eq!(preview["changed"], 2);
    assert_eq!(preview["scenes"], 2);
    assert_eq!(preview["approved"], 1);
    let apply = "applyScriptDialogue";
    request["requestId"] = json!("3f6b14b4-feb9-4eba-b1fb-5fb20d261654");
    let receipt = db.call(apply, request.clone()).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(db.call(apply, request.clone()).unwrap(), receipt);
    request.as_object_mut().unwrap().remove("requestId");
    assert_eq!(
        db.call(apply, request.clone()).unwrap_err().code(),
        "conflict"
    );
    request["revision"] = json!(2);
    assert_eq!(db.call(apply, request).unwrap()["revision"], 2);
    let mut edited = Vec::new();
    db.export_paged("a", Some(2), &mut edited).unwrap();
    let scenes = edited
        .split(|c| *c == b'\n')
        .skip(1)
        .filter(|s| !s.is_empty())
        .map(|s| serde_json::from_slice::<Value>(s).unwrap())
        .collect::<Vec<_>>();
    for scene in p["scenes"].as_array_mut().unwrap() {
        scene["blocks"][1]["meta"]["translations"]
            .as_object_mut()
            .unwrap()
            .remove("pt-BR");
    }
    assert_eq!(json!(scenes), p["scenes"]);
    db.call(
        "restoreScriptRevision",
        json!({"id":"a","revision":2,"fromRevision":1}),
    )
    .unwrap();
    let mut restored = Vec::new();
    db.export_paged("a", Some(3), &mut restored).unwrap();
    assert_eq!(restored, original);
}

#[test]
fn dialogue_production_rejects_partial_or_unreviewable_changes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = dialogue_book();
    let mut cut = p["scenes"][1].clone();
    cut["id"] = json!("cut");
    cut["omitted"] = json!(true);
    cut["productionNumber"] = json!("2D");
    cut["blocks"] = json!([{"id":"out","kind":"dialogue","text":"Cut","speaker":"c"}]);
    p["scenes"].as_array_mut().unwrap().push(cut);
    p["scenes"][1]["blocks"][1]["text"] = json!("Wait for {player}.");
    for (id, text) in [("empty", "  "), ("missing", "Wait here.")] {
        p["scenes"][1]["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":id,"kind":"dialogue","speaker":"c","text":text}));
    }
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let request = |ids: Value| json!({"id":"a","revision":1,"lineIds":ids,"change":{"translation":{"locale":"pt-BR","status":"final"}}});
    let all = request(json!(["first", "out", "empty", "missing", "b3"]));
    let preview = db.call("previewScriptDialogue", all.clone()).unwrap();
    for field in [
        "changed",
        "scenes",
        "omitted",
        "empty",
        "missing",
        "placeholders",
    ] {
        assert_eq!(preview[field], 1, "{field}");
    }
    let mut invalid = vec![all];
    for line in ["out", "b3", "empty", "missing", "first", "unknown", "b1"] {
        invalid.push(request(json!(["first", line])));
    }
    for change in [
        json!({"assignee":"x".repeat(513)}),
        json!({"status":"final","voice":"pickup"}),
        json!({"translation":{"locale":"","status":"draft"}}),
        json!({"removeTranslation":""}),
    ] {
        invalid.push(json!({"id":"a","revision":1,"lineIds":["first"],"change":change}));
    }
    invalid.push(json!({"id":"a","revision":1,"lineIds":["first","out"],"change":{"removeTranslation":"pt-BR"}}));
    for body in invalid {
        assert_eq!(
            db.call("applyScriptDialogue", body).unwrap_err().code(),
            "invalid"
        );
    }
    let full = db
        .call("compactScript", json!({"id":"a","revision":1}))
        .unwrap();
    assert_eq!(full["scenes"], p["scenes"]);
}

#[test]
fn dialogue_production_checks_access_and_reservations_again_after_preview() {
    use plotema_core::{Account, Role};
    let people = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run = |who: usize, action: &str, body: Value| {
        db.managed_call(&people[who], &people, action, body)
    };
    run(0, "createPagedScript", json!({"project":dialogue_book()})).unwrap();
    let grant = |version, access: &str| json!({"id":"a","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    run(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    let edit = json!({"id":"a","revision":1,"lineIds":["first","b3"],"change":{"assignee":"Sky"}});
    assert_eq!(
        run(1, "previewScriptDialogue", edit.clone()).unwrap()["changed"],
        2
    );
    run(
        0,
        "updateSceneReservation",
        json!({"id":"a","sceneId":"s2","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    for action in ["previewScriptDialogue", "applyScriptDialogue"] {
        assert_eq!(
            run(1, action, edit.clone()).unwrap_err().code(),
            "sceneReserved"
        );
    }
    run(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for action in ["previewScriptDialogue", "applyScriptDialogue"] {
        assert_eq!(
            run(1, action, edit.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    assert_eq!(run(0, "applyScriptDialogue", edit).unwrap()["revision"], 2);
}

#[test]
fn dialogue_select_all_reads_only_matching_ids_and_rechecks_the_revision_between_batches() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = production();
    p["scenes"][0]["blocks"] = json!((0..32_001).map(|i|{
        json!({"id":format!("cue-{i}"),"kind":"dialogue","speaker":"c","text":format!("Train {i}")})
    }).collect::<Vec<_>>());
    p["scenes"][1]["productionNumber"] = json!("2B");
    p["scenes"][1]["omitted"] = json!(true);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut req = json!({"id":"a","revision":1,"omitted":false});
    let page = db.call("scriptDialogue", req.clone()).unwrap();
    let batch = page["idBatch"].as_u64().unwrap() as usize;
    assert_eq!(batch, 32_000);
    req["idsOnly"] = json!(true);
    let first = db.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(first.as_object().unwrap().len(), 3);
    assert_eq!(first["total"], 32_001);
    assert_eq!(first["offset"], 0);
    let ids = first["lineIds"].as_array().unwrap();
    assert_eq!(ids.len(), batch);
    for (n, id) in ids.iter().enumerate() {
        assert_eq!(id, &format!("cue-{n}"));
    }
    for extra in [
        json!({"offset":40}),
        json!({"csv":{"bytes":0}}),
        json!({"resume":{"lineIds":[]}}),
    ] {
        let mut bad = req.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        assert_eq!(
            db.call("scriptDialogue", bad).unwrap_err().code(),
            "invalid"
        );
    }
    let translated = json!({"id":"a","revision":1,"omitted":true,"idsOnly":true,"query":"TEMPO",
        "lineFilter":{"locale":"pt-BR","translation":"review","voice":"pickup"}});
    assert_eq!(
        db.call("scriptDialogue", translated).unwrap(),
        json!({"total":1,"offset":0,"lineIds":["b3"]})
    );
    req["offset"] = json!(batch);
    assert_eq!(
        db.call("scriptDialogue", req.clone()).unwrap(),
        json!({"total":32_001,"offset":batch,"lineIds":["cue-32000"]})
    );
    db.call(
        "applyScriptDialogue",
        json!({"id":"a","revision":1,"lineIds":["cue-1"],"change":{"voice":"recorded"}}),
    )
    .unwrap();
    assert_eq!(
        db.call("scriptDialogue", req).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn dialogue_resume_includes_only_the_resolved_page_and_checks_the_whole_selection() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = production();
    for scene in 0..2 {
        p["scenes"][scene]["blocks"] = json!(((scene * 61)..(scene * 61 + 61)).map(|i|{
            json!({"id":format!("take-{i}"),"kind":"dialogue","speaker":"c","text":format!("Train {i}")})
        }).collect::<Vec<_>>());
    }
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut req = json!({"id":"a","revision":1,"omitted":true,"query":"train"});
    let first = db.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(first["resumePage"], true);
    for (offset, anchor, start) in [
        (0, "take-0", 0),
        (0, "take-40", 40),
        (0, "take-119", 80),
        (120, "take-39", 0),
        (80, "take-60", 40),
        (40, "take-121", 120),
        (0, "gone", 0),
        (40, "gone", 40),
        (80, "gone", 80),
        (120, "gone", 120),
        (160, "gone", 120),
    ] {
        req["offset"] = json!(start);
        let expected = db.call("scriptDialogue", req.clone()).unwrap();
        let mut resume = req.clone();
        resume["offset"] = json!(offset);
        resume["resume"] =
            json!({"anchor":anchor,"lineIds":["take-0","missing","take-121"],"includePage":true});
        let found = db.call("scriptDialogue", resume).unwrap();
        assert_eq!(found["offset"], start);
        assert_eq!(found["total"], 122);
        assert_eq!(found["unavailable"], json!(["missing"]));
        assert_eq!(found["page"], expected);
        assert_eq!(found["page"]["rows"][0]["id"], format!("take-{start}"));
    }
    req["offset"] = json!(0);
    req["resume"] = json!({"lineIds":["take-2","take-100"],"includePage":true});
    req["query"] = json!("train 1");
    let filtered = db.call("scriptDialogue", req.clone()).unwrap();
    assert_eq!(filtered["unavailable"], json!(["take-2"]));
    assert_eq!(filtered["page"]["rows"].as_array().unwrap().len(), 33);
    req["query"] = json!("cancelled");
    let empty = db.call("scriptDialogue", req).unwrap();
    assert_eq!(empty["page"]["rows"], json!([]));
    assert_eq!(empty["page"]["offset"], 0);
    assert_eq!(empty["unavailable"], json!(["take-2", "take-100"]));
}

#[test]
fn paged_dialogue_checks_current_access_for_the_grid_and_each_csv_request() {
    use plotema_core::{Account, Role};
    let accounts = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [owner, writer] = &accounts;
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut call =
        |actor: &Account, act: &str, body: Value| db.managed_call(actor, &accounts, act, body);
    call(owner, "createPagedScript", json!({"project":production()})).unwrap();
    for (version, access) in [(1, "editor"), (2, "reviewer")] {
        call(owner,"updateProjectAccess",json!({"id":"a","version":version,"owner":"owner","members":[{"username":"writer","access":access}]})).unwrap();
        let resume = call(
            writer,
            "scriptDialogue",
            json!({"id":"a","revision":1,"omitted":false,
            "resume":{"lineIds":["b3"]}}),
        );
        if access == "editor" {
            assert_eq!(resume.unwrap()["unavailable"], json!([]));
        } else {
            assert_eq!(resume.unwrap_err().code(), "forbidden");
        }
        for csv in [
            Value::Null,
            json!({"bytes":0}),
            json!({"bytes":0,"lineIds":["b3"]}),
            json!({"bytes":0,"maxRows":8192}),
        ] {
            let result = call(
                writer,
                "scriptDialogue",
                json!({"id":"a","revision":1,"omitted":false,"csv":csv}),
            );
            if access == "editor" {
                result.unwrap();
            } else {
                assert_eq!(result.unwrap_err().code(), "forbidden");
            }
        }
    }
}

fn world_edit() -> Value {
    json!({
        "id":"a","revision":1,"assets":[],"removeEntries":[],"removeTemplates":[],
        "templates":[{"id":"prop","name":"Prop","color":"#889977","fields":[
            {"id":"copies","kind":"number","name":"Copies"}
        ]}],
        "entries":[
            {"id":"key","templateId":"prop","name":"Key","aliases":"Token","tags":"day",
             "description":"Brass","status":"draft","assetIds":[],"values":{"copies":2},
             "links":[{"kind":"scene","target":"s2","label":"Found here"},
                      {"kind":"character","target":"c","label":"Owner"},
                      {"kind":"entry","target":"lock","label":"Opens"}]},
            {"id":"lock","templateId":"prop","name":"Lock","aliases":"","tags":"",
             "description":"","status":"final","assetIds":[],"values":{},"links":[]}
        ]
    })
}

#[test]
fn paged_world_preserves_script_bodies_in_one_retryable_revision_and_exports_real_targets() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = production();
    p["characters"][0]["description"] = json!("Private character notes");
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let catalog = store
        .call("scriptWorld", json!({"id":"a","revision":1}))
        .unwrap();
    assert_eq!(catalog["total"], 2);
    assert_eq!(catalog["rows"][1]["name"], "Outside the window");
    for private in [
        "Private character notes",
        "Whistle blows",
        "internal",
        "slowly",
    ] {
        assert!(!catalog.to_string().contains(private));
    }
    let mut edit = world_edit();
    edit["requestId"] = json!("aa07fb8f-0d38-47a2-8b94-4c248a077651");
    let ack = store.call("saveScriptWorld", edit.clone()).unwrap();
    assert_eq!(ack["revision"], 2);
    assert_eq!(store.call("saveScriptWorld", edit.clone()).unwrap(), ack);
    let list = store
        .call("scriptWorld", json!({"id":"a","revision":2}))
        .unwrap();
    assert_eq!(list["catalog"]["world"]["entries"], edit["entries"]);
    let ids = json!(["key"]);
    let csv = store
        .call("scriptWorldCsv", json!({"id":"a","revision":2,"ids":ids}))
        .unwrap();
    assert!(csv.as_str().unwrap().contains("Outside the window"));
    let full = store
        .call("compactScript", json!({"id":"a","revision":2}))
        .unwrap();
    assert_eq!(full["scenes"], p["scenes"]);
    assert_eq!(full["characters"], p["characters"]);
    assert_eq!(full["world"]["templates"], edit["templates"]);
    assert_eq!(
        store
            .call("worldCsv", json!({"project":full,"ids":ids}))
            .unwrap(),
        csv
    );
    assert_eq!(
        store.call("saveScriptWorld", edit).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn paged_world_rejects_bad_links_duplicates_and_partial_or_stale_replacements() {
    let mut store = Store::open(":memory:").unwrap();
    store
        .call("createPagedScript", json!({"project":production()}))
        .unwrap();
    let write = "saveScriptWorld";
    let edit = world_edit();
    let mut bad = edit.clone();
    bad["entries"][0]["links"][0]["target"] = json!("gone");
    assert!(store.call(write, bad).is_err());
    let mut duplicate = edit.clone();
    duplicate["entries"][1]["id"] = json!("key");
    assert!(store.call(write, duplicate).is_err());
    let mut fields = edit.clone();
    fields["entries"][0]["values"]["copies"] = json!("two");
    assert!(store.call(write, fields).is_err());
    store.call(write, edit.clone()).unwrap();
    assert_eq!(
        store.call(write, edit.clone()).unwrap_err().code(),
        "conflict"
    );
    let mut patch = edit.clone();
    patch["revision"] = json!(2);
    patch["templates"] = json!([]);
    patch["entries"] = json!([]);
    patch["removeEntries"] = json!(["lock"]);
    assert!(store.call(write, patch.clone()).is_err());
    patch["entries"] = json!([edit["entries"][0]]);
    patch["entries"][0]["links"].as_array_mut().unwrap().pop();
    assert_eq!(store.call(write, patch).unwrap()["revision"], 3);
    let mut rename = edit.clone();
    rename["revision"] = json!(3);
    rename["entries"] = json!([]);
    rename["templates"][0]["name"] = json!("Object");
    assert_eq!(store.call(write, rename).unwrap()["revision"], 4);
    let catalog = store
        .call("scriptWorld", json!({"id":"a","revision":4}))
        .unwrap();
    assert_eq!(
        catalog["catalog"]["world"]["entries"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        catalog["catalog"]["world"]["entries"][0]["values"]["copies"],
        2
    );
    assert_eq!(
        catalog["catalog"]["world"]["templates"][0]["name"],
        "Object"
    );
    store
        .call(
            "restoreScriptRevision",
            json!({"id":"a","revision":4,"fromRevision":2}),
        )
        .unwrap();
    let restored = store
        .call("scriptWorld", json!({"id":"a","revision":5}))
        .unwrap();
    assert_eq!(restored["catalog"]["world"]["entries"], edit["entries"]);
}

#[test]
fn paged_world_enforces_access_and_protects_continuity_owners() {
    use plotema_core::{Account, Role};
    let people = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let mut run = |who: usize, action: &str, body: Value| {
        store.managed_call(&people[who], &people, action, body)
    };
    let mut project = production();
    let edit = world_edit();
    project["world"] = json!({"entries":edit["entries"],"templates":edit["templates"]});
    project["worldTracks"] = json!([{"id":"stage","title":"Custody","entryId":"key","initial":"lost","notes":"",
        "states":[{"id":"lost","label":"Lost"},{"id":"found","label":"Found","link":{"kind":"entry","target":"lock"}}],"events":[]}]);
    run(0, "createPagedScript", json!({"project":project})).unwrap();
    let grant = |version, access: &str| json!({"id":"a","owner":"owner","version":version,"members":[{"username":"writer","access":access}]});
    run(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    let read = json!({"id":"a","revision":1});
    let catalog = run(1, "scriptWorld", read.clone()).unwrap();
    assert_eq!(catalog["catalog"]["protected"], json!(["key"]));
    assert_eq!(catalog["catalog"]["references"]["lock"]["states"], 1);
    let mut remove = json!({"id":"a","revision":1,"templates":[],"entries":[],"assets":[],"removeTemplates":[],"removeEntries":["key"]});
    assert_eq!(
        run(1, "saveScriptWorld", remove.clone())
            .unwrap_err()
            .code(),
        "invalid"
    );
    remove["removeEntries"] = json!(["lock"]);
    remove["entries"] = json!([edit["entries"][0]]);
    remove["entries"][0]["links"].as_array_mut().unwrap().pop();
    run(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, body) in [
        ("scriptWorld", read.clone()),
        (
            "scriptWorldMentions",
            json!({"id":"a","revision":1,"offset":0,"name":"Key","aliases":""}),
        ),
        (
            "scriptWorldCsv",
            json!({"id":"a","revision":1,"ids":["key"]}),
        ),
        ("saveScriptWorld", remove.clone()),
    ] {
        assert_eq!(run(1, action, body).unwrap_err().code(), "forbidden");
    }
    assert_eq!(run(0, "saveScriptWorld", remove).unwrap()["revision"], 2);
    let full = run(0, "compactScript", json!({"id":"a","revision":2})).unwrap();
    assert_eq!(
        full["worldTracks"][0]["states"][1],
        json!({"id":"found","label":"Found"})
    );
}

#[test]
fn paged_world_mentions_match_complete_fields_boundaries_and_literal_aliases_only() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    let scenes = p["scenes"].as_array_mut().unwrap();
    scenes[0]["productionNumber"] = json!("14A");
    scenes[1]["blocks"][1]["text"] =
        json!(format!("{} [red].* {}", "🗝".repeat(90), "🚋".repeat(80)));
    for (i, title) in [
        "To the BAY!",
        "Bayonet, eBay, Bay3, Bay\u{301}, Pier 20, AAB and red",
        "白い海岸を歩く",
        "メリーに会う",
        "항구에서",
        "このしおの香り",
        "Try A+B",
        "The end",
        "No more",
        "Text here",
        "At Pier 24",
    ]
    .iter()
    .enumerate()
    {
        scenes.push(
            json!({"id":format!("slot{i}"),"title":title,"heading":"","notes":"Bay",
            "synopsis":"","status":"draft","blocks":[],"choices":[]}),
        );
    }
    scenes[9]["heading"] = json!("EXT. PIER 2 – NIGHT");
    scenes[10]["synopsis"] = json!("A+B");
    scenes[11]["blocks"] =
        json!([{"id":"late","kind":"action","speaker":"","text":"Later on the Bay."}]);
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let action = "scriptWorldMentions";
    let query = json!({"id":"a","revision":1,"offset":0,"name":"Bay",
        "aliases":"Pier 2, A+B; [red].*, Bay, Key, 海岸,メリー、항구，しお, Pier 24"});
    let found = store.call(action, query.clone()).unwrap();
    let rows = found["rows"].as_array().unwrap();
    assert_eq!(found["scanned"], 13);
    assert_eq!(
        rows.iter()
            .map(|r| r["position"].as_u64().unwrap())
            .collect::<Vec<_>>(),
        [0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11, 12]
    );
    assert_eq!(rows[0]["choice"], "take");
    assert_eq!(rows[0]["scene"]["productionNumber"], "14A");
    assert_eq!(rows[1]["block"], "b3");
    let snippet = rows[1]["text"].as_str().unwrap();
    assert!(snippet.starts_with('…') && snippet.ends_with('…') && snippet.contains("[red].*"));
    assert!(snippet.encode_utf16().count() <= 38 + 7 + 74 + 2);
    assert_eq!(rows[10]["block"], "late");
    for absent in ["internal", "Whistle blows", "notes", "Bayonet", "!key"] {
        assert!(!found.to_string().contains(absent));
    }
    let mut many = query.clone();
    many["aliases"] = json!(
        (0..205)
            .map(|i| format!("K{i}"))
            .chain(["Pier 24".to_owned()])
            .collect::<Vec<_>>()
            .join(",")
    );
    assert_eq!(
        store.call(action, many).unwrap()["rows"]
            .as_array()
            .unwrap()
            .last()
            .unwrap()["position"],
        12
    );
    for (key, value) in [
        ("name", json!("")),
        ("aliases", json!("x".repeat(1025))),
        ("aliases", json!("A\tB")),
        ("offset", json!(13)),
        ("revision", json!(2)),
        ("regex", json!(true)),
    ] {
        let mut bad = query.clone();
        bad[key] = value;
        assert!(store.call(action, bad).is_err(), "{key}");
    }
}
