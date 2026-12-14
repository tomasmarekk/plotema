use super::*;
use roxmltree::{Document, Node, ParsingOptions};
use std::fmt::Write;

fn text(paragraph: Node) -> String {
    paragraph
        .children()
        .filter(|n| n.has_tag_name("Text"))
        .filter_map(|n| n.text())
        .collect()
}

pub(super) fn read(input: &str, script: &mut Script) -> Result<()> {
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
    if let Some(title) = root
        .children()
        .find(|n| n.has_tag_name("TitlePage"))
        .and_then(|n| {
            n.descendants()
                .find(|p| p.attribute("Type") == Some("Title"))
        })
    {
        let value = text(title);
        if !value.trim().is_empty() {
            script.project.title = value.split_whitespace().collect::<Vec<_>>().join(" ");
        }
    }
    let content = root
        .children()
        .find(|n| n.has_tag_name("Content"))
        .ok_or(Invalid("Missing FDX content"))?;
    let mut speaker = String::new();
    // Include dual dialogue paragraphs in reading order. Never treat paragraphs
    // embedded in notes, synopses or other metadata as screenplay text.
    for p in content.descendants().filter(|p| {
        p.has_tag_name("Paragraph")
            && p.parent()
                .is_some_and(|parent| parent == content || parent.has_tag_name("DualDialogue"))
    }) {
        let value = text(p);
        match p.attribute("Type") {
            Some("Scene Heading") => {
                script.heading(&value)?;
                speaker.clear();
                if let Some(properties) = p.children().find(|n| n.has_tag_name("SceneProperties")) {
                    if let Some(title) = properties
                        .attribute("Title")
                        .filter(|s| !s.trim().is_empty())
                    {
                        script.scene()?.title = title.into();
                    }
                    if let Some(summary) = properties.children().find(|n| n.has_tag_name("Summary"))
                    {
                        script.scene()?.synopsis = summary
                            .children()
                            .filter(|n| n.has_tag_name("Paragraph"))
                            .map(text)
                            .collect::<Vec<_>>()
                            .join("\n");
                    }
                }
            }
            Some("Character") => speaker = script.speaker(&value)?,
            Some("Parenthetical") => script.block(Kind::Parenthetical, &speaker, &value)?,
            Some("Dialogue") => script.block(Kind::Dialogue, &speaker, &value)?,
            Some("Transition") => {
                speaker.clear();
                script.block(Kind::Transition, "", &value)?;
            }
            _ if !value.trim().is_empty() => {
                speaker.clear();
                script.block(Kind::Action, "", &value)?;
            }
            _ => {}
        }
        for note in p.children().filter(|n| n.has_tag_name("ScriptNote")) {
            for line in note.children().filter(|n| n.has_tag_name("Paragraph")) {
                script.note(&text(line))?;
            }
        }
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
            '\t' | '\n' | '\r' => out.push(ch),
            '\u{0}'..='\u{1f}' | '\u{fffe}' | '\u{ffff}' => out.push('\u{fffd}'),
            _ => out.push(ch),
        }
    }
    out
}

fn paragraph(output: &mut String, kind: &str, value: &str) {
    writeln!(
        output,
        "<Paragraph Type=\"{kind}\"><Text>{}</Text></Paragraph>",
        escape(value)
    )
    .unwrap();
}

pub(super) fn write(
    project: &Project,
    names: &Names,
    first_scene_number: Option<usize>,
) -> Result<String> {
    let mut out = String::from(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<FinalDraft DocumentType=\"Script\" Template=\"No\" Version=\"1\">\n<Content>\n",
    );
    let titles = scene_titles(project);
    let variables = project.variables();
    for (i, scene) in project.scenes.iter().enumerate() {
        out.push_str("<Paragraph Type=\"Scene Heading\"");
        if let Some(first) = first_scene_number {
            write!(out, " Number=\"{:02}\"", first + i).unwrap();
        }
        write!(
            out,
            "><SceneProperties Title=\"{}\"/>",
            escape(&scene.title)
        )
        .unwrap();
        for choice in &scene.choices {
            if let Some(note) = choice_note(choice, &titles, project.scenes.get(i + 1), &variables)
            {
                write!(
                    out,
                    "<ScriptNote><Paragraph><Text>{}</Text></Paragraph></ScriptNote>",
                    escape(&note)
                )
                .unwrap();
                check_size(&out)?;
            }
        }
        writeln!(
            out,
            "<Text>{}</Text></Paragraph>",
            escape(heading(scene, first_scene_number.is_some()))
        )
        .unwrap();
        check_size(&out)?;
        let mut current = None;
        for (index, block) in scene.blocks.iter().enumerate() {
            if matches!(block.kind, Kind::Dialogue | Kind::Parenthetical) {
                let speaker = cue(scene, index);
                if current != Some(speaker) && (!speaker.is_empty() || current.is_some()) {
                    paragraph(
                        &mut out,
                        "Character",
                        names.get(speaker).copied().unwrap_or_default(),
                    );
                }
                current = Some(speaker);
            } else {
                current = None;
            }
            match block.kind {
                Kind::Action => paragraph(&mut out, "Action", &block.text),
                Kind::Dialogue => paragraph(&mut out, "Dialogue", &block.text),
                Kind::Parenthetical => {
                    paragraph(&mut out, "Parenthetical", &parenthetical(&block.text))
                }
                Kind::Transition => paragraph(&mut out, "Transition", &block.text),
            }
            check_size(&out)?;
        }
    }
    out.push_str("</Content>\n<TitlePage><Content>");
    paragraph(&mut out, "Title", &project.title);
    out.push_str("</Content></TitlePage>\n</FinalDraft>\n");
    check_size(&out)?;
    Ok(out)
}
