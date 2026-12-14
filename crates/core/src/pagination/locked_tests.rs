use super::*;
use serde_json::{Value, json};
use std::collections::HashSet;

fn block(id: &str, kind: &str, text: &str) -> Value {
    json!({"id":id,"kind":kind,"text":text,"speaker":if kind=="dialogue" { "ari" } else { "" }})
}

fn scene(id: &str, blocks: Vec<Value>) -> Value {
    json!({"id":id,"title":id,"heading":format!("INT. {id} - DAY"),
           "status":"draft","synopsis":"","notes":"","pageBreakBefore":true,
           "blocks":blocks,"choices":[]})
}

fn project(scenes: Vec<Value>) -> Project {
    serde_json::from_value(json!({
        "id":"p","title":"The Grey Sea","revision":1,"updatedAt":0,
        "titlePage":{"authors":"A. Writer","contact":"Not for circulation"},
        "characters":[{"id":"ari","name":"Ari","color":"#000000","description":""}],
        "scenes":scenes
    }))
    .unwrap()
}

fn rows(start: usize, count: usize) -> String {
    (start..start + count)
        .map(|i| format!("Line {i}."))
        .collect::<Vec<_>>()
        .join("\n")
}

fn issue(script: &Project, base: Option<(&Project, &Layout)>) -> Layout {
    let layout = locked(script, "letter", false, true, base).unwrap();
    let mut seen = HashSet::new();
    for (i, page) in layout.pages.iter().enumerate() {
        let label = page.label.as_ref().unwrap();
        assert_eq!(page.number, i + 1);
        assert!(seen.insert(label));
        let folio = lines(page, "folio");
        if i == 0 {
            assert!(folio.is_empty());
        } else {
            assert_eq!(folio, [format!("{label}.")]);
        }
        for line in &page.lines {
            assert!(line.y >= 36.0 && line.y <= layout.height - BOTTOM);
            assert!(
                line.x >= 36.0 && line.x + line.width.unwrap_or_default() <= layout.width - 35.99
            );
        }
    }
    layout
}

fn labels(layout: &Layout) -> Vec<&str> {
    layout
        .pages
        .iter()
        .map(|p| p.label.as_deref().unwrap())
        .collect()
}

fn lines<'a>(page: &'a Page, kind: &str) -> Vec<&'a str> {
    page.lines
        .iter()
        .filter(|l| l.kind == kind)
        .map(|l| l.text.as_str())
        .collect()
}

fn body<'a>(layout: &'a Layout, kind: &str) -> Vec<&'a str> {
    layout.pages.iter().flat_map(|p| lines(p, kind)).collect()
}

fn stable(script: &Project, proof: &Layout) {
    let stored = serde_json::to_value(proof).unwrap();
    let mut frozen: Layout = serde_json::from_value(stored.clone()).unwrap();
    for page in &mut frozen.pages {
        for kind in ["revision", "mark"] {
            page.lines
                .push(Line::new(kind, "Earlier issue".to_owned(), 45., 36.));
        }
    }
    let fresh = issue(script, Some((script, &frozen)));
    assert_eq!(serde_json::to_value(fresh).unwrap(), stored);
}

#[test]
fn title_is_unnumbered_and_contact_never_enters_a_frozen_copy() {
    let script = project(vec![scene("jetty", vec![]), scene("boat", vec![])]);
    let first = locked(&script, "a4", true, false, None).unwrap();
    assert_eq!(labels(&first), ["Title", "1", "2"]);
    assert_eq!(first.pages[0].number, 0);
    assert_eq!(body(&first, "authors"), ["A. Writer"]);
    assert!(body(&first, "contact").is_empty());
    assert!(body(&first, "number").is_empty());
    let json = serde_json::to_string(&first).unwrap();
    assert!(!json.contains("Not for circulation"));
    assert!(!json.contains("bookmark"));
    let stored: Layout = serde_json::from_str(&json).unwrap();
    let reprint = locked(&script, "a4", true, false, Some((&script, &stored))).unwrap();
    assert_eq!(serde_json::to_string(&reprint).unwrap(), json);
    assert!(locked(&script, "letter", true, false, Some((&script, &stored))).is_err());
    assert!(locked(&script, "unknown", true, false, None).is_err());
}

#[test]
fn automatic_scene_labels_stay_with_existing_scenes_across_issues() {
    let script = |ids: &[&str]| project(ids.iter().map(|s| scene(s, vec![])).collect());
    let numbers = |layout: &Layout| {
        body(layout, "number")
            .iter()
            .step_by(2)
            .map(|&s| s.to_owned())
            .collect::<Vec<_>>()
    };
    let original = script(&["a", "b", "c"]);
    let first = issue(&original, None);
    assert_eq!(numbers(&first), ["01", "02", "03"]);
    let added = script(&["intro", "a", "aa", "ab", "b", "c"]);
    let second = issue(&added, Some((&original, &first)));
    assert_eq!(numbers(&second), ["00A", "01", "01A", "01B", "02", "03"]);
    assert!(added.scenes.iter().all(|s| s.production_number.is_none()));
    let moved = script(&["a", "between", "aa", "c", "intro"]);
    let third = issue(&moved, Some((&added, &second)));
    assert_eq!(numbers(&third), ["01", "01C", "01A", "03", "00A"]);
    stable(&moved, &third);
    let new = script(&["new", "end"]);
    let next = issue(&new, Some((&original, &first)));
    assert_eq!(numbers(&next), ["04", "05"]);
}

#[test]
fn explicit_numbers_override_automatic_labels_and_prior_blanks_remain_blank() {
    let script = || {
        project(vec![
            scene("a", vec![]),
            scene("b", vec![]),
            scene("c", vec![]),
        ])
    };
    let original = script();
    let first = issue(&original, None);
    let mut numbered = script();
    numbered.scenes[0].production_number = Some("EXTREMELY-LONG01".into());
    numbered.scenes[2].production_number = Some("c2".into());
    let second = issue(&numbered, Some((&original, &first)));
    assert_eq!(
        body(&second, "number"),
        ["EXTREMELY-LONG01", "EXTREMELY-LONG01", "c2", "c2"]
    );
    let current = project(vec![
        scene("a", vec![]),
        scene("x", vec![]),
        scene("b", vec![]),
        scene("c", vec![]),
    ]);
    let third = issue(&current, Some((&numbered, &second)));
    assert_eq!(lines(&third.pages[1], "number"), ["EXTREMELY-LONG0A"; 2]);
    assert!(lines(&third.pages[2], "number").is_empty());
    assert_eq!(lines(&third.pages[3], "number"), ["c2"; 2]);
    stable(&current, &third);
}

#[test]
fn additional_sheets_get_letters_without_displacing_issued_supplements() {
    let script = |ids: &[&str]| project(ids.iter().map(|s| scene(s, vec![])).collect());
    let first = script(&["a", "b"]);
    let one = issue(&first, None);
    let insert = script(&["a", "c", "d", "b"]);
    let two = issue(&insert, Some((&first, &one)));
    assert_eq!(labels(&two), ["1", "1A", "1B", "2"]);
    let again = script(&["a", "e", "c", "d", "b"]);
    let three = issue(&again, Some((&insert, &two)));
    assert_eq!(labels(&three), ["1", "1AA", "1A", "1B", "2"]);
    assert_eq!(lines(&three.pages[2], "heading"), ["INT. C - DAY"]);
    assert_eq!(lines(&three.pages[4], "heading"), ["INT. B - DAY"]);
    stable(&again, &three);
    let back = issue(&first, Some((&again, &three)));
    assert_eq!(labels(&back), labels(&three));
    assert_eq!(body(&back, "omitted"), ["PAGE OMITTED"; 3]);
    stable(&first, &back);
}

#[test]
fn supplemental_labels_continue_after_z_and_never_repeat() {
    let first = project(vec![scene("start", vec![]), scene("last", vec![])]);
    let issued = issue(&first, None);
    let mut scenes = vec![scene("start", vec![])];
    scenes.extend((0..29).map(|i| scene(&format!("extra{i}"), vec![])));
    scenes.push(scene("last", vec![]));
    let new = project(scenes);
    let next = issue(&new, Some((&first, &issued)));
    assert_eq!(&labels(&next)[26..], ["1Z", "1AA", "1AB", "1AC", "2"]);
    stable(&new, &next);
}

#[test]
fn vacated_first_middle_and_last_sheets_survive_import_and_reissue() {
    let first = project(["a", "b", "c", "d", "e"].map(|s| scene(s, vec![])).into());
    let mut issued = issue(&first, None);
    let mut current = project(vec![scene("b", vec![]), scene("d", vec![])]);
    for s in &mut current.scenes {
        s.page_break_before = false;
    }
    // A prior issue may contain a blank sheet with only furniture or no rows.
    issued.pages[2].lines.clear();
    let next = issue(&current, Some((&first, &issued)));
    assert_eq!(labels(&next), ["1", "2", "3", "4", "5"]);
    for i in [0, 2, 4] {
        assert_eq!(lines(&next.pages[i], "omitted"), ["PAGE OMITTED"]);
        assert!(
            next.pages[i]
                .lines
                .iter()
                .all(|l| l.scene.is_none() && l.block.is_none())
        );
    }
    assert_eq!(lines(&next.pages[1], "heading"), ["INT. B - DAY"]);
    assert_eq!(lines(&next.pages[3], "heading"), ["INT. D - DAY"]);
    stable(&current, &next);
}

#[test]
fn shortening_action_preserves_the_next_sheet_even_after_a_mid_paragraph_break() {
    let script = |count| {
        project(vec![scene(
            "sea",
            vec![
                block("a", "action", &rows(1, count)),
                block("b", "action", &rows(1000, 123)),
            ],
        )])
    };
    let first = script(39);
    let old = issue(&first, None);
    let short = script(1);
    let next = issue(&short, Some((&first, &old)));
    assert_eq!(labels(&old), ["1", "2", "3", "4"]);
    for (a, b) in old.pages[1..].iter().zip(&next.pages[1..]) {
        assert_eq!(lines(a, "action"), lines(b, "action"));
    }
    assert_eq!(
        body(&next, "action").join("\n"),
        format!("Line 1.\n{}", rows(1000, 123))
    );
    stable(&short, &next);
}

#[test]
fn reflow_around_inserted_and_deleted_spoken_rows_keeps_the_unchanged_tail() {
    let script = |value: &str| project(vec![scene("sea", vec![block("b", "dialogue", value)])]);
    let first = script(&rows(0, 120));
    let old = issue(&first, None);
    assert_eq!(labels(&old), ["1", "2", "3"]);
    for (value, expected) in [
        (
            format!("{}\n{}\n{}", rows(0, 15), rows(1000, 35), rows(15, 105)),
            vec!["1", "1A", "2", "3"],
        ),
        (
            format!("{}\n{}", rows(0, 15), rows(45, 75)),
            vec!["1", "2", "3"],
        ),
        (
            format!("{}\n{}", rows(0, 15), rows(102, 18)),
            vec!["1", "2", "3"],
        ),
        (rows(400, 150), vec!["1", "2", "3"]),
    ] {
        let current = script(&value);
        let next = issue(&current, Some((&first, &old)));
        assert_eq!(labels(&next), expected);
        assert_eq!(body(&next, "dialogue").join("\n"), value);
        let speaking: Vec<_> = next
            .pages
            .iter()
            .filter(|p| !lines(p, "dialogue").is_empty())
            .collect();
        for (i, page) in speaking.iter().enumerate() {
            assert_eq!(
                lines(page, "character"),
                [if i == 0 { "ARI" } else { "ARI (CONT'D)" }]
            );
            assert_eq!(
                lines(page, "more").len(),
                usize::from(i + 1 < speaking.len())
            );
        }
        if value.ends_with("Line 119.") {
            assert_eq!(
                lines(next.pages.last().unwrap(), "dialogue"),
                lines(&old.pages[2], "dialogue")
            );
        }
        stable(&current, &next);
    }
}

#[test]
fn frozen_breaks_keep_character_parenthetical_and_spoken_text_together() {
    let script = |force| {
        let mut dialogue = block("b", "dialogue", "Try again.");
        dialogue["pageBreakBefore"] = json!(force);
        project(vec![scene(
            "sea",
            vec![
                block("a", "dialogue", "Tell me."),
                block("direction", "parenthetical", "into the receiver"),
                dialogue,
            ],
        )])
    };
    let first = script(true);
    let old = issue(&first, None);
    let current = script(false);
    let next = issue(&current, Some((&first, &old)));
    assert_eq!(lines(&next.pages[0], "more"), ["(MORE)"]);
    assert_eq!(lines(&next.pages[1], "character"), ["ARI (CONT'D)"]);
    assert_eq!(
        lines(&next.pages[1], "parenthetical"),
        ["(into the receiver)"]
    );
    assert_eq!(lines(&next.pages[1], "dialogue"), ["Try again."]);
    stable(&current, &next);
}

#[test]
fn cross_scene_moves_follow_current_reading_order_exactly_once() {
    let action = |id: &str| block(id, "action", id);
    let first = project(vec![
        scene("a", vec![action("one"), action("two")]),
        scene("b", vec![action("three")]),
        scene("c", vec![action("four"), action("five")]),
    ]);
    let old = issue(&first, None);
    let moved = project(vec![
        scene("c", vec![action("two"), action("four")]),
        scene("a", vec![action("five"), action("one")]),
        scene("d", vec![action("new")]),
    ]);
    let next = issue(&moved, Some((&first, &old)));
    assert_eq!(body(&next, "action"), ["two", "four", "five", "one", "new"]);
    assert_eq!(
        body(&next, "heading"),
        ["INT. C - DAY", "INT. A - DAY", "INT. D - DAY"]
    );
    for line in next
        .pages
        .iter()
        .flat_map(|p| &p.lines)
        .filter(|l| l.kind == "action")
    {
        assert_eq!(
            moved.scenes[line.scene.unwrap()].blocks[line.block.unwrap()].id,
            line.text
        );
    }
    stable(&moved, &next);
}

#[test]
fn isolated_parentheticals_retain_their_own_boundaries_without_a_speaker() {
    let script = project(vec![scene(
        "sea",
        vec![
            block("first", "parenthetical", &rows(1, 52)),
            block("second", "parenthetical", &rows(53, 8)),
        ],
    )]);
    let layout = issue(&script, None);
    assert_eq!(labels(&layout), ["1", "2"]);
    assert!(body(&layout, "character").is_empty());
    assert_eq!(lines(&layout.pages[1], "parenthetical")[0], "(Line 53.");
    stable(&script, &layout);
}

#[test]
fn mixed_speech_blank_lines_and_automatic_breaks_remain_stable() {
    let mut scenes = Vec::new();
    for i in 0..31 {
        let mut s = scene(
            &format!("s{i}"),
            vec![
                block(&format!("a{i}"), "action", &rows(i * 20, i + 1)),
                block(&format!("d{i}"), "dialogue", "We have company."),
                block(&format!("p{i}"), "parenthetical", "into the receiver"),
                block(
                    &format!("x{i}"),
                    "dialogue",
                    &format!("{}\n\n{}", rows(1, i + 5), rows(302, 17)),
                ),
                block(&format!("f{i}"), "transition", "Fade out."),
            ],
        );
        s["pageBreakBefore"] = json!(false);
        scenes.push(s);
    }
    let script = project(scenes);
    let layout = issue(&script, None);
    assert!(layout.pages.len() > 20);
    stable(&script, &layout);
}

#[test]
fn every_frozen_row_survives_round_trip_on_both_sides_of_a_hard_blank_line() {
    for count in [
        47, 48, 49, 50, 51, 52, 53, 54, 55, 98, 99, 100, 101, 102, 103, 104,
    ] {
        for kind in ["action", "dialogue"] {
            let text = format!("{}\n\n\n{}", rows(0, count), rows(count, 143 - count));
            let script = project(vec![scene("sea", vec![block("a", kind, &text)])]);
            let old = issue(&script, None);
            assert_eq!(body(&old, kind).join("\n"), rows(0, 143));
            stable(&script, &old);
        }
    }
}

#[test]
fn placeholders_and_supplements_count_toward_the_sheet_cap() {
    let first = project(vec![scene("a", vec![])]);
    let mut old = issue(&first, None);
    old.pages.extend((2..=MAX_PAGES).map(|number| Page {
        number,
        label: Some(number.to_string()),
        lines: vec![],
    }));
    let second = project(vec![scene("a", vec![]), scene("b", vec![])]);
    assert!(matches!(
        locked(&second, "letter", false, true, Some((&first, &old))),
        Err(Invalid(LIMIT))
    ));
    assert!(matches!(
        locked(&first, "letter", true, true, Some((&first, &old))),
        Err(Invalid(LIMIT))
    ));
    old.pages[1].label = Some("1".to_string());
    assert!(matches!(
        locked(&first, "letter", false, true, Some((&first, &old))),
        Err(Invalid(_))
    ));
}
