//! Glossary terms live in the project header. A language-specific edit must
//! never replace the rest of the dictionary or reorder an existing entry.
use super::metadata::MetadataChange;
use crate::{
    Caller, Error::Invalid, Result, Store, localization::Term, model::check_locale, parse,
    storage::decode,
};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    id: String,
    revision: i64,
    locale: String,
}

impl Store {
    pub(crate) fn script_glossary(&self, payload: Value) -> Result<Value> {
        let Query {
            id,
            revision,
            locale,
        } = parse(payload)?;
        check_locale(&locale)?;
        let (_, _, project) = self.read_script_metadata(&id, revision)?;
        let all = project.glossary.as_deref().unwrap_or_default();
        let terms: Vec<_> = all
            .iter()
            .filter(|t| t.locale.eq_ignore_ascii_case(&locale))
            .collect();
        Ok(json!({"revision":revision,"total":all.len(),"terms":terms}))
    }

    pub(super) fn save_script_term(&self, mut payload: Value, caller: Caller<'_>) -> Result<Value> {
        let fields = payload
            .as_object_mut()
            .ok_or(Invalid("Expected a glossary edit"))?;
        let (key, replacement) = match (fields.remove("term"), fields.remove("removeId")) {
            (Some(value), None) => {
                let term: Term = parse(value)?;
                (term.id.clone(), Some(term))
            }
            (None, Some(value)) => (parse(value)?, None),
            _ => return Err(Invalid("Specify one glossary term or removal")),
        };
        let Query {
            id,
            revision,
            locale,
        } = parse(payload)?;
        check_locale(&locale)?;
        let (head, directory, previous, data) = self.script_metadata(&id, revision)?;
        let mut next = decode(&id, revision, &data)?;
        let terms = next.glossary.get_or_insert_default();
        let index = terms.iter().position(|t| t.id == key);
        if replacement
            .as_ref()
            .is_some_and(|t| !t.locale.eq_ignore_ascii_case(&locale))
            || index.is_some_and(|i| !terms[i].locale.eq_ignore_ascii_case(&locale))
        {
            return Err(Invalid("Glossary term belongs to another language"));
        }
        match (index, replacement) {
            (Some(i), Some(term)) => terms[i] = term,
            (None, Some(term)) => terms.push(term),
            (Some(i), None) => {
                terms.remove(i);
            }
            (None, None) => return Err(Invalid("Unknown glossary term")),
        }
        next.validate_glossary()?;
        let saved = self.publish_metadata_change(
            MetadataChange {
                head,
                directory,
                previous,
                data,
                next,
            },
            caller,
            None,
        )?;
        Ok(json!({"id":id,"revision":saved.revision,"updatedAt":saved.updated_at}))
    }
}
