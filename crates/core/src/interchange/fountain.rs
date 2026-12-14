use super::*;
use std::fmt::Write;

fn natural_heading(line: &str) -> bool {
    let upper = line.to_ascii_uppercase();
    ["INT", "EXT", "INT./EXT", "INT/EXT", "I/E", "EST"]
        .iter()
        .any(|prefix| {
            upper
                .strip_prefix(prefix)
                .is_some_and(|s| s.starts_with(['.', ' ']))
        })
}

fn is_cue(line: &str) -> bool {
    let name = line.split('(').next().unwrap_or_default();
    name.chars().any(char::is_uppercase)
        && !name.chars().any(char::is_lowercase)
        && !line.starts_with(['!', '~', '#', '=', '[', '>'])
}

fn paragraph(lines: &[&str], script: &mut Script, first: bool) -> Result<()> {
    let line = lines[0].trim();
    if first
        && line.split_once(':').is_some_and(|(key, _)| {
            matches!(
                key.trim().to_ascii_lowercase().as_str(),
                "title" | "author" | "authors" | "credit" | "source" | "draft date" | "contact"
            )
        })
    {
        for (i, line) in lines.iter().enumerate() {
            if let Some((key, title)) = line.split_once(':')
                && key.trim().eq_ignore_ascii_case("title")
            {
                let mut title = title.trim();
                if title.is_empty()
                    && let Some(next) = lines
                        .get(i + 1)
                        .filter(|s| s.starts_with(char::is_whitespace))
                {
                    title = next.trim();
                }
                if !title.is_empty() {
                    script.project.title = title.into();
                }
            }
        }
        return Ok(());
    }
    if lines.len() == 1 && line.len() >= 3 && line.chars().all(|c| c == '=') {
        return Ok(());
    }
    if line.starts_with('#') {
        return Ok(());
    }
    if let Some(heading) = line.strip_prefix('.').filter(|s| !s.starts_with('.')) {
        script.heading(heading.trim())?;
    } else if natural_heading(line) {
        script.heading(line)?;
    } else if let Some(synopsis) = line.strip_prefix('=') {
        script.scene()?.synopsis = synopsis.trim().into();
    } else if let Some(transition) = line.strip_prefix('>').filter(|_| !line.ends_with('<')) {
        script.block(Kind::Transition, "", transition.trim())?;
    } else if line.ends_with("TO:") && !line.starts_with('!') && line == line.to_uppercase() {
        script.block(Kind::Transition, "", line)?;
    } else if lines.len() > 1 && (line.starts_with('@') || is_cue(line)) {
        let cue = line
            .trim_start_matches('@')
            .trim_end_matches('^')
            .trim_end();
        let speaker = script.speaker(cue)?;
        for part in &lines[1..] {
            let part = part.trim();
            let kind = if part.starts_with('(') && part.ends_with(')') {
                Kind::Parenthetical
            } else {
                Kind::Dialogue
            };
            script.block(kind, &speaker, part)?;
        }
        return Ok(());
    } else {
        let action = lines.join("\n");
        return script.block(
            Kind::Action,
            "",
            action.strip_prefix('!').unwrap_or(&action),
        );
    }
    if lines.len() > 1 {
        script.block(Kind::Action, "", &lines[1..].join("\n"))?;
    }
    Ok(())
}

pub(super) fn read(input: &str, script: &mut Script) -> Result<()> {
    // Omitted Fountain text must stay out of speech and localization exports.
    let mut body = String::new();
    let mut rest = input;
    while let Some((visible, hidden)) = rest.split_once("/*") {
        body.push_str(visible);
        rest = hidden
            .split_once("*/")
            .ok_or(Invalid("Unclosed Fountain comment"))?
            .1;
    }
    body.push_str(rest);
    // Keep editorial notes in scene metadata. Preserve their positions so that
    // notes attached to a heading belong to that scene, not the preceding one.
    let mut notes = Vec::new();
    let mut content = String::new();
    let mut rest = body.as_str();
    while let Some((visible, hidden)) = rest.split_once("[[") {
        content.push_str(visible);
        let (note, tail) = hidden
            .split_once("]]")
            .ok_or(Invalid("Unclosed Fountain note"))?;
        if notes.len() >= MAX_LINES {
            return Err(Invalid("Too many notes"));
        }
        notes.push((content.len(), note));
        rest = tail;
    }
    content.push_str(rest);
    let mut notes = notes.into_iter().peekable();
    let mut offset = 0;
    let mut lines = Vec::new();
    let mut first = true;
    for raw in content.split_inclusive('\n').chain([""]) {
        offset += raw.len();
        let line = raw.trim_end_matches(['\r', '\n']);
        if line.trim().is_empty() && line != "  " {
            if !lines.is_empty() {
                paragraph(&lines, script, first)?;
                first = false;
                lines.clear();
            }
            if !script.project.scenes.is_empty() {
                while let Some((_, note)) = notes.next_if(|(at, _)| *at < offset || raw.is_empty())
                {
                    script.note(note)?;
                }
            }
        } else {
            if lines.len() >= MAX_LINES {
                return Err(Invalid("Too many lines in paragraph"));
            }
            lines.push(line);
        }
    }
    Ok(())
}

pub(super) fn write(
    project: &Project,
    names: &Names,
    first_scene_number: Option<usize>,
) -> Result<String> {
    let mut out = format!("Title: {}\n", project.title);
    let titles = scene_titles(project);
    let variables = project.variables();
    for (i, scene) in project.scenes.iter().enumerate() {
        let h = heading(scene, first_scene_number.is_some());
        let prefix = if natural_heading(h) { "" } else { "." };
        if let Some(first) = first_scene_number {
            writeln!(out, "\n{prefix}{} #{:02}#", h.trim_end(), first + i).unwrap();
        } else {
            writeln!(out, "\n{prefix}{h}").unwrap();
        }
        check_size(&out)?;
        let mut current = None;
        for (index, block) in scene.blocks.iter().enumerate() {
            if matches!(block.kind, Kind::Dialogue | Kind::Parenthetical) {
                let speaker = cue(scene, index);
                if current != Some(speaker) {
                    let name = names.get(speaker).copied().unwrap_or("UNKNOWN");
                    writeln!(out, "\n@{name}").unwrap();
                }
                current = Some(speaker);
            } else {
                current = None;
            }
            match block.kind {
                Kind::Action => writeln!(out, "\n!{}", block.text),
                Kind::Dialogue => writeln!(out, "{}", block.text.replace("\n\n", "\n  \n")),
                Kind::Parenthetical => writeln!(out, "{}", parenthetical(&block.text)),
                Kind::Transition => writeln!(out, "\n>{}", block.text),
            }
            .unwrap();
            check_size(&out)?;
        }
        for choice in &scene.choices {
            if let Some(note) = choice_note(choice, &titles, project.scenes.get(i + 1), &variables)
            {
                writeln!(out, "\n[[{}]]", note.replace("]]", "] ]")).unwrap();
                check_size(&out)?;
            }
        }
    }
    Ok(out)
}
