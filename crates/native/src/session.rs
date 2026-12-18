//! A handle owns one immutable export and a player borrowing it. Yoke keeps
//! that relationship checked without leaking a package or reparsing per move.
use plotema_runtime::{Error, Player, Result, Story};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{collections::HashSet, sync::Arc};
use yoke::{Yoke, Yokeable};

#[derive(Yokeable)]
struct Active<'a> {
    player: Player<'a>,
    failure: Option<Error>,
}

type Loaded = Yoke<Active<'static>, Arc<Story>>;

#[derive(Default)]
pub struct Session {
    current: Option<Loaded>,
    bytes: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Write<T> {
    id: String,
    value: T,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Update {
    #[serde(default)]
    variables: Vec<Write<i32>>,
    #[serde(default)]
    flags: Vec<Write<bool>>,
    locale: Option<String>,
    choice: Option<String>,
}

impl Update {
    fn apply(self, player: &mut Player<'_>) -> Result<()> {
        if self.variables.len() > 1000 || self.flags.len() > 200_000 {
            return Err(Error::Invalid("Too many game values"));
        }
        if let Some(tag) = self.locale {
            player.set_locale(&tag)?;
        }
        let mut ids = HashSet::new();
        for row in &self.variables {
            if !ids.insert(&row.id) {
                return Err(Error::Invalid("Duplicate variable ID"));
            }
            player.set_variable(&row.id, row.value)?;
        }
        let mut names = HashSet::new();
        for row in &self.flags {
            if !names.insert(row.id.trim()) {
                return Err(Error::Invalid("Duplicate flag name"));
            }
            player.set_flag(&row.id, row.value)?;
        }
        if let Some(id) = self.choice {
            player.choose(&id)?;
        }
        Ok(())
    }
}

fn load(
    story: Arc<Story>,
    start: impl for<'a> FnOnce(&'a Story) -> Result<Player<'a>>,
) -> Result<Loaded> {
    Yoke::try_attach_to_cart(story, |s| {
        Ok(Active {
            player: start(s)?,
            failure: None,
        })
    })
}

impl Session {
    fn current(&self) -> Result<&Loaded> {
        self.current
            .as_ref()
            .ok_or(Error::Invalid("Open a story first"))
    }

    fn execute(&mut self, command: u32, data: &[u8]) -> Result<Value> {
        match command {
            1 => {
                let story = Arc::new(Story::from_json(data)?);
                self.current = Some(load(story, |s| Ok(s.start()))?);
                self.bytes = data.to_vec();
            }
            2 => {
                if data.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
                    return Err(Error::Invalid("Expected a game update object"));
                }
                let update: Update = serde_json::from_slice(data)?;
                let active = self
                    .current
                    .as_mut()
                    .ok_or(Error::Invalid("Open a story first"))?;
                active.with_mut(move |state| {
                    // Standalone player operations are already atomic. Avoid
                    // copying a long journal on every single choice.
                    let count = update.variables.len()
                        + update.flags.len()
                        + usize::from(update.locale.is_some())
                        + usize::from(update.choice.is_some());
                    if count <= 1 {
                        state.failure = update.apply(&mut state.player).err();
                    } else {
                        let mut candidate = state.player.clone();
                        state.failure = update.apply(&mut candidate).err();
                        if state.failure.is_none() {
                            state.player = candidate;
                        }
                    }
                });
                if let Some(error) = &active.get().failure {
                    return Ok(rejected(error));
                }
            }
            3 => {
                let bytes = self.current()?.get().player.save()?;
                let save = String::from_utf8(bytes).map_err(|_| Error::InvalidState)?;
                return Ok(json!({"ok":true,"save":save}));
            }
            4 => {
                let story = Arc::clone(self.current()?.backing_cart());
                self.current = Some(load(story, |s| s.resume(data))?);
            }
            5 | 9 => {
                let previous = &self.current()?.get().player;
                let (bytes, story) = if command == 5 {
                    (data.to_vec(), Story::from_json(data)?)
                } else {
                    plotema_runtime::update::apply(&self.bytes, data)?
                };
                self.current = Some(load(Arc::new(story), |s| previous.migrate(s))?);
                self.bytes = bytes;
            }
            10 if data.is_empty() => {
                self.current()?;
                let package = std::str::from_utf8(&self.bytes).map_err(|_| Error::InvalidState)?;
                return Ok(json!({"ok":true,"package":package}));
            }
            6 => {
                let story = Arc::clone(self.current()?.backing_cart());
                let id = std::str::from_utf8(data).map_err(|_| Error::UnknownScene)?;
                self.current = Some(load(story, |s| {
                    if id.is_empty() {
                        Ok(s.start())
                    } else {
                        s.start_at(id)
                    }
                })?);
            }
            7 => {
                let start: u32 = serde_json::from_slice(data)?;
                let entries = self.current()?.get().player.journal_since(start as usize);
                return Ok(json!({"ok":true,"entries":entries}));
            }
            8 if data.is_empty() => {}
            _ => return Err(Error::Invalid("Unsupported command")),
        }
        let active = self.current()?;
        Ok(super::frame::snapshot(
            active.backing_cart(),
            &active.get().player,
        ))
    }

    pub fn request(&mut self, command: u32, data: &[u8]) -> Vec<u8> {
        let value = self.execute(command, data).unwrap_or_else(|e| rejected(&e));
        serde_json::to_vec(&value).expect("a JSON value is serializable")
    }
}

fn rejected(error: &Error) -> Value {
    let code = match error {
        Error::Json(_) => "invalidJson",
        Error::Invalid(_) => "invalid",
        Error::UnknownScene => "unknownScene",
        Error::UnknownChoice => "unknownChoice",
        Error::Unavailable => "unavailable",
        Error::UnknownVariable => "unknownVariable",
        Error::InvalidValue => "invalidValue",
        Error::UnknownFlag => "unknownFlag",
        Error::InvalidLocale => "invalidLocale",
        Error::WrongPackage => "wrongPackage",
        Error::InvalidState => "invalidState",
    };
    json!({"ok":false,"code":code,"message":error.to_string()})
}
