//! Private, sequential transport shared by the SDK helper and opt-in desktop.
//! Request IDs belong to the MCP layer. Here exactly one reply follows each
//! newline-terminated request. An interrupted frame must never become a write.
use crate::{Error, PagedImport, Result, Store};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde::Deserialize;
use serde_json::{Value, json};
use std::io::{self, BufRead, Read, Write};

const LIMIT: u64 = 64 * 1024 * 1024;

// Keep one staged transfer per pipe. Publish only a validated preview, just
// like /api/script-import. No arbitrary file paths cross the command channel.
pub struct Session {
    write: bool,
    upload: Option<(String, Transfer)>,
}

enum Transfer {
    Input(std::fs::File, u64, u64),
    Ready(Box<PagedImport>),
    Done(Value),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Part {
    token: String,
    action: String,
    offset: Option<u64>,
    size: Option<u64>,
    data: Option<String>,
}

/// Only these steps require the workspace. Do not hold the desktop's
/// writer lock while copying, decoding or validating a large upload.
pub enum Operation<'a> {
    Command(&'a str, Value),
    Preview(&'a PagedImport),
    Apply(&'a mut PagedImport),
}

impl Operation<'_> {
    pub fn run(self, store: &mut Store) -> Result<Value> {
        match self {
            Self::Command(action, value) => store.call(action, value),
            Self::Preview(parsed) => store.preview_paged_import(None, None, parsed),
            Self::Apply(parsed) => store.apply_paged_import(None, None, parsed, || Some(())),
        }
    }
}

impl Session {
    pub fn new(write: bool) -> Self {
        Self {
            write,
            upload: None,
        }
    }

    pub fn call(
        &mut self,
        action: &str,
        payload: Value,
        run: impl FnOnce(Operation<'_>) -> Result<Value>,
    ) -> Result<Value> {
        if !self.write
            && (action == "sdkScriptImport"
                || !matches!(
                    Store::transaction_behavior(action),
                    rusqlite::TransactionBehavior::Deferred
                ))
        {
            return Err(Error::Forbidden);
        }
        if action != "sdkScriptImport" {
            return run(Operation::Command(action, payload));
        }
        let part: Part = crate::parse(payload)?;
        let invalid = Error::Invalid("Invalid script upload");
        if part.token.len() != 36 {
            return Err(invalid);
        }
        if part.action == "chunk" && part.offset == Some(0) {
            let size = part.size.ok_or(Error::Conflict)?;
            if size == 0 || size > PagedImport::MAX_BYTES {
                return Err(invalid);
            }
            if self
                .upload
                .as_ref()
                .is_some_and(|(_, state)| !matches!(state, Transfer::Done(_)))
            {
                return Err(Error::Conflict);
            }
            let file = tempfile::tempfile().map_err(|_| Error::Invalid("Cannot stage script"))?;
            self.upload = Some((part.token.clone(), Transfer::Input(file, 0, size)));
        }
        let Some((token, state)) = &mut self.upload else {
            return Err(Error::Conflict);
        };
        if *token != part.token {
            return Err(Error::Conflict);
        }
        match (part.action.as_str(), state) {
            ("chunk", Transfer::Input(file, offset, size)) => {
                if part.offset != Some(*offset) || part.size != Some(*size) {
                    return Err(Error::Conflict);
                }
                let bytes = STANDARD
                    .decode(part.data.unwrap_or_default())
                    .map_err(|_| Error::Invalid("Invalid base64"))?;
                let end = *offset + bytes.len() as u64;
                if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 || end > *size {
                    return Err(invalid);
                }
                file.write_all(&bytes)
                    .map_err(|_| Error::Invalid("Cannot write script chunk"))?;
                *offset = end;
                Ok(json!({"offset":end}))
            }
            ("preview", Transfer::Input(_, offset, size)) if offset == size => {
                let Some((token, Transfer::Input(file, ..))) = self.upload.take() else {
                    unreachable!()
                };
                let parsed = PagedImport::read(file)?;
                let preview = run(Operation::Preview(&parsed))?;
                self.upload = Some((token, Transfer::Ready(Box::new(parsed))));
                Ok(preview)
            }
            ("apply", Transfer::Ready(parsed)) => {
                let receipt = run(Operation::Apply(parsed))?;
                self.upload = Some((part.token, Transfer::Done(receipt.clone())));
                Ok(receipt)
            }
            ("receipt", Transfer::Done(receipt)) => Ok(receipt.clone()),
            ("receipt", _) => Ok(json!({"id":null})),
            ("cancel", _) => {
                self.upload = None;
                Ok(Value::Null)
            }
            _ => Err(Error::Conflict),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    action: String,
    payload: Value,
}

/// A lost webview reply can follow an applied edit even when the pipe is
/// healthy. Keep this transport condition separate from a command rejection.
pub enum Failure {
    Command(Error),
    Unconfirmed,
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Self::Command(error)
    }
}

pub type Response = std::result::Result<Value, Failure>;

fn reply(out: &mut impl Write, value: Response) -> io::Result<()> {
    match value {
        Ok(result) => {
            out.write_all(b"{\"result\":")?;
            serde_json::to_writer(&mut *out, &result)?;
            out.write_all(b"}\n")?;
        }
        Err(failure) => {
            let error = match failure {
                Failure::Command(e) => json!({"code":e.code(), "message":e.to_string()}),
                Failure::Unconfirmed => json!({
                    "code":"transport",
                    "message":"The editor did not respond. Verify any writes before retrying.",
                    "outcomeUnknown":true
                }),
            };
            writeln!(out, "{}", json!({"error":error}))?;
        }
    }
    out.flush()
}

pub fn serve(
    mut input: impl BufRead,
    mut output: impl Write,
    ready: Result<Value>,
    mut call: impl FnMut(&str, Value) -> Response,
) -> io::Result<()> {
    let active = ready.is_ok();
    reply(&mut output, ready.map_err(Failure::from))?;
    if !active {
        return Ok(());
    }
    loop {
        let mut line = Vec::new();
        let read = input
            .by_ref()
            .take(LIMIT + 1)
            .read_until(b'\n', &mut line)?;
        if read == 0 {
            return Ok(());
        }
        if read as u64 > LIMIT || line.last() != Some(&b'\n') {
            return reply(
                &mut output,
                Err(Error::Invalid("Oversized or incomplete SDK request").into()),
            );
        }
        let request = serde_json::from_slice::<Request>(&line);
        drop(line);
        let response = match request {
            Ok(req) => call(&req.action, req.payload),
            Err(_) => Err(Error::Invalid("Invalid SDK request").into()),
        };
        reply(&mut output, response)?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_editor_reply_does_not_claim_that_a_write_was_rejected() {
        let mut out = Vec::new();
        reply(&mut out, Err(Failure::Unconfirmed)).unwrap();
        let frame: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(frame["error"]["code"], "transport");
        assert_eq!(frame["error"]["outcomeUnknown"], true);
        assert!(frame["error"].get("retryAfterMs").is_none());
    }

    #[test]
    fn read_only_pipe_blocks_writes_even_when_the_editor_has_a_writable_store() {
        let mut session = Session::new(false);
        for action in ["save", "archive", "updateProjectAccess", "sdkScriptImport"] {
            let result = session.call(action, json!({}), |_| panic!("unexpected store access"));
            assert!(matches!(result, Err(Error::Forbidden)));
        }
        assert_eq!(
            session.call("list", json!({}), |_| Ok(json!([]))).unwrap(),
            json!([])
        );
    }

    #[test]
    fn upload_is_private_ordered_and_does_not_lock_the_editor() {
        let mut session = Session::new(true);
        let token = "985ce258-d9df-4941-b02b-fa4d1f099ea7";
        let chunk = json!({"action":"chunk", "token":token, "size":4, "offset":0, "data":"YWI="});
        let mut call = |input| {
            session.call("sdkScriptImport", input, |_| {
                panic!("unexpected store access")
            })
        };
        assert_eq!(call(chunk.clone()).unwrap()["offset"], 2);
        assert!(matches!(call(chunk.clone()), Err(Error::Conflict)));
        assert!(matches!(
            call(json!({"token":token, "action":"preview"})),
            Err(Error::Conflict)
        ));
        let mut next = chunk;
        next["offset"] = json!(2);
        next["token"] = json!("cc663c1a-3ca5-42ed-a609-d67ac3b6ff92");
        assert!(matches!(call(next.clone()), Err(Error::Conflict)));
        next["token"] = json!(token);
        assert_eq!(call(next).unwrap()["offset"], 4);
        assert!(call(json!({"token":token, "action":"preview"})).is_err());
        assert!(matches!(
            call(json!({"token":token, "action":"apply"})),
            Err(Error::Conflict)
        ));
    }

    #[test]
    fn invalid_or_truncated_input_never_dispatches() {
        let input =
            b"bad\n{\"action\":\"list\",\"payload\":{}}\n{\"action\":\"save\",\"payload\":{}}";
        let mut out = Vec::new();
        serve(
            &input[..],
            &mut out,
            Ok(json!({"protocol":1})),
            |action, _| {
                assert_eq!(action, "list");
                Ok(json!(["a\nb"]))
            },
        )
        .unwrap();
        let replies: Vec<Value> = String::from_utf8(out)
            .unwrap()
            .lines()
            .map(|s| serde_json::from_str(s).unwrap())
            .collect();
        assert_eq!(replies.len(), 4);
        assert_eq!(replies[1]["error"]["code"], "invalid");
        assert_eq!(replies[2]["result"][0], "a\nb");
        assert_eq!(replies[3]["error"]["code"], "invalid");
    }
}
