use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Error, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::io::Cursor;

fn asset(db: &mut Store, id: &str, bytes: &[u8]) -> Value {
    let mut asset = db
        .call(
            "putAsset",
            json!({"mime":"text/plain","base64":STANDARD.encode(bytes)}),
        )
        .unwrap();
    asset["id"] = json!(id);
    asset["name"] = json!(format!("{id}.txt"));
    asset["description"] = json!("Notes");
    asset
}

fn save(db: &mut Store, paged: bool, assets: &[Value], count: usize) {
    let mut scenes: Vec<_> = (0..count)
        .map(|i| {
            json!({"id":format!("s{i}"),"title":"Ferry","heading":"","synopsis":"","notes":"",
            "status":"draft","choices":[],"blocks":[{"id":format!("line{i}"),"kind":"action",
            "speaker":"","text":"Arrival at Zoë’s pier."}]})
        })
        .collect();
    if let Some(first) = assets.first() {
        scenes[0]["assetIds"] = json!([first["id"]]);
    }
    let project = json!({"id":"harbor","revision":0,"updatedAt":0,"title":"Night crossing",
        "characters":[],"assets":assets,"scenes":scenes});
    db.call(
        if paged { "createPagedScript" } else { "save" },
        json!({"project":project}),
    )
    .unwrap();
}

fn summary() -> Value {
    json!({"id":"harbor","revision":1,"summary":true})
}

fn page(offset: usize) -> Value {
    json!({"id":"harbor","revision":1,"includeMedia":true,"offset":offset})
}

fn dubbed_project(db: &mut Store) -> Value {
    let mut upload = |id: &str, mime: &str, base64: String| {
        let mut file = db
            .call("putAsset", json!({"mime":mime,"base64":base64}))
            .unwrap();
        file["id"] = json!(id);
        file["name"] = json!(id);
        file["description"] = json!("");
        file
    };
    let wav = |sample| {
        // 100 ms of 8-bit mono PCM at 8 kHz.
        let mut bytes = b"RIFFD\x03\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x40\x1f\0\0\x01\0\x08\0data\x20\x03\0\0".to_vec();
        bytes.resize(844, sample);
        STANDARD.encode(bytes)
    };
    let shared = upload("shared", "audio/wav", wav(128));
    let other = upload("other", "audio/wav", wav(129));
    let picture = upload("picture", "image/png",
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=".into());
    json!({"id":"harbor","revision":0,"updatedAt":0,"title":"Night crossing",
    "characters":[{"id":"ren","name":"Ren","color":"#999999","description":""}],
    "assets":[shared,other,picture],
    "scenes":[{"id":"pier","title":"Ferry","heading":"","synopsis":"","notes":"",
        "status":"draft","choices":[],"blocks":[{"id":"line","kind":"dialogue","speaker":"ren",
        "text":"Here.","timing":{"durationMs":120,"gapMs":25,"offsetMs":5,"audioId":"shared"},
        "meta":{"voice":"recorded",
            "translations":{"fr":{"status":"final","text":"Ici."},"de":{"status":"final","text":"Hier."}},
            "voiceTracks":{"fr":{"voice":"recorded","audioId":"shared"},"de":{"voice":"recorded","audioId":"shared"}}}
    }]}]})
}

#[test]
fn replacing_a_wav_in_place_reopens_only_performances_using_that_file() {
    for mode in ["save", "expandScript", "mergeApply"] {
        let mut db = Store::open(":memory:").unwrap();
        let mut project = dubbed_project(&mut db);
        project["scenes"][0]["blocks"][0]["meta"]["voiceTracks"]["de"]["audioId"] = json!("other");
        let mut draft = db.call("save", json!({"project":project})).unwrap();
        draft["assets"][0]["name"] = json!("Renamed");
        draft = db.call("save", json!({"project":draft})).unwrap();
        assert_eq!(draft["scenes"], project["scenes"]);
        let mut latest = draft.clone();
        let new_hash = draft["assets"][1]["hash"].clone();
        assert_ne!(draft["assets"][0]["hash"], new_hash);
        draft["assets"][0]["hash"] = new_hash;
        let payload = match mode {
            "mergeApply" => {
                latest["title"] = json!("Morning crossing");
                db.call("save", json!({"project":latest})).unwrap();
                let request = json!({"project":draft,"latestRevision":3});
                let preview = db.call("mergePreview", request.clone()).unwrap();
                assert_eq!(preview["conflicts"], json!([]));
                assert_eq!(preview["notices"][0]["pickup"], true);
                request
            }
            "expandScript" => json!({"id":"harbor","revision":2,"project":draft}),
            _ => json!({"project":draft}),
        };
        db.call(mode, payload).unwrap();
        let mut bytes = Vec::new();
        let revision = if mode == "mergeApply" { 4 } else { 3 };
        db.export_paged_with_media("harbor", Some(revision), &mut bytes)
            .unwrap();
        let lines = std::str::from_utf8(&bytes).unwrap();
        let scene: Value = serde_json::from_str(lines.lines().next_back().unwrap()).unwrap();
        let meta = &scene["blocks"][0]["meta"];
        assert_eq!(meta["voice"], "pickup", "{mode}");
        assert_eq!(meta["voiceTracks"]["fr"]["voice"], "pickup", "{mode}");
        assert_eq!(meta["voiceTracks"]["de"]["voice"], "recorded", "{mode}");
    }
}

#[test]
fn localized_cue_links_are_independent_and_survive_a_bundled_transfer() {
    for paged in [false, true] {
        for detach in [false, true] {
            let mut db = Store::open(":memory:").unwrap();
            let project = dubbed_project(&mut db);
            let create = if paged { "createPagedScript" } else { "save" };
            for bad_id in ["picture", "missing"] {
                let mut bad = project.clone();
                bad["scenes"][0]["blocks"][0]["meta"]["voiceTracks"]["fr"]["audioId"] =
                    json!(bad_id);
                assert!(matches!(
                    db.call(create, json!({"project":bad})),
                    Err(Error::Invalid(_))
                ));
            }
            let saved = db.call(create, json!({"project":project})).unwrap();
            let source = json!({"kind":"cue","owner":"pier","id":"line"});
            let cue = |tag: &str| {
                let mut row = source.clone();
                row["locale"] = json!(tag);
                row
            };
            let target = (!detach).then_some("other");
            let selection = |tag: &str| json!({"picks":[{"row":cue(tag),"checked":true,"at":0}]});
            if paged {
                let preview = db
                    .call(
                        "scriptLinkPage",
                        json!({"id":"harbor","revision":1,
                    "assetId":"shared","replace":true,"target":target,"selection":selection("fr")}),
                    )
                    .unwrap();
                let rows = preview["rows"].as_array().unwrap();
                assert_eq!(rows.len(), 3);
                for reference in [&source, &cue("fr"), &cue("de")] {
                    let row = rows.iter().find(|row| row["ref"] == *reference).unwrap();
                    assert_eq!(row["selected"], reference["locale"] == "fr");
                }
                assert!(matches!(
                    db.call(
                        "removeScriptAsset",
                        json!({"id":"harbor","revision":1,
                    "assetId":"shared","expected":1})
                    ),
                    Err(Error::Conflict)
                ));
                let change = |tag: &str| {
                    json!({"id":"harbor","revision":1,"assetId":"shared",
                    "target":target,"detach":detach,"selection":selection(tag),"expected":1})
                };
                assert!(db.call("saveScriptLinks", change("it")).is_err());
                db.call("saveScriptLinks", change("fr")).unwrap();
            } else {
                let change = |tag: &str| {
                    json!({"project":saved,"source":"shared",
                    "target":target,"detach":detach,"links":[cue(tag)]})
                };
                assert!(db.call("assetLinks", change("it")).is_err());
                let draft = db.call("assetLinks", change("fr")).unwrap();
                db.call("save", json!({"project":draft})).unwrap();
            }

            let mut expected = project["scenes"][0].clone();
            let french = &mut expected["blocks"][0]["meta"]["voiceTracks"]["fr"];
            *french = json!({"voice":"pickup"});
            if let Some(id) = target {
                french["audioId"] = json!(id);
            }
            let mut bytes = Vec::new();
            db.export_paged_with_media("harbor", Some(2), &mut bytes)
                .unwrap();
            let lines = std::str::from_utf8(&bytes).unwrap();
            assert_eq!(lines.lines().count(), 5);
            let scene: Value = serde_json::from_str(lines.lines().next_back().unwrap()).unwrap();
            assert_eq!(scene, expected);
            let mut copy = Store::open(":memory:").unwrap();
            copy.import_paged(Cursor::new(&bytes)).unwrap();
            let mut restored = Vec::new();
            copy.export_paged_with_media("harbor", Some(1), &mut restored)
                .unwrap();
            assert!(restored == bytes);
        }
    }
}

#[test]
fn hosted_media_pages_match_native_and_keep_the_original_links_only_format() {
    for paged in [false, true] {
        let mut db = Store::open(":memory:").unwrap();
        let first = asset(&mut db, "reference", b"Arrival");
        let mut second_name = first.clone();
        second_name["id"] = json!("other");
        second_name["name"] = json!("Second title");
        let large = asset(&mut db, "research", &vec![b'a'; 1_600_000]);
        let outside = asset(&mut db, "unrelated", b"A different project");
        let catalog = [first, large, second_name];
        save(&mut db, paged, &catalog, 257);
        assert_eq!(
            db.workspace_call(None, "scriptTransfer", summary())
                .unwrap(),
            json!({"id":"harbor","revision":1,"assets":3,"files":2,"bytes":1_600_007})
        );
        let mut output = String::new();
        for (offset, next) in [(0, 1), (1, 2), (2, 258), (258, 259)] {
            let part = db
                .workspace_call(None, "scriptTransfer", page(offset))
                .unwrap();
            assert_eq!(part["id"], "harbor");
            assert_eq!(part["revision"], 1);
            assert_eq!(part["offset"], offset);
            assert_eq!(part["count"], 259);
            assert_eq!(part["next"], next);
            output.push_str(part["text"].as_str().unwrap());
        }
        let mut native = Vec::new();
        db.export_paged_with_media("harbor", Some(1), &mut native)
            .unwrap();
        assert!(native == output.as_bytes());
        assert!(!output.contains(outside["hash"].as_str().unwrap()));
        let mut lines = output
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap());
        let header = lines.next().unwrap();
        assert_eq!(header["format"], "plotema-script-media/1");
        assert_eq!(header["sceneCount"], 257);
        assert_eq!(header["project"]["assets"], json!(catalog));
        assert_eq!(header["project"]["revision"], 0);
        assert_eq!(header["project"]["updatedAt"], 0);
        let first_file = lines.next().unwrap();
        assert_eq!(
            first_file,
            json!({"mime":"text/plain","hash":catalog[0]["hash"],"base64":STANDARD.encode(b"Arrival")})
        );
        assert_eq!(lines.next().unwrap()["hash"], catalog[1]["hash"]);
        assert_eq!(lines.next().unwrap()["assetIds"], json!(["reference"]));
        assert_eq!(lines.next_back().unwrap()["id"], "s256");
        assert!(
            db.workspace_call(None, "scriptTransfer", page(259))
                .is_err()
        );

        let mut links = Vec::new();
        db.export_paged("harbor", Some(1), &mut links).unwrap();
        let mut legacy = String::new();
        for offset in [0, 256] {
            let part = db
                .workspace_call(
                    None,
                    "scriptTransfer",
                    json!({"id":"harbor","revision":1,"offset":offset}),
                )
                .unwrap();
            assert_eq!(part["count"], 257);
            legacy.push_str(part["text"].as_str().unwrap());
        }
        assert_eq!(links, legacy.as_bytes());
        assert!(legacy.contains("plotema-script/1"));
        assert!(!legacy.contains("base64"));

        let mut copy = Store::open(":memory:").unwrap();
        copy.import_paged(Cursor::new(native)).unwrap();
        let mut restored = Vec::new();
        copy.export_paged_with_media("harbor", Some(1), &mut restored)
            .unwrap();
        assert!(restored == output.as_bytes());
        assert!(matches!(
            copy.call("getAsset", json!({"hash":outside["hash"]})),
            Err(Error::MissingAsset)
        ));
    }
}

#[test]
fn media_format_is_explicit_even_with_an_empty_catalog() {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, true, &[], 1);
    let summary_result = db
        .workspace_call(None, "scriptTransfer", summary())
        .unwrap();
    assert_eq!(
        summary_result,
        json!({"id":"harbor","revision":1,"assets":0,"files":0,"bytes":0})
    );
    let part = db.workspace_call(None, "scriptTransfer", page(0)).unwrap();
    assert_eq!(part["count"], 1);
    assert_eq!(part["next"], 1);
    let text = part["text"].as_str().unwrap();
    assert!(text.contains("plotema-script-media/1"));
    assert_eq!(text.lines().count(), 2);
    for mut mixed in [page(0), json!({"id":"harbor","revision":1,"offset":1})] {
        mixed["summary"] = json!(true);
        assert!(matches!(
            db.workspace_call(None, "scriptTransfer", mixed),
            Err(Error::Invalid(_))
        ));
    }
}

#[test]
fn every_media_request_is_bound_to_the_active_revision_and_the_current_editor() {
    let mut db = Store::open(":memory:").unwrap();
    let files: Vec<_> = (0..257)
        .map(|n| {
            let name = format!("notes-{n}");
            asset(&mut db, &name, name.as_bytes())
        })
        .collect();
    save(&mut db, true, &files, 1);
    let users = [
        ("ada", Role::Admin),
        ("lee", Role::Editor),
        ("kim", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    db.enable_project_access().unwrap();
    let mut call = |index: usize, action: &str, payload: Value| {
        db.managed_call(&users[index], &users, action, payload)
    };
    let share = |version, access: &str| {
        json!({"id":"harbor","owner":"ada","version":version,
        "members":[{"username":"lee","access":access},{"username":"kim","access":"reviewer"}]})
    };
    call(0, "updateProjectAccess", share(0, "editor")).unwrap();
    assert_eq!(call(1, "scriptTransfer", summary()).unwrap()["files"], 257);
    assert_eq!(call(1, "scriptTransfer", page(0)).unwrap()["next"], 256);
    let tail = call(1, "scriptTransfer", page(256)).unwrap();
    assert_eq!(tail["next"], 257);
    let last: Value = serde_json::from_str(tail["text"].as_str().unwrap()).unwrap();
    assert_eq!(last["hash"], files[256]["hash"]);
    call(0, "updateProjectAccess", share(1, "reviewer")).unwrap();
    for req in [summary(), page(0), page(256), page(257)] {
        for user in [1, 2] {
            assert!(matches!(
                call(user, "scriptTransfer", req.clone()),
                Err(Error::Forbidden)
            ));
        }
    }
    call(
        0,
        "saveParagraph",
        json!({"id":"harbor","revision":1,"sceneId":"s0","position":0,
        "lineId":"line0","text":"The ship arrives."}),
    )
    .unwrap();
    for req in [summary(), page(0), page(256), page(257)] {
        assert!(matches!(
            call(0, "scriptTransfer", req),
            Err(Error::Conflict)
        ));
    }
}

#[test]
fn matching_media_length_does_not_authorize_corrupted_file_bytes() {
    let tmp = tempfile::tempdir().unwrap();
    let path = tmp.path().join("media.db");
    let mut db = Store::open(&path).unwrap();
    let file = asset(&mut db, "notes", b"Wait");
    save(&mut db, false, &[file], 1);
    let other = Connection::open(&path).unwrap();
    other
        .execute("UPDATE media SET data=?1", [b"Stop".as_slice()])
        .unwrap();
    assert!(matches!(
        db.workspace_call(None, "scriptTransfer", page(0)),
        Err(Error::CorruptMedia)
    ));
    assert!(matches!(
        db.export_paged_with_media("harbor", Some(1), Vec::new()),
        Err(Error::CorruptMedia)
    ));
    other.execute("DELETE FROM media", []).unwrap();
    assert!(
        db.workspace_call(None, "scriptTransfer", summary())
            .is_err()
    );
    assert!(db.workspace_call(None, "scriptTransfer", page(0)).is_err());
}
