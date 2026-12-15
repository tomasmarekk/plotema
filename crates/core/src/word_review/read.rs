//! Read the main story of a returned Word script. No package part is extracted
//! to disk and no relationship, field, macro or linked content is evaluated.
use crate::{Error::Invalid, Result};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use miniz_oxide::inflate::{
    TINFLStatus,
    core::{
        DecompressorOxide, decompress, inflate_flags::TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF,
    },
};
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::HashSet;

const PACKAGE: usize = 8 * 1024 * 1024;
const XML: usize = 32 * 1024 * 1024;
const BAD_ZIP: &str = "Invalid or unsupported Word package";
const BAD_XML: &str = "Invalid or unsupported Word document";
const BAD_MARK: &str = "Missing or ambiguous review bookmarks";
const WORD: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";

#[derive(Debug, Default)]
pub(super) struct Returned {
    pub(super) revision: String,
    pub(super) lines: Vec<Line>,
    pub(super) unlinked: usize,
    pub(super) comments: bool,
}

#[derive(Debug, Default)]
pub(super) struct Line {
    pub(super) mark: String,
    pub(super) text: String,
    pub(super) tracked: bool,
    pub(super) unsupported: bool,
}

pub(super) fn document(data: &str) -> Result<Returned> {
    if data.len() > PACKAGE.div_ceil(3) * 4 {
        return Err(Invalid(BAD_ZIP));
    }
    let archive = STANDARD.decode(data).map_err(|_| Invalid(BAD_ZIP))?;
    let (xml, comments) = package(&archive)?;
    drop(archive);
    let text = std::str::from_utf8(&xml).map_err(|_| Invalid(BAD_XML))?;
    body(text, comments)
}

// Offsets below are relative to records whose fixed-size headers we already
// checked. Variable-length reads are always bounded by the containing record.
fn short(record: &[u8], at: usize) -> usize {
    u16::from_le_bytes([record[at], record[at + 1]]) as usize
}

fn long(record: &[u8], at: usize) -> usize {
    u32::from_le_bytes(record[at..at + 4].try_into().unwrap()) as usize
}

struct Part<'a> {
    compressed: &'a [u8],
    deflated: bool,
    size: usize,
    crc: u32,
}

impl Part<'_> {
    fn read(self) -> Result<Vec<u8>> {
        if self.size == 0 || self.size > XML {
            return Err(Invalid(BAD_ZIP));
        }
        let bytes = if self.deflated {
            // One spare byte distinguishes an exact fit from a stream that
            // would continue expanding beyond the declared size.
            let mut out = vec![0; self.size + 1];
            let (status, used, written) = decompress(
                &mut DecompressorOxide::new(),
                self.compressed,
                &mut out,
                0,
                TINFL_FLAG_USING_NON_WRAPPING_OUTPUT_BUF,
            );
            if status != TINFLStatus::Done || used != self.compressed.len() || written != self.size
            {
                return Err(Invalid(BAD_ZIP));
            }
            out.truncate(self.size);
            out
        } else {
            self.compressed.to_vec()
        };
        if crc32fast::hash(&bytes) != self.crc {
            return Err(Invalid(BAD_ZIP));
        }
        Ok(bytes)
    }
}

// ZIP32 only. Match every central entry to its local record. Unused content
// (images, styles, comments, etc.) is never inflated, even for validation.
fn package(archive: &[u8]) -> Result<(Vec<u8>, bool)> {
    if !(22..=PACKAGE).contains(&archive.len()) {
        return Err(Invalid(BAD_ZIP));
    }
    let last = archive.len() - 22;
    let pos = (last.saturating_sub(65535)..=last)
        .rev()
        .find(|&at| {
            archive[at..].starts_with(b"PK\x05\x06") && short(archive, at + 20) == last - at
        })
        .ok_or(Invalid(BAD_ZIP))?;
    let end = &archive[pos..];
    let entries = short(end, 10);
    let start = long(end, 16);
    if long(end, 4) != 0
        || !(1..=4096).contains(&entries)
        || entries != short(end, 8)
        || start > pos
        || long(end, 12) != pos - start
    {
        return Err(Invalid(BAD_ZIP));
    }
    let local = &archive[..start];
    let mut directory = &archive[start..pos];
    let mut names = HashSet::new();
    let mut records = Vec::with_capacity(entries);
    let mut main = None;
    let mut comments = false;
    for _ in 0..entries {
        if directory.len() < 46
            || !directory.starts_with(b"PK\x01\x02")
            || short(directory, 34) != 0
        {
            return Err(Invalid(BAD_ZIP));
        }
        let length = short(directory, 28);
        let name = directory.get(46..46 + length).ok_or(Invalid(BAD_ZIP))?;
        if name.is_empty()
            || name.starts_with(b"/")
            || name.contains(&b'\\')
            || name.contains(&0)
            || name
                .split(|&v| v == b'/')
                .any(|v| matches!(v, b".." | b"."))
            || !names.insert(name.to_ascii_lowercase())
        {
            return Err(Invalid(BAD_ZIP));
        }
        let at = long(directory, 42);
        let bytes = local.get(at..).ok_or(Invalid(BAD_ZIP))?;
        let (part, size) = local_part(bytes, directory, name)?;
        records.push((at, at + size));
        if name == b"word/document.xml" {
            main = Some(part);
        } else if name.eq_ignore_ascii_case(b"word/comments.xml") {
            comments = true;
        }
        let skip = 46 + length + short(directory, 30) + short(directory, 32);
        directory = directory.get(skip..).ok_or(Invalid(BAD_ZIP))?;
    }
    records.sort_unstable();
    let mut next = 0;
    for (at, end) in records {
        if at != next {
            return Err(Invalid(BAD_ZIP));
        }
        next = end;
    }
    if next != start || !directory.is_empty() {
        return Err(Invalid(BAD_ZIP));
    }
    Ok((main.ok_or(Invalid(BAD_ZIP))?.read()?, comments))
}

fn local_part<'a>(local: &'a [u8], entry: &[u8], name: &[u8]) -> Result<(Part<'a>, usize)> {
    let flags = short(entry, 8);
    let method = short(entry, 10);
    let packed = long(entry, 20);
    let size = long(entry, 24);
    let descriptor = flags & 8 != 0;
    if local.len() < 30
        || !local.starts_with(b"PK\x03\x04")
        || flags & !0x80e != 0
        || !matches!(method, 0 | 8)
        || (method == 0 && packed != size)
        || size == u32::MAX as usize
        || short(local, 6) != flags
        || short(local, 8) != method
        || local.get(30..30 + short(local, 26)) != Some(name)
    {
        return Err(Invalid(BAD_ZIP));
    }
    for i in [14, 18, 22] {
        let value = long(local, i);
        if !(descriptor && value == 0) && value != long(entry, i + 2) {
            return Err(Invalid(BAD_ZIP));
        }
    }
    let start = 30 + name.len() + short(local, 28);
    let compressed = local
        .get(start..)
        .and_then(|b| b.get(..packed))
        .ok_or(Invalid(BAD_ZIP))?;
    let mut end = start + packed;
    if descriptor {
        // Streaming ZIP writers can omit the descriptor signature.
        let tail = &local[end..];
        if tail.starts_with(b"PK\x07\x08") && tail[4..].starts_with(&entry[16..28]) {
            end += 16;
        } else if tail.starts_with(&entry[16..28]) {
            end += 12;
        } else {
            return Err(Invalid(BAD_ZIP));
        }
    }
    Ok((
        Part {
            compressed,
            deflated: method == 8,
            size,
            crc: long(entry, 16) as u32,
        },
        end,
    ))
}

fn body(xml: &str, comments: bool) -> Result<Returned> {
    // Limit expensive attribute handling as well as the size of the DOM.
    // Attribute values cannot contain an unescaped '<'.
    if xml.len() > XML || xml.as_bytes().iter().filter(|&&b| b == b'=').count() > 1_000_000 {
        return Err(Invalid(BAD_XML));
    }
    for chunk in xml.split('<').skip(1) {
        if let Some((tag, _)) = chunk.rsplit_once('>')
            && (tag.len() > 16 * 1024 || tag.matches('=').count() > 192)
        {
            return Err(Invalid(BAD_XML));
        }
    }
    let doc = Document::parse_with_options(
        xml,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 1_000_000,
            ..Default::default()
        },
    )
    .map_err(|_| Invalid(BAD_XML))?;
    let root = doc.root_element();
    let ns = root.tag_name().namespace().ok_or(Invalid(BAD_XML))?;
    if !matches!(ns, WORD | STRICT) || !root.has_tag_name((ns, "document")) {
        return Err(Invalid(BAD_XML));
    }
    let mut bodies = root.children().filter(|n| n.has_tag_name((ns, "body")));
    let body = bodies.next().ok_or(Invalid(BAD_XML))?;
    if bodies.next().is_some() {
        return Err(Invalid(BAD_XML));
    }
    let mut result = Returned {
        comments,
        ..Default::default()
    };
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for n in body
        .descendants()
        .filter(|n| n.tag_name().namespace() == Some(ns))
    {
        match n.tag_name().name() {
            "commentReference" | "commentRangeStart" | "commentRangeEnd" => result.comments = true,
            "bookmarkStart" => {
                let name = n.attribute((ns, "name")).unwrap_or_default();
                if !name.starts_with("PlB")
                    && !name.starts_with("PlContext")
                    && !name.starts_with("PlR")
                {
                    continue;
                }
                let id = n.attribute((ns, "id")).ok_or(Invalid(BAD_MARK))?;
                if id.is_empty()
                    || id.len() > 64
                    || name.len() > 64
                    || !ids.insert(id)
                    || !names.insert(name)
                {
                    return Err(Invalid(BAD_MARK));
                }
            }
            _ => {}
        }
    }
    let mut scan = Scan {
        ns,
        ids,
        fields: 0,
        broken: false,
    };
    let mut seen = 0;
    for p in body.descendants().filter(|n| n.has_tag_name((ns, "p"))) {
        let native = p.parent() == Some(body);
        if !native {
            // Nested text boxes belong to a drawing, never to the manuscript.
            let mut parents = p.ancestors().skip(1).take(65);
            if parents.any(|a| a.has_tag_name((ns, "p"))) {
                continue;
            }
            if p.ancestors().nth(65).is_some() {
                return Err(Invalid(BAD_XML));
            }
        }
        let (mut line, marks) = scan.paragraph(p)?;
        line.unsupported |= !native;
        seen += marks.len();
        match marks.as_slice() {
            [] if !line.text.trim().is_empty() => {
                result.unlinked += 1;
                // Splitting a paragraph in an editor often leaves the bookmark
                // only on the first half. Never offer to apply that truncation.
                if let Some(previous) = result.lines.last_mut() {
                    previous.unsupported = true;
                }
            }
            [] => {}
            [mark] if mark.starts_with("PlR") && result.revision.is_empty() => {
                result.revision = mark.to_string();
            }
            [mark] if !mark.starts_with("PlR") => {
                line.mark = mark.to_string();
                result.lines.push(line);
            }
            many if !many.iter().any(|m| m.starts_with("PlR")) => {
                // A merge must not duplicate the combined text into two lines.
                result.lines.extend(many.iter().map(|m| Line {
                    mark: m.to_string(),
                    unsupported: true,
                    tracked: line.tracked,
                    ..Line::default()
                }));
            }
            _ => return Err(Invalid(BAD_MARK)),
        }
    }
    if result.revision.is_empty() || seen != names.len() {
        return Err(Invalid(BAD_MARK));
    }
    Ok(result)
}

struct Scan<'a> {
    ns: &'a str,
    ids: HashSet<&'a str>,
    fields: usize,
    broken: bool,
}

impl Scan<'_> {
    fn paragraph<'a>(&mut self, p: Node<'a, '_>) -> Result<(Line, Vec<&'a str>)> {
        let ns = self.ns;
        let mut line = Line {
            unsupported: self.fields != 0 || self.broken,
            tracked: self.broken,
            ..Line::default()
        };
        self.broken = false;
        let mut open = HashSet::new();
        let mut marks = Vec::new();
        for n in p
            .descendants()
            .filter(|n| n.tag_name().namespace() == Some(ns))
        {
            match n.tag_name().name() {
                "bookmarkStart" => {
                    let id = n.attribute((ns, "id")).unwrap_or_default();
                    if self.ids.contains(id) {
                        let name = n.attribute((ns, "name")).ok_or(Invalid(BAD_MARK))?;
                        open.insert(id);
                        marks.push(name);
                    }
                }
                "bookmarkEnd" => {
                    let id = n.attribute((ns, "id")).unwrap_or_default();
                    if self.ids.contains(id) && !open.remove(id) {
                        line.unsupported = true;
                    }
                }
                "ins" | "del" | "moveFrom" | "moveTo" => {
                    line.tracked = true;
                    // In the paragraph mark properties, deletion joins this
                    // paragraph to its successor. Insertion divides a former one.
                    if n.parent().is_some_and(|pr| {
                        pr.has_tag_name((ns, "rPr"))
                            && pr.parent().is_some_and(|p| p.has_tag_name((ns, "pPr")))
                    }) {
                        line.unsupported = true;
                        self.broken = true;
                    }
                }
                "delText" => line.tracked = true,
                "fldChar" => {
                    line.unsupported = true;
                    match n.attribute((ns, "fldCharType")) {
                        Some("begin") => self.fields += 1,
                        Some("end") => self.fields = self.fields.saturating_sub(1),
                        _ => {}
                    }
                }
                "fldSimple" | "instrText" | "drawing" | "pict" | "object" => {
                    line.unsupported = true
                }
                _ => {}
            }
        }
        line.unsupported |= !open.is_empty();
        visible(p, ns, &mut line, 0)?;
        Ok((line, marks))
    }
}

fn hidden(run: Node, ns: &str) -> bool {
    run.children()
        .filter(|n| n.has_tag_name((ns, "rPr")))
        .any(|pr| {
            pr.children().any(|n| {
                n.tag_name().namespace() == Some(ns)
                    && matches!(n.tag_name().name(), "vanish" | "webHidden" | "specVanish")
                    && !matches!(n.attribute((ns, "val")), Some("0" | "off" | "false"))
            })
        })
}

fn visible(parent: Node, ns: &str, line: &mut Line, depth: usize) -> Result<()> {
    if depth > 64 {
        return Err(Invalid(BAD_XML));
    }
    for n in parent.children().filter(Node::is_element) {
        if n.tag_name().namespace() != Some(ns) {
            line.unsupported = true;
            continue;
        }
        match n.tag_name().name() {
            "pPr"
            | "rPr"
            | "proofErr"
            | "bookmarkStart"
            | "bookmarkEnd"
            | "commentRangeStart"
            | "commentRangeEnd"
            | "commentReference"
            | "permStart"
            | "permEnd"
            | "lastRenderedPageBreak"
            | "del"
            | "delText" => {}
            "r" if hidden(n, ns) => line.unsupported = true,
            "r" | "ins" | "hyperlink" | "smartTag" => visible(n, ns, line, depth + 1)?,
            "moveFrom" => line.unsupported = true,
            "moveTo" => {
                line.unsupported = true;
                visible(n, ns, line, depth + 1)?;
            }
            "t" if parent.has_tag_name((ns, "r")) => {
                for part in n.children() {
                    if part.is_text() {
                        line.text.push_str(part.text().unwrap_or_default());
                    } else if part.is_element() {
                        line.unsupported = true;
                    }
                }
            }
            "tab" => line.text.push('\t'),
            "cr" => line.text.push('\n'),
            "br" if matches!(n.attribute((ns, "type")), None | Some("textWrapping")) => {
                line.text.push('\n')
            }
            "noBreakHyphen" => line.text.push('\u{2011}'),
            "softHyphen" => line.text.push('\u{ad}'),
            _ => line.unsupported = true,
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::office_package::Archive;

    const MAIN: &str = "word/document.xml";

    fn xml(rest: &str) -> String {
        format!(
            r#"<w:document xmlns:w="{WORD}"><w:body>
            <w:p><w:bookmarkStart w:id="0" w:name="PlR1_0_1_0123456789abcd"/>
                <w:bookmarkEnd w:id="0"/><w:r><w:t>Script</w:t></w:r></w:p>
            {rest}</w:body></w:document>"#
        )
    }

    fn line(n: usize, runs: &str) -> String {
        format!(
            r#"<w:p><w:bookmarkStart w:id="{n}" w:name="PlB{n:032x}"/>
            <w:bookmarkEnd w:id="{n}"/>{runs}</w:p>"#
        )
    }

    fn zip(parts: &[(&'static str, &str)]) -> Vec<u8> {
        let mut archive = Archive::new(PACKAGE, XML, "Fixture too large");
        for (name, value) in parts {
            archive.part(name, |p| p.write(value)).unwrap();
        }
        archive.finish().unwrap()
    }

    fn simple() -> Vec<u8> {
        zip(&[(MAIN, &xml(&line(1, "<w:r><w:t>Scene</w:t></w:r>")))])
    }

    #[test]
    fn final_wording_preserves_runs_breaks_and_whitespace() {
        let content = xml(r#"
            <w:p><w:bookmarkStart w:id="1" w:name="PlContext1_0123456789abcdef"/>
                <w:r><w:t>01</w:t><w:tab/><w:t>THE OFFICE</w:t></w:r>
                <w:bookmarkEnd w:id="1"/></w:p>
            <w:p><w:bookmarkStart w:id="2" w:name="PlB0123456789abcdef0123456789abcdef"/>
                <w:bookmarkStart w:id="3" w:name="_GoBack"/><w:bookmarkEnd w:id="3"/>
                <w:r><w:t xml:space="preserve">Try </w:t></w:r>
                <w:del><w:r><w:delText>again</w:delText><w:t>removed</w:t></w:r></w:del>
                <w:ins><w:r><w:rPr><w:i/></w:rPr><w:t>résumé &amp; ☀</w:t></w:r></w:ins>
                <w:r><w:br/><w:t>月</w:t><w:cr/><w:tab/><w:t>  </w:t></w:r>
                <w:bookmarkEnd w:id="2"/>
                <w:r><w:commentReference w:id="22"/></w:r></w:p>"#);
        let got = document(&STANDARD.encode(zip(&[(MAIN, &content)]))).unwrap();
        assert_eq!(got.revision, "PlR1_0_1_0123456789abcd");
        assert_eq!(got.unlinked, 0);
        assert!(got.comments);
        let [context, changed] = &got.lines[..] else {
            panic!()
        };
        assert_eq!(context.text, "01\tTHE OFFICE");
        assert!(!context.tracked && !context.unsupported);
        assert_eq!(changed.text, "Try résumé & ☀\n月\n\t  ");
        assert!(changed.tracked && !changed.unsupported);
        assert!(
            body(
                &content
                    .replace(WORD, STRICT)
                    .replace("w:", "x:")
                    .replace("xmlns:w", "xmlns:x"),
                false
            )
            .is_ok()
        );
    }

    #[test]
    fn no_hidden_instructions_comments_or_drawings_in_the_text() {
        let content = xml(&line(
            1,
            r#"
          <w:r><w:rPr><w:vanish w:val="false"/></w:rPr><w:t>Visible</w:t></w:r>
          <w:r><w:rPr><w:vanish/></w:rPr><w:t>hidden</w:t></w:r>
          <w:r><w:instrText>instruction</w:instrText></w:r>
          <w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>drawing</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r>
          <w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple>"#,
        ));
        let got = document(&STANDARD.encode(zip(&[
            ("word/comments.xml", "unread"),
            ("word/_rels/document.xml.rels", "unread"),
            (MAIN, &content),
        ])))
        .unwrap();
        assert!(got.comments && got.lines[0].unsupported);
        assert_eq!(got.unlinked, 0);
        assert_eq!(got.lines[0].text, "Visible");
    }

    #[test]
    fn structural_edits_block_both_neighbors_without_losing_other_edits() {
        for kind in ["ins", "del"] {
            let first = line(1, "").replace(
                "<w:p>",
                &format!("<w:p><w:pPr><w:rPr><w:{kind}/></w:rPr></w:pPr>"),
            );
            let second = line(2, "<w:r><w:t>Two</w:t></w:r>");
            let last = line(3, "<w:r><w:t>Three</w:t></w:r>");
            let got = body(&xml(&format!("{first}{second}{last}")), false).unwrap();
            assert!(got.lines[..2].iter().all(|l| l.unsupported && l.tracked));
            assert!(!got.lines[2].unsupported);
        }
        let split = xml(&format!(
            "{}<w:p><w:r><w:t>second half</w:t></w:r></w:p><w:p/>{}",
            line(1, "<w:r><w:t>first half</w:t></w:r>"),
            line(2, "")
        ));
        let got = body(&split, false).unwrap();
        assert_eq!(got.unlinked, 1);
        assert!(got.lines[0].unsupported && !got.lines[1].unsupported);

        let joined = (line(1, "") + &line(2, "")).replace("</w:p><w:p>", "");
        let got = body(&xml(&joined), false).unwrap();
        assert_eq!(got.lines.len(), 2);
        assert!(got.lines.iter().all(|l| l.unsupported));
    }

    #[test]
    fn crossing_marks_and_multi_paragraph_fields_are_never_actionable() {
        let content = xml(r#"<w:p><w:bookmarkStart w:id="9" w:name="PlBfirst"/></w:p>
            <w:p><w:bookmarkStart w:id="2" w:name="PlBsecond"/><w:bookmarkEnd w:id="2"/>
            <w:bookmarkEnd w:id="9"/></w:p>"#);
        let got = body(&content, false).unwrap();
        assert!(got.lines.iter().all(|l| l.unsupported));
        let parts = line(1, r#"<w:r><w:fldChar w:fldCharType="begin"/></w:r>"#)
            + &line(2, "<w:r><w:t>Field value</w:t></w:r>")
            + &line(3, r#"<w:r><w:fldChar w:fldCharType="end"/></w:r>"#)
            + &line(4, "");
        let got = body(&xml(&parts), false).unwrap();
        assert!(got.lines[..3].iter().all(|l| l.unsupported));
        assert!(!got.lines[3].unsupported);
    }

    #[test]
    fn rejects_dtd_wrong_namespace_deep_wrappers_and_ambiguous_marks() {
        let plain = xml("");
        assert!(body(&format!("<!DOCTYPE x [<!ENTITY x 'boom'>]>{plain}"), false).is_err());
        assert!(body(&plain.replace(WORD, "urn:not-word"), false).is_err());
        assert!(body(&plain.replace("PlR", "Ref"), false).is_err());
        let repeated = line(1, "") + &line(2, "").replace("02\"", "01\"");
        assert!(body(&xml(&repeated), false).is_err());
        let deep = "<w:ins>".repeat(1000) + &"</w:ins>".repeat(1000);
        assert!(body(&xml(&line(1, &deep)), false).is_err());
    }

    #[test]
    fn rejects_truncated_misdirected_encrypted_or_ambiguous_entries() {
        let file = simple();
        assert!(!document(&STANDARD.encode(&file)).unwrap().comments);
        for n in 0..file.len() {
            assert!(package(&file[..n]).is_err());
        }
        let dir = long(&file, file.len() - 6);
        for at in [
            0,
            6,
            8,
            14,
            18,
            22,
            26,
            28,
            30,
            dir,
            dir + 8,
            dir + 10,
            dir + 16,
            dir + 20,
            dir + 24,
            dir + 34,
            dir + 42,
            dir + 46,
            file.len() - 6,
        ] {
            let mut bad = file.clone();
            bad[at] ^= 1;
            assert!(package(&bad).is_err(), "byte {at}");
        }
        let mut encrypted = file;
        encrypted[6] = 1;
        encrypted[dir + 8] = 1;
        assert!(package(&encrypted).is_err());
        assert!(package(&zip(&[(MAIN, "one"), ("word/Document.xml", "two")])).is_err());
        assert!(package(&zip(&[(MAIN, "one"), ("../outside", "two")])).is_err());
        assert!(package(&zip(&[("word/other.xml", "no main part")])).is_err());
    }

    #[test]
    fn crc_output_length_and_caps_are_enforced_even_with_matching_headers() {
        let file = simple();
        let dir = long(&file, file.len() - 6);
        let size = long(&file, 22);
        for (at, v) in [
            (14, 0),
            (22, size - 1),
            (22, size + 1),
            (22, XML + 1),
            (22, u32::MAX as usize),
        ] {
            let mut bad = file.clone();
            for offset in [at, dir + at + 2] {
                bad[offset..offset + 4].copy_from_slice(&(v as u32).to_le_bytes());
            }
            assert!(package(&bad).is_err());
        }
        assert!(package(&vec![0; PACKAGE + 1]).is_err());
        assert!(document(&"A".repeat(PACKAGE.div_ceil(3) * 4 + 4)).is_err());
        assert!(document("invalid$").is_err());
    }

    #[test]
    fn accepts_streamed_stored_data_with_and_without_descriptor_signature() {
        let raw = xml(&line(1, "<w:r><w:t>script</w:t></w:r>"));
        for signature in [true, false] {
            let original = simple();
            let start = 30 + MAIN.len();
            let dir = long(&original, original.len() - 6);
            let mut file = original[..start].to_vec();
            file[6] = 8;
            file[8] = 0;
            file[14..26].fill(0);
            file.extend_from_slice(raw.as_bytes());
            if signature {
                file.extend_from_slice(b"PK\x07\x08");
            }
            let crc = crc32fast::hash(raw.as_bytes());
            for v in [crc, raw.len() as u32, raw.len() as u32] {
                file.extend_from_slice(&v.to_le_bytes());
            }
            let at = file.len();
            file.extend_from_slice(&original[dir..]);
            file[at + 8] = 8;
            file[at + 10] = 0;
            file.copy_within(at - 12..at, at + 16);
            let end = file.len() - 6;
            file[end..end + 4].copy_from_slice(&(at as u32).to_le_bytes());
            assert_eq!(
                document(&STANDARD.encode(&file)).unwrap().lines[0].text,
                "script"
            );
            file[at - 1] ^= 1;
            assert!(package(&file).is_err());
        }
    }
}
