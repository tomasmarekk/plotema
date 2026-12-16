use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const PREVIEW: &str = "dialoguePassPreview";
const APPLY: &str = "dialoguePassApply";
const PATTERNS: &str = "dialoguePatterns";

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Night",
        "characters":[
            {"id":"a","name":"Ari","color":"#fedcba","description":""},
            {"id":"b","name":"Bo","color":"#abcdef","description":""}
        ],
        "relationships":[{"id":"pair","from":"a","to":"b","label":"Partners","description":"At work"}],
        "elements":[{"id":"prop","name":"Sign","category":"Props","owner":"","notes":"","status":"active"}],
        "breakdown":[{"id":"tag","elementId":"prop","notes":"","quantity":1,
                      "anchor":{"sceneId":"s","blockId":"hello","start":8,"quote":"now"}}],
        "scenes":[
            {"id":"s","title":"Harbor","notes":"","heading":"","synopsis":"","status":"final",
             "blocks":[
                {"id":"cue","kind":"parenthetical","speaker":"a","text":"(quietly)"},
                {"id":"hello","kind":"dialogue","speaker":"a","text":"🎭 Stay now.",
                    "emphasis":[{"start":3,"end":7,"italic":true},{"start":8,"end":11,"bold":true}],
                    "meta":{"translations":{"pt-BR":{"text":"Fique","status":"final"},"fr":{"text":"Reste","status":"draft"}},
                    "voice":"recorded","assignee":"Writer","direction":"Warm","tags":"Opening","listener":"b"}},
                {"id":"next","kind":"dialogue","speaker":"b","text":"Wait","dualWith":"hello","meta":{"voice":"recorded"}},
                {"id":"chant","kind":"dialogue","speaker":"a","text":"Hey, hey HEY!"},
                {"id":"empty","kind":"dialogue","speaker":"a","text":" \t "},
                {"id":"none","kind":"dialogue","speaker":"","text":"Later"}
             ],
             "choices":[{"id":"go","label":"Stay","target":"end","condition":"","effect":""}]},
            {"id":"end","title":"End","notes":"","heading":"","synopsis":"","status":"final",
             "productionNumber":"01A","omitted":true,
             "blocks":[{"id":"bye","kind":"dialogue","speaker":"a","text":"Farewell",
                "meta":{"status":"draft","voice":"pending"}}],"choices":[]}
        ]
    })
}

fn saved() -> Store {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":project()}));
    db
}

fn head(db: &mut Store) -> Value {
    call(db, "get", json!({"id":"p"}))
}

fn pass(edits: Value) -> Value {
    json!({"id":"p","revision":1,"characterId":"a","edits":edits})
}

fn edit(line: &str, text: &str) -> Value {
    json!({"lineId":line,"text":text})
}

fn changes() -> Value {
    pass(json!([
        edit("bye", "  Take\tyour time.\r\nGoodbye. "),
        edit("hello", "🎭 Stay a little longer.")
    ]))
}

fn patterns() -> Value {
    json!({"id":"p","revision":1,"characterId":"a","compareId":"b","listenerId":"",
        "sceneIds":["s"],"mode":"phrase","width":2,"sort":"repeat","offset":0,"query":""})
}

#[test]
fn preview_and_atomic_apply_keep_delivery_metadata_and_mark_only_changed_lines() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut audio = call(
        &mut db,
        "putAsset",
        json!({
            "mime":"audio/wav","base64":STANDARD.encode(b"RIFF0000WAVE!")
        }),
    );
    audio["id"] = json!("wav");
    audio["name"] = json!("Guide");
    audio["description"] = json!("");
    p["assets"] = json!([audio]);
    p["scenes"][0]["blocks"][1]["timing"] = json!({"durationMs":900,"audioId":"wav","offsetMs":25});
    let before = call(&mut db, "save", json!({"project":p}));
    let preview = call(&mut db, PREVIEW, changes());
    assert_eq!(head(&mut db), before);
    let mut expected = before.clone();
    let line = &mut expected["scenes"][0]["blocks"][1];
    line["text"] = json!("🎭 Stay a little longer.");
    line["emphasis"][1]["end"] = json!(23);
    line["meta"]["voice"] = json!("pickup");
    line["meta"]["status"] = json!("review");
    line["meta"]["translations"]["pt-BR"]["status"] = json!("review");
    expected["scenes"][1]["blocks"][0]["text"] = json!("  Take\tyour time.\r\nGoodbye. ");
    assert_eq!(preview, expected);
    let updated = call(&mut db, APPLY, changes());
    expected["revision"] = json!(2);
    expected["updatedAt"] = updated["updatedAt"].clone();
    assert_eq!(updated, expected);
    assert_eq!(
        call(&mut db, "breakdownCheck", json!({"project":updated}))["rows"][0]["state"],
        "changed"
    );
    assert_eq!(
        call(&mut db, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    for (line, count) in [("hello", 2), ("bye", 2), ("chant", 1), ("next", 1)] {
        let history = call(
            &mut db,
            "lineHistory",
            json!({"id":"p","lineId":line,"revision":2}),
        );
        assert_eq!(history["entries"].as_array().unwrap().len(), count);
    }
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["revision"], 3);
    assert_eq!(restored["scenes"], before["scenes"]);
}

#[test]
fn any_invalid_selection_rejects_the_entire_pass() {
    let mut db = saved();
    let before = head(&mut db);
    let good = edit("hello", "New");
    for bad in [
        edit("hello", "Duplicate"),
        edit("missing", "Missing"),
        edit("", "Missing ID"),
        edit("cue", "Not dialogue"),
        edit("go", "A choice"),
        edit("next", "Wrong speaker"),
        edit("none", "Unassigned"),
        edit("empty", "Silent"),
        edit("bye", "Farewell"),
        edit("bye", "   \n"),
        edit("bye", "NUL\0"),
        json!(["bye", "Malformed"]),
        json!({"lineId":"bye","text":"Other","speaker":"a"}),
    ] {
        let req = pass(json!([good, bad]));
        for action in [PREVIEW, APPLY] {
            assert_eq!(db.call(action, req.clone()).unwrap_err().code(), "invalid");
        }
    }
    for edits in [json!([]), json!(null), json!({}), json!([null])] {
        assert_eq!(db.call(APPLY, pass(edits)).unwrap_err().code(), "invalid");
    }
    for (key, value) in [
        ("characterId", json!("")),
        ("characterId", json!("ghost")),
        ("project", project()),
        ("author", json!("Admin")),
    ] {
        let mut req = changes();
        req[key] = value;
        assert_eq!(db.call(APPLY, req).unwrap_err().code(), "invalid");
    }
    // An empty ID must not be a back door to change unassigned lines.
    let mut req = pass(json!([edit("none", "Assigned")]));
    req["characterId"] = json!("");
    assert_eq!(db.call(APPLY, req).unwrap_err().code(), "invalid");
    assert_eq!(head(&mut db), before);
}

#[test]
fn maximum_batch_is_inclusive_and_count_and_encoded_bytes_are_bounded() {
    let mut p = project();
    let mut edits = Vec::new();
    for index in 0..1001 {
        let id = format!("line-{index}");
        p["scenes"][0]["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({
                "id":id,"kind":"dialogue","speaker":"a","text":"Before"
            }));
        edits.push(edit(&id, "After"));
    }
    let mut db = Store::open(":memory:").unwrap();
    let before = call(&mut db, "save", json!({"project":p}));
    assert_eq!(
        db.call(APPLY, pass(json!(edits))).unwrap_err().code(),
        "invalid"
    );
    let limit = 8 * 1024 * 1024;
    let too_many = pass(json!([
        edit("hello", &"a".repeat(limit / 2)),
        edit("bye", &"b".repeat(limit / 2 + 1))
    ]));
    assert_eq!(db.call(APPLY, too_many).unwrap_err().code(), "invalid");
    // The string fits in isolation. Escaping quotes in stored JSON doubles it.
    let quoting = pass(json!([edit("hello", &"\"".repeat(limit / 2))]));
    assert_eq!(db.call(PREVIEW, quoting).unwrap_err().code(), "invalid");
    assert_eq!(head(&mut db), before);
    edits.pop();
    let updated = call(&mut db, APPLY, pass(json!(edits)));
    assert_eq!(updated["revision"], 2);
    let blocks = updated["scenes"][0]["blocks"].as_array().unwrap();
    assert_eq!(blocks.iter().filter(|b| b["text"] == "After").count(), 1000);
    assert_eq!(blocks.last().unwrap()["text"], "Before");
}

#[test]
fn patterns_use_the_requested_saved_scene_and_reject_mismatched_selectors() {
    let mut db = saved();
    let before = head(&mut db);
    let report = call(&mut db, PATTERNS, patterns());
    assert_eq!(report["main"]["lines"], 2);
    assert_eq!(report["other"]["lines"], 1);
    assert!(
        report["rows"]
            .as_array()
            .unwrap()
            .iter()
            .any(|row| row["phrase"] == "hey hey" && row["count"] == 2 && row["lines"] == 1)
    );
    for (key, value) in [
        ("characterId", json!("unknown")),
        ("listenerId", json!("unknown")),
        ("compareId", json!("unknown")),
        ("sceneIds", json!(["s", "s"])),
        ("sceneIds", json!(["missing"])),
        ("project", project()),
    ] {
        let mut req = patterns();
        req[key] = value;
        assert_eq!(db.call(PATTERNS, req).unwrap_err().code(), "invalid");
    }
    assert_eq!(head(&mut db), before);
}

#[test]
fn conflicts_across_connections_and_archival_reject_reads_and_writes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.sqlite3");
    let mut db = Store::open(&path).unwrap();
    let mut other = Store::open(&path).unwrap();
    let mut current = call(&mut db, "save", json!({"project":project()}));
    call(&mut db, PREVIEW, changes());
    current["scenes"][0]["blocks"][1]["text"] = json!("🎭 Stay over.");
    let other_head = call(&mut other, "save", json!({"project":current}));
    let requests = [
        (PREVIEW, changes()),
        (APPLY, changes()),
        (PATTERNS, patterns()),
    ];
    for (action, req) in &requests {
        assert_eq!(db.call(action, req.clone()).unwrap_err().code(), "conflict");
    }
    assert_eq!(head(&mut db), other_head);
    call(&mut other, "archive", json!({"id":"p","revision":2}));
    for (action, mut req) in requests {
        req["revision"] = json!(3);
        assert_eq!(db.call(action, req).unwrap_err().code(), "not_found");
    }
}

#[test]
fn editor_rights_and_attribution_are_checked_at_execution_time() {
    let mut db = saved();
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("limited", Role::Editor),
        ("outside", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let requests = [
        (ECHOES, echoes()),
        (PATTERNS, patterns()),
        (PREVIEW, changes()),
        (APPLY, changes()),
    ];
    for (action, req) in &requests {
        assert_eq!(
            db.workspace_call(Some(&users[4]), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    db.managed_call(&users[0],&users,"updateProjectAccess",json!({"id":"p","version":0,"owner":null,"members":[
        {"username":"writer","access":"editor"},{"username":"limited","access":"reviewer"},{"username":"reader","access":"reviewer"}
    ]})).unwrap();
    for (action, req) in requests {
        for user in &users[2..] {
            assert_eq!(
                db.managed_call(user, &users, action, req.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        db.managed_call(&users[1], &users, action, req).unwrap();
    }
    let history = db
        .managed_call(&users[1], &users, "history", json!({"id":"p"}))
        .unwrap();
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert_eq!(history[0]["author"]["username"], "writer");
    assert_eq!(history[0]["operation"], "save");
}

const ECHOES: &str = "dialogueEchoes";

fn echoes() -> Value {
    json!({"id":"p","revision":1,"characterId":"a","compareId":"","listenerId":"",
        "sceneIds":["s","end"],"includeOmitted":false,"width":2,"between":4,
        "category":"all","offset":0,"edits":[]})
}

fn echo_source() -> Value {
    let mut p = project();
    p["scenes"][0]["blocks"] = json!([
        {"id":"first","kind":"dialogue","speaker":"b","text":"STAY, café.","meta":{"listener":"a"}},
        {"id":"next","kind":"dialogue","speaker":"a","text":"🎭 Stay cafe\u{301}. Stay café!","meta":{"listener":"a"}},
        {"id":"action","kind":"action","speaker":"","text":"Stay café."},
        {"id":"extra","kind":"dialogue","speaker":"","text":"Wait!"},
        {"id":"blank","kind":"dialogue","speaker":"b","text":" "},
        {"id":"last","kind":"dialogue","speaker":"a","text":"Please stay café."}
    ]);
    p["scenes"][0]["choices"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"return","target":"s","label":"Again","condition":"","effect":""}));
    p["scenes"][1]["blocks"][0]["text"] = json!("Stay café");
    p
}

fn echo_store() -> Store {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":echo_source()}));
    db
}

#[test]
fn proximity_counts_unfiltered_spoken_lines_and_keeps_exact_source_ranges() {
    let mut db = echo_store();
    let mut req = echoes();
    let a = call(&mut db, ECHOES, req.clone());
    assert_eq!(a["spoken"], 4);
    assert_eq!(a["same"], 1);
    assert_eq!(a["shared"], 2);
    assert_eq!(a["total"], 3);
    assert_eq!(
        a["pairs"][0],
        json!({"category":"shared","between":0,
        "earlier":{"lineId":"first","step":1,"range":[0,10]},
        "later":{"lineId":"next","step":1,"range":[3,13]}})
    );
    assert_eq!(a["pairs"][1]["between"], 1);
    assert_eq!(a["pairs"][1]["earlier"]["lineId"], "next");
    assert_eq!(a["pairs"][1]["later"]["lineId"], "last");
    assert_eq!(a["pairs"][2]["between"], 2);
    req["between"] = json!(0);
    assert_eq!(call(&mut db, ECHOES, req.clone())["total"], 1);
    req["listenerId"] = json!("a");
    req["between"] = json!(100);
    assert_eq!(call(&mut db, ECHOES, req.clone())["total"], 1);
    req["listenerId"] = json!("");
    req["width"] = json!(0);
    assert_eq!(call(&mut db, ECHOES, req.clone())["total"], 0);
    req["includeOmitted"] = json!(true);
    let report = call(&mut db, ECHOES, req.clone());
    assert_eq!(report["total"], 1);
    assert_eq!(report["pairs"][0]["later"]["lineId"], "bye");
    req["edits"] = json!([edit("bye", "A new greeting.")]);
    let before = head(&mut db);
    assert_eq!(call(&mut db, ECHOES, req)["total"], 0);
    assert_eq!(head(&mut db), before);
}

#[test]
fn revisits_keep_distinct_sources_and_test_version_changes_are_detected() {
    let mut db = echo_store();
    let case = call(
        &mut db,
        "storyTestSave",
        json!({"id":"p","revision":1,"notes":"","name":"Loop",
            "route":{"start":"s","initial":[],"initialValues":{},"path":["return","go"]}}),
    );
    let mut req = echoes();
    req["test"] = json!({"testId":case["testId"],"version":case["version"]});
    req["category"] = json!("revisit");
    let a = call(&mut db, ECHOES, req.clone());
    assert_eq!(a["spoken"], 9);
    assert_eq!(a["total"], 2);
    assert_eq!(a["same"], 3);
    assert_eq!(a["pairs"][0]["earlier"]["step"], 1);
    assert_eq!(a["pairs"][0]["later"]["step"], 2);
    assert_eq!(a["pairs"][0]["between"], 3);
    assert_eq!(a["pairs"][1]["earlier"]["lineId"], "last");
    assert_eq!(a["pairs"][1]["later"]["lineId"], "last");
    req["edits"] = json!([edit("last", "Wait for me.")]);
    req["category"] = json!("same");
    let b = call(&mut db, ECHOES, req.clone());
    assert_eq!(b["same"], 0);
    assert_eq!(b["revisit"], 2);
    req["width"] = json!(5);
    assert_eq!(call(&mut db, ECHOES, req.clone())["revisit"], 0);
    req["test"]["version"] = json!(2);
    assert_eq!(db.call(ECHOES, req).unwrap_err().code(), "conflict");
}

#[test]
fn long_runs_have_one_nearest_match_per_category_and_stable_pages() {
    let mut p = echo_source();
    p["scenes"][0]["blocks"]=json!((0..95).map(|i| json!({
        "kind":"dialogue","speaker":"a","id":format!("cue{i}"),"text":"This is the final call. This is the final call."
    })).collect::<Vec<_>>());
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":p}));
    let mut req = echoes();
    for offset in [0, 30, 60, 90] {
        req["offset"] = json!(offset);
        let r = call(&mut db, ECHOES, req.clone());
        assert_eq!(r["total"], 94);
        assert_eq!(r["pairs"].as_array().unwrap().len(), (94 - offset).min(30));
        assert_eq!(r["pairs"][0]["earlier"]["lineId"], format!("cue{offset}"));
        assert_eq!(
            r["pairs"][0]["later"]["lineId"],
            format!("cue{}", offset + 1)
        );
    }
}

#[test]
fn reject_untrusted_routes_bad_limits_and_edits_to_a_comparison_role() {
    let mut db = echo_store();
    let before = head(&mut db);
    for (key, value) in [
        ("width", json!(6)),
        ("offset", json!(2)),
        ("between", json!(101)),
        ("sceneIds", json!(["s", "s"])),
        ("sceneIds", json!(["bad"])),
        ("visits", json!(["s", "s"])),
        ("category", json!("oops")),
        ("listenerId", json!("nobody")),
        ("compareId", json!("a")),
        ("characterId", json!("unknown")),
        ("test", Value::Null),
        ("edits", json!([edit("first", "Different")])),
        (
            "edits",
            json!([edit("last", "Changed"), edit("last", "Again")]),
        ),
        ("edits", json!([edit("last", " ")])),
    ] {
        let mut req = echoes();
        req[key] = value;
        assert_eq!(db.call(ECHOES, req).unwrap_err().code(), "invalid", "{key}");
    }
    let mut req = echoes();
    req["revision"] = json!(2);
    assert_eq!(db.call(ECHOES, req).unwrap_err().code(), "conflict");
    assert_eq!(head(&mut db), before);
}

#[test]
fn hidden_scenes_still_separate_visible_lines_but_an_unplayed_branch_does_not() {
    let mut project = echo_source();
    let middle = json!({"id":"middle","title":"Station","notes":"","heading":"","synopsis":"","status":"draft",
        "blocks":[{"id":"aside","kind":"dialogue","speaker":"b","text":"This way."}],"choices":[]});
    project["scenes"].as_array_mut().unwrap().insert(1, middle);
    project["scenes"][2]["omitted"] = json!(false);
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":project}));
    let mut req = echoes();
    req["category"] = json!("same");
    req["between"] = json!(0);
    assert_eq!(call(&mut db, ECHOES, req.clone())["total"], 0);
    req["between"] = json!(1);
    let script = call(&mut db, ECHOES, req.clone());
    assert_eq!(script["total"], 2);
    assert_eq!(script["pairs"][1]["between"], 1);
    assert_eq!(script["pairs"][1]["later"]["step"], 3);
    let case = call(
        &mut db,
        "storyTestSave",
        json!({"id":"p","revision":1,"notes":"","name":"Skip the station",
        "route":{"start":"s","initial":[],"initialValues":{},"path":["go"]}}),
    );
    req["test"] = json!({"testId":case["testId"],"version":case["version"]});
    req["between"] = json!(0);
    let route = call(&mut db, ECHOES, req);
    assert_eq!(route["total"], 1);
    assert_eq!(route["pairs"][0]["earlier"]["lineId"], "last");
    assert_eq!(route["pairs"][0]["later"]["step"], 2);
}

#[test]
fn extend_the_first_match_through_repeated_words_without_crossing_an_unmatched_gap() {
    let mut p = echo_source();
    p["scenes"][0]["blocks"] = json!([
        {"id":"early","kind":"dialogue","speaker":"a","text":"🚂 The last train, train, train is gone."},
        {"id":"late","kind":"dialogue","speaker":"b","text":"THE LAST train train train was late. Train is gone."},
    ]);
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":p}));
    let report = call(&mut db, ECHOES, echoes());
    assert_eq!(report["total"], 1);
    assert_eq!(report["pairs"][0]["earlier"]["range"], json!([3, 31]));
    assert_eq!(report["pairs"][0]["later"]["range"], json!([0, 26]));
}
