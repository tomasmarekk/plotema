//! Retain only the linked source rows from one paged script. Recheck every
//! backing blob before using a projection under a different directory.
use super::{Cache, Index, Usage};
use crate::{
    Error::Corrupt,
    Result, Store,
    asset_links::Kind,
    model::{Project, SceneData},
    storage::scenes::{Key, Manifest, StoredPrefix, decode_scene},
};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet, hash_map::Entry},
    sync::Arc,
};

// Speaker names live in the header and scene numbers can depend on position.
// Neither is authenticated by the scene key alone.
enum Label {
    Cue {
        line: usize,
        speaker: String,
    },
    Panel {
        shot: usize,
        panel: usize,
        title: Arc<str>,
    },
}

struct Link {
    asset: String,
    label: Label,
    row: Arc<Usage>,
}

pub(super) struct Group {
    stored_hash: Key,
    bytes: usize,
    id: Arc<str>,
    title: Arc<str>,
    production_number: Option<String>,
    heading: String,
    assets: Option<Vec<String>>,
    links: Vec<Link>,
}

impl Group {
    fn decode(stored: &[u8], key: &Key, stored_hash: Key, limit: usize) -> Result<Self> {
        let bytes = decode_scene(stored, key, limit)?;
        // Track references live separately from translated text. Keep only the language and link.
        let scene: SceneData<serde::de::IgnoredAny> =
            serde_json::from_slice(&bytes).map_err(|_| Corrupt)?;
        let owner: Arc<str> = scene.id.into();
        let title: Arc<str> = scene.title.into();
        let mut links = Vec::new();
        for (i, b) in scene.blocks.into_iter().enumerate() {
            for (locale, track) in b.meta.into_iter().filter_map(|m| m.voice_tracks).flatten() {
                if let Some(asset) = track.audio_id {
                    links.push(Link {
                        asset,
                        label: Label::Cue {
                            line: i + 1,
                            speaker: b.speaker.clone(),
                        },
                        row: Arc::new(Usage {
                            kind: Kind::Cue,
                            id: b.id.clone(),
                            owner: Some(owner.clone()),
                            locale: Some(locale),
                            scene_title: Some(title.clone()),
                            offset: Some(0),
                            ..Usage::default()
                        }),
                    });
                }
            }
            let Some(timing) = b.timing else { continue };
            let Some(asset) = timing.audio_id else {
                continue;
            };
            links.push(Link {
                asset,
                label: Label::Cue {
                    line: i + 1,
                    speaker: b.speaker,
                },
                row: Arc::new(Usage {
                    kind: Kind::Cue,
                    id: b.id,
                    owner: Some(owner.clone()),
                    scene_title: Some(title.clone()),
                    detail: b.text,
                    offset: Some(timing.offset_ms.unwrap_or_default()),
                    duration: timing.duration_ms,
                    ..Usage::default()
                }),
            });
        }
        for (j, shot) in scene.shots.into_iter().enumerate() {
            let context: Arc<str> = shot.id.into();
            let shot_title: Arc<str> = shot.title.into();
            for (k, panel) in shot.panels.into_iter().enumerate() {
                if let Some(asset) = panel.image_id {
                    links.push(Link {
                        asset,
                        label: Label::Panel {
                            shot: j + 1,
                            panel: k + 1,
                            title: shot_title.clone(),
                        },
                        row: Arc::new(Usage {
                            kind: Kind::Panel,
                            id: panel.id,
                            owner: Some(owner.clone()),
                            context: Some(context.clone()),
                            detail: panel.action,
                            ..Usage::default()
                        }),
                    });
                }
            }
        }
        Ok(Self {
            stored_hash,
            bytes: bytes.len(),
            id: owner,
            title,
            production_number: scene.production_number,
            heading: scene.heading,
            assets: scene.asset_ids,
            links,
        })
    }

    fn append(&mut self, index: &mut Index, position: usize, cast: &HashMap<&str, &str>) {
        let number = self
            .production_number
            .as_ref()
            .map_or_else(|| format!("{:02}", position + 1), |n| format!("#{n}"));
        let heading = if self.heading.is_empty() {
            number.clone()
        } else {
            format!("{number} · {}", self.heading)
        };
        index.gallery(
            Usage::record(Kind::Scene, &self.id, &self.title, Some(&heading)),
            self.assets.as_deref(),
            None,
        );
        for link in &mut self.links {
            let mut label = match &link.label {
                Label::Cue { line, speaker } => match cast.get(speaker.as_str()) {
                    Some(name) => format!("{line:02} · {name}"),
                    None => format!("{line:02}"),
                },
                Label::Panel { shot, panel, title } => {
                    let mut label = format!("{shot:02}.{panel:02} · {number} · {}", self.title);
                    if !title.is_empty() {
                        label.push_str(" · ");
                        label.push_str(title);
                    }
                    label
                }
            };
            let row = Arc::make_mut(&mut link.row);
            if let Some(locale) = &row.locale {
                label.push_str(" · ");
                label.push_str(locale);
            }
            if row.label != label {
                row.label = label;
                row.search = None;
            }
            index.prepare_search(row);
            index.link(&link.asset, link.row.clone());
        }
    }
}

impl Cache {
    pub(super) fn refresh(
        &mut self,
        store: &Store,
        manifest: &Manifest,
        count: usize,
        project: &Project,
        index: &mut Index,
    ) -> Result<StoredPrefix> {
        // Prune superseded groups before allocating replacements, even for
        // a wholesale restore. Publish nothing from a failed traversal.
        let mut groups = std::mem::take(&mut self.groups);
        let keys: HashSet<_> = manifest.keys().collect();
        groups.retain(|key, _| keys.contains(key));
        let cast = project
            .characters
            .iter()
            .map(|c| (c.id.as_str(), c.name.as_str()))
            .collect();
        let mut proof = StoredPrefix::default();
        manifest.visit_stored(
            &store.0,
            &project.id,
            &mut HashMap::new(),
            |key, stored, limit| {
                let hash: Key = Sha256::digest(stored).into();
                let group = match groups.entry(*key) {
                    Entry::Occupied(old) if old.get().stored_hash == hash => old.into_mut(),
                    entry => entry
                        .insert_entry(Group::decode(stored, key, hash, limit)?)
                        .into_mut(),
                };
                group.append(index, proof.count, &cast);
                proof.push(key, stored);
                Ok((group.bytes, false))
            },
        )?;
        if proof.count != count {
            return Err(Corrupt);
        }
        self.groups = groups;
        Ok(proof)
    }
}
