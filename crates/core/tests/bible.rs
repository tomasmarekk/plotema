use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::Store;
use rusqlite::Connection;
use serde_json::{Value, json};

const PIXEL: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const HASH: &str = "431ced6916a2a21a156e38701afe55bbd7f88969fbbfc56d7fe099d47f265460";

fn upload(store: &mut Store) -> Value {
    store
        .call("putAsset", json!({"mime":"image/png","base64":PIXEL}))
        .unwrap()
}

#[test]
fn upgrades_existing_workspace_without_changing_legacy_json_or_revision() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("pre-media.sqlite3");
    // Old snapshots used struct field order. The no-op save compares the exact bytes.
    let serialized = concat!(
        r#"{"id":"p","title":"First draft","revision":1,"updatedAt":15,"scenes":["#,
        r#"{"id":"s","title":"Opening","heading":"","synopsis":"","notes":"","#,
        r#""status":"draft","blocks":[],"choices":[]}],"characters":["#,
        r##"{"id":"c","name":"Rain","description":"","color":"#000000"}]}"##
    );
    let legacy: Value = serde_json::from_str(serialized).unwrap();
    let old = Connection::open(&path).unwrap();
    old.execute_batch(
        "CREATE TABLE projects(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE revisions(id TEXT REFERENCES projects(id),revision INTEGER NOT NULL,
            title TEXT NOT NULL,updated_at INTEGER NOT NULL,document BLOB NOT NULL,PRIMARY KEY(id,revision));
         INSERT INTO projects VALUES('p',1,0);"
    ).unwrap();
    let bytes = miniz_oxide::deflate::compress_to_vec_zlib(serialized.as_bytes(), 3);
    old.execute(
        "INSERT INTO revisions VALUES('p',1,'First draft',15,?1)",
        [bytes],
    )
    .unwrap();
    drop(old);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), legacy);
    assert_eq!(
        store.call("save", json!({"project":legacy})).unwrap(),
        legacy
    );
    upload(&mut store);
    let mut enriched = project();
    enriched["revision"] = json!(1);
    assert_eq!(
        store.call("save", json!({"project":enriched})).unwrap()["revision"],
        2
    );
    assert_eq!(
        store.call("get", json!({"id":"p","revision":1})).unwrap(),
        legacy
    );
}

fn wav(size: usize) -> Vec<u8> {
    let mut data=b"RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x40\x1f\0\0\x01\0\x08\0data\0\0\0\0".to_vec();
    data[4..8].copy_from_slice(&((size - 8) as u32).to_le_bytes());
    data[40..44].copy_from_slice(&((size - 44) as u32).to_le_bytes());
    data.resize(size, 128);
    data
}

#[test]
fn optional_waveform_is_derived_from_the_stored_audio_only() {
    let mut store = Store::open(":memory:").unwrap();
    let mut data = wav(16044);
    data[28..32].copy_from_slice(&16000_u32.to_le_bytes());
    data[32..34].copy_from_slice(&2_u16.to_le_bytes());
    data[34..36].copy_from_slice(&16_u16.to_le_bytes());
    data[44..].fill(0);
    let content = json!({"mime":"audio/wav","base64":STANDARD.encode(data)});
    let hash = store.call("putAsset", content.clone()).unwrap()["hash"].clone();
    assert_eq!(
        store.call("getAsset", json!({"hash":hash})).unwrap(),
        content
    );
    let read = store
        .call("getAsset", json!({"hash":hash,"waveform":true}))
        .unwrap();
    let wave = &read["waveform"];
    assert_eq!(wave["durationMs"], 1000);
    assert_eq!(wave["sampleRate"], 8000);
    assert_eq!(wave["channels"], 1);
    let peaks = wave["peaks"].as_array().unwrap();
    assert_eq!(peaks.len(), 256);
    assert!(peaks.iter().all(|n| n == 0));
    let hash = upload(&mut store)["hash"].clone();
    assert!(
        store
            .call("getAsset", json!({"hash":hash,"waveform":true}))
            .unwrap()
            .get("waveform")
            .is_none()
    );
    let unsupported = json!({"mime":"audio/wav","base64":STANDARD.encode(b"RIFF\0\0\0\0WAVE")});
    let hash = store.call("putAsset", unsupported.clone()).unwrap()["hash"].clone();
    assert_eq!(
        store
            .call("getAsset", json!({"hash":hash,"waveform":true}))
            .unwrap(),
        unsupported
    );
}

#[test]
fn limits_binary_bytes_before_base64_expansion() {
    const LIMIT: usize = 6 * 1024 * 1024;
    let mut store = Store::open(":memory:").unwrap();
    let base64 = STANDARD.encode(wav(LIMIT));
    let asset = store
        .call("putAsset", json!({"mime":"audio/wav","base64":base64}))
        .unwrap();
    assert_eq!(asset["bytes"], LIMIT);
    let fetched = store
        .call("getAsset", json!({"hash":asset["hash"]}))
        .unwrap();
    assert_eq!(fetched["base64"], base64);
    let too_large = STANDARD.encode(wav(LIMIT + 1));
    assert_eq!(
        store
            .call("putAsset", json!({"mime":"audio/wav","base64":too_large}))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

fn ogg_header(codec: &[u8]) -> Vec<u8> {
    let mut data = b"OggS\0\x02".to_vec();
    data.resize(26, 0);
    data.extend([1, codec.len() as u8]);
    data.extend(codec);
    data
}

#[test]
fn supported_signatures_round_trip_and_are_not_interchangeable() {
    // Header fixtures exercise type identification only. Playback is a webview concern.
    let mut store = Store::open(":memory:").unwrap();
    for (mime, bytes) in [
        ("image/png", STANDARD.decode(PIXEL).unwrap()),
        ("image/jpeg", b"\xff\xd8\xff\xe0\0\x10JFIF".to_vec()),
        ("image/webp", b"RIFF\x0c\0\0\0WEBPVP8L\0\0\0\0".to_vec()),
        ("audio/mpeg", b"\xff\xfb\x90\x64".to_vec()),
        (
            "audio/mpeg",
            b"ID3\x04\0\0\0\0\0\0\xff\xfb\x90\x64".to_vec(),
        ),
        ("audio/ogg", ogg_header(b"OpusHead")),
        ("audio/ogg", ogg_header(b"\x01vorbis")),
        ("audio/wav", wav(128)),
    ] {
        let payload = json!({"mime":mime,"base64":STANDARD.encode(&bytes)});
        let stored = store.call("putAsset", payload.clone()).unwrap();
        assert_eq!(stored["bytes"], bytes.len());
        assert_eq!(
            store
                .call("getAsset", json!({"hash":stored["hash"]}))
                .unwrap(),
            payload
        );
        let wrong = if mime == "image/jpeg" {
            "image/png"
        } else {
            "image/jpeg"
        };
        assert_eq!(
            store
                .call("putAsset", json!({"mime":wrong,"base64":payload["base64"]}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
}

#[test]
fn rejects_forged_and_unsupported_media_and_malformed_lookup_keys() {
    let mut store = Store::open(":memory:").unwrap();
    for (mime, encoded) in [
        ("image/png", "".to_owned()),
        ("image/png", "!!".to_owned()),
        ("image/png", format!("data:image/png;base64,{PIXEL}")),
        ("image/svg+xml", STANDARD.encode(b"<svg></svg>")),
        ("image/png", STANDARD.encode(b"\x89PNG\r\n\x1a\n")),
        ("image/png", STANDARD.encode(b"<h1>not an image</h1>")),
        ("image/webp", STANDARD.encode(b"RIFF\0\0\0\0WEBPxxxx")),
        ("audio/ogg", STANDARD.encode(ogg_header(b"\x80theora"))),
        ("audio/ogg", STANDARD.encode(b"OggS\0")),
        ("audio/mpeg", STANDARD.encode(b"\xff\xff\xff\xff")),
        (
            "audio/mpeg",
            STANDARD.encode(b"ID3\x04\0\0\x7f\x7f\x7f\x7f"),
        ),
        ("audio/wav", STANDARD.encode(b"RIFF\0\0\0\0AVI ")),
    ] {
        assert_eq!(
            store
                .call("putAsset", json!({"mime":mime,"base64":encoded}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    for key in [
        "".into(),
        "missing".into(),
        "X".repeat(64),
        HASH.to_uppercase(),
    ] {
        assert_eq!(
            store
                .call("getAsset", json!({"hash":key}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    assert_eq!(
        store
            .call("getAsset", json!({"hash":HASH}))
            .unwrap_err()
            .code(),
        "not_found"
    );
}

fn project() -> Value {
    json!({
        "id":"p", "title":"From the tunnel", "revision":0, "updatedAt":0,
        "characters":[
            {"id":"a", "name":"Ivy", "color":"#999999", "description":"", "profile":{
                "role":"Lead","age":"Mid thirties","gender":"F","aliases":"Red","occupation":"Guide",
                "goals":"Get home","conflict":"A blocked road","arc":"Make peace","backstory":"Former pilot",
                "personality":"Wry","voice":"Deep","actor":"","pronunciation":"Eye-vee","notes":"Line 1\nLine 2",
                "portrait":"photo", "assetIds":["photo"],"fields":[{"name":"Height","value":"172 cm"},{"name":"","value":""}]
            }},
            {"id":"b", "name":"Rose", "color":"#aa99ee", "description":"", "profile":{}}
        ],
        "scenes":[{
            "id":"s", "title":"At the barricade", "heading":"", "synopsis":"", "notes":"", "status":"draft",
            "blocks":[], "choices":[], "storylineIds":["return"], "castIds":["a","b"],
            "locationId":"bridge", "assetIds":["photo"], "pin":{"x":0.25,"y":1}
        }],
        "storylines":[{"id":"return","title":"The return","color":"#0Abcde","summary":"Reach the city","status":"review",
            "beats":[{"id":"turn","title":"Road closed","description":"","sceneId":"s","status":"final"},
                      {"id":"next","title":"Unplaced beat","description":"","status":"draft"}]}],
        "locations":[{"id":"bridge","name":"South bridge","description":"Under repair","mapId":"photo","assetIds":[]}],
        "relationships":[{"id":"r","from":"a","to":"b","label":"Mentor","description":"Old friends"}],
        "assets":[{"id":"photo","name":"Bridge.png","mime":"image/png","bytes":68,"hash":HASH,"description":"A draft map"}]
    })
}

fn library() -> Value {
    let mut p = project();
    let assets = p["assets"].as_array_mut().unwrap();
    for (id, mime) in [
        ("final", "image/webp"),
        ("sky", "image/jpeg"),
        ("sound", "audio/wav"),
        ("voice", "audio/ogg"),
    ] {
        assets.push(json!({"id":id,"mime":mime,"name":id,"hash":format!("{:064x}", assets.len()),"bytes":128,"description":""}));
    }
    p["floors"] = json!([{"id":"tower","locationId":"bridge","name":"Roof","assetId":"photo"}]);
    p["world"] = json!({"templates":[{"id":"prop","name":"Prop","color":"#889977","fields":[]}],
        "entries":[{"id":"key","name":"Key","templateId":"prop","aliases":"","description":"",
            "tags":"","values":{},"assetIds":["final","photo"],"cover":"photo","links":[],"status":"draft"}]});
    p["worldTracks"] = json!([{"id":"stage","title":"Custody","entryId":"key","initial":"lost","notes":"",
        "states":[{"id":"lost","label":"Lost","assetId":"photo"},{"id":"found","label":"Found","assetId":"photo"}],"events":[]}]);
    p["scenes"][0]["assetIds"] = json!(["photo", "sky", "final"]);
    p["scenes"][0]["shots"] = json!([{"id":"open","title":"","framing":"","movement":"","lens":"","setup":"","minutes":0,
        "notes":"","castIds":[],"panels":[{"id":"a","action":"","durationMs":500,"imageId":"photo"}]}]);
    p["scenes"][0]["blocks"]=json!(["call","reply"].map(|id|
        json!({"id":id,"kind":"action","text":"The bell rings.","speaker":"","timing":{"audioId":"sound","gapMs":50,"offsetMs":317,"durationMs":1050}})));
    p
}

#[test]
fn relinking_scopes_each_use_preserves_order_and_keeps_all_original_files() {
    let mut store = Store::open(":memory:").unwrap();
    let p = library();
    let mut expected = p.clone();
    expected["characters"][0]["profile"]["portrait"] = json!("final");
    expected["characters"][0]["profile"]["assetIds"] = json!(["final"]);
    expected["locations"][0]["mapId"] = json!("final");
    expected["floors"][0]["assetId"] = json!("final");
    expected["scenes"][0]["assetIds"] = json!(["final", "sky"]);
    expected["scenes"][0]["shots"][0]["panels"][0]["imageId"] = json!("final");
    expected["world"]["entries"][0]["cover"] = json!("final");
    expected["world"]["entries"][0]["assetIds"] = json!(["final"]);
    expected["worldTracks"][0]["states"][1]["assetId"] = json!("final");
    let changed=store.call("assetLinks",json!({"project":p,"source":"photo","target":"final","links":[
        {"kind":"character","id":"a"},{"kind":"location","id":"bridge"},{"kind":"floor","id":"tower"},
        {"kind":"scene","id":"s"},{"kind":"panel","owner":"s","id":"a"},{"kind":"entry","id":"key"},
        {"kind":"state","owner":"stage","id":"found"}]})).unwrap();
    assert_eq!(changed, expected);
    expected["scenes"][0]["blocks"][1]["timing"]["audioId"] = json!("voice");
    assert_eq!(
        store
            .call(
                "assetLinks",
                json!({"project":changed,"source":"sound","target":"voice","links":[
        {"kind":"cue","id":"reply","owner":"s"}]})
            )
            .unwrap(),
        expected
    );
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn adding_to_many_galleries_keeps_existing_portraits_maps_and_orders() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = library();
    p["characters"][1]
        .as_object_mut()
        .unwrap()
        .remove("profile");
    let mut expected = p.clone();
    expected["characters"][1]["profile"] = json!({"assetIds":["sound"]});
    expected["characters"][0]["profile"]["assetIds"] = json!(["photo", "sound"]);
    expected["locations"][0]["assetIds"] = json!(["sound"]);
    expected["world"]["entries"][0]["assetIds"] = json!(["final", "photo", "sound"]);
    expected["scenes"][0]["assetIds"] = json!(["photo", "sky", "final", "sound"]);
    let request = json!({"project":p,"target":"sound","links":[
        {"kind":"character","id":"a"},{"kind":"character","id":"b"},{"kind":"scene","id":"s"},
        {"kind":"location","id":"bridge"},{"kind":"entry","id":"key"}]});
    assert_eq!(store.call("assetLinks", request.clone()).unwrap(), expected);
    let mut repeated = request;
    repeated["project"] = expected;
    assert!(store.call("assetLinks", repeated).is_err());
}

#[test]
fn invalid_stale_duplicate_and_wrong_owner_requests_fail_as_a_whole() {
    let mut store = Store::open(":memory:").unwrap();
    let p = library();
    let link = json!({"kind":"scene","id":"s"});
    for last in [
        link.clone(),
        json!({"kind":"character","id":"b"}),
        json!({"kind":"scene","id":"missing"}),
        json!({"kind":"panel","owner":"other","id":"a"}),
        json!({"kind":"entry","id":"key","owner":"s"}),
        json!({"kind":"cue","owner":"s","id":"reply"}),
        json!({"kind":"floor","id":"tower","extra":true}),
    ] {
        let request = json!({"project":p,"source":"photo","target":"final","links":[link,last]});
        assert_eq!(
            store.call("assetLinks", request).unwrap_err().code(),
            "invalid"
        );
    }
    for target in ["missing", "sound", "photo"] {
        assert!(
            store
                .call(
                    "assetLinks",
                    json!({"project":p,"source":"photo","target":target,"links":[link]})
                )
                .is_err()
        );
    }
    for links in [
        json!([]),
        json!([{"kind":"floor","id":"tower"}]),
        json!([{"kind":"panel","id":"a","owner":"s"}]),
    ] {
        assert!(
            store
                .call(
                    "assetLinks",
                    json!({"project":p,"target":"sky","links":links})
                )
                .is_err()
        );
    }
}

#[test]
fn relinking_is_an_editor_draft_operation_and_does_not_commit() {
    use plotema_core::{Account, Role};
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let accounts = [("owner", Role::Admin), ("guest", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [owner, guest] = &accounts;
    let mut p = project();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &accounts, action, payload)
    };
    call(
        owner,
        "putAsset",
        json!({"mime":"image/png","base64":PIXEL}),
    )
    .unwrap();
    p = call(owner, "save", json!({"project":p})).unwrap();
    let request = json!({"project":p,"target":"photo","links":[{"kind":"character","id":"b"}]});
    let grant = |version, access| json!({"version":version,"id":"p","owner":"owner","members":[{"username":"guest","access":access}]});
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    let result = call(guest, "assetLinks", request.clone()).unwrap();
    assert_eq!(
        result["characters"][1]["profile"]["assetIds"],
        json!(["photo"])
    );
    assert_eq!(call(owner, "get", json!({"id":"p"})).unwrap(), p);
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    assert_eq!(
        call(guest, "assetLinks", request).unwrap_err().code(),
        "forbidden"
    );
}

#[test]
fn media_deduplicates_between_connections_and_survives_reopen() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("db");
    let mut store = Store::open(&path).unwrap();
    let mut second = Store::open(&path).unwrap();
    let first = upload(&mut store);
    assert_eq!(first, json!({"mime":"image/png","hash":HASH,"bytes":68}));
    assert_eq!(first, upload(&mut second));
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
    drop((store, second));
    let db = Connection::open(&path).unwrap();
    let count: i64 = db
        .query_row("SELECT COUNT(*) FROM media", [], |r| r.get(0))
        .unwrap();
    assert_eq!(count, 1);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(
        store.call("getAsset", json!({"hash":HASH})).unwrap(),
        json!({"mime":"image/png","base64":PIXEL})
    );
    // Same size and a matching signature must not mask corrupt content.
    let mut changed = STANDARD.decode(PIXEL).unwrap();
    changed[32] ^= 1;
    db.execute("UPDATE media SET data=?1", [changed]).unwrap();
    assert_eq!(
        store
            .call("getAsset", json!({"hash":HASH}))
            .unwrap_err()
            .code(),
        "storage"
    );
}

#[test]
fn full_bible_survives_json_transfer_and_history_without_copying_media() {
    let mut source = Store::open(":memory:").unwrap();
    upload(&mut source);
    let first = source.call("save", json!({"project":project()})).unwrap();
    let mut expected = project();
    expected["revision"] = json!(1);
    expected["updatedAt"] = first["updatedAt"].clone();
    assert_eq!(first, expected);
    assert_eq!(
        source.call("save", json!({"project":first})).unwrap(),
        first
    );
    let text = source
        .call("export", json!({"project":first,"format":"json"}))
        .unwrap();
    assert!(!text.as_str().unwrap().contains(PIXEL));
    let mut target = Store::open(":memory:").unwrap();
    let mut imported = target
        .call("import", json!({"format":"json","text":text}))
        .unwrap();
    assert_ne!(imported["id"], first["id"]);
    let id = imported["id"].clone();
    expected = project();
    expected["id"] = id.clone();
    assert_eq!(imported, expected);
    assert_eq!(
        target
            .call("validate", json!({"project":imported}))
            .unwrap(),
        Value::Null
    );
    assert_eq!(
        target
            .call("save", json!({"project":imported}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    assert_eq!(target.call("list", json!({})).unwrap(), json!([]));
    let file = source.call("getAsset", json!({"hash":HASH})).unwrap();
    assert_eq!(target.call("putAsset", file).unwrap()["hash"], HASH);
    imported = target.call("save", json!({"project":imported})).unwrap();
    let mut edit = imported.clone();
    edit["assets"] = json!([]);
    edit["locations"][0]["mapId"] = json!("");
    edit["characters"][0]["profile"]["portrait"] = json!("");
    edit["characters"][0]["profile"]["assetIds"] = json!([]);
    edit["scenes"][0]["assetIds"] = json!([]);
    edit["scenes"][0]["locationId"] = json!("");
    edit["storylines"][0]["beats"][0]["sceneId"] = json!("");
    let second = target.call("save", json!({"project":edit})).unwrap();
    assert_eq!(second["revision"], 2);
    assert_eq!(target.call("get", json!({"id":id})).unwrap(), second);
    let restored = target
        .call("restore", json!({"id":id,"revision":2,"fromRevision":1}))
        .unwrap();
    imported["revision"] = json!(3);
    imported["updatedAt"] = restored["updatedAt"].clone();
    assert_eq!(restored, imported);
    assert_eq!(
        target.call("getAsset", json!({"hash":HASH})).unwrap()["base64"],
        PIXEL
    );
}

#[test]
fn stale_declarations_and_unresolved_references_cannot_advance_history() {
    let mut store = Store::open(":memory:").unwrap();
    upload(&mut store);
    let first = store.call("save", json!({"project":project()})).unwrap();
    for (path, replacement) in [
        ("/assets/0/hash", json!("0".repeat(64))),
        ("/assets/0/hash", json!(HASH.to_uppercase())),
        ("/assets/0/bytes", json!(69)),
        ("/assets/0/bytes", json!(6 * 1024 * 1024 + 1)),
        ("/assets/0/mime", json!("image/jpeg")),
        ("/assets/0/mime", json!("image/svg+xml")),
        ("/locations/0/mapId", json!("broken")),
        ("/locations/0/assetIds", json!(["absent"])),
        ("/characters/0/profile/portrait", json!("unknown")),
        ("/characters/0/profile/assetIds", json!(["unknown"])),
        ("/relationships/0/from", json!("nobody")),
        ("/relationships/0/to", json!("a")),
        ("/relationships/0/to", json!("")),
        ("/storylines/0/color", json!("red")),
        ("/storylines/0/beats/0/sceneId", json!("missing")),
        ("/storylines/0/beats/1/id", json!("turn")),
        ("/storylines/0/beats/0/status", json!("approved")),
        ("/scenes/0/storylineIds", json!(["other"])),
        ("/scenes/0/castIds", json!(["a", "a"])),
        ("/scenes/0/castIds", json!(["unknown"])),
        ("/scenes/0/locationId", json!("pier")),
        ("/scenes/0/assetIds", json!(["unknown"])),
        ("/scenes/0/pin/x", json!(-0.001)),
        ("/scenes/0/pin/y", json!(1.001)),
        ("/scenes/0/pin/y", json!("0.5")),
    ] {
        let mut broken = first.clone();
        *broken.pointer_mut(path).unwrap() = replacement;
        assert_eq!(
            store
                .call("save", json!({"project":broken}))
                .unwrap_err()
                .code(),
            "invalid",
            "{path}"
        );
    }
    for field in ["storylines", "assets", "relationships", "locations"] {
        let mut duplicate = first.clone();
        duplicate[field] = json!([first[field][0], first[field][0]]);
        assert_eq!(
            store
                .call("validate", json!({"project":duplicate}))
                .unwrap_err()
                .code(),
            "invalid",
            "{field}"
        );
    }
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), first);
    assert_eq!(
        store
            .call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn asset_ids_are_distinct_from_hashes_and_images_are_required_for_maps_and_portraits() {
    let mut store = Store::open(":memory:").unwrap();
    upload(&mut store);
    let mut p = project();
    let mut copy = p["assets"][0].clone();
    copy["id"] = json!("second");
    p["assets"].as_array_mut().unwrap().push(copy);
    p["locations"][0]["mapId"] = json!("second");
    p["scenes"][0]["pin"] = json!({"x":0,"y":1});
    let saved = store.call("save", json!({"project":p})).unwrap();
    assert_eq!(saved["assets"], p["assets"]);
    for path in ["/locations/0/mapId", "/characters/0/profile/portrait"] {
        let mut with_audio = p.clone();
        with_audio["assets"][1]["mime"] = json!("audio/ogg");
        with_audio["locations"][0]["mapId"] = json!("");
        *with_audio.pointer_mut(path).unwrap() = json!("second");
        assert_eq!(
            store
                .call("validate", json!({"project":with_audio}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
}

fn media_fixture(store: &mut Store) -> Value {
    let mut p = library();
    let picture = upload(store);
    let sound = store
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgQAAABXQVZF"}),
        )
        .unwrap();
    for asset in p["assets"].as_array_mut().unwrap() {
        let file = if matches!(asset["id"].as_str(), Some("sound" | "voice")) {
            &sound
        } else {
            &picture
        };
        for key in ["hash", "bytes", "mime"] {
            asset[key] = file[key].clone();
        }
    }
    p
}

#[test]
fn paged_media_matches_every_link_kind_in_the_full_workbench() {
    let mut store = Store::open(":memory:").unwrap();
    let p = media_fixture(&mut store);
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let mut rows = |asset: &str| {
        store
            .call(
                "scriptAssets",
                json!({"id":"p","revision":1,"assetId":asset}),
            )
            .unwrap()["rows"]
            .as_array()
            .unwrap()
            .clone()
    };
    let images = rows("photo");
    assert_eq!(
        images
            .iter()
            .map(|r| r["ref"]["kind"].as_str().unwrap())
            .collect::<Vec<_>>(),
        [
            "character",
            "location",
            "floor",
            "entry",
            "state",
            "state",
            "scene",
            "panel"
        ]
    );
    assert_eq!(images[0]["primary"], "cmPortrait");
    assert_eq!(images[1]["primary"], "arMap");
    assert_eq!(images[2]["label"], "South bridge · Roof");
    assert_eq!(images[2]["context"], "bridge");
    assert_eq!(images[3]["primary"], "arCover");
    assert_eq!(images[3]["detail"], "Prop");
    assert_eq!(images[4]["label"], "Custody · Lost");
    assert_eq!(
        images[5]["ref"],
        json!({"kind":"state","owner":"stage","id":"found"})
    );
    assert_eq!(
        images[7]["ref"],
        json!({"kind":"panel","owner":"s","id":"a"})
    );
    assert_eq!(rows("final").len(), 2);
    let audio = rows("sound");
    assert_eq!(audio.len(), 2);
    assert_eq!(
        audio[1]["ref"],
        json!({"kind":"cue","owner":"s","id":"reply"})
    );
    assert_eq!(audio[1]["offset"], 317);
    assert_eq!(audio[1]["duration"], 1050);
    assert!(rows("voice").is_empty());
}

#[test]
fn paged_links_match_full_drafts_and_resolve_filters_with_exceptions_across_revisions() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = media_fixture(&mut store);
    p["characters"][1]
        .as_object_mut()
        .unwrap()
        .remove("profile");
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let preview = json!({"id":"p","revision":1,"assetId":"photo","replace":true,"target":"final",
        "selection":{"groups":[{"checked":true,"filter":{}}],
        "picks":[{"row":{"kind":"state","owner":"stage","id":"lost"},"checked":false,"at":1}]}});
    let view = store.call("scriptLinkPage", preview.clone()).unwrap();
    assert_eq!(view["total"], 8);
    assert_eq!(view["selected"], 7);
    assert_eq!(view["merging"], 2);
    assert_eq!(view["plans"], true);
    let links: Vec<_> = view["rows"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|v| v["selected"] == true)
        .map(|v| v["ref"].clone())
        .collect();
    let first = store
        .call(
            "assetLinks",
            json!({"project":p,"source":"photo","target":"final","links":links}),
        )
        .unwrap();
    let mut save = json!({"id":"p","revision":1,"assetId":"photo","target":"final","selection":preview["selection"],"expected":7,"requestId":"b93ce87b-2d28-4a2d-b90b-71d716ab05d9"});
    for (field, v) in [
        ("expected", json!(6)),
        ("target", json!("voice")),
        ("target", json!("photo")),
        ("target", json!("missing")),
    ] {
        let mut bad = save.clone();
        bad[field] = v;
        assert!(store.call("saveScriptLinks", bad).is_err());
    }
    let committed = store.call("saveScriptLinks", save.clone()).unwrap();
    assert_eq!(committed["revision"], 2);
    assert_eq!(
        store.call("saveScriptLinks", save.clone()).unwrap(),
        committed
    );
    save["expected"] = json!(8);
    assert!(store.call("saveScriptLinks", save).is_err());
    assert!(store.call("scriptLinkPage", preview).is_err());
    let selected = json!({"groups":[{"checked":true,"filter":{"kind":"cue","query":"THE BELL"}},
        {"checked":false,"filter":{"query":"call"}}]});
    let queue = store
        .call(
            "scriptLinkPage",
            json!({"id":"p","revision":2,"assetId":"sound","replace":true,
        "selection":selected,"only":true}),
        )
        .unwrap();
    assert_eq!(queue["matches"], 1);
    assert_eq!(queue["rows"][0]["ref"]["id"], "reply");
    assert_eq!(queue["maxStart"], 317);
    assert_eq!(queue["maxEnd"], 1367);
    let mut audio = json!({"id":"p","revision":2,"assetId":"sound","target":"voice","selection":selected,"expected":1});
    let mut forged = audio.clone();
    forged["selection"] = json!({"picks":[{"row":{"kind":"cue","owner":"wrong","id":"reply"},"checked":true,"at":0}]});
    assert!(store.call("saveScriptLinks", forged).is_err());
    audio["requestId"] = json!("a97ec8b8-1304-4643-8205-dc8fcf0d47a4");
    assert_eq!(
        store.call("saveScriptLinks", audio.clone()).unwrap()["revision"],
        3
    );
    let second = store
        .call(
            "assetLinks",
            json!({"project":first,"source":"sound","target":"voice",
        "links":[{"kind":"cue","owner":"s","id":"reply"}]}),
        )
        .unwrap();

    let select_all = json!({"groups":[{"filter":{},"checked":true}]});
    let choices = store
        .call(
            "scriptLinkPage",
            json!({"id":"p","revision":3,"assetId":"sound","replace":false,
        "selection":select_all}),
        )
        .unwrap();
    assert_eq!(choices["selected"], 5);
    let links: Vec<_> = choices["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|v| v["ref"].clone())
        .collect();
    let mut expected = store
        .call(
            "assetLinks",
            json!({"project":second,"target":"sound","links":links}),
        )
        .unwrap();
    assert_eq!(
        store
            .call(
                "saveScriptLinks",
                json!({"id":"p","revision":3,"assetId":"sound","selection":select_all,
        "expected":5})
            )
            .unwrap()["revision"],
        4
    );
    assert!(store.call("saveScriptLinks", audio).is_err());
    let none = store
        .call(
            "scriptLinkPage",
            json!({"id":"p","revision":4,"assetId":"sound","replace":false}),
        )
        .unwrap();
    assert_eq!(none["total"], 0);
    let result = store
        .call("compactScript", json!({"id":"p","revision":4}))
        .unwrap();
    expected["revision"] = json!(5);
    expected["updatedAt"] = result["updatedAt"].clone();
    assert_eq!(result, expected);
}

#[test]
fn remove_a_paged_file_detaches_every_use_but_preserves_cue_timing_aliases_and_prior_versions() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = media_fixture(&mut store);
    p["scenes"][0]["blocks"][0]["timing"] = json!({"audioId":"sound","offsetMs":25});
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let mut before = Vec::new();
    store.export_paged("p", Some(1), &mut before).unwrap();
    let mut remove = json!({"id":"p","revision":1,"assetId":"photo","expected":7,"requestId":"c39123e4-e7f0-425e-b799-4aa3aec8fabc"});
    assert!(store.call("removeScriptAsset", remove.clone()).is_err());
    remove["expected"] = json!(8);
    let response = store.call("removeScriptAsset", remove.clone()).unwrap();
    assert_eq!(response["revision"], 2);
    assert_eq!(
        store.call("removeScriptAsset", remove.clone()).unwrap(),
        response
    );
    assert!(
        store
            .call(
                "scriptAsset",
                json!({"id":"p","revision":2,"assetId":"photo"})
            )
            .is_err()
    );
    let sound = json!({"id":"p","revision":2,"assetId":"sound","expected":2});
    assert_eq!(
        store.call("removeScriptAsset", sound).unwrap()["revision"],
        3
    );
    assert!(store.call("removeScriptAsset", remove).is_err());
    let unused = json!({"id":"p","revision":3,"assetId":"voice","expected":0});
    assert_eq!(
        store.call("removeScriptAsset", unused).unwrap()["revision"],
        4
    );
    let restore = json!({"id":"p","revision":4,"fromRevision":1});
    assert_eq!(
        store.call("restoreScriptRevision", restore).unwrap()["revision"],
        5
    );
    let mut history = Vec::new();
    store.export_paged("p", Some(5), &mut history).unwrap();
    assert_eq!(history, before);
    let redo = json!({"id":"p","revision":5,"fromRevision":4});
    assert_eq!(
        store.call("restoreScriptRevision", redo).unwrap()["revision"],
        6
    );
    let actual = store
        .call("compactScript", json!({"id":"p","revision":6}))
        .unwrap();
    let mut expected = p;
    expected["revision"] = json!(7);
    expected["updatedAt"] = actual["updatedAt"].clone();
    expected["assets"]
        .as_array_mut()
        .unwrap()
        .retain(|v| v["id"] == "final" || v["id"] == "sky");
    for pointer in [
        "/characters/0/profile/portrait",
        "/locations/0/mapId",
        "/floors/0/assetId",
        "/world/entries/0/cover",
        "/worldTracks/0/states/0/assetId",
        "/worldTracks/0/states/1/assetId",
        "/scenes/0/shots/0/panels/0/imageId",
        "/scenes/0/blocks/0/timing",
    ] {
        let (parent, field) = pointer.rsplit_once('/').unwrap();
        assert!(
            expected
                .pointer_mut(parent)
                .unwrap()
                .as_object_mut()
                .unwrap()
                .remove(field)
                .is_some()
        );
    }
    expected["characters"][0]["profile"]["assetIds"] = json!([]);
    expected["world"]["entries"][0]["assetIds"] = json!(["final"]);
    expected["scenes"][0]["assetIds"] = json!(["sky", "final"]);
    expected["scenes"][0]["blocks"][1]["timing"] = json!({"durationMs":1050,"gapMs":50});
    assert_eq!(actual, expected);
    assert_eq!(
        store.call("getAsset", json!({"hash":HASH})).unwrap()["base64"],
        PIXEL
    );
}

#[test]
fn adding_paged_media_checks_the_entire_batch_and_reuses_the_committed_receipt() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut file = p["assets"][0].take();
    p.as_object_mut().unwrap().remove("assets");
    p["locations"][0].as_object_mut().unwrap().remove("mapId");
    p["scenes"][0].as_object_mut().unwrap().remove("assetIds");
    p["characters"][0]
        .as_object_mut()
        .unwrap()
        .remove("profile");
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let mut payload = json!({"id":"p","revision":1,"assets":[file],"requestId":"7373bddc-6e45-47ad-abf9-5e1cfc60194a"});
    assert!(store.call("addScriptAssets", payload.clone()).is_err());
    upload(&mut store);
    let mut alias = file.clone();
    alias["id"] = json!("second");
    payload["assets"] = json!([file, alias]);
    assert!(store.call("addScriptAssets", payload.clone()).is_err());
    file["id"] = json!("first");
    payload["assets"] = json!([file]);
    let response = store.call("addScriptAssets", payload.clone()).unwrap();
    assert_eq!(response["revision"], 2);
    assert_eq!(store.call("addScriptAssets", payload).unwrap(), response);
    let mut lookup = json!({"id":"p","revision":2,"hashes":[HASH,HASH,"0".repeat(64)]});
    let hits = store.call("scriptAssets", lookup.clone()).unwrap();
    assert_eq!(
        hits["rows"],
        json!([{"id":"first","hash":HASH,"position":0}])
    );
    assert_eq!(hits["total"], 1);
    lookup["revision"] = json!(1);
    assert!(store.call("scriptAssets", lookup.clone()).is_err());
    lookup["revision"] = json!(2);
    lookup["hashes"] = json!(vec![HASH; 257]);
    assert!(store.call("scriptAssets", lookup).is_err());
    let actual = store
        .call("compactScript", json!({"id":"p","revision":2}))
        .unwrap();
    assert_eq!(actual["assets"], json!([file]));
    assert_eq!(actual["scenes"], p["scenes"]);
}

#[test]
fn selective_detach_matches_the_full_draft_and_preserves_media_timing_and_other_uses() {
    let mut store = Store::open(":memory:").unwrap();
    let p = media_fixture(&mut store);
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let selected = json!([
        {"kind":"character","id":"a"},
        {"kind":"entry","id":"key"},
        {"kind":"state","owner":"stage","id":"lost"},
        {"kind":"panel","owner":"s","id":"a"}
    ]);
    let change = json!({"project":p,"source":"photo","detach":true,"links":selected});
    let image = store.call("assetLinks", change.clone()).unwrap();
    assert_eq!(image["assets"], p["assets"]);
    assert!(image["characters"][0]["profile"]["portrait"].is_null());
    assert!(image["world"]["entries"][0]["cover"].is_null());
    assert_eq!(image["world"]["entries"][0]["assetIds"], json!(["final"]));
    assert!(image["worldTracks"][0]["states"][0]["assetId"].is_null());
    assert_eq!(image["worldTracks"][0]["states"][1]["assetId"], "photo");
    assert_eq!(image["floors"], p["floors"]);
    assert_eq!(image["scenes"][0]["assetIds"], p["scenes"][0]["assetIds"]);
    assert!(image["scenes"][0]["shots"][0]["panels"][0]["imageId"].is_null());
    let picks: Vec<_> = selected
        .as_array()
        .unwrap()
        .iter()
        .map(|row| json!({"row":row,"checked":true,"at":0}))
        .collect();
    let save = json!({"id":"p","revision":1,"assetId":"photo","detach":true,
        "selection":{"picks":picks},"expected":4,"requestId":"b93ce87b-2d28-4a2d-b90b-71d716ab05d9"});
    for (field, value) in [
        ("expected", json!(3)),
        ("target", json!("final")),
        ("selection", json!({})),
        ("upload", p["assets"][0].clone()),
    ] {
        let mut bad = save.clone();
        bad[field] = value;
        assert!(store.call("saveScriptLinks", bad).is_err());
    }
    let receipt = store.call("saveScriptLinks", save.clone()).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(
        store.call("saveScriptLinks", save.clone()).unwrap(),
        receipt
    );
    let mut replay = save;
    replay["detach"] = json!(false);
    assert!(store.call("saveScriptLinks", replay).is_err());
    let sound = json!({"id":"p","revision":2,"assetId":"sound","detach":true,
        "selection":{"groups":[{"checked":true,"filter":{"kind":"cue"}}],
            "picks":[{"row":{"kind":"cue","owner":"s","id":"call"},"checked":false,"at":1}]},
        "expected":1});
    assert_eq!(store.call("saveScriptLinks", sound).unwrap()["revision"], 3);
    let mut draft = store
        .call(
            "assetLinks",
            json!({"project":image,"source":"sound","detach":true,
        "links":[{"kind":"cue","owner":"s","id":"reply"}]}),
        )
        .unwrap();
    let lines = &draft["scenes"][0]["blocks"];
    assert_eq!(lines[0], p["scenes"][0]["blocks"][0]);
    assert_eq!(lines[1]["timing"], json!({"gapMs":50,"durationMs":1050}));
    assert_eq!(draft["assets"], p["assets"]);
    let applied = store
        .call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    draft["revision"] = json!(4);
    draft["updatedAt"] = applied["updatedAt"].clone();
    assert_eq!(applied, draft);
}

#[test]
fn detaching_requires_an_explicit_operation_and_distinct_existing_uses() {
    let mut store = Store::open(":memory:").unwrap();
    let change = json!({"project":library(),"source":"photo","detach":true,
        "links":[{"kind":"character","id":"a"}]});
    for (field, value) in [
        ("source", Value::Null),
        ("target", json!("final")),
        ("detach", json!(false)),
        ("links", json!([])),
        ("links", json!([{"kind":"cue","id":"call","owner":"s"}])),
        (
            "links",
            json!([{"kind":"scene","id":"s"},{"kind":"scene","id":"s"}]),
        ),
    ] {
        let mut bad = change.clone();
        bad[field] = value;
        assert!(store.call("assetLinks", bad).is_err());
    }
}

#[test]
fn profile_documents_are_retrievable_without_becoming_voice_or_image_candidates() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = media_fixture(&mut store);
    for (id, mime, bytes) in [
        ("bio", "text/plain", "\u{feff}Notes\r\n海".as_bytes()),
        (
            "brief",
            "application/pdf",
            b"%PDF-1.6\n1 0 obj\n<<>>\nendobj\n%%EOF\r\n".as_slice(),
        ),
    ] {
        let data = json!({"mime":mime,"base64":STANDARD.encode(bytes)});
        let mut item = store.call("putAsset", data.clone()).unwrap();
        assert_eq!(
            store
                .call("getAsset", json!({"hash":item["hash"]}))
                .unwrap(),
            data
        );
        item["name"] = json!(id);
        item["id"] = json!(id);
        item["description"] = json!("");
        p["assets"].as_array_mut().unwrap().push(item);
    }
    p["characters"][0]["profile"]["assetIds"] = json!(["photo", "bio"]);
    let mut bad = p.clone();
    bad["characters"][0]["profile"]["portrait"] = json!("bio");
    assert!(store.call("validate", json!({"project":bad})).is_err());
    let link = json!({"kind":"character","id":"a"});
    let request = |target: &str| json!({"project":p,"source":"bio","target":target,"links":[link]});
    let next = store.call("assetLinks", request("brief")).unwrap();
    assert_eq!(
        next["characters"][0]["profile"]["assetIds"],
        json!(["photo", "brief"])
    );
    store
        .call("createPagedScript", json!({"project":p}))
        .unwrap();
    let docs = store
        .call(
            "scriptAssets",
            json!({"id":"p","revision":1,"filter":"document"}),
        )
        .unwrap();
    assert_eq!(docs["matches"], 2);
    assert_eq!(docs["rows"][0]["usage"], 1);
    let compatible = store
        .call(
            "scriptAssets",
            json!({"id":"p","revision":1,"excludeId":"bio"}),
        )
        .unwrap();
    assert_eq!(compatible["matches"], 1);
    assert_eq!(compatible["rows"][0]["id"], "brief");
    for other in ["voice", "photo"] {
        assert!(store.call("assetLinks", request(other)).is_err());
        let preview = json!({"id":"p","revision":1,"assetId":"bio","replace":true,"target":other,"selection":{"groups":[{"checked":true,"filter":{}}]}});
        assert!(store.call("scriptLinkPage", preview).is_err());
    }
}

#[test]
fn document_uploads_reject_broken_envelopes_binary_text_and_wrong_types() {
    let mut store = Store::open(":memory:").unwrap();
    for (mime, bytes) in [
        ("application/pdf", b"bad\n%%EOF".as_slice()),
        ("application/pdf", b"%PDF-1.7\n%%EOF\nunrelated"),
        ("application/pdf", b"%PDF-\n%%EOF\n"),
        ("text/plain", b""),
        ("text/plain", b"\xff\xfe"),
        ("text/plain", b"a\0b"),
        ("text/plain", b"%PDF-1.4\n%%EOF"),
        ("text/html", b"<html></html>"),
    ] {
        assert_eq!(
            store
                .call(
                    "putAsset",
                    json!({"mime":mime,"base64":STANDARD.encode(bytes)})
                )
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
}
