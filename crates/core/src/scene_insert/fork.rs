//! Separate two routes that end with the same decisions. The original keeps
//! its IDs. A single earlier choice now enters an independent chain of scenes.
use crate::{
    Error::Invalid,
    Result, graph,
    model::{Kind, Project, Scene},
    timing,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Fork {
    pub path: Vec<String>,
    pub keep: Vec<String>,
}

impl Fork {
    // Discover the join from verified choices, never from scene titles or from
    // scene indices supplied by a client. The suffix excludes its entrance.
    pub fn targets(&self, p: &Project, choice: &str, reply: usize) -> Result<Vec<usize>> {
        let common = self
            .path
            .iter()
            .rev()
            .zip(self.keep.iter().rev())
            .take_while(|(a, b)| a == b)
            .count();
        if !(1..=64).contains(&common) || self.path.len() <= common || self.keep.len() <= common {
            return Err(Invalid("Choose two entrances with a shared transition"));
        }
        let split = self.path.len() - common;
        if self.path[split - 1] != choice || self.keep.iter().any(|id| id == choice) {
            return Err(Invalid(
                "The entrance must belong only to the selected path",
            ));
        }
        let selected = graph::play(p, None, &self.path, &[], &Default::default())?;
        let pinned = graph::play(p, None, &self.keep, &[], &Default::default())?;
        if selected["sceneId"] != p.scenes[reply].id || selected["sceneId"] != pinned["sceneId"] {
            return Err(Invalid("Both paths must end at this reply"));
        }
        let trail = selected["trail"]
            .as_array()
            .ok_or(Invalid("Missing playback trail"))?;
        let lookup: HashMap<_, _> = p
            .scenes
            .iter()
            .enumerate()
            .map(|(i, s)| (s.id.as_str(), i))
            .collect();
        let mut visited: HashSet<_> = trail[..split].iter().filter_map(|v| v.as_str()).collect();
        let mut targets = Vec::with_capacity(common + 1);
        for step in &trail[split..] {
            let id = step.as_str().ok_or(Invalid("Missing scene"))?;
            let index = lookup[id];
            if !visited.insert(id) {
                return Err(Invalid("A copied scene cannot repeat on the selected path"));
            }
            if index != reply
                && p.scenes[index]
                    .blocks
                    .iter()
                    .any(|b| b.kind == Kind::Dialogue && !timing::blank(&b.text))
            {
                return Err(Invalid("Only silent transitions can precede a reply"));
            }
            targets.push(index);
        }
        Ok(targets)
    }

    // A copied side exit still goes to the original destination. Only the
    // exact decision taken at each step continues along the new path.
    pub fn connect(
        &self,
        p: &Project,
        targets: &[usize],
        scenes: &mut [Scene],
    ) -> Result<Vec<String>> {
        let mut path = self.path.clone();
        let start = path.len() + 1 - targets.len();
        for (i, id) in path[start..].iter_mut().enumerate() {
            let slot = p.scenes[targets[i]]
                .choices
                .iter()
                .position(|c| c.id == *id)
                .ok_or(Invalid("Missing transition choice"))?;
            let next = scenes[i + 1].id.clone();
            let edge = &mut scenes[i].choices[slot];
            edge.target = next;
            id.clone_from(&edge.id);
        }
        Ok(path)
    }

    pub fn verify(
        &self,
        p: &Project,
        path: &[String],
        created: &str,
        original: &str,
    ) -> Result<()> {
        let new = graph::play(p, None, path, &[], &Default::default())?;
        let kept = graph::play(p, None, &self.keep, &[], &Default::default())?;
        if new["sceneId"] != created || kept["sceneId"] != original {
            return Err(Invalid("The revised paths no longer reach both replies"));
        }
        Ok(())
    }
}
