//! A story test can only visit its start and the current targets of the
//! recorded decisions. A changed menu can still redirect the route to an
//! entirely different scene. Always resolve it against the verified head.
use super::{Directory, Entry, PAGE, continuity};
use crate::{
    Error::{Corrupt, NotFound},
    Result, Store,
    graph::regression::Route,
    model::{Choice, Project, Scene},
    storage::{Commit, decode},
};
use rusqlite::Connection;
use std::collections::{BTreeSet, HashMap, HashSet};

impl Directory {
    pub(super) fn selected<'a>(
        &self,
        db: &Connection,
        id: &str,
        positions: &HashMap<String, usize>,
        ids: impl IntoIterator<Item = &'a str>,
    ) -> Result<Vec<Entry>> {
        let mut pages = BTreeSet::new();
        let mut selected = HashSet::new();
        for key in ids {
            if let Some(&position) = positions.get(key) {
                pages.insert(position / PAGE);
                selected.insert(position);
            }
        }
        let mut entries = Vec::with_capacity(selected.len());
        for page in pages {
            for (i, row) in self.page(db, id, page)?.into_iter().enumerate() {
                let position = page * PAGE + i;
                if selected.contains(&position) {
                    if positions.get(&row.id) != Some(&position) {
                        return Err(Corrupt);
                    }
                    entries.push(row);
                }
            }
        }
        if entries.len() != selected.len() {
            return Err(Corrupt);
        }
        Ok(entries)
    }
}

impl Entry {
    pub(super) fn menu(self, choices: Vec<Choice>) -> Scene {
        Scene {
            id: self.id,
            title: self.title,
            production_number: self.number,
            heading: self.heading,
            status: self.status,
            omitted: self.omitted,
            choices,
            page_break_before: false,
            section: None,
            synopsis: String::new(),
            notes: String::new(),
            blocks: Vec::new(),
            shots: Vec::new(),
            storyline_ids: None,
            cast_ids: None,
            location_id: None,
            floor_id: None,
            asset_ids: None,
            pin: None,
        }
    }
}

impl Store {
    // The test projection keeps sparse scene indices. Resolve paragraph order
    // only in scenes that both carry a continuity event and were actually
    // visited. A loop reads the underlying scene once, even on a long route.
    pub(crate) fn comparison_places<'a>(
        &self,
        id: &str,
        revision: i64,
        project: &'a Project,
        visits: &[usize],
    ) -> Result<HashMap<&'a str, (usize, usize)>> {
        let wanted: HashSet<_> = continuity::anchors(project).collect();
        let mut places = HashMap::new();
        if wanted.is_empty() {
            return Ok(places);
        }
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let directory = self.read_directory(id, revision, &head.blob)?;
        let Directory::Shared { manifest, .. } = directory.as_ref() else {
            return Err(Corrupt);
        };
        let verified = self.verified_paged(id, revision, &head)?;
        let mut positions = HashSet::new();
        for key in &wanted {
            positions.insert(verified.line_position(key).ok_or(Corrupt)?);
        }
        for &index in visits {
            let scene = &project.scenes[index].id;
            let &position = verified.positions.get(scene).ok_or(Corrupt)?;
            if !positions.remove(&position) {
                continue;
            }
            let member = self.read_member_at(id, manifest, position, 0)?;
            if member.id != *scene {
                return Err(Corrupt);
            }
            for (line, block) in member.blocks.iter().enumerate() {
                if let Some(&key) = wanted.get(block.id.as_str()) {
                    places.insert(key, (index, line));
                }
            }
        }
        Ok(places)
    }

    // A suggested path can visit any scene. Resolve every menu in manuscript
    // order, without loading the script bodies into the search graph.
    pub(crate) fn suggestion_rules(&self, id: &str, revision: i64) -> Result<Project> {
        let (head, directory, mut project, _) = self.script_metadata(id, revision)?;
        let verified = self.verified_paged(id, revision, &head)?;
        let owners = verified.positions.keys().map(String::as_str).collect();
        let mut menus = verified.branches.menus(&owners);
        let rows = directory.selected(&self.0, id, &verified.positions, owners)?;
        for row in rows {
            let choices = menus.remove(row.id.as_str()).unwrap_or_default();
            project.scenes.push(row.menu(choices));
        }
        if project.scenes.is_empty()
            || project.scenes.len() != directory.count()
            || !menus.is_empty()
        {
            return Err(Corrupt);
        }
        Ok(project)
    }

    // For rule evaluation only. Never persist this projection or use it
    // for continuity checks that need the text or cast of every scene.
    pub(crate) fn test_rules<'a>(
        &self,
        id: &str,
        revision: i64,
        routes: impl IntoIterator<Item = &'a Route>,
        recorded: impl IntoIterator<Item = &'a str>,
    ) -> Result<(Project, usize, usize)> {
        let head = self
            .load_head(id, revision, Commit::Save)?
            .ok_or(NotFound)?;
        let verified = self.verified_paged(id, revision, &head)?;
        let index = &verified.branches;
        let directory = Directory::open(&self.0, id, revision, &head.blob)?;
        let Directory::Shared { manifest, .. } = &directory else {
            return Err(Corrupt);
        };
        let (before, after) = manifest.metadata();
        let mut project = decode(id, revision, &[before, after].concat())?;
        if !project.scenes.is_empty() {
            return Err(Corrupt);
        }
        let entry = match &project.start_scene_id {
            Some(value) => value.as_str(),
            None => verified
                .positions
                .iter()
                .find(|(_, pos)| **pos == 0)
                .ok_or(Corrupt)?
                .0
                .as_str(),
        };
        let mut active = HashSet::new();
        for route in routes {
            route.validate()?;
            let mut current = if route.start.is_empty() {
                entry
            } else {
                route.start.as_str()
            };
            active.insert(current);
            for key in &route.path {
                let Some((owner, choice)) = index.lookup(key) else {
                    break;
                };
                if owner != current {
                    // The choice can survive a scene split. Keep its menu so
                    // path inspection distinguishes a moved exit from a deletion.
                    active.insert(owner);
                    break;
                }
                current = &choice.target;
                active.insert(current);
            }
        }
        let mut menus = index.menus(&active);
        // Keep the former destinations for a readable expected/actual comparison.
        for scene in recorded {
            active.insert(scene);
        }
        // The graph resolves all outgoing targets when compiling, including
        // alternatives that this suite never takes. These need identities only.
        let targets = menus
            .values()
            .flatten()
            .map(|choice| choice.target.as_str());
        let rows = directory.selected(
            &self.0,
            id,
            &verified.positions,
            active.into_iter().chain([entry]).chain(targets),
        )?;
        for row in rows {
            let choices = menus.remove(row.id.as_str()).unwrap_or_default();
            project.scenes.push(row.menu(choices));
        }
        if project.scenes.is_empty() || !menus.is_empty() {
            return Err(Corrupt);
        }
        Ok((project, directory.count(), index.count()))
    }
}
