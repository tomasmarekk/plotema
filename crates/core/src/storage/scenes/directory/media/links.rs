//! Preview a filtered selection and resolve it again under the write lock.
//! Selection rules span pages. Explicit overrides use stable, owner-scoped IDs.
use super::super::{Directory, PAGE, SceneRequest, library};
use super::{Index, Kind, Usage, fold};
use crate::{
    Caller,
    Error::{Conflict, Corrupt, Invalid, NotFound},
    Result, Store,
    asset_links::{Batch, Key, Link},
    assets::Asset,
    model::{Project, valid_id},
    parse,
    storage::{
        Commit, decode,
        scenes::{INSERT, LOOKUP, paged, put_group},
    },
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Filter {
    #[serde(default)]
    query: String,
    kind: Option<Kind>,
}

impl Filter {
    fn normalize(&mut self) -> Result<()> {
        if self.query.len() > 1024 {
            return Err(Invalid("Invalid link filter"));
        }
        self.query = fold(self.query.trim());
        Ok(())
    }
    fn matches(&self, row: &Usage) -> bool {
        self.kind.is_none_or(|k| k == row.kind) && row.matches(&self.query)
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Group {
    filter: Filter,
    checked: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Pick {
    row: Link,
    checked: bool,
    at: usize,
}

#[derive(Deserialize, Default)]
#[serde(default, deny_unknown_fields)]
struct Selection {
    groups: Vec<Group>,
    picks: Vec<Pick>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Preview {
    id: String,
    revision: i64,
    asset_id: String,
    replace: bool,
    target: Option<String>,
    #[serde(default)]
    selection: Selection,
    #[serde(default)]
    filter: Filter,
    #[serde(default)]
    only: bool,
    #[serde(default)]
    offset: usize,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Save {
    id: String,
    revision: i64,
    asset_id: String,
    target: Option<String>,
    #[serde(default)]
    detach: bool,
    upload: Option<Asset>,
    selection: Selection,
    expected: usize,
}

impl Usage {
    fn key(&self) -> Key<'_> {
        (
            self.kind,
            &self.id,
            self.owner.as_deref(),
            self.locale.as_deref(),
        )
    }
    fn link(&self) -> Link {
        Link {
            kind: self.kind,
            id: self.id.clone(),
            owner: self.owner.as_deref().map(str::to_owned),
            locale: self.locale.clone(),
        }
    }
}

impl Index {
    // All uses are taken from the authenticated index, including the records
    // initially without a gallery. The client never supplies scene positions.
    fn visit_links(
        &self,
        asset: &str,
        replace: bool,
        target: Option<&str>,
        selection: &mut Selection,
        mut visit: impl FnMut(&Usage, bool, bool) -> Result<()>,
    ) -> Result<()> {
        if selection.groups.len() > 64 {
            return Err(Invalid("Too many selection filters"));
        }
        for group in &mut selection.groups {
            group.filter.normalize()?;
        }
        let mut picks = HashMap::new();
        for p in &selection.picks {
            if p.at > selection.groups.len() || picks.insert(p.row.key(), p).is_some() {
                return Err(Invalid("Invalid selection"));
            }
        }
        let existing = if replace { target } else { Some(asset) };
        let known: HashSet<_> = existing
            .and_then(|id| self.uses.get(id))
            .into_iter()
            .flatten()
            .filter(|r| {
                matches!(
                    r.kind,
                    Kind::Scene | Kind::Location | Kind::Character | Kind::Entry
                )
            })
            .map(|r| r.key())
            .collect();
        let rows = if replace {
            self.uses.get(asset).map_or(&[][..], Vec::as_slice)
        } else {
            &self.records
        };
        for row in rows {
            let present = known.contains(&row.key());
            if !replace && present {
                continue;
            }
            let pick = picks.remove(&row.key());
            let start = pick.map_or(0, |p| p.at);
            let chosen = selection.groups[start..]
                .iter()
                .rev()
                .find(|g| g.filter.matches(row))
                .map_or_else(|| pick.is_some_and(|p| p.checked), |g| g.checked);
            visit(row, chosen, present)?;
        }
        if !picks.is_empty() {
            return Err(Invalid("Unknown media use"));
        }
        Ok(())
    }
}

fn asset<'a>(project: &'a Project, id: &str) -> Result<&'a Asset> {
    valid_id(id)?;
    project
        .assets
        .iter()
        .flatten()
        .find(|a| a.id == id)
        .ok_or(NotFound)
}

impl Store {
    pub(crate) fn script_link_page(&self, payload: Value) -> Result<Value> {
        let Preview {
            id,
            revision,
            asset_id,
            replace,
            target,
            mut selection,
            mut filter,
            only,
            offset,
        } = parse(payload)?;
        filter.normalize()?;
        let (_, dir, project) = self.read_script_metadata(&id, revision)?;
        let current = asset(&project, &asset_id)?;
        if let Some(key) = target.as_deref() {
            let other = asset(&project, key)?;
            if !replace || key == asset_id || other.kind() != current.kind() {
                return Err(Invalid("Invalid replacement"));
            }
        }
        self.with_project_media(&dir, &project, |index| {
            let (mut total, mut matches) = (0usize, 0usize);
            let (mut marked, mut selected, mut merging) = (0, 0, 0);
            let (mut plans, mut max_start, mut max_end) = (false, None::<i64>, 0);
            let mut rows = Vec::new();
            let mut kinds = Vec::new();
            let visit = |row: &Usage, checked: bool, present: bool| {
                total += 1;
                if !kinds.contains(&row.kind) {
                    kinds.push(row.kind);
                }
                if checked {
                    selected += 1;
                    if present {
                        merging += 1;
                    }
                    plans |= row.kind == Kind::Floor || row.primary == Some("arMap");
                    if let Some(start) = row.offset {
                        max_start = Some(start.max(max_start.unwrap_or_default()));
                        max_end = max_end.max(start + row.duration.unwrap_or_default());
                    }
                }
                if (!only || checked) && filter.matches(row) {
                    if checked {
                        marked += 1;
                    }
                    if matches >= offset && rows.len() < PAGE {
                        let mut item = row.row(&filter.query);
                        item["selected"] = json!(checked);
                        item["known"] = json!(present);
                        rows.push(item);
                    }
                    matches += 1;
                }
                Ok(())
            };
            index.visit_links(&asset_id, replace, target.as_deref(), &mut selection, visit)?;
            Ok(json!({
                "rows": rows, "pageSize": PAGE, "total": total, "matches": matches,
                "selected": selected, "marked": marked, "kinds": kinds,
                "plans": plans, "maxStart": max_start, "maxEnd": max_end, "merging": merging
            }))
        })
    }

    pub(in super::super) fn save_script_links(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        self.apply_links(parse(payload)?, false, caller)
    }

    pub(in super::super) fn remove_script_asset(
        &self,
        payload: Value,
        caller: Caller<'_>,
    ) -> Result<Value> {
        #[derive(Deserialize)]
        #[serde(deny_unknown_fields, rename_all = "camelCase")]
        struct Remove {
            id: String,
            revision: i64,
            asset_id: String,
            expected: usize,
        }
        let Remove {
            id,
            revision,
            asset_id,
            expected,
        } = parse(payload)?;
        // Always remove every use of this record. A filter must never leave
        // a dangling reference behind in another part of the project.
        self.apply_links(
            Save {
                id,
                revision,
                asset_id,
                expected,
                target: None,
                detach: false,
                upload: None,
                selection: Selection {
                    groups: vec![Group {
                        filter: Filter::default(),
                        checked: true,
                    }],
                    picks: Vec::new(),
                },
            },
            true,
            caller,
        )
    }

    fn apply_links(&self, change: Save, remove: bool, caller: Caller<'_>) -> Result<Value> {
        let Save {
            id,
            revision,
            asset_id,
            target,
            detach,
            upload,
            mut selection,
            expected,
        } = change;
        if detach && (target.is_some() || upload.is_some()) {
            return Err(Invalid("Detaching media cannot include a replacement"));
        }
        // Both operations clear references. Only removal deletes the library record.
        let unlink = remove || detach;
        let (_, dir, project) = self.read_script_metadata(&id, revision)?;
        asset(&project, &asset_id)?;
        let mut links = Vec::new();
        let mut max_start = None::<i64>;
        self.with_project_media(&dir, &project, |index| {
            index.visit_links(
                &asset_id,
                unlink || target.is_some(),
                target.as_deref(),
                &mut selection,
                |row, selected, _| {
                    if selected {
                        links.push(row.link());
                        if let Some(offset) = row.offset {
                            max_start = Some(offset.max(max_start.unwrap_or_default()));
                        }
                    }
                    Ok(())
                },
            )
        })?;
        if (!remove && expected == 0) || expected != links.len() {
            return Err(Conflict);
        }
        let (head, directory, before, metadata) = self.script_metadata(&id, revision)?;
        let Directory::Shared {
            mut manifest,
            header,
            ..
        } = directory
        else {
            return Err(Corrupt);
        };
        let mut next = decode(&id, revision, &metadata)?;
        if let Some(file) = upload {
            valid_id(&file.id)?;
            file.validate()?;
            if target.as_ref() != Some(&file.id)
                || next
                    .assets
                    .iter()
                    .flatten()
                    .any(|a| a.id == file.id || a.hash == file.hash)
            {
                return Err(Invalid("Expected a new replacement file"));
            }
            next.assets.get_or_insert_default().push(file);
        }
        let source = (unlink || target.is_some()).then_some(asset_id.as_str());
        let target = if unlink {
            None
        } else {
            Some(target.as_deref().unwrap_or(&asset_id))
        };
        let mut batch = Batch::new(&next, source, target, &links)?;
        if remove {
            next.assets
                .as_mut()
                .ok_or(Corrupt)?
                .retain(|a| a.id != asset_id);
        }
        self.require_media(&next, caller)?;
        if let (Some(start), Some(dest)) =
            (max_start, target.map(|key| asset(&next, key)).transpose()?)
            && dest.mime == "audio/wav"
        {
            let (_, bytes) = self.verified_media(&dest.hash)?;
            // A cue can leave silence at the end of a read. Its start must
            // still point inside the file when the duration is known.
            if let Some(info) = crate::recording::asset_waveform(&bytes)
                && info["durationMs"]
                    .as_i64()
                    .is_some_and(|duration| start >= duration)
            {
                return Err(Invalid("Audio offset is outside the replacement"));
            }
        }
        let mut verified = self.verified_paged(&id, revision, &head)?;
        batch.header(&mut next)?;
        let mut positions = links
            .iter()
            .filter_map(Link::scene_id)
            .map(|key| {
                verified
                    .positions
                    .get(key)
                    .copied()
                    .map(|position| (position, key))
                    .ok_or(Corrupt)
            })
            .collect::<Result<Vec<_>>>()?;
        positions.sort_unstable();
        positions.dedup();
        for (_, scene_id) in &positions {
            self.check_scene_writer(&id, scene_id, caller)?;
        }
        let db = &self.0;
        let mut bytes = (metadata.len(), 0);
        let mut sources = (0, 0);
        let mut lookup = db.prepare_cached(LOOKUP)?;
        let mut insert = db.prepare_cached(INSERT)?;
        for (position, scene_id) in positions {
            let req = SceneRequest {
                id: id.clone(),
                revision,
                position,
                scene_id: scene_id.to_owned(),
            };
            let mut scene = self.read_member(&req, &manifest, position, 0)?;
            bytes.0 += serde_json::to_vec(&scene).map_err(|_| Corrupt)?.len();
            sources.0 += paged::source_size(&scene)?;
            batch.scene(&mut scene)?;
            let data = serde_json::to_vec(&scene).map_err(|_| Corrupt)?;
            if data.len() > paged::SCENE {
                return Err(Invalid("A scene exceeds 4 MiB"));
            }
            sources.1 += paged::source_size(&scene)?;
            bytes.1 += data.len();
            let key = Sha256::digest(&data).into();
            put_group(&mut lookup, &mut insert, &id, &key, &data)?;
            let start = 8 + position * 32;
            manifest
                .bytes
                .get_mut(start..start + 32)
                .ok_or(Corrupt)?
                .copy_from_slice(&key);
        }
        batch.finish()?;
        self.advance(&mut next)?;
        let encoded = next.encoded()?;
        bytes.1 += encoded.len();
        let blob = library::rebind(db, &id, &encoded, &manifest, &header)?;
        self.publish_head(&next, Commit::Save)?;
        self.record_revision(&next, Some(&before), Commit::Save, caller, &blob)?;
        verified.recorded(self, &blob, next.revision, bytes, sources)?;
        Ok(library::summary(&next, true))
    }
}
