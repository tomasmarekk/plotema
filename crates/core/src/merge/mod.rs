//! Three-way reconciliation of an unsaved draft with a newer saved script.
//! The caller supplies one draft. Both historical inputs are read from this
//! workspace under the same authorization snapshot as the final write.
pub(crate) mod approvals;
mod dependencies;
mod document;
mod fields;
mod order;
pub(super) mod wording;

use crate::{
    Caller,
    Error::{Conflict as Stale, Invalid},
    Result, Store,
    model::Project,
    production::Kind as FieldKind,
    storage::Commit,
};
use document::{Doc, Key};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{BTreeSet, HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    project: Project,
    latest_revision: Option<i64>,
    #[serde(default)]
    resolutions: Vec<Decision>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Side {
    Local,
    Latest,
    Custom,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Decision {
    id: String,
    side: Side,
    text: Option<String>,
}

#[derive(Serialize)]
struct Conflict {
    id: String,
    kind: &'static str,
    path: Vec<String>,
    base: Option<Value>,
    local: Option<Value>,
    latest: Option<Value>,
    editable: bool,
}

#[derive(Default)]
struct Context {
    decisions: HashMap<String, Decision>,
    conflicts: Vec<Conflict>,
    unresolved: bool,
    text_fields: HashSet<String>,
}

type Sides<'a> = [Option<&'a Value>; 3];

impl Context {
    fn new(items: Vec<Decision>) -> Result<Self> {
        let mut ctx = Self::default();
        for item in items {
            if item.text.is_some() != (item.side == Side::Custom)
                || ctx.decisions.insert(item.id.clone(), item).is_some()
            {
                return Err(Invalid("Invalid or duplicate merge resolution"));
            }
        }
        Ok(ctx)
    }

    fn decide(
        &mut self,
        kind: &'static str,
        path: &[String],
        values: Sides,
        editable: bool,
    ) -> Result<Decision> {
        // IDs stay independent of user choices. Paths use identifiers, never
        // physical indices, so resolving a deletion cannot renumber later rows.
        let id = format!("{kind}/{}", path.join("/"));
        let answer = if let Some(item) = self.decisions.remove(&id) {
            if item.side == Side::Custom && !editable {
                return Err(Invalid("Only editable text supports a custom resolution"));
            }
            item
        } else {
            self.unresolved = true;
            Decision {
                id: String::new(),
                side: Side::Latest,
                text: None,
            }
        };
        let [base, local, latest] = values.map(|s| s.cloned());
        self.conflicts.push(Conflict {
            id,
            kind,
            path: path.to_vec(),
            base,
            local,
            latest,
            editable,
        });
        Ok(answer)
    }
}

fn combine(
    ctx: &mut Context,
    base: &Project,
    local: &Project,
    latest: &Project,
) -> Result<Result<Project>> {
    let mut locales = HashMap::new();
    let docs = [
        Doc::split(base, &mut locales)?,
        Doc::split(local, &mut locales)?,
        Doc::split(latest, &mut locales)?,
    ];
    let mut output = Doc::default();
    // Both branches must agree the value is free text. List option IDs are
    // also strings on the wire, but cannot take a custom text resolution.
    let columns = |p: &Project| {
        p.line_fields
            .iter()
            .flatten()
            .filter(|f| f.kind == FieldKind::Text)
            .map(|f| f.id.clone())
            .collect::<HashSet<_>>()
    };
    ctx.text_fields = columns(local)
        .intersection(&columns(latest))
        .cloned()
        .collect();
    let nested = [base, local, latest].iter().any(|p| p.outline.is_some());
    let mut moved = HashSet::new();
    let slots: BTreeSet<_> = docs.iter().flat_map(|d| d.order.keys()).collect();
    for slot in slots {
        let orders = docs
            .each_ref()
            .map(|d| d.order.get(slot).map(Vec::as_slice).unwrap_or_default());
        if !orders[0].is_empty() && orders[1] != orders[2] {
            for side in &orders[1..] {
                if *side != orders[0] {
                    moved.extend(
                        order::moved(orders[0], side)
                            .into_iter()
                            .map(|id| slot.member(id)),
                    );
                }
            }
        }
        let significant = matches!(
            slot.area,
            "blocks" | "choices" | "outline" | "stages" | "knowledge" | "worldEvents" | "variants"
        );
        let merged = order::merge(ctx, &slot.order_path(nested), orders, significant)?;
        output.order.insert(slot.clone(), merged);
    }
    let rules = dependencies::plan(ctx, &docs, &moved)?;
    let objects: BTreeSet<_> = docs.iter().flat_map(|d| d.rows.keys()).collect();
    for key in objects {
        let sides = docs.each_ref().map(|d| d.rows.get(key));
        let representative = sides[0].or(sides[2]).or(sides[1]).unwrap();
        let mut path = key.path(representative);
        let value = rules.merge(ctx, key, sides, &mut path, moved.contains(key))?;
        if let Some(mut item) = value {
            if key.area == "project" {
                item["revision"] = json!(latest.revision);
                item["updatedAt"] = json!(latest.updated_at);
            }
            output.rows.insert(key.clone(), item);
        }
    }
    Ok(if rules.incompatible {
        Err(Invalid(
            "Conflicting dependency decisions. Review the affected objects together",
        ))
    } else {
        output.finish()
    })
}

impl Store {
    pub(super) fn merge(
        &self,
        action: &str,
        request: Request,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let Request {
            project: local,
            latest_revision,
            resolutions,
        } = request;
        let apply = action == "mergeApply";
        if local.revision < 1 || (apply && latest_revision.is_none()) {
            return Err(Invalid(
                "Merge requires a saved base and the reviewed revision on apply",
            ));
        }
        local.validate()?;
        let latest = self.snapshot(&local.id, None, true)?;
        if latest_revision.is_some_and(|expected| expected != latest.revision) {
            return Err(Stale);
        }
        if local.revision >= latest.revision {
            return Err(Invalid(
                "The draft must be based on an earlier saved revision",
            ));
        }
        let base = self.snapshot(&local.id, Some(local.revision), true)?;
        let mut ctx = Context::new(resolutions)?;
        let candidate = combine(&mut ctx, &base, &local, &latest)?;
        if !ctx.decisions.is_empty() || (apply && ctx.unresolved) {
            return Err(Invalid("Unknown or missing merge resolution"));
        }
        let mut notices = Vec::new();
        let candidate = candidate.and_then(|mut merged| {
            merged.validate()?;
            notices = approvals::reconcile(&base, &local, &latest, &mut merged);
            merged.validate()?;
            Ok(merged)
        });
        if apply {
            return self.write(candidate?, Commit::Merge(base.revision), caller);
        }
        let problem = candidate.as_ref().err().map(ToString::to_string);
        Ok(json!({
            "revision":latest.revision,"conflicts":ctx.conflicts,
            "notices":notices,"problem":problem,"result":candidate.ok(),
        }))
    }
}
