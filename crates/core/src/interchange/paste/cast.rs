use super::{BLOCKS, CUES, INPUT_BYTES, Issues, Request, valid_text};
use crate::{
    Error::Invalid,
    Result,
    model::{Character, Kind, Project, check_name},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
    Existing,
    New,
    None,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Binding {
    cue: usize,
    mode: Mode,
    character_id: Option<String>,
    name: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Edit {
    scene: usize,
    block: usize,
    kind: Kind,
    text: String,
    cue: Option<usize>,
    character_id: Option<String>,
}

pub(in crate::interchange) use crate::bible::cast_key as normalize;

fn candidates(existing: &[Character], incoming: &[Character]) -> Vec<Vec<String>> {
    let names: HashMap<_, _> = incoming
        .iter()
        .enumerate()
        .map(|(i, c)| (normalize(&c.name), i))
        .collect();
    let mut ids = vec![vec![]; incoming.len()];
    if names.is_empty() {
        return ids;
    }
    // One cast member may match hundreds of aliases. Reserve two suggestions
    // per cue so a truncated list can never appear to be a unique match.
    let mut budget = 4 * INPUT_BYTES;
    for c in existing {
        let aliases = c
            .profile
            .as_ref()
            .and_then(|p| p.aliases.as_deref())
            .unwrap_or_default();
        for name in std::iter::once(c.name.as_str()).chain(crate::bible::aliases(aliases)) {
            if let Some(&cue) = names.get(&normalize(name)) {
                let found = &mut ids[cue];
                if found.len() < 256
                    && found.last() != Some(&c.id)
                    && (found.len() < 2 || budget >= c.id.len() + 3)
                {
                    if found.len() >= 2 {
                        budget -= c.id.len() + 3;
                    }
                    found.push(c.id.clone());
                }
            }
        }
    }
    ids
}

fn apply_edits(incoming: &mut Project, edits: &[Edit], known: &HashSet<&str>) -> Result<()> {
    if edits.len() > BLOCKS || edits.iter().map(|e| e.text.len()).sum::<usize>() > INPUT_BYTES {
        return Err(Invalid("Too many paragraph corrections"));
    }
    let mut seen = HashSet::new();
    for edit in edits {
        if !seen.insert((edit.scene, edit.block))
            || edit.text.len() > 65_536
            || !valid_text(&edit.text)
        {
            return Err(Invalid("Invalid or duplicate paragraph correction"));
        }
        let block = incoming
            .scenes
            .get_mut(edit.scene)
            .and_then(|scene| scene.blocks.get_mut(edit.block))
            .ok_or(Invalid("Unknown incoming paragraph"))?;
        block.speaker = match (edit.cue, &edit.character_id) {
            (Some(i), None) if matches!(edit.kind, Kind::Dialogue | Kind::Parenthetical) => {
                incoming
                    .characters
                    .get(i)
                    .ok_or(Invalid("Unknown character cue"))?
                    .id
                    .clone()
            }
            (None, Some(id)) if edit.kind == Kind::Dialogue && known.contains(id.as_str()) => {
                id.clone()
            }
            (None, None) => String::new(),
            _ => return Err(Invalid("Invalid speaker on corrected paragraph")),
        };
        block.kind = edit.kind;
        if edit.kind != Kind::Dialogue {
            block.cue_extension = None;
        }
        block.emphasis = crate::emphasis::remap(&block.emphasis, &block.text, &edit.text);
        block.text.clone_from(&edit.text);
    }
    Ok(())
}

fn validate_bindings<'a>(
    cast: &'a [Binding],
    count: usize,
    known: &HashSet<&str>,
) -> Result<Vec<Option<&'a Binding>>> {
    if cast.len() > CUES {
        return Err(Invalid("Too many speaker assignments"));
    }
    let mut selections = vec![None; count];
    for binding in cast {
        if binding.cue >= count || selections[binding.cue].replace(binding).is_some() {
            return Err(Invalid("Unknown or duplicate character cue"));
        }
        match (binding.mode, &binding.character_id, &binding.name) {
            (Mode::Existing, Some(id), None) if known.contains(id.as_str()) => {}
            (Mode::New, None, Some(name)) => check_name(name)?,
            (Mode::New | Mode::None, None, None) => {}
            _ => return Err(Invalid("Invalid speaker assignment")),
        }
    }
    Ok(selections)
}

// All random IDs belong to this parse only. The client can refer to an
// incoming character by its original cue ordinal, even after reclassification.
pub(super) fn reconcile(
    project: &mut Project,
    incoming: &mut Project,
    request: &Request,
    applying: bool,
    issues: &mut Issues,
) -> Result<(Vec<Value>, Vec<Value>)> {
    let known: HashSet<_> = project.characters.iter().map(|c| c.id.as_str()).collect();
    let selections = validate_bindings(&request.cast, incoming.characters.len(), &known)?;
    apply_edits(incoming, &request.edits, &known)?;
    let candidates = if applying {
        // Applying requires explicit assignments, no fuzzy or implicit lookup.
        vec![vec![]; incoming.characters.len()]
    } else {
        candidates(&project.characters, &incoming.characters)
    };
    let cues: HashMap<_, _> = incoming
        .characters
        .iter()
        .enumerate()
        .map(|(i, c)| (c.id.clone(), i))
        .collect();
    let mut counts = vec![0; incoming.characters.len()];
    for b in incoming.scenes.iter().flat_map(|s| &s.blocks) {
        if let Some(&i) = cues.get(&b.speaker) {
            counts[i] += 1;
        }
    }
    let mut cast = Vec::new();
    let mut speakers = vec![String::new(); incoming.characters.len()];
    for (cue, mut character) in incoming.characters.drain(..).enumerate() {
        let count = counts[cue];
        if count == 0 {
            continue;
        }
        let options = &candidates[cue];
        let name = &character.name;
        let mut row = json!({"cue":cue,"name":name,"count":count,"candidates":options});
        let (mode, existing, new_name) = match selections[cue] {
            Some(m) => (m.mode, m.character_id.as_ref(), m.name.as_ref()),
            None if applying => return Err(Invalid("Confirm each character assignment")),
            None => match options.as_slice() {
                [] => (Mode::New, None, None),
                [id] => (Mode::Existing, Some(id), None),
                _ => {
                    issues.block(json!({"code":"ambiguous","cue":cue}));
                    cast.push(row);
                    continue;
                }
            },
        };
        row["selected"] = match mode {
            Mode::Existing => {
                speakers[cue] = existing.ok_or(Invalid("Missing cast selection"))?.clone();
                json!({"mode":mode,"characterId":speakers[cue]})
            }
            Mode::New => {
                if let Some(new_name) = new_name {
                    character.name = new_name.trim().to_owned();
                }
                check_name(&character.name)?;
                let selected = json!({"mode":mode,"name":character.name});
                speakers[cue].clone_from(&character.id);
                project.characters.push(character);
                selected
            }
            Mode::None => json!({"mode":mode}),
        };
        cast.push(row);
    }
    let mut scenes = Vec::new();
    let mut unassigned = false;
    for s in &mut incoming.scenes {
        let mut blocks = Vec::new();
        for b in &mut s.blocks {
            let cue = cues.get(&b.speaker);
            if !applying {
                let mut row =
                    json!({"kind":b.kind,"text":b.text,"pageBreakBefore":b.page_break_before});
                if let Some(extension) = &b.cue_extension {
                    row["cueExtension"] = json!(extension);
                }
                if !b.emphasis.is_empty() {
                    row["emphasis"] = json!(b.emphasis);
                }
                if let Some(i) = cue {
                    row["cue"] = json!(i);
                } else if !b.speaker.is_empty() {
                    row["characterId"] = json!(b.speaker);
                }
                blocks.push(row);
            }
            if let Some(&i) = cue {
                b.speaker.clone_from(&speakers[i]);
            }
            unassigned |= b.kind == Kind::Dialogue
                && b.speaker.is_empty()
                && cue.is_none_or(|&i| selections[i].is_some());
        }
        crate::interchange::retain_pairs(s);
        if !applying {
            for (row, block) in blocks.iter_mut().zip(&s.blocks) {
                if block.dual_with.is_some() {
                    row["dualDialogue"] = json!(true);
                }
            }
            let mut row = json!({"heading":s.heading,"title":s.title,"omitted":s.omitted,
                "pageBreakBefore":s.page_break_before,"synopsis":s.synopsis,"notes":s.notes,
                "choices":s.choices.len(),"blocks":blocks});
            if let Some(number) = &s.production_number {
                row["productionNumber"] = json!(number);
            }
            scenes.push(row);
        }
    }
    if unassigned {
        issues.warn("unassigned");
    }
    Ok((cast, scenes))
}
