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
    let commands = [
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
