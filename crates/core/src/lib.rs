//! Shared command boundary for native and browser clients.
mod assets;
mod bible;
mod graph;
mod interchange;
mod logic;
mod model;
mod reviews;
mod storage;
mod world;

use model::Project;
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use storage::Commit;
pub use storage::Store;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{0}")]
    Invalid(&'static str),
    #[error("Project or revision was not found")]
    NotFound,
    #[error("Media file was not found")]
    MissingAsset,
    #[error("This project changed since it was opened")]
    Conflict,
    #[error("This review changed since it was opened")]
    ReviewConflict,
    #[error("Stored review could not be decoded")]
    CorruptReview,
    #[error("Database operation failed")]
    Database(#[from] rusqlite::Error),
    #[error("Stored revision could not be decoded")]
    Corrupt,
    #[error("Stored media failed integrity verification")]
    CorruptMedia,
}

impl Error {
    pub fn code(&self) -> &'static str {
        match self {
            Self::Invalid(_) => "invalid",
            Self::NotFound | Self::MissingAsset => "not_found",
            Self::Conflict | Self::ReviewConflict => "conflict",
            Self::Database(_) | Self::Corrupt | Self::CorruptMedia | Self::CorruptReview => {
                "storage"
            }
        }
    }
}

type Result<T> = std::result::Result<T, Error>;

fn parse<T: DeserializeOwned>(payload: Value) -> Result<T> {
    serde_json::from_value(payload).map_err(|_| Error::Invalid("Invalid request"))
}

#[derive(Deserialize)]
struct Library {
    #[serde(default)]
    archived: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Reference {
    id: String,
    revision: Option<i64>,
    from_revision: Option<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Work {
    project: Project,
    #[serde(default)]
    path: Vec<String>,
    start: Option<String>,
    format: Option<String>,
    #[serde(default)]
    initial: Vec<String>,
    #[serde(default)]
    initial_values: BTreeMap<String, i32>,
    line_ids: Option<Vec<String>>,
    locale: Option<String>,
    first_scene_number: Option<usize>,
}

#[derive(Deserialize)]
struct Import {
    text: String,
    format: String,
    #[serde(default)]
    title: String,
}

#[derive(Deserialize)]
struct Translations {
    project: Project,
    text: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct WorldCsv {
    project: Project,
    ids: Option<Vec<String>>,
}

impl Store {
    pub fn call(&mut self, action: &str, payload: Value) -> Result<Value> {
        match action {
            "reviewList" => self.review_list(parse(payload)?),
            "reviewCreate" | "reviewReply" | "reviewUpdate" => self.review_change(action, payload),
            "putAsset" => self.put_asset(parse(payload)?),
            "getAsset" => self.get_asset(parse(payload)?),
            "list" => self.list(parse::<Library>(payload)?.archived),
            "get" => {
                let request: Reference = parse(payload)?;
                Ok(json!(self.read(&request.id, request.revision)?))
            }
            "history" => self.history(&parse::<Reference>(payload)?.id),
            "restore" | "archive" | "unarchive" => {
                let request: Reference = parse(payload)?;
                let revision = request.revision.ok_or(Error::Invalid("Missing revision"))?;
                let mut project = self.read(
                    &request.id,
                    if action == "restore" {
                        Some(
                            request
                                .from_revision
                                .ok_or(Error::Invalid("Missing source revision"))?,
                        )
                    } else {
                        None
                    },
                )?;
                let mode = match action {
                    "restore" => Commit::Restore,
                    _ if project.revision != revision => return Err(Error::Conflict),
                    "archive" => Commit::Archive,
                    _ => Commit::Unarchive,
                };
                project.revision = revision;
                self.write(project, mode)
            }
            "import" => {
                let import: Import = parse(payload)?;
                let project = interchange::import(&import.text, &import.format, import.title)?;
                project.validate()?;
                Ok(json!(project))
            }
            "translations" => {
                let Translations { project, text } = parse(payload)?;
                project.validate()?;
                interchange::translations::preview(&project, &text)
            }
            "worldCsv" => {
                let WorldCsv { project, ids } = parse(payload)?;
                project.validate()?;
                world::csv(&project, ids.as_deref()).map(Value::String)
            }
            "save" | "validate" | "analyze" | "play" | "export" => {
                let Work {
                    project,
                    path,
                    start,
                    format,
                    initial,
                    initial_values,
                    line_ids,
                    locale,
                    first_scene_number,
                } = parse(payload)?;
                project.validate()?;
                match action {
                    "save" => self.write(project, Commit::Save),
                    "validate" => Ok(Value::Null),
                    "analyze" => Ok(graph::analyze(&project)),
                    "play" => {
                        graph::play(&project, start.as_deref(), &path, &initial, &initial_values)
                    }
                    _ => interchange::export(
                        &project,
                        format.as_deref().unwrap_or_default(),
                        line_ids.as_deref(),
                        locale.as_deref().filter(|s| !s.is_empty()),
                        first_scene_number,
                    )
                    .map(Value::String),
                }
            }
            _ => Err(Error::Invalid("Unknown action")),
        }
    }
}
