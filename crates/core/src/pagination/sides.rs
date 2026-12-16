//! A packet reuses the script compositor, with a different cast and explicit
//! public headings. Unselected paragraphs never reach the line builder.
use super::{
    Invalid, LIMIT, Layout, Line, MAX_LINES, MAX_TEXT, Paper, Result,
    body::{Heading, Writer},
    cells, locks, measure, wrap,
};
use crate::{
    model::{Kind, Project, Scene},
    screenplay::{self, Speech},
    sides::{Plan, ranges},
};
use std::{
    collections::{HashMap, HashSet},
    ops::Range,
};
use unicode_normalization::UnicodeNormalization;

fn heading(scene: &Scene, scene_index: usize, show: bool) -> (String, Option<String>) {
    let number = scene
        .production_number
        .clone()
        .unwrap_or_else(|| format!("{:02}", scene_index + 1));
    // screenplay::heading normally falls back to the working scene title.
    // That title must never appear in the sides or PDF outline.
    let label = (show && !scene.heading.trim().is_empty())
        .then(|| screenplay::heading(scene, true).trim().to_uppercase());
    (number, label)
}

pub(crate) fn sides(project: &Project, plan: &Plan) -> Result<Layout> {
    let selected = ranges(project, plan)?;
    let mut layout = Layout::empty(match plan.paper.as_str() {
        "letter" => Paper::Letter,
        "a4" => Paper::A4,
        _ => return Err(Invalid("Unknown paper size")),
    });
    let names = readers(project, plan, &selected);
    let mut role = HashSet::new();
    {
        let cast = names
            .iter()
            .map(|(&id, name)| (id, name.as_str()))
            .collect();
        let mut speech = HashMap::new();
        let mut locks = locks::Plan::default();
        let width = layout.width;
        let mut writer = Writer::new(&mut layout, &mut locks);
        for (index, (scene_index, range)) in selected.iter().enumerate() {
            let scene = &project.scenes[*scene_index];
            let (number, label) = heading(scene, *scene_index, plan.include_headings);
            let (label, number) = match label {
                Some(public) => (public, Some(number)),
                None => (format!("SCENE {number}"), None),
            };
            let heading = Heading::new(width, label, number, &plan.excerpts[index].direction)?;
            let all = speech
                .entry(*scene_index)
                .or_insert_with(|| screenplay::runs(scene));
            let runs = clip(scene, all, range).inspect(|part| {
                // A cue can be attached to a leading parenthetical without an
                // explicit speaker. Track the run, never match names by text.
                if plan.highlight && part.speaker == plan.character_id {
                    role.extend(part.range.clone().map(|block| (index, block)));
                }
            });
            writer.excerpt(index)?;
            writer.scene(scene, &cast, heading, runs)?;
        }
    }
    decorate(&mut layout, plan, project.revision, &role)?;
    Ok(layout)
}

/// Reflowable text comes from the same clipped runs, not from already wrapped
/// PDF rows. Narrate both sides of simultaneous dialogue in script order.
pub(crate) fn sides_text(project: &Project, plan: &Plan) -> Result<String> {
    let selected = ranges(project, plan)?;
    let names = readers(project, plan, &selected);
    let mut speech = HashMap::new();
    let mut parts = vec![
        plan.title.trim().to_owned(),
        format!("ROLE: {}", plan.role.trim()),
        format!("REVISION {}", project.revision),
    ];
    if !plan.recipient.trim().is_empty() {
        parts.push(format!("FOR: {}", plan.recipient.trim()));
    }
    let mut output = parts.join("\n");
    for (excerpt, (scene_index, range)) in plan.excerpts.iter().zip(selected) {
        let scene = &project.scenes[scene_index];
        let (number, label) = heading(scene, scene_index, plan.include_headings);
        output.push_str(&format!("\n\nSCENE {number}"));
        if let Some(public) = label {
            output.push_str(&format!(" - {public}"));
        }
        if !excerpt.direction.trim().is_empty() {
            output.push_str(&format!("\n\nDIRECTION: {}", excerpt.direction.trim()));
        }
        let all = speech
            .entry(scene_index)
            .or_insert_with(|| screenplay::runs(scene));
        for part in clip(scene, all, &range) {
            let blocks = &scene.blocks[part.range];
            let cue = names.get(part.speaker).filter(|_| {
                blocks
                    .iter()
                    .any(|b| b.kind == Kind::Dialogue && !b.text.trim().is_empty())
            });
            let mut cue =
                cue.map(|s| screenplay::cue_label(s.trim(), part.extension).to_uppercase());
            for block in blocks {
                let value = block.text.trim();
                if value.is_empty() {
                    continue;
                }
                output.push_str("\n\n");
                if let Some(name) = cue.take() {
                    output.push_str(&name);
                    output.push('\n');
                }
                if block.kind == Kind::Parenthetical {
                    output.push_str(&screenplay::parenthetical(value));
                } else {
                    output.push_str(value);
                }
            }
            if output.len() >= MAX_TEXT {
                return Err(Invalid(LIMIT));
            }
        }
    }
    output.push('\n');
    Ok(output.replace("\r\n", "\n").replace('\r', "\n"))
}

/// Resolve implicit parentheticals within the excerpt. In particular, a
/// trailing aside must not inherit a speaker from the next unseen paragraph.
/// Use the full script only to preserve existing, complete dual pairs. A
/// newly eligible pair could otherwise displace the following original pair.
fn clip<'a, 's>(
    scene: &'s Scene,
    original: &'a [Speech<'s>],
    selected: &Range<usize>,
) -> impl Iterator<Item = Speech<'s>> + 'a {
    let offset = selected.start;
    let mut previous = None;
    screenplay::runs_in(&scene.blocks[selected.clone()])
        .into_iter()
        .map(move |mut part| {
            part.range = part.range.start + offset..part.range.end + offset;
            part.first = part.first.map(|i| offset + i);
            part.last = part.last.map(|i| offset + i);
            let i = original.partition_point(|s| s.range.start < part.range.start);
            part.right = i > 0
                && original
                    .get(i)
                    .is_some_and(|r| r.right && r.range == part.range)
                && previous.as_ref() == Some(&original[i - 1].range);
            previous = Some(part.range.clone());
            part
        })
}

fn readers<'a>(
    project: &'a Project,
    plan: &Plan,
    selected: &[(usize, Range<usize>)],
) -> HashMap<&'a str, String> {
    let mut names = HashMap::new();
    if plan.reveal_cast {
        for person in &project.characters {
            names.insert(person.id.as_str(), person.name.clone());
        }
    } else {
        let role = plan.role.trim().to_uppercase();
        let mut reader = 0;
        for (scene, range) in selected {
            for block in &project.scenes[*scene].blocks[range.clone()] {
                if block.kind == Kind::Dialogue
                    && !block.text.trim().is_empty()
                    && !block.speaker.is_empty()
                    && block.speaker != plan.character_id
                {
                    names.entry(block.speaker.as_str()).or_insert_with(|| {
                        loop {
                            reader += 1;
                            let label = format!("READER {reader}");
                            if label != role {
                                break label;
                            }
                        }
                    });
                }
            }
        }
    }
    if let Some(person) = project
        .characters
        .iter()
        .find(|c| c.id == plan.character_id)
    {
        names.insert(&person.id, plan.role.clone());
    }
    names
}

fn decorate(
    layout: &mut Layout,
    plan: &Plan,
    revision: i64,
    role: &HashSet<(usize, usize)>,
) -> Result<()> {
    const MARGIN: f64 = 36.0;
    let width = layout.width - 2.0 * MARGIN;
    let mut header = [
        Line::new(
            "sidesTitle",
            plan.title.trim().nfc().collect(),
            MARGIN,
            36.0,
        ),
        Line::new(
            "sidesRole",
            format!("ROLE: {}", plan.role.trim()).nfc().collect(),
            MARGIN,
            48.0,
        ),
        Line::new("revision", format!("REVISION {revision}"), MARGIN, 60.0),
    ];
    header[0].bold = true;
    let mut footer = Vec::new();
    if !plan.recipient.trim().is_empty() {
        let rows = wrap(&format!("FOR: {}", plan.recipient.trim()), cells(width))?;
        if rows.len() > 3 {
            return Err(Invalid("Sides recipient does not fit the page"));
        }
        for (i, row) in rows.iter().rev().enumerate() {
            footer.push(Line::new(
                "recipient",
                row.clone(),
                MARGIN,
                layout.height - MARGIN - i as f64 * 12.0,
            ));
        }
        footer.reverse();
    }
    let mut count = 0;
    let mut bytes = 0;
    for page in &mut layout.pages {
        let excerpt = page
            .lines
            .iter()
            .find_map(|line| line.scene)
            .ok_or(Invalid("Empty excerpt page"))?;
        let folio = format!("{}.", page.number);
        let x = layout.width - MARGIN - measure(&folio);
        page.lines.retain(|line| line.kind != "folio");
        page.lines.splice(
            0..0,
            header
                .iter()
                .cloned()
                .chain([Line::new("folio", folio, x, 36.0)]),
        );
        page.lines.extend_from_slice(&footer);
        for line in &mut page.lines {
            line.scene = Some(excerpt);
            line.highlight = line.block.take().is_some_and(|block| {
                matches!(line.kind.as_str(), "character" | "dialogue")
                    && role.contains(&(excerpt, block))
            });
            bytes += line.text.len();
            count += 1;
            if count > MAX_LINES || bytes > MAX_TEXT {
                return Err(Invalid(LIMIT));
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{pagination::Page, pdf, sides::Excerpt};
    use base64::{Engine as _, engine::general_purpose::STANDARD};
    use miniz_oxide::inflate::decompress_to_vec_zlib;
    use serde_json::json;

    fn project() -> Project {
        let project: Project = serde_json::from_value(json!({
            "id":"script","title":"Private series","revision":19,"updatedAt":0,
            "titlePage":{"contact":"Private address"},
            "characters":[
                {"id":"a","name":"Secret lead","color":"#012345","description":""},
                {"id":"b","name":"Other actor","color":"#123456","description":""},
                {"id":"c","name":"Third actor","color":"#123456","description":""}
            ],
            "scenes":[
                {"id":"one","title":"Working title","productionNumber":"01b",
                 "heading":"INT. BOOTH - NIGHT","synopsis":"","notes":"","status":"draft","choices":[],
                 "blocks":[
                    {"id":"before","speaker":"c","kind":"dialogue","text":"Earlier line"},
                    {"id":"soft","speaker":"","kind":"parenthetical","text":"quiet"},
                    {"id":"left","speaker":"a","kind":"dialogue","text":"Right here.",
                     "emphasis":[{"start":0,"end":5,"italic":true,"underline":true}],
                     "meta":{"direction":"Private instructions"}},
                    {"id":"right","speaker":"b","kind":"dialogue","text":"Wait.","dualWith":"left"},
                    {"id":"tail","speaker":"b","kind":"dialogue","text":"Stay."},
                    {"id":"after","speaker":"","kind":"action","text":"Later line"}
                 ]},
                {"id":"two","title":"Internal reveal","heading":"","synopsis":"","notes":"",
                 "status":"draft","choices":[],"blocks":[
                    {"id":"line","speaker":"b","kind":"dialogue","text":"Go."},
                    {"id":"next","speaker":"c","kind":"dialogue","text":"No."}
                 ]}
            ]
        })).unwrap();
        project.validate().unwrap();
        project
    }

    fn plan() -> Plan {
        Plan {
            character_id: "a".into(),
            title: "Test session".into(),
            role: "Guest".into(),
            recipient: "The company".into(),
            paper: "a4".into(),
            include_headings: false,
            reveal_cast: false,
            highlight: true,
            excerpts: vec![Excerpt {
                scene_id: "one".into(),
                first_id: "soft".into(),
                last_id: "tail".into(),
                direction: "On the signal.".into(),
            }],
        }
    }

    fn text<'a>(page: &'a Page, kind: &str) -> Vec<&'a str> {
        page.lines
            .iter()
            .filter(|l| l.kind == kind)
            .map(|l| l.text.as_str())
            .collect()
    }

    #[test]
    fn voice_extensions_follow_masked_names_in_both_columns() {
        let mut script = project();
        script.scenes[0].blocks[2].cue_extension = Some("(V.O.)".into());
        for i in [3, 4] {
            script.scenes[0].blocks[i].cue_extension = Some("(O.S.)".into());
        }
        let layout = sides(&script, &plan()).unwrap();
        assert_eq!(
            text(&layout.pages[0], "character"),
            ["GUEST (V.O.)", "READER 1 (O.S.)"]
        );
        let plain = sides_text(&script, &plan()).unwrap();
        assert!(plain.contains("GUEST (V.O.)\n(quiet)"));
        assert!(plain.contains("READER 1 (O.S.)\nWait."));
        assert!(!plain.to_lowercase().contains("secret"));
    }

    #[test]
    fn excerpt_order_controls_pagination_and_masking_without_title_fallback() {
        let script = project();
        let mut plan = plan();
        plan.excerpts.insert(
            0,
            Excerpt {
                scene_id: "two".into(),
                first_id: "line".into(),
                last_id: "next".into(),
                direction: String::new(),
            },
        );
        let layout = sides(&script, &plan).unwrap();
        assert_eq!(layout.pages.len(), 2);
        for (i, page) in layout.pages.iter().enumerate() {
            assert_eq!(page.number, i + 1);
            assert!(
                page.lines
                    .iter()
                    .all(|l| l.scene == Some(i) && l.block.is_none())
            );
            assert_eq!(text(page, "sidesTitle"), ["Test session"]);
            assert_eq!(text(page, "sidesRole"), ["ROLE: Guest"]);
            assert_eq!(text(page, "revision"), ["REVISION 19"]);
            assert_eq!(text(page, "recipient"), ["FOR: The company"]);
        }
        let [first, second] = layout.pages.as_slice() else {
            unreachable!()
        };
        assert_eq!(text(first, "heading"), ["SCENE 02"]);
        assert_eq!(text(first, "character"), ["READER 1", "READER 2"]);
        assert!(first.lines.iter().all(|l| !l.highlight));
        assert_eq!(text(second, "heading"), ["SCENE 01b"]);
        assert_eq!(text(second, "direction"), ["On the signal."]);
        assert_eq!(text(second, "character"), ["GUEST", "READER 1"]);
        let wire = serde_json::to_string(&layout).unwrap().to_lowercase();
        for hidden in [
            "secret", "private", "actor", "earlier", "later", "booth", "working", "internal",
        ] {
            assert!(!wire.contains(hidden));
        }
        plan.include_headings = true;
        plan.reveal_cast = true;
        plan.highlight = false;
        let layout = sides(&script, &plan).unwrap();
        assert_eq!(text(&layout.pages[0], "heading"), ["SCENE 02"]);
        assert_eq!(text(&layout.pages[1], "heading"), ["INT. BOOTH - NIGHT"]);
        assert_eq!(text(&layout.pages[1], "number"), ["01b", "01b"]);
        assert_eq!(
            text(&layout.pages[1], "character"),
            ["GUEST", "OTHER ACTOR"]
        );
        assert!(
            !serde_json::to_string(&layout)
                .unwrap()
                .contains("highlight")
        );
        let bookmarks: Vec<_> = layout
            .pages
            .iter()
            .flat_map(|p| p.lines.iter())
            .filter_map(|l| l.bookmark.as_deref())
            .collect();
        assert_eq!(bookmarks, ["SCENE 02", "INT. BOOTH - NIGHT"]);
    }

    #[test]
    fn both_columns_keep_their_own_highlight_and_markup_even_after_a_leading_aside() {
        let script = project();
        let mut plan = plan();
        for (id, expected) in [
            ("a", vec!["GUEST", "Right here."]),
            ("b", vec!["GUEST", "Wait.", "Stay."]),
        ] {
            plan.character_id = id.into();
            let layout = sides(&script, &plan).unwrap();
            let page = &layout.pages[0];
            let cues: Vec<_> = page
                .lines
                .iter()
                .filter(|l| l.kind == "character")
                .collect();
            assert_eq!(cues[0].y, cues[1].y);
            assert!(cues[0].x + cues[0].width.unwrap() < cues[1].x);
            let highlights: Vec<_> = page
                .lines
                .iter()
                .filter(|l| l.highlight)
                .map(|l| l.text.as_str())
                .collect();
            assert_eq!(highlights, expected);
            let line = page.lines.iter().find(|l| l.text == "Right here.").unwrap();
            assert_eq!(
                serde_json::to_value(&line.emphasis).unwrap(),
                json!([{"start":0,"end":5,"italic":true,"underline":true}])
            );
            assert_eq!(text(page, "parenthetical"), ["(quiet)"]);
        }
    }

    #[test]
    fn clipped_pairs_never_recruit_unselected_speech_or_a_substitute_partner() {
        let script = project();
        let mut plan = plan();
        for (first, last, words) in [
            ("left", "tail", vec!["Right here.", "Wait.", "Stay."]),
            ("soft", "right", vec!["Right here.", "Wait."]),
            ("right", "right", vec!["Wait."]),
            ("left", "left", vec!["Right here."]),
        ] {
            plan.excerpts[0].first_id = first.into();
            plan.excerpts[0].last_id = last.into();
            let layout = sides(&script, &plan).unwrap();
            let page = &layout.pages[0];
            assert_eq!(text(page, "dialogue"), words);
            assert!(
                page.lines
                    .iter()
                    .filter(|l| l.kind == "dialogue")
                    .all(|l| l.x == 180.0)
            );
            assert_eq!(
                text(page, "parenthetical").len(),
                usize::from(first == "soft")
            );
        }
    }

    #[test]
    fn unseen_speaker_cannot_move_a_trailing_aside_or_supply_a_cue() {
        let mut script = project();
        let mut plan = plan();
        plan.reveal_cast = true;
        plan.excerpts[0].last_id = "right".into();
        let aside = &mut script.scenes[0].blocks[3];
        aside.kind = Kind::Parenthetical;
        aside.speaker.clear();
        aside.dual_with = None;
        for force in [false, true] {
            script.scenes[0].blocks[3].page_break_before = force;
            for first in ["left", "right"] {
                plan.excerpts[0].first_id = first.into();
                script.scenes[0].blocks[4].speaker = "a".into();
                let before = sides(&script, &plan).unwrap();
                let wording = sides_text(&script, &plan).unwrap();
                assert_eq!(
                    before.pages.len(),
                    1 + usize::from(force && first == "left")
                );
                let last = before.pages.last().unwrap();
                assert_eq!(text(last, "parenthetical"), ["(Wait.)"]);
                if first == "right" {
                    assert!(text(last, "character").is_empty());
                    assert!(last.lines.iter().all(|l| !l.highlight));
                }
                script.scenes[0].blocks[4].speaker = "b".into();
                let after = sides(&script, &plan).unwrap();
                assert_eq!(
                    serde_json::to_value(&before).unwrap(),
                    serde_json::to_value(&after).unwrap()
                );
                assert_eq!(wording, sides_text(&script, &plan).unwrap());
                assert!(pdf::sides(before).unwrap() == pdf::sides(after).unwrap());
            }
        }
    }

    #[test]
    fn cutting_an_earlier_pair_never_activates_a_dormant_chain_or_displaces_the_next_pair() {
        let mut script = project();
        // The script pairs [before, soft] and [left, right]. Left's reference
        // to soft is dormant because soft already belongs to the first pair.
        let blocks = &mut script.scenes[0].blocks;
        blocks[1].kind = Kind::Dialogue;
        blocks[1].speaker = "a".into();
        blocks[1].dual_with = Some("before".into());
        blocks[2].speaker = "b".into();
        blocks[2].dual_with = Some("soft".into());
        blocks[3].speaker = "a".into();
        script.validate().unwrap();
        let mut plan = plan();
        plan.excerpts[0].last_id = "right".into();
        let layout = sides(&script, &plan).unwrap();
        let cues: Vec<_> = layout.pages[0]
            .lines
            .iter()
            .filter(|l| l.kind == "character")
            .collect();
        assert_eq!(cues.len(), 3);
        assert!(cues[0].y < cues[1].y);
        assert_eq!(cues[1].y, cues[2].y);
        assert!(cues[1].x < cues[2].x);
        assert!(cues[0].highlight && !cues[1].highlight && cues[2].highlight);
        plan.excerpts[0].last_id = "left".into();
        let layout = sides(&script, &plan).unwrap();
        let cues: Vec<_> = layout.pages[0]
            .lines
            .iter()
            .filter(|l| l.kind == "character")
            .collect();
        assert_eq!(cues.len(), 2);
        assert!(cues[0].y < cues[1].y);
    }

    #[test]
    fn repeated_header_and_highlight_survive_independent_column_continuations() {
        let mut script = project();
        script.scenes[0].blocks[2].text = "One.\n".repeat(160);
        let mut plan = plan();
        plan.title = "t".repeat(64);
        plan.role = "r".repeat(64);
        plan.recipient = "p".repeat(96);
        plan.excerpts[0].direction = "d".repeat(400);
        for paper in ["a4", "letter"] {
            plan.paper = paper.into();
            let layout = sides(&script, &plan).unwrap();
            assert!(layout.pages.len() >= 3);
            let mut count = 0;
            for (i, page) in layout.pages.iter().enumerate() {
                assert_eq!(text(page, "sidesTitle"), [plan.title.as_str()]);
                assert_eq!(text(page, "folio"), [format!("{}.", i + 1)]);
                assert_eq!(
                    text(page, "recipient").join(""),
                    format!("FOR:{}", plan.recipient)
                );
                assert!(
                    page.lines
                        .iter()
                        .any(|l| l.kind == "character" && l.highlight)
                );
                if i > 0 {
                    assert!(text(page, "character").join("").contains("(CONT'D)"));
                    assert!(text(page, "direction").is_empty());
                } else {
                    assert_eq!(text(page, "direction").concat(), plan.excerpts[0].direction);
                }
                for (j, line) in page.lines.iter().enumerate() {
                    if line.text == "One." {
                        assert!(line.highlight);
                        count += 1;
                    }
                    let end = line.x + line.width.unwrap();
                    assert!(line.x >= 36.0 && end <= layout.width - 35.99);
                    assert!(line.y >= 36.0 && line.y <= layout.height - 36.0);
                    for other in &page.lines[..j] {
                        assert!(
                            (line.y - other.y).abs() >= 12.0
                                || end <= other.x
                                || other.x + other.width.unwrap() <= line.x
                        );
                    }
                }
            }
            assert_eq!(count, 160);
        }
    }

    #[test]
    fn pdf_paints_only_highlight_bounds_and_keeps_unselected_content_out_of_bookmarks() {
        let mut script = project();
        let plan = plan();
        let layout = sides(&script, &plan).unwrap();
        let encoded = pdf::sides(layout.clone()).unwrap();
        let raw = STANDARD.decode(&encoded).unwrap();
        let marker = b"\nstream\n";
        let offset = raw.windows(marker.len()).position(|w| w == marker).unwrap() + marker.len();
        let commands = String::from_utf8(decompress_to_vec_zlib(&raw[offset..]).unwrap()).unwrap();
        let marks: Vec<_> = layout.pages[0]
            .lines
            .iter()
            .filter(|l| l.highlight)
            .collect();
        assert_eq!(marks.len(), 2);
        assert_eq!(commands.matches(" re f Q").count(), 2);
        for l in marks {
            assert!(commands.contains(&format!(
                "{:.2} {:.2} {:.2} 12 re f Q",
                l.x,
                layout.height - l.y - 3.0,
                l.width.unwrap()
            )));
        }
        assert!(commands.contains("0.20 1 ") && commands.contains("0.55 w"));
        script.scenes[0].heading = "Hidden new heading".into();
        script.scenes[0].title = "Invisible".into();
        script.characters[1].name = "Invisible too".into();
        script.scenes[0].blocks[0].text = "Hidden before selection".into();
        script.scenes[0].blocks[5].text = "Hidden after selection".into();
        assert!(pdf::sides(sides(&script, &plan).unwrap()).unwrap() == encoded);
    }

    #[test]
    fn reject_omissions_and_blank_or_oversize_selections() {
        let mut script = project();
        let mut plan = plan();
        script.scenes[0].omitted = true;
        assert!(sides(&script, &plan).is_err());
        script.scenes[0].omitted = false;
        plan.excerpts[0].direction = "a".repeat(401);
        assert!(sides(&script, &plan).is_err());
        plan.excerpts[0].direction.clear();
        for b in &mut script.scenes[0].blocks[1..=4] {
            b.text.clear();
        }
        assert!(sides(&script, &plan).is_err());
    }

    #[test]
    fn reflowable_text_has_no_width_or_glyph_dependency_and_preserves_authored_breaks() {
        let mut script = project();
        let mut plan = plan();
        let long = "A quieter beat here. ".repeat(110);
        script.scenes[0].blocks[2].text = format!("Right here.\r\n{long}🚤");
        plan.excerpts.push(Excerpt {
            scene_id: "two".into(),
            first_id: "line".into(),
            last_id: "line".into(),
            direction: String::new(),
        });
        let expected = format!(
            "Test session\nROLE: Guest\nREVISION 19\nFOR: The company\n\nSCENE 01b\n\nDIRECTION: On the signal.\n\nGUEST\n(quiet)\n\nRight here.\n{long}🚤\n\nREADER 1\nWait.\n\nStay.\n\nSCENE 02\n\nREADER 1\nGo.\n"
        );
        assert_eq!(sides_text(&script, &plan).unwrap(), expected);
        plan.paper = "letter".into();
        plan.highlight = false;
        assert_eq!(sides_text(&script, &plan).unwrap(), expected);
        plan.include_headings = true;
        plan.reveal_cast = true;
        let public = expected
            .replace("READER 1", "OTHER ACTOR")
            .replace("SCENE 01b", "SCENE 01b - INT. BOOTH - NIGHT");
        assert_eq!(sides_text(&script, &plan).unwrap(), public);
        script.scenes[0].omitted = true;
        assert!(sides_text(&script, &plan).is_err());
    }
}
