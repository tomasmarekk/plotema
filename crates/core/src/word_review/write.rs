//! An editable script, with a collapsed bookmark at each paragraph boundary.
//! Only the script paragraphs map back to source text. Printed context has
//! its own marks, so a change to a cue never becomes a dialogue edit.
use super::{Layout, chapters, context_mark, line_mark, revision_mark};
use crate::{
    Error::Invalid,
    Result,
    emphasis::{Emphasis, runs},
    model::{Kind, Project, Scene},
    office_package::{Archive, Part},
    screenplay,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::{collections::HashMap, fmt::Write as _};

const PACKAGE_LIMIT: usize = 8 * 1024 * 1024;
const PART_LIMIT: usize = 32 * 1024 * 1024;
const TOO_LARGE: &str = "Word review exceeds its size limit. Select fewer scenes";
const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>
</Types>"#;
const ROOT: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>"#;
const LINKS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/>
</Relationships>"#;
const FOOTER: &str = r#"<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:p><w:pPr><w:pStyle w:val="PageNumber"/></w:pPr>
<w:fldSimple w:instr="PAGE"><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>
</w:ftr>"#;
const STYLES: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
 <w:name w:val="Normal"/><w:qFormat/>
 <w:pPr><w:widowControl/><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr>
 <w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New" w:cs="Courier New"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="ReviewTitle">
 <w:name w:val="Review title"/><w:basedOn w:val="Normal"/><w:next w:val="SceneHeading"/><w:qFormat/>
 <w:pPr><w:keepLines/><w:pBdr><w:bottom w:val="single" w:sz="8" w:space="7" w:color="46706B"/></w:pBdr><w:spacing w:after="240"/></w:pPr>
 <w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/><w:b/><w:color w:val="254946"/><w:sz w:val="28"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="SceneHeading">
 <w:name w:val="Scene heading"/><w:basedOn w:val="Normal"/><w:next w:val="Action"/><w:qFormat/>
 <w:pPr><w:keepLines/><w:tabs><w:tab w:val="left" w:pos="0"/></w:tabs><w:spacing w:before="360"/><w:ind w:hanging="720"/><w:outlineLvl w:val="0"/></w:pPr>
 <w:rPr><w:b/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Action">
 <w:name w:val="Action"/><w:basedOn w:val="Normal"/><w:next w:val="Action"/><w:qFormat/>
 <w:pPr><w:spacing w:before="240"/></w:pPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Character">
 <w:name w:val="Character cue"/><w:basedOn w:val="Normal"/><w:next w:val="Dialogue"/><w:qFormat/>
 <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240"/><w:ind w:left="3168"/></w:pPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Dialogue">
 <w:name w:val="Dialogue"/><w:basedOn w:val="Normal"/><w:next w:val="Dialogue"/><w:qFormat/>
 <w:pPr><w:ind w:left="1440" w:right="2160"/></w:pPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Parenthetical">
 <w:name w:val="Parenthetical"/><w:basedOn w:val="Normal"/><w:next w:val="Dialogue"/><w:qFormat/>
 <w:pPr><w:ind w:left="2304" w:right="2736"/></w:pPr>
 <w:rPr><w:color w:val="415459"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Transition">
 <w:name w:val="Transition"/><w:basedOn w:val="Normal"/><w:next w:val="SceneHeading"/><w:qFormat/>
 <w:pPr><w:spacing w:before="240"/><w:jc w:val="right"/></w:pPr>
</w:style>
<w:style w:type="paragraph" w:styleId="PageNumber">
 <w:name w:val="Review page number"/><w:basedOn w:val="Normal"/>
 <w:pPr><w:jc w:val="right"/></w:pPr>
 <w:rPr><w:color w:val="415459"/><w:sz w:val="20"/></w:rPr>
</w:style>
</w:styles>"#;

const MANUSCRIPT: &str = r#"<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
<w:style w:type="paragraph" w:default="1" w:styleId="Normal">
 <w:name w:val="Normal"/><w:qFormat/>
 <w:pPr><w:widowControl/><w:spacing w:before="0" w:after="0" w:line="480" w:lineRule="auto"/></w:pPr>
 <w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="ReviewTitle">
 <w:name w:val="Review title"/><w:basedOn w:val="Normal"/><w:qFormat/>
 <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:after="240"/><w:jc w:val="center"/></w:pPr>
 <w:rPr><w:b/><w:sz w:val="30"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Heading1">
 <w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Prose"/><w:qFormat/>
 <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="480" w:after="240"/><w:jc w:val="center"/><w:outlineLvl w:val="0"/></w:pPr>
 <w:rPr><w:b/><w:sz w:val="28"/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="SceneBreak">
 <w:name w:val="Scene break"/><w:basedOn w:val="Normal"/><w:next w:val="Prose"/><w:qFormat/>
 <w:pPr><w:keepNext/><w:jc w:val="center"/></w:pPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Prose">
 <w:name w:val="Prose"/><w:basedOn w:val="Normal"/><w:next w:val="Prose"/><w:qFormat/>
 <w:pPr><w:ind w:firstLine="720"/></w:pPr>
</w:style>
<w:style w:type="paragraph" w:styleId="Character">
 <w:name w:val="Character cue"/><w:basedOn w:val="Normal"/><w:next w:val="Prose"/><w:qFormat/>
 <w:pPr><w:keepNext/></w:pPr><w:rPr><w:i/></w:rPr>
</w:style>
<w:style w:type="paragraph" w:styleId="PageNumber">
 <w:name w:val="Review page number"/><w:basedOn w:val="Normal"/>
 <w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:jc w:val="right"/></w:pPr>
</w:style>
</w:styles>"#;

pub(super) fn document(
    project: &Project,
    scenes: &[&Scene],
    a4: bool,
    layout: Layout,
) -> Result<String> {
    let first = scenes
        .first()
        .and_then(|scene| project.scenes.iter().position(|s| s.id == scene.id))
        .ok_or(Invalid("Select a scene range for review"))?;
    let manuscript = layout == Layout::Manuscript;
    if manuscript && !scenes.iter().any(|s| layout.includes(s)) {
        return Err(Invalid("Select manuscript scenes with text"));
    }
    let mark = revision_mark(project, scenes, layout);
    if mark.len() > 40 {
        return Err(Invalid("Revision exceeds Word bookmark length"));
    }
    let mut zip = Archive::new(PACKAGE_LIMIT, PART_LIMIT, TOO_LARGE);
    for (name, xml) in [
        ("[Content_Types].xml", TYPES),
        ("_rels/.rels", ROOT),
        ("word/_rels/document.xml.rels", LINKS),
        (
            "word/styles.xml",
            if manuscript { MANUSCRIPT } else { STYLES },
        ),
        ("word/footer1.xml", FOOTER),
    ] {
        zip.part(name, |p| p.write(xml))?;
    }
    zip.part("word/document.xml", |part| {
        part.write(r#"<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>"#)?;
        let mut writer = Writer {
            part,
            xml: String::new(),
            // Reserve room for the document root, body and final section.
            nodes: 8,
            attributes: 16,
        };
        writer.paragraph(Paragraph {
            id: 0,
            name: mark,
            style: "ReviewTitle",
            text: &format!("{}  ·  Revision {}", project.title, project.revision),
            emphasis: &[],
            page_break: false,
            keep_next: false,
        })?;
        walk(project, scenes, first, layout, |p| writer.paragraph(p))?;
        part.write(r#"<w:sectPr><w:footerReference w:type="default" r:id="rId2"/>"#)?;
        part.write(if a4 {
            r#"<w:pgSz w:w="11906" w:h="16838"/>"#
        } else {
            r#"<w:pgSz w:w="12240" w:h="15840"/>"#
        })?;
        part.write(if manuscript {
            r#"<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>"#
        } else {
            r#"<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="2160" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>"#
        })
    })?;
    Ok(STANDARD.encode(zip.finish()?))
}

pub(super) fn expected(
    project: &Project,
    scenes: &[&Scene],
    first: usize,
    layout: Layout,
) -> Result<Vec<String>> {
    let mut names = Vec::new();
    walk(project, scenes, first, layout, |p| {
        names.push(p.name);
        Ok(())
    })?;
    Ok(names)
}

struct Paragraph<'a> {
    id: usize,
    name: String,
    style: &'static str,
    text: &'a str,
    emphasis: &'a [Emphasis],
    page_break: bool,
    keep_next: bool,
}

/// Reconstruct the same ordered bookmarks on return without serializing XML
/// or retaining repeated cast names. The title mark is checked separately.
fn walk(
    project: &Project,
    scenes: &[&Scene],
    first: usize,
    layout: Layout,
    mut emit: impl FnMut(Paragraph<'_>) -> Result<()>,
) -> Result<()> {
    let mut id = 0;
    let mut bytes = 0;
    let mut paragraph =
        |style, text: &str, emphasis: &[Emphasis], mark: Option<String>, page_break, keep_next| {
            id += 1;
            bytes += text.len();
            if id > 300_000 || bytes > PART_LIMIT {
                return Err(Invalid(TOO_LARGE));
            }
            emit(Paragraph {
                id,
                name: mark.unwrap_or_else(|| context_mark(id, text)),
                style,
                text,
                emphasis,
                page_break,
                keep_next,
            })
        };
    let names: HashMap<_, _> = project
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect();
    let chapters = chapters::index(layout, project);
    let mut previous = None;
    let mut started = false;
    for (index, scene) in scenes.iter().enumerate() {
        let manuscript = layout == Layout::Manuscript;
        if manuscript && !layout.includes(scene) {
            continue;
        }
        let speeches = screenplay::runs(scene);
        if manuscript {
            let chapter = chapters.get(scene.id.as_str());
            if let Some(heading) = chapter.filter(|_| chapter != previous) {
                paragraph("Heading1", heading.title, &[], None, started, true)?;
            } else if started {
                // Move an opening break up to the separator. Chapter headings
                // already start a new page and excerpts start under the title.
                let opening_break = speeches.first().is_some_and(|speech| {
                    scene.blocks[speech.range.clone()]
                        .split_inclusive(|b| b.kind == Kind::Dialogue)
                        .next()
                        .is_some_and(|group| group.iter().any(|b| b.page_break_before))
                });
                let new_page = scene.page_break_before || opening_break;
                paragraph("SceneBreak", "#", &[], None, new_page, true)?;
            }
            previous = chapter;
            started = true;
        } else {
            let ordinal = first + index + 1;
            let number = scene
                .production_number
                .clone()
                .unwrap_or_else(|| format!("{ordinal:02}"));
            let heading = if scene.omitted || !scene.heading.trim().is_empty() {
                format!(
                    "{number}\t{}",
                    screenplay::heading(scene, true).trim().to_uppercase()
                )
            } else {
                // A missing public heading must not expose the working title.
                format!("SCENE {number}")
            };
            paragraph(
                "SceneHeading",
                &heading,
                &[],
                None,
                scene.page_break_before,
                !scene.omitted && !scene.blocks.is_empty(),
            )?;
            if scene.omitted {
                continue;
            }
        }
        // Dual dialogue is linear here. Both speakers keep independent,
        // editable paragraphs in the exact order of the stored screenplay.
        for speech in speeches {
            let opening = manuscript && speech.range.start == 0;
            let blocks = &scene.blocks[speech.range];
            let cue = names
                .get(speech.speaker)
                .filter(|_| {
                    blocks
                        .iter()
                        .any(|b| b.kind == Kind::Dialogue && !b.text.trim().is_empty())
                })
                .map(|name| {
                    let cue = screenplay::cue_label(name.trim(), speech.extension);
                    if manuscript {
                        cue.to_string()
                    } else {
                        cue.to_uppercase()
                    }
                });
            // A requested page break on speech brings the cue and preceding
            // parentheticals along, as in the screenplay compositor.
            for (index, group) in blocks
                .split_inclusive(|b| b.kind == Kind::Dialogue)
                .enumerate()
            {
                let mut page_break =
                    (!opening || index != 0) && group.iter().any(|b| b.page_break_before);
                if (index == 0 || page_break)
                    && let Some(name) = &cue
                {
                    paragraph("Character", name, &[], None, page_break, true)?;
                    page_break = false;
                }
                for block in group {
                    let style = match block.kind {
                        Kind::Action => "Action",
                        Kind::Dialogue => "Dialogue",
                        Kind::Parenthetical => "Parenthetical",
                        Kind::Transition => "Transition",
                    };
                    paragraph(
                        if manuscript { "Prose" } else { style },
                        &block.text,
                        &block.emphasis,
                        Some(line_mark(project, block)),
                        page_break,
                        block.kind == Kind::Parenthetical
                            && group.last().is_some_and(|b| b.kind == Kind::Dialogue),
                    )?;
                    page_break = false;
                }
            }
        }
    }
    Ok(())
}

struct Writer<'a, 'b> {
    part: &'a mut Part<'b>,
    xml: String,
    nodes: usize,
    attributes: usize,
}

impl Writer<'_, '_> {
    fn paragraph(&mut self, p: Paragraph<'_>) -> Result<()> {
        let Paragraph {
            id,
            name,
            style,
            text,
            emphasis,
            page_break,
            keep_next,
        } = p;
        write!(self.xml, r#"<w:p><w:pPr><w:pStyle w:val="{style}"/>"#).unwrap();
        if keep_next {
            self.xml.push_str("<w:keepNext/>");
        }
        if page_break {
            self.xml.push_str("<w:pageBreakBefore/>");
        }
        write!(
            self.xml,
            r#"</w:pPr><w:bookmarkStart w:id="{id}" w:name="{name}"/><w:bookmarkEnd w:id="{id}"/>"#
        )
        .unwrap();
        let mut after_cr = false;
        for (segment, span) in runs(text, emphasis) {
            self.xml.push_str("<w:r>");
            if span.bold || span.italic || span.underline {
                self.xml.push_str("<w:rPr>");
                if span.bold {
                    self.xml.push_str("<w:b/><w:bCs/>");
                }
                if span.italic {
                    self.xml.push_str("<w:i/><w:iCs/>");
                }
                if span.underline {
                    self.xml.push_str(r#"<w:u w:val="single"/>"#);
                }
                self.xml.push_str("</w:rPr>");
            }
            let mut in_text = false;
            for c in segment.chars() {
                if self.xml.len() >= 16 * 1024 {
                    self.flush()?;
                }
                // A CRLF can straddle two emphasis spans.
                let paired = after_cr && c == '\n';
                after_cr = c == '\r';
                if paired {
                    continue;
                }
                if matches!(c, '\t' | '\r' | '\n') {
                    if in_text {
                        self.xml.push_str("</w:t>");
                        in_text = false;
                    }
                    self.xml
                        .push_str(if c == '\t' { "<w:tab/>" } else { "<w:br/>" });
                    continue;
                }
                if !in_text {
                    self.xml.push_str(r#"<w:t xml:space="preserve">"#);
                    in_text = true;
                }
                match c {
                    '<' => self.xml.push_str("&lt;"),
                    '>' => self.xml.push_str("&gt;"),
                    '&' => self.xml.push_str("&amp;"),
                    '\u{0}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => {
                        return Err(Invalid(
                            "The screenplay contains a character unsupported in Word",
                        ));
                    }
                    _ => self.xml.push(c),
                }
            }
            if in_text {
                self.xml.push_str("</w:t>");
            }
            self.xml.push_str("</w:r>");
        }
        self.xml.push_str("</w:p>");
        self.flush()
    }

    fn flush(&mut self) -> Result<()> {
        // Mirror the limits of the review reader. Each start tag is one
        // node, and each w:t adds one text node. Tags never span flushes.
        self.nodes += self.xml.matches("<w:").count() + self.xml.matches("<w:t ").count();
        self.attributes += self.xml.matches('=').count();
        if self.nodes > 1_000_000 || self.attributes > 1_000_000 {
            return Err(Invalid(TOO_LARGE));
        }
        self.part.write(&self.xml)?;
        self.xml.clear();
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::office_package::unpack_xml;
    use roxmltree::{Document, Node};
    use serde_json::json;
    use std::collections::{BTreeMap, HashSet};

    const W: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

    fn sample() -> Project {
        let project: Project = serde_json::from_value(json!({
            "id":"private-project","revision":42,"updatedAt":7,
            "title":"One & <Two>","titlePage":{"contact":"private contact"},
            "characters":[
                {"id":"private-a","name":"Anne","description":"private bio","color":"#000000"},
                {"id":"private-b","name":"Brian","description":"","color":"#ffffff"}
            ],
            "scenes":[
                {"id":"s1","title":"private title","heading":"OUTSIDE THE EXCERPT","synopsis":"",
                 "notes":"","status":"draft","blocks":[],"choices":[]},
                {"id":"s2","title":"private title","heading":"INT. Office - Day #7#",
                 "synopsis":"private synopsis","notes":"private notes","status":"draft",
                 "blocks":[
                    {"id":"private-1","kind":"action","speaker":"","text":"  A & <B>\t👋 \n  ",
                     "emphasis":[{"start":10,"end":12,"bold":true,"italic":true,"underline":true}]},
                    {"id":"private-2","kind":"parenthetical","speaker":"","text":"whispering"},
                    {"id":"private-3","kind":"dialogue","speaker":"private-a","text":"First",
                     "meta":{"direction":"private direction","assignee":"private assignee"}},
                    {"id":"private-4","kind":"dialogue","speaker":"private-a","text":"Second"},
                    {"id":"private-5","kind":"dialogue","speaker":"private-b","text":"Third","dualWith":"private-4"},
                    {"id":"private-6","kind":"transition","speaker":"","text":"Cut to:","pageBreakBefore":true},
                    {"id":"private-7","kind":"action","speaker":"","text":""}
                 ],"choices":[{"id":"private-choice","label":"private route","target":"s1","condition":"","effect":""}]},
                {"id":"s3","title":"private title","productionNumber":"03A","omitted":true,
                 "heading":"private heading","synopsis":"","notes":"","status":"review","pageBreakBefore":true,
                 "blocks":[{"id":"private-8","kind":"action","speaker":"","text":"private scene"}],"choices":[]},
                {"id":"s4","title":"private title","heading":"","synopsis":"","notes":"",
                 "status":"draft","blocks":[],"choices":[]}
            ]
        })).unwrap();
        project.validate().unwrap();
        project
    }

    fn parts(project: &Project, a4: bool) -> BTreeMap<String, String> {
        let scenes = project.scenes[1..].iter().collect::<Vec<_>>();
        let data = STANDARD
            .decode(document(project, &scenes, a4, Layout::Screenplay).unwrap())
            .unwrap();
        assert_eq!(&data[30..49], b"[Content_Types].xml");
        let files = unpack_xml(&data);
        assert_eq!(files.len(), 6);
        for xml in files.values() {
            assert!(!xml.to_lowercase().contains("private"));
            assert!(!xml.contains("OUTSIDE THE EXCERPT"));
        }
        files
    }

    fn visible(p: Node<'_, '_>) -> String {
        let mut text = String::new();
        for n in p.descendants().filter(Node::is_element) {
            match n.tag_name().name() {
                "t" => text.push_str(n.text().unwrap()),
                "tab" => text.push('\t'),
                "br" => text.push('\n'),
                _ => {}
            }
        }
        text
    }

    #[test]
    fn style_links_footers_and_page_dimensions_are_native_word_parts() {
        let project = sample();
        for (a4, width, height) in [(true, "11906", "16838"), (false, "12240", "15840")] {
            let files = parts(&project, a4);
            assert!(files["_rels/.rels"].contains("word/document.xml"));
            let links = &files["word/_rels/document.xml.rels"];
            assert!(links.contains("styles.xml") && links.contains("footer1.xml"));
            assert!(files["word/footer1.xml"].contains(r#"<w:fldSimple w:instr="PAGE">"#));
            let style_doc = Document::parse(&files["word/styles.xml"]).unwrap();
            let styles: HashSet<_> = style_doc
                .descendants()
                .filter_map(|n| n.attribute((W, "styleId")))
                .collect();
            let doc = Document::parse(&files["word/document.xml"]).unwrap();
            for style in doc.descendants().filter(|n| n.has_tag_name((W, "pStyle"))) {
                assert!(styles.contains(style.attribute((W, "val")).unwrap()));
            }
            let size = doc
                .descendants()
                .find(|n| n.has_tag_name((W, "pgSz")))
                .unwrap();
            assert_eq!(size.attribute((W, "w")), Some(width));
            assert_eq!(size.attribute((W, "h")), Some(height));
            assert_eq!(
                doc.descendants()
                    .filter(|n| n.has_tag_name((W, "pageBreakBefore")))
                    .count(),
                2
            );
            assert!(!doc.descendants().any(|n| n.has_tag_name((W, "tbl"))));
        }
    }

    #[test]
    fn collapsed_marks_distinguish_source_from_cues_and_never_annotate_omitted_body() {
        let project = sample();
        let files = parts(&project, false);
        let xml = &files["word/document.xml"];
        let doc = Document::parse(xml).unwrap();
        let mut names = HashSet::new();
        let mut actual = vec![];
        let mut blocks = project.scenes[1].blocks.iter();
        for (i, p) in doc
            .descendants()
            .filter(|n| n.has_tag_name((W, "p")))
            .enumerate()
        {
            let mut children = p.children().filter(Node::is_element);
            let props = children.next().unwrap();
            let start = children.next().unwrap();
            let end = children.next().unwrap();
            assert!(props.has_tag_name((W, "pPr")));
            assert!(start.has_tag_name((W, "bookmarkStart")));
            assert!(end.has_tag_name((W, "bookmarkEnd")));
            assert!(children.all(|n| n.has_tag_name((W, "r"))));
            assert_eq!(
                start
                    .attribute((W, "id"))
                    .unwrap()
                    .parse::<usize>()
                    .unwrap(),
                i
            );
            assert_eq!(start.attribute((W, "id")), end.attribute((W, "id")));
            let name = start.attribute((W, "name")).unwrap();
            assert!(names.insert(name) && name.len() <= 40);
            let text = visible(p);
            let style = props
                .first_element_child()
                .unwrap()
                .attribute((W, "val"))
                .unwrap();
            let expected = match style {
                "ReviewTitle" => revision_mark(
                    &project,
                    &project.scenes[1..].iter().collect::<Vec<_>>(),
                    Layout::Screenplay,
                ),
                "SceneHeading" | "Character" => context_mark(i, &text),
                _ => {
                    let block = blocks.next().unwrap();
                    assert_eq!(text, block.text);
                    line_mark(&project, block)
                }
            };
            assert_eq!(name, expected);
            actual.push(text);
        }
        assert!(blocks.next().is_none());
        assert_eq!(
            actual,
            [
                "One & <Two>  ·  Revision 42",
                "02\tINT. OFFICE - DAY",
                "  A & <B>\t👋 \n  ",
                "ANNE",
                "whispering",
                "First",
                "Second",
                "BRIAN",
                "Third",
                "Cut to:",
                "",
                "03A\tOMITTED",
                "SCENE 04"
            ]
        );
        let styled = doc
            .descendants()
            .find(|n| n.text() == Some("👋"))
            .unwrap()
            .parent()
            .unwrap();
        for tag in ["b", "i", "u"] {
            assert!(styled.descendants().any(|n| n.has_tag_name((W, tag))));
        }
        assert!(xml.contains(r#"<w:t xml:space="preserve">  A &amp; &lt;B&gt;</w:t><w:tab/>"#));
    }

    #[test]
    fn expected_marks_match_the_real_return_including_context_and_forced_recues() {
        let mut project = sample();
        project.scenes[1].blocks[3].page_break_before = true;
        let scenes = project.scenes[1..].iter().collect::<Vec<_>>();
        let data = document(&project, &scenes, false, Layout::Screenplay).unwrap();
        let returned = crate::word_review::read::document(&data).unwrap();
        assert_eq!(
            returned.revision,
            revision_mark(&project, &scenes, Layout::Screenplay)
        );
        assert_eq!(returned.unlinked, 0);
        assert!(returned.lines.iter().all(|l| !l.unsupported));
        assert_eq!(
            expected(&project, &scenes, 1, Layout::Screenplay).unwrap(),
            returned
                .lines
                .into_iter()
                .map(|l| l.mark)
                .collect::<Vec<_>>()
        );
    }

    #[test]
    fn break_on_dialogue_carries_its_cue_and_parenthetical_across_the_page() {
        let mut project = sample();
        project.scenes[1].blocks[2].page_break_before = true;
        let files = parts(&project, false);
        let doc = Document::parse(&files["word/document.xml"]).unwrap();
        let page_starts = doc
            .descendants()
            .filter(|n| n.has_tag_name((W, "p")))
            .filter(|p| {
                p.descendants()
                    .any(|n| n.has_tag_name((W, "pageBreakBefore")))
            })
            .map(visible)
            .collect::<Vec<_>>();
        assert_eq!(page_starts, ["ANNE", "Cut to:", "03A\tOMITTED"]);
    }

    #[test]
    fn line_endings_across_styles_and_large_runs_round_trip_without_silent_substitution() {
        let mut project = sample();
        let long = "&<a> ".repeat(20_000);
        let block = &mut project.scenes[1].blocks[0];
        block.text = format!("A\r\nB\rC\n\n\t{long}");
        block.emphasis = vec![Emphasis {
            start: 0,
            end: 2,
            bold: true,
            ..Default::default()
        }];
        let files = parts(&project, true);
        let doc = Document::parse(&files["word/document.xml"]).unwrap();
        let action = doc
            .descendants()
            .filter(|n| n.has_tag_name((W, "p")))
            .nth(2)
            .unwrap();
        assert_eq!(visible(action), format!("A\nB\nC\n\n\t{long}"));
        project.scenes[1].blocks[0].text.push('\u{0}');
        assert!(document(&project, &[&project.scenes[1]], true, Layout::Screenplay).is_err());
    }

    #[test]
    fn highly_compressible_runs_cannot_exceed_importer_bounds() {
        let mut project = sample();
        project.scenes[1].blocks[0].text = "=".repeat(1_000_000);
        assert!(matches!(
            document(&project, &[&project.scenes[1]], true, Layout::Screenplay),
            Err(Invalid(TOO_LARGE))
        ));
    }
}
