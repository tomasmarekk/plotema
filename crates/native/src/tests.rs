use super::*;
use serde_json::{Value, json};

const FERRY: &[u8] = include_bytes!("../../runtime/examples/ferry.json");

struct Host(*mut Handle);
impl Host {
    fn new() -> Self {
        assert_eq!(plotema_abi(), 1);
        Self(plotema_create())
    }
    fn command(&mut self, opcode: u32, input: &[u8]) -> Value {
        let mut length = 0;
        // SAFETY: each Host owns a live unique handle. Copy while exclusively borrowed.
        let bytes = unsafe {
            let p = plotema_call(
                self.0,
                opcode,
                input.as_ptr(),
                input.len() as u32,
                &mut length,
            );
            assert!(!p.is_null() && length > 0);
            std::slice::from_raw_parts(p, length as usize)
        };
        serde_json::from_slice(bytes).unwrap()
    }
    fn update(&mut self, v: Value) -> Value {
        self.command(2, &serde_json::to_vec(&v).unwrap())
    }
    fn save(&mut self) -> String {
        self.command(3, &[])["save"].as_str().unwrap().into()
    }
}
impl Drop for Host {
    fn drop(&mut self) {
        // SAFETY: the only owning handle, never reused.
        unsafe { plotema_destroy(self.0) }
    }
}

#[test]
fn independent_hosts_exchange_verified_saves_and_report_localized_content() {
    let (mut a, mut b) = (Host::new(), Host::new());
    assert_eq!(a.command(8, &[])["ok"], false);
    let frame = &a.command(1, FERRY)["frame"];
    assert_eq!(frame["lines"][1]["listener"], "ren");
    assert_eq!(frame["lines"][1]["startMs"], 900);
    assert_eq!(frame["choices"][1]["enabled"], false);
    assert_eq!(frame["characters"].as_array().unwrap().len(), 2);
    assert_eq!(b.command(1, FERRY)["frame"], *frame);
    let next =
        a.update(json!({"locale":"fr","variables":[{"id":"charge","value":5}],"choice":"light"}));
    let next = &next["frame"];
    assert_eq!(next["choices"][1]["text"], "Traverser.");
    assert_eq!(next["choices"][1]["enabled"], true);
    assert_eq!(next["lines"][0]["fallback"], true);
    assert_eq!(next["variables"][0]["value"], 4);
    assert_eq!(next["flags"], json!(["ready"]));
    assert_eq!(b.command(8, &[])["frame"], *frame);
    assert_eq!(b.command(4, a.save().as_bytes())["frame"], *next);
    let end = b.update(json!({"choice":"cross"}));
    assert_eq!(end["frame"]["status"], "ending");
    assert_eq!(end["frame"]["lines"][0]["text"], "Juste à temps.");
    assert_eq!(a.command(7, b"0")["entries"], json!([]));
    assert_eq!(b.command(6, &[])["frame"], *frame);
    assert_eq!(b.command(6, b"west")["frame"]["sceneId"], "west");
}

#[test]
fn bad_writes_and_reimports_leave_the_live_player_intact() {
    let mut host = Host::new();
    host.command(1, FERRY);
    let save = host.save();
    for (input, code) in [
        (
            json!({"variables":[{"id":"charge","value":0}],"locale":"en","choice":"light"}),
            "unavailable",
        ),
        (
            json!({"flags":[{"id":"ready","value":true},{"id":"missing","value":false}]}),
            "unknownFlag",
        ),
        (
            json!({"flags":[{"id":"ready","value":true},{"id":" ready ","value":false}]}),
            "invalid",
        ),
        (
            json!({"variables":[{"id":"charge","value":0},{"id":"charge","value":4}]}),
            "invalid",
        ),
        (
            json!({"variables":[{"id":"side","value":2}]}),
            "invalidValue",
        ),
        (json!({"locale":"%%"}), "invalidLocale"),
        (json!({"choice":"missing"}), "unknownChoice"),
        (json!({"state":"bad"}), "invalidJson"),
        (json!([]), "invalid"),
    ] {
        assert_eq!(host.update(input)["code"], code);
        assert_eq!(host.save(), save);
    }
    for op in [1, 4, 5, 6, 7, 9] {
        assert_eq!(host.command(op, b"bad")["ok"], false);
        assert_eq!(host.save(), save);
    }
    let mut story: Value = serde_json::from_slice(FERRY).unwrap();
    story["projectId"] = json!("other");
    assert_eq!(
        host.command(5, story.to_string().as_bytes())["code"],
        "wrongPackage"
    );
    assert_eq!(host.save(), save);
    host.update(json!({"choice":"light"}));
    story["projectId"] = json!("ferry");
    story["revision"] = json!(8);
    story["strings"]["greeting"] = json!("Ready?");
    let frame = host.command(5, story.to_string().as_bytes());
    assert_eq!(frame["frame"]["lines"][1]["text"], "Ready?");
    assert_eq!(frame["frame"]["variables"][0]["value"], 1);
    assert_eq!(host.command(4, save.as_bytes())["code"], "wrongPackage");
    assert_eq!(host.command(8, &[]), frame);
}

#[test]
fn null_and_oversized_buffers_are_rejected_before_access() {
    let h = Host::new();
    let mut length = 4;
    // SAFETY: null inputs are supported error cases and length is writable.
    unsafe {
        for size in [1, MAX_BYTES as u32 + 1] {
            assert!(plotema_call(h.0, 1, std::ptr::null(), size, &mut length).is_null());
            assert_eq!(length, 0);
        }
        assert!(plotema_call(std::ptr::null_mut(), 1, std::ptr::null(), 0, &mut length).is_null());
        assert!(plotema_call(h.0, 1, std::ptr::null(), 0, std::ptr::null_mut()).is_null());
        plotema_destroy(std::ptr::null_mut());
    }
}

#[test]
fn a_story_update_commits_bytes_and_player_together_and_survives_restart() {
    let mut host = Host::new();
    assert_eq!(host.command(10, &[])["ok"], false);
    host.command(1, FERRY);
    let before = host.update(json!({"variables":[{"id":"charge","value":5}],"choice":"light"}));
    let old_save = host.save();
    let next = std::str::from_utf8(FERRY)
        .unwrap()
        .replace("\"revision\": 4", "\"revision\": 5")
        .replace("Can you see the other bank?", "Ready?");
    let incompatible = next.replace("\"max\": 5", "\"max\": 3");
    let patch = |text: &str| {
        plotema_runtime::update::create(FERRY, text.as_bytes())
            .unwrap()
            .unwrap()
    };
    assert_eq!(host.command(9, &patch(&incompatible))["ok"], false);
    assert_eq!(
        host.command(10, &[])["package"]
            .as_str()
            .unwrap()
            .as_bytes(),
        FERRY
    );
    assert_eq!(host.command(8, &[]), before);
    assert_eq!(host.save(), old_save);
    let data = patch(&next);
    let updated = host.command(9, &data);
    assert_eq!(updated["frame"]["lines"][1]["text"], "Ready?");
    assert_eq!(updated["frame"]["variables"][0]["value"], 4);
    assert_eq!(updated["frame"]["flags"], json!(["ready"]));
    assert_eq!(host.command(9, &data)["code"], "wrongPackage");
    let bytes = host.command(10, &[]);
    assert_eq!(bytes["package"], next);
    let mut fresh = Host::new();
    fresh.command(1, bytes["package"].as_str().unwrap().as_bytes());
    assert_eq!(
        fresh.command(4, old_save.as_bytes())["code"],
        "wrongPackage"
    );
    assert_eq!(fresh.command(4, host.save().as_bytes()), updated);
}
