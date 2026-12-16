//! Match physical sheets across locked issues, including changes in who needs a copy.
use super::{
    CorruptEdition, Invalid, Project, Proof, Result, Store, Summary, pdf, printed_numbers,
    summary_from_row,
};
use crate::interchange::csv_row;
use rusqlite::params;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeMap, HashMap, HashSet};

#[derive(Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Focus {
    All,
    Roles,
    Scenes,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Request {
    id: String,
    seq: usize,
    #[serde(deserialize_with = "Option::deserialize")]
    base: Option<usize>,
    focus: Focus,
    ids: Vec<String>,
}

#[derive(Default, Serialize)]
struct Choice<'a> {
    #[serde(skip_serializing_if = "Option::is_none")]
    previous: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    current: Option<String>,
    id: &'a str,
}

#[derive(Serialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Action {
    Insert,
    Replace,
    Withdraw,
    Keep,
}

#[derive(Serialize)]
struct Row<'a> {
    label: &'a str,
    before: Option<usize>,
    issued: Option<usize>,
    action: Action,
    number: Option<usize>,
}

type Catalog<'a> = BTreeMap<&'a str, Choice<'a>>;

// Register candidates independently of selection. A deleted role can still
// have pages to withdraw. Never match names, cue strings or live scene order.
fn membership<'a>(
    proof: &'a Proof,
    project: &'a Project,
    focus: Focus,
    ids: &HashSet<&str>,
    catalog: &mut Catalog<'a>,
    previous: bool,
) -> Result<HashMap<&'a str, usize>> {
    let names = project
        .characters
        .iter()
        .map(|c| (c.id.as_str(), c.name.as_str()))
        .collect::<HashMap<_, _>>();
    let numbers = printed_numbers(&proof.layout, project.scenes.len());
    let mut selected = HashMap::new();
    for (page, change) in proof.layout.pages.iter().zip(&proof.changes) {
        let mut matched = focus == Focus::All;
        for line in &page.lines {
            let Some(index) = line.scene else { continue };
            if focus == Focus::All {
                break;
            }
            let scene = project.scenes.get(index).ok_or(CorruptEdition)?;
            if scene.omitted {
                continue;
            }
            let id = if focus == Focus::Scenes {
                scene.id.as_str()
            } else {
                if line.kind != "dialogue" || line.text.trim().is_empty() {
                    continue;
                }
                let block = line
                    .block
                    .and_then(|i| scene.blocks.get(i))
                    .ok_or(CorruptEdition)?;
                if block.speaker.is_empty() {
                    continue;
                }
                block.speaker.as_str()
            };
            let choice = catalog.entry(id).or_insert_with(|| Choice {
                id,
                ..Default::default()
            });
            let caption = if previous {
                &mut choice.previous
            } else {
                &mut choice.current
            };
            if caption.is_none() {
                *caption = Some(if focus == Focus::Roles {
                    names.get(id).ok_or(CorruptEdition)?.to_string()
                } else if let Some(number) = numbers[index] {
                    format!("{number} · {}", scene.title)
                } else {
                    scene.title.clone()
                });
            }
            matched |= ids.contains(id);
        }
        if matched
            && selected
                .insert(page.label.as_deref().ok_or(CorruptEdition)?, change.issued)
                .is_some()
        {
            return Err(CorruptEdition);
        }
    }
    Ok(selected)
}

fn slip(rows: &[Row<'_>], req: &Request, summary: &Summary) -> Result<String> {
    if rows.is_empty() {
        return Err(Invalid("Select pages for the change list"));
    }
    let mut out =
        String::from("\u{feff}action,page,from_seq,to_seq,edition,date,old_stamp,new_stamp\r\n");
    let number = |value: Option<usize>| value.map(|v| v.to_string()).unwrap_or_default();
    for row in rows {
        let action = match row.action {
            Action::Insert => "insert",
            Action::Replace => "replace",
            Action::Withdraw => "withdraw",
            Action::Keep => "keep",
        };
        csv_row(
            &mut out,
            &[
                action,
                row.label,
                &number(req.base),
                &summary.seq.to_string(),
                &summary.name,
                &summary.date,
                &number(row.before),
                &number(row.issued),
            ],
        )?;
    }
    Ok(out)
}

impl Store {
    fn check_series(&self, req: &Request, base: usize) -> Result<()> {
        if base == 0 || base >= req.seq {
            return Err(Invalid("Choose an earlier edition in this series"));
        }
        let mut statement = self.0.prepare(
            "SELECT seq,revision,base,summary,proof_hash,digest FROM script_editions
             WHERE project_id=?1 AND seq>?2 AND seq<=?3 ORDER BY seq DESC",
        )?;
        let mut rows = statement.query(params![req.id, base as i64, req.seq as i64])?;
        for next in (base + 1..=req.seq).rev() {
            let summary = summary_from_row(&req.id, rows.next()?.ok_or(CorruptEdition)?)?;
            if summary.seq != next {
                return Err(CorruptEdition);
            }
            if summary.base != Some(next - 1) {
                return Err(Invalid("Choose an earlier edition in this series"));
            }
        }
        Ok(())
    }

    pub(super) fn edition_packet(&self, action: &str, req: Request) -> Result<Value> {
        let ids = req.ids.iter().map(String::as_str).collect::<HashSet<_>>();
        if ids.len() != req.ids.len() || (req.focus == Focus::All && !ids.is_empty()) {
            return Err(Invalid("Invalid distribution selection"));
        }
        let (summary, proof, project) = self.issued(&req.id, req.seq)?;
        let mut choices = Catalog::new();
        let prior;
        let mut old = if let Some(base) = req.base {
            self.check_series(&req, base)?;
            prior = self.issued(&req.id, base)?;
            membership(&prior.1, &prior.2, req.focus, &ids, &mut choices, true)?
        } else {
            HashMap::new()
        };
        let mut new = membership(&proof, &project, req.focus, &ids, &mut choices, false)?;
        if ids.iter().any(|id| !choices.contains_key(id)) {
            return Err(Invalid("Unknown role or scene in these editions"));
        }
        let mut rows = Vec::new();
        for page in &proof.layout.pages {
            let label = page.label.as_deref().ok_or(CorruptEdition)?;
            let before = old.remove(label);
            let issued = new.remove(label);
            let change = match (before, issued) {
                (None, None) => continue,
                (None, Some(_)) => Action::Insert,
                (Some(_), None) => Action::Withdraw,
                (Some(a), Some(b)) if a == b => Action::Keep,
                _ => Action::Replace,
            };
            rows.push(Row {
                label,
                before,
                issued,
                action: change,
                number: matches!(change, Action::Replace | Action::Insert).then_some(page.number),
            });
        }
        // A locked series always retains removed labels as placeholders.
        if !old.is_empty() || !new.is_empty() {
            return Err(CorruptEdition);
        }
        match action {
            "editionPacket" => {
                Ok(json!({"choices":choices.into_values().collect::<Vec<_>>(), "rows":rows}))
            }
            "editionPacketCsv" => slip(&rows, &req, &summary).map(Value::String),
            "editionPacketPdf" => {
                let pages = rows.iter().filter_map(|row| row.number).collect::<Vec<_>>();
                if pages.is_empty() {
                    return Err(Invalid("No sheets to print"));
                }
                pdf::edition(proof.layout, Some(pages), &project).map(Value::String)
            }
            _ => Err(Invalid("Unknown distribution command")),
        }
    }
}
