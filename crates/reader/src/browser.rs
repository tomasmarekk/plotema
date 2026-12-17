//! The host copies UTF-8 bytes into a Rust-owned buffer and reads the result
//! before the next call. No pointer supplied by the host is dereferenced.
use super::{Command, Session};
use plotema_runtime::{Error, MAX_BYTES, Story};
use serde_json::{Value, json};
use std::cell::RefCell;

#[derive(Default)]
struct Browser {
    session: Option<Session<'static>>,
    input: Vec<u8>,
    output: Vec<u8>,
}

thread_local! {
    static READER: RefCell<Browser> = RefCell::new(Browser::default());
}

// SAFETY: the cdylib owns all three plotema_* names in its private Wasm instance.
#[unsafe(no_mangle)]
pub extern "C" fn plotema_input(size: usize) -> *mut u8 {
    READER.with_borrow_mut(|app| {
        app.input.clear();
        if size == 0 || size > MAX_BYTES {
            return std::ptr::null_mut();
        }
        app.input.resize(size, 0);
        app.input.as_mut_ptr()
    })
}

impl Browser {
    fn dispatch(&mut self) -> plotema_runtime::Result<Value> {
        if let Some(run) = self.session.as_mut() {
            let command: Command = serde_json::from_slice(&self.input)?;
            return run.apply(command);
        }
        // A module loads exactly one immutable story. It lives until the
        // document releases this instance, along with its entire Wasm heap.
        let story = Box::leak(Box::new(Story::from_json(&self.input)?));
        let run = Session::new(story);
        let data = json!({
            "title": story.title(), "revision": story.revision(), "sha256":story.fingerprint(),
            "characters":story.characters(), "locales":story.locales().collect::<Vec<_>>(),
            "view":run.view()
        });
        self.session = Some(run);
        Ok(data)
    }
}

// SAFETY: unique export of this module, with no imported pointers or callbacks.
#[unsafe(no_mangle)]
pub extern "C" fn plotema_run() -> usize {
    READER.with_borrow_mut(|app| {
        let reply = match app.dispatch() {
            Ok(data) => data,
            Err(Error::WrongPackage) => json!({"error":"mismatch"}),
            Err(_) => json!({"error":"invalid"}),
        };
        app.input.clear();
        app.output = serde_json::to_vec(&reply).expect("only JSON values");
        app.output.len()
    })
}

// SAFETY: unique export returning an address in the current instance only.
#[unsafe(no_mangle)]
pub extern "C" fn plotema_output() -> *const u8 {
    READER.with_borrow(|app| app.output.as_ptr())
}
