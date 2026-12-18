use super::{
    AlternateConflict, AlternateLimit, Forbidden, Invalid, Library, Pick, Prefer, Result, Save,
    Store, valid_id,
};
use crate::{
    emphasis::{Emphasis, remap},
    history,
    model::{Kind, Scene},
};
use rusqlite::{OptionalExtension, params};
use serde_json::Value;
use uuid::Uuid;

const MAX_WORDS: usize = 65_536;

pub(super) fn kind(value: Kind) -> &'static str {
    match value {
        Kind::Action => "action",
        Kind::Dialogue => "dialogue",
        Kind::Parenthetical => "parenthetical",
        Kind::Transition => "transition",
    }
}

fn source<'a>(scene: &'a Scene, line: &str) -> Result<(&'static str, &'a str)> {
    if let Some(b) = scene.blocks.iter().find(|b| b.id == line) {
        return Ok((kind(b.kind), &b.text));
    }
    if let Some(c) = scene.choices.iter().find(|c| c.id == line) {
        return Ok(("choices", &c.label));
    }
    Err(Invalid("Unknown source line"))
}

pub(super) struct Candidate {
    pub(super) line: String,
    pub(super) kind: String,
    pub(super) text: String,
    pub(super) emphasis: Option<Vec<Emphasis>>,
    shared: bool,
    owned: bool,
}

// A retained script version may be explicitly plain. A proposal entered by
// hand has no style snapshot and adapts to the current script on adoption.
pub(super) fn read_emphasis(
    row: &rusqlite::Row<'_>,
    index: usize,
) -> rusqlite::Result<Option<Vec<Emphasis>>> {
    row.get::<_, Option<String>>(index)?
        .map(|s| {
            serde_json::from_str(&s).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(
                    index,
                    rusqlite::types::Type::Text,
                    Box::new(e),
                )
            })
        })
        .transpose()
}

fn controls(text: &str) -> bool {
    text.chars()
        .any(|ch| ch.is_control() && !matches!(ch, '\t' | '\n' | '\r'))
}

impl Library<'_> {
    pub(super) fn candidate(&self, pick: &Pick) -> Result<Candidate> {
        valid_id(&pick.alt_id)?;
        if pick.version < 1 {
            return Err(Invalid("Invalid alternative version"));
        }
        self.db
            .prepare_cached(
                "SELECT line_id,kind,wording,shared,owner=?2,
             (SELECT spans FROM alternate_emphasis WHERE project_id=?1 AND alt_id=?3)
             FROM alternates
             WHERE project_id=?1 AND (owner=?2 OR shared=1) AND alt_id=?3 AND version=?4",
            )?
            .query_row(
                params![self.id, self.owner, pick.alt_id, pick.version],
                |row| {
                    Ok(Candidate {
                        line: row.get(0)?,
                        kind: row.get(1)?,
                        text: row.get(2)?,
                        emphasis: read_emphasis(row, 5)?,
                        shared: row.get(3)?,
                        owned: row.get(4)?,
                    })
                },
            )
            .optional()?
            .ok_or(AlternateConflict)
    }

    fn owned(&self, pick: &Pick) -> Result<Candidate> {
        let row = self.candidate(pick)?;
        if !row.owned {
            return Err(Forbidden);
        }
        Ok(row)
    }

    fn capacity(&self, line: &str, shared: bool) -> Result<()> {
        let filter = if shared { "shared=1" } else { "owner=?3" };
        let mut query = self.db.prepare_cached(&format!(
            "SELECT count(*), count(*) FILTER(WHERE line_id=?2)
             FROM alternates WHERE project_id=?1 AND {filter}"
        ))?;
        let counts = |r: &rusqlite::Row<'_>| Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?));
        let (all, on_line) = if shared {
            query.query_row(params![self.id, line], counts)?
        } else {
            query.query_row(params![self.id, line, self.owner], counts)?
        };
        if on_line >= 64 || all >= if shared { 5000 } else { 2000 } {
            return Err(AlternateLimit);
        }
        Ok(())
    }

    fn insert(
        &self,
        line: &str,
        kind: &str,
        base: &str,
        words: &str,
        note: &str,
        shared: bool,
    ) -> Result<String> {
        if base.len() > MAX_WORDS {
            return Err(AlternateLimit);
        }
        self.capacity(line, false)?;
        if shared {
            self.capacity(line, true)?;
        }
        let key = Uuid::new_v4().to_string();
        let (author, user, name) = history::attribution(self.caller);
        self.db.prepare_cached(
            "INSERT INTO alternates(project_id,alt_id,owner,author_kind,username,display_name,
             line_id,kind,revision,base_text,wording,note,shared,version,updated_at)
             VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,1,CAST(unixepoch('subsec')*1000 AS INTEGER))"
        )?.execute(params![self.id,key,self.owner,author,user,name,line,kind,self.head,base,words,note,shared])?;
        self.bump(shared)?;
        Ok(key)
    }

    fn save_emphasis(&self, id: &str, spans: &str) -> Result<()> {
        self.db.execute(
            "INSERT INTO alternate_emphasis(project_id,alt_id,spans) VALUES(?1,?2,?3)",
            params![self.id, id, spans],
        )?;
        Ok(())
    }

    pub(super) fn retain(
        &self,
        line: &str,
        kind: &str,
        words: &str,
        marks: Option<&[Emphasis]>,
    ) -> Result<()> {
        // Do not republish a discarded wording, or discard the user's
        // existing note/pin when they already parked this version privately.
        if words.len() > MAX_WORDS {
            return Err(AlternateLimit);
        }
        let spans =
            serde_json::to_string(marks.unwrap_or_default()).map_err(|_| crate::Error::Corrupt)?;
        let existing: Option<(String, Option<String>)> = self
            .db
            .prepare_cached(
                "SELECT a.alt_id, e.spans FROM alternates a
             LEFT JOIN alternate_emphasis e ON e.project_id=a.project_id AND e.alt_id=a.alt_id
             WHERE a.project_id=?1 AND a.owner=?2 AND a.line_id=?3
             AND a.kind=?4 AND a.shared=0 AND a.wording=?5 AND coalesce(e.spans,'[]')=?6
             ORDER BY e.spans IS NULL, a.alt_id LIMIT 1",
            )?
            .query_row(
                params![self.id, self.owner, line, kind, words, spans],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()?;
        let key = if let Some((key, saved)) = existing {
            if saved.is_some() || marks.is_none() {
                return Ok(());
            }
            // A plain snapshot and a proposal that inherits styles have
            // different meanings even if their words happen to match.
            self.db.execute(
                "UPDATE alternates SET version=version+1 WHERE project_id=?1 AND alt_id=?2",
                params![self.id, key],
            )?;
            key
        } else {
            self.insert(line, kind, words, words, "", false)?
        };
        if marks.is_some() {
            self.save_emphasis(&key, &spans)?;
        }
        Ok(())
    }

    pub(super) fn save(&self, store: &Store, input: Save) -> Result<Value> {
        let Save {
            scope,
            line_id,
            alt_id,
            version,
            text,
            note,
            shared,
            ..
        } = input;
        valid_id(&line_id)?;
        if text.len() > MAX_WORDS || note.chars().count() > 2000 {
            return Err(AlternateLimit);
        }
        if controls(&text) || controls(&note) {
            return Err(Invalid("Unexpected control character"));
        }
        let key = match (alt_id, version) {
            (None, None) => {
                let scene = match scope {
                    Some(scope) => scope.read(store, self.id, self.head)?,
                    None => {
                        crate::storage::scenes::LineReader::new(store, self.id, &line_id)
                            .find(self.head)?
                            .ok_or(Invalid("Unknown source line"))?
                            .scene
                    }
                };
                let (kind, base) = source(&scene, &line_id)?;
                self.insert(&line_id, kind, base, &text, &note, shared)?
            }
            (Some(alt_id), Some(version)) if scope.is_none() => {
                let pick = Pick { alt_id, version };
                let row = self.owned(&pick)?;
                if row.line != line_id {
                    return Err(Invalid("An alternative cannot change its target"));
                }
                if shared && !row.shared {
                    self.capacity(&line_id, true)?;
                }
                // Keep the original kind and source revision even if the
                // source has moved, changed or been removed since creation.
                self.db.execute(
                    "UPDATE alternates SET wording=?3,note=?4,shared=?5,version=version+1,
                     updated_at=max(updated_at+1,CAST(unixepoch('subsec')*1000 AS INTEGER))
                     WHERE project_id=?1 AND alt_id=?2",
                    params![self.id, pick.alt_id, text, note, shared],
                )?;
                // Updating the wording clears its snapshot, including edits
                // made by an older client. Rebuild only the surviving spans.
                if row.text != text
                    && let Some(spans) = row.emphasis
                {
                    let kept = remap(&spans, &row.text, &text);
                    self.save_emphasis(
                        &pick.alt_id,
                        &serde_json::to_string(&kept).map_err(|_| crate::Error::Corrupt)?,
                    )?;
                }
                if !shared && row.shared {
                    self.db.execute(
                        "DELETE FROM alternate_pins WHERE project_id=?1 AND alt_id=?2 AND principal<>?3",
                        params![self.id,pick.alt_id,self.owner])?;
                }
                self.bump(shared || row.shared)?;
                pick.alt_id
            }
            _ => return Err(Invalid("Expected both alternative ID and version")),
        };
        self.item(&key)
    }

    pub(super) fn delete(&self, pick: Pick) -> Result<Value> {
        let row = self.owned(&pick)?;
        self.db.execute(
            "DELETE FROM alternates WHERE project_id=?1 AND alt_id=?2",
            params![self.id, pick.alt_id],
        )?;
        self.bump(row.shared)?;
        Ok(Value::Null)
    }

    pub(super) fn prefer(&self, input: Prefer) -> Result<Value> {
        let Prefer {
            line_id,
            alt_id,
            version,
        } = input;
        valid_id(&line_id)?;
        let changed = match (alt_id, version) {
            (Value::Null, None) => self.db.execute(
                "DELETE FROM alternate_pins WHERE project_id=?1 AND principal=?2 AND line_id=?3",
                params![self.id, self.owner, line_id],
            )?,
            (Value::String(alt_id), Some(version)) => {
                let pick = Pick { alt_id, version };
                if self.candidate(&pick)?.line != line_id {
                    return Err(Invalid("Alternative belongs to a different line"));
                }
                self.db.execute(
                    "INSERT INTO alternate_pins(project_id,principal,line_id,alt_id)
                     VALUES(?1,?2,?3,?4)
                     ON CONFLICT(project_id,principal,line_id) DO UPDATE SET alt_id=excluded.alt_id
                     WHERE alt_id<>excluded.alt_id",
                    params![self.id, self.owner, line_id, pick.alt_id],
                )?
            }
            _ => return Err(Invalid("Expected a versioned alternative or null")),
        };
        if changed > 0 {
            self.bump(false)?;
        }
        Ok(Value::Null)
    }
}
