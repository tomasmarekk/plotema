use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn film() -> Value {
    json!({
        "id":"film","title":"Private feature","revision":0,"updatedAt":0,
        "titlePage":{"authors":"Screenwriter","contact":"Agent"},
        "characters":[
            {"id":"pilot","name":"Loïs 景","description":"Private background","color":"#999999"},
            {"id":"agent","name":"Second pilot","description":"","color":"#777777"}
        ],
        "scenes":[
            {"id":"dock","title":"Boarding","heading":"INT. AIRLOCK","notes":"Casting lead",
             "synopsis":"Quiet","status":"final","blocks":[
                {"id":"start","kind":"dialogue","text":"Still here?","speaker":"agent"},
                {"id":"door","kind":"action","text":"A hatch opens.","speaker":""},
                {"id":"aside","kind":"parenthetical","text":"quietly","speaker":""},
                {"id":"one","kind":"dialogue","text":"Hello.","speaker":"pilot",
                 "timing":{"durationMs":2200},
                 "meta":{"direction":"Take 2","voice":"recorded","listener":"agent",
                         "translations":{"de":{"text":"Hallo.","status":"final"}}}},
                {"id":"two","kind":"dialogue","text":"We made it.","speaker":"pilot"},
                {"id":"cut","kind":"transition","text":"CUT TO:","speaker":""},
                {"id":"last","kind":"action","text":"Out of frame.","speaker":""}
             ],"choices":[{"id":"go","label":"Continue","target":"exit","condition":"pilot","effect":"!gone"}]},
            {"id":"exit","title":"Exit","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[{"id":"far","kind":"action","text":"Dawn.","speaker":""}],"choices":[]}
        ]
    })
}

fn open(project: Value) -> Store {
    let mut store = Store::open(":memory:").unwrap();
    store.call("save", json!({"project":project})).unwrap();
    store
}

fn request(format: &str, ids: &[&str]) -> Value {
    json!({"id":"film","revision":1,"sceneId":"dock","blockIds":ids,"format":format})
}

fn export(store: &mut Store, format: &str, ids: &[&str]) -> Value {
    store.call("passageExport", request(format, ids)).unwrap()
}

#[test]
fn exports_only_the_selection_and_pastes_it_as_script_paragraphs_in_both_formats() {
    let ids = ["door", "aside", "one", "two", "cut"];
    for (format, expected) in [
        (
            "fountain",
            "!A hatch opens.\n\n@Loïs 景\n(quietly)\nHello.\nWe made it.\n\n>CUT TO:\n",
        ),
        (
            "plain",
            "A hatch opens.\nLoïs 景: (quietly)\nLoïs 景: Hello.\nLoïs 景: We made it.\nCUT TO:\n",
        ),
    ] {
        let mut store = open(film());
        let before = store.call("get", json!({"id":"film"})).unwrap();
        let fragment = export(&mut store, format, &ids);
        assert_eq!(fragment, json!({"text":expected,"pasteable":true}));
        assert_eq!(store.call("get", json!({"id":"film"})).unwrap(), before);

        let mut insert = json!({
            "id":"film","revision":1,"position":"append","sceneId":"exit",
            "format":format,"text":fragment["text"]
        });
        let preview = store.call("pastePreview", insert.clone()).unwrap();
        assert_eq!(preview["mode"], "blocks");
        assert_eq!(preview["canApply"], true);
        assert_eq!(preview["issues"], json!([]));
        assert_eq!(preview["cast"][0]["selected"]["characterId"], "pilot");
        insert["mode"] = json!("blocks");
        insert["cast"] = json!([{"cue":0,"mode":"existing","characterId":"pilot"}]);
        let result = store.call("pasteApply", insert).unwrap();
        let lines = result["scenes"][1]["blocks"].as_array().unwrap();
        assert_eq!(lines.len(), 6);
        for (i, (kind, speaker, text)) in [
            ("action", "", "A hatch opens."),
            ("parenthetical", "pilot", "(quietly)"),
            ("dialogue", "pilot", "Hello."),
            ("dialogue", "pilot", "We made it."),
            ("transition", "", "CUT TO:"),
        ]
        .into_iter()
        .enumerate()
        {
            let b = &lines[i + 1];
            assert_eq!(b["kind"], kind);
            assert_eq!(b["speaker"], speaker);
            assert_eq!(b["text"], text);
            assert_ne!(b["id"], ids[i]);
            assert!(b.get("meta").is_none() && b.get("timing").is_none());
        }
    }
}

#[test]
fn open_scene_selection_starts_fresh_and_never_looks_past_the_end() {
    let mut project = film();
    let scene = &mut project["scenes"][0];
    scene["productionNumber"] = json!("003A");
    scene["omitted"] = json!(true);
    let mut store = open(project);
    assert_eq!(
        export(&mut store, "fountain", &["two"]),
        json!({"text":"@Loïs 景\nWe made it.\n","pasteable":true})
    );
    assert_eq!(
        export(&mut store, "fountain", &["aside"]),
        json!({"text":"@\n(quietly)\n","pasteable":true})
    );
    assert_eq!(
        export(&mut store, "plain", &["aside"]),
        json!({"text":"(quietly)\n","pasteable":true})
    );
    let saved = store.call("get", json!({"id":"film"})).unwrap();
    let full = store
        .call("export", json!({"project":saved,"format":"fountain"}))
        .unwrap();
    assert!(full.as_str().unwrap().contains("OMITTED #003A#"));
    assert!(!full.as_str().unwrap().contains("We made it."));
}

#[test]
fn forced_actions_breaks_and_unassigned_dialogue_survive_fountain_without_new_cast() {
    let mut project = film();
    let blocks = &mut project["scenes"][0]["blocks"];
    blocks[1]["text"] = json!("INT. AIRLOCK");
    blocks[3]["speaker"] = json!("");
    blocks[4]["pageBreakBefore"] = json!(true);
    let mut store = open(project);
    let ids = ["door", "aside", "one", "two"];
    assert_eq!(
        export(&mut store, "fountain", &ids),
        json!({
            "text":"!INT. AIRLOCK\n\n@\n(quietly)\nHello.\n\n===\n\n@Loïs 景\nWe made it.\n",
            "pasteable":true
        })
    );
    assert_eq!(export(&mut store, "plain", &ids)["pasteable"], false);
    let saved = store.call("get", json!({"id":"film"})).unwrap();
    let full = store
        .call("export", json!({"project":saved,"format":"fountain"}))
        .unwrap();
    assert!(full.as_str().unwrap().contains(
        "!INT. AIRLOCK\n\n@UNKNOWN\n(quietly)\nHello.\n\n===\n\n@Loïs 景\nWe made it.\n"
    ));
}

#[test]
fn paste_warning_detects_lossy_markup_multiline_speech_and_colliding_cues() {
    for words in [
        "[[An aside]]",
        "/* not a comment",
        "Hold on.\nLook!",
        "(Good.)",
        "===",
    ] {
        let mut project = film();
        project["scenes"][0]["blocks"][3]["text"] = json!(words);
        let mut store = open(project);
        let result = export(&mut store, "fountain", &["one"]);
        assert!(result["text"].as_str().unwrap().contains(words));
        assert_eq!(result["pasteable"], false, "{words}");
    }
    let mut project = film();
    project["characters"][1]["name"] = json!("Loïs 景");
    let mut store = open(project);
    let result = export(&mut store, "fountain", &["start", "door", "aside", "one"]);
    assert_eq!(result["pasteable"], false);
}

#[test]
fn selection_rejects_spoofing_and_stale_or_archived_heads() {
    let mut store = open(film());
    for ids in [
        &[][..],
        &["start", "one"],
        &["one", "one"],
        &["two", "one"],
        &["last", "far"],
        &["go"],
    ] {
        let err = store
            .call("passageExport", request("plain", ids))
            .unwrap_err();
        assert_eq!(err.code(), "invalid");
    }
    let command = request("fountain", &["door"]);
    for (key, value) in [
        ("format", "json"),
        ("sceneId", "exit"),
        ("text", "injected"),
    ] {
        let mut invalid = command.clone();
        invalid[key] = json!(value);
        assert_eq!(
            store.call("passageExport", invalid).unwrap_err().code(),
            "invalid"
        );
    }
    let mut current = store.call("get", json!({"id":"film"})).unwrap();
    current["scenes"][0]["blocks"][1]["text"] = json!("The hatch stays shut.");
    store.call("save", json!({"project":current})).unwrap();
    assert_eq!(
        store
            .call("passageExport", command.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    store
        .call("archive", json!({"id":"film","revision":2}))
        .unwrap();
    assert_eq!(
        store.call("passageExport", command).unwrap_err().code(),
        "not_found"
    );
}

#[test]
fn read_only_access_never_grants_passage_export() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, writer, reader] = &users;
    let mut store = open(film());
    let command = request("plain", &["one"]);
    assert_eq!(
        store
            .workspace_call(Some(reader), "passageExport", command.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    store
        .workspace_call(None, "passageExport", command.clone())
        .unwrap();
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &users, action, payload)
    };
    call(admin, "save", json!({"project":film()})).unwrap();
    let grant = |version, access| {
        json!({
            "id":"film","owner":"admin","version":version,
            "members":[{"username":"writer","access":access},{"username":"reader","access":"reviewer"}]
        })
    };
    call(admin, "updateProjectAccess", grant(1, "editor")).unwrap();
    call(writer, "passageExport", command.clone()).unwrap();
    call(admin, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for actor in [writer, reader] {
        assert_eq!(
            call(actor, "passageExport", command.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn bounds_cover_control_characters_paste_size_and_repeated_name_expansion() {
    let mut project = film();
    project["scenes"][0]["blocks"][3]["text"] = json!("before\0after");
    let mut store = open(project);
    assert_eq!(
        store
            .call("passageExport", request("plain", &["one"]))
            .unwrap_err()
            .code(),
        "invalid"
    );
    let mut project = film();
    project["scenes"][0]["blocks"][3]["text"] = json!("A".repeat(1024 * 1024));
    let mut store = open(project);
    assert_eq!(export(&mut store, "fountain", &["one"])["pasteable"], false);
    let mut project = film();
    project["characters"][0]["name"] = json!("X".repeat(1024));
    let ids = (0..8200).map(|i| format!("b{i}")).collect::<Vec<_>>();
    project["scenes"][0]["blocks"] = Value::Array(
        ids.iter()
            .map(|id| json!({"id":id,"kind":"dialogue","speaker":"pilot","text":"Hi"}))
            .collect(),
    );
    let mut store = open(project);
    let mut req = request("plain", &[]);
    req["blockIds"] = json!(ids);
    assert_eq!(
        store.call("passageExport", req).unwrap_err().code(),
        "invalid"
    );
}
