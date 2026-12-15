//! Public journal wording and translations have separate identities from
//! screenplay lines. Objective notes and internal stage titles are private.
use super::{BTreeMap, HashMap, Notice, Project, Status, Translation, approved, reconcile_targets};

type Targets = BTreeMap<String, Translation>;

struct Original<'a> {
    owner: &'a str,
    text: &'a str,
    targets: &'a Targets,
}

fn index(project: &Project) -> HashMap<&str, Original<'_>> {
    let mut words = HashMap::new();
    for objective in project.objectives.iter().flatten() {
        let owner = objective.id.as_str();
        if let Some(targets) = &objective.translations {
            words.insert(
                owner,
                Original {
                    owner,
                    text: &objective.title,
                    targets,
                },
            );
        }
        for stage in &objective.stages {
            if let Some(targets) = &stage.translations {
                words.insert(
                    stage.id.as_str(),
                    Original {
                        owner,
                        text: &stage.text,
                        targets,
                    },
                );
            }
        }
    }
    words
}

fn visit(project: &mut Project, mut handle: impl FnMut(&str, &str, &str, &mut Targets)) {
    for objective in project.objectives.iter_mut().flatten() {
        if let Some(targets) = &mut objective.translations {
            handle(&objective.id, &objective.id, &objective.title, targets);
        }
        for stage in &mut objective.stages {
            if let Some(targets) = &mut stage.translations {
                handle(&objective.id, &stage.id, &stage.text, targets);
            }
        }
    }
}

// Changing source wording does not renew an inherited translation approval.
// Historical restores deliberately retain the approval of the restored copy.
pub(crate) fn on_save(previous: &Project, project: &mut Project) {
    if project.objectives.is_none() {
        return;
    }
    let prior = index(previous);
    visit(project, |owner, id, source, targets| {
        let Some(old) = prior
            .get(id)
            .filter(|v| v.text != source || v.owner != owner)
        else {
            return;
        };
        let inherited = approved(old.targets).collect::<HashMap<_, _>>();
        for (locale, target) in targets {
            if matches!(target.status, Status::Final)
                && inherited.get(&locale.to_ascii_lowercase()) == Some(&target.text.as_str())
            {
                target.status = Status::Review;
            }
        }
    });
}

pub(super) fn reconcile(
    base: &Project,
    local: &Project,
    latest: &Project,
    merged: &mut Project,
) -> Vec<Notice> {
    let mut notices = Vec::new();
    if merged.objectives.is_none() {
        return notices;
    }
    let [base, left, right] = [base, local, latest].map(index);
    visit(merged, |owner, id, source, targets| {
        let same = |row: &&Original| row.text == source && row.owner == owner;
        let matching = [left.get(id), right.get(id)]
            .into_iter()
            .flatten()
            .filter(same)
            .map(|row| row.targets);
        let stale = base.get(id).filter(|row| !same(row)).map(|row| row.targets);
        let locales = reconcile_targets(targets, matching, stale);
        if !locales.is_empty() {
            notices.push(Notice {
                objective_id: Some(owner.to_owned()),
                line_id: id.to_owned(),
                status: false,
                pickup: false,
                locales,
            });
        }
    });
    notices
}
