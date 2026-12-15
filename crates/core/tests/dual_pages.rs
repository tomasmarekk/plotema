use base64::{Engine as _, engine::general_purpose::STANDARD};
use miniz_oxide::inflate::decompress_to_vec_zlib;
use plotema_core::Store;
use serde_json::{Value, json};

fn project(left: &str, right: &str) -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Counterpoint",
        "characters":[
            {"id":"a","name":"Rain","color":"#012345","description":""},
            {"id":"b","name":"Snow","color":"#123456","description":""}],
        "scenes":[{"id":"s","title":"Departure","heading":"INT. STATION","synopsis":"",
            "notes":"","status":"draft","choices":[],"blocks":[
                {"id":"left","kind":"dialogue","text":left,"speaker":"a"},
                {"id":"right","kind":"dialogue","text":right,"speaker":"b","dualWith":"left"},
                {"id":"tail","kind":"action","text":"Silence.","speaker":""}]}]})
}

fn print(project: &Value, paper: &str) -> Value {
    json!({"project":project,"paper":paper,"includeTitle":false,"showNumbers":true})
}

fn numbered(s: &str, count: usize) -> String {
    (1..=count)
        .map(|i| format!("{s} {i}."))
        .collect::<Vec<_>>()
        .join("\n")
}

fn pages(layout: &Value) -> &[Value] {
    layout["pages"].as_array().unwrap()
}

fn lines(page: &Value) -> &[Value] {
    page["lines"].as_array().unwrap()
}

fn printed<'a>(page: &'a Value, kind: &str) -> Vec<&'a Value> {
    lines(page).iter().filter(|l| l["kind"] == kind).collect()
}

fn words<'a>(page: &'a Value, kind: &str) -> Vec<&'a str> {
    printed(page, kind)
        .into_iter()
        .map(|l| l["text"].as_str().unwrap())
        .collect()
}

fn column(layout: &Value, block: usize) -> Vec<&str> {
    pages(layout)
        .iter()
        .flat_map(|p| printed(p, "dialogue"))
        .filter(|l| l["block"] == block)
        .map(|l| l["text"].as_str().unwrap())
        .collect()
}

fn x(l: &Value) -> f64 {
    l["x"].as_f64().unwrap()
}
fn y(l: &Value) -> f64 {
    l["y"].as_f64().unwrap()
}
fn end(l: &Value) -> f64 {
    x(l) + l["width"].as_f64().unwrap()
}

fn bounds(layout: &Value) {
    let width = layout["width"].as_f64().unwrap();
    let height = layout["height"].as_f64().unwrap();
    for page in pages(layout) {
        for (i, l) in lines(page).iter().enumerate() {
            if l["block"].is_null() {
                continue;
            }
            assert!(x(l) >= 108.0 && end(l) <= width - 71.99, "{l}");
            assert!(y(l) >= 81.0 && y(l) <= height - 72.0, "{l}");
            for other in &lines(page)[..i] {
                if y(l) == y(other) && !other["block"].is_null() {
                    assert!(
                        end(l) + 21.59 <= x(other) || end(other) + 21.59 <= x(l),
                        "{l} / {other}"
                    );
                }
            }
        }
    }
}

fn issue(db: &mut Store, project: &Value, latest: usize) -> Value {
    let saved = db.call("save", json!({"project":project})).unwrap();
    db.call(
        "editionCreate",
        proposal(saved["revision"].as_i64().unwrap(), latest),
    )
    .unwrap()
}

fn proposal(revision: i64, latest: usize) -> Value {
    json!({"id":"p","revision":revision,"latest":latest,"base":(latest!=0).then_some(latest),
        "paper":"letter","includeTitle":false,"showNumbers":true,
        "date":"2026-03-04","name":"Studio","color":"blue"})
}

fn stable(db: &mut Store, issue: &Value) {
    let revision = issue["summary"]["revision"].as_i64().unwrap();
    let seq = issue["summary"]["seq"].as_u64().unwrap() as usize;
    let proof = db.call("editionPlan", proposal(revision, seq)).unwrap();
    assert_eq!(proof["summary"]["changed"], 0);
    assert_eq!(proof["layout"], issue["layout"]);
    assert_eq!(
        db.call("editionRead", json!({"id":"p","seq":seq})).unwrap(),
        *issue
    );
}

#[test]
fn each_column_wraps_its_own_cue_asides_and_dialogue_and_clears_the_taller_side() {
    let mut p = project(&"水".repeat(90), &"X".repeat(102));
    p["characters"][0]["name"] = json!("The conductor of the evening train");
    let blocks = p["scenes"][0]["blocks"].as_array_mut().unwrap();
    blocks.insert(
        1,
        json!({"id":"pr","kind":"parenthetical","text":"into the telephone","speaker":""}),
    );
    blocks.insert(
        0,
        json!({"id":"pl","kind":"parenthetical","text":"keeping an eye on the clock","speaker":""}),
    );
    blocks.insert(
        2,
        json!({"id":"last","kind":"dialogue","text":"Hurry!","speaker":"a"}),
    );
    blocks[4]["dualWith"] = json!("last");
    for paper in ["a4", "letter"] {
        let layout = Store::open(":memory:")
            .unwrap()
            .call("paginate", print(&p, paper))
            .unwrap();
        bounds(&layout);
        assert_eq!(pages(&layout).len(), 1);
        let sheet = &pages(&layout)[0];
        let speakers = printed(sheet, "character");
        assert_eq!(speakers.len(), 3);
        assert_eq!(y(speakers[0]), y(speakers[2]));
        assert_eq!(speakers[0]["block"], 0);
        assert_eq!(speakers[2]["block"], 3);
        let asides = printed(sheet, "parenthetical");
        assert_eq!(asides.first().unwrap()["block"], 0);
        assert_eq!(asides.last().unwrap()["block"], 3);
        assert_eq!(column(&layout, 1).concat(), "水".repeat(90));
        assert_eq!(column(&layout, 2), ["Hurry!"]);
        assert_eq!(column(&layout, 4).concat(), "X".repeat(102));
        let tail = printed(sheet, "action")[0];
        for line in printed(sheet, "dialogue") {
            assert!(y(line) + 24.0 <= y(tail));
        }
    }
}

#[test]
fn a_pair_starts_together_and_only_the_unfinished_side_continues() {
    let mut p = project("Wait.", &numbered("R", 110));
    let blocks = p["scenes"][0]["blocks"].as_array_mut().unwrap();
    blocks.insert(
        0,
        json!({"id":"head","kind":"action","text":numbered("Start",49),"speaker":""}),
    );
    let layout = Store::open(":memory:")
        .unwrap()
        .call("paginate", print(&p, "letter"))
        .unwrap();
    bounds(&layout);
    let sheets = pages(&layout);
    assert_eq!(sheets.len(), 4);
    assert!(printed(&sheets[0], "dialogue").is_empty());
    assert_eq!(words(&sheets[1], "character"), ["RAIN", "SNOW"]);
    assert_eq!(words(&sheets[1], "more"), ["(MORE)"]);
    assert_eq!(printed(&sheets[1], "more")[0]["block"], 2);
    assert_eq!(words(&sheets[2], "character"), ["SNOW (CONT'D)"]);
    assert_eq!(words(&sheets[3], "character"), ["SNOW (CONT'D)"]);
    assert!(words(&sheets[3], "more").is_empty());
    for page in &sheets[1..] {
        for line in lines(page).iter().filter(|l| l["block"] == 2) {
            assert!(x(line) > 320.0);
        }
    }
    assert_eq!(column(&layout, 1), ["Wait."]);
    assert_eq!(column(&layout, 2).join("\n"), numbered("R", 110));
}

#[test]
fn dormant_links_print_as_ordinary_speech_and_omissions_are_private() {
    let mut db = Store::open(":memory:").unwrap();
    for field in ["break", "missing", "blank"] {
        let mut p = project("Wait.", "Go.");
        match field {
            "break" => p["scenes"][0]["blocks"][1]["pageBreakBefore"] = json!(true),
            "missing" => p["scenes"][0]["blocks"][1]["dualWith"] = json!("gone"),
            _ => p["scenes"][0]["blocks"][0]["text"] = json!(""),
        }
        let layout = db.call("paginate", print(&p, "a4")).unwrap();
        assert_eq!(pages(&layout).len(), if field == "break" { 2 } else { 1 });
        for line in pages(&layout)
            .iter()
            .flat_map(|page| printed(page, "dialogue"))
        {
            assert_eq!(x(line), 180.0);
        }
    }
    let mut p = project("Secret one.", "Secret two.");
    p["scenes"][0]["productionNumber"] = json!("7");
    p["scenes"][0]["omitted"] = json!(true);
    let layout = db.call("paginate", print(&p, "letter")).unwrap();
    assert!(!layout.to_string().contains("Secret"));
    assert_eq!(words(&pages(&layout)[0], "heading"), ["OMITTED"]);
}

#[test]
fn locked_columns_keep_their_own_boundaries_through_supplements_and_reprints() {
    for longer in 0..=1 {
        let mut db = Store::open(":memory:").unwrap();
        let mut p = project(&numbered("L", 130), &numbered("R", 130));
        let original = issue(&mut db, &p, 0);
        stable(&mut db, &original);
        let layout = &original["layout"];
        bounds(layout);
        assert_eq!(pages(layout).len(), 3);
        assert_eq!(words(&pages(layout)[0], "more"), ["(MORE)", "(MORE)"]);
        assert_eq!(
            words(&pages(layout)[1], "character"),
            ["RAIN (CONT'D)", "SNOW (CONT'D)"]
        );
        let frozen = db.call("editionPdf", json!({"id":"p","seq":1})).unwrap();
        p["revision"] = json!(1);
        let old = p["scenes"][0]["blocks"][longer]["text"].as_str().unwrap();
        p["scenes"][0]["blocks"][longer]["text"] =
            json!(format!("{}\n{old}", numbered("Intro", 12)));
        let revised = issue(&mut db, &p, 1);
        let next = &revised["layout"];
        bounds(next);
        assert_eq!(
            pages(next)
                .iter()
                .map(|p| p["label"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["1", "1A", "2", "3"]
        );
        assert_eq!(revised["changes"][1]["kind"], "inserted");
        assert_eq!(revised["changes"][2]["kind"], "unchanged");
        assert_eq!(revised["changes"][3]["kind"], "unchanged");
        assert!(
            printed(&pages(next)[1], "dialogue")
                .iter()
                .all(|l| l["block"] == longer)
        );
        for side in 0..=1 {
            assert_eq!(
                column(next, side).join("\n"),
                p["scenes"][0]["blocks"][side]["text"]
            );
        }
        stable(&mut db, &revised);
        assert_eq!(
            db.call("editionPdf", json!({"id":"p","seq":1})).unwrap(),
            frozen
        );
    }
}

#[test]
fn page_pdf_draws_two_searchable_runs_on_the_same_baseline_at_the_proof_coordinates() {
    let mut db = Store::open(":memory:").unwrap();
    let p = project("Wait.", "Go.");
    let layout = db.call("paginate", print(&p, "letter")).unwrap();
    let exported = db.call("screenplayPdf", print(&p, "letter")).unwrap();
    let issued = issue(&mut db, &p, 0);
    let edition = db
        .call("editionPdf", json!({"id":"p","seq":1,"pages":[1]}))
        .unwrap();
    let speech = printed(&pages(&layout)[0], "dialogue");
    assert_eq!(y(speech[0]), y(speech[1]));
    assert_eq!(printed(&pages(&issued["layout"])[0], "dialogue"), speech);
    for body in [exported, edition] {
        let data = STANDARD.decode(body.as_str().unwrap()).unwrap();
        let marker = b"\nstream\n";
        let index = data
            .windows(marker.len())
            .position(|v| v == marker)
            .unwrap()
            + marker.len();
        let commands = String::from_utf8(decompress_to_vec_zlib(&data[index..]).unwrap()).unwrap();
        for row in &speech {
            assert!(commands.contains(&format!(" {:.2} {:.2} Td <", x(row), 792.0 - y(row))));
        }
    }
}

#[test]
fn pairing_and_unpairing_rewrap_old_multi_page_rows_without_losing_words() {
    let mut db = Store::open(":memory:").unwrap();
    let left = "LEFT ".repeat(880);
    let right = "RIGHT ".repeat(540);
    let mut p = project(&left, &right);
    p["scenes"][0]["blocks"][1]
        .as_object_mut()
        .unwrap()
        .remove("dualWith");
    let first = issue(&mut db, &p, 0);
    stable(&mut db, &first);
    for (revision, paired) in [(1, true), (2, false), (3, true)] {
        p["revision"] = json!(revision);
        let block = &mut p["scenes"][0]["blocks"][1];
        if paired {
            block["dualWith"] = json!("left");
        } else {
            block.as_object_mut().unwrap().remove("dualWith");
        }
        let next = issue(&mut db, &p, revision);
        let layout = &next["layout"];
        bounds(layout);
        for (index, source) in [&left, &right].into_iter().enumerate() {
            assert_eq!(column(layout, index).join(" "), source.trim());
        }
        if paired {
            let first = pages(layout)
                .iter()
                .find(|p| !printed(p, "dialogue").is_empty())
                .unwrap();
            let cues = printed(first, "character");
            assert_eq!(cues.len(), 2);
            assert_eq!(y(cues[0]), y(cues[1]));
        }
        stable(&mut db, &next);
    }
}

#[test]
fn asymmetric_columns_and_long_asides_survive_repeated_prints_on_boundaries() {
    for (left, right) in [
        (1, 1),
        (3, 50),
        (49, 51),
        (50, 49),
        (54, 53),
        (51, 120),
        (145, 55),
        (150, 149),
    ] {
        let mut db = Store::open(":memory:").unwrap();
        let mut p = project(&numbered("L", left), &numbered("R", right));
        let blocks = p["scenes"][0]["blocks"].as_array_mut().unwrap();
        blocks.insert(
            1,
            json!({"id":"aside","kind":"parenthetical","text":"hushed ".repeat(10),"speaker":""}),
        );
        blocks.insert(
            0,
            json!({"id":"before","kind":"action","text":"Pause.","speaker":""}),
        );
        blocks[1]["pageBreakBefore"] = json!(true);
        let issued = issue(&mut db, &p, 0);
        let layout = &issued["layout"];
        bounds(layout);
        assert!(printed(&pages(layout)[0], "character").is_empty());
        let cues = printed(&pages(layout)[1], "character");
        assert_eq!(cues.len(), 2);
        assert_eq!(y(cues[0]), y(cues[1]));
        assert_eq!(column(layout, 1).join("\n"), numbered("L", left));
        assert_eq!(column(layout, 3).join("\n"), numbered("R", right));
        stable(&mut db, &issued);
    }
}

#[test]
fn both_revised_columns_share_one_margin_mark_per_baseline() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("First left.", "First right.");
    issue(&mut db, &p, 0);
    p["revision"] = json!(1);
    p["scenes"][0]["blocks"][0]["text"] = json!("Next left.");
    p["scenes"][0]["blocks"][1]["text"] = json!("Next right.");
    let revised = issue(&mut db, &p, 1);
    let page = &pages(&revised["layout"])[0];
    assert_eq!(revised["changes"][0]["marks"], 1);
    assert_eq!(words(page, "mark"), ["*"]);
    assert_eq!(y(printed(page, "mark")[0]), y(printed(page, "dialogue")[0]));
    stable(&mut db, &revised);
}
