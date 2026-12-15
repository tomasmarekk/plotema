use super::*;
use std::fmt::Write;

pub(super) fn natural_heading(line: &str) -> bool {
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

// Title-page lines use a separate grammar. Parse them before stripping
// screenplay comments so a postal address cannot turn into a script note.
fn title_page<'a>(input: &'a str, script: &mut Script) -> &'a str {
    let mut rest = input.trim_start_matches(['\r', '\n']);
    let mut page = TitlePage::default();
    let mut title = String::new();
    let mut first = true;
    while let Some(line) = rest.lines().next() {
        let Some((key, inline)) = line.split_once(':') else {
            break;
        };
        let target = if key.trim().eq_ignore_ascii_case("title") {
            Some(&mut title)
        } else {
            page.field_mut(key)
        };
        if first && target.is_none() {
            return input;
        }
        first = false;
        rest = rest.split_once('\n').map_or("", |(_, tail)| tail);
        let mut parts = Vec::new();
        if !inline.trim().is_empty() {
            parts.push(inline.strip_prefix(' ').unwrap_or(inline));
        }
        while let Some(line) = rest.lines().next() {
            let Some(part) = line
                .strip_prefix('\t')
                .or_else(|| line.strip_prefix("   ").map(|s| s.trim_start_matches(' ')))
            else {
                break;
            };
            parts.push(part);
            rest = rest.split_once('\n').map_or("", |(_, tail)| tail);
        }
        if let Some(target) = target {
            if !target.is_empty() && !parts.is_empty() {
                target.push('\n');
            }
            target.push_str(&parts.join("\n"));
        }
    }
    if !title.trim().is_empty() {
        script.project.title = title.split_whitespace().collect::<Vec<_>>().join(" ");
    }
    if page.fields().iter().any(|(_, v)| !v.is_empty()) {
        script.project.title_page = Some(page);
    }
    rest
}

pub(super) fn numbered_heading(line: &str) -> Option<(&str, &str)> {
    let (heading, number) = line.strip_suffix('#')?.rsplit_once('#')?;
    heading
        .ends_with(char::is_whitespace)
        .then(|| (heading.trim_end(), number))
}

fn paragraph(lines: &[&str], script: &mut Script) -> Result<()> {
    let line = lines[0].trim();
    if line.starts_with('#') {
        return Ok(());
    }
    let forced = line.strip_prefix('.').filter(|s| !s.starts_with('.'));
    let heading = forced.unwrap_or(line).trim();
    let numbered = numbered_heading(heading);
    if forced.is_some()
        || natural_heading(line)
        || numbered.is_some_and(|(h, _)| h.eq_ignore_ascii_case("OMITTED"))
    {
        let (heading, number) = numbered.map_or((heading, None), |(h, n)| (h, Some(n)));
        script.numbered_heading(heading, number, false)?;
    } else if script.omitted() {
        return Ok(());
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
    let mut rest = title_page(input, script);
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
    for raw in content.split_inclusive('\n').chain([""]) {
        offset += raw.len();
        let line = raw.trim_end_matches(['\r', '\n']);
        let br = line.trim();
        let page_break = br.len() >= 3 && br.bytes().all(|c| c == b'=');
        if page_break || (br.is_empty() && line != "  ") {
            if !lines.is_empty() {
                paragraph(&lines, script)?;
                lines.clear();
            }
            script.page_break |= page_break;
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

// A standalone parenthetical at the end of a selection must not reveal a
// speaker from the following, unselected paragraph.
pub(super) fn block_cue(scene: &Scene, index: usize, end: usize) -> &str {
    if index + 1 == end {
        &scene.blocks[index].speaker
    } else {
        cue(scene, index)
    }
}

pub(super) fn write_blocks(
    out: &mut String,
    scene: &Scene,
    names: &Names,
    selection: Option<std::ops::Range<usize>>,
) -> Result<()> {
    let passage = selection.is_some();
    let range = selection.unwrap_or(0..scene.blocks.len());
    let end = range.end;
    let mut current = None;
    for index in range {
        let block = &scene.blocks[index];
        if block.page_break_before {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str("===\n");
            current = None;
        }
        let speaker = matches!(block.kind, Kind::Dialogue | Kind::Parenthetical)
            .then(|| block_cue(scene, index, end));
        if (speaker.is_none() || speaker != current) && !out.is_empty() {
            out.push('\n');
        }
        if let Some(id) = speaker
            && current != speaker
        {
            // An empty forced cue preserves unassigned dialogue during paste.
            let name = names
                .get(id)
                .copied()
                .unwrap_or(if passage { "" } else { "UNKNOWN" });
            writeln!(out, "@{name}").unwrap();
        }
        current = speaker;
        match block.kind {
            Kind::Action => writeln!(out, "!{}", block.text),
            Kind::Dialogue => writeln!(out, "{}", block.text.replace("\n\n", "\n  \n")),
            Kind::Parenthetical => writeln!(out, "{}", parenthetical(&block.text)),
            Kind::Transition => writeln!(out, ">{}", block.text),
        }
        .unwrap();
        if passage {
            passage::check_output(out)?;
        } else {
            check_size(out)?;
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
    if let Some(page) = &project.title_page {
        for (key, value) in page.fields() {
            if value.is_empty() {
                continue;
            }
            if value.contains(['\n', '\r']) || value.trim().is_empty() {
                writeln!(out, "{key}:").unwrap();
                for part in value.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
                    writeln!(out, "\t{part}").unwrap();
                }
            } else {
                writeln!(out, "{key}: {value}").unwrap();
            }
        }
    }
    let titles = scene_titles(project);
    let variables = project.variables();
    let labels = topic_labels(project);
    for (i, scene) in project.scenes.iter().enumerate() {
        if scene.page_break_before {
            out.push_str("\n===\n");
        }
        let label = number(scene, first_scene_number, i);
        let h = heading(scene, label.is_some());
        let prefix = if natural_heading(h) { "" } else { "." };
        if let Some(label) = label {
            writeln!(out, "\n{prefix}{} #{label}#", h.trim_end()).unwrap();
        } else {
            writeln!(out, "\n{prefix}{h}").unwrap();
        }
        check_size(&out)?;
        if scene.omitted {
            continue;
        }
        write_blocks(&mut out, scene, names, None)?;
        for choice in &scene.choices {
            if let Some(note) = choice_note(
                choice,
                &titles,
                project.scenes.get(i + 1),
                &variables,
                &labels,
            ) {
                writeln!(out, "\n[[{}]]", note.replace("]]", "] ]")).unwrap();
                check_size(&out)?;
            }
        }
    }
    Ok(out)
}
