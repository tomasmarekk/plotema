use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const SESSION: &str = "fa6eaeff-78c0-491b-956d-1a8780010ac4";
const READ: &str = "2eb00011-1d3d-4c54-aa45-4dd559aa602f";
const ALT: &str = "2eb00011-1d3d-4c54-aa45-4dd559aa603f";

fn recording() -> Vec<u8> {
    let mut wav = b"RIFF".to_vec();
    wav.extend(4052u32.to_le_bytes());
    wav.extend(b"WAVEfmt \x10\0\0\0\x01\0\x01\0");
    wav.extend(8000u32.to_le_bytes());
    wav.extend(16000u32.to_le_bytes());
    wav.extend(b"\x02\0\x10\0JUNK\x08\0\0\0INTERNALdata");
    wav.extend(4000u32.to_le_bytes());
    wav.extend([1u8; 4000]);
    wav
}

fn setup(locale: &str) -> Store {
    let mut store = Store::open(":memory:").unwrap();
    let script = json!({
        "title":"Story","id":"p","updatedAt":0,"revision":0,
        "characters":[{"id":"a","name":"Art","color":"#999999","description":""}],
        "scenes":[{"id":"s","title":"Street","heading":"","synopsis":"","notes":"","status":"draft",
        "choices":[],"blocks":[{"id":"b","speaker":"a","text":"Hello","kind":"dialogue",
        "timing":{"gapMs":175,"durationMs":940},
        "meta":{"translations":{"fr":{"status":"final","text":"Bonjour"}}}}]}]});
    store.call("save", json!({"project":script})).unwrap();
    let read = |key: &str, variant: &str| {
        json!({"lineId":"b","readId":key,"direction":"","listener":"","cueId":"",
            "variant":variant,"sync":"free","inTime":"","outTime":""})
    };
    let plan = json!({"alias":"Call","role":"Voice","brief":"","locale":locale,"fps":24,"picture":"",
        "reads":[read(READ,""),read(ALT,"Sad")]});
    store
        .call(
            "recordingIssue",
            json!({"id":"p","revision":1,"sessionId":SESSION,"plan":plan}),
        )
        .unwrap();
    for (index, key) in [READ, ALT].into_iter().enumerate() {
        let take = uuid::Uuid::new_v4().to_string();
        store.call("recordingAudioAdd",json!({"id":"p","sessionId":SESSION,"readId":key,
            "takeId":take,"version":index*2+1,"base64":STANDARD.encode(recording()),"note":"PRIVATE"})).unwrap();
        store
            .call(
                "recordingLog",
                json!({"id":"p","sessionId":SESSION,"readId":key,
            "takeId":take,"version":index*2+2,"action":"choose"}),
            )
            .unwrap();
    }
    store
}

fn request(revision: i64, fit: bool) -> Value {
    json!({"id":"p","sessionId":SESSION,"revision":revision,"version":5,"readIds":[READ],"fit":fit})
}

#[test]
fn link_uses_chosen_clean_media_preserving_other_timing_and_workflow() {
    let mut store = setup("");
    let saved = store.call("recordingAudioLink", request(1, true)).unwrap();
    assert_eq!(saved["revision"], 2);
    let block = &saved["scenes"][0]["blocks"][0];
    assert_eq!(
        block["timing"],
        json!({"durationMs":250,"gapMs":175,"audioId":saved["assets"][0]["id"]})
    );
    assert!(block["meta"].get("voice").is_none());
    assert_eq!(block["meta"]["translations"]["fr"]["status"], "final");
    assert!(!saved.to_string().contains("PRIVATE"));
    let file = store
        .call("getAsset", json!({"hash":saved["assets"][0]["hash"]}))
        .unwrap();
    let data = STANDARD.decode(file["base64"].as_str().unwrap()).unwrap();
    assert_eq!(data.len(), 4044);
    assert!(!data.windows(8).any(|s| s == b"INTERNAL"));
    assert_eq!(&data[44..], &recording()[60..]);
    let mut changed = saved;
    changed["scenes"][0]["blocks"][0]["timing"] = json!({"offsetMs":120,"gapMs":-80,
        "audioId":changed["assets"][0]["id"],"durationMs":900});
    store.call("save", json!({"project":changed})).unwrap();
    let linked = store.call("recordingAudioLink", request(3, false)).unwrap();
    assert_eq!(linked["assets"].as_array().unwrap().len(), 1);
    assert_eq!(
        linked["scenes"][0]["blocks"][0]["timing"],
        json!({"gapMs":-80,"durationMs":900,"audioId":linked["assets"][0]["id"]})
    );
    assert_eq!(
        store.call("recordingAudioLink", request(4, false)).unwrap(),
        linked
    );
}

#[test]
fn confirming_a_pickup_requires_the_linked_clip_to_match_a_chosen_take() {
    let mut store = setup("");
    let mut old = recording();
    old[80] ^= 1;
    let upload = store
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":STANDARD.encode(&old)}),
        )
        .unwrap();
    let mut project = store.call("get", json!({"id":"p"})).unwrap();
    project["assets"] = json!([{"id":"old","name":"Old.wav","hash":upload["hash"],"mime":"audio/wav","bytes":old.len(),"description":""}]);
    project["scenes"][0]["blocks"][0]["timing"]["audioId"] = json!("old");
    project["scenes"][0]["blocks"][0]["meta"]["voice"] = json!("pickup");
    let saved = store.call("save", json!({"project":project})).unwrap();
    let apply = |revision| json!({"id":"p","sessionId":SESSION,"revision":revision,"version":5,"lineIds":["b"]});
    assert!(store.call("recordingApply", apply(2)).is_err());
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), saved);
    let linked = store.call("recordingAudioLink", request(2, true)).unwrap();
    assert_ne!(linked["scenes"][0]["blocks"][0]["timing"]["audioId"], "old");
    let confirmed = store.call("recordingApply", apply(3)).unwrap();
    assert_eq!(
        confirmed["scenes"][0]["blocks"][0]["meta"]["voice"],
        "recorded"
    );
}

#[test]
fn stale_versions_conflicting_variants_and_translations_cannot_replace_the_source() {
    let mut store = setup("");
    let mut duplicate = request(1, true);
    duplicate["readIds"] = json!([READ, ALT]);
    let mut stale = request(1, true);
    stale["version"] = json!(4);
    for payload in [duplicate, stale, request(0, true)] {
        assert!(store.call("recordingAudioLink", payload).is_err());
    }
    let mut project = store.call("get", json!({"id":"p"})).unwrap();
    assert_eq!(project["revision"], 1);
    assert!(project.get("assets").is_none());
    project["scenes"][0]["blocks"][0]["text"] = json!("Changed");
    store.call("save", json!({"project":project})).unwrap();
    assert!(store.call("recordingAudioLink", request(2, true)).is_err());
    assert!(
        setup("fr")
            .call("recordingAudioLink", request(1, true))
            .is_err()
    );
}

#[test]
fn managed_project_grants_access_to_the_linked_media_only() {
    let mut store = setup("");
    store.enable_project_access().unwrap();
    let actors: Vec<_> = [
        ("Admin", Role::Admin),
        ("Sam", Role::Editor),
        ("Tom", Role::Editor),
    ]
    .into_iter()
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    })
    .collect();
    store
        .managed_call(
            &actors[0],
            &actors,
            "updateProjectAccess",
            json!({"id":"p","version":0,
        "owner":null,"members":[{"username":"Sam","access":"editor"}]}),
        )
        .unwrap();
    assert!(
        store
            .managed_call(&actors[2], &actors, "recordingAudioLink", request(1, true))
            .is_err()
    );
    let mut link = request(1, true);
    link["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    let saved = store
        .managed_call(&actors[1], &actors, "recordingAudioLink", link.clone())
        .unwrap();
    assert!(
        store
            .managed_call(&actors[0], &actors, "recordingAudioLink", link.clone())
            .is_err()
    );
    assert!(
        store
            .managed_call(&actors[2], &actors, "recordingAudioLink", link)
            .is_err()
    );
    let args = json!({"hash":saved["assets"][0]["hash"]});
    assert!(
        store
            .managed_call(&actors[1], &actors, "getAsset", args.clone())
            .is_ok()
    );
    assert!(
        store
            .managed_call(&actors[2], &actors, "getAsset", args)
            .is_err()
    );
}

#[test]
fn recording_receipts_recover_current_edits_only_in_both_editors() {
    for paged in [false, true] {
        let mut store = setup("");
        let base = if paged {
            let project = store.call("get", json!({"id":"p"})).unwrap();
            store
                .call(
                    "expandScript",
                    json!({"id":"p","revision":1,"project":project}),
                )
                .unwrap();
            2
        } else {
            1
        };
        let token = || uuid::Uuid::new_v4().to_string();
        let mut link = request(base, true);
        link["requestId"] = json!(token());
        let linked = store.call("recordingAudioLink", link.clone()).unwrap();
        assert_eq!(linked["revision"], base + 1);
        assert_eq!(linked.get("positions").is_some(), paged);
        assert_eq!(
            store.call("recordingAudioLink", link.clone()).unwrap(),
            linked
        );
        let mut altered = link.clone();
        altered["fit"] = json!(false);
        assert!(store.call("recordingAudioLink", altered).is_err());
        let mut repeat = request(base + 1, true);
        repeat["requestId"] = json!(token());
        for _ in 0..2 {
            assert_eq!(
                store.call("recordingAudioLink", repeat.clone()).unwrap(),
                linked
            );
        }

        let apply = json!({"id":"p","sessionId":SESSION,"version":5,"revision":base+1,
            "lineIds":["b"],"requestId":token()});
        let recorded = store.call("recordingApply", apply.clone()).unwrap();
        assert_eq!(recorded["revision"], base + 2);
        assert_eq!(
            recorded["scenes"][0]["blocks"][0]["meta"]["voice"],
            "recorded"
        );
        assert!(!recorded.to_string().contains("PRIVATE"));
        assert_eq!(
            store.call("recordingApply", apply.clone()).unwrap(),
            recorded
        );
        assert!(store.call("recordingAudioLink", link).is_err());
        if !paged {
            continue;
        }

        let undo = json!({"id":"p","revision":4,"fromRevision":3,"requestId":token(),"recordingSessionId":SESSION});
        let mut missing = undo.clone();
        missing["recordingSessionId"] = json!(token());
        assert!(store.call("restoreScriptRevision", missing).is_err());
        let restored = store.call("restoreScriptRevision", undo.clone()).unwrap();
        assert_eq!(restored["revision"], 5);
        assert_eq!(restored["scenes"], linked["scenes"]);
        assert_eq!(restored["positions"], json!([0]));
        assert_eq!(restored["ordinals"], linked["ordinals"]);
        assert_eq!(
            store.call("restoreScriptRevision", undo.clone()).unwrap(),
            restored
        );
        assert!(store.call("recordingApply", apply).is_err());

        let original = store
            .call(
                "restoreScriptRevision",
                json!({"id":"p","revision":5,"fromRevision":2,
            "requestId":token(),"recordingSessionId":SESSION}),
            )
            .unwrap();
        assert_eq!(
            original["scenes"][0]["blocks"][0]["timing"],
            json!({"gapMs":175,"durationMs":940})
        );
        assert_eq!(original["assets"], json!([]));
        assert!(store.call("restoreScriptRevision", undo).is_err());
        let redo = store
            .call(
                "restoreScriptRevision",
                json!({"id":"p","revision":6,"fromRevision":4,
            "requestId":token(),"recordingSessionId":SESSION}),
            )
            .unwrap();
        assert_eq!(redo["scenes"], recorded["scenes"]);
        assert_eq!(redo["assets"], recorded["assets"]);
        let full = store
            .call("compactScript", json!({"id":"p","revision":7}))
            .unwrap();
        let block = &full["scenes"][0]["blocks"][0];
        assert_eq!(block["timing"]["durationMs"], 250);
        assert_eq!(block["meta"]["translations"]["fr"]["status"], "final");
        assert_eq!(full["assets"], recorded["assets"]);
    }
}
