//! Replace duplicate identities in one saved screenplay. Both calls derive the
//! full plan from the active head; a client cannot supply a merged record.
use crate::{
    Caller,
    Error::{Conflict, Invalid},
    Result, Store,
    bible::{Field, Profile, aliases, cast_key},
    merge::approvals::invalidate_words,
    model::{Block, Character, Kind, Project, Scene, Status, Voice},
    storage::Commit,
    world::{Target, WorldEntry},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Request {
    pub(crate) id: String,
    pub(crate) revision: i64,
    pub(crate) keep_id: String,
    remove_ids: Vec<String>,
    #[serde(default)]
    choices: Vec<Choice>,
    #[serde(default)]
    acknowledge: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Choice {
    field: String,
    character_id: String,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Impact {
    speakers: usize,
    listeners: usize,
    scene_casts: usize,
    shot_casts: usize,
    events: usize,
    objectives: usize,
    world_links: usize,
    #[serde(skip_serializing_if = "crate::world_tracks::is_zero")]
    world_states: usize,
    #[serde(skip_serializing_if = "crate::world_tracks::is_zero")]
    map_marks: usize,
    relationships: usize,
    character_arcs: usize,
    initial_holders: usize,
    knowledge_events: usize,
    reviews: usize,
    pickups: usize,
    translations: usize,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Losses {
    aliases: Vec<String>,
    relationships: Vec<String>,
    turns: Vec<String>,
    tells: Vec<String>,
    world_links: Vec<String>,
    listeners: Vec<String>,
}

impl Losses {
    fn any(&self) -> bool {
        !self.aliases.is_empty()
            || !self.relationships.is_empty()
            || !self.tells.is_empty()
            || !self.world_links.is_empty()
            || !self.listeners.is_empty()
    }
}

// Candidate order is always the retained identity followed by the request's
// removal order. A conflict names a single scalar, never a free-form patch.
fn combine<'a>(
    people: &[&'a Character],
    choices: &[Choice],
    conflicts: &mut Vec<&'static str>,
    losses: &mut Losses,
    apply: bool,
) -> Result<Character> {
    let mut selected = HashMap::new();
    for choice in choices {
        if selected
            .insert(choice.field.as_str(), choice.character_id.as_str())
            .is_some()
        {
            return Err(Invalid("Duplicate cast field choice"));
        }
    }
    let keep = people[0];
    let mut scalar =
        |field: &'static str, get: fn(&Character) -> Option<&str>| -> Result<Option<String>> {
            let value = |c: &&'a Character| get(c).filter(|v| !v.trim().is_empty());
            let Some(first) = people.iter().find_map(value) else {
                return Ok(get(keep).map(str::to_owned));
            };
            if people.iter().filter_map(value).any(|s| s != first) {
                conflicts.push(field);
                if let Some(id) = selected.remove(field) {
                    let text = people
                        .iter()
                        .find(|p| p.id == id)
                        .and_then(value)
                        .ok_or(Invalid("Choose a nonempty value from a selected character"))?;
                    return Ok(Some(text.to_owned()));
                }
                if apply {
                    return Err(Invalid("Resolve every cast field conflict"));
                }
            }
            Ok(Some(first.to_owned()))
        };
    let description = scalar("description", |c| Some(&c.description))?.unwrap_or_default();
    let mut seen_names = HashSet::from([cast_key(&keep.name)]);
    let mut names = Vec::new();
    let mut seen_assets = HashSet::new();
    let mut assets = Vec::new();
    let mut seen_fields = HashSet::new();
    let mut fields = Vec::new();
    for person in people {
        let profile = person.profile.as_ref();
        let prior = profile
            .and_then(|p| p.aliases.as_deref())
            .unwrap_or_default();
        // The free-form alias field has no escape syntax. A former display
        // name must never turn into several independent identity matches in
        // script paste or in the speaker picker (which also splits on '|').
        let name = person.name.trim();
        let safe = !name.contains('|') && aliases(name).nth(1).is_none();
        if !safe && !seen_names.contains(&cast_key(name)) {
            losses.aliases.push(person.id.clone());
        }
        for name in safe.then_some(name).into_iter().chain(aliases(prior)) {
            let name = name.trim();
            if !name.is_empty() && seen_names.insert(cast_key(name)) {
                names.push(name);
            }
        }
        if let Some(profile) = profile {
            for id in profile.asset_ids.iter().flatten().chain(&profile.portrait) {
                if !id.is_empty() && seen_assets.insert(id) {
                    assets.push(id.clone());
                }
            }
            for field in profile.fields.iter().flatten() {
                if seen_fields.insert((&field.name, &field.value)) {
                    fields.push(Field {
                        name: field.name.clone(),
                        value: field.value.clone(),
                    });
                }
            }
        }
    }
    let profile = if !names.is_empty() || people.iter().any(|c| c.profile.is_some()) {
        Some(Profile {
            role: scalar("role", |c| c.profile.as_ref()?.role.as_deref())?,
            age: scalar("age", |c| c.profile.as_ref()?.age.as_deref())?,
            gender: scalar("gender", |c| c.profile.as_ref()?.gender.as_deref())?,
            occupation: scalar("occupation", |c| c.profile.as_ref()?.occupation.as_deref())?,
            goals: scalar("goals", |c| c.profile.as_ref()?.goals.as_deref())?,
            conflict: scalar("conflict", |c| c.profile.as_ref()?.conflict.as_deref())?,
            arc: scalar("arc", |c| c.profile.as_ref()?.arc.as_deref())?,
            backstory: scalar("backstory", |c| c.profile.as_ref()?.backstory.as_deref())?,
            personality: scalar("personality", |c| {
                c.profile.as_ref()?.personality.as_deref()
            })?,
            voice: scalar("voice", |c| c.profile.as_ref()?.voice.as_deref())?,
            actor: scalar("actor", |c| c.profile.as_ref()?.actor.as_deref())?,
            pronunciation: scalar("pronunciation", |c| {
                c.profile.as_ref()?.pronunciation.as_deref()
            })?,
            notes: scalar("notes", |c| c.profile.as_ref()?.notes.as_deref())?,
            portrait: scalar("portrait", |c| c.profile.as_ref()?.portrait.as_deref())?,
            aliases: (!names.is_empty()).then(|| names.join(", ")),
            asset_ids: (!assets.is_empty()).then_some(assets),
            fields: (!fields.is_empty()).then_some(fields),
        })
    } else {
        None
    };
    if !selected.is_empty() {
        return Err(Invalid("Unknown or uncontested cast field"));
    }
    Ok(Character {
        id: keep.id.clone(),
        name: keep.name.clone(),
        color: keep.color.clone(),
        description,
        profile,
    })
}

pub(crate) struct Plan<'a> {
    index: usize,
    conflicts: Vec<&'static str>,
    clips: usize,
    keep: &'a str,
    remove: HashSet<&'a str>,
    impact: Impact,
    losses: Losses,
    affected: Vec<String>,
}

impl Plan<'_> {
    fn replace(&self, id: &mut String) -> bool {
        if self.remove.contains(id.as_str()) {
            self.keep.clone_into(id);
            return true;
        }
        false
    }

    // Keep an existing membership in place. Otherwise retain the first
    // occurrence in this list, preserving the order of every unrelated ID.
    fn members(&self, list: &mut Vec<String>) -> usize {
        let mut present = list.iter().any(|id| id == self.keep);
        let mut changed = 0;
        list.retain_mut(|id| {
            if !self.remove.contains(id.as_str()) {
                return true;
            }
            changed += 1;
            if present {
                return false;
            }
            present = true;
            self.keep.clone_into(id);
            true
        });
        changed
    }

    fn block(&mut self, b: &mut Block, scene_status: Status) {
        let clear = self.clears_listener(b);
        let dialogue = b.kind == Kind::Dialogue;
        let speaker_changed = self.replace(&mut b.speaker);
        let mut listener_changed = false;
        if let Some(meta) = &mut b.meta
            && let Some(id) = &mut meta.listener
        {
            listener_changed = self.replace(id);
            if clear {
                self.losses.listeners.push(b.id.clone());
                meta.listener = None;
                listener_changed = true;
            }
        }
        if !speaker_changed && !listener_changed {
            return;
        }
        self.affected.push(b.id.clone());
        self.clips += usize::from(
            b.timing
                .as_ref()
                .and_then(|t| t.audio_id.as_ref())
                .is_some(),
        );
        self.impact.speakers += usize::from(speaker_changed);
        self.impact.listeners += usize::from(listener_changed);
        // Match workflow.trackChanges. Every translated passage is sensitive
        // to character context, while recording approvals belong to dialogue.
        if let Some(targets) = b.meta.as_mut().and_then(|m| m.translations.as_mut()) {
            for target in targets.values_mut() {
                if matches!(target.status, Status::Final) {
                    self.impact.translations += 1;
                    if !dialogue {
                        target.status = Status::Review;
                    }
                }
            }
        }
        if dialogue {
            let meta = b.meta.as_ref();
            self.impact.reviews += usize::from(matches!(
                meta.and_then(|m| m.status).unwrap_or(scene_status),
                Status::Final
            ));
            self.impact.pickups +=
                usize::from(matches!(meta.and_then(|m| m.voice), Some(Voice::Recorded)));
            invalidate_words(b, scene_status);
        }
    }

    fn world(&mut self, entry: &mut WorldEntry) {
        let mut keeper = None;
        let mut first = None;
        let mut label: Option<&str> = None;
        let mut conflict = false;
        for (index, link) in entry.links.iter().enumerate() {
            if link.kind != Target::Character {
                continue;
            }
            let retained = link.target == self.keep;
            if retained {
                keeper = Some(index);
            } else if self.remove.contains(link.target.as_str()) {
                self.impact.world_links += 1;
                first.get_or_insert(index);
            } else {
                continue;
            }
            if !link.label.trim().is_empty() {
                conflict |= label.is_some_and(|s| s != link.label);
                if label.is_none() || retained {
                    label = Some(&link.label);
                }
            }
        }
        let Some(first) = first else { return };
        if conflict {
            self.losses.world_links.push(entry.id.clone());
        }
        let survivor = keeper.unwrap_or(first);
        if let Some(label) = label.map(str::to_owned) {
            entry.links[survivor].label = label;
        }
        self.keep.clone_into(&mut entry.links[survivor].target);
        entry
            .links
            .retain(|l| l.kind != Target::Character || !self.remove.contains(l.target.as_str()));
    }

    pub(crate) fn affected(&self, b: &Block) -> bool {
        self.remove.contains(b.speaker.as_str())
            || b.meta
                .as_ref()
                .and_then(|m| m.listener.as_deref())
                .is_some_and(|id| self.remove.contains(id))
    }

    pub(crate) fn touches(&self, scene: &Scene) -> bool {
        scene
            .cast_ids
            .iter()
            .flatten()
            .chain(scene.shots.iter().flat_map(|s| &s.cast_ids))
            .any(|id| self.remove.contains(id.as_str()))
            || scene.blocks.iter().any(|b| self.affected(b))
    }

    pub(crate) fn clears_listener(&self, b: &Block) -> bool {
        let merged = |id: &str| id == self.keep || self.remove.contains(id);
        merged(&b.speaker)
            && b.meta
                .as_ref()
                .and_then(|m| m.listener.as_deref())
                .is_some_and(|id| id != b.speaker && merged(id))
    }

    pub(crate) fn scene(&mut self, scene: &mut Scene) {
        if let Some(ids) = &mut scene.cast_ids {
            self.impact.scene_casts += usize::from(self.members(ids) != 0);
        }
        for shot in &mut scene.shots {
            self.impact.shot_casts += usize::from(self.members(&mut shot.cast_ids) != 0);
        }
        for block in &mut scene.blocks {
            self.block(block, scene.status);
        }
    }

    fn redirect(&mut self, project: &mut Project) {
        for event in project.events.iter_mut().flatten() {
            self.impact.events += usize::from(self.members(&mut event.character_ids) != 0);
        }
        for arc in project.character_arcs.iter_mut().flatten() {
            self.impact.character_arcs += usize::from(self.replace(&mut arc.character_id));
        }
        for track in project.world_tracks.iter_mut().flatten() {
            for state in &mut track.states {
                if let Some(link) = &mut state.link
                    && link.kind == Target::Character
                {
                    self.impact.world_states += usize::from(self.replace(&mut link.target));
                }
            }
        }
        for mark in project.map_marks.iter_mut().flatten() {
            if let Some(link) = &mut mark.link
                && link.kind == Target::Character
            {
                self.impact.map_marks += usize::from(self.replace(&mut link.target));
            }
        }
        for objective in project.objectives.iter_mut().flatten() {
            if let Some(id) = &mut objective.character_id {
                self.impact.objectives += usize::from(self.replace(id));
            }
        }
        if let Some(relationships) = &mut project.relationships {
            relationships.retain_mut(|r| {
                let from = self.replace(&mut r.from);
                let to = self.replace(&mut r.to);
                self.impact.relationships += usize::from(from || to);
                if r.from == r.to {
                    self.losses.relationships.push(r.id.clone());
                    self.losses
                        .turns
                        .extend(r.turns.iter().flatten().map(|t| t.id.clone()));
                    return false;
                }
                true
            });
        }
        for fact in project.facts.iter_mut().flatten() {
            self.impact.initial_holders += self.members(&mut fact.initial);
            fact.events.retain_mut(|e| {
                let actor = self.replace(&mut e.character_id);
                let recipient = e.recipient_id.as_mut().is_some_and(|id| self.replace(id));
                self.impact.knowledge_events += usize::from(actor || recipient);
                if e.recipient_id.as_ref() == Some(&e.character_id) {
                    self.losses.tells.push(e.id.clone());
                    return false;
                }
                true
            });
        }
        if let Some(world) = &mut project.world {
            for entry in &mut world.entries {
                self.world(entry);
            }
        }
    }

    pub(crate) fn preview(&self, project: &Project) -> Value {
        json!({
            "character":project.characters[self.index], "conflicts":self.conflicts,
            "impact":self.impact,"losses":self.losses,"affectedIds":self.affected,
        })
    }

    // Only the conflicting references belong in the review. The paged
    // reader requests the actual dialogue and removed listeners separately.
    pub(crate) fn paged_preview(mut self, previous: &Project, project: &Project) -> Value {
        let affected = self.affected.len();
        let cleared = self.losses.listeners.len();
        self.affected.clear();
        self.losses.listeners.clear();
        let mut preview = self.preview(project);
        let lost = |ids: &[String]| ids.iter().cloned().collect::<HashSet<_>>();
        let rel = lost(&self.losses.relationships);
        let tells = lost(&self.losses.tells);
        let entries = lost(&self.losses.world_links);
        let relationships: Vec<_> = previous
            .relationships
            .iter()
            .flatten()
            .filter(|r| rel.contains(&r.id))
            .collect();
        let facts: Vec<_> = previous
            .facts
            .iter()
            .flatten()
            .filter_map(|fact| {
                let events: Vec<_> = fact
                    .events
                    .iter()
                    .filter(|e| tells.contains(&e.id))
                    .collect();
                (!events.is_empty()).then(|| json!({"title":fact.title,"events":events}))
            })
            .collect();
        let world: Vec<_> = previous
            .world
            .iter()
            .flat_map(|w| &w.entries)
            .filter(|e| entries.contains(&e.id))
            .map(|e| {
                let links: Vec<_> = e
                    .links
                    .iter()
                    .filter(|l| {
                        l.kind == Target::Character
                            && (l.target == self.keep || self.remove.contains(l.target.as_str()))
                    })
                    .collect();
                json!({"id":e.id,"name":e.name,"links":links})
            })
            .collect();
        preview["paged"] = json!({"affected":affected,"cleared":cleared,"clips":self.clips,
            "relationships":relationships, "facts":facts,"world":{"entries":world}});
        preview
    }
}

impl Request {
    pub(crate) fn build(&self, project: &Project, apply: bool) -> Result<(Plan<'_>, Character)> {
        let request = self;
        if request.revision != project.revision {
            return Err(Conflict);
        }
        if !(1..=100).contains(&request.remove_ids.len()) || request.choices.len() > 15 {
            return Err(Invalid(
                "Select 1 to 100 duplicates and resolve at most 15 fields",
            ));
        }
        let remove: HashSet<_> = request.remove_ids.iter().map(String::as_str).collect();
        if remove.len() != request.remove_ids.len() || remove.contains(request.keep_id.as_str()) {
            return Err(Invalid("Select distinct cast members"));
        }
        let cast: HashMap<_, _> = project
            .characters
            .iter()
            .map(|p| (p.id.as_str(), p))
            .collect();
        let people = std::iter::once(&request.keep_id)
            .chain(&request.remove_ids)
            .map(|id| {
                cast.get(id.as_str())
                    .copied()
                    .ok_or(Invalid("Unknown cast member"))
            })
            .collect::<Result<Vec<_>>>()?;
        let mut conflicts = Vec::new();
        let mut losses = Losses::default();
        let character = combine(
            &people,
            &request.choices,
            &mut conflicts,
            &mut losses,
            apply,
        )?;
        let index = project
            .characters
            .iter()
            .filter(|c| !remove.contains(c.id.as_str()))
            .position(|c| c.id == request.keep_id)
            .ok_or(Invalid("Unknown cast member"))?;
        let plan = Plan {
            keep: &request.keep_id,
            index,
            conflicts,
            clips: 0,
            remove,
            impact: Impact::default(),
            losses,
            affected: Vec::new(),
        };
        Ok((plan, character))
    }

    pub(crate) fn prepare(&self, project: &mut Project, apply: bool) -> Result<Plan<'_>> {
        let (mut plan, character) = self.build(project, apply)?;
        project
            .characters
            .retain(|c| !plan.remove.contains(c.id.as_str()));
        project.characters[plan.index] = character;
        plan.redirect(project);
        Ok(plan)
    }

    pub(crate) fn confirm(&self, plan: &Plan<'_>) -> Result<()> {
        if !self.acknowledge && plan.losses.any() {
            return Err(Invalid("Confirm the references that will be removed"));
        }
        Ok(())
    }
}

impl Store {
    pub(super) fn cast_merge(
        &self,
        request: Request,
        apply: bool,
        caller: Caller<'_>,
    ) -> Result<Value> {
        let mut project = self.snapshot(&request.id, None, true)?;
        let mut plan = request.prepare(&mut project, apply)?;
        for scene in &mut project.scenes {
            plan.scene(scene);
        }
        project.validate()?;
        if !apply {
            return Ok(plan.preview(&project));
        }
        request.confirm(&plan)?;
        self.write(project, Commit::Save, caller)
    }
}
