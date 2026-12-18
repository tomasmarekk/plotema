use plotema_core::Store;
use serde_json::{Value, json};

fn input(content: &str, extra: &str) -> Value {
    let text = format!("<FinalDraft>\n<Content>\n{content}\n</Content>\n{extra}\n</FinalDraft>");
    json!({"text":text, "title":"Waves", "format":"fdx"})
}

fn inspect(content: &str, extra: &str) -> Value {
    let mut db = Store::open(":memory:").unwrap();
    let report = db.call("inspectFdx", input(content, extra)).unwrap();
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
    report
}

#[test]
fn finds_unread_words_without_reclassifying_notes_or_summaries_as_dialogue() {
    let source = r#"<Paragraph Type="Scene Heading" Number="2A"><Text>EXT. DECK</Text>
<SceneProperties Title="Ferry"><Summary><Paragraph><Text>Three bells</Text></Paragraph></Summary></SceneProperties>
<ScriptNote><Paragraph><Text>Keep this</Text></Paragraph></ScriptNote></Paragraph>
<Paragraph Type="Character"><Text>OSCAR</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>Now.</Text><Alternate><Paragraph><Text>Later &amp; sooner 😶</Text></Paragraph></Alternate></Paragraph>
<Paragraph Type="Shot"><Text>Close on the rope</Text></Paragraph>
<Paragraph Type="Scene Heading"><Text>EXT. QUAY</Text></Paragraph>
<Custom><Paragraph><Text>From another editor.</Text></Paragraph></Custom>"#;
    let report = inspect(source, "");
    let groups = &report["issues"];
    assert_eq!(groups["skipped"]["count"], 2);
    let first = &groups["skipped"]["items"][0];
    assert_eq!(first["line"], 7);
    assert_eq!(first["scene"], 0);
    assert_eq!(first["text"], "Later & sooner 😶");
    assert_eq!(groups["skipped"]["items"][1]["scene"], 1);
    assert_eq!(groups["action"]["count"], 1);
    assert_eq!(groups["action"]["items"][0]["detail"], "Shot");
    assert_eq!(groups.as_object().unwrap().len(), 2);
    let scene = &report["project"]["scenes"][0];
    assert_eq!(scene["synopsis"], "Three bells");
    assert_eq!(scene["notes"], "Keep this");
    assert_eq!(scene["blocks"][0]["text"], "Now.");
    assert_eq!(scene["blocks"][1]["kind"], "action");
    assert!(!report["project"].to_string().contains("Later"));
}

#[test]
fn distinguishes_template_defaults_from_actual_revision_marks_and_production_data() {
    let content = r#"<Paragraph Type="Scene Heading"><Text>EXT. DECK</Text></Paragraph>
<Paragraph Type="Action"><Text RevisionID="0" Style="Bold+Italic+Underline">A light.</Text></Paragraph>"#;
    let defaults = r#"<UnanchoredScriptNotes/><AltCollection/><LockedPages/>
<Revisions RevisionMode="No"><Revision ID="1" Name="Blue"/></Revisions>
<DisplayBoards><DisplayBoard Type="Beat" Height="100"/></DisplayBoards>"#;
    let plain = inspect(content, defaults);
    assert_eq!(plain["issues"], json!({}));
    let report = inspect(
        &content
            .replace("RevisionID=\"0\"", "RevisionID=\"2\" TagNumber=\"6\"")
            .replace("Italic", "Strikeout"),
        r#"<UnanchoredScriptNotes><ScriptNote><Paragraph><Text>Off page</Text></Paragraph></ScriptNote></UnanchoredScriptNotes>
<AltCollection><Alt><Paragraph><Text>Alternate take.</Text></Paragraph></Alt></AltCollection>
<LockedPages><Page Number="2"/></LockedPages>"#,
    );
    let groups = &report["issues"];
    for item in ["revision", "style", "notes", "alternates"] {
        assert_eq!(groups[item]["count"], 1, "{item}");
    }
    assert_eq!(groups["production"]["count"], 2);
    assert_eq!(groups["style"]["items"][0]["detail"], "Strikeout");
    assert_eq!(groups["notes"]["items"][0]["text"], "Off page");
    assert!(groups["notes"]["items"][0].get("scene").is_none());
    assert_eq!(
        report["project"]["scenes"][0]["blocks"][0]["text"],
        "A light."
    );
    assert!(!report["project"].to_string().contains("Alternate take"));
}

#[test]
fn omitted_and_dual_paragraphs_never_silently_become_performed_text() {
    let report = inspect(
        r#"<Paragraph Type="Scene Heading" Number="6" Omitted="Yes"><Text>EXT. LOST</Text></Paragraph>
<Paragraph Type="Action"><Text>In an omitted scene</Text></Paragraph>
<Paragraph Type="Scene Heading"><Text>EXT. BAY</Text></Paragraph>
<Paragraph Type="General"><DualDialogue>
<Paragraph Type="Character"><Text>AL</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>Stay</Text></Paragraph>
<Paragraph Type="Other"><Text>Missing in pair</Text></Paragraph>
<Paragraph Type="Character"><Text>BO</Text></Paragraph>
<Paragraph Type="Dialogue"><Text>Go</Text></Paragraph>
</DualDialogue></Paragraph>"#,
        "",
    );
    let groups = &report["issues"];
    assert_eq!(groups["omitted"]["count"], 2);
    assert_eq!(groups["skipped"]["count"], 1);
    assert_eq!(groups["skipped"]["items"][0]["text"], "Missing in pair");
    assert_eq!(groups["skipped"]["items"][0]["scene"], 1);
    assert_eq!(report["project"]["scenes"][0]["blocks"], json!([]));
    assert_eq!(
        report["project"]["scenes"][1]["blocks"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn inspection_bounds_examples_but_counts_every_occurrence_and_rejects_unsafe_input() {
    let source = format!(
        "<Paragraph Type=\"Action\"><Text>Wait.</Text></Paragraph>\n{}",
        format!("<Extension><Text>{}</Text></Extension>\n", "🌊".repeat(600)).repeat(270)
    );
    let report = inspect(&source, "");
    let group = &report["issues"]["skipped"];
    assert_eq!(group["count"], 270);
    assert_eq!(group["items"].as_array().unwrap().len(), 100);
    assert_eq!(group["items"][0]["truncated"], true);
    assert_eq!(
        group["items"][0]["text"].as_str().unwrap().chars().count(),
        320
    );
    assert_eq!(group["items"][99]["line"], 103);
    let mut db = Store::open(":memory:").unwrap();
    for bad in [
        json!({"format":"fdx","text":"<!DOCTYPE x [<!ENTITY t 'no'>]><FinalDraft><Content/></FinalDraft>"}),
        json!({"format":"fdx","text":"<FinalDraft>"}),
        json!({"format":"json","text":"{}"}),
    ] {
        assert!(db.call("inspectFdx", bad).is_err());
    }
}

#[test]
fn fdx_keeps_an_unheaded_opening_across_repeated_exchanges() {
    let mut db = Store::open(":memory:").unwrap();
    let mut xml = input(
        r#"<Paragraph Type="Action"><Text Style="Italic">A bell.</Text></Paragraph>
<Paragraph Type="Scene Heading"><Text>EXT. BAY</Text></Paragraph>
<Paragraph Type="Action"><Text>Fog.</Text></Paragraph>"#,
        "",
    );
    for _ in 0..3 {
        let project = db.call("import", xml.clone()).unwrap();
        assert_eq!(project["scenes"].as_array().unwrap().len(), 2);
        assert_eq!(project["scenes"][0]["heading"], "");
        assert_eq!(project["scenes"][0]["blocks"][0]["text"], "A bell.");
        assert_eq!(
            project["scenes"][0]["blocks"][0]["emphasis"][0]["italic"],
            true
        );
        assert_eq!(project["scenes"][1]["heading"], "EXT. BAY");
        xml["text"] = db
            .call("export", json!({"project":project,"format":"fdx"}))
            .unwrap();
        assert_eq!(
            xml["text"]
                .as_str()
                .unwrap()
                .matches("Type=\"Scene Heading\"")
                .count(),
            1
        );
    }
}

#[test]
fn fdx_preserves_titles_numbers_breaks_and_choice_notes_on_a_first_scene() {
    let mut db = Store::open(":memory:").unwrap();
    let p = db
        .call(
            "import",
            input(
                r#"<Paragraph Type="Action"><Text>Lights.</Text></Paragraph>
<Paragraph Type="Scene Heading"><Text>INT. HALL</Text></Paragraph>"#,
                "",
            ),
        )
        .unwrap();
    for (field, value, expected) in [
        ("title", json!("Prologue"), "Prologue"),
        ("productionNumber", json!("1A"), "Number=\"1A\""),
        ("pageBreakBefore", json!(true), "StartsNewPage=\"Yes\""),
        ("synopsis", json!("Lights return."), "Lights return."),
        ("heading", json!("EXT. DOCK"), "EXT. DOCK"),
    ] {
        let mut project = p.clone();
        project["scenes"][0][field] = value;
        let export = db
            .call(
                "export",
                json!({"project":project,"format":"fdx","screenplay":{"summaries":true}}),
            )
            .unwrap();
        let text = export.as_str().unwrap();
        assert_eq!(text.matches("Type=\"Scene Heading\"").count(), 2, "{field}");
        assert!(text.contains(expected));
    }
    let mut p = p;
    p["scenes"][0]["choices"][0]["label"] = json!("Find a torch");
    let export = db
        .call("export", json!({"project":p,"format":"fdx"}))
        .unwrap();
    assert!(export.as_str().unwrap().contains("Find a torch"));
}
