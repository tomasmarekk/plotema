//! Macro-free SpreadsheetML with three sheets. The exporter only receives
//! reporting data. Text is always a literal cell, never a formula or link.
use crate::spreadsheet::{self, Cell, Cell::*, Sheet};
use crate::{
    Result,
    office_package::{Archive, Part},
    workload::{Counts, Report},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};

const LIMIT: usize = 32 * 1024 * 1024;
const PART_LIMIT: usize = 256 * 1024 * 1024;
const TOO_LARGE: &str = "Workbook exceeds its size limit. Select fewer lines";
const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet3.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"#;
const BOOK: &str = r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView/></bookViews>
<sheets>
<sheet name="Overview" sheetId="1" r:id="rId1"/>
<sheet name="Workload" sheetId="2" r:id="rId2"/>
<sheet name="Lines" sheetId="3" r:id="rId3"/>
</sheets></workbook>"#;
const LINKS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet3.xml"/>
<Relationship Id="rId4" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

pub(crate) fn export(report: &Report) -> Result<String> {
    let mut zip = Archive::new(LIMIT, PART_LIMIT, TOO_LARGE);
    spreadsheet::start(&mut zip, TYPES, BOOK, LINKS)?;
    zip.part("xl/worksheets/sheet1.xml", |p| overview(p, report))?;
    zip.part("xl/worksheets/sheet2.xml", |p| workload(p, report))?;
    zip.part("xl/worksheets/sheet3.xml", |p| audit(p, report))?;
    Ok(STANDARD.encode(zip.finish()?))
}

fn overview(p: &mut Part, r: &Report) -> Result<()> {
    let mut sheet = Sheet::start(p, &[("PLOTEMA", 24), ("Dialogue workload", 83)], 0)?;
    let locale = if r.locale.is_empty() {
        "Source"
    } else {
        &r.locale
    };
    let mut entry = |name, value| sheet.row(&[Label(name), value], 32);
    entry("Script revision", Number(r.revision))?;
    entry("Baseline revision", r.baseline.map_or(Text("None"), Number))?;
    entry("Group by", Text(&r.group_by))?;
    entry("Approval language", Text(locale))?;
    entry(
        "Line scope",
        Text(if r.scoped {
            "Selected line IDs"
        } else {
            "Full script"
        }),
    )?;
    entry(
        "Omitted scenes",
        Text(if r.include_omitted {
            "Included"
        } else {
            "Excluded"
        }),
    )?;
    entry("Groups", Count(r.groups.len()))?;
    entry("Current lines", Count(r.totals.lines))?;
    entry("Source words", Count(r.totals.words))?;
    if !r.locale.is_empty() {
        entry("Target words", Count(r.totals.target_words))?;
    }
    entry("Speech seconds", Seconds(r.totals.speech_ms))?;
    entry("Pickups", Count(r.totals.pickup))?;
    entry(
        "Workload",
        Wrap(
            "Current totals include all reported groups, even when you filter the worksheet. Group numbers match the references on Lines.",
        ),
    )?;
    entry(
        "Approval",
        Wrap(
            "Draft, review and final count lines in the approval language. Missing counts lines without a translation in that language.",
        ),
    )?;
    entry(
        "Voice",
        Wrap(
            "Pending, recorded and pickup describe the source recording, regardless of the approval language.",
        ),
    )?;
    entry(
        "Speech",
        Wrap(
            "Seconds add up individual source line durations, including overlaps. Estimated counts lines without an explicit duration.",
        ),
    )?;
    if r.baseline.is_some() {
        entry(
            "Before",
            Wrap(
                "Before lines and words use the baseline revision. Added and removed refer to lines entering or leaving the report scope.",
            ),
        )?;
        entry(
            "Transfers",
            Wrap(
                "Entered and left count the two sides of a group transfer. A transfer keeps its line ID and is counted once in each column.",
            ),
        )?;
        entry(
            "Changes",
            Wrap(
                "Edited marks wording changes. Recast marks a new speaker or performer. Moved marks a new scene. These changes can overlap.",
            ),
        )?;
        entry(
            "Lines",
            Wrap(
                "Removed lines use baseline values. Other line values are current. Match the current and prior group numbers to Workload.",
            ),
        )?;
    } else {
        entry(
            "Lines",
            Wrap("Line IDs identify the source paragraphs. Match the group number to Workload."),
        )?;
    }
    sheet.end(None)
}

fn workload(p: &mut Part, r: &Report) -> Result<()> {
    let mut columns = vec![
        ("Group", 40),
        ("Ref", 10),
        ("Lines", 12),
        ("Source words", 17),
        ("Target words", 17),
        ("Speech (s)", 16),
        ("Estimates", 14),
        ("Draft", 12),
        ("Review", 12),
        ("Final", 12),
        ("Missing", 13),
        ("Pending", 13),
        ("Recorded", 14),
        ("Pickup", 12),
    ];
    if r.baseline.is_some() {
        columns.extend([
            ("Before lines", 16),
            ("Before words", 17),
            ("Added", 12),
            ("Removed", 14),
            ("Edited", 12),
            ("Recast", 12),
            ("Moved", 12),
            ("Entered", 13),
            ("Left", 11),
        ]);
    }
    let mut sheet = Sheet::start(p, &columns, 2)?;
    let mut emit = |name: &str, index, c: &Counts| {
        let mut row = vec![
            Wrap(name),
            reference(index),
            Count(c.lines),
            Count(c.words),
            target(r, c.target_words),
            Seconds(c.speech_ms),
            Count(c.estimated),
            Count(c.draft),
            Count(c.review),
            Count(c.r#final),
            Alert(c.missing),
            Count(c.pending),
            Count(c.recorded),
            Alert(c.pickup),
        ];
        if r.baseline.is_some() {
            row.extend([
                Count(c.before_lines),
                Count(c.before_words),
                Count(c.added),
                Count(c.removed),
                Count(c.edited),
                Count(c.recast),
                Count(c.moved),
                Count(c.entered),
                Count(c.left),
            ]);
        }
        sheet.total = index.is_none();
        sheet.row(&row, if sheet.total { 24 } else { 0 })
    };
    for (index, group) in r.groups.iter().enumerate() {
        let name = if group.label.is_empty() {
            "Unassigned"
        } else {
            &group.label
        };
        emit(name, Some(index), &group.counts)?;
    }
    emit("All groups", None, &r.totals)?;
    sheet.end(Some(r.groups.len()))
}

fn audit(p: &mut Part, r: &Report) -> Result<()> {
    let mut columns = vec![
        ("Line ID", 42),
        ("Group ref", 15),
        ("Source words", 17),
        ("Target words", 17),
        ("Speech (s)", 16),
        ("Estimated", 15),
    ];
    if r.baseline.is_some() {
        columns.extend([
            ("Prior ref", 14),
            ("Membership", 18),
            ("Edited", 12),
            ("Recast", 12),
            ("Moved", 12),
        ]);
    }
    let mut sheet = Sheet::start(p, &columns, 1)?;
    for line in &r.lines {
        let mut row = vec![
            Text(&line.id),
            reference(line.group),
            Count(line.words),
            target(r, line.target_words),
            Seconds(line.speech_ms),
            Flag(line.estimated),
        ];
        if r.baseline.is_some() {
            let membership = match (line.prior_group, line.group) {
                (None, _) => "Added",
                (_, None) => "Removed",
                (a, b) if a != b => "Transferred",
                _ => "Retained",
            };
            row.extend([
                reference(line.prior_group),
                Text(membership),
                Flag(line.edited),
                Flag(line.recast),
                Flag(line.moved),
            ]);
        }
        sheet.row(&row, 0)?;
    }
    sheet.end(Some(r.lines.len()))
}

fn target(r: &Report, count: usize) -> Cell<'static> {
    if r.locale.is_empty() {
        Blank
    } else {
        Count(count)
    }
}
fn reference(index: Option<usize>) -> Cell<'static> {
    index.map_or(Blank, |i| Number((i + 1) as i64))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workload::{Group, Line};
    use roxmltree::Document;
    use std::collections::BTreeMap;

    fn sample() -> Report {
        let totals = || Counts {
            lines: 1,
            words: 4,
            target_words: 6,
            speech_ms: 1234,
            r#final: 1,
            pickup: 1,
            before_lines: 1,
            before_words: 5,
            edited: 1,
            recast: 1,
            moved: 1,
            entered: 1,
            ..Counts::default()
        };
        let mut counts = totals();
        counts.before_lines = 0;
        counts.before_words = 0;
        Report {
            revision: 12,
            baseline: Some(11),
            group_by: "speaker".into(),
            locale: "fr-CA".into(),
            scoped: true,
            include_omitted: false,
            totals: Counts {
                left: 1,
                ..totals()
            },
            groups: vec![
                Group {
                    key: "internal-key".into(),
                    label: "=SUM(A1:A3) <é> & 台詞 _x000d_".into(),
                    counts,
                },
                Group {
                    key: String::new(),
                    label: String::new(),
                    counts: Counts {
                        before_lines: 1,
                        before_words: 5,
                        left: 1,
                        ..Counts::default()
                    },
                },
            ],
            lines: vec![Line {
                id: "001".into(),
                group: Some(0),
                prior_group: Some(1),
                words: 4,
                target_words: 6,
                speech_ms: 1234,
                estimated: false,
                edited: true,
                recast: true,
                moved: true,
            }],
        }
    }

    fn parts(report: &Report) -> BTreeMap<String, String> {
        let bytes = STANDARD.decode(export(report).unwrap()).unwrap();
        let files = crate::office_package::unpack_xml(&bytes);
        assert_eq!(files.len(), 8);
        for xml in files.values() {
            assert!(!xml.contains("internal-key"));
            assert!(
                !Document::parse(xml)
                    .unwrap()
                    .descendants()
                    .any(|n| n.has_tag_name("f"))
            );
        }
        files
    }

    fn cell<'a>(doc: &'a Document<'_>, name: &str) -> roxmltree::Node<'a, 'a> {
        doc.descendants()
            .find(|n| n.has_tag_name("c") && n.attribute("r") == Some(name))
            .unwrap()
    }
    fn value<'a>(doc: &'a Document<'_>, name: &str) -> Option<&'a str> {
        cell(doc, name)
            .descendants()
            .find(|n| n.is_text())
            .and_then(|n| n.text())
    }

    #[test]
    fn report_uses_literal_labels_numeric_seconds_and_stable_transfer_refs() {
        let files = parts(&sample());
        let meta = Document::parse(&files["xl/worksheets/sheet1.xml"]).unwrap();
        assert_eq!(value(&meta, "B2"), Some("12"));
        assert_eq!(value(&meta, "B3"), Some("11"));
        assert_eq!(value(&meta, "B5"), Some("fr-CA"));
        let groups = Document::parse(&files["xl/worksheets/sheet2.xml"]).unwrap();
        assert_eq!(cell(&groups, "A2").attribute("t"), Some("inlineStr"));
        assert_eq!(
            value(&groups, "A2"),
            Some("=SUM(A1:A3) <é> & 台詞 _x005F_x000d_")
        );
        assert_eq!(value(&groups, "A3"), Some("Unassigned"));
        assert_eq!(value(&groups, "A4"), Some("All groups"));
        assert_eq!(value(&groups, "F4"), Some("1.234"));
        assert_eq!(value(&groups, "N4"), Some("1"));
        assert_eq!(value(&groups, "V2"), Some("1"));
        assert_eq!(value(&groups, "W3"), Some("1"));
        assert!(files["xl/worksheets/sheet2.xml"].contains(r#"<autoFilter ref="A1:W3""#));
        let lines = Document::parse(&files["xl/worksheets/sheet3.xml"]).unwrap();
        assert_eq!(value(&lines, "A2"), Some("001"));
        assert_eq!(value(&lines, "B2"), Some("1"));
        assert_eq!(value(&lines, "G2"), Some("2"));
        assert_eq!(value(&lines, "H2"), Some("Transferred"));
        assert_eq!(cell(&lines, "K2").attribute("t"), Some("b"));
        assert_eq!(value(&lines, "K2"), Some("1"));
    }

    #[test]
    fn source_only_rows_have_no_baseline_events_or_target_words() {
        let mut r = sample();
        r.baseline = None;
        r.locale.clear();
        let files = parts(&r);
        let lines = Document::parse(&files["xl/worksheets/sheet3.xml"]).unwrap();
        assert_eq!(value(&lines, "D2"), None);
        assert!(!files["xl/worksheets/sheet3.xml"].contains("Membership"));
        assert!(files["xl/worksheets/sheet3.xml"].contains(r#"<autoFilter ref="A1:F2""#));
        r.lines.clear();
        r.groups.clear();
        r.totals = Counts::default();
        let empty = parts(&r);
        assert!(!empty["xl/worksheets/sheet3.xml"].contains("<autoFilter"));
        let groups = Document::parse(&empty["xl/worksheets/sheet2.xml"]).unwrap();
        assert_eq!(value(&groups, "C2"), Some("0"));
    }

    #[test]
    fn escaping_and_excel_utf16_limits_survive_multiple_deflate_blocks() {
        let mut r = sample();
        r.groups[0].label = "👋".repeat(16384);
        assert!(export(&r).is_err());
        r.groups[0].label = "&".repeat(32767);
        r.groups[1].label = "\u{1} \u{ffff} <tag>\r\n_x005F_x1234_".into();
        let files = parts(&r);
        let groups = Document::parse(&files["xl/worksheets/sheet2.xml"]).unwrap();
        assert_eq!(value(&groups, "A2"), Some(r.groups[0].label.as_str()));
        assert_eq!(
            value(&groups, "A3"),
            Some("� � <tag>\r\n_x005F_x005F_x005F_x1234_")
        );
    }
}
