//! Publishing a draft in one branch must not silently release wording
//! another writer added to a private objective. Ask about visibility alone.
use super::{Context, Doc, Key, Result, Rules, Side, Value};

fn changed_copy(
    before: Option<&Value>,
    private: &Value,
    public: Option<&Value>,
    source: &str,
) -> bool {
    [source, "translations"].iter().any(|key| {
        let value = &private[*key];
        !value.is_null()
            && before.is_none_or(|v| v[*key] != *value)
            && public.is_none_or(|v| v[*key] != *value)
    })
}

fn new_wording(docs: &[Doc; 3], objective: &Key, private: usize, public: usize) -> bool {
    let rows = docs.each_ref().map(|d| d.rows.get(objective));
    if changed_copy(rows[0], rows[private].unwrap(), rows[public], "title") {
        return true;
    }
    let slot = Key::new("stages", &objective.id);
    docs[private]
        .order
        .get(&slot)
        .into_iter()
        .flatten()
        .any(|id| {
            let key = Key::new("stages", id);
            // A transfer can bring new private words into this objective
            // without editing the wording of the stage itself.
            let in_goal = |side: usize| {
                docs[side]
                    .rows
                    .get(&key)
                    .filter(|row| row["$objective"] == objective.id)
            };
            changed_copy(
                in_goal(0),
                &docs[private].rows[&key],
                in_goal(public),
                "text",
            )
        })
}

pub(super) fn plan(ctx: &mut Context, docs: &[Doc; 3], rules: &mut Rules) -> Result<()> {
    for (key, left) in &docs[1].rows {
        if key.area == "stages" {
            // Moving a stage can publish it even when neither writer changed
            // the visibility of the containing objectives.
            if let Some(right) = docs[2].rows.get(key)
                && left["$objective"] != right["$objective"]
                && let Some(base) = docs[0].rows.get(key)
            {
                let published = |side: usize, stage: &Value| {
                    let owner = Key::new("objectives", stage["$objective"].as_str().unwrap());
                    docs[side].rows[&owner]["published"] == true
                };
                let (private, public) = if published(1, left) {
                    (right, left)
                } else {
                    (left, right)
                };
                if published(1, left) != published(2, right)
                    && changed_copy(Some(base), private, Some(public), "text")
                {
                    let values = [base, left, right].map(|row| row.get("$objective"));
                    let mut path = key.path(base);
                    path.push("$objective".into());
                    let decision = ctx.decide("dependency", &path, values, false)?;
                    rules.choose(
                        key,
                        "$objective",
                        if decision.side == Side::Local { 1 } else { 2 },
                    );
                }
            }
            continue;
        }
        if key.area != "objectives" {
            continue;
        }
        let Some(right) = docs[2].rows.get(key) else {
            continue;
        };
        let previous = docs[0].rows.get(key);
        if left["published"] == right["published"]
            || previous.is_some_and(|row| row["published"] == true)
        {
            continue;
        }
        let private = if left["published"] == false { 1 } else { 2 };
        if !new_wording(docs, key, private, 3 - private) {
            continue;
        }
        let values = [previous, Some(left), Some(right)].map(|row| row.map(|v| &v["published"]));
        let mut path = key.path(left);
        path.push("$published".into());
        let decision = ctx.decide("dependency", &path, values, false)?;
        rules.choose(
            key,
            "published",
            if decision.side == Side::Local { 1 } else { 2 },
        );
    }
    Ok(())
}
