//! Stream literal SpreadsheetML cells with shared styles and frozen headers.
use crate::{
    Error::Invalid,
    Result,
    office_package::{Archive, Part},
};
use std::fmt::Write as _;

const ROOT: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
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
<cellXfs count="11">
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
<xf numFmtId="49" fontId="0" fillId="3" borderId="0" xfId="0" applyNumberFormat="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>
</cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>"##;

pub(crate) fn start(zip: &mut Archive, types: &str, book: &str, links: &str) -> Result<()> {
    for (name, xml) in [
        ("[Content_Types].xml", types),
        ("_rels/.rels", ROOT),
        ("xl/workbook.xml", book),
        ("xl/_rels/workbook.xml.rels", links),
        ("xl/styles.xml", STYLES),
    ] {
        zip.part(name, |p| p.write(xml))?;
    }
    Ok(())
}

pub(crate) enum Cell<'a> {
    Text(&'a str),
    Wrap(&'a str),
    Label(&'a str),
    Number(i64),
    Count(usize),
    Alert(usize),
    Seconds(i64),
    Flag(bool),
    Blank,
    Entry,
    Editable(&'a str),
}
use Cell::*;

// The worksheet schemas above fit within A–Z. Only the current row lives
// uncompressed while the streaming writer produces a ZIP member.
pub(crate) struct Sheet<'a, 'b> {
    part: &'a mut Part<'b>,
    xml: String,
    row: usize,
    columns: usize,
    pub(crate) total: bool,
}
impl<'a, 'b> Sheet<'a, 'b> {
    pub(crate) fn start(
        part: &'a mut Part<'b>,
        columns: &[(&str, u8)],
        frozen: u8,
    ) -> Result<Self> {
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

    pub(crate) fn row(&mut self, values: &[Cell], height: u8) -> Result<()> {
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
                Entry | Editable(_) => 10,
                Label(_) => 9,
                Wrap(_) => 7,
                Alert(count) if *count > 0 => 8,
                Count(_) | Alert(_) => 3,
                Seconds(_) => 4,
                _ => 0,
            };
            write!(xml, r#"<c r="{col}{n}" s="{style}""#).unwrap();
            match value {
                Text(s) | Wrap(s) | Label(s) | Editable(s) => {
                    xml.push_str(r#" t="inlineStr"><is><t xml:space="preserve">"#);
                    literal(xml, s)?;
                    xml.push_str("</t></is></c>");
                }
                Count(v) | Alert(v) => write!(xml, "><v>{v}</v></c>").unwrap(),
                Number(v) => write!(xml, "><v>{v}</v></c>").unwrap(),
                Seconds(ms) => write!(xml, "><v>{}.{:03}</v></c>", ms / 1000, ms % 1000).unwrap(),
                Flag(v) => write!(xml, r#" t="b"><v>{}</v></c>"#, u8::from(*v)).unwrap(),
                Blank | Entry => xml.push_str("/>"),
            }
        }
        xml.push_str("</row>");
        self.part.write(xml)
    }

    pub(crate) fn end(self, filter_rows: Option<usize>) -> Result<()> {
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
        return Err(Invalid("A cell value exceeds the Excel cell limit"));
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
