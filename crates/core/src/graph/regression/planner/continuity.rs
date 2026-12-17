//! Find paths that exercise a rule under a different arrival state.
//! A failing example is useful coverage. It never makes the rule pass.
use super::{Baseline, Kind, Plan, Project, Result, Step, Target, choose, compare};
use crate::{
    Error::Invalid,
    graph::continuity_suite::{Book, MAX_WORK},
};
use std::collections::{BTreeMap, HashMap};

pub(super) fn plan<'a>(
    project: &'a Project,
    normal: &[&Baseline],
    custom: usize,
) -> Result<Plan<'a>> {
    let recorded = compare::recorded(project, normal)?;
    let book = Book::new(project);
    let mut covered = vec![[false; 2]; book.rules.len()];
    let mut budget = MAX_WORK;
    for path in &recorded.visits {
        book.read(path, &mut budget, |i, _, actual, _| {
            covered[i][usize::from(actual != book.rules[i].expected)] = true;
        })
        .ok_or(Invalid("Too many events to plan continuity for this suite"))?;
    }

    // Search independently per arc, fact or object. Merge the proofs by
    // choice prefix, preserving loop visits even when the player state is
    // identical. Each prefix gets the ordinary test planner's size checks.
    let (paths, proofs, complete) = book.witnesses(project);
    let mut scenes = HashMap::new();
    let mut destinations = HashMap::new();
    for (i, s) in project.scenes.iter().enumerate() {
        scenes.insert(s.id.as_str(), i);
        for choice in &s.choices {
            destinations.insert(choice.id.as_str(), choice.target.as_str());
        }
    }
    let mut tree = Vec::<Step>::with_capacity(paths.slots.len());
    for link in paths.slots {
        let step = if let Some(prefix) = link {
            let at = prefix.parent;
            let index = tree.len();
            tree[at].children.push(index);
            let scene = scenes[destinations[prefix.choice]];
            Step {
                parent: at,
                via: prefix.choice,
                depth: tree[at].depth + 1,
                observations: tree[at].observations + project.scenes[scene].choices.len(),
                hits: vec![],
                children: vec![],
            }
        } else {
            Step {
                parent: 0,
                via: "",
                depth: 0,
                observations: paths
                    .nodes
                    .first()
                    .map_or(0, |n| project.scenes[n.scene].choices.len()),
                hits: vec![],
                children: vec![],
            }
        };
        tree.push(step);
    }
    let mut targets = Vec::new();
    let mut slots = vec![[None; 2]; book.rules.len()];
    for (i, proof) in proofs.into_iter().enumerate() {
        for (outcome, via) in [proof.success, proof.failure].into_iter().enumerate() {
            let seen = covered[i][outcome];
            // Never report an impossible failure as missing coverage.
            // If the search was cut short, a full replay can still discover it.
            if outcome == 1 && !seen && via.is_none() && complete {
                continue;
            }
            let slot = targets.len();
            slots[i][outcome] = Some(slot);
            if !seen && let Some(at) = via {
                tree[at].hits.push(slot);
            }
            targets.push(Target {
                kind: if outcome == 0 {
                    Kind::Met
                } else {
                    Kind::Mismatch
                },
                id: "",
                rule: Some(book.rules[i]),
                covered: seen,
                found: seen || via.is_some(),
            });
        }
    }

    // A route found for one rule may also exercise a later rule whose
    // shortest example used a different prefix. Report those hits too and
    // remove them from the next round of proposals.
    let mut budget = MAX_WORK;
    let candidates = choose(project, &tree, targets.len(), |baseline, mismatches| {
        let path: Vec<_> = baseline
            .frames
            .iter()
            .map(|f| scenes[f.scene_id.as_str()])
            .collect();
        let mut first = BTreeMap::new();
        book.read(&path, &mut budget, |i, at, actual, origin| {
            let outcome = usize::from(actual != book.rules[i].expected);
            if let Some(slot) = slots[i][outcome]
                && !targets[slot].covered
            {
                targets[slot].found = true;
                first.entry(slot).or_insert(at);
                if outcome == 1 {
                    mismatches
                        .entry(slot)
                        .or_insert(super::Mismatch { actual, origin });
                }
            }
        })
        .ok_or(Invalid("Too many events on proposed continuity routes"))?;
        Ok(first.into_iter().unzip())
    })?;
    Ok(Plan {
        complete,
        targets,
        candidates,
        failed: recorded.results.iter().filter(|r| !r.passed).count(),
        custom,
    })
}
