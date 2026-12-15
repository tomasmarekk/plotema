//! Macro-free SpreadsheetML with three sheets. The exporter only receives
//! reporting data. Text is always a literal cell, never a formula or link.
use crate::{
    Error::Invalid,
    Result,
    workload::{Counts, Report},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use miniz_oxide::deflate::core::{
    CompressorOxide, TDEFLFlush, TDEFLStatus, compress_to_output, create_comp_flags_from_zip_params,
};
use std::fmt::Write as _;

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
const ROOT: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>"#;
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

const STYLES: &str = r##"<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.000"/></numFmts>
<fonts count="3">
<font><sz val="11"/><color rgb="FF1D3140"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font>
<font><b/><sz val="11"/><color rgb="FF124E55"/><name val="Calibri"/></font>
</fonts>
<fills count="5">
<fill><patternFill patternType="none"/></fill>
<fill><patternFill patternType="gray125"/></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FF173643"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFE7F3F4"/><bgColor indexed="64"/></patternFill></fill>
<fill><patternFill patternType="solid"><fgColor rgb="FFFFE6CC"/><bgColor indexed="64"/></patternFill></fill>
</fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="10">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="0" fontId="2" fillId="3" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="3" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>
<xf numFmtId="3" fontId="2" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
<xf numFmtId="164" fontId="2" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1"/>
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
<xf numFmtId="3" fontId="0" fillId="4" borderId="0" xfId="0" applyNumberFormat="1" applyFill="1"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0" applyFont="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"##;

pub(crate) fn export(report: &Report) -> Result<String> {
    let mut zip = Archive::default();
    for (name, xml) in [
        ("[Content_Types].xml", TYPES),
        ("_rels/.rels", ROOT),
        ("xl/workbook.xml", BOOK),
        ("xl/_rels/workbook.xml.rels", LINKS),
        ("xl/styles.xml", STYLES),
    ] {
        zip.part(name, |p| p.write(xml))?;
    }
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

enum Cell<'a> {
    Text(&'a str),
    Wrap(&'a str),
    Label(&'a str),
    Number(i64),
    Count(usize),
    Alert(usize),
    Seconds(i64),
    Flag(bool),
    Blank,
}
use Cell::*;

// The worksheet schemas above fit within A–Z. Only the current row lives
// uncompressed while the streaming writer produces a ZIP member.
struct Sheet<'a, 'b> {
    part: &'a mut Part<'b>,
    xml: String,
    row: usize,
    columns: usize,
    total: bool,
}
impl<'a, 'b> Sheet<'a, 'b> {
    fn start(part: &'a mut Part<'b>, columns: &[(&str, u8)], frozen: u8) -> Result<Self> {
        debug_assert!(columns.len() <= 26);
        let mut xml = String::from(
            r#"<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetPr><tabColor rgb="FF207B80"/></sheetPr><sheetViews><sheetView workbookViewId="0">"#,
        );
        if frozen == 0 {
            xml.push_str(
                r#"<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>"#,
            );
        } else {
            let start = char::from(b'A' + frozen);
            write!(xml,r#"<pane xSplit="{frozen}" ySplit="1" topLeftCell="{start}2" activePane="bottomRight" state="frozen"/>"#).unwrap();
        }
        xml.push_str(r#"</sheetView></sheetViews><sheetFormatPr defaultRowHeight="18"/><cols>"#);
        for (i, (_, width)) in columns.iter().enumerate() {
            let n = i + 1;
            write!(
                xml,
                r#"<col min="{n}" max="{n}" width="{width}" customWidth="1"/>"#
            )
            .unwrap();
        }
        xml.push_str("</cols><sheetData>");
        part.write(&xml)?;
        let mut sheet = Self {
            part,
            xml,
            row: 0,
            columns: columns.len(),
            total: false,
        };
        let headers: Vec<_> = columns.iter().map(|(name, _)| Text(name)).collect();
        sheet.row(&headers, 29)?;
        Ok(sheet)
    }

    fn row(&mut self, values: &[Cell], height: u8) -> Result<()> {
        debug_assert_eq!(values.len(), self.columns);
        self.row += 1;
        let n = self.row;
        let xml = &mut self.xml;
        xml.clear();
        write!(xml, r#"<row r="{n}""#).unwrap();
        if height > 0 {
            write!(xml, r#" ht="{height}" customHeight="1""#).unwrap();
        }
        xml.push('>');
        for (i, value) in values.iter().enumerate() {
            let col = char::from(b'A' + i as u8);
            let style = match value {
                _ if n == 1 => 1,
                Seconds(_) if self.total => 6,
                Count(_) | Alert(_) if self.total => 5,
                _ if self.total => 2,
                Label(_) => 9,
                Wrap(_) => 7,
                Alert(count) if *count > 0 => 8,
                Count(_) | Alert(_) => 3,
                Seconds(_) => 4,
                _ => 0,
            };
            write!(xml, r#"<c r="{col}{n}" s="{style}""#).unwrap();
            match value {
                Text(s) | Wrap(s) | Label(s) => {
                    xml.push_str(r#" t="inlineStr"><is><t xml:space="preserve">"#);
                    literal(xml, s)?;
                    xml.push_str("</t></is></c>");
                }
                Count(v) | Alert(v) => write!(xml, "><v>{v}</v></c>").unwrap(),
                Number(v) => write!(xml, "><v>{v}</v></c>").unwrap(),
                Seconds(ms) => write!(xml, "><v>{}.{:03}</v></c>", ms / 1000, ms % 1000).unwrap(),
                Flag(v) => write!(xml, r#" t="b"><v>{}</v></c>"#, u8::from(*v)).unwrap(),
                Blank => xml.push_str("/>"),
            }
        }
        xml.push_str("</row>");
        self.part.write(xml)
    }

    fn end(self, filter_rows: Option<usize>) -> Result<()> {
        self.part.write("</sheetData>")?;
        if let Some(rows) = filter_rows.filter(|n| *n > 0) {
            let end = char::from(b'A' + self.columns as u8 - 1);
            let filter = format!(r#"<autoFilter ref="A1:{end}{}"/>"#, rows + 1);
            self.part.write(&filter)?;
        }
        self.part.write("</worksheet>")
    }
}

fn literal(xml: &mut String, text: &str) -> Result<()> {
    if text.len() > 32767 && text.encode_utf16().count() > 32767 {
        return Err(Invalid("A workload label exceeds the Excel cell limit"));
    }
    for (i, c) in text.char_indices() {
        match c {
            '&' => xml.push_str("&amp;"),
            '<' => xml.push_str("&lt;"),
            '>' => xml.push_str("&gt;"),
            '\r' => xml.push_str("&#13;"),
            // Preserve literal Excel escape sequences, including overlapping ones.
            '_' if text.as_bytes().get(i + 1..i + 7).is_some_and(|b| {
                matches!(b[0], b'x' | b'X')
                    && b[1..5].iter().all(u8::is_ascii_hexdigit)
                    && b[5] == b'_'
            }) =>
            {
                xml.push_str("_x005F_")
            }
            '\u{fffe}' | '\u{ffff}' => xml.push('\u{fffd}'),
            '\t' | '\n' => xml.push(c),
            _ if c < ' ' => xml.push('\u{fffd}'),
            _ => xml.push(c),
        }
    }
    Ok(())
}

// ZIP32 with raw DEFLATE, fixed ASCII part names and 1980-01-01 timestamps.
// Patch local header sizes once each compressed stream finishes. Per-part and
// archive bounds keep all byte offsets well within 32 bits.
#[derive(Default)]
struct Archive {
    bytes: Vec<u8>,
    directory: Vec<u8>,
    count: u16,
}

struct Part<'a> {
    output: &'a mut Vec<u8>,
    encoder: CompressorOxide,
    crc: crc32fast::Hasher,
    size: usize,
}
impl Part<'_> {
    fn write(&mut self, xml: &str) -> Result<()> {
        if xml.len() > PART_LIMIT - self.size {
            return Err(Invalid(TOO_LARGE));
        }
        self.size += xml.len();
        self.crc.update(xml.as_bytes());
        self.compress(xml.as_bytes(), TDEFLFlush::None)
    }

    fn compress(&mut self, data: &[u8], flush: TDEFLFlush) -> Result<()> {
        let (status, used) = compress_to_output(&mut self.encoder, data, flush, |chunk| {
            if self.output.len() + chunk.len() > LIMIT {
                return false;
            }
            self.output.extend_from_slice(chunk);
            true
        });
        if used != data.len()
            || !matches!(
                (status, flush),
                (TDEFLStatus::Okay, TDEFLFlush::None) | (TDEFLStatus::Done, TDEFLFlush::Finish)
            )
        {
            return Err(Invalid(TOO_LARGE));
        }
        Ok(())
    }
}

impl Archive {
    fn part(
        &mut self,
        name: &'static str,
        emit: impl FnOnce(&mut Part) -> Result<()>,
    ) -> Result<()> {
        let offset = self.bytes.len();
        self.bytes.extend_from_slice(b"PK\x03\x04");
        // Version needed, flags, method, time, date.
        for value in [20u16, 0, 8, 0, 33] {
            self.bytes.extend_from_slice(&value.to_le_bytes());
        }
        self.bytes.extend_from_slice(&[0; 12]);
        self.bytes
            .extend_from_slice(&(name.len() as u16).to_le_bytes());
        self.bytes.extend_from_slice(&[0; 2]);
        self.bytes.extend_from_slice(name.as_bytes());
        let start = self.bytes.len();
        let mut part = Part {
            output: &mut self.bytes,
            encoder: CompressorOxide::new(create_comp_flags_from_zip_params(4, 0, 0)),
            crc: crc32fast::Hasher::new(),
            size: 0,
        };
        emit(&mut part)?;
        part.compress(&[], TDEFLFlush::Finish)?;
        let size = part.size as u32;
        let crc = part.crc.finalize();
        let compressed = (self.bytes.len() - start) as u32;
        let mut header = &mut self.bytes[offset + 14..offset + 26];
        for value in [crc, compressed, size] {
            header[..4].copy_from_slice(&value.to_le_bytes());
            header = &mut header[4..];
        }
        self.directory.extend_from_slice(b"PK\x01\x02");
        self.directory.extend_from_slice(&20u16.to_le_bytes());
        self.directory
            .extend_from_slice(&self.bytes[offset + 4..offset + 30]);
        self.directory.extend_from_slice(&[0; 10]); // no comments, attributes or disks
        self.directory
            .extend_from_slice(&(offset as u32).to_le_bytes());
        self.directory.extend_from_slice(name.as_bytes());
        self.count += 1;
        Ok(())
    }

    fn finish(mut self) -> Result<Vec<u8>> {
        let offset = self.bytes.len();
        if offset + self.directory.len() + 22 > LIMIT {
            return Err(Invalid(TOO_LARGE));
        }
        self.bytes.extend_from_slice(&self.directory);
        self.bytes.extend_from_slice(b"PK\x05\x06");
        for value in [0u16, 0, self.count, self.count] {
            self.bytes.extend_from_slice(&value.to_le_bytes());
        }
        self.bytes
            .extend_from_slice(&(self.directory.len() as u32).to_le_bytes());
        self.bytes.extend_from_slice(&(offset as u32).to_le_bytes());
        self.bytes.extend_from_slice(&[0; 2]);
        Ok(self.bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::workload::{Group, Line};
    use miniz_oxide::inflate::decompress_to_vec;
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
        let mut files = BTreeMap::new();
        let mut rest = bytes.as_slice();
        while rest.starts_with(b"PK\x03\x04") {
            let word = |n: usize| u32::from_le_bytes(rest[n..n + 4].try_into().unwrap());
            assert_eq!(rest[8], 8);
            let start = 30 + u16::from_le_bytes(rest[26..28].try_into().unwrap()) as usize;
            let name = std::str::from_utf8(&rest[30..start]).unwrap().to_string();
            let end = start + word(18) as usize;
            let content = decompress_to_vec(&rest[start..end]).unwrap();
            assert_eq!(word(14), crc32fast::hash(&content));
            assert_eq!(word(22) as usize, content.len());
            let xml = String::from_utf8(content).unwrap();
            assert!(!xml.contains("internal-key"));
            let doc = Document::parse(&xml).unwrap();
            assert!(
                !doc.descendants()
                    .any(|n| n.has_tag_name("f") || n.attribute("TargetMode").is_some())
            );
            assert!(files.insert(name, xml).is_none());
            rest = &rest[end..];
        }
        assert_eq!(files.len(), 8);
        assert!(rest.starts_with(b"PK\x01\x02"));
        assert!(rest[rest.len() - 22..].starts_with(b"PK\x05\x06"));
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
