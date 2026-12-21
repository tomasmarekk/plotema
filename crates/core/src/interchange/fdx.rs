mod review;
use super::*;
use crate::emphasis::{push, runs as text_runs};
pub(super) use review::Review;
use roxmltree::{Document, Node, ParsingOptions};
use std::fmt::Write;

fn text(paragraph: Node) -> String {
    styled_text(paragraph).0
}

// Neither the scene summary nor nested script notes belong in the text.
// An XML comment or CDATA boundary may split one Text into several nodes.
fn styled_text(paragraph: Node) -> (String, Vec<Emphasis>) {
    let mut value = String::new();
    let mut marks = Vec::new();
    let mut offset = 0;
    for run in paragraph.children().filter(|n| n.has_tag_name("Text")) {
        let mut mark = Emphasis {
            start: offset,
            ..Emphasis::default()
        };
        for token in run
            .attribute("Style")
            .unwrap_or_default()
            .split(|c: char| c == '+' || c == ',' || c.is_whitespace())
        {
            if token.eq_ignore_ascii_case("Bold") {
                mark.bold = true;
            } else if token.eq_ignore_ascii_case("Italic") {
                mark.italic = true;
            } else if token.eq_ignore_ascii_case("Underline") {
                mark.underline = true;
            }
        }
        for node in run.children().filter(|n| n.is_text()) {
            let part = node.text().unwrap_or_default();
            offset += part.encode_utf16().count();
            value.push_str(part);
        }
        mark.end = offset;
        push(&mut marks, mark);
    }
    (value, marks)
}

// Final Draft title pages are laid out paragraphs. Some writers add Type
// labels, others use only Center/Left/Right. Never read header or footer text.
fn title_page(root: Node, script: &mut Script) {
    let Some(content) = root
        .children()
        .find(|n| n.has_tag_name("TitlePage"))
        .and_then(|n| n.children().find(|c| c.has_tag_name("Content")))
    else {
        return;
    };
    let mut page = TitlePage::default();
    let mut title = String::new();
    let mut seen = HashSet::new();
    for p in content.children().filter(|n| n.has_tag_name("Paragraph")) {
        let value = text(p);
        let kind = p.attribute("Type").unwrap_or_default();
        let label = if kind.eq_ignore_ascii_case("Title") {
            "Title"
        } else if page.field_mut(kind).is_some() {
            kind
        } else {
            let trimmed = value.trim();
            if trimmed.is_empty() {
                continue;
            }
            match p.attribute("Alignment") {
                Some("Left") => "Contact",
                Some("Right") => "Draft Date",
                _ if title.is_empty() => "Title",
                _ => {
                    let lower = trimmed.to_ascii_lowercase();
                    if lower == "by" || lower.ends_with(" by") {
                        "Credit"
                    } else if lower.starts_with("based on") || !page.source.is_empty() {
                        "Source"
                    } else {
                        "Authors"
                    }
                }
            }
        };
        let to = if label == "Title" {
            &mut title
        } else {
            page.field_mut(label).expect("known title field")
        };
        if !seen.insert(label) || !to.is_empty() {
            to.push('\n');
        }
        to.push_str(&value);
    }
    if !title.trim().is_empty() {
        script.project.title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    if page.fields().iter().any(|(_, v)| !v.is_empty()) {
        script.project.title_page = Some(page);
    }
}

fn enabled(value: Option<&str>) -> bool {
    value.is_some_and(|s| {
        s.eq_ignore_ascii_case("yes") || s.eq_ignore_ascii_case("true") || s == "1"
    })
}

// Only direct script paragraphs can supply a side. ScriptNote, scene
// summaries and other embedded FDX content are never spoken lines.
fn read_dual(group: Node, script: &mut Script) -> Result<()> {
    let mut speaker = String::new();
    let mut characters = 0;
    let mut left_spoken = false;
    let mut interrupted = false;
    let mut right = None;
    script.page_break |= enabled(group.attribute("StartsNewPage"));
    for p in group.children().filter(|n| n.has_tag_name("Paragraph")) {
        let (value, marks) = styled_text(p);
        script.page_break |= enabled(p.attribute("StartsNewPage"));
        match p.attribute("Type") {
            Some("Character") => {
                characters += 1;
                if characters == 2 && left_spoken {
                    right = Some(script.next_block());
                }
                speaker = script.speaker(&value)?;
            }
            Some("Parenthetical") => {
                script.styled_block(Kind::Parenthetical, &speaker, value, marks)?
            }
            Some("Dialogue") => {
                left_spoken |= characters == 1 && !speaker.is_empty();
                script.styled_block(Kind::Dialogue, &speaker, value, marks)?;
            }
            Some("Action" | "General" | "Transition") => {
                // Keep visible paragraphs in reading order even in a malformed
                // group. Do not join the voices around an interruption.
                interrupted = true;
                speaker.clear();
                let kind = if p.attribute("Type") == Some("Transition") {
                    Kind::Transition
                } else {
                    Kind::Action
                };
                script.styled_block(kind, "", value, marks)?;
            }
            _ => {
                interrupted = true;
                continue;
            }
        }
        for note in notes(p) {
            script.note(&note)?;
        }
    }
    if !interrupted
        && characters == 2
        && let Some(start) = right
    {
        script.pair_right(start);
    }
    Ok(())
}

fn notes(p: Node<'_, '_>) -> impl Iterator<Item = String> {
    p.children()
        .filter(|n| n.has_tag_name("ScriptNote"))
        .flat_map(|n| n.children().filter(|line| line.has_tag_name("Paragraph")))
        .map(text)
}

fn read_paragraph(
    p: Node,
    script: &mut Script,
    speaker: &mut String,
    value: String,
    marks: Vec<Emphasis>,
) -> Result<()> {
    match p.attribute("Type") {
        Some("Scene Heading" | "Omitted Scene") => {
            speaker.clear();
            let properties = p.children().find(|n| n.has_tag_name("SceneProperties"));
            let number = p.attribute("Number").filter(|s| !s.is_empty());
            let alternate = properties
                .and_then(|n| n.attribute("Number"))
                .filter(|s| !s.is_empty());
            if number.is_some() && alternate.is_some() && number != alternate {
                return Err(Invalid(
                    "Conflicting production numbers in FDX scene heading",
                ));
            }
            let omitted = p.attribute("Type") == Some("Omitted Scene")
                || enabled(p.attribute("Omitted"))
                || properties.is_some_and(|n| enabled(n.attribute("Omitted")))
                || p.descendants().any(|n| n.has_tag_name("OmittedScene"));
            script.numbered_heading(&value, number.or(alternate), omitted)?;
            if !script.omitted()
                && let Some(properties) = properties
            {
                if let Some(title) = properties
                    .attribute("Title")
                    .filter(|s| !s.trim().is_empty())
                {
                    script.scene()?.title = title.into();
                }
                if let Some(summary) = properties.children().find(|n| n.has_tag_name("Summary")) {
                    script.scene()?.synopsis = summary
                        .children()
                        .filter(|n| n.has_tag_name("Paragraph"))
                        .map(text)
                        .collect::<Vec<_>>()
                        .join("\n");
                }
            }
        }
        Some("Character") => *speaker = script.speaker(&value)?,
        Some("Parenthetical") => script.styled_block(Kind::Parenthetical, speaker, value, marks)?,
        Some("Dialogue") => script.styled_block(Kind::Dialogue, speaker, value, marks)?,
        Some("Transition") => {
            speaker.clear();
            script.styled_block(Kind::Transition, "", value, marks)?;
        }
        _ if !value.trim().is_empty() => {
            speaker.clear();
            script.styled_block(Kind::Action, "", value, marks)?;
        }
        _ => {}
    }
    Ok(())
}

pub(super) fn read(
    input: &str,
    script: &mut Script,
    mut review: Option<&mut Review>,
) -> Result<()> {
    let doc = Document::parse_with_options(
        input,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: 350_000,
            ..Default::default()
        },
    )
    .map_err(|_| Invalid("Invalid FDX document"))?;
    let root = doc.root_element();
    if !root.has_tag_name("FinalDraft") {
        return Err(Invalid("Expected a Final Draft document"));
    }
    title_page(root, script);
    let content = root
        .children()
        .find(|n| n.has_tag_name("Content"))
        .ok_or(Invalid("Missing FDX content"))?;
    let mut speaker = String::new();
    if let Some(report) = &mut review {
        report.document(root, content);
    }
    let mut sections = sections::Sections::default();
    let mut after_section = false;
    let mut pending = Vec::new();
    for p in content.children() {
        let kind = p.attribute("Type");
        let dual = if p.has_tag_name("DualDialogue") {
            Some(p)
        } else if !p.has_tag_name("Paragraph") {
            if p.is_element()
                && let Some(report) = &mut review
            {
                report.extension(p, script, after_section);
            }
            continue;
        } else if matches!(
            kind,
            None | Some("" | "General" | "DualDialogue" | "Dual Dialogue")
        ) {
            p.children().find(|n| n.has_tag_name("DualDialogue"))
        } else {
            None
        };
        let (value, marks) = styled_text(p);
        // Planning elements never consume a production page break or become
        // dialogue/action. A note above a slug belongs to the upcoming scene.
        match kind {
            Some(level @ ("Outline 1" | "Outline 2" | "Outline 3")) => {
                if !value.trim().is_empty() {
                    let rank = match level {
                        "Outline 1" => 1,
                        "Outline 2" => 2,
                        _ => 3,
                    };
                    if !script.pasting {
                        sections.open(rank, value.trim(), &mut script.project.scenes)?;
                    }
                    after_section = true;
                    speaker.clear();
                    script.cue_extension = None;
                }
            }
            Some("Summary") if after_section => sections.summarize(&value),
            Some("Summary") => script.synopsis(&value)?,
            Some("Note") => {
                if !value.trim().is_empty() {
                    if after_section || script.project.scenes.is_empty() {
                        pending.push(value);
                    } else {
                        script.note(&value)?;
                    }
                }
            }
            _ => {
                let heading = matches!(kind, Some("Scene Heading" | "Omitted Scene"));
                if !heading && dual.is_none() && value.trim().is_empty() && after_section {
                    if let Some(report) = &mut review {
                        report.extension(p, script, true);
                    }
                    continue;
                }
                script.page_break |= enabled(p.attribute("StartsNewPage"));
                if std::mem::take(&mut after_section)
                    && !heading
                    && !script.pasting
                    && !script.omitted()
                {
                    script.heading("")?;
                }
                if let Some(group) = dual {
                    speaker.clear();
                    read_dual(group, script)?;
                } else {
                    read_paragraph(p, script, &mut speaker, value, marks)?;
                }
                if !script.project.scenes.is_empty() {
                    for note in pending.drain(..) {
                        script.note(&note)?;
                    }
                }
            }
        }
        if let Some(report) = &mut review {
            report.paragraph(p, dual, script, after_section);
        }
        if after_section || script.project.scenes.is_empty() {
            pending.extend(notes(p));
        } else {
            for note in notes(p) {
                script.note(&note)?;
            }
        }
    }
    sections.finish(script)?;
    for note in pending {
        script.note(&note)?;
    }
    Ok(())
}

fn escape(s: &str) -> String {
    let mut out = String::new();
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            '\t' | '\n' => out.push(ch),
            '\r' => out.push_str("&#13;"),
            '\u{0}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => out.push('\u{fffd}'),
            _ => out.push(ch),
        }
    }
    out
}

fn new_page(enabled: bool) -> &'static str {
    if enabled {
        " StartsNewPage=\"Yes\""
    } else {
        ""
    }
}

fn paragraph(output: &mut String, kind: &str, value: &str, page_break: bool) {
    writeln!(
        output,
        "<Paragraph Type=\"{kind}\"{}><Text>{}</Text></Paragraph>",
        new_page(page_break),
        escape(value)
    )
    .unwrap();
}

fn write_block(output: &mut String, block: &Block, page_break: bool) {
    let kind = match block.kind {
        Kind::Action => "Action",
        Kind::Dialogue => "Dialogue",
        Kind::Parenthetical => "Parenthetical",
        Kind::Transition => "Transition",
    };
    let (value, marks) = written_block(block);
    if marks.is_empty() {
        return paragraph(output, kind, &value, page_break);
    }
    write!(
        output,
        "<Paragraph Type=\"{kind}\"{}>",
        new_page(page_break)
    )
    .unwrap();
    for (part, mark) in text_runs(&value, &marks) {
        output.push_str("<Text");
        let mut separator = " Style=\"";
        for (on, style) in [
            (mark.bold, "Bold"),
            (mark.italic, "Italic"),
            (mark.underline, "Underline"),
        ] {
            if on {
                output.push_str(separator);
                output.push_str(style);
                separator = "+";
            }
        }
        if separator == "+" {
            output.push('"');
        }
        write!(output, ">{}</Text>", escape(part)).unwrap();
    }
    output.push_str("</Paragraph>\n");
}

fn title_field(out: &mut String, kind: &str, value: &str) {
    let alignment = match kind {
        "Draft Date" => "Right",
        "Contact" | "Notes" => "Left",
        _ => "Center",
    };
    let kind = if kind == "Authors" { "Author" } else { kind };
    for line in value.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
        writeln!(
            out,
            "<Paragraph Alignment=\"{alignment}\" Type=\"{kind}\"><Text>{}</Text></Paragraph>",
            escape(line)
        )
        .unwrap();
    }
}

fn write_sections(
    out: &mut String,
    headings: &mut sections::Headings,
    index: usize,
    options: &ScreenplayOptions,
) -> Result<()> {
    for item in headings.before(index) {
        if item.depth > 3 {
            return Err(Invalid("FDX supports up to three outline levels"));
        }
        paragraph(out, &format!("Outline {}", item.depth), item.title, false);
        if options.summaries {
            for line in item.summary.lines() {
                paragraph(out, "Summary", line, false);
                check_size(out)?;
            }
        }
        check_size(out)?;
    }
    Ok(())
}

fn write_body(out: &mut String, scene: &Scene, names: &Names) -> Result<()> {
    let speeches = runs(scene);
    let mut current = None;
    for (i, run) in speeches.iter().enumerate() {
        let left = speeches.get(i + 1).is_some_and(|next| next.right);
        if left {
            writeln!(
                out,
                "<Paragraph Type=\"General\"{}><DualDialogue>",
                new_page(scene.blocks[run.range.start].page_break_before)
            )
            .unwrap();
            current = None;
        }
        for index in run.range.clone() {
            let block = &scene.blocks[index];
            let mut page_break = block.page_break_before && !left;
            if matches!(block.kind, Kind::Dialogue | Kind::Parenthetical) {
                if (page_break || index == run.range.start)
                    && (!run.speaker.is_empty() || current.is_some())
                {
                    paragraph(
                        out,
                        "Character",
                        &crate::screenplay::cue_label(
                            names.get(run.speaker).copied().unwrap_or_default(),
                            run.extension,
                        ),
                        std::mem::take(&mut page_break),
                    );
                }
                current = Some(run.speaker);
            } else {
                current = None;
            }
            write_block(out, block, page_break);
            check_size(out)?;
        }
        if run.right {
            out.push_str("</DualDialogue></Paragraph>\n");
            current = None;
        }
    }
    Ok(())
}

pub(super) fn write<S: std::borrow::Borrow<Scene>>(
    scenes: impl Iterator<Item = Result<S>>,
    title_page: Option<&TitlePage>,
    project: &Project,
    names: &Names,
    first_scene_number: Option<usize>,
    options: &ScreenplayOptions,
) -> Result<String> {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<FinalDraft DocumentType=\"Script\" Template=\"No\" Version=\"1\">\n<Content>\n",
    );
    let titles = scene_titles(project);
    let variables = project.variables();
    let labels = topic_labels(project);
    let mut headings = sections::Headings::new(project, options)?;
    for (i, item) in scenes.enumerate() {
        let saved = item?;
        let scene = saved.borrow();
        write_sections(&mut out, &mut headings, i, options)?;
        // The importer groups a cold open under an editable default title.
        // Keep that placeholder off the page only when a heading carries
        // nothing else and reading the opening will recreate the same scene.
        if i == 0
            && !scene.omitted
            && scene.title == "Scene 1"
            && scene.heading.is_empty()
            && scene
                .blocks
                .iter()
                .any(|block| !block.text.trim().is_empty())
            && !scene.page_break_before
            && first_scene_number.is_none()
            && scene.production_number.is_none()
            && (!options.summaries || scene.synopsis.trim().is_empty())
            && (!options.sections || project.outline.is_none())
            && (!options.branch_notes
                || scene.choices.iter().all(|choice| {
                    choice_note(choice, &titles, project.scenes.get(1), &variables, &labels)
                        .is_none()
                }))
        {
            write_body(&mut out, scene, names)?;
            continue;
        }
        out.push_str("<Paragraph Type=\"Scene Heading\"");
        let label = number(scene, first_scene_number, i);
        if let Some(label) = &label {
            write!(out, " Number=\"{label}\"").unwrap();
        }
        out.push_str(new_page(scene.page_break_before));
        if scene.omitted {
            out.push_str("><Text>OMITTED</Text></Paragraph>\n");
            check_size(&out)?;
            continue;
        }
        write!(out, "><SceneProperties Title=\"{}\"", escape(&scene.title)).unwrap();
        if options.summaries && !scene.synopsis.trim().is_empty() {
            out.push_str("><Summary>");
            for line in scene.synopsis.lines() {
                write!(out, "<Paragraph><Text>{}</Text></Paragraph>", escape(line)).unwrap();
                check_size(&out)?;
            }
            out.push_str("</Summary></SceneProperties>");
        } else {
            out.push_str("/>");
        }
        if options.branch_notes {
            for choice in &scene.choices {
                if let Some(note) = choice_note(
                    choice,
                    &titles,
                    project.scenes.get(i + 1),
                    &variables,
                    &labels,
                ) {
                    write!(
                        out,
                        "<ScriptNote><Paragraph><Text>{}</Text></Paragraph></ScriptNote>",
                        escape(&note)
                    )
                    .unwrap();
                    check_size(&out)?;
                }
            }
        }
        writeln!(
            out,
            "<Text>{}</Text></Paragraph>",
            escape(heading(scene, label.is_some()))
        )
        .unwrap();
        check_size(&out)?;
        write_body(&mut out, scene, names)?;
    }
    write_sections(&mut out, &mut headings, project.scenes.len(), options)?;
    out.push_str("</Content>\n<TitlePage><Content>\n");
    // Keep an ordinary visible title page in editors that ignore field types.
    const GAP: &str = "<Paragraph Alignment=\"Center\"><Text/></Paragraph>\n";
    out.push_str(&GAP.repeat(12));
    title_field(&mut out, "Title", &project.title);
    if let Some(page) = title_page {
        let mut footer = false;
        for (kind, value) in page.fields() {
            if !value.is_empty() {
                if !footer && matches!(kind, "Draft Date" | "Contact" | "Notes") {
                    out.push_str(&GAP.repeat(10));
                    footer = true;
                }
                out.push_str(GAP);
                title_field(&mut out, kind, value);
            }
        }
    }
    out.push_str("</Content></TitlePage>\n</FinalDraft>\n");
    check_size(&out)?;
    Ok(out)
}
