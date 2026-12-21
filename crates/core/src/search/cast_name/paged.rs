//! Match the Full editor's ordinal order: complete scenes, including
//! translated text, followed by project-level prose. Only search can resume
//! from a cursor. Preview and commit recompute the selection from the head.
use super::{MAX_BYTES, MAX_HITS, Request, Scan, fields, prose, rename};
use crate::{
    Caller,
    Error::{Corrupt, Invalid},
    Result, Store,
    model::{Project, Status},
    parse,
    search::paged::approved,
};
use serde_json::{Value, json};
use std::collections::HashSet;

fn approved_goals(header: &Project) -> usize {
    header
        .objectives
        .iter()
        .flatten()
        .flat_map(|goal| {
            goal.translations
                .iter()
                .chain(goal.stages.iter().filter_map(|s| s.translations.as_ref()))
        })
        .flat_map(|copies| copies.values())
        .filter(|t| t.status == Status::Final)
        .count()
}

impl Store {
    pub(crate) fn script_name_scan(&self, mut payload: Value) -> Result<Value> {
        let cursor = payload
            .as_object_mut()
            .and_then(|p| p.remove("cursor"))
            .map(parse::<[usize; 4]>)
            .transpose()?;
        let req = Request::read(payload, true)?;
        self.visit_name_page(&req.id, req.revision, |mut header, count, read| {
            let [start, skip, seen, bytes] = cursor.unwrap_or_default();
            if start > count || seen > MAX_HITS || bytes > MAX_BYTES {
                return Err(Invalid("Invalid name cursor"));
            }
            let mut scan = Scan::new(&req)?.ok_or(Invalid("Expected a name form"))?;
            scan.seen = seen;
            scan.bytes = bytes;
            let names = fields::Index::new(&header);
            let mut response_bytes = 0;
            let mut next = None;
            // Keep each matched field intact for the context and proof views.
            // A page may end inside a scene or inside the project header.
            for pos in start..=count {
                if pos - start >= 128 {
                    next = Some([pos, 0, scan.seen, scan.bytes]);
                    break;
                }
                let offset = if pos == start { skip } else { 0 };
                let mut index = 0;
                let mut visit = |f: fields::Field<'_>,
                                 text: &str,
                                 _marks: Option<&mut Vec<crate::emphasis::Emphasis>>|
                 -> Result<Option<String>> {
                    if next.is_some() || !prose(f) {
                        return Ok(None);
                    }
                    if index < offset {
                        index += 1;
                        return Ok(None);
                    }
                    if response_bytes >= 1024 * 1024 || scan.fields.len() >= 1024 {
                        next = Some([pos, index, scan.seen, scan.bytes]);
                        return Ok(None);
                    }
                    index += 1;
                    let previous = scan.seen;
                    scan.visit(f, text, None)?;
                    if previous != scan.seen {
                        let row = scan.fields.last_mut().ok_or(Corrupt)?;
                        if pos < count {
                            row["caption"] = json!(format!("#{} · {}", pos + 1, f.title));
                            if let Some(id) = f.speaker_id {
                                row["speakerId"] = json!(id);
                            }
                        } else {
                            row["caption"] = json!(match f.kind {
                                "stage" | "beat" if f.locale.is_none() =>
                                    f.detail.unwrap_or(f.title),
                                _ => f.title,
                            });
                        }
                        response_bytes += serde_json::to_vec(row).map_err(|_| Corrupt)?.len();
                    }
                    Ok(None)
                };
                if pos == count {
                    fields::visit(&mut header, &mut visit)?;
                } else {
                    let mut scene = read(pos)?;
                    fields::script::for_scenes(&header.line_fields, &header.variables, &names)(
                        &mut scene, &mut visit,
                    )?;
                }
                if index < offset {
                    return Err(Invalid("Invalid name cursor"));
                }
                if next.is_some() {
                    break;
                }
            }
            let mut out = if next.is_none() {
                rename(&mut header.characters, &req)?.report()
            } else {
                json!({})
            };
            out["next"] = json!(next);
            out["fields"] = Value::Array(scan.fields);
            out["bytes"] = json!(response_bytes);
            out["scenes"] = json!(count);
            Ok(out)
        })
    }

    pub(crate) fn edit_script_name(
        &self,
        payload: Value,
        caller: Caller<'_>,
        apply: bool,
    ) -> Result<Value> {
        let req = Request::read(payload, false)?;
        self.revise_script_records(
            &req.id,
            req.revision,
            Some(&req.character_id),
            caller,
            apply,
            |previous, header, scenes| {
                let identity = rename(&mut header.characters, &req)?;
                let mut edited = false;
                let (mut approvals, mut pickups, mut tagged) = (0, 0, 0);
                if let Some(mut scan) = Scan::new(&req)? {
                    let names = fields::Index::new(previous);
                    let inspect = fields::script::for_scenes(
                        &previous.line_fields,
                        &previous.variables,
                        &names,
                    );
                    let mut tags: HashSet<_> = previous
                        .breakdown
                        .iter()
                        .flatten()
                        .filter_map(|tag| tag.anchor.block_id.as_deref())
                        .collect();
                    scenes.visit(
                        &mut scan,
                        // The same global hit and expansion limits apply even if
                        // the last selected mention is on the first page.
                        |_, _| true,
                        |scan, scene| {
                            let before = approved(scene);
                            scan.changed = false;
                            inspect(scene, &mut |field, text, marks| {
                                let change = scan.visit(field, text, marks)?;
                                if change.is_some()
                                    && field.area == "script"
                                    && tags.remove(field.id)
                                {
                                    tagged += 1;
                                }
                                Ok(change)
                            })?;
                            if scan.changed {
                                edited = true;
                                let after = approved(scene);
                                pickups += before.0 - after.0;
                                approvals += before.1 - after.1;
                            }
                            Ok(scan.changed)
                        },
                    )?;
                    scan.changed = false;
                    fields::visit(header, |f, text, marks| scan.visit(f, text, marks))?;
                    edited |= scan.changed;
                    approvals += approved_goals(previous) - approved_goals(header);
                    if !scan.selection.is_empty() {
                        return Err(Invalid("Unknown name match"));
                    }
                }
                if !identity.changed && !edited {
                    return Err(Invalid("No name or wording changes selected"));
                }
                let mut report = identity.report();
                report["impact"] = json!({"approvals":approvals,"pickups":pickups,"tagged":tagged});
                Ok(report)
            },
        )
    }
}
