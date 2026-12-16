//! Editable review copies contain literal, read-only reference values alongside
//! two blank text columns. A review key stays with its row through sorting.
use super::review::{self, COLUMNS, MAX_ROWS, Reference};
use crate::{
    Error::Invalid,
    Result,
    model::{MAX_BYTES, Project},
    office_package::Archive,
    office_reader,
    spreadsheet::{self, Cell::*, Sheet},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use std::collections::HashSet;
const TOO_LARGE: &str = "Review workbook exceeds its size limit. Select fewer lines";
pub(super) const TYPES: &str = r#"<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>
<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>"#;
pub(super) const BOOK: &str = r#"<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<bookViews><workbookView/></bookViews>
<sheets>
<sheet name="Dialogue" sheetId="1" r:id="rId1"/>
<sheet name="Instructions" sheetId="2" r:id="rId2"/>
</sheets></workbook>"#;
pub(super) const LINKS: &str = r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>
<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>"#;

pub(super) fn export(project: &Project, ids: &[String]) -> Result<String> {
    if ids.is_empty()
        || ids.len() > MAX_ROWS
        || ids.iter().collect::<HashSet<_>>().len() != ids.len()
    {
        return Err(Invalid("Select distinct, active dialogue lines"));
    }
    let mut headings = Default::default();
    let lines = review::lines(project, &mut headings);
    let names = review::cast(project);
    let batch = review::Batch::new(project.revision, ids);
    let mut zip = Archive::new(MAX_BYTES, office_reader::XML, TOO_LARGE);
    spreadsheet::start(&mut zip, TYPES, BOOK, LINKS)?;
    zip.part("xl/worksheets/sheet1.xml", |part| {
        let mut sheet = Sheet::start(part, &COLUMNS, 1)?;
        let mut remaining = MAX_BYTES;
        for id in ids {
            let &ctx = lines
                .get(id.as_str())
                .ok_or(Invalid("Select active dialogue lines"))?;
            let reference = Reference::new(ctx, &names);
            let key = batch.key(project, &reference);
            let original = reference.values();
            for text in original.into_iter().chain([key.as_str()]) {
                if text.chars().any(|c| {
                    matches!(c, '\u{fffe}' | '\u{ffff}')
                        || c < ' ' && !matches!(c, '\t' | '\n' | '\r')
                }) {
                    return Err(Invalid("Invalid worksheet text"));
                }
                remaining = remaining
                    .checked_sub(text.len())
                    .ok_or(Invalid(TOO_LARGE))?;
            }
            let [id, scene, speaker, listener, text, direction] = original;
            sheet.row(
                &[
                    Text(id),
                    Wrap(scene),
                    Label(speaker),
                    Wrap(listener),
                    Wrap(text),
                    Entry,
                    Wrap(direction),
                    Entry,
                    Text(&key),
                ],
                0,
            )?;
        }
        sheet.end(Some(ids.len()))
    })?;
    zip.part("xl/worksheets/sheet2.xml",|part|{
    let mut guide=Sheet::start(part,&[("PLOTEMA",26),("Dialogue review",86)],0)?;
    guide.row(&[Label("Exported revision"),Number(project.revision)],26)?;
    guide.row(&[Label("Dialogue lines"),Count(ids.len())],26)?;
    for (heading,detail) in [
       ("1    Propose a change","Use the shaded New text and New direction columns on the Dialogue sheet. Enter the full replacement as plain text. Leave cells blank to keep the current wording."),
       ("2    Keep each row together","Sort complete rows only. Keep the column names, original content, line IDs and review keys intact. Comments and formulas cannot be imported."),
       ("3    Return the workbook","Clear filters and unhide rows before saving as XLSX. Only visible rows are reviewed. Missing rows leave the script unchanged."),
       ("4    Review in Plotema","Open Dialogue, choose the review workbook tool and compare returned edits in the original project. The writer can accept each cell separately."),
    ]{
        guide.row(&[Label(heading),Wrap(detail)],52)?;
    }
    guide.end(None)
 })?;
    let bytes = zip.finish()?;
    // Enforce the importer's own XML limits on the finished copy as well.
    let sheet = super::xlsx::review(&bytes).map_err(|_| Invalid(TOO_LARGE))?;
    if sheet.rows.len() != ids.len() + 1 {
        return Err(Invalid(TOO_LARGE));
    }
    Ok(STANDARD.encode(bytes))
}
