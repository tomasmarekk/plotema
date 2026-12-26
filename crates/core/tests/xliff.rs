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

fn paged_request(revision: i64, scope: Value) -> Value {
    json!({"id":"film","revision":revision,"scope":scope,"locale":"pt-BR","source":"en","context":false,"includePrivate":false})
}

fn returned(xml: &str) -> String {
    xml.replace(
        "<target>Oi, {name}.</target>",
        "<target>Olá, {name}.</target>",
    )
    .replace(
        "Stay</source><target></target>",
        "Stay</source><target>Ficar</target>",
    )
    .replace(
        "Find the lighthouse</source><target></target>",
        "Find the lighthouse</source><target>O farol</target>",
    )
    .replace(
        "Check the lamp.</source><target></target>",
        "Check the lamp.</source><target>A luz.</target>",
    )
    .replace("state=\"initial\"", "state=\"final\"")
}

fn application(xml: &str) -> Value {
    json!({"id":"film","revision":2,"locale":"PT-br","text":xml,
        "requestId":uuid::Uuid::new_v4().to_string(),
        "selected":[{"kind":"block","id":"same.id"},{"kind":"objective","id":"same.id"},
                    {"kind":"choice","id":"route"},{"kind":"stage","id":"route"}],
        "overrides":[{"kind":"block","id":"same.id"}]})
}

fn grow(db: &mut Store, p: &Value) {
    db.call("save", json!({"project":p})).unwrap();
    db.call("expandScript", json!({"id":"film","revision":1}))
        .unwrap();
}

#[test]
fn only_actionable_returns_reopen_the_exact_recorded_language_even_without_a_clip() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = draft();
    let xml = export(&mut db, &request(&p));
    let edited = returned(&xml);
    let meta = &mut p["scenes"][0]["blocks"][1]["meta"];
    meta["voiceTracks"] = json!({"pt-br":{"voice":"recorded"}});
    for (text, status) in [
        (xml.clone(), "unchanged"),
        (xml.replace("Oi, {name}.", ""), "empty"),
        (edited.replace("Hello", "Wrong"), "stale"),
        (edited.replace("block.same.id", "block.absent"), "unknown"),
    ] {
        let row = &preview(&mut db, &p, &text)["rows"][1];
        assert_eq!(row["status"], status);
        assert!(row.get("pickup").is_none());
    }
    let mut ready = p.clone();
    ready["scenes"][0]["blocks"][1]["meta"]["translations"] = json!({});
    let result = preview(&mut db, &ready, &edited);
    assert_eq!(result["rows"][1]["status"], "ready");
    assert_eq!(result["rows"][1]["pickup"], true);
    for voice in ["pickup", "pending"] {
        p["scenes"][0]["blocks"][1]["meta"]["voiceTracks"] =
            json!({"pt-br":{"voice":voice},"pt":{"voice":"recorded"}});
        assert!(
            preview(&mut db, &p, &edited)["rows"][1]
                .get("pickup")
                .is_none()
        );
    }
}

#[test]
fn paged_export_matches_full_by_scope_and_import_preserves_typed_ids_history_and_retries() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = draft();
    let issued = export(&mut db, &request(&p));
    let mut clip = db
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRjAwMDBXQVZFAQ=="}),
        )
        .unwrap();
    clip["id"] = json!("private-take");
    clip["name"] = json!("Booth.wav");
    clip["description"] = json!("");
    p["assets"] = json!([clip]);
    let line = &mut p["scenes"][0]["blocks"][1];
    line["timing"] = json!({"audioId":"private-take","durationMs":2300});
    line["meta"]["voice"] = json!("recorded");
    line["meta"]["translations"]["fr"] = json!({"text":"Salut, {name}.","status":"final"});
    let track = json!({"voice":"recorded","audioId":"private-take"});
    line["meta"]["voiceTracks"] = json!({"pt-br":track,"fr":track});
    assert_eq!(export(&mut db, &request(&p)), issued);
    grow(&mut db, &p);
    let summary = db
        .call("scriptXliffScope", json!({"id":"film","revision":2}))
        .unwrap();
    assert_eq!(
        summary,
        json!({"revision":2,"counts":[5],"objectives":4,"restricted":2})
    );
    for context in [false, true] {
        for share in [false, true] {
            let mut large = paged_request(2, json!("project"));
            let mut full = request(&p);
            for req in [&mut full, &mut large] {
                req["context"] = json!(context);
                req["includePrivate"] = json!(share);
            }
            assert_eq!(
                db.call("scriptXliffExport", large).unwrap(),
                export(&mut db, &full)
            );
        }
    }
    let choice = json!({"kind":"choice","id":"route"});
    let stage = json!({"kind":"stage","id":"route"});
    let filtered = json!([stage, choice]);
    let mut selected = request(&p);
    selected["units"] = filtered.clone();
    assert_eq!(
        db.call(
            "scriptXliffExport",
            paged_request(2, json!({"selection":filtered}))
        )
        .unwrap(),
        export(&mut db, &selected)
    );
    for scope in [
        json!({"range":[0,1]}),
        json!({"range":[1,2]}),
        json!({"selection":[choice,choice]}),
        json!({"selection":[{"kind":"stage","id":"none"}]}),
    ] {
        assert_eq!(
            db.call("scriptXliffExport", paged_request(2, scope))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let xml = returned(&issued);
    let expected = preview(&mut db, &p, &xml);
    let actual = db
        .call(
            "scriptXliffPreview",
            json!({"id":"film","revision":2,"locale":"PT-br","text":xml}),
        )
        .unwrap();
    assert_eq!(expected, actual);
    assert_eq!(actual["rows"][1]["pickup"], true);
    for (i, row) in actual["rows"].as_array().unwrap().iter().enumerate() {
        assert_eq!(row.get("pickup").is_some(), i == 1);
    }
    let response = actual.to_string();
    for secret in [
        "voiceTracks",
        "private-take",
        "Booth.wav",
        "Salut",
        clip["hash"].as_str().unwrap(),
    ] {
        assert!(!response.contains(secret));
    }
    let q = application(&xml);
    for overrides in [
        json!([]),
        json!([choice]),
        json!([stage, choice, q["overrides"][0]]),
    ] {
        let mut bad = q.clone();
        bad["overrides"] = overrides;
        assert_eq!(
            db.call("applyScriptXliff", bad).unwrap_err().code(),
            "invalid"
        );
    }
    let mut mismatch = q.clone();
    mismatch["text"] = json!(xml.replace("Stay</source>", "Elsewhere</source>"));
    assert_eq!(
        db.call("applyScriptXliff", mismatch).unwrap_err().code(),
        "invalid"
    );
    let saved = db.call("applyScriptXliff", q.clone()).unwrap();
    assert_eq!(saved["revision"], 3);
    assert_eq!(db.call("applyScriptXliff", q.clone()).unwrap(), saved);
    for id in ["route", "same.id"] {
        let history = db
            .call("lineHistory", json!({"id":"film","revision":3,"lineId":id}))
            .unwrap();
        assert_eq!(history["entries"][0]["revision"], 3);
        assert!(
            history["entries"][0]["locales"]
                .as_array()
                .unwrap()
                .iter()
                .any(|tag| tag.as_str().unwrap().eq_ignore_ascii_case("pt-BR"))
        );
    }
    let result = db
        .call("compactScript", json!({"id":"film","revision":3}))
        .unwrap();
    let mut expected = p;
    let target = |s: &str| json!({"text":s,"status":"draft"});
    expected["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-br"] = target("Olá, {name}.");
    expected["scenes"][0]["blocks"][1]["meta"]["voiceTracks"]["pt-br"]["voice"] = json!("pickup");
    expected["scenes"][0]["choices"][0]["translations"] = json!({"PT-br":target("Ficar")});
    expected["objectives"][0]["translations"] = json!({"PT-br":target("O farol")});
    expected["objectives"][0]["stages"][0]["translations"] = json!({"PT-br":target("A luz.")});
    assert_eq!(result["scenes"], expected["scenes"]);
    assert_eq!(result["objectives"], expected["objectives"]);
    assert_eq!(
        db.call("applyScriptXliff", q).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn cross_scene_xliff_rechecks_roles_locks_and_context_before_changing_any_record() {
    use plotema_core::{Account, Role};
    let mut db = Store::open(":memory:").unwrap();
    let mut p = draft();
    p["scenes"].as_array_mut().unwrap().push(
        json!({"id":"late","title":"Late","heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":[{"id":"tail","kind":"action","speaker":"","text":"Later."}],"choices":[]}),
    );
    let xml = returned(&export(&mut db, &request(&p))).replace(
        "Later.</source><target></target>",
        "Later.</source><target>Depois.</target>",
    );
    let mut q = application(&xml);
    q["selected"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"block","id":"tail"}));
    grow(&mut db, &p);
    db.enable_project_access().unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Editor", Role::Editor),
        ("Reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut call = |actor: usize, action: &str, payload: Value| {
        db.managed_call(&accounts[actor], &accounts, action, payload)
    };
    call(
        0,
        "updateProjectAccess",
        json!({"id":"film","owner":null,"version":0,"members":[
        {"username":"Editor","access":"editor"},{"username":"Reader","access":"reviewer"}]}),
    )
    .unwrap();
    for action in [
        "scriptXliffScope",
        "scriptXliffExport",
        "scriptXliffPreview",
        "applyScriptXliff",
    ] {
        assert_eq!(call(2, action, q.clone()).unwrap_err().code(), "forbidden");
    }
    call(
        1,
        "updateSceneReservation",
        json!({"id":"film","sceneId":"late","edit":{"kind":"reserve","revision":2}}),
    )
    .unwrap();
    assert_eq!(
        call(0, "applyScriptXliff", q.clone()).unwrap_err().code(),
        "sceneReserved"
    );
    let unchanged = call(0, "scriptXliffExport", paged_request(2, json!("project"))).unwrap();
    assert!(unchanged.as_str().unwrap().contains("Oi, {name}."));
    assert!(!unchanged.as_str().unwrap().contains("Ficar"));
    let mut too_large = q.clone();
    too_large["text"] = json!(xml.replace("Depois.", &"a".repeat(65537)));
    assert_eq!(
        call(1, "applyScriptXliff", too_large).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(
        call(1, "applyScriptXliff", q.clone()).unwrap()["revision"],
        3
    );
    assert_eq!(
        call(0, "applyScriptXliff", q.clone()).unwrap_err().code(),
        "conflict"
    );
    q["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    assert_eq!(
        call(1, "applyScriptXliff", q).unwrap_err().code(),
        "conflict"
    );
    let undo = call(
        1,
        "restoreScriptRevision",
        json!({"id":"film","revision":3,"fromRevision":2}),
    )
    .unwrap();
    assert_eq!(undo["revision"], 4);
    assert_eq!(
        call(1, "scriptXliffExport", paged_request(4, json!("project"))).unwrap(),
        unchanged
    );
}

#[test]
#[ignore = "large multilingual source with per-scene translation tails"]
fn paged_xliff_limits_each_file_and_can_translate_a_range_beyond_ten_thousand_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":draft()})).unwrap();
    for i in 1..10_032u64 {
        let marker = i.wrapping_mul(2_654_435_761);
        let source = format!(
            "Log {marker:x} {}",
            "夜の駅 · باب · docks ".repeat((i % 57) as usize)
        );
        let target = format!(
            "À quai {marker:x} {}",
            "groupe suivant ".repeat((i % 72) as usize)
        );
        p["scenes"].as_array_mut().unwrap().push(json!({
            "id":format!("s{i}"),"title":format!("Pier {i}"),"status":"draft","heading":"","synopsis":"","notes":"",
            "choices":[],"blocks":[{"id":format!("b{i}"),"kind":"action","speaker":"","text":source,
            "meta":{"translations":{"fr":{"status":"final","text":target},"de":{"status":"review","text":format!("Spät {i}")}}}}]}));
    }
    assert!(p.to_string().len() > 8 * 1024 * 1024);
    let tail = p["scenes"][10031].clone();
    db.call(
        "expandScript",
        json!({"id":"film","revision":1,"project":p}),
    )
    .unwrap();
    let mut whole = paged_request(2, json!("project"));
    whole["locale"] = json!("fr");
    let err = db.call("scriptXliffExport", whole).unwrap_err();
    assert!(err.to_string().contains("8 MiB"), "{err}");
    let xml = db
        .call(
            "scriptXliffExport",
            paged_request(2, json!({"range":[10032,10032]})),
        )
        .unwrap();
    let xml = xml.as_str().unwrap();
    assert_eq!(xml.matches("<unit ").count(), 1);
    assert!(xml.contains("block.b10031"));
    assert!(!xml.contains("Spät"));
    let text = xml.replace("<target></target>", "<target>Chegada.</target>");
    let preview = db
        .call(
            "scriptXliffPreview",
            json!({"id":"film","revision":2,"locale":"pt-BR","text":text}),
        )
        .unwrap();
    assert_eq!(preview["rows"][0]["status"], "ready");
    let receipt = db
        .call(
            "applyScriptXliff",
            json!({"id":"film","revision":2,"locale":"pt-BR","text":text,
        "selected":[{"kind":"block","id":"b10031"}],"overrides":[]}),
        )
        .unwrap();
    assert_eq!(receipt["revision"], 3);
    let mut expected = tail;
    expected["blocks"][0]["meta"]["translations"]["pt-BR"] =
        json!({"status":"draft","text":"Chegada."});
    let scene = db
        .call(
            "scriptScene",
            json!({"id":"film","revision":3,"sceneId":"s10031","position":10031}),
        )
        .unwrap();
    assert_eq!(scene["scene"], expected);
}
