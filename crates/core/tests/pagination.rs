use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};
use unicode_width::UnicodeWidthStr;

fn block(id: &str, kind: &str, text: &str) -> Value {
    json!({
        "id":id,"kind":kind,"text":text,
        "speaker":if kind=="dialogue" { "ari" } else { "" }
    })
}

fn scene(id: &str, blocks: Vec<Value>) -> Value {
    json!({
        "id":id, "title":"Production only", "heading":"Ext. Pier - Morning",
        "status":"draft", "synopsis":"Private summary", "notes":"Private notes",
        "blocks": blocks, "choices":[]
    })
}

fn request(scenes: Vec<Value>) -> Value {
    json!({"paper":"letter","includeTitle":false,"showNumbers":false,
       "project":{
           "id":"p","title":"The Grey Sea","revision":0,"updatedAt":0,
           "characters":[
               {"id":"ari","name":"Ari","color":"#000000","description":"Private"},
               {"id":"bea","name":"Bea","color":"#998855","description":"Private"}
           ],
           "scenes":scenes
       }
    })
}

fn layout(args: Value) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call("paginate", args)
        .unwrap()
}

fn lines(page: &Value) -> &[Value] {
    page["lines"].as_array().unwrap()
}

fn pages(script: &Value) -> &[Value] {
    script["pages"].as_array().unwrap()
}

fn text<'a>(page: &'a Value, kind: &str) -> Vec<&'a str> {
    lines(page)
        .iter()
        .filter(|l| l["kind"] == kind)
        .map(|l| l["text"].as_str().unwrap())
        .collect()
}

fn paragraph(n: usize) -> String {
    (1..=n)
        .map(|i| format!("Line {i}."))
        .collect::<Vec<_>>()
        .join("\n")
}

#[test]
fn title_is_opt_in_and_body_geometry_is_stable() {
    let mut args = request(vec![scene(
        "jetty",
        vec![
            block("a", "action", "Rain.\r\nWind."),
            block("p", "parenthetical", "whispering"),
            block("b", "dialogue", "We missed the tide."),
            block("c", "dialogue", "Wait here."),
            block("d", "transition", "cut to:"),
        ],
    )]);
    args["project"]["titlePage"] = json!({
        "credit":"Written by","authors":"A. Writer\nB. Writer",
        "source":"From a story","contact":"Author contact","draftDate":"June","notes":"Table read"
    });
    let body = layout(args.clone());
    assert_eq!(body["width"], 612.0);
    assert_eq!(body["height"], 792.0);
    assert_eq!(pages(&body).len(), 1);
    assert!(!body.to_string().contains("Author contact"));
    args["includeTitle"] = json!(true);
    let with_title = layout(args.clone());
    assert_eq!(layout(args), with_title);
    let sheets = pages(&with_title);
    assert_eq!(sheets.len(), 2);
    assert_eq!(sheets[0]["number"], 0);
    assert_eq!(text(&sheets[0], "title"), ["THE GREY SEA"]);
    assert_eq!(text(&sheets[0], "authors"), ["A. Writer", "B. Writer"]);
    assert_eq!(text(&sheets[0], "credit"), ["Written by"]);
    assert_eq!(text(&sheets[0], "source"), ["From a story"]);
    assert_eq!(text(&sheets[0], "draftDate"), ["June"]);
    assert_eq!(text(&sheets[0], "notes"), ["Table read"]);
    assert_eq!(text(&sheets[0], "contact"), ["Author contact"]);
    assert!(
        lines(&sheets[0])
            .iter()
            .all(|l| l["scene"].is_null() && l["block"].is_null())
    );
    assert_eq!(sheets[1], pages(&body)[0]);
    assert_eq!(sheets[1]["number"], 1);
    assert!(text(&sheets[1], "folio").is_empty());
    let rows = lines(&sheets[1]);
    let expected = [
        ("heading", "EXT. PIER - MORNING", 108., 81., None),
        ("action", "Rain.", 108., 105., Some(0)),
        ("action", "Wind.", 108., 117., Some(0)),
        ("character", "ARI", 266.4, 141., Some(1)),
        ("parenthetical", "(whispering)", 223.2, 153., Some(1)),
        ("dialogue", "We missed the tide.", 180., 165., Some(2)),
        ("dialogue", "Wait here.", 180., 177., Some(3)),
        ("transition", "CUT TO:", 489.6, 201., Some(4)),
    ];
    assert_eq!(rows.len(), expected.len());
    for (row, (kind, value, x, y, block)) in rows.iter().zip(expected) {
        assert_eq!(row["kind"], kind);
        assert_eq!(row["text"], value);
        assert_eq!(row["x"], x);
        assert_eq!(row["y"], y);
        assert_eq!(row["scene"], 0);
        assert_eq!(row["block"], json!(block));
    }
}

#[test]
fn omissions_and_internal_story_metadata_never_leak() {
    let mut kept = scene("retained", vec![block("b", "dialogue", "Keep this line.")]);
    kept["blocks"][0]["meta"] = json!({"direction":"Private direction","assignee":"Private person","tags":"Private tag","translations":{"de":{"text":"Private target","status":"draft"}}});
    kept["choices"] =
        json!([{"id":"branch","target":"cut","label":"Private branch","effect":"","condition":""}]);
    let mut removed = scene("cut", vec![block("a", "action", "Private text")]);
    removed["heading"] = json!("Private heading");
    removed["productionNumber"] = json!("12B");
    removed["omitted"] = json!(true);
    let mut args = request(vec![kept, removed]);
    args["firstSceneNumber"] = json!(100);
    args["showNumbers"] = json!(true);
    let proof = layout(args.clone());
    assert!(!proof.to_string().to_lowercase().contains("private"));
    assert!(!proof.to_string().contains("Production only"));
    let first = &pages(&proof)[0];
    assert_eq!(text(first, "number"), ["12B", "12B"]);
    assert_eq!(text(first, "heading"), ["EXT. PIER - MORNING", "OMITTED"]);
    assert!(
        lines(first)
            .iter()
            .filter(|l| l["scene"] == 1)
            .all(|l| l["block"].is_null())
    );
    args["showNumbers"] = json!(false);
    let unnumbered = layout(args);
    assert!(text(&pages(&unnumbered)[0], "number").is_empty());
    assert!(!unnumbered.to_string().contains("12B"));
}

#[test]
fn numbered_drafts_and_long_locked_numbers_do_not_collide_with_headings() {
    let mut first = scene("s1", vec![]);
    first["heading"] = json!("INT. WINDOWLESS CONTROL ROOM - THE NEXT MORNING #42#");
    let mut args = request(vec![first, scene("s2", vec![])]);
    args["paper"] = json!("a4");
    args["showNumbers"] = json!(true);
    args["firstSceneNumber"] = json!(9);
    let automatic = layout(args.clone());
    assert_eq!(automatic["width"], 595.28);
    assert_eq!(automatic["height"], 841.89);
    assert_eq!(
        text(&pages(&automatic)[0], "number"),
        ["09", "09", "10", "10"]
    );
    assert!(!automatic.to_string().contains("#42#"));
    args["project"]["scenes"][0]["productionNumber"] = json!("A00000000000002B");
    let locked = layout(args);
    let first = &pages(&locked)[0];
    assert_eq!(text(first, "number"), ["A00000000000002B"; 2]);
    let mut extents: Vec<_> = lines(first)
        .iter()
        .filter(|l| l["y"] == 81.0)
        .map(|l| {
            let x = l["x"].as_f64().unwrap();
            (x, x + l["text"].as_str().unwrap().width() as f64 * 7.2)
        })
        .collect();
    extents.sort_by(|a, b| a.0.total_cmp(&b.0));
    assert_eq!(extents.len(), 3);
    assert!(extents[0].0 >= 36.0 && extents[2].1 <= 559.281);
    assert!(extents.windows(2).all(|w| w[0].1 + 7.2 <= w[1].0));
}

#[test]
fn page_breaks_preserve_the_heading_and_all_cues_without_blank_pages() {
    let mut second = scene(
        "s2",
        vec![
            block("b", "parenthetical", "(turning)"),
            block("c", "dialogue", "Stay."),
            block("d", "dialogue", "I am listening."),
        ],
    );
    second["blocks"][2]["speaker"] = json!("bea");
    let mut args = request(vec![
        scene("s1", vec![block("a", "action", &paragraph(47))]),
        second,
    ]);
    let automatic = layout(args.clone());
    assert_eq!(pages(&automatic).len(), 2);
    assert_eq!(text(&pages(&automatic)[0], "heading").len(), 1);
    let second = &pages(&automatic)[1];
    let rows = lines(second);
    assert_eq!(rows[0]["kind"], "folio");
    assert_eq!(rows[0]["text"], "2.");
    assert_eq!(rows[0]["y"], 36.0);
    assert!(rows[0]["scene"].is_null());
    assert_eq!(rows[1]["kind"], "heading");
    assert_eq!(rows[1]["scene"], 1);
    assert_eq!(text(second, "character"), ["ARI", "BEA"]);
    assert_eq!(text(second, "parenthetical"), ["(turning)"]);
    args["project"]["scenes"][0]["blocks"][0]["text"] = json!("One short action.");
    args["project"]["scenes"][0]["pageBreakBefore"] = json!(true);
    args["project"]["scenes"][1]["pageBreakBefore"] = json!(true);
    args["project"]["scenes"][1]["blocks"][0]["pageBreakBefore"] = json!(true);
    let manual = layout(args);
    assert_eq!(pages(&manual).len(), 2);
    assert_eq!(&pages(&manual)[1], second);
}

#[test]
fn manual_break_within_speech_pulls_the_direction_onto_the_new_page() {
    let mut s = scene(
        "s",
        vec![
            block("a", "dialogue", "Are you there?"),
            block("b", "parenthetical", "into the receiver"),
            block("c", "dialogue", "Hello?"),
        ],
    );
    s["blocks"][2]["pageBreakBefore"] = json!(true);
    let script = layout(request(vec![s]));
    let sheets = pages(&script);
    assert_eq!(sheets.len(), 2);
    assert_eq!(text(&sheets[0], "more"), ["(MORE)"]);
    assert!(text(&sheets[0], "parenthetical").is_empty());
    assert_eq!(text(&sheets[1], "character"), ["ARI (CONT'D)"]);
    assert_eq!(text(&sheets[1], "parenthetical"), ["(into the receiver)"]);
    assert_eq!(text(&sheets[1], "dialogue"), ["Hello?"]);
    assert!(text(&sheets[1], "more").is_empty());
}

#[test]
fn continued_speech_preserves_every_row_and_never_orphans_one_at_a_page_edge() {
    for count in [49, 50, 51, 52, 53, 54, 55, 100, 103, 104, 105, 159] {
        let project = request(vec![scene(
            "s",
            vec![block("a", "dialogue", &paragraph(count))],
        )]);
        let proof = layout(project);
        let mut spoken = Vec::new();
        for (i, page) in pages(&proof).iter().enumerate() {
            assert_eq!(page["number"], i + 1);
            let cues = text(page, "character");
            assert_eq!(cues, [if i == 0 { "ARI" } else { "ARI (CONT'D)" }]);
            let rows = text(page, "dialogue");
            assert!(rows.len() >= 2, "{count} rows");
            spoken.extend(rows);
            if i + 1 < pages(&proof).len() {
                assert_eq!(lines(page).last().unwrap()["kind"], "more");
            } else {
                assert!(text(page, "more").is_empty());
            }
            assert!(
                lines(page)
                    .iter()
                    .all(|l| l["y"].as_f64().unwrap() <= 717.0)
            );
        }
        assert_eq!(spoken.join("\n"), paragraph(count));
    }
}

#[test]
fn letter_and_a4_reflow_action_without_speech_markers_or_one_line_fragments() {
    let mut args = request(vec![scene("s", vec![block("a", "action", &paragraph(53))])]);
    let us = layout(args.clone());
    let sheets = pages(&us);
    assert_eq!(sheets.len(), 2);
    assert_eq!(text(&sheets[0], "action").len(), 51);
    assert_eq!(text(&sheets[1], "action").len(), 2);
    assert!(text(&sheets[0], "more").is_empty());
    args["paper"] = json!("a4");
    let eu = layout(args);
    assert_eq!(pages(&eu).len(), 1);
    assert_eq!(text(&pages(&eu)[0], "action").len(), 53);
}

#[test]
fn rendered_width_uses_the_same_cell_advance_as_wrapping() {
    let s = scene(
        "pier",
        vec![block(
            "a",
            "action",
            &format!("{}\nA👨‍👩‍👧‍👦e\u{301}", "港".repeat(31)),
        )],
    );
    let proof = layout(request(vec![s]));
    let rows = lines(&pages(&proof)[0]);
    assert_eq!(rows[1]["text"], "港".repeat(30));
    assert_eq!(rows[1]["width"], 432.0);
    assert_eq!(rows[2]["text"], "港");
    assert_eq!(rows[2]["width"], 14.4);
    assert_eq!(rows[3]["text"], "A👨‍👩‍👧‍👦é");
    assert_eq!(rows[3]["width"], 28.8);
}

#[test]
fn canonical_composition_is_limited_to_the_printed_copy() {
    let mut args = request(vec![scene(
        "s",
        vec![block("b", "action", "Cafe\u{301} A\u{30a}ngstro\u{308}m.")],
    )]);
    let mut db = Store::open(":memory:").unwrap();
    args["project"] = db.call("save", json!({"project":args["project"]})).unwrap();
    let proof = db.call("paginate", args.clone()).unwrap();
    assert_eq!(text(&pages(&proof)[0], "action"), ["Café Ångström."]);
    assert!(!proof.to_string().contains("bookmark"));
    let pdf = db.call("screenplayPdf", args.clone()).unwrap();
    let mut composed = args.clone();
    composed["project"]["scenes"][0]["blocks"][0]["text"] = json!("Café Ångström.");
    assert_eq!(db.call("screenplayPdf", composed).unwrap(), pdf);
    let stored = db.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(stored, args["project"]);
    assert_eq!(
        stored["scenes"][0]["blocks"][0]["text"],
        "Cafe\u{301} A\u{30a}ngstro\u{308}m."
    );
}

#[test]
fn invalid_options_and_overflowing_title_or_page_count_fail_closed() {
    let mut db = Store::open(":memory:").unwrap();
    let base = request(vec![scene("s", vec![])]);
    for (key, value) in [
        ("paper", json!("legal")),
        ("firstSceneNumber", json!(0)),
        ("firstSceneNumber", json!(10001)),
        ("extra", json!("raw HTML")),
    ] {
        let mut args = base.clone();
        args[key] = value;
        assert_eq!(db.call("paginate", args).unwrap_err().code(), "invalid");
    }
    let mut large = base.clone();
    large["includeTitle"] = json!(true);
    large["project"]["titlePage"] = json!({"notes":"X\n".repeat(90)});
    assert_eq!(db.call("paginate", large).unwrap_err().code(), "invalid");
    let forced: Vec<_> = (0..2001)
        .map(|i| {
            let mut s = scene(&format!("s{i}"), vec![]);
            s["pageBreakBefore"] = json!(true);
            s
        })
        .collect();
    assert_eq!(
        db.call("paginate", request(forced)).unwrap_err().code(),
        "invalid"
    );
}

#[test]
fn both_print_commands_require_editor_rights_on_the_specific_active_project() {
    let mut db = Store::open(":memory:").unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Author", Role::Editor),
        ("Other", Role::Editor),
        ("Guest", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    db.enable_project_access().unwrap();
    let unsaved = request(vec![scene("s", vec![])]);
    let mut args = unsaved.clone();
    for command in ["paginate", "screenplayPdf"] {
        assert_eq!(
            db.managed_call(&accounts[1], &accounts, command, unsaved.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    args["project"] = db
        .managed_call(
            &accounts[1],
            &accounts,
            "save",
            json!({"project":args["project"]}),
        )
        .unwrap();
    assert_eq!(
        db.managed_call(&accounts[1], &accounts, "paginate", args.clone())
            .unwrap(),
        layout(args.clone())
    );
    let mut forged = args.clone();
    forged["id"] = json!("p");
    forged["project"]["id"] = json!("hidden");
    for command in ["paginate", "screenplayPdf"] {
        for actor in &accounts[2..] {
            assert_eq!(
                db.managed_call(actor, &accounts, command, args.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        assert_eq!(
            db.managed_call(&accounts[1], &accounts, command, forged.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.managed_call(
        &accounts[1],
        &accounts,
        "archive",
        json!({"id":"p","revision":args["project"]["revision"]}),
    )
    .unwrap();
    for command in ["paginate", "screenplayPdf"] {
        assert_eq!(
            db.managed_call(&accounts[1], &accounts, command, args.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}
