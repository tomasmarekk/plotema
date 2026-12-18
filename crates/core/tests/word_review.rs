use base64::{Engine as _, engine::general_purpose::STANDARD};
use miniz_oxide::{deflate::compress_to_vec, inflate::decompress_to_vec};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn script(id: &str) -> Value {
    json!({
        "id":id,"revision":0,"updatedAt":0,"title":"Night service",
        "titlePage":{"contact":"private address"},
        "characters":[
            {"id":"jo","name":"Jo","description":"private bio","color":"#546677"},
            {"id":"kit","name":"Kit","description":"","color":"#ddeeff"}
        ],
        "scenes":[
            {"id":"hall","title":"private title","heading":"INT. HALL - NIGHT","notes":"private notes",
             "synopsis":"private synopsis","status":"draft","blocks":[
                {"id":"bell","kind":"action","speaker":"","text":"A bell rings."},
                {"id":"aside","kind":"parenthetical","speaker":"","text":"quietly"},
                {"id":"stop","kind":"dialogue","speaker":"jo","text":"Stop here.",
                 "emphasis":[{"start":0,"end":4,"bold":true}],"timing":{"durationMs":1520},
                 "meta":{"listener":"kit","direction":"private direction","status":"final",
                     "voice":"recorded","translations":{
                         "fr":{"status":"final","text":"Arrêtez."},
                         "es":{"status":"draft","text":"Alto."}}}},
                {"id":"ticket","kind":"dialogue","speaker":"kit","text":"One ticket.",
                 "meta":{"status":"final","voice":"recorded"}}
             ],"choices":[{"id":"go","label":"private route","target":"exit","condition":"","effect":""}]},
            {"id":"exit","title":"Footbridge","heading":"EXT. BRIDGE - DAWN","notes":"",
             "synopsis":"","status":"draft","blocks":[
                {"id":"dawn","kind":"action","speaker":"","text":"Light & shadow.\r\n\t🌤"}
             ],"choices":[]},
            {"id":"cut","title":"Cut","heading":"private heading","productionNumber":"03A","omitted":true,
             "notes":"","synopsis":"","status":"draft","blocks":[
                {"id":"hidden","kind":"action","speaker":"","text":"private ending"}
             ],"choices":[]}
        ],
        "facts":[{"id":"clue","title":"private clue","notes":"","initial":[],"events":[
            {"id":"hear","kind":"learn","characterId":"kit","blockId":"stop"}
        ]}]
    })
}

fn save(db: &mut Store, project: Value) -> Value {
    db.call("save", json!({"project":project})).unwrap()
}

fn setup() -> (Store, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let saved = save(&mut db, script("p"));
    (db, saved)
}

fn request(revision: u32, first: usize, last: usize) -> Value {
    json!({"id":"p","revision":revision,"first":first,"last":last,"a4":true})
}

fn export(db: &mut Store) -> Value {
    db.call("wordExport", request(1, 1, 3)).unwrap()
}

fn manuscript(first: usize, last: usize) -> Value {
    let mut q = request(1, first, last);
    q["layout"] = json!("manuscript");
    q
}

fn novel() -> Value {
    let mut project = script("p");
    let scenes = project["scenes"].as_array_mut().unwrap();
    for (id, text) in [("blank", "  "), ("beach", "The beach was silent.")] {
        scenes.push(json!({"id":id,"title":"private","heading":"","synopsis":"","notes":"",
          "status":"draft","choices":[],"blocks":[{"id":format!("line-{id}"),"text":text,"kind":"action","speaker":""}]}));
    }
    project["outline"] = json!([
        {"type":"group","id":"part","kind":"folder","title":"private folder","summary":"",
         "children":[{"type":"group","id":"ch1","kind":"chapter","title":"Arrival & departure","summary":"private",
          "children":[{"type":"scene","id":"hall"},{"type":"group","id":"seq","kind":"sequence","title":"private sequence",
           "summary":"","children":[{"type":"scene","id":"exit"}]}]}]},
        {"type":"group","id":"hold","kind":"chapter","title":"private empty chapter","summary":"",
         "children":[{"type":"scene","id":"cut"},{"type":"scene","id":"blank"}]},
        {"type":"group","id":"ch2","kind":"chapter","title":"Arrival & departure","summary":"",
         "children":[{"type":"scene","id":"beach"}]}
    ]);
    project
}

#[test]
fn manuscript_chapters_are_bound_to_the_revision_and_ignore_private_structure() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, novel());
    reject(&mut db, "wordExport", manuscript(3, 4), "invalid");
    let mut invalid = manuscript(1, 5);
    invalid["layout"] = json!("other");
    reject(&mut db, "wordExport", invalid, "invalid");
    let data = db.call("wordExport", manuscript(1, 5)).unwrap();
    let untouched = preview(&mut db, &data, 1);
    assert_eq!(untouched["unchanged"], 6);
    assert_eq!(untouched["other"], 0);
    assert_eq!(untouched["rows"], json!([]));
    let edited = returned(&data, true, |xml| {
        assert!(!xml.contains("private") && !xml.contains("OMITTED") && !xml.contains("INT. HALL"));
        assert_eq!(xml.matches("Arrival &amp; departure").count(), 2);
        assert_eq!(xml.matches(r#"<w:pStyle w:val="Heading1"/>"#).count(), 2);
        assert_eq!(xml.matches(">#</w:t>").count(), 1);
        assert_eq!(xml.matches("<w:pageBreakBefore/>").count(), 1);
        assert!(xml.contains(">Jo</w:t>") && xml.contains("<w:b/>"));
        xml.replace("A bell rings.", "Two bells ring.")
    });
    let report = preview(&mut db, &edited, 1);
    assert_eq!(row(&report, "bell")["state"], "ready");
    let forged = returned(&data, false, |xml| xml.replace("PlRM", "PlR"));
    reject(&mut db, "wordPreview", notes(&forged, 1), "invalid");
    let heading = returned(&edited, false, |xml| {
        xml.replacen("Arrival &amp; departure", "A new heading", 1)
    });
    assert_eq!(
        row(&preview(&mut db, &heading, 1), "bell")["state"],
        "context"
    );
    let excerpt = db.call("wordExport", manuscript(2, 4)).unwrap();
    let excerpt = returned(&excerpt, false, |xml| {
        assert_eq!(xml.matches("Arrival &amp; departure").count(), 1);
        assert!(!xml.contains("SceneBreak") && !xml.contains("pageBreakBefore"));
        assert!(!xml.contains("private") && !xml.contains("One ticket."));
        xml
    });
    assert_eq!(preview(&mut db, &excerpt, 1)["unchanged"], 1);
}

#[test]
fn chapter_changes_require_confirmation_for_affected_edits_and_word_comments_only() {
    let mut db = Store::open(":memory:").unwrap();
    let mut head = save(&mut db, novel());
    let copy = db.call("wordExport", manuscript(1, 5)).unwrap();
    let comments = annotations(&copy, COMMENTS, EXTENDED);
    let revised = returned(&copy, true, |xml| {
        xml.replace("A bell rings.", "Two bells ring.")
            .replace("The beach was silent.", "Waves rose.")
    });
    assert_eq!(
        db.call("wordNotesPreview", notes(&comments, 1)).unwrap()[0]["state"],
        "ready"
    );
    head["outline"][0]["children"][0]["title"] = json!("Departure");
    save(&mut db, head);
    let report = preview(&mut db, &revised, 2);
    assert_eq!(row(&report, "bell")["state"], "context");
    assert_eq!(
        row(&report, "bell")["context"],
        json!([["chapter", "Arrival & departure", "Departure"]])
    );
    assert_eq!(row(&report, "line-beach")["state"], "ready");
    let annotations = db.call("wordNotesPreview", notes(&comments, 2)).unwrap();
    assert_eq!(annotations[0]["state"], "check");
    assert_eq!(annotations[0]["context"], row(&report, "bell")["context"]);
    reject(
        &mut db,
        "wordApply",
        selection(&revised, 2, &["bell"], &[]),
        "invalid",
    );
    let applied = db
        .call(
            "wordApply",
            selection(&revised, 2, &["bell", "line-beach"], &["bell"]),
        )
        .unwrap();
    assert_eq!(applied["revision"], 3);
    assert_eq!(applied["scenes"][0]["blocks"][0]["text"], "Two bells ring.");
    assert_eq!(applied["outline"][0]["children"][0]["title"], "Departure");
}

#[test]
fn opening_page_breaks_keep_chapter_headings_and_scene_separators_with_their_text() {
    let mut db = Store::open(":memory:").unwrap();
    let mut project = novel();
    for i in [0, 1, 4] {
        project["scenes"][i]["blocks"][0]["pageBreakBefore"] = json!(true);
    }
    project["scenes"][0]["blocks"][2]["pageBreakBefore"] = json!(true);
    save(&mut db, project);
    let data = db.call("wordExport", manuscript(1, 5)).unwrap();
    let file = returned(&data, true, |xml| {
        assert_eq!(xml.matches("<w:pageBreakBefore/>").count(), 3);
        for style in ["SceneBreak", "Heading1", "Character"] {
            let start = format!(r#"<w:pStyle w:val="{style}"/><w:keepNext/><w:pageBreakBefore/>"#);
            assert!(xml.contains(&start), "{style}");
        }
        xml
    });
    assert_eq!(preview(&mut db, &file, 1)["unchanged"], 6);
}

#[test]
fn legacy_section_names_form_consecutive_chapters_and_flat_prose_uses_breaks() {
    for legacy in [false, true] {
        let mut db = Store::open(":memory:").unwrap();
        let mut project = script("p");
        if legacy {
            project["scenes"][0]["section"] = json!("Through the window");
            project["scenes"][1]["section"] = json!("Through the window");
        }
        save(&mut db, project);
        let file = db.call("wordExport", manuscript(1, 3)).unwrap();
        let file = returned(&file, true, |xml| {
            assert_eq!(
                xml.matches("Through the window").count(),
                usize::from(legacy)
            );
            assert_eq!(xml.matches(">#</w:t>").count(), 1);
            xml
        });
        assert_eq!(preview(&mut db, &file, 1)["rows"], json!([]));
    }
}

fn preview(db: &mut Store, data: &Value, revision: u32) -> Value {
    db.call(
        "wordPreview",
        json!({"id":"p","revision":revision,"data":data}),
    )
    .unwrap()
}

fn selection(data: &Value, revision: u32, ids: &[&str], overrides: &[&str]) -> Value {
    json!({"id":"p","revision":revision,"data":data,"lineIds":ids,"overrideIds":overrides})
}

fn reject(db: &mut Store, action: &str, payload: Value, code: &str) {
    assert_eq!(
        db.call(action, payload).unwrap_err().code(),
        code,
        "{action}"
    );
}

fn row<'a>(preview: &'a Value, id: &str) -> &'a Value {
    preview["rows"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == id)
        .unwrap_or_else(|| panic!("missing row {id} in {preview}"))
}

fn u16_at(bytes: &[u8], at: usize) -> usize {
    u16::from_le_bytes(bytes[at..at + 2].try_into().unwrap()) as usize
}

fn u32_at(bytes: &[u8], at: usize) -> usize {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap()) as usize
}

// Keep the original styles, footer, relationships and all generated bookmarks.
// Simulate a Word processor saving the edited main document either stored or deflated.
fn returned(data: &Value, deflate: bool, edit: impl FnOnce(String) -> String) -> Value {
    let archive = STANDARD.decode(data.as_str().unwrap()).unwrap();
    let mut end = archive[archive.len() - 22..].to_vec();
    let mut directory = archive[u32_at(&end, 16)..archive.len() - 22].to_vec();
    let mut result = Vec::new();
    let mut at = 0;
    let mut edit = Some(edit);
    for _ in 0..u16_at(&end, 10) {
        let entry = &mut directory[at..];
        let name_len = u16_at(entry, 28);
        let source = &archive[u32_at(entry, 42)..];
        let header = 30 + name_len + u16_at(source, 28);
        let len = header + u32_at(entry, 20);
        entry[42..46].copy_from_slice(&(result.len() as u32).to_le_bytes());
        if &entry[46..46 + name_len] == b"word/document.xml" {
            assert_eq!(u16_at(entry, 10), 8);
            let xml = decompress_to_vec(&source[header..len]).unwrap();
            assert_eq!(crc32fast::hash(&xml) as usize, u32_at(entry, 16));
            let xml = edit.take().unwrap()(String::from_utf8(xml).unwrap()).into_bytes();
            let checksum = crc32fast::hash(&xml);
            let size = xml.len() as u32;
            let packed = if deflate {
                compress_to_vec(&xml, 6)
            } else {
                xml
            };
            entry[10] = if deflate { 8 } else { 0 };
            entry[16..20].copy_from_slice(&checksum.to_le_bytes());
            entry[20..24].copy_from_slice(&(packed.len() as u32).to_le_bytes());
            entry[24..28].copy_from_slice(&size.to_le_bytes());
            result.extend_from_slice(&source[..4]);
            result.extend_from_slice(&entry[6..32]);
            result.extend_from_slice(&source[30..header]);
            result.extend_from_slice(&packed);
        } else {
            result.extend_from_slice(&source[..len]);
        }
        at += 46 + name_len + u16_at(entry, 30) + u16_at(entry, 32);
    }
    assert!(edit.is_none());
    end[16..20].copy_from_slice(&(result.len() as u32).to_le_bytes());
    result.extend(directory);
    result.extend(end);
    json!(STANDARD.encode(result))
}

#[test]
fn selected_range_uses_original_ordinals_and_reopens_without_false_positives() {
    let (mut db, mut current) = setup();
    for (first, last) in [(0, 1), (3, 2), (1, 4)] {
        reject(&mut db, "wordExport", request(1, first, last), "invalid");
    }
    for i in 2..=10 {
        current["scenes"][0]["notes"] = json!(format!("private note {i}"));
        current = save(&mut db, current);
    }
    assert_eq!(current["revision"], 10);
    let file = db.call("wordExport", request(10, 2, 3)).unwrap();
    let stored = returned(&file, false, |xml| {
        assert!(xml.contains("EXT. BRIDGE - DAWN"));
        assert!(xml.contains("OMITTED"));
        assert!(!xml.contains("private") && !xml.contains("INT. HALL") && !xml.contains("ticket"));
        xml
    });
    for data in [file, stored] {
        let report = preview(&mut db, &data, 10);
        assert_eq!(report["originalRevision"], 10);
        assert_eq!(report["first"], 2);
        assert_eq!(report["last"], 3);
        assert_eq!(report["unchanged"], 1);
        assert_eq!(report["other"], 0);
        assert_eq!(report["rows"], json!([]));
    }
}

#[test]
fn plain_and_tracked_edits_apply_as_one_revision_without_replacing_links_or_unselected_text() {
    let (mut db, original) = setup();
    let data = returned(&export(&mut db), true, |xml| {
        xml.replace("A bell rings.", "A whistle sounds.")
            .replace("One ticket.", "Two seats.")
            .replace(
                r#"<w:r><w:t xml:space="preserve"> here.</w:t></w:r>"#,
                r#"<w:del w:id="7" w:author="Proofreader">
                    <w:r><w:delText xml:space="preserve"> here.</w:delText></w:r>
                </w:del>
                <w:ins w:id="8" w:author="Proofreader">
                    <w:r><w:t xml:space="preserve"> 🛑 &amp; </w:t></w:r>
                    <w:r><w:rPr><w:i/></w:rPr><w:t>wait.</w:t></w:r>
                </w:ins>
                <w:r><w:commentReference w:id="5"/></w:r>"#,
            )
    });
    let report = preview(&mut db, &data, 1);
    assert_eq!(report["comments"], true);
    assert_eq!(row(&report, "bell")["tracked"], false);
    assert_eq!(row(&report, "bell")["recheck"], false);
    assert_eq!(
        row(&report, "stop"),
        &json!({"id":"stop","sceneId":"hall","position":3,
        "kind":"dialogue","speaker":"jo","original":"Stop here.","proposed":"Stop 🛑 & wait.",
        "state":"ready","tracked":true,"recheck":true})
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
    let applied = db
        .call("wordApply", selection(&data, 1, &["stop", "bell"], &[]))
        .unwrap();
    let mut expected = original.clone();
    expected["revision"] = json!(2);
    expected["updatedAt"] = applied["updatedAt"].clone();
    let lines = &mut expected["scenes"][0]["blocks"];
    lines[0]["text"] = json!("A whistle sounds.");
    lines[2]["text"] = json!("Stop 🛑 & wait.");
    lines[2]["meta"]["status"] = json!("review");
    lines[2]["meta"]["voice"] = json!("pickup");
    lines[2]["meta"]["translations"]["fr"]["status"] = json!("review");
    assert_eq!(applied, expected);
    let again = preview(&mut db, &data, 2);
    assert_eq!(row(&again, "stop")["state"], "already");
    assert_eq!(row(&again, "ticket")["state"], "ready");
    reject(
        &mut db,
        "wordApply",
        selection(&data, 2, &["stop", "ticket"], &["stop"]),
        "invalid",
    );
    let history = db.call("history", json!({"id":"p"})).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert_eq!(history[0]["operation"], "save");
    assert_eq!(
        db.call("get", json!({"id":"p","revision":1})).unwrap(),
        original
    );
    // Saving the pre-edit buffer against the new head is the editor's undo path.
    let mut undo = original;
    undo["revision"] = json!(2);
    let restored = save(&mut db, undo.clone());
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["scenes"], undo["scenes"]);
    assert_eq!(
        db.call("get", json!({"id":"p","revision":2})).unwrap(),
        applied
    );
}

#[test]
fn parenthetical_change_rechecks_the_following_speech_only() {
    let (mut db, original) = setup();
    let data = returned(&export(&mut db), false, |xml| {
        xml.replace("quietly", "in a rush")
    });
    let report = preview(&mut db, &data, 1);
    assert_eq!(row(&report, "aside")["recheck"], true);
    let updated = db
        .call("wordApply", selection(&data, 1, &["aside"], &[]))
        .unwrap();
    let lines = &updated["scenes"][0]["blocks"];
    assert_eq!(lines[1]["text"], "in a rush");
    assert_eq!(lines[2]["text"], "Stop here.");
    assert_eq!(lines[2]["meta"]["voice"], "pickup");
    assert_eq!(lines[2]["meta"]["translations"]["fr"]["status"], "review");
    assert_eq!(lines[3], original["scenes"][0]["blocks"][3]);
}

// Find a whole paragraph by a unique piece of visible text, including both
// bookmark tags. This models deleting or moving the paragraph in a word processor.
fn paragraph<'a>(xml: &'a str, text: &str) -> &'a str {
    let mid = xml.find(text).unwrap();
    let start = xml[..mid].rfind("<w:p>").unwrap();
    let end = mid + xml[mid..].find("</w:p>").unwrap() + "</w:p>".len();
    &xml[start..end]
}

#[test]
fn returned_cue_and_heading_changes_or_deletions_require_individual_overrides() {
    for (old, new) in [
        ("INT. HALL - NIGHT", "INT. CAR - DAY"),
        (">JO<", ">PAT<"),
        (">KIT<", ""),
        ("INT. HALL - NIGHT", ""),
    ] {
        let (mut db, original) = setup();
        let data = returned(&export(&mut db), true, |xml| {
            let needle = if new.is_empty() {
                paragraph(&xml, old)
            } else {
                old
            };
            xml.replace(needle, new)
                .replace(" here.", " now.")
                .replace("Light &amp; shadow.", "Footsteps.")
        });
        let report = preview(&mut db, &data, 1);
        assert_eq!(report["other"], 1, "changed {old} to {new}");
        for id in ["stop", "dawn"] {
            assert_eq!(row(&report, id)["state"], "context");
            assert_eq!(row(&report, id)["context"], json!([]));
        }
        let ids = &["stop", "dawn"];
        reject(
            &mut db,
            "wordApply",
            selection(&data, 1, ids, &["stop"]),
            "invalid",
        );
        assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
        let applied = db.call("wordApply", selection(&data, 1, ids, ids)).unwrap();
        assert_eq!(applied["characters"], original["characters"]);
        assert_eq!(applied["scenes"][0]["heading"], "INT. HALL - NIGHT");
        assert_eq!(applied["scenes"][0]["blocks"][2]["speaker"], "jo");
        assert_eq!(applied["scenes"][0]["blocks"][2]["text"], "Stop now.");
        assert_eq!(applied["scenes"][1]["blocks"][0]["text"], "Footsteps.\n\t🌤");
    }
}

#[test]
fn moving_a_returned_speech_past_another_cue_never_reassigns_the_line() {
    let (mut db, original) = setup();
    let data = returned(&export(&mut db), true, |xml| {
        let line = paragraph(&xml, " here.");
        let other = paragraph(&xml, "One ticket.");
        xml.replace(line, "")
            .replace(other, &format!("{other}{line}"))
            .replace(" here.", " now.")
    });
    let report = preview(&mut db, &data, 1);
    assert_eq!(row(&report, "stop")["state"], "context");
    reject(
        &mut db,
        "wordApply",
        selection(&data, 1, &["stop"], &[]),
        "invalid",
    );
    let result = db
        .call("wordApply", selection(&data, 1, &["stop"], &["stop"]))
        .unwrap();
    let lines = &result["scenes"][0]["blocks"];
    assert_eq!(lines[2]["text"], "Stop now.");
    assert_eq!(lines[2]["speaker"], "jo");
    assert_eq!(lines[3], original["scenes"][0]["blocks"][3]);
}

#[test]
fn script_context_changes_preserve_current_speaker_and_metadata_on_override() {
    for (pointer, value, expected) in [
        ("/characters/0/name", "Joan", ["speaker", "Jo", "Joan"]),
        ("/characters/1/name", "Kitty", ["listener", "Kit", "Kitty"]),
        (
            "/scenes/0/heading",
            "EXT. FORECOURT - DAY",
            ["heading", "INT. HALL - NIGHT", "EXT. FORECOURT - DAY"],
        ),
        (
            "/scenes/0/title",
            "Lobby",
            ["scene", "private title", "Lobby"],
        ),
        (
            "/scenes/0/blocks/1/text",
            "over the noise",
            ["parenthetical", "quietly", "over the noise"],
        ),
        (
            "/scenes/0/blocks/2/speaker",
            "kit",
            ["speaker", "Jo", "Kit"],
        ),
        (
            "/scenes/0/blocks/2/meta/listener",
            "jo",
            ["listener", "Kit", "Jo"],
        ),
        (
            "/scenes/0/blocks/2/meta/direction",
            "across the street",
            ["direction", "private direction", "across the street"],
        ),
        (
            "/scenes/0/blocks/2/kind",
            "action",
            ["kind", "dialogue", "action"],
        ),
    ] {
        let (mut db, mut current) = setup();
        let data = returned(&export(&mut db), true, |xml| xml.replace(" here.", " now."));
        *current.pointer_mut(pointer).unwrap() = json!(value);
        save(&mut db, current);
        let report = preview(&mut db, &data, 2);
        assert_eq!(report["originalRevision"], 1);
        assert_eq!(row(&report, "stop")["state"], "context", "{pointer}");
        assert_eq!(
            row(&report, "stop")["context"],
            json!([expected]),
            "{pointer}"
        );
        assert_eq!(report["speakers"], json!([["jo", "Jo"]]));
        reject(
            &mut db,
            "wordApply",
            selection(&data, 2, &["stop"], &[]),
            "invalid",
        );
        let applied = db
            .call("wordApply", selection(&data, 2, &["stop"], &["stop"]))
            .unwrap();
        assert_eq!(applied.pointer(pointer).unwrap(), value);
        assert_eq!(applied["scenes"][0]["blocks"][2]["text"], "Stop now.");
    }
}

#[test]
fn adjacent_directions_and_inherited_cues_report_their_effective_context() {
    let mut db = Store::open(":memory:").unwrap();
    let mut draft = script("p");
    draft["scenes"][0]["blocks"].as_array_mut().unwrap().insert(
        1,
        json!({"id":"first","kind":"parenthetical","speaker":"","text":"while seated"}),
    );
    let mut current = save(&mut db, draft);
    let data = returned(&export(&mut db), true, |xml| {
        xml.replace(" here.", " now.").replace("quietly", "softly")
    });
    current["scenes"][0]["blocks"][1]["text"] = json!("standing");
    let mut current = save(&mut db, current);
    let report = preview(&mut db, &data, 2);
    assert_eq!(
        row(&report, "stop")["context"],
        json!([[
            "parenthetical",
            "while seated\nquietly",
            "standing\nquietly"
        ]])
    );
    current["characters"][0]["name"] = json!("Joan");
    current["characters"][1]["name"] = json!("Kitty");
    current["scenes"][0]["blocks"][3]["meta"]
        .as_object_mut()
        .unwrap()
        .remove("direction");
    save(&mut db, current);
    let report = preview(&mut db, &data, 3);
    assert_eq!(
        row(&report, "aside")["context"],
        json!([
            ["parenthetical", "while seated", "standing"],
            ["speaker", "Jo", "Joan"]
        ])
    );
    assert_eq!(
        row(&report, "stop")["context"],
        json!([
            [
                "parenthetical",
                "while seated\nquietly",
                "standing\nquietly"
            ],
            ["listener", "Kit", "Kitty"],
            ["direction", "private direction", ""],
            ["speaker", "Jo", "Joan"]
        ])
    );
}

#[test]
fn repeated_context_cannot_amplify_a_small_document_past_the_preview_budget() {
    let mut db = Store::open(":memory:").unwrap();
    let mut draft = script("p");
    for i in 0..130 {
        draft["scenes"][0]["blocks"].as_array_mut().unwrap().push(
            json!({"id":format!("line-{i}"),"kind":"action","speaker":"","text":"Bell sounds."}),
        );
    }
    let mut current = save(&mut db, draft);
    let data = returned(&export(&mut db), true, |xml| {
        xml.replace("Bell sounds.", "Silence.")
    });
    current["scenes"][0]["heading"] = json!("X".repeat(128 * 1024));
    save(&mut db, current);
    reject(
        &mut db,
        "wordPreview",
        selection(&data, 2, &[], &[]),
        "invalid",
    );
    reject(
        &mut db,
        "wordApply",
        selection(&data, 2, &["line-0"], &["line-0"]),
        "invalid",
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap()["revision"], 2);
}

#[test]
fn new_scene_for_a_stable_line_requires_confirmation_and_missing_lines_cannot_be_resurrected() {
    let (mut db, mut current) = setup();
    let data = returned(&export(&mut db), false, |xml| {
        xml.replace(" here.", " now.")
            .replace("One ticket.", "One seat.")
            .replace("A bell rings.", "A chime sounds.")
    });
    let lines = current["scenes"][0]["blocks"].as_array_mut().unwrap();
    lines.pop();
    let moved = lines.remove(2);
    current["scenes"][1]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(moved);
    current["scenes"][0]["productionNumber"] = json!("01");
    current["scenes"][0]["omitted"] = json!(true);
    save(&mut db, current);
    let report = preview(&mut db, &data, 2);
    assert_eq!(row(&report, "stop")["state"], "context");
    assert_eq!(row(&report, "stop")["sceneId"], "hall");
    assert_eq!(
        row(&report, "stop")["context"],
        json!([
            ["heading", "INT. HALL - NIGHT", "EXT. BRIDGE - DAWN"],
            ["parenthetical", "quietly", ""],
            ["scene", "private title", "Footbridge"]
        ])
    );
    for id in ["ticket", "bell"] {
        assert_eq!(row(&report, id)["state"], "gone");
        reject(
            &mut db,
            "wordApply",
            selection(&data, 2, &[id], &[id]),
            "invalid",
        );
    }
    let applied = db
        .call("wordApply", selection(&data, 2, &["stop"], &["stop"]))
        .unwrap();
    let moved = &applied["scenes"][1]["blocks"][1];
    assert_eq!(moved["id"], "stop");
    assert_eq!(moved["text"], "Stop now.");
    assert_eq!(applied["scenes"][0]["blocks"][0]["text"], "A bell rings.");
}

#[test]
fn stale_revisions_and_invalid_selections_cannot_commit_part_of_a_return() {
    let (mut db, mut current) = setup();
    let data = returned(&export(&mut db), true, |xml| {
        xml.replace("One ticket.", "Two tickets.")
            .replace("A bell rings.", "A whistle sounds.")
    });
    let first = preview(&mut db, &data, 1);
    assert_eq!(row(&first, "ticket")["state"], "ready");
    current["scenes"][0]["blocks"][3]["text"] = json!("We have no tickets.");
    let head = save(&mut db, current);
    reject(&mut db, "wordExport", request(1, 1, 2), "conflict");
    reject(
        &mut db,
        "wordPreview",
        selection(&data, 1, &[], &[]),
        "conflict",
    );
    reject(
        &mut db,
        "wordApply",
        selection(&data, 1, &["ticket", "bell"], &[]),
        "conflict",
    );
    let second = preview(&mut db, &data, 2);
    assert_eq!(row(&second, "ticket")["state"], "conflict");
    assert!(row(&second, "ticket").get("context").is_none());
    assert_eq!(row(&second, "bell")["state"], "ready");
    for (ids, overrides) in [
        (vec![], vec![]),
        (vec!["bell", "ticket"], vec![]),
        (vec!["bell", "bell"], vec![]),
        (vec!["bell", "unknown"], vec![]),
        (vec!["bell", "aside"], vec![]),
        (vec!["ticket"], vec!["bell"]),
        (vec!["bell"], vec!["bell"]),
        (vec!["bell", "ticket"], vec!["ticket", "ticket"]),
    ] {
        reject(
            &mut db,
            "wordApply",
            selection(&data, 2, &ids, &overrides),
            "invalid",
        );
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), head);
    let applied = db
        .call(
            "wordApply",
            selection(&data, 2, &["ticket", "bell"], &["ticket"]),
        )
        .unwrap();
    assert_eq!(applied["revision"], 3);
    assert_eq!(applied["scenes"][0]["blocks"][3]["text"], "Two tickets.");
}

#[test]
fn split_empty_and_missing_paragraphs_never_replace_existing_text() {
    let (mut db, original) = setup();
    let data = returned(&export(&mut db), false, |xml| {
        xml.replace(paragraph(&xml, "One ticket."), "")
            .replace("quietly", "  ")
            .replace(
                "A bell rings.",
                "A bell</w:t></w:r></w:p><w:p><w:r><w:t>rings.",
            )
    });
    let report = preview(&mut db, &data, 1);
    assert_eq!(report["unlinked"], 1);
    for (id, state) in [
        ("ticket", "missing"),
        ("aside", "empty"),
        ("bell", "unsupported"),
    ] {
        assert_eq!(row(&report, id)["state"], state);
        reject(
            &mut db,
            "wordApply",
            selection(&data, 1, &[id], &[id]),
            "invalid",
        );
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
}

#[test]
fn documents_are_bound_to_the_source_project_and_unambiguous_bookmarks() {
    let (mut db, original) = setup();
    let other = save(&mut db, script("other"));
    let file = export(&mut db);
    let changed = returned(&file, true, |xml| {
        xml.replace("One ticket.", "Two tickets.")
    });
    let duplicate = returned(&file, true, |xml| {
        let p = paragraph(&xml, "One ticket.");
        xml.replace(p, &p.repeat(2))
    });
    let lost = returned(&file, false, |xml| {
        xml.replace(paragraph(&xml, "Night service"), "")
    });
    for (id, bad) in [("other", changed), ("p", duplicate), ("p", lost)] {
        let mut payload = json!({"id":id,"data":bad,"revision":1});
        reject(&mut db, "wordPreview", payload.clone(), "invalid");
        payload["lineIds"] = json!(["ticket"]);
        reject(&mut db, "wordApply", payload, "invalid");
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
    assert_eq!(db.call("get", json!({"id":"other"})).unwrap(), other);
}

#[test]
fn exporting_previewing_and_applying_require_editor_access_to_the_active_project() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
        ("guest", Role::Editor),
        ("outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, writer, reader, guest, outside] = &users;
    let (mut db, _) = setup();
    let data = returned(&export(&mut db), true, |xml| {
        xml.replace("One ticket.", "Two tickets.")
    });
    let annotated = annotations(&export(&mut db), COMMENTS, EXTENDED);
    let commands = [
        ("wordNotesPreview", notes(&annotated, 1)),
        ("wordNotesImport", choose(&annotated, 1, &[7], &[])),
        ("wordExport", request(1, 1, 3)),
        ("wordPreview", selection(&data, 1, &[], &[])),
        ("wordApply", selection(&data, 1, &["ticket"], &[])),
    ];
    for (action, payload) in &commands {
        assert_eq!(
            db.workspace_call(Some(reader), action, payload.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(
        admin,
        &users,
        "updateProjectAccess",
        json!({
            "id":"p","version":0,"owner":"admin","members":[
                {"username":"writer","access":"editor"},{"username":"reader","access":"reviewer"},
                {"username":"guest","access":"reviewer"}
            ]
        }),
    )
    .unwrap();
    for (action, payload) in &commands {
        for denied in [reader, guest, outside] {
            assert_eq!(
                db.managed_call(denied, &users, action, payload.clone())
                    .unwrap_err()
                    .code(),
                "forbidden",
                "{action} by {}",
                denied.username
            );
        }
        db.managed_call(writer, &users, action, payload.clone())
            .unwrap();
    }
    let history = db
        .managed_call(writer, &users, "history", json!({"id":"p"}))
        .unwrap();
    assert_eq!(history[0]["author"]["username"], "writer");
    db.managed_call(admin, &users, "archive", json!({"id":"p","revision":2}))
        .unwrap();
    for (action, payload) in commands {
        assert_eq!(
            db.managed_call(admin, &users, action, payload)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

// Add Office parts without changing the project's original review marks.
fn part(data: &Value, name: &str, xml: &str) -> Value {
    let mut file = STANDARD.decode(data.as_str().unwrap()).unwrap();
    let mut end = file.split_off(file.len() - 22);
    let at = u32_at(&end, 16);
    let mut dir = file.split_off(at);
    let mut h = vec![0; 30];
    h[..4].copy_from_slice(b"PK\x03\x04");
    h[4] = 20;
    h[14..18].copy_from_slice(&crc32fast::hash(xml.as_bytes()).to_le_bytes());
    for pos in [18, 22] {
        h[pos..pos + 4].copy_from_slice(&(xml.len() as u32).to_le_bytes())
    }
    h[26..28].copy_from_slice(&(name.len() as u16).to_le_bytes());
    dir.extend(b"PK\x01\x02\x14\x00");
    dir.extend(&h[4..]);
    dir.extend([0; 10]);
    dir.extend((at as u32).to_le_bytes());
    dir.extend(name.as_bytes());
    file.extend(h);
    file.extend(name.as_bytes());
    file.extend(xml.as_bytes());
    let count = (u16_at(&end, 10) + 1) as u16;
    end[8..10].copy_from_slice(&count.to_le_bytes());
    end[10..12].copy_from_slice(&count.to_le_bytes());
    end[12..16].copy_from_slice(&(dir.len() as u32).to_le_bytes());
    end[16..20].copy_from_slice(&(file.len() as u32).to_le_bytes());
    file.extend(dir);
    file.extend(end);
    json!(STANDARD.encode(file))
}

const COMMENTS: &str = r#"<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">
    <w:comment w:id="7" w:author="Jo">
        <w:p w14:paraId="11111111"><w:r><w:annotationRef/></w:r><w:r><w:t>Can we pause?</w:t></w:r></w:p>
        <w:p w14:paraId="AABBCCDD"><w:r><w:t>Before the gate.</w:t></w:r></w:p>
    </w:comment>
    <w:comment w:id="8" w:author="Kit"><w:p w14:paraId="00000002"><w:r><w:t>Yes.</w:t></w:r></w:p></w:comment>
    <w:comment w:id="9" w:author="Guest"><w:p w14:paraId="00000003"><w:r><w:t>Check timing.</w:t></w:r></w:p></w:comment>
    </w:comments>"#;
const EXTENDED: &str = r#"<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">
    <w15:commentEx w15:paraId="00000002" w15:paraIdParent="aabbccdd"/>
    <w15:commentEx w15:paraId="AABBCCDD"/>
    <w15:commentEx w15:paraId="00000003" w15:done="1"/>
    </w15:commentsEx>"#;

fn annotations(file: &Value, comments: &str, ext: &str) -> Value {
    let marked = returned(file, true, |xml| {
        let xml = xml.replace(
            "One ticket.",
            r#"One </w:t></w:r>
        <w:commentRangeStart w:id="7"/><w:commentRangeStart w:id="8"/>
        <w:r><w:t>tick</w:t></w:r><w:r><w:t>et</w:t></w:r>
        <w:commentRangeEnd w:id="7"/><w:r><w:commentReference w:id="7"/></w:r>
        <w:commentRangeEnd w:id="8"/><w:r><w:commentReference w:id="8"/></w:r><w:r><w:t>."#,
        );
        xml.replace(
            "A bell rings.",
            r#"A bell rings.</w:t><w:commentReference w:id="9"/><w:t>"#,
        )
    });
    let notes = part(&marked, "word/comments.xml", comments);
    part(&notes, "word/commentsExtended.xml", ext)
}

fn notes(file: &Value, revision: i64) -> Value {
    json!({"id":"p","revision":revision,"data":file})
}
fn choose(file: &Value, revision: i64, selection: &[usize], confirm: &[usize]) -> Value {
    json!({"id":"p","revision":revision,"data":file,"author":"Importer","commentIds":selection,"confirmIds":confirm})
}

#[test]
fn import_selected_word_discussions_as_the_editor_and_keep_approvals_and_history() {
    let (mut db, saved) = setup();
    let clean = export(&mut db);
    let file = annotations(&clean, COMMENTS, EXTENDED);
    let report = db.call("wordNotesPreview", notes(&file, 1)).unwrap();
    assert_eq!(report.as_array().unwrap().len(), 2);
    assert_eq!(report[0]["state"], "ready");
    assert_eq!(report[0]["quote"], "ticket");
    assert_eq!(report[0]["selection"], json!([4, 10]));
    assert_eq!(report[0]["blockId"], "ticket");
    assert_eq!(report[1]["state"], "check");
    assert!(report[1]["selection"].is_null());
    assert_eq!(report[1]["done"], true);
    for bad in [
        choose(&file, 1, &[7, 9], &[]),
        choose(&file, 1, &[7, 8], &[]),
        choose(&file, 1, &[7, 7], &[]),
        choose(&file, 1, &[7], &[7]),
    ] {
        reject(&mut db, "wordNotesImport", bad, "invalid");
    }
    assert_eq!(
        db.call("reviewList", json!({"id":"p"})).unwrap()["version"],
        0
    );
    let user = Account {
        role: Role::Editor,
        username: "sam".into(),
        display_name: "Sam Reeves".into(),
    };
    let selected = choose(&file, 1, &[7], &[]);
    let result = db
        .workspace_call(Some(&user), "wordNotesImport", selected.clone())
        .unwrap();
    assert_eq!(result, json!({"threads":[[7,1]]}));
    assert_eq!(db.call("wordNotesImport", selected).unwrap(), result);
    let after = db.call("wordNotesPreview", notes(&file, 1)).unwrap();
    assert_eq!(after[0]["threadId"], 1);
    assert_eq!(after[0]["state"], "imported");
    assert_eq!(after[1]["state"], "check");
    db.call("wordNotesImport", choose(&file, 1, &[9], &[9]))
        .unwrap();
    let threads = db.call("reviewList", json!({"id":"p"})).unwrap();
    assert_eq!(threads["version"], 4);
    let closed = &threads["threads"][0];
    assert_eq!(closed["resolved"], true);
    assert_eq!(closed["events"][1]["action"], "resolve");
    let thread = &threads["threads"][1];
    assert_eq!(thread["anchor"]["start"], 4);
    assert_eq!(thread["anchor"]["end"], 10);
    assert_eq!(
        thread["events"][0]["body"],
        "Can we pause?\nBefore the gate."
    );
    assert_eq!(thread["events"][0]["wordAuthor"], "Jo");
    assert_eq!(thread["events"][1]["wordAuthor"], "Kit");
    assert_eq!(thread["events"][1]["action"], "reply");
    for event in thread["events"].as_array().unwrap() {
        assert_eq!(event["author"], "Sam Reeves");
        assert_eq!(event["authorId"], "sam");
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
    assert_eq!(
        db.call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(export(&mut db), clean);
}

#[test]
fn preserve_only_unique_quotes_on_moved_and_edited_paragraphs() {
    for (text, state) in [
        ("🌅\r\nNext ticket now", "check"),
        ("One ticket per ticket", "changed"),
        ("Check the fare", "changed"),
    ] {
        let (mut db, mut current) = setup();
        let data = annotations(&export(&mut db), COMMENTS, EXTENDED);
        let mut b = current["scenes"][0]["blocks"]
            .as_array_mut()
            .unwrap()
            .pop()
            .unwrap();
        b["text"] = json!(text);
        current["scenes"][1]["blocks"]
            .as_array_mut()
            .unwrap()
            .push(b);
        save(&mut db, current);
        reject(
            &mut db,
            "wordNotesImport",
            choose(&data, 1, &[7], &[]),
            "conflict",
        );
        let preview = db.call("wordNotesPreview", notes(&data, 2)).unwrap();
        assert_eq!(preview[0]["sceneId"], "exit");
        assert_eq!(preview[0]["state"], state);
        reject(
            &mut db,
            "wordNotesImport",
            choose(&data, 2, &[7], &[]),
            "invalid",
        );
        let request = choose(&data, 2, &[7], &[7]);
        if state == "check" {
            assert_eq!(preview[0]["selection"], json!([9, 15]));
            db.call("wordNotesImport", request).unwrap();
            let list = db.call("reviewList", json!({"id":"p"})).unwrap();
            assert_eq!(list["threads"][0]["anchor"]["start"], 9);
        } else {
            reject(&mut db, "wordNotesImport", request, "invalid")
        }
    }
}

#[test]
fn invalid_metadata_cannot_import_partial_threads_or_block_ordinary_wording() {
    let (mut db, _) = setup();
    let file = export(&mut db);
    for data in [
        annotations(&file, &format!("<!DOCTYPE x>{COMMENTS}"), EXTENDED),
        annotations(
            &file,
            &COMMENTS.replace("w:id=\"8\"", "w:id=\"7\""),
            EXTENDED,
        ),
        annotations(&file, COMMENTS, &EXTENDED.replace("aabbccdd", "00000002")),
        annotations(&file, COMMENTS, &EXTENDED.replace("aabbccdd", "ffffffff")),
    ] {
        assert_eq!(preview(&mut db, &data, 1)["comments"], true);
        reject(&mut db, "wordNotesPreview", notes(&data, 1), "invalid");
        reject(
            &mut db,
            "wordNotesImport",
            choose(&data, 1, &[7], &[]),
            "invalid",
        );
    }
    let hidden = annotations(
        &file,
        &COMMENTS.replace("<w:t>Yes.", "<w:rPr><w:vanish/></w:rPr><w:t>Yes."),
        EXTENDED,
    );
    let bad = returned(&annotations(&file, COMMENTS, EXTENDED), true, |xml| {
        xml.replace("<w:commentRangeEnd w:id=\"7\"/>", "")
    });
    for (data, state) in [(hidden, "unsupported"), (bad, "unlinked")] {
        let report = db.call("wordNotesPreview", notes(&data, 1)).unwrap();
        assert_eq!(report[0]["state"], state);
        reject(
            &mut db,
            "wordNotesImport",
            choose(&data, 1, &[9, 7], &[9]),
            "invalid",
        );
    }
    assert_eq!(
        db.call("reviewList", json!({"id":"p"})).unwrap()["version"],
        0
    );
}
#[test]
fn same_words_on_another_line_never_receive_an_unlinked_note() {
    let (mut db, mut current) = setup();
    let file = annotations(&export(&mut db), COMMENTS, EXTENDED);
    let broken = returned(&file, false, |xml| {
        xml.replace(
        "A bell rings.",
        r#"A bell rings.</w:t></w:r><w:del><w:r><w:commentReference w:id="7"/></w:r></w:del><w:r><w:t>"#)
    });
    assert_eq!(
        db.call("wordNotesPreview", notes(&broken, 1)).unwrap()[0]["state"],
        "unlinked"
    );
    let blocks = current["scenes"][0]["blocks"].as_array_mut().unwrap();
    blocks.pop();
    blocks[0]["text"] = json!("One ticket.");
    save(&mut db, current);
    let report = db.call("wordNotesPreview", notes(&file, 2)).unwrap();
    assert_eq!(report[0]["state"], "unlinked");
    assert_eq!(report[1]["returned"], "A bell rings.");
    reject(
        &mut db,
        "wordNotesImport",
        choose(&file, 2, &[7], &[7]),
        "invalid",
    );
}

#[test]
fn renumbered_word_marks_reuse_the_original_receipt_after_a_local_reply() {
    let (mut db, _) = setup();
    let base = export(&mut db);
    let data = annotations(&base, COMMENTS, EXTENDED);
    db.call("wordNotesImport", choose(&data, 1, &[7], &[]))
        .unwrap();
    db.call("reviewReply",json!({"id":"p","threadId":1,"body":"At the gate.","requestId":"c013f435-580a-4950-b470-1cd4384c631e","author":"Editor"})).unwrap();
    let updated = annotations(
        &base,
        &COMMENTS.replace("w:id=\"7\"", "w:id=\"43\""),
        EXTENDED,
    );
    let renumbered = returned(&updated, true, |xml| {
        xml.replace("w:id=\"7\"", "w:id=\"43\"")
    });
    assert_eq!(
        db.call("wordNotesPreview", notes(&renumbered, 1)).unwrap()[0]["threadId"],
        1
    );
    db.call("wordNotesImport", choose(&renumbered, 1, &[43], &[]))
        .unwrap();
    let list = db.call("reviewList", json!({"id":"p"})).unwrap();
    assert_eq!(list["version"], 3);
    assert_eq!(list["threads"][0]["events"][2]["body"], "At the gate.");
}
