//! Production tags are header records. Read a scene body only to check a
//! passage, propose a mention or inspect a specific scene in the editor.
use super::{Directory, Entry, PAGE, PAGE_BYTES, paged, workload::Source, world::patch};
use crate::{
    Error::{Corrupt, Invalid},
    Result, Store,
    breakdown::{
        Element, Tag,
        anchors::{Hits, Scanner},
        paged as breakdown,
    },
    model::{Project, Scene, valid_id},
    parse,
    storage::incremental::Verified,
};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap};

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(super) struct Changes {
    elements: Vec<Element>,
    remove_elements: Vec<String>,
    tags: Vec<Tag>,
    remove_tags: Vec<String>,
}

impl Changes {
    fn apply(self, p: &mut Project) -> Result<()> {
        if !self.elements.is_empty() || !self.remove_elements.is_empty() {
            patch(
                p.elements.get_or_insert_default(),
                self.elements,
                &self.remove_elements,
                |e| &e.id,
            )?;
        }
        if !self.tags.is_empty() || !self.remove_tags.is_empty() {
            patch(
                p.breakdown.get_or_insert_default(),
                self.tags,
                &self.remove_tags,
                |t| &t.id,
            )?;
        }
        p.validate_breakdown()?;
        if p.encoded()?.len() > paged::METADATA {
            return Err(Invalid("Paged script metadata exceeds 32 MiB"));
        }
        Ok(())
    }

    pub(super) fn save(
        self,
        db: &Store,
        previous: &Project,
        next: &mut Project,
        verified: &Verified,
        directory: &Directory,
    ) -> Result<()> {
        self.apply(next)?;
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        // A pre-existing tag can be missing or ambiguous after a rewrite.
        // Permit edits to its notes and quantity, but require an exact live
        // source when attaching or moving a tag.
        let prior = previous
            .breakdown
            .iter()
            .flatten()
            .map(|t| (&t.id, &t.anchor))
            .collect::<HashMap<_, _>>();
        let changed = next
            .breakdown
            .iter()
            .flatten()
            .filter(|t| prior.get(&t.id).copied() != Some(&t.anchor))
            .collect::<Vec<_>>();
        let mut scanner = Scanner::new(changed.iter().copied());
        let mut positions = BTreeSet::new();
        for tag in &changed {
            let pos = verified
                .positions
                .get(&tag.anchor.scene_id)
                .ok_or(Invalid("Unknown production scene"))?;
            if tag.anchor.block_id.is_some() {
                positions.insert(*pos);
            }
        }
        for pos in positions {
            let scene = db.read_member_at(&next.id, manifest, pos, 0)?;
            if verified.positions.get(&scene.id) != Some(&pos) {
                return Err(Corrupt);
            }
            scanner.observe(pos, &scene);
        }
        for tag in changed {
            if tag.anchor.block_id.is_some()
                && !scanner
                    .hits
                    .exact(&tag.id, verified.positions[&tag.anchor.scene_id])
            {
                return Err(Invalid("Production passage does not match the saved scene"));
            }
        }
        Ok(())
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    id: String,
    revision: i64,
    draft: Changes,
    query: breakdown::Query,
}

fn catalog(p: &Project) -> Value {
    let cast = p
        .characters
        .iter()
        .map(|c| json!({"id":c.id,"name":c.name}))
        .collect::<Vec<_>>();
    let templates = p
        .world
        .iter()
        .flat_map(|w| &w.templates)
        .map(|t| json!({"id":t.id,"name":t.name}))
        .collect::<Vec<_>>();
    let entries = p
        .world
        .iter()
        .flat_map(|w| &w.entries)
        .map(|e| json!({"id":e.id,"name":e.name,"aliases":e.aliases,"templateId":e.template_id}))
        .collect::<Vec<_>>();
    let mut production = json!({"characters":cast, "elements":p.elements.as_deref().unwrap_or_default(),
        "breakdown":p.breakdown.as_deref().unwrap_or_default()});
    if let Some(tree) = &p.outline {
        production["outline"] = json!(tree);
    }
    json!({"updatedAt":p.updated_at,"world":{"entries":entries,"templates":templates},
        "targets":[],"assets":[],"references":{},"protected":[],"production":production})
}

// Keep complete headings and placement for comparing historical requirements.
// Text, recording metadata, notes and translations stay out of both snapshots.
fn header(scene: &Scene) -> Scene {
    let mut row = Entry::new(scene, 0, 0).menu(Vec::new());
    row.heading.clone_from(&scene.heading);
    row.section.clone_from(&scene.section);
    row.location_id.clone_from(&scene.location_id);
    row.floor_id.clone_from(&scene.floor_id);
    row
}

impl Store {
    pub(super) fn breakdown_page(
        &self,
        p: &Project,
        directory: &Directory,
        offset: usize,
    ) -> Result<Value> {
        let Directory::Shared { manifest, .. } = directory else {
            return Err(Corrupt);
        };
        let total = directory.count();
        let mut rows = Vec::new();
        let mut bytes = 0;
        for pos in offset..total.min(offset + 512) {
            let scene = header(&self.read_member_at(&p.id, manifest, pos, 0)?);
            bytes += serde_json::to_vec(&scene).map_err(|_| Corrupt)?.len();
            if !rows.is_empty() && bytes > PAGE_BYTES {
                break;
            }
            rows.push(scene);
        }
        let mut result =
            json!({"id":p.id,"revision":p.revision,"offset":offset,"total":total,"rows":rows});
        if offset == 0 {
            result["catalog"] = catalog(p);
        }
        Ok(result)
    }

    pub(crate) fn script_breakdown(&self, payload: Value) -> Result<Value> {
        let Request {
            id,
            revision,
            draft,
            query,
        } = parse(payload)?;
        let (head, directory, mut p, _) = self.script_metadata(&id, revision)?;
        let Directory::Shared { manifest, .. } = &directory else {
            return Err(Corrupt);
        };
        let verified = self.verified_paged(&id, revision, &head)?;
        draft.apply(&mut p)?;
        for page in 0..directory.count().div_ceil(PAGE) {
            for row in directory.page(&self.0, &id, page)? {
                if verified.positions.get(&row.id) != Some(&p.scenes.len()) {
                    return Err(Corrupt);
                }
                p.scenes.push(row.menu(Vec::new()));
            }
        }
        breakdown::run(
            p,
            query,
            |line| verified.line_position(line),
            |pos| self.read_member_at(&id, manifest, pos, 0),
        )
    }

    pub(crate) fn breakdown_revision(&self, id: &str, revision: i64) -> Result<(Project, Hits)> {
        valid_id(id)?;
        let (_, bytes) = self.revision_bytes(id, Some(revision), false)?;
        if !paged::is_paged(&bytes) {
            let p = self.read(id, Some(revision))?;
            let mut scanner = Scanner::new(p.breakdown.iter().flatten());
            for (i, s) in p.scenes.iter().enumerate() {
                scanner.observe(i, s);
            }
            let hits = scanner.hits;
            return Ok((p, hits));
        }
        let mut source = Source::load(self, id, revision, &bytes)?;
        source.project.validate_breakdown().map_err(|_| Corrupt)?;
        let mut scanner = Scanner::new(source.project.breakdown.iter().flatten());
        let mut scenes = Vec::new();
        source.visit(self, |i, s| {
            scanner.observe(i, s);
            scenes.push(header(s));
            Ok(())
        })?;
        source.project.scenes = scenes;
        let hits = scanner.hits;
        Ok((source.project, hits))
    }
}
