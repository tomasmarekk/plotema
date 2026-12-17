use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn scene(id: &str, blocks: &[&str], choices: &[(&str, &str)]) -> Value {
    let blocks: Vec<_> = blocks
        .iter()
        .map(|b| json!({"id":b, "kind":"action", "speaker":"", "text":b}))
        .collect();
    let choices:Vec<_> = choices.iter().map(|(choice,target)| json!({"id":choice, "label":choice, "condition":"", "effect":"", "target":target})).collect();
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"","status":"draft","blocks":blocks,"choices":choices})
}

fn actor(id: &str) -> Value {
    json!({"id":id,"name":id,"color":"#224466","description":""})
}

fn sample() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Night shift",
        "characters":[actor("a"),actor("b"),actor("c")],
        "scenes":[
            scene("start",&["open"],&[("direct","exit"),("look","file")]),
            scene("file",&["read"],&[("out","exit")]),
            scene("exit",&["talk","end"],&[])
        ],
        "facts":[{"id":"lock","title":"Secret title","notes":"Secret notes","initial":[],"events":[
            {"id":"tell","kind":"tell","blockId":"talk","characterId":"a","recipientId":"b"},
            {"id":"check","kind":"knows","blockId":"talk","characterId":"b"},
            {"id":"surprise","kind":"unaware","blockId":"end","characterId":"b"},
            {"id":"learn","kind":"learn","blockId":"read","characterId":"a"}
        ]}]
    })
}

fn check(project: &Value, mode: &str) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call("knowledge", json!({"project":project,"mode":mode}))
        .unwrap()
}

fn path(report: &Value, index: &Value) -> Vec<String> {
    let mut ids = vec![];
    let mut index = index.as_u64().unwrap() as usize;
    while index != 0 {
        let step = &report["routes"][index];
        ids.push(step["choice"].as_str().unwrap().to_string());
        let parent = step["parent"].as_u64().unwrap() as usize;
        assert!(parent < index);
        index = parent;
    }
    ids.reverse();
    ids
}

fn invalid(action: &str, payload: Value) {
    assert_eq!(
        Store::open(":memory:")
            .unwrap()
            .call(action, payload)
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn shortest_opposite_witnesses_are_playable_and_failed_tell_does_not_transfer() {
    let p = sample();
    let report = check(&p, "paths");
    let rows = report["results"].as_array().unwrap();
    assert_eq!(report["complete"], true);
    assert_eq!(rows.len(), 4);
    assert_eq!(rows[0]["issue"], "unknown");
    assert_eq!(rows[1]["issue"], "unknown");
    assert_eq!(rows[2]["issue"], "alreadyKnown");
    assert!(rows[3].get("issue").is_none());
    assert_eq!(path(&report, &rows[0]["failure"]), ["direct"]);
    assert_eq!(path(&report, &rows[0]["success"]), ["look", "out"]);
    assert_eq!(report["routes"].as_array().unwrap().len(), 4);
    let mut db = Store::open(":memory:").unwrap();
    for (event, row) in p["facts"][0]["events"].as_array().unwrap().iter().zip(rows) {
        for (outcome, passed) in [("failure", false), ("success", true)] {
            if let Some(slot) = row.get(outcome) {
                let route = path(&report, slot);
                let played = db.call("play", json!({"project":p,"path":route})).unwrap();
                assert_eq!(played["sceneId"], row["sceneId"]);
                let snapshot = db
                    .call(
                        "knowledgeAt",
                        json!({"project":p,"mode":"paths","blockId":event["blockId"],"path":route}),
                    )
                    .unwrap();
                assert!(
                    snapshot["rows"][0]["events"]
                        .as_array()
                        .unwrap()
                        .contains(&json!({"eventId":event["id"],"passed":passed}))
                );
            }
        }
    }
    let at = db
        .call(
            "knowledgeAt",
            json!({"project":p,"mode":"paths","blockId":"talk","path":["direct"]}),
        )
        .unwrap();
    assert_eq!(
        at,
        json!({"rows":[{"factId":"lock","before":[],"after":[],"events":[{"eventId":"tell","passed":false},{"eventId":"check","passed":false}]}]})
    );
}

#[test]
fn outline_uses_paragraph_order_then_event_order_skips_omissions_and_preserves_drafts() {
    let mut p = sample();
    let mut db = Store::open(":memory:").unwrap();
    let report = check(&p, "outline");
    assert_eq!(report["routes"], json!([null]));
    assert_eq!(report["results"][0]["success"], 0);
    assert_eq!(report["results"][2]["failure"], 0);
    let snapshot = db
        .call(
            "knowledgeAt",
            json!({"project":p,"mode":"outline","blockId":"talk"}),
        )
        .unwrap();
    assert_eq!(snapshot["rows"][0]["before"], json!(["a"]));
    assert_eq!(snapshot["rows"][0]["after"], json!(["a", "b"]));
    p["facts"][0]["events"].as_array_mut().unwrap().swap(0, 1);
    let report = check(&p, "outline");
    assert_eq!(report["results"][0]["issue"], "unknown");
    assert_eq!(report["results"][1]["success"], 0);
    p["scenes"][1]["productionNumber"] = json!("2B");
    p["scenes"][1]["omitted"] = json!(true);
    let report = check(&p, "outline");
    assert_eq!(report["results"][1]["issue"], "unknown");
    assert_eq!(
        report["results"][3],
        json!({"factId":"lock","eventId":"learn","sceneId":"file","complete":true,"issue":"unplaced"})
    );
    let paths = check(&p, "paths");
    assert_eq!(path(&paths, &paths["results"][3]["success"]), ["look"]);
    invalid(
        "knowledgeAt",
        json!({"project":p,"mode":"outline","blockId":"read"}),
    );
    p["facts"][0]["events"][3]
        .as_object_mut()
        .unwrap()
        .remove("blockId");
    let report = check(&p, "paths");
    assert_eq!(report["results"][3]["sceneId"], "");
    assert_eq!(report["results"][3]["issue"], "unplaced");
    assert!(report["results"][1].get("success").is_none());
}

#[test]
fn loops_include_later_events_on_prior_visits_but_stop_at_the_selected_block() {
    let mut p = sample();
    p["scenes"] = json!([scene("loop", &["first", "later"], &[("again", "loop")])]);
    p["facts"][0]["initial"] = json!(["b"]);
    p["facts"][0]["events"] = json!([
        {"id":"greet","blockId":"first","kind":"knows","characterId":"a"},
        {"id":"alert","blockId":"first","kind":"tell","characterId":"a","recipientId":"b"},
        {"id":"learn","blockId":"later","kind":"learn","characterId":"a"},
        {"id":"forget","blockId":"later","kind":"forget","characterId":"b"}
    ]);
    let result = check(&p, "paths");
    assert_eq!(result["complete"], true);
    for i in [0, 1] {
        assert_eq!(result["results"][i]["failure"], 0);
        assert_eq!(path(&result, &result["results"][i]["success"]), ["again"]);
    }
    let mut db = Store::open(":memory:").unwrap();
    let input = |path: &[&str]| json!({"project":p,"mode":"paths","blockId":"first","path":path});
    let first = db.call("knowledgeAt", input(&[])).unwrap();
    assert_eq!(first["rows"][0]["before"], json!(["b"]));
    assert_eq!(first["rows"][0]["after"], json!(["b"]));
    for path in [vec!["again"], vec!["again"; 3]] {
        let row = db.call("knowledgeAt", input(&path)).unwrap();
        assert_eq!(row["rows"][0]["before"], json!(["a"]));
        assert_eq!(row["rows"][0]["after"], json!(["a", "b"]));
        assert_eq!(
            row["rows"][0]["events"],
            json!([{"eventId":"greet","passed":true},{"eventId":"alert","passed":true}])
        );
    }
}

#[test]
fn guards_default_entry_and_debug_override_semantics_match_playback() {
    let mut p = sample();
    p["facts"][0]["initial"] = json!(["c"]);
    p["variables"] = json!([{"id":"cash","name":"Cash","kind":"number","description":"","min":0,"max":5,"initial":0}]);
    p["scenes"][0]["choices"][1]["condition"] = json!("key");
    p["scenes"][0]["choices"][1]["logic"] =
        json!({"mode":"all","tests":[{"variable":"cash","op":"gt","value":2}],"effects":[]});
    p["scenes"].as_array_mut().unwrap().swap(0, 2);
    p["startSceneId"] = json!("start");
    let report = check(&p, "paths");
    assert_eq!(report["results"][3]["issue"], "unreachable");
    assert!(report["results"][0].get("success").is_none());
    let mut db = Store::open(":memory:").unwrap();
    for key in [false, true] {
        for cash in [1, 3, 7] {
            let mut request = json!({"project":p,"path":["look","out"],"initialValues":{"cash":cash},
                "initial":if key {vec!["key"]} else {vec![]}});
            let play = db.call("play", request.clone());
            request["mode"] = json!("paths");
            request["blockId"] = json!("talk");
            let knowledge = db.call("knowledgeAt", request);
            assert_eq!(play.is_ok(), knowledge.is_ok());
            if key && cash == 3 {
                assert_eq!(
                    knowledge.unwrap()["rows"][0]["after"],
                    json!(["a", "b", "c"])
                );
            } else {
                assert_eq!(knowledge.unwrap_err().code(), "invalid");
            }
        }
    }
    let row = db
        .call(
            "knowledgeAt",
            json!({"project":p,"mode":"paths","start":"file","blockId":"read"}),
        )
        .unwrap();
    assert_eq!(row["rows"][0]["before"], json!(["c"]));
    assert_eq!(row["rows"][0]["after"], json!(["a", "c"]));
    for input in [
        json!({"mode":"paths","blockId":"open","path":["direct"]}),
        json!({"mode":"paths","blockId":"talk","path":["out"]}),
        json!({"mode":"paths","blockId":"direct"}),
        json!({"mode":"paths","blockId":"open","start":"none"}),
        json!({"mode":"outline","blockId":"open","path":["direct"]}),
        json!({"mode":"outline","blockId":"open","factId":"none"}),
    ] {
        let mut input = input;
        input["project"] = p.clone();
        invalid("knowledgeAt", input);
    }
    invalid(
        "knowledge",
        json!({"mode":"paths","project":p,"factId":"absent"}),
    );
}

#[test]
fn old_projects_import_restore_and_public_deliveries() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    let facts = p.as_object_mut().unwrap().remove("facts").unwrap();
    assert_eq!(
        check(&p, "paths"),
        json!({"complete":true,"results":[],"routes":[null]})
    );
    let before = db.call("save", json!({"project":p})).unwrap();
    assert!(before.get("facts").is_none());
    let mut p = before;
    p["facts"] = facts;
    let saved = db.call("save", json!({"project":p})).unwrap();
    let text = db
        .call("export", json!({"project":saved,"format":"json"}))
        .unwrap();
    let back = db
        .call("import", json!({"text":text,"format":"json"}))
        .unwrap();
    assert_eq!(back["facts"], p["facts"]);
    for format in ["fdx", "fountain", "csv"] {
        let text = db
            .call("export", json!({"project":saved,"format":format}))
            .unwrap();
        assert!(!text.as_str().unwrap().contains("Secret"));
    }
    let package = db
        .call(
            "runtimeBuild",
            json!({"project":saved,"options":{
        "startSceneId":"","reachableOnly":false,"directions":true,"audio":true,
        "locales":[],"requireFinal":true,"allowFallback":true},"emit":true}),
        )
        .unwrap();
    let text = package["content"].as_str().unwrap();
    assert!(!text.contains("Secret") && !text.contains("facts"));
    let old = db
        .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
        .unwrap();
    assert!(old.get("facts").is_none());
    let restored = db
        .call("restore", json!({"id":"p","revision":3,"fromRevision":2}))
        .unwrap();
    assert_eq!(restored["facts"], p["facts"]);
}

#[test]
fn stable_targets_support_references_search_and_bookmarks() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":sample()})).unwrap();
    let pin =
        json!({"id":"first","kind":"fact","targetId":"lock","folderId":"","label":"","note":""});
    db.call(
        "bookmarkSave",
        json!({"id":"p","revision":1,"version":0,"folders":[],"items":[pin]}),
    )
    .unwrap();
    let mut query = json!({"id":"p","revision":1,"query":{"text":"Secret","areas":["knowledge"]}});
    let hits = db.call("projectSearch", query.clone()).unwrap();
    assert_eq!(hits["areas"]["knowledge"], 2);
    assert_eq!(hits["hits"][0]["kind"], "fact");
    assert_eq!(hits["hits"][0]["field"], "title");
    assert_eq!(hits["hits"][1]["field"], "notes");
    query["selection"] = json!({"all":true,"ordinals":[]});
    query["query"]["replacement"] = json!("Hidden");
    let edit = db.call("projectReplace", query).unwrap();
    assert_eq!(edit["fields"], 2);
    assert_eq!(edit["project"]["facts"][0]["notes"], "Hidden notes");
    let id = db
        .call(
            "projectSearch",
            json!({"id":"p","revision":1,"query":{"text":"lock","areas":["knowledge"]}}),
        )
        .unwrap();
    assert_eq!(id["hits"][0]["field"], "id");
    assert_eq!(id["hits"][0]["editable"], false);
    let links = |db: &mut Store, kind: &str, target: &str| {
        let data = db
            .call(
                "referenceRead",
                json!({"id":"p","kind":kind,"targetId":target}),
            )
            .unwrap();
        data["context"]["labels"]
            .as_array()
            .unwrap()
            .iter()
            .map(|label| {
                format!(
                    "{}:{}",
                    label["kind"].as_str().unwrap(),
                    label["targetId"].as_str().unwrap()
                )
            })
            .collect::<Vec<_>>()
    };
    let labels = links(&mut db, "fact", "lock");
    for id in [
        "character:a",
        "character:b",
        "block:talk",
        "block:read",
        "block:end",
    ] {
        assert!(labels.contains(&id.to_owned()), "{labels:?}");
    }
    for (kind, key) in [("block", "read"), ("scene", "file"), ("character", "b")] {
        assert!(links(&mut db, kind, key).contains(&"fact:lock".to_owned()));
    }
    let moved = p["scenes"][1]["blocks"].as_array_mut().unwrap().remove(0);
    p["scenes"][0]["blocks"].as_array_mut().unwrap().push(moved);
    p["facts"][0]["title"] = json!("Retitled");
    let p = db.call("save", json!({"project":p})).unwrap();
    assert_eq!(check(&p, "paths")["results"][3]["sceneId"], "start");
    assert!(!links(&mut db, "scene", "file").contains(&"fact:lock".to_owned()));
    assert!(links(&mut db, "scene", "start").contains(&"fact:lock".to_owned()));
    let data = db
        .call(
            "referenceRead",
            json!({"id":"p","kind":"fact","targetId":"lock","revision":1}),
        )
        .unwrap();
    assert_eq!(data["record"], sample()["facts"][0]);
    assert_eq!(
        db.call("bookmarkList", json!({"id":"p"})).unwrap()["items"],
        json!([pin])
    );
}

#[test]
fn access_requires_editor_on_an_active_project() {
    let mut db = Store::open(":memory:").unwrap();
    let directory = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [owner, writer, reader] = &directory;
    let requests = [
        ("knowledge", json!({"project":sample(),"mode":"paths"})),
        (
            "knowledgeAt",
            json!({"project":sample(),"mode":"paths","blockId":"open"}),
        ),
    ];
    for (action, body) in &requests {
        assert_eq!(
            db.workspace_call(Some(reader), action, body.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        db.managed_call(actor, &directory, action, payload)
    };
    for (action, body) in &requests {
        assert_eq!(
            call(writer, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    call(owner, "save", json!({"project":sample()})).unwrap();
    let grant = |version, access| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    for (action, body) in &requests {
        call(writer, action, body.clone()).unwrap();
    }
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, body) in &requests {
        assert_eq!(
            call(writer, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
        assert_eq!(
            call(reader, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    call(owner, "archive", json!({"id":"p","revision":1})).unwrap();
    for (action, body) in &requests {
        assert_eq!(
            call(owner, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
}

#[test]
fn malformed_knowledge_cannot_persist() {
    for (ptr, value) in [
        ("/id", json!("tell")),
        ("/title", json!("  ")),
        ("/title", json!("x".repeat(1025))),
        ("/notes", json!("é".repeat(32769))),
        ("/notes", json!("a\u{0}b")),
        ("/initial", json!(["a", "a"])),
        ("/initial", json!(["nobody"])),
        ("/events/0/characterId", json!("missing")),
        ("/events/0/recipientId", json!("")),
        ("/events/0/recipientId", json!("a")),
        ("/events/0/recipientId", json!("unknown")),
        ("/events/0/blockId", json!("direct")),
        ("/events/0/blockId", json!("void")),
        ("/events/0/id", json!("learn")),
        ("/events/0/kind", json!("read")),
        ("/events/0/kind", json!("learn")),
    ] {
        let mut p = sample();
        *p["facts"][0].pointer_mut(ptr).unwrap() = value;
        invalid("save", json!({"project":p}));
    }
    let mut p = sample();
    p["facts"][0]["events"][0]["blockId"] = json!("");
    p["facts"][0]["events"][3]["recipientId"] = json!("");
    p["facts"][0]["notes"] = json!("A\r\nB\tC");
    assert_eq!(check(&p, "outline")["results"][0]["issue"], "unplaced");
    p["facts"][0]["events"][0]
        .as_object_mut()
        .unwrap()
        .remove("recipientId");
    invalid("save", json!({"project":p}));
}

#[test]
fn independent_facts_keep_the_highest_bit_and_filter_by_identity() {
    let mut p = sample();
    let actors: Vec<_> = (0..129).map(|i| actor(&format!("p{i:03}"))).collect();
    p["characters"] = json!(actors);
    let holders: Vec<_> = (0..128).map(|i| format!("p{i:03}")).collect();
    p["facts"] = json!([
        {"id":"one","title":"Same","notes":"","initial":holders,"events":[
            {"id":"high","kind":"knows","characterId":"p127","blockId":"open"}]},
        {"id":"two","title":"Same","notes":"","initial":[],"events":[
            {"id":"low","kind":"knows","characterId":"p127","blockId":"open"}]}
    ]);
    let result = check(&p, "paths");
    assert_eq!(result["results"][0]["success"], 0);
    assert_eq!(result["results"][1]["failure"], 0);
    let mut db = Store::open(":memory:").unwrap();
    let one = db
        .call(
            "knowledgeAt",
            json!({"project":p,"mode":"paths","factId":"one","blockId":"open"}),
        )
        .unwrap();
    assert_eq!(one["rows"].as_array().unwrap().len(), 1);
    assert_eq!(one["rows"][0]["before"], json!(holders));
    let two = db
        .call(
            "knowledge",
            json!({"project":p,"mode":"paths","factId":"two"}),
        )
        .unwrap();
    assert_eq!(two["results"], json!([result["results"][1]]));
    p["facts"][0]["events"][0]["characterId"] = json!("p128");
    invalid("validate", json!({"project":p}));
}

fn merged(
    left: fn(&mut Value),
    right: fn(&mut Value),
    reverse: bool,
    pick: Option<bool>,
) -> (Value, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let mut local = db.call("save", json!({"project":sample()})).unwrap();
    let mut latest = local.clone();
    left(&mut local);
    right(&mut latest);
    if reverse {
        std::mem::swap(&mut local, &mut latest);
    }
    db.call("save", json!({"project":latest})).unwrap();
    let mut request = json!({"project":local,"latestRevision":2});
    let preview = db.call("mergePreview", request.clone()).unwrap();
    let conflicts = preview["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), usize::from(pick.is_some()), "{preview}");
    if let Some(left) = pick {
        assert_eq!(
            db.call("mergeApply", request.clone()).unwrap_err().code(),
            "invalid"
        );
        let side = if left != reverse { "local" } else { "latest" };
        request["resolutions"] = json!([{"id":conflicts[0]["id"],"side":side}]);
    }
    let review = db.call("mergePreview", request.clone()).unwrap();
    assert!(review["problem"].is_null(), "{review}");
    let result = db.call("mergeApply", request).unwrap();
    assert_eq!(review["result"]["facts"], result["facts"]);
    assert_eq!(result, db.call("get", json!({"id":"p"})).unwrap());
    (preview["conflicts"][0]["path"].clone(), result)
}

#[test]
fn merge_keeps_independent_edits_and_couples_disclosure_roles() {
    let (_, result) = merged(
        |p| {
            p["facts"][0]["notes"] = json!("Clue");
            p["facts"][0]["initial"] = json!(["a"]);
            p["facts"][0]["events"][0]["blockId"] = json!("read");
        },
        |p| {
            p["facts"][0]["title"] = json!("Moved");
            p["facts"][0]["initial"] = json!(["b"]);
            p["facts"][0]["events"][0]["recipientId"] = json!("c");
            p["facts"][0]["events"][1]["kind"] = json!("unaware");
        },
        false,
        None,
    );
    let fact = &result["facts"][0];
    assert_eq!(fact["notes"], "Clue");
    assert_eq!(fact["title"], "Moved");
    assert_eq!(fact["initial"].as_array().unwrap().len(), 2);
    assert_eq!(fact["events"][0]["blockId"], "read");
    assert_eq!(fact["events"][0]["recipientId"], "c");
    assert_eq!(fact["events"][1]["kind"], "unaware");
    for pick in [true, false] {
        let (path, result) = merged(
            |p| p["facts"][0]["events"][0]["characterId"] = json!("c"),
            |p| p["facts"][0]["events"][0]["recipientId"] = json!("c"),
            false,
            Some(pick),
        );
        assert_eq!(path, json!(["facts", "lock", "events", "tell", "$action"]));
        let event = &result["facts"][0]["events"][0];
        assert_eq!(event["characterId"], if pick { "c" } else { "a" });
        assert_eq!(event["recipientId"], if pick { "b" } else { "c" });
    }
}

#[test]
fn scene_removal_against_new_paragraph_link_restores_or_detaches_without_dangling() {
    for reverse in [false, true] {
        for delete in [false, true] {
            let (path, result) = merged(
                |p| {
                    p["scenes"].as_array_mut().unwrap().remove(1);
                    p["scenes"][0]["choices"].as_array_mut().unwrap().pop();
                    p["facts"][0]["events"][3]
                        .as_object_mut()
                        .unwrap()
                        .remove("blockId");
                },
                |p| {
                    p["facts"][0]["notes"] = json!("Writer's notes");
                    p["facts"][0]["events"].as_array_mut().unwrap().push(json!({
                    "id":"attached","blockId":"read","kind":"unaware","characterId":"c"}));
                },
                reverse,
                Some(delete),
            );
            assert_eq!(
                path,
                json!(["scenes", "file", "blocks", "read", "$references"])
            );
            let fact = &result["facts"][0];
            assert_eq!(fact["notes"], "Writer's notes");
            assert_eq!(fact["events"].as_array().unwrap().len(), 5);
            for i in [3, 4] {
                assert_eq!(fact["events"][i]["blockId"].is_null(), delete);
            }
            assert_eq!(
                result["scenes"].as_array().unwrap().len(),
                if delete { 2 } else { 3 }
            );
            assert_eq!(
                result["scenes"][0]["choices"].as_array().unwrap().len(),
                if delete { 1 } else { 2 }
            );
        }
    }
}

#[test]
fn concurrent_character_or_fact_removal_cannot_drop_new_assertions_silently() {
    for reverse in [false, true] {
        for delete in [false, true] {
            let (path, p) = merged(
                |p| {
                    p["characters"].as_array_mut().unwrap().pop();
                },
                |p| {
                    p["facts"][0]["initial"] = json!(["c"]);
                    p["facts"][0]["events"][0]["recipientId"] = json!("c");
                    p["facts"][0]["events"]
                        .as_array_mut()
                        .unwrap()
                        .push(json!({"id":"added","kind":"knows","characterId":"c"}));
                },
                reverse,
                Some(delete),
            );
            assert_eq!(path, json!(["characters", "c", "$references"]));
            let fact = &p["facts"][0];
            assert_eq!(
                fact["initial"],
                if delete { json!([]) } else { json!(["c"]) }
            );
            assert_eq!(
                fact["events"][0]["recipientId"],
                if delete { "b" } else { "c" }
            );
            assert_eq!(
                fact["events"].as_array().unwrap().len(),
                if delete { 4 } else { 5 }
            );
            let (path, p) = merged(
                |p| {
                    p.as_object_mut().unwrap().remove("facts");
                },
                |p| p["facts"][0]["events"][1]["kind"] = json!("unaware"),
                reverse,
                Some(delete),
            );
            assert_eq!(path, json!(["facts", "lock", "$references"]));
            if delete {
                assert!(
                    p.get("facts")
                        .is_none_or(|a| a.as_array().unwrap().is_empty())
                );
            } else {
                assert_eq!(p["facts"][0]["events"][1]["kind"], "unaware");
                assert_eq!(p["facts"][0]["events"].as_array().unwrap().len(), 4);
            }
        }
    }
}

#[test]
fn different_insertions_on_a_paragraph_require_an_order_decision() {
    let (path, result) = merged(
        |p| {
            p["facts"][0]["events"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":"one","blockId":"talk","kind":"knows","characterId":"a"}));
        },
        |p| {
            p["facts"][0]["events"]
                .as_array_mut()
                .unwrap()
                .push(json!({"id":"two","blockId":"talk","kind":"learn","characterId":"a"}));
        },
        false,
        Some(true),
    );
    assert_eq!(path, json!(["facts", "lock", "events", "$order"]));
    assert_eq!(result["facts"][0]["events"][4]["id"], "one");
    assert_eq!(result["facts"][0]["events"][5]["id"], "two");
}

#[test]
fn cutoff_keeps_concrete_findings_and_never_invents_unreachable_or_valid() {
    let mut p = sample();
    p["scenes"][0] = scene(
        "start",
        &["open"],
        &[("direct", "exit"), ("wait", "start"), ("look", "file")],
    );
    p["variables"] = json!([{"id":"time","kind":"number","description":"","name":"Time","min":0,"max":100_000,"initial":0}]);
    p["scenes"][0]["choices"][1]["logic"] =
        json!({"mode":"all","tests":[],"effects":[{"op":"add","variable":"time","value":1}]});
    p["scenes"][0]["choices"][2]["logic"] =
        json!({"mode":"all","tests":[{"op":"eq","variable":"time","value":100_000}],"effects":[]});
    let report = check(&p, "paths");
    assert_eq!(report["complete"], false);
    assert_eq!(report["results"][0]["complete"], false);
    assert_eq!(path(&report, &report["results"][0]["failure"]), ["direct"]);
    assert!(report["results"][0].get("success").is_none());
    assert!(report["results"][3].get("success").is_none());
    assert!(report["results"][3].get("issue").is_none());
}

#[test]
fn limits_bound_repeated_work_and_large_same_paragraph_results_share_routes() {
    let mut p = sample();
    p["scenes"][1] = scene("file", &["read"], &[("again", "file")]);
    let events: Vec<_> = (0..10_000)
        .map(|i| json!({"id":format!("e{i}"),"kind":"unaware","characterId":"a","blockId":"read"}))
        .collect();
    p["facts"][0]["events"] = json!(events);
    let report = check(&p, "paths");
    assert_eq!(report["results"].as_array().unwrap().len(), 10_000);
    assert_eq!(report["routes"], json!([null,{"parent":0,"choice":"look"}]));
    let mut path = vec!["look"];
    path.extend(vec!["again"; 201]);
    invalid(
        "knowledgeAt",
        json!({"project":p,"mode":"paths","blockId":"read","path":path}),
    );
    p["facts"][0]["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"over","kind":"learn","characterId":"a"}));
    invalid("validate", json!({"project":p}));
    let facts: Vec<_> = (0..1_001)
        .map(|i| json!({"id":format!("f{i}"),"title":"Fact","notes":"","initial":[],"events":[]}))
        .collect();
    p["facts"] = json!(facts);
    invalid("validate", json!({"project":p}));
}

fn origin(db: &mut Store, p: &Value, line: &str, event: &str, path: &[&str]) -> Option<Value> {
    let result=db.call("knowledgeAt",json!({
        "project":p,"mode":"paths","path":path,"blockId":line,"factId":"lock","eventId":event
    })).unwrap();
    result["rows"][0].get("origin").cloned()
}

#[test]
fn origin_follows_the_selected_subject_on_the_actual_route_without_leaking_other_events() {
    let mut db = Store::open(":memory:").unwrap();
    let p = sample();
    let through = ["look", "out"];
    assert_eq!(
        origin(&mut db, &p, "talk", "tell", &through),
        Some(json!({"eventId":"learn","step":1}))
    );
    assert_eq!(
        origin(&mut db, &p, "talk", "check", &through),
        Some(json!({"eventId":"tell","step":2}))
    );
    assert_eq!(origin(&mut db, &p, "talk", "check", &["direct"]), None);
    assert_eq!(origin(&mut db, &p, "talk", "tell", &["direct"]), None);
    assert_eq!(origin(&mut db, &p, "read", "learn", &["look"]), None);
    let at = db
        .call(
            "knowledgeAt",
            json!({
                "project":p,"mode":"paths","path":through,"blockId":"talk","factId":"lock"
            }),
        )
        .unwrap();
    assert!(at["rows"][0].get("origin").is_none());
    assert_eq!(at["rows"][0]["after"], json!(["a", "b"]));
}

#[test]
fn origin_ignores_no_ops_and_stops_before_the_event_in_its_paragraph() {
    let mut p = sample();
    let mut db = Store::open(":memory:").unwrap();
    p["facts"][0]["initial"] = json!(["a", "b"]);
    p["facts"][0]["events"] = json!([
        {"id":"repeat","kind":"tell","characterId":"a","recipientId":"b","blockId":"talk"},
        {"id":"same","kind":"learn","characterId":"b","blockId":"talk"},
        {"id":"lose","kind":"forget","characterId":"b","blockId":"talk"},
        {"id":"lose-again","kind":"forget","characterId":"b","blockId":"talk"},
        {"id":"invalid","kind":"tell","characterId":"c","recipientId":"b","blockId":"talk"},
        {"id":"fails","kind":"knows","characterId":"b","blockId":"talk"},
        {"id":"regain","kind":"learn","characterId":"b","blockId":"talk"},
        {"id":"check","kind":"knows","characterId":"b","blockId":"talk"}
    ]);
    for (event, expected) in [
        ("lose", None),
        ("fails", Some("lose")),
        ("regain", Some("lose")),
        ("check", Some("regain")),
    ] {
        let row=db.call("knowledgeAt",json!({
            "project":p,"mode":"paths","start":"exit","blockId":"talk","factId":"lock","eventId":event
        })).unwrap();
        assert_eq!(
            row["rows"][0].get("origin").cloned(),
            expected.map(|id| json!({"eventId":id,"step":0}))
        );
        assert_eq!(row["rows"][0]["events"].as_array().unwrap().len(), 8);
        assert_eq!(row["rows"][0]["after"], json!(["a", "b"]));
    }
}

#[test]
fn origin_distinguishes_loop_visits_and_skips_omitted_scenes_in_script_order() {
    let mut p = sample();
    let mut db = Store::open(":memory:").unwrap();
    p["scenes"][2] = scene("exit", &["talk", "end"], &[("again", "exit")]);
    p["facts"][0]["events"] = json!([
        {"id":"see","kind":"learn","characterId":"a","blockId":"talk"},
        {"id":"lose","kind":"forget","characterId":"a","blockId":"end"}
    ]);
    assert_eq!(
        origin(&mut db, &p, "talk", "see", &["direct", "again", "again"]),
        Some(json!({"eventId":"lose","step":2}))
    );
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    let outline = db
        .call(
            "knowledgeAt",
            json!({
                "project":p,"mode":"outline","blockId":"end","factId":"lock","eventId":"lose"
            }),
        )
        .unwrap();
    assert_eq!(
        outline["rows"][0]["origin"],
        json!({"eventId":"see","step":1})
    );
}

#[test]
fn character_snapshot_projects_holders_but_evaluates_every_participant() {
    let mut p = sample();
    p["facts"].as_array_mut().unwrap().extend([
        json!({"id":"news","title":"News","notes":"","initial":["b","c"],"events":[
            {"id":"lost","kind":"forget","characterId":"b","blockId":"read"},
            {"id":"lost-again","kind":"forget","characterId":"b","blockId":"talk"},
            {"id":"heard","kind":"tell","characterId":"c","recipientId":"b","blockId":"end"}
        ]}),
        json!({"id":"other","title":"Other","notes":"","initial":["a"],"events":[]}),
    ]);
    let mut db = Store::open(":memory:").unwrap();
    let input = |line: &str, path: &[&str]| {
        json!({
            "project": p, "mode":"paths","path":path,"blockId":line,"characterId":"b"
        })
    };
    let through = ["look", "out"];
    let result = db.call("knowledgeAt", input("talk", &through)).unwrap();
    let lock = &result["rows"][0];
    assert_eq!(lock["before"], json!([]));
    assert_eq!(lock["after"], json!(["b"]));
    assert!(lock.get("origin").is_none());
    assert_eq!(lock["events"][0]["passed"], true);
    let at_end = db.call("knowledgeAt", input("end", &through)).unwrap();
    let rows = at_end["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["origin"], json!({"eventId":"tell","step":2}));
    assert_eq!(rows[0]["before"], json!(["b"]));
    assert_eq!(rows[0]["events"][0]["passed"], false);
    assert_eq!(rows[1]["origin"], json!({"eventId":"lost","step":1}));
    assert_eq!(rows[1]["before"], json!([]));
    assert_eq!(rows[1]["after"], json!(["b"]));
    assert_eq!(rows[2]["after"], json!([]));
    assert!(rows[2].get("origin").is_none());
    let skip = db.call("knowledgeAt", input("end", &["direct"])).unwrap();
    assert!(skip["rows"][0].get("origin").is_none());
    assert_eq!(skip["rows"][0]["before"], json!([]));
    assert_eq!(
        skip["rows"][1]["origin"],
        json!({"eventId":"lost-again","step":1})
    );
}

#[test]
fn a_persons_source_stops_before_this_visit_and_tracks_real_changes_only() {
    let mut p = sample();
    p["scenes"][2] = scene("exit", &["talk", "end"], &[("again", "exit")]);
    let mut db = Store::open(":memory:").unwrap();
    let read = |p: &Value| {
        json!({
            "project":p, "mode":"paths","path":["look","out","again","again"],
            "factId":"lock","characterId":"b","blockId":"talk"
        })
    };
    let result = db.call("knowledgeAt", read(&p)).unwrap();
    assert_eq!(
        result["rows"][0]["origin"],
        json!({"eventId":"tell","step":2})
    );
    p["facts"][0]["events"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"lose","kind":"forget","blockId":"end","characterId":"b"}));
    let result = db.call("knowledgeAt", read(&p)).unwrap();
    assert_eq!(
        result["rows"][0]["origin"],
        json!({"eventId":"lose","step":3})
    );
    assert_eq!(result["rows"][0]["before"], json!([]));
    assert_eq!(result["rows"][0]["after"], json!(["b"]));
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    let outline = db
        .call(
            "knowledgeAt",
            json!({
                "project":p, "mode":"outline","blockId":"end","characterId":"b"
            }),
        )
        .unwrap();
    assert_eq!(outline["rows"][0]["before"], json!([]));
    assert!(outline["rows"][0].get("origin").is_none());
    assert_eq!(db.call("knowledgeAt", read(&p)).unwrap(), result);
}

#[test]
fn reject_unknown_people_and_ambiguous_provenance_requests() {
    for person in ["", "missing"] {
        invalid(
            "knowledgeAt",
            json!({
                "project":sample(),"blockId":"talk","mode":"outline","characterId":person
            }),
        );
    }
    invalid(
        "knowledgeAt",
        json!({
            "project":sample(),"blockId":"talk","mode":"outline","characterId":"b","factId":"lock","eventId":"tell"
        }),
    );
}

#[test]
fn origin_requires_a_specific_fact_and_an_event_on_the_selected_paragraph() {
    let mut p = sample();
    p["facts"].as_array_mut().unwrap().push(json!({
        "id":"other","title":"Other","notes":"","initial":[],"events":[
            {"id":"other-event","blockId":"talk","kind":"unaware","characterId":"c"},
            {"id":"detached","kind":"knows","characterId":"c"}
        ]
    }));
    for (fact, event) in [
        ("lock", "learn"),
        ("lock", "other-event"),
        ("other", "detached"),
        ("lock", "none"),
    ] {
        invalid(
            "knowledgeAt",
            json!({
                "project":p,"mode":"outline","blockId":"talk","factId":fact,"eventId":event
            }),
        );
    }
    invalid(
        "knowledgeAt",
        json!({
            "project":sample(),"mode":"outline","blockId":"talk","eventId":"check"
        }),
    );
}

#[test]
fn perspectives_follow_both_sources_and_replay_other_people_once() {
    let mut p = sample();
    p["scenes"][2] = scene("exit", &["talk", "end"], &[("again", "exit")]);
    p["facts"][0]["initial"] = json!(["c"]);
    p["facts"][0]["events"].as_array_mut().unwrap().extend([
        json!({"id":"lose","kind":"forget","characterId":"a","blockId":"talk"}),
        json!({"id":"relay","kind":"tell","characterId":"c","recipientId":"a","blockId":"talk"}),
        json!({"id":"repeat","kind":"tell","characterId":"c","recipientId":"a","blockId":"talk"}),
        json!({"id":"reset","kind":"forget","characterId":"b","blockId":"end"}),
    ]);
    let mut db = Store::open(":memory:").unwrap();
    let mut trace = |path: &[&str]| {
        let result = db
            .call(
                "knowledgeAt",
                json!({
                    "project":p,"mode":"paths","path":path,"blockId":"talk",
                    "perspectiveIds":["b","a"],"factId":"lock"
                }),
            )
            .unwrap();
        result["rows"][0].clone()
    };
    let direct = trace(&["direct"]);
    assert_eq!(direct["events"][0]["passed"], false);
    assert_eq!(direct["before"], json!([]));
    assert_eq!(direct["after"], json!(["a"]));
    assert_eq!(
        direct["sources"],
        json!([
            {"characterId":"b"},
            {"characterId":"a","after":{"eventId":"relay","step":1}}
        ])
    );
    let first = trace(&["look", "out"]);
    assert_eq!(first["before"], json!(["a"]));
    assert_eq!(first["after"], json!(["a", "b"]));
    assert!(first.get("origin").is_none());
    assert_eq!(
        first["sources"],
        json!([
            {"characterId":"b","after":{"eventId":"tell","step":2}},
            {"characterId":"a","before":{"eventId":"learn","step":1},"after":{"eventId":"relay","step":2}}
        ])
    );
    let second = trace(&["look", "out", "again"]);
    assert_eq!(
        second["sources"],
        json!([
            {"characterId":"b","before":{"eventId":"reset","step":2},"after":{"eventId":"tell","step":3}},
            {"characterId":"a","before":{"eventId":"relay","step":2},"after":{"eventId":"relay","step":3}}
        ])
    );
}

#[test]
fn single_perspective_skips_omitted_scenes_and_keeps_initial_knowledge() {
    let mut p = sample();
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    p["facts"].as_array_mut().unwrap().push(json!({
        "id":"other","title":"Other","notes":"","initial":["a","b"],"events":[]
    }));
    let result = Store::open(":memory:")
        .unwrap()
        .call(
            "knowledgeAt",
            json!({
                "project":p,"mode":"outline","blockId":"talk","perspectiveIds":["a"]
            }),
        )
        .unwrap();
    assert_eq!(result["rows"][0]["before"], json!([]));
    assert_eq!(result["rows"][0]["events"][0]["passed"], false);
    assert_eq!(result["rows"][1]["after"], json!(["a"]));
    for row in result["rows"].as_array().unwrap() {
        assert_eq!(row["sources"], json!([{"characterId":"a"}]));
    }
}

#[test]
fn reject_invalid_or_ambiguous_perspectives() {
    for ids in [
        json!([]),
        json!(["a", "a"]),
        json!(["a", "b", "c"]),
        json!(["b", "missing"]),
    ] {
        invalid(
            "knowledgeAt",
            json!({
                "project":sample(),"mode":"outline","blockId":"talk","perspectiveIds":ids
            }),
        );
    }
    for (key, id) in [("eventId", "tell"), ("characterId", "b")] {
        invalid(
            "knowledgeAt",
            json!({
                "project":sample(),"mode":"outline","blockId":"talk","perspectiveIds":["a"],
                "factId":"lock",key:id
            }),
        );
    }
}
