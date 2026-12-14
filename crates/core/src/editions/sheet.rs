//! A distribution sheet exposes printed labels, never the project or issuer.
use super::{CorruptEdition, Invalid, Proof, Result, Summary, summary_from_row};
use crate::interchange::{check_size, csv_cell};
use rusqlite::{Connection, params};
use std::collections::{BTreeMap, HashSet, btree_map::Entry};

const HEADER: &str =
    "page,edition,seq,revision,date,kind,marks,issued,stamp_color,stamp_date,scene_numbers";

pub(super) fn export(
    db: &Connection,
    id: &str,
    summary: &Summary,
    proof: &Proof,
    pages: Option<Vec<usize>>,
    numbers: &[Option<&str>],
) -> Result<String> {
    if let Some(pages) = &pages
        && (pages.is_empty()
            || pages.windows(2).any(|p| p[0] >= p[1])
            || pages.len() > proof.layout.pages.len())
    {
        return Err(Invalid("Select distinct pages in ascending order"));
    }

    // Unchanged sheets can carry an older stamp. Look up only the prior
    // sequences printed on selected pages, without loading their proofs.
    let mut prior = BTreeMap::new();
    let mut query = db.prepare(
        "SELECT seq,revision,base,summary,proof_hash,digest FROM script_editions
         WHERE project_id=?1 AND seq=?2",
    )?;
    let mut out = format!("\u{feff}{HEADER}\r\n");
    let mut written = 0;
    for (page, change) in proof.layout.pages.iter().zip(&proof.changes) {
        if pages
            .as_ref()
            .is_some_and(|p| p.binary_search(&page.number).is_err())
        {
            continue;
        }
        let stamp = if change.issued == summary.seq {
            summary
        } else {
            match prior.entry(change.issued) {
                Entry::Occupied(e) => e.into_mut(),
                Entry::Vacant(e) => {
                    let mut rows = query.query(params![id, change.issued as i64])?;
                    e.insert(summary_from_row(id, rows.next()?.ok_or(CorruptEdition)?)?)
                }
            }
        };
        // A continuation may have no heading on this page. Resolve its
        // scene index against the full layout, never an unprinted identifier.
        let mut seen = HashSet::new();
        let scenes = page
            .lines
            .iter()
            .filter_map(|line| line.scene)
            .filter(|i| seen.insert(*i))
            .filter_map(|i| numbers.get(i).copied().flatten())
            .collect::<Vec<_>>()
            .join(", ");
        let fields = [
            page.label.as_deref().ok_or(CorruptEdition)?,
            &summary.name,
            &summary.seq.to_string(),
            &summary.revision.to_string(),
            &summary.date,
            &change.kind,
            &change.marks.to_string(),
            &change.issued.to_string(),
            &stamp.color,
            &stamp.date,
            &scenes,
        ];
        for (i, value) in fields.into_iter().enumerate() {
            if i != 0 {
                out.push(',');
            }
            csv_cell(&mut out, [value])?;
        }
        out.push_str("\r\n");
        check_size(&out)?;
        written += 1;
    }
    if pages.is_some_and(|p| p.len() != written) {
        return Err(Invalid("Page is outside the screenplay"));
    }
    Ok(out)
}
