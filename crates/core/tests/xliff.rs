use plotema_core::Store;
use serde_json::{Value, json};

fn draft() -> Value {
    json!({
        "id":"film", "title":"Working title", "revision":0,"updatedAt":0,
        "characters":[
            {"id":"a","name":"June","description":"Confidential arc","color":"#adaacc"},
            {"id":"b","name":"Rae","description":"","color":"#ddaa44"}
        ],
        "scenes":[{"id":"s","title":"Bridge & deck","heading":"","synopsis":"Hidden twist","notes":"Author only","status":"draft",
            "blocks":[
                {"id":"cue","kind":"parenthetical","speaker":"","text":"(quietly)"},
                {"id":"same.id","kind":"dialogue","speaker":"a","text":"  Hello <ship> & {name}\r\nこんにちは \t",
                    "meta":{"direction":"Start <slowly>","listener":"b","translations":{"pt-br":{"text":"Oi, {name}.","status":"final"}}}},
                {"id":"action","kind":"action","speaker":"","text":"Silence."},
                {"id":"exit","kind":"transition","speaker":"","text":"CUT TO:"},
                {"id":"blank","kind":"action","speaker":"","text":"  "}
            ],
            "choices":[{"id":"route","target":"s","label":"Stay","condition":"token","effect":"flag"},
                       {"id":"skip","target":"s","label":"","condition":"","effect":""}]
        }],
        "objectives":[
            {"id":"same.id","title":"Find the lighthouse","notes":"Internal synopsis","published":true,
             "stages":[{"id":"route","title":"Internal stage","text":"Check the lamp.","notes":"Hidden instructions","outcome":"active","mode":"all","requires":[]}]},
            {"id":"hidden","title":"Private objective","published":false,"notes":"Hidden notes",
             "stages":[{"id":"secret","title":"Secret arc","text":"Private log.","notes":"","outcome":"active","mode":"all","requires":[]}]}
        ]
    })
}

fn request(p: &Value) -> Value {
    json!({"project":p,"locale":"pt-BR","source":"en","context":false,"includePrivate":false})
}
fn export(db: &mut Store, payload: &Value) -> String {
    db.call("xliffExport", payload.clone())
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}
fn preview(db: &mut Store, p: &Value, xml: &str) -> Value {
    db.call(
        "xliffPreview",
        json!({"project":p,"locale":"PT-br","text":xml}),
    )
    .unwrap()
}
fn invalid(db: &mut Store, p: &Value, xml: &str) {
    assert_eq!(
        db.call(
            "xliffPreview",
            json!({"project":p,"locale":"pt-BR","text":xml})
        )
        .unwrap_err()
        .code(),
        "invalid"
    );
}

#[test]
fn round_trip_keeps_unicode_whitespace_typed_ids_and_existing_locale_spelling() {
    let mut db = Store::open(":memory:").unwrap();
    let p = draft();
    let xml = export(&mut db, &request(&p));
    assert!(xml.contains(r#"version="2.0" srcLang="en" trgLang="pt-BR""#));
    assert!(xml.contains("&lt;ship&gt; &amp; {name}&#13;\nこんにちは \t"));
    assert!(xml.contains("<target>Oi, {name}.</target>"));
    assert!(!xml.contains("<notes>"));
    assert_eq!(xml.matches("<unit ").count(), 7);
    let response = preview(&mut db, &p, &format!("\u{feff}{xml}"));
    assert_eq!(response["source"], "en");
    assert_eq!(response["locale"], "PT-br");
    let rows = response["rows"].as_array().unwrap();
    assert_eq!(rows[1]["source"], p["scenes"][0]["blocks"][1]["text"]);
    assert_eq!(rows[1]["status"], "unchanged");
    assert_eq!(rows[1]["kind"], "block");
    assert_eq!(rows[5]["kind"], "objective");
    assert_eq!(rows[1]["id"], rows[5]["id"]);
    assert_eq!(rows[4]["kind"], "choice");
    assert_eq!(rows[6]["kind"], "stage");
    assert_eq!(rows[4]["id"], rows[6]["id"]);
    assert_eq!(
        rows.iter().filter(|row| row["status"] == "empty").count(),
        6
    );
}

#[test]
fn context_and_unpublished_content_require_separate_opt_ins() {
    let mut db = Store::open(":memory:").unwrap();
    let mut options = request(&draft());
    options["units"] = json!([{"kind":"stage","id":"secret"},{"kind":"block","id":"same.id"}]);
    let clean = export(&mut db, &options);
    for hidden in [
        "Private log",
        "Private objective",
        "Author only",
        "Working title",
        "June",
        "Rae",
        "Start",
        "Bridge",
        "quietly",
        "lighthouse",
    ] {
        assert!(!clean.contains(hidden), "{hidden}");
    }
    options["context"] = json!(true);
    let contextual = export(&mut db, &options);
    for visible in [
        "June",
        "Rae",
        "Bridge &amp; deck",
        "(quietly)",
        "Start &lt;slowly&gt;",
    ] {
        assert!(contextual.contains(visible), "{visible}");
    }
    assert!(!contextual.contains("Private"));
    options["includePrivate"] = json!(true);
    options["units"] = Value::Null;
    let xml = export(&mut db, &options);
    assert!(xml.contains("Private log."));
    assert!(xml.contains("Private objective"));
    for hidden in [
        "Author only",
        "Working title",
        "Internal",
        "Hidden",
        "Secret arc",
        "Confidential",
        "token",
        "flag",
    ] {
        assert!(!xml.contains(hidden), "{hidden}");
    }
    assert_eq!(
        preview(&mut db, &draft(), &xml)["rows"]
            .as_array()
            .unwrap()
            .len(),
        9
    );
}

#[test]
fn accepts_edited_targets_without_trusting_file_state_or_overwriting_the_project() {
    let mut db = Store::open(":memory:").unwrap();
    let p = db.call("save", json!({"project":draft()})).unwrap();
    let xml = export(&mut db, &request(&p))
        .replace("Oi, {name}.", "Outra resposta.")
        .replace("initial", "final")
        .replace(
            "<source>Stay</source><target></target>",
            "<source>Stay</source><target><![CDATA[Fique <aqui> & agora!]]></target>",
        )
        .replace(
            "<source>Silence.</source><target></target>",
            "<source>Silence.</source>",
        )
        .replace("<source>CUT TO:</source>", "<source>Wrong source</source>")
        .replace("stage.route", "stage.lost");
    let result = preview(&mut db, &p, &xml);
    let rows = &result["rows"];
    assert_eq!(rows[1]["status"], "conflict");
    assert_eq!(rows[1]["before"], "Oi, {name}.");
    assert_eq!(rows[1]["after"], "Outra resposta.");
    assert_eq!(rows[2]["status"], "empty");
    assert_eq!(rows[3]["status"], "stale");
    assert_eq!(rows[4]["status"], "ready");
    assert_eq!(rows[4]["after"], "Fique <aqui> & agora!");
    assert_eq!(rows[6]["status"], "unknown");
    assert_eq!(db.call("get", json!({"id":"film"})).unwrap(), p);
}

#[test]
fn detects_reassigned_lines_changed_cues_and_redirected_choices_even_without_notes() {
    let mut db = Store::open(":memory:").unwrap();
    let p = draft();
    let xml = export(&mut db, &request(&p))
        .replace("<target></target>", "<target>Nova tradução</target>");
    for (field, new_value) in [
        ("/scenes/0/blocks/0/text", "(shouting)"),
        ("/scenes/0/blocks/1/speaker", "b"),
        ("/scenes/0/blocks/1/meta/direction", "Confidently"),
        ("/scenes/0/blocks/1/meta/listener", "a"),
        ("/scenes/0/blocks/1/text", "Hello again"),
    ] {
        let mut next = p.clone();
        *next.pointer_mut(field).unwrap() = json!(new_value);
        assert_eq!(
            preview(&mut db, &next, &xml)["rows"][1]["status"],
            "stale",
            "{field}"
        );
    }
    let mut next = p.clone();
    next["scenes"].as_array_mut().unwrap().push(json!({
        "id":"exitScene","title":"Outside","heading":"","synopsis":"","notes":"",
        "status":"draft","choices":[],"blocks":[]
    }));
    next["scenes"][0]["choices"][0]["target"] = json!("exitScene");
    assert_eq!(preview(&mut db, &next, &xml)["rows"][4]["status"], "stale");
}

#[test]
fn rejects_another_project_pair_and_ambiguous_units() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = draft();
    let xml = export(&mut db, &request(&p));
    for edit in [
        xml.replace(r#"srcLang="en""#, r#"srcLang="de""#),
        xml.replace("pt-BR", "es"),
        xml.replace("block.action", "block.cue"),
        xml.replace("choice.route", "unknown.route"),
        xml.replace("block.action", "block.bad/ID"),
        xml.replace(r#"version="2.0""#, r#"version="2.1""#),
        xml.replace("urn:oasis:names:tc:xliff:document:2.0", "urn:wrong"),
        xml.replace("segment id=", "segment title="),
        xml.replace("UTF-8", "ISO-8859-1"),
        xml.replace("</segment>", "</segment><segment/>"),
        xml.replace("</target>", "</target><target/>"),
        xml.replace("<target>", r#"<target xml:lang="ja">"#),
        xml.replace("</file>", "</file><file/>"),
        xml.replace("</source>", "<ph id='item'/></source>"),
    ] {
        invalid(&mut db, &p, &edit)
    }
    p["id"] = json!("another-film");
    invalid(&mut db, &p, &xml);
}

#[test]
fn rejects_document_types_resources_processing_instructions_and_unbounded_content() {
    let mut db = Store::open(":memory:").unwrap();
    let p = draft();
    let xml = export(&mut db, &request(&p));
    let body = xml.split_once('\n').unwrap().1;
    for edit in [
        format!("<!DOCTYPE xliff>{body}"),
        format!("<!DOCTYPE xliff [<!ENTITY name 'text'>]>{body}"),
        format!("<?xml-stylesheet type='text/xsl' href='style.xsl'?>{body}"),
        body.replace("<target>", "<target><unknown/>"),
        body.replace("<target>", "<target><!-- a split -->"),
        body.replacen("<target>", &format!("<target>{}", "é".repeat(32_769)), 1),
        body.replace("<file ", &format!("<file {} ", "id2='x' ".repeat(128))),
        " ".repeat(8 * 1024 * 1024 + 1),
    ] {
        invalid(&mut db, &p, &edit)
    }
}

#[test]
fn validates_unit_requests_and_lossless_xml_text() {
    let mut db = Store::open(":memory:").unwrap();
    let valid = request(&draft());
    for units in [
        json!([]),
        json!([{"kind":"stage","id":"secret"}]),
        json!([{"kind":"block","id":"blank"}]),
        json!([{"kind":"choice","id":"cue"}]),
        json!([{"kind":"stage","id":"route"},{"kind":"stage","id":"route"}]),
    ] {
        let mut options = valid.clone();
        options["units"] = units;
        assert_eq!(
            db.call("xliffExport", options).unwrap_err().code(),
            "invalid"
        );
    }
    for source in ["PT-br", "", "de__AT", "bad\"id"] {
        let mut options = valid.clone();
        options["source"] = json!(source);
        assert_eq!(
            db.call("xliffExport", options).unwrap_err().code(),
            "invalid"
        );
    }
    let mut options = valid;
    options["project"]["scenes"][0]["blocks"][0]["text"] = json!("Bell\u{0007}");
    assert_eq!(
        db.call("xliffExport", options).unwrap_err().code(),
        "invalid"
    );
}
