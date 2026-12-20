//! Cross-scene wording changes are recomputed from one immutable revision.
//! Only the selected, changed scenes are held until the atomic write.
use super::{Problem, Request, fields, scan::Scan};
use crate::{
    Caller,
    Error::Invalid,
    Result, Store,
    model::{Scene, Status, Voice},
};
use serde_json::{Value, json};

const CHANGE_BYTES: usize = 32 * 1024 * 1024;
const AREAS: &[&str] = &["script", "scenes", "choices", "production", "translations"];

// The field visitor can only demote a final approval or a recorded line.
// Count these before and after the visit without cloning the original scene.
pub(super) fn approved(scene: &Scene) -> (usize, usize) {
    let mut recorded = 0;
    let mut approved = 0;
    for block in &scene.blocks {
        let meta = block.meta.as_ref();
        if matches!(meta.and_then(|m| m.voice), Some(Voice::Recorded)) {
            recorded += 1;
        }
        if meta.and_then(|m| m.status).unwrap_or(scene.status) == Status::Final {
            approved += 1;
        }
    }
    let blocks = scene
        .blocks
        .iter()
        .filter_map(|b| b.meta.as_ref()?.translations.as_ref());
    let choices = scene.choices.iter().filter_map(|c| c.translations.as_ref());
    for copies in blocks.chain(choices) {
        approved += copies
            .values()
            .filter(|v| v.status == Status::Final)
            .count();
    }
    (recorded, approved)
}

impl Store {
    pub(crate) fn script_find(
        &self,
        action: &str,
        request: Request,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Request {
            id,
            revision,
            project,
            query,
            offset,
            limit,
            selection,
        } = request;
        let apply = action == "applyScriptReplace";
        let transform = apply || action == "previewScriptReplace";
        if project.is_some()
            || query.replacement.is_none() && (transform || selection.is_some())
            || query.areas.iter().any(|a| !AREAS.contains(&a.as_str()))
            || transform && offset.is_some()
            || apply && limit.is_some()
        {
            return Err(Invalid("Expected a saved script and a wording query"));
        }
        let source = self.script_wording_source(&id, revision)?;
        let header = &source.header;
        let names = fields::Index::new(header);
        let inspect = fields::script::for_scenes(&header.line_fields, &header.variables, &names);
        let mut changed = Vec::new();
        let mut scene_count = 0;
        let mut pickups = 0;
        let mut approvals = 0;
        let mut bytes = 0;
        let mut scan = match Scan::new(
            &query,
            selection,
            transform,
            offset.unwrap_or(0),
            limit.unwrap_or(40),
        ) {
            Ok(scan) => scan,
            Err(error) if !apply => return Ok(json!({"error":error})),
            Err(_) => return Err(Invalid("Invalid replacement selection")),
        };
        if transform && limit.is_some() {
            scan.include_first_page();
        }
        let schema =
            crate::production::Schema::new(header.line_fields.as_deref().unwrap_or_default())?;
        let speakers = header.characters.iter().map(|p| p.id.as_str()).collect();
        let variables = header.variables();
        let mut problem = None;
        let result = source.visit(|mut scene, size| {
            if scene.omitted || !query.scene_ids.is_empty() && !query.scene_ids.contains(&scene.id)
            {
                return Ok(());
            }
            let prior = scan.counts();
            let before = transform.then(|| approved(&scene));
            inspect(&mut scene, &mut |field, text, emphasis| {
                scan.visit(field, text, emphasis).map_err(|why| {
                    problem = Some(why);
                    Invalid("Search stopped")
                })
            })?;
            if let Some((recorded, final_count)) = before
                && scan.counts() != prior
            {
                bytes += size;
                if bytes > CHANGE_BYTES {
                    problem = Some(Problem::Limit);
                    return Err(Invalid("Too many scenes in replacement"));
                }
                // Wording edits cannot retarget choices. Validate edited text,
                // styles and translations before offering confirmation. The
                // write still enforces the full set of cross-scene rules.
                if scene
                    .validate_lines(
                        &mut Default::default(),
                        &speakers,
                        &schema,
                        &variables,
                        |_| true,
                    )
                    .is_err()
                {
                    problem = Some(Problem::Invalid);
                    return Err(Invalid("Invalid replacement text"));
                }
                if !source.fits(&scene)? {
                    problem = Some(Problem::Limit);
                    return Err(Invalid("Replacement exceeds the scene limit"));
                }
                let after = approved(&scene);
                pickups += recorded.saturating_sub(after.0);
                approvals += final_count.saturating_sub(after.1);
                scene_count += 1;
                if apply {
                    changed.push(scene);
                }
            }
            Ok(())
        });
        if !apply && let Some(error) = problem {
            return Ok(json!({"error":error}));
        }
        result?;
        let mut report = match scan.finish_for(None) {
            Ok(value) => value,
            Err(error) if !apply => return Ok(json!({"error":error})),
            Err(_) => return Err(Invalid("Invalid replacement selection")),
        };
        if apply {
            if changed.is_empty() {
                return Err(Invalid("No wording changes selected"));
            }
            return self.save_paged_wording(&id, revision, changed, caller);
        }
        if transform {
            report["scenes"] = json!(scene_count);
            report["pickups"] = json!(pickups);
            report["approvals"] = json!(approvals);
        }
        Ok(report)
    }
}
