//! Issued layouts are private workspace records tied to immutable project snapshots.
mod packet;
mod presentation;
mod sheet;

use crate::{
    Caller,
    Error::{Conflict, CorruptEdition, Invalid, NotFound},
    Project, Result, Store,
    pagination::Layout,
    parse, pdf,
};
use miniz_oxide::{deflate::compress_to_vec_zlib, inflate::decompress_to_vec_zlib_with_limit};
use rusqlite::{Connection, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const RENDERER: usize = 1;
const MAX_EDITIONS: usize = 1000;
const MAX_PROOF: usize = 48 * 1024 * 1024;
const MAX_COMPRESSED: usize = 16 * 1024 * 1024;
const MAX_STORAGE: usize = 512 * 1024 * 1024;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Summary {
    seq: usize,
    revision: i64,
    base: Option<usize>,
    name: String,
    color: String,
    date: String,
    paper: String,
    include_title: bool,
    show_numbers: bool,
    created_at: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    author: Option<String>,
    page_count: usize,
    changed: usize,
    renderer: usize,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct PageChange {
    number: usize,
    kind: String,
    marks: usize,
    issued: usize,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Proof {
    layout: Layout,
    changes: Vec<PageChange>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Proposal {
    id: String,
    revision: i64,
    latest: usize,
    // Starting a new series is explicit. Never infer it from a missing field.
    #[serde(deserialize_with = "Option::deserialize")]
    base: Option<usize>,
    name: String,
    color: String,
    date: String,
    paper: String,
    include_title: bool,
    show_numbers: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct List {
    id: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Cover {
    id: String,
    revision: i64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Read {
    id: String,
    seq: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Print {
    id: String,
    seq: usize,
    #[serde(default, deserialize_with = "selected_pages")]
    pages: Option<Vec<usize>>,
}

// A malformed selection must never silently become a full-script download.
fn selected_pages<'de, D: serde::Deserializer<'de>>(
    input: D,
) -> std::result::Result<Option<Vec<usize>>, D::Error> {
    Vec::deserialize(input).map(Some)
}

pub(super) fn handles(action: &str) -> bool {
    matches!(
        action,
        "editionList"
            | "scriptEditionCover"
            | "editionPlan"
            | "editionCreate"
            | "editionRead"
            | "editionPdf"
            | "editionCsv"
            | "editionPacket"
            | "editionPacketPdf"
            | "editionPacketCsv"
    )
}

pub(super) fn init(db: &Connection) -> Result<()> {
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS script_editions (
            project_id TEXT NOT NULL,
            seq INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 1000),
            revision INTEGER NOT NULL,
            base INTEGER CHECK (base IS NULL OR (base > 0 AND base = seq - 1)),
            summary TEXT NOT NULL,
            proof_hash BLOB NOT NULL,
            digest BLOB NOT NULL,
            proof BLOB NOT NULL,
            PRIMARY KEY (project_id, seq),
            FOREIGN KEY (project_id, revision) REFERENCES revisions (id, revision),
            FOREIGN KEY (project_id, base) REFERENCES script_editions (project_id, seq)
        ) WITHOUT ROWID;",
    )?;
    Ok(())
}

impl Proposal {
    fn validate(&self) -> Result<()> {
        if self.revision < 1 || self.latest > MAX_EDITIONS {
            return Err(Invalid("Invalid screenplay revision or edition number"));
        }
        if self.base.is_some_and(|seq| seq == 0 || seq != self.latest) {
            return Err(Invalid("Lock to the latest edition or start a new series"));
        }
        if self.name.chars().any(char::is_control)
            || !(1..=48).contains(&self.name.trim().chars().count())
        {
            return Err(Invalid(
                "An edition name needs 1 to 48 printable characters",
            ));
        }
        if !matches!(
            self.color.as_str(),
            "white"
                | "blue"
                | "pink"
                | "yellow"
                | "green"
                | "goldenrod"
                | "buff"
                | "salmon"
                | "cherry"
                | "tan"
        ) {
            return Err(Invalid("Unknown revision color"));
        }
        if crate::calendar::Date::parse(&self.date).is_none() {
            return Err(Invalid("Use a valid edition date in YYYY-MM-DD format"));
        }
        if !matches!(self.paper.as_str(), "a4" | "letter") {
            return Err(Invalid("Unknown paper size"));
        }
        Ok(())
    }
}

// The list verifies metadata without decompressing or reading page data.
// Binding the proof hash to the project also detects swapped rows on restore.
fn digest(id: &str, summary: &str, proof_hash: &[u8]) -> [u8; 32] {
    Sha256::new()
        .chain_update(id.as_bytes())
        .chain_update([0])
        .chain_update(summary.as_bytes())
        .chain_update([0])
        .chain_update(proof_hash)
        .finalize()
        .into()
}

fn summary_from_row(id: &str, row: &rusqlite::Row<'_>) -> Result<Summary> {
    let summary: String = row.get(3)?;
    let proof_hash: Vec<u8> = row.get(4)?;
    let stored: Vec<u8> = row.get(5)?;
    if proof_hash.len() != 32 || digest(id, &summary, &proof_hash).as_slice() != stored {
        return Err(CorruptEdition);
    }
    let summary: Summary = serde_json::from_str(&summary).map_err(|_| CorruptEdition)?;
    if summary.seq as i64 != row.get::<_, i64>(0)?
        || summary.revision != row.get::<_, i64>(1)?
        || summary.base.map(|v| v as i64) != row.get::<_, Option<i64>>(2)?
        || summary.renderer != RENDERER
        || summary.changed > summary.page_count
    {
        return Err(CorruptEdition);
    }
    Ok(summary)
}

fn encode(proof: &Proof) -> Result<Vec<u8>> {
    let raw = serde_json::to_vec(proof).map_err(|_| CorruptEdition)?;
    if raw.len() > MAX_PROOF {
        return Err(Invalid("The screenplay exceeds the edition layout limit"));
    }
    let data = compress_to_vec_zlib(&raw, 3);
    if data.len() > MAX_COMPRESSED {
        return Err(Invalid("The compressed edition exceeds the storage limit"));
    }
    Ok(data)
}

fn check_pages(summary: &Summary, proof: &Proof) -> Result<()> {
    if summary.page_count != proof.layout.pages.len()
        || summary.page_count != proof.changes.len()
        || summary.changed
            != proof
                .changes
                .iter()
                .filter(|c| c.kind != "unchanged")
                .count()
    {
        return Err(CorruptEdition);
    }
    for (page, change) in proof.layout.pages.iter().zip(&proof.changes) {
        if page.label.is_none()
            || page.number != change.number
            || change.issued == 0
            || change.issued > summary.seq
            || !matches!(
                change.kind.as_str(),
                "original" | "unchanged" | "revised" | "inserted" | "omitted"
            )
        {
            return Err(CorruptEdition);
        }
    }
    Ok(())
}

fn printed_numbers(layout: &Layout, scene_count: usize) -> Vec<Option<&str>> {
    // Both margins carry the same scene label. Expose the number on this
    // particular proof, including inserted scenes, without editing the script.
    let mut numbers = vec![None; scene_count];
    for line in layout.pages.iter().flat_map(|page| &page.lines) {
        if line.kind == "number"
            && let Some(number) = line.scene.and_then(|i| numbers.get_mut(i))
        {
            number.get_or_insert(line.text.as_str());
        }
    }
    numbers
}

fn response(project: &Project, summary: &Summary, proof: &Proof) -> Value {
    let numbers = printed_numbers(&proof.layout, project.scenes.len());
    let scenes = project
        .scenes
        .iter()
        .zip(numbers)
        .map(|(scene, printed)| {
            let title = if scene.omitted {
                "OMITTED"
            } else {
                scene.title.as_str()
            };
            let mut row = json!({"id": scene.id, "title": title});
            if let Some(number) = printed.or(scene.production_number.as_deref()) {
                row["productionNumber"] = json!(number);
            }
            row
        })
        .collect::<Vec<_>>();
    json!({
        "summary": summary, "layout": proof.layout, "changes": proof.changes, "scenes": scenes
    })
}

impl Store {
    pub(super) fn editions(
        &self,
        action: &str,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        match action {
            "scriptEditionCover" => {
                let Cover { id, revision } = parse(payload)?;
                let source = self.script_wording_source(&id, revision)?;
                let mut cover = json!({"id":id, "revision":revision, "title":source.header.title});
                if let Some(mut page) = source.header.title_page.clone() {
                    page.contact.clear();
                    cover["titlePage"] = json!(page);
                }
                Ok(cover)
            }
            "editionList" => {
                let List { id } = parse(payload)?;
                self.edition_list(&id)
            }
            "editionPlan" | "editionCreate" => {
                self.propose_edition(parse(payload)?, caller, action == "editionCreate")
            }
            "editionRead" => {
                let Read { id, seq } = parse(payload)?;
                let (summary, proof, project) = self.issued(&id, seq)?;
                Ok(response(&project, &summary, &proof))
            }
            "editionPacket" | "editionPacketCsv" | "editionPacketPdf" => {
                self.edition_packet(action, parse(payload)?)
            }
            "editionPdf" | "editionCsv" => {
                let Print { id, seq, pages } = parse(payload)?;
                let (summary, proof, project) = self.issued(&id, seq)?;
                if action == "editionCsv" {
                    let numbers = printed_numbers(&proof.layout, project.scenes.len());
                    sheet::export(&self.0, &id, &summary, &proof, pages, &numbers)
                        .map(Value::String)
                } else {
                    pdf::edition(proof.layout, pages, &project).map(Value::String)
                }
            }
            _ => Err(Invalid("Unknown edition command")),
        }
    }

    fn edition_list(&self, id: &str) -> Result<Value> {
        let active: bool = self.0.query_row(
            "SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1 AND archived=0)",
            [id],
            |r| r.get(0),
        )?;
        if !active {
            return Err(NotFound);
        }
        let mut statement = self.0.prepare(
            "SELECT seq,revision,base,summary,proof_hash,digest FROM script_editions
             WHERE project_id=?1 ORDER BY seq DESC",
        )?;
        let mut rows = statement.query([id])?;
        let mut list = Vec::new();
        while let Some(row) = rows.next()? {
            let summary = summary_from_row(id, row)?;
            list.push(json!(summary));
        }
        Ok(Value::Array(list))
    }

    // Both page rendering and bookmark recovery use this exact snapshot.
    // A private address must not leak via title pages or a prior locked layout.
    fn edition_project(&self, id: &str, revision: Option<i64>) -> Result<Project> {
        let mut project = self.edition_source(id, revision)?;
        if let Some(page) = &mut project.title_page {
            page.contact.clear();
        }
        Ok(project)
    }

    fn issued(&self, id: &str, seq: usize) -> Result<(Summary, Proof, Project)> {
        if !(1..=MAX_EDITIONS).contains(&seq) {
            return Err(Invalid("Invalid edition number"));
        }
        let mut statement = self.0.prepare(
            "SELECT seq,e.revision,base,summary,proof_hash,digest,proof FROM script_editions e
             JOIN projects p ON p.id=e.project_id
             WHERE project_id=?1 AND seq=?2 AND p.archived=0",
        )?;
        let mut rows = statement.query(params![id, seq as i64])?;
        let row = rows.next()?.ok_or(NotFound)?;
        let summary = summary_from_row(id, row)?;
        let hash: Vec<u8> = row.get(4)?;
        let data = row.get_ref(6)?.as_blob().map_err(|_| CorruptEdition)?;
        if data.len() > MAX_COMPRESSED || Sha256::digest(data).as_slice() != hash {
            return Err(CorruptEdition);
        }
        let raw = decompress_to_vec_zlib_with_limit(data, MAX_PROOF).map_err(|_| CorruptEdition)?;
        let proof: Proof = serde_json::from_slice(&raw).map_err(|_| CorruptEdition)?;
        check_pages(&summary, &proof)?;
        let project = self.edition_project(id, Some(summary.revision))?;
        Ok((summary, proof, project))
    }

    fn propose_edition(&self, req: Proposal, caller: Caller<'_>, create: bool) -> Result<Value> {
        req.validate()?;
        let project = self.edition_project(&req.id, None)?;
        if req.revision != project.revision {
            return Err(Conflict);
        }
        // The edition sequence advances independently of script saves. The
        // immediate write transaction covers both checks through insertion.
        let (latest, revision, used): (u32, i64, u32) = self.0.query_row(
            "SELECT COALESCE(MAX(seq),0), COALESCE(MAX(revision),0),
                    COALESCE(SUM(length(proof)),0) FROM script_editions WHERE project_id=?1",
            [&req.id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
        )?;
        let latest = latest as usize;
        if req.latest != latest || revision > project.revision {
            return Err(Conflict);
        }
        if latest >= MAX_EDITIONS {
            return Err(Invalid("This project has reached its edition limit"));
        }
        let prior = req.base.map(|seq| self.issued(&req.id, seq)).transpose()?;
        if let Some((base, _, _)) = &prior
            && (base.paper != req.paper
                || base.include_title != req.include_title
                || base.show_numbers != req.show_numbers)
        {
            return Err(Invalid(
                "Keep the paper, title page and numbering settings of the locked edition",
            ));
        }
        let mut summary = Summary {
            seq: latest + 1,
            revision: project.revision,
            base: req.base,
            name: req.name.trim().to_owned(),
            color: req.color,
            date: req.date,
            paper: req.paper,
            include_title: req.include_title,
            show_numbers: req.show_numbers,
            created_at: self.0.query_row(
                "SELECT CAST(unixepoch('subsec') * 1000 AS INTEGER)",
                [],
                |r| r.get(0),
            )?,
            author: match caller {
                Caller::Named(user) | Caller::Managed(user) => Some(user.display_name.clone()),
                Caller::Desktop | Caller::Shared => None,
            },
            page_count: 0,
            changed: 0,
            renderer: RENDERER,
        };
        let base = prior
            .as_ref()
            .map(|(_, proof, project)| (project, &proof.layout, proof.changes.as_slice()));
        let (layout, changes) = presentation::present(&project, &summary, base)?;
        drop(prior);
        summary.page_count = layout.pages.len();
        summary.changed = changes.iter().filter(|c| c.kind != "unchanged").count();
        if create && summary.base.is_some() && summary.changed == 0 {
            return Err(Invalid("No pages have changed since the last edition"));
        }
        let proof = Proof { layout, changes };
        check_pages(&summary, &proof)?;
        let data = encode(&proof)?;
        if (used as usize).saturating_add(data.len()) > MAX_STORAGE {
            return Err(Invalid(
                "This project has reached its edition storage limit",
            ));
        }
        if create {
            let text = serde_json::to_string(&summary).map_err(|_| CorruptEdition)?;
            let hash = Sha256::digest(&data);
            let signature = digest(&req.id, &text, &hash);
            self.0.execute(
                "INSERT INTO script_editions
                 (project_id,seq,revision,base,summary,proof_hash,digest,proof)
                 VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
                params![
                    req.id,
                    summary.seq as i64,
                    summary.revision,
                    summary.base.map(|v| v as i64),
                    text,
                    hash.as_slice(),
                    signature.as_slice(),
                    data
                ],
            )?;
        }
        Ok(response(&project, &summary, &proof))
    }
}
