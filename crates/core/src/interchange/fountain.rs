mod inline;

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

fn block(script: &mut Script, kind: Kind, speaker: &str, part: &str) -> Result<()> {
    let (value, marks) = inline::read(part)?;
    let kind = if kind == Kind::Dialogue && value.starts_with('(') && value.ends_with(')') {
        Kind::Parenthetical
    } else {
        kind
    };
    script.styled_block(kind, speaker, value, marks)
}

fn paragraph(lines: &[&str], script: &mut Script, after_section: bool) -> Result<()> {
    let line = lines[0].trim();
    let forced = line.strip_prefix('.').filter(|s| !s.starts_with('.'));
    let heading = forced.unwrap_or(line).trim();
    let numbered = numbered_heading(heading);
    let is_heading = forced.is_some()
        || natural_heading(line)
        || numbered.is_some_and(|(h, _)| omission_marker(h));
    // A section can start with prose instead of a slug line. Keep that prose
    // inside its section without making an empty scene for the section itself.
    if after_section && !is_heading && !script.pasting && !script.omitted() {
        script.heading("")?;
    }
    if is_heading {
        let (heading, number) = numbered.map_or((heading, None), |(h, n)| (h, Some(n)));
        script.numbered_heading(heading, number, false)?;
    } else if script.omitted() {
        return Ok(());
    } else if let Some(transition) = line.strip_prefix('>').filter(|_| !line.ends_with('<')) {
        block(script, Kind::Transition, "", transition.trim())?;
    } else if line.ends_with("TO:") && !line.starts_with(['!', '@']) && line == line.to_uppercase()
    {
        block(script, Kind::Transition, "", line)?;
    } else if lines.len() > 1 && (line.starts_with('@') || is_cue(line)) {
        let cue = line.strip_prefix('@').unwrap_or(line);
        let right = cue.strip_suffix('^');
        let start = script.next_block();
        let speaker = script.speaker(right.unwrap_or(cue).trim_end())?;
        for part in &lines[1..] {
            block(script, Kind::Dialogue, &speaker, part.trim())?;
        }
        if right.is_some() {
            script.pair_right(start);
        }
        return Ok(());
    } else {
        let action = lines.join("\n");
        return block(
            script,
            Kind::Action,
            "",
            action.strip_prefix('!').unwrap_or(&action),
        );
    }
    if lines.len() > 1 {
        block(script, Kind::Action, "", &lines[1..].join("\n"))?;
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
    let mut sections = sections::Sections::default();
    let mut after_section = false;
    let mut offset = 0;
    let mut lines = Vec::new();
    for raw in content.split_inclusive('\n').chain([""]) {
        offset += raw.len();
        let line = raw.trim_end_matches(['\r', '\n']);
        let br = line.trim();
        let page_break = br.len() >= 3 && br.bytes().all(|c| c == b'=');
        // A section marker occupies one line. Only recognize it at the
        // beginning of a paragraph so a cue can still speak a literal hash.
        if lines.is_empty() && br.starts_with('#') {
            let rest = br.trim_start_matches('#');
            if !rest.trim().is_empty() {
                // Inserting an excerpt always inherits its destination group.
                if !script.pasting {
                    sections.open(
                        br.len() - rest.len(),
                        rest.trim(),
                        &mut script.project.scenes,
                    )?;
                }
                after_section = true;
            }
            continue;
        }
        if lines.is_empty()
            && !page_break
            && let Some(summary) = br.strip_prefix('=')
        {
            if after_section {
                sections.summarize(summary);
            } else {
                script.synopsis(summary)?;
            }
            continue;
        }
        if page_break || (br.is_empty() && line != "  ") {
            if !lines.is_empty() {
                paragraph(&lines, script, std::mem::take(&mut after_section))?;
                lines.clear();
            }
            script.page_break |= page_break;
            if !script.project.scenes.is_empty() && (!after_section || raw.is_empty()) {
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
    sections.finish(script)
}

// A standalone excerpt has no partner outside its boundaries. Preserve a
// pairing only when both anchor lines and spoken words on each side survive.
pub(super) fn pair_starts(scene: &Scene, range: &std::ops::Range<usize>) -> Vec<usize> {
    if !scene.blocks[range.clone()]
        .iter()
        .any(|b| b.dual_with.is_some())
    {
        return vec![];
    }
    let spoken = |start: usize, end: usize| {
        scene.blocks[start..end]
            .iter()
            .any(|b| b.kind == Kind::Dialogue && !b.text.trim().is_empty())
    };
    runs(scene)
        .windows(2)
        .filter_map(|pair| {
            let (left, right) = (&pair[0], &pair[1]);
            (right.right
                && range.contains(&left.last?)
                && range.contains(&right.first?)
                && spoken(range.start.max(left.range.start), left.range.end)
                && spoken(right.range.start, range.end.min(right.range.end)))
            .then(|| right.range.start - range.start)
        })
        .collect()
}

pub(super) fn write_blocks(
    out: &mut String,
    scene: &Scene,
    names: &Names,
    selection: Option<std::ops::Range<usize>>,
) -> Result<()> {
    let passage = selection.is_some();
    let range = selection.unwrap_or(0..scene.blocks.len());
    let speakers = cues(&scene.blocks[range.clone()]);
    let extensions = crate::screenplay::cue_extensions(&scene.blocks[range.clone()], &speakers);
    let mut pairs = pair_starts(scene, &range).into_iter().peekable();
    let mut current = None;
    for (index, block) in scene.blocks[range].iter().enumerate() {
        if block.page_break_before {
            if !out.is_empty() {
                out.push('\n');
            }
            out.push_str("===\n");
            current = None;
        }
        let speaker = speakers[index].map(|id| (id, extensions[index]));
        if (speaker.is_none() || speaker != current) && !out.is_empty() {
            out.push('\n');
        }
        if let Some((id, extension)) = speaker
            && current != speaker
        {
            // An empty forced cue preserves unassigned dialogue during paste.
            let name = names
                .get(id)
                .copied()
                .unwrap_or(if passage { "" } else { "UNKNOWN" });
            let dual = if pairs.next_if_eq(&index).is_some() {
                " ^"
            } else {
                ""
            };
            let name = crate::screenplay::cue_label(name, extension);
            writeln!(out, "@{name}{dual}").unwrap();
        }
        current = speaker;
        let (value, marks) = written_block(block);
        // Explicit Fountain comments in plain excerpts keep their original
        // syntax so the existing passage loss check can warn before paste.
        let content = if passage && marks.is_empty() && value.contains("/*") {
            value.as_ref().into()
        } else {
            inline::write(&value, &marks)
        };
        match block.kind {
            Kind::Action => writeln!(out, "!{content}"),
            Kind::Dialogue => writeln!(out, "{}", content.replace("\n\n", "\n  \n")),
            Kind::Parenthetical => writeln!(out, "{content}"),
            Kind::Transition => writeln!(out, ">{content}"),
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

fn planning_text(value: &str) -> Result<&str> {
    if value.contains("[[") || value.contains("/*") {
        return Err(Invalid(
            "Fountain outline text cannot contain note or comment markers",
        ));
    }
    Ok(value)
}

fn write_synopsis(out: &mut String, value: &str) -> Result<()> {
    for line in planning_text(value)?.lines() {
        writeln!(out, "= {line}").unwrap();
        check_size(out)?;
    }
    Ok(())
}

fn write_sections(
    out: &mut String,
    headings: &mut sections::Headings,
    index: usize,
    options: &ScreenplayOptions,
) -> Result<()> {
    for item in headings.before(index) {
        writeln!(
            out,
            "\n{} {}",
            "#".repeat(item.depth),
            planning_text(item.title)?
        )
        .unwrap();
        if options.summaries {
            write_synopsis(out, item.summary)?;
        }
        check_size(out)?;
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
    let mut out = format!("Title: {}\n", project.title);
    if let Some(page) = title_page {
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
    let mut headings = sections::Headings::new(project, options)?;
    for (i, item) in scenes.enumerate() {
        let saved = item?;
        let scene = saved.borrow();
        write_sections(&mut out, &mut headings, i, options)?;
        if scene.page_break_before {
            out.push_str("\n===\n");
        }
        let (h, label) = export_heading(scene, first_scene_number, i)?;
        // Comments and notes disappear before the reader recognizes headings.
        planning_text(h).map_err(|_| crate::Error::FountainHeadingMarkup)?;
        if label.is_none()
            && numbered_heading(h.trim()).is_some_and(|(name, _)| omission_marker(name))
        {
            return Err(crate::Error::OmittedHeading);
        }
        // Two adjacent dots start prose, even immediately after an omission.
        let prefix = if h.starts_with('.') {
            ". "
        } else if natural_heading(h) {
            ""
        } else {
            "."
        };
        if let Some(label) = label {
            writeln!(out, "\n{prefix}{} #{label}#", h.trim_end()).unwrap();
        } else {
            writeln!(out, "\n{prefix}{h}").unwrap();
        }
        check_size(&out)?;
        if scene.omitted {
            continue;
        }
        if options.summaries && !scene.synopsis.trim().is_empty() {
            out.push('\n');
            write_synopsis(&mut out, &scene.synopsis)?;
        }
        write_blocks(&mut out, scene, names, None)?;
        if options.branch_notes {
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
    }
    write_sections(&mut out, &mut headings, project.scenes.len(), options)?;
    Ok(out)
}
