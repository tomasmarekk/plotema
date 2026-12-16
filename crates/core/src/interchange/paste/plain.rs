use super::super::{Script, fountain};
use crate::{Result, model::Kind};

use crate::screenplay::cue_parts;

pub(in crate::interchange) fn speech(line: &str) -> Option<(&str, &str)> {
    let (name, speech) = line.split_once([':', '：'])?;
    let name = name.trim();
    let (actor, _) = cue_parts(name);
    let speech = speech.trim();
    if speech.is_empty()
        || speech.starts_with("//")
        || actor.len() > 1024
        || !actor.chars().any(char::is_alphabetic)
        || actor.chars().any(|c| {
            !c.is_alphanumeric()
                && !c.is_whitespace()
                && !unicode_normalization::char::is_combining_mark(c)
                && !"._-–'’#&".contains(c)
        })
    {
        return None;
    }
    Some((name, speech))
}

/// Unlike Fountain, ordinary transcripts need no blank separator. Keep
/// unrecognized source lines verbatim instead of interpreting them as markup.
pub(in crate::interchange) fn plain(input: &str, script: &mut Script) -> Result<()> {
    for raw in input.lines() {
        let line = raw.trim();
        if line.is_empty() {
            continue;
        }
        if line.len() >= 3 && line.bytes().all(|b| b == b'=') {
            script.page_break = true;
            continue;
        }
        let forced = line
            .strip_prefix('.')
            .filter(|s| !s.is_empty() && !s.starts_with('.'));
        let heading = forced.unwrap_or(line).trim();
        let numbered = fountain::numbered_heading(heading);
        if forced.is_some()
            || fountain::natural_heading(line)
            || numbered.is_some_and(|(name, _)| name.eq_ignore_ascii_case("OMITTED"))
        {
            let (heading, number) = numbered.map_or((heading, None), |(name, n)| (name, Some(n)));
            script.numbered_heading(heading, number, false)?;
        } else if script.omitted() {
            continue;
        } else if let Some(transition) = line
            .strip_prefix('>')
            .filter(|s| !s.is_empty() && !s.ends_with('<'))
        {
            script.block(Kind::Transition, "", transition.trim())?;
        } else if (line.ends_with(" TO:") || line == "FADE OUT." || line == "FADE IN:")
            && line == line.to_uppercase()
        {
            script.block(Kind::Transition, "", line)?;
        } else if line.starts_with('(') && line.ends_with(')') {
            script.block(Kind::Parenthetical, "", line)?;
        } else if let Some((name, mut words)) = speech(line) {
            let speaker = script.speaker(name)?;
            if words.starts_with('(')
                && let Some(i) = words.find(')')
            {
                script.block(Kind::Parenthetical, &speaker, &words[..=i])?;
                words = words[i + 1..].trim_start();
            }
            if !words.is_empty() {
                script.block(Kind::Dialogue, &speaker, words)?;
            }
        } else {
            script.block(Kind::Action, "", raw)?;
        }
    }
    Ok(())
}
