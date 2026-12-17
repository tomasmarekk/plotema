//! Assemble several storylines into one run of scenes. A scene can advance
//! several beats. Their editorial order and setup dependencies stay intact.
use super::{draft_scene, new_id, onward, opening};
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    bible::Beat,
    model::{MAX_SCENES, Project, Status, check_name},
    storage::Commit,
    story_tests,
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    id: String,
    revision: i64,
    sequence: Sequence,
    stamp: Option<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Sequence {
    anchor_id: String,
    before: bool,
    route: Route,
    scenes: Vec<Card>,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Route {
    Script,
    Extend,
    Through {
        choice_id: String,
        target_id: String,
    },
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Card {
    title: String,
    heading: String,
    synopsis: String,
    beats: Vec<Source>,
}

#[derive(Deserialize, Serialize)]
#[serde(
    tag = "kind",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Source {
    Existing {
        id: String,
    },
    New {
        story_id: String,
        title: String,
        description: String,
    },
}

impl Sequence {
    fn insert(self, project: &mut Project) -> Result<()> {
        let count = self.scenes.len();
        if count == 0 || count + project.scenes.len() > MAX_SCENES {
            return Err(Invalid("Choose a nonempty sequence within the scene limit"));
        }
        let anchor = project
            .scenes
            .iter()
            .position(|s| s.id == self.anchor_id)
            .ok_or(Invalid("Unknown insertion point"))?;
        let ids: Vec<_> = (0..count).map(|_| new_id()).collect();
        let origin = &mut project.scenes[anchor];
        let connected = !matches!(self.route, Route::Script);
        if self.before && connected {
            return Err(Invalid("A connected sequence follows its source scene"));
        }
        let return_to = match self.route {
            Route::Script => None,
            Route::Extend if origin.choices.is_empty() => {
                origin.choices.push(onward(ids[0].clone()));
                None
            }
            Route::Extend => return Err(Invalid("Only an ending can be extended")),
            Route::Through {
                choice_id,
                target_id,
            } => {
                let entrance = origin
                    .choices
                    .iter_mut()
                    .find(|c| c.id == choice_id && c.target == target_id)
                    .ok_or(Invalid("Unknown choice or destination"))?;
                entrance.target.clone_from(&ids[0]);
                Some(target_id)
            }
        };

        let stories = project
            .storylines
            .as_mut()
            .ok_or(Invalid("Missing storylines"))?;
        let mut owners = HashMap::new();
        let mut available = HashMap::new();
        for (i, story) in stories.iter().enumerate() {
            owners.insert(story.id.clone(), i);
            for (j, beat) in story.beats.iter().enumerate() {
                if beat.scene_id.as_deref().is_none_or(str::is_empty) && beat.anchor.is_none() {
                    available.insert(beat.id.clone(), (i, j));
                }
            }
        }
        let mut scenes = Vec::with_capacity(count);
        for (index, card) in self.scenes.into_iter().enumerate() {
            if card.beats.is_empty() {
                return Err(Invalid("Each scene needs at least one beat"));
            }
            let first = opening(String::new(), &card.heading, String::new())?;
            let mut scene = draft_scene(ids[index].clone(), card.title, card.heading, first);
            scene.synopsis = card.synopsis;
            if connected && let Some(next) = ids.get(index + 1).or(return_to.as_ref()) {
                scene.choices.push(onward(next.clone()));
            }
            let mut links = vec![];
            let mut seen = HashSet::new();
            for source in card.beats {
                let owner = match source {
                    Source::Existing { id } => {
                        // Removing it also rejects duplicates across cards.
                        let (i, j) = available
                            .remove(&id)
                            .ok_or(Invalid("Select each unplaced beat only once"))?;
                        stories[i].beats[j].scene_id = Some(scene.id.clone());
                        i
                    }
                    Source::New {
                        story_id,
                        title,
                        description,
                    } => {
                        let &i = owners.get(&story_id).ok_or(Invalid("Unknown storyline"))?;
                        check_name(&title)?;
                        stories[i].beats.push(Beat {
                            id: new_id(),
                            title: title.trim().to_owned(),
                            description,
                            scene_id: Some(scene.id.clone()),
                            anchor: None,
                            status: Status::Draft,
                            payoff: None,
                        });
                        i
                    }
                };
                if seen.insert(owner) {
                    links.push(stories[owner].id.clone());
                }
            }
            scene.storyline_ids = Some(links);
            scenes.push(scene);
        }
        project.insert_scenes(anchor, self.before, scenes)?;
        project.validate()
    }
}

// Story tests can change without a new script revision. Bind confirmation to
// the versions shown in the preview, independent of temporary scene IDs.
fn stamp(plan: &[u8], tests: &Value) -> Result<String> {
    let versions: Vec<_> = tests
        .as_array()
        .into_iter()
        .flatten()
        .map(|t| (&t["testId"], &t["version"]))
        .collect();
    let bytes =
        serde_json::to_vec(&versions).map_err(|_| Invalid("Cannot review scene sequence"))?;
    Ok(STANDARD.encode(
        Sha256::new()
            .chain_update(plan)
            .chain_update(bytes)
            .finalize(),
    ))
}

impl Store {
    pub(crate) fn beat_sequence(
        &self,
        request: Request,
        apply: bool,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let mut draft = self.range_head(&request.id, request.revision)?;
        let connected = !matches!(request.sequence.route, Route::Script);
        let plan = serde_json::to_vec(&(&request.id, request.revision, &request.sequence))
            .map_err(|_| Invalid("Invalid sequence"))?;
        if apply {
            let tests = if connected {
                story_tests::list(&self.0, &request.id)?
            } else {
                json!([])
            };
            if request.stamp.as_deref() != Some(&stamp(&plan, &tests)?) {
                return Err(Conflict);
            }
            request.sequence.insert(&mut draft)?;
            return self.write(draft, Commit::Save, caller);
        }
        if request.stamp.is_some() {
            return Err(Invalid("Unexpected sequence confirmation"));
        }
        let original = connected
            .then(|| self.range_head(&request.id, request.revision))
            .transpose()?;
        request.sequence.insert(&mut draft)?;
        let tests = match original {
            Some(p) => story_tests::impact(&self.0, &p, &draft)?,
            None => json!([]),
        };
        let confirmation = stamp(&plan, &tests)?;
        Ok(json!({"draft":draft, "tests":tests, "stamp":confirmation}))
    }
}
