//! Project-level columns for production work. Line values persist by field
//! and option ID, so a label or display order can change without rewriting lines.
use crate::{
    Error::Invalid,
    Result,
    model::{check_id, check_name},
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};

pub(crate) const MAX_FIELDS: usize = 32;

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    Number,
    Switch,
    List,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Field {
    pub id: String,
    pub name: String,
    pub kind: Kind,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub options: Option<Vec<OptionItem>>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OptionItem {
    pub id: String,
    pub name: String,
}

#[derive(Default)]
struct Labels<'a> {
    ids: HashSet<&'a str>,
    names: HashSet<String>,
}

impl<'a> Labels<'a> {
    fn add(&mut self, id: &'a str, name: &str) -> Result<()> {
        check_id(&mut self.ids, id)?;
        check_name(name)?;
        if name.chars().count() > 64 {
            return Err(Invalid("Production labels cannot exceed 64 characters"));
        }
        if !self.names.insert(name.trim().to_lowercase()) {
            return Err(Invalid("Duplicate production label"));
        }
        Ok(())
    }
}

impl Field {
    fn option(&self, value: &Value) -> Option<&str> {
        let id = value.as_str()?;
        self.options
            .as_ref()?
            .iter()
            .find(|item| item.id == id)
            .map(|item| item.name.as_str())
    }

    pub(crate) fn accepts(&self, value: &Value) -> bool {
        match self.kind {
            Kind::Text => value.as_str().is_some_and(|text| {
                text.chars().count() <= 4096
                    && !text
                        .chars()
                        .any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t'))
            }),
            Kind::Number => value
                .as_i64()
                .is_some_and(|n| (-1_000_000_000..=1_000_000_000).contains(&n)),
            Kind::Switch => value.is_boolean(),
            Kind::List => self.option(value).is_some(),
        }
    }

    pub(crate) fn format(&self, value: &Value) -> Result<String> {
        if !self.accepts(value) {
            return Err(Invalid("Invalid production value"));
        }
        Ok(match self.kind {
            Kind::List => self
                .option(value)
                .ok_or(Invalid("Unknown production option"))?
                .to_owned(),
            Kind::Text => value
                .as_str()
                .ok_or(Invalid("Invalid production text"))?
                .to_owned(),
            Kind::Number | Kind::Switch => value.to_string(),
        })
    }
}

pub(super) struct Schema<'a>(HashMap<&'a str, &'a Field>);

impl<'a> Schema<'a> {
    pub(super) fn new(fields: &'a [Field]) -> Result<Self> {
        if fields.len() > MAX_FIELDS {
            return Err(Invalid("At most 32 production fields are allowed"));
        }
        let mut labels = Labels::default();
        let mut by_id = HashMap::with_capacity(fields.len());
        for field in fields {
            labels.add(&field.id, &field.name)?;
            match (field.kind, field.options.as_deref()) {
                (Kind::List, Some(options)) if (2..=64).contains(&options.len()) => {
                    let mut choices = Labels::default();
                    for choice in options {
                        choices.add(&choice.id, &choice.name)?;
                    }
                }
                (Kind::List, _) => return Err(Invalid("A production list needs 2 to 64 options")),
                (_, Some(_)) => return Err(Invalid("Only production lists can have options")),
                (_, None) => {}
            }
            by_id.insert(field.id.as_str(), field);
        }
        Ok(Self(by_id))
    }

    pub(super) fn validate(&self, values: &BTreeMap<String, Value>) -> Result<()> {
        for (id, value) in values {
            let field = self
                .0
                .get(id.as_str())
                .ok_or(Invalid("Unknown production field"))?;
            if !field.accepts(value) {
                return Err(Invalid("Invalid production value"));
            }
        }
        Ok(())
    }
}
