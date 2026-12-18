use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn scene(id: &str) -> Value {
    json!({"id":id,"title":id,"heading":"","synopsis":"","notes":"","status":"draft","blocks":[],"choices":[]})
}

fn script() -> Value {
    json!({"id":"film","title":"Voyage","revision":0,"updatedAt":0,"characters":[],
        "titlePage":{"contact":"Unrelated contact"},"scenes":[scene("port"),scene("open")]})
}

fn setup(db: &mut Store) -> Value {
    let mut doc = script();
    let mut portrait=db.call("putAsset",json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})).unwrap();
    portrait["id"] = json!("portrait");
    portrait["name"] = json!("Portrait");
    portrait["description"] = json!("");
    let mut cue = db
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgAAAABXQVZF"}),
        )
        .unwrap();
    cue["id"] = json!("guide");
    cue["name"] = json!("Guide");
    cue["description"] = json!("");
    doc["assets"] = json!([cue, portrait]);
    doc["characters"] = json!([
        {"id":"port","name":"Oak","color":"#202020","description":"","profile":{"portrait":"portrait","goals":"Retire"}},
        {"id":"mate","name":"Reed","color":"#484848","description":"Unrelated biography"}
    ]);
    doc["locations"] =
        json!([{"id":"harbor","name":"The harbor","description":"","mapId":"portrait"}]);
    doc["storylines"] = json!([{"id":"story","title":"Departure","summary":"","color":"#272727","status":"draft",
        "beats":[{"id":"beat","title":"At sea","description":"","sceneId":"open","status":"draft"}]}]);
    doc["objectives"] = json!([{"id":"journal","title":"Leave","notes":"","published":false,
        "stages":[{"id":"find","title":"Collect funds","text":"","notes":"","outcome":"active","mode":"all","requires":[]},
        {"id":"launch","title":"Set sail","text":"","notes":"","outcome":"completed","mode":"all","requires":["find"],
        "trigger":{"kind":"choice","target":"go"}}]}]);
    doc["relationships"] = json!([{"id":"pair","from":"port","to":"mate","label":"Crew","description":"",
        "turns":[{"id":"turn","label":"Captain","sceneId":"port","description":""}]}]);
    doc["world"] = json!({"templates":[{"id":"t","name":"Ships","color":"#373737","fields":[
        {"id":"hull","name":"Hull","kind":"text"}]}],"entries":[{"id":"boat","templateId":"t","name":"Sloop",
        "description":"","aliases":"","tags":"","status":"draft","values":{"hull":"Wood"},
        "links":[{"kind":"location","target":"harbor","label":"Moored"}],"assetIds":["portrait"],"cover":"portrait"}]});
    doc["variables"] =
        json!([{"id":"ready","name":"Ready","description":"","kind":"switch","initial":1}]);
    doc["calendarOrigin"] = json!("2033-06-07");
    let mut event = json!({"id":"arrival","title":"Arrival","description":"","color":"#373737",
        "status":"draft","duration":0,"characterIds":["port"],"storylineIds":["story"],"branch":"","after":[]});
    doc["events"] = json!([event]);
    event["id"] = json!("sunset");
    event["title"] = json!("Sunset");
    event["after"] = json!([{"eventId":"arrival","delay":100}]);
    doc["events"].as_array_mut().unwrap().push(event);
    doc["outline"] = json!([{"type":"group","id":"port","kind":"act","title":"Act 1","summary":"",
        "children":[{"type":"group","id":"inner","kind":"sequence","title":"Launch","summary":"Private to inner group",
        "children":[{"type":"scene","id":"port"}]},{"type":"scene","id":"open"}]}]);
    doc["lineFields"] = json!([{"id":"f","kind":"text","name":"Director"}]);
    let s = &mut doc["scenes"][0];
    s["locationId"] = json!("harbor");
    s["storylineIds"] = json!(["story"]);
    s["assetIds"] = json!(["portrait"]);
    s["blocks"] = json!([
        {"id":"action","kind":"action","speaker":"","text":"Rain."},
        {"id":"line","kind":"dialogue","speaker":"port","text":"Here.","meta":{"listener":"mate","values":{"f":"Note"}},
        "timing":{"audioId":"guide"}}
    ]);
    s["choices"] = json!([{"id":"go","label":"Cast off","target":"open","condition":"","effect":"",
        "logic":{"mode":"all","tests":[{"variable":"ready","op":"eq","value":1}],"effects":[]}}]);
    doc["scenes"][1]["notes"] = json!("Unrelated scene");
    doc["scenes"][1]["castIds"] = json!(["port"]);
    db.call("save", json!({"project":doc})).unwrap()
}

fn target(kind: &str, id: &str) -> Value {
    json!({"id":"film","kind":kind,"targetId":id})
}

fn read(db: &mut Store, kind: &str, id: &str) -> Value {
    db.call("referenceRead", target(kind, id)).unwrap()
}

fn pinned(db: &mut Store, kind: &str, id: &str, revision: i64) -> Value {
    let mut request = target(kind, id);
    request["revision"] = json!(revision);
    db.call("referenceRead", request).unwrap()
}

fn label(result: &Value, kind: &str, id: &str, expected: &str) {
    assert!(
        result["context"]["labels"]
            .as_array()
            .unwrap()
            .contains(&json!({"kind":kind,"targetId":id,"title":expected})),
        "Missing {kind}/{id}: {result}"
    );
}

#[test]
fn all_typed_targets_resolve_in_one_revision_without_unrelated_project_or_workspace_content() {
    let mut db = Store::open(":memory:").unwrap();
    let doc = setup(&mut db);
    db.call("bookmarkSave",json!({"id":"film","version":0,"revision":1,"folders":[],"items":[{
        "id":"a","label":"Private bookmark","note":"Hidden note","folderId":"","kind":"block","targetId":"line"
    }]})).unwrap();
    for (kind, path) in [
        ("scene", "/scenes/0"),
        ("block", "/scenes/0/blocks/1"),
        ("choice", "/scenes/0/choices/0"),
        ("character", "/characters/0"),
        ("location", "/locations/0"),
        ("entry", "/world/entries/0"),
        ("asset", "/assets/1"),
        ("storyline", "/storylines/0"),
        ("beat", "/storylines/0/beats/0"),
        ("relationship", "/relationships/0"),
        ("turn", "/relationships/0/turns/0"),
        ("objective", "/objectives/0"),
        ("stage", "/objectives/0/stages/1"),
        ("event", "/events/1"),
        ("variable", "/variables/0"),
    ] {
        let expected = doc.pointer(path).unwrap();
        let key = expected["id"].as_str().unwrap();
        let selected = read(&mut db, kind, key);
        assert_eq!(selected["record"], *expected);
        assert_eq!(selected["target"], json!({"kind":kind,"targetId":key}));
        assert_eq!(selected["context"]["truncated"], false);
        assert_eq!(selected["head"], 1);
        assert_eq!(selected["version"]["operation"], "create");
        let serialized = selected.to_string();
        for excluded in [
            "Unrelated contact",
            "Unrelated scene",
            "Unrelated biography",
            "Private bookmark",
            "Hidden note",
            "base64",
        ] {
            assert!(!serialized.contains(excluded), "{kind} included {excluded}");
        }
    }
    let group = read(&mut db, "group", "port");
    assert_eq!(
        group["record"]["children"],
        json!([{"type":"group","id":"inner"},{"type":"scene","id":"open"}])
    );
    assert!(!group.to_string().contains("Private to inner group"));
    label(&group, "group", "inner", "Launch");
    assert_eq!(
        read(&mut db, "group", "inner")["context"]["parent"]["title"],
        "Act 1"
    );
    assert_eq!(
        db.call("history", json!({"id":"film"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn project_context_preserves_links_metadata_assets_and_the_correct_parent_for_each_target() {
    let mut db = Store::open(":memory:").unwrap();
    let doc = setup(&mut db);
    let scene = read(&mut db, "scene", "port");
    assert!(scene["context"].get("scene").is_none());
    assert_eq!(scene["context"]["ordinal"], 1);
    assert_eq!(scene["context"]["parent"]["title"], "Launch");
    let line = read(&mut db, "block", "line");
    assert_eq!(line["context"]["scene"], doc["scenes"][0]);
    assert_eq!(line["context"]["ordinal"], 2);
    assert_eq!(line["context"]["lineFields"], doc["lineFields"]);
    assert_eq!(line["context"]["assets"][0], doc["assets"][0]);
    for (kind, key, title) in [
        ("character", "port", "Oak"),
        ("character", "mate", "Reed"),
        ("location", "harbor", "The harbor"),
        ("variable", "ready", "Ready"),
        ("storyline", "story", "Departure"),
        ("scene", "open", "open"),
    ] {
        label(&line, kind, key, title);
        label(&scene, kind, key, title);
    }
    let choice = read(&mut db, "choice", "go");
    assert_eq!(choice["context"]["scene"], doc["scenes"][0]);
    label(&choice, "scene", "open", "open");
    let person = read(&mut db, "character", "port");
    label(&person, "relationship", "pair", "Crew");
    label(&person, "character", "mate", "Reed");
    label(&person, "scene", "open", "open");
    label(&person, "scene", "port", "port");
    label(&read(&mut db, "character", "mate"), "scene", "port", "port");
    let entry = read(&mut db, "entry", "boat");
    label(&entry, "location", "harbor", "The harbor");
    assert_eq!(entry["context"]["template"], doc["world"]["templates"][0]);
    for view in [&entry, &person, &read(&mut db, "location", "harbor")] {
        assert_eq!(view["context"]["assets"], json!([doc["assets"][1]]));
    }
    let event = read(&mut db, "event", "sunset");
    label(&event, "event", "arrival", "Arrival");
    assert_eq!(event["context"]["calendarOrigin"], "2033-06-07");
    for (child, id, name, parent, key, ordinal) in [
        ("stage", "launch", "Set sail", "objective", "journal", 2),
        ("turn", "turn", "Captain", "relationship", "pair", 1),
        ("beat", "beat", "At sea", "storyline", "story", 1),
    ] {
        let current = read(&mut db, child, id);
        assert_eq!(current["context"]["parent"]["targetId"], key);
        assert_eq!(current["context"]["ordinal"], ordinal);
        label(&read(&mut db, parent, key), child, id, name);
    }
    let stage = read(&mut db, "stage", "launch");
    label(&stage, "stage", "find", "Collect funds");
    label(&stage, "choice", "go", "Cast off");
}

#[test]
fn backlinks_use_the_right_namespace_and_revision_for_world_links_and_media_uses() {
    let mut db = Store::open(":memory:").unwrap();
    let mut project = setup(&mut db);
    project["objectives"][0]["characterId"] = json!("port");
    project["events"][0]["locationId"] = json!("harbor");
    let links = project["world"]["entries"][0]["links"]
        .as_array_mut()
        .unwrap();
    links.push(json!({"kind":"scene","target":"port","label":""}));
    links.push(json!({"kind":"variable","target":"ready","label":""}));
    db.call("save", json!({"project":project})).unwrap();
    let portrait = read(&mut db, "asset", "portrait");
    label(&portrait, "character", "port", "Oak");
    label(&portrait, "location", "harbor", "The harbor");
    label(&portrait, "entry", "boat", "Sloop");
    let place = read(&mut db, "location", "harbor");
    label(&place, "event", "arrival", "Arrival");
    label(&place, "entry", "boat", "Sloop");
    let rule = read(&mut db, "variable", "ready");
    label(&rule, "choice", "go", "Cast off");
    label(&rule, "entry", "boat", "Sloop");
    let person = read(&mut db, "character", "port");
    label(&person, "event", "sunset", "Sunset");
    label(&person, "objective", "journal", "Leave");
    // The scene and character share their local ID, but only the scene is linked.
    assert!(!person["context"]["labels"].to_string().contains("Sloop"));
    let original = pinned(&mut db, "character", "port", 1);
    assert!(!original["context"]["labels"].to_string().contains("Leave"));
    assert!(
        !pinned(&mut db, "variable", "ready", 1)["context"]["labels"]
            .to_string()
            .contains("Sloop")
    );
}

#[test]
fn moved_or_deleted_rows_are_resolved_by_identity_with_no_newer_labels_substituted() {
    let mut db = Store::open(":memory:").unwrap();
    let mut project = setup(&mut db);
    let marker = db
        .call(
            "checkpointCreate",
            json!({
                "id":"film","revision":1,"name":"First assembly","color":"mint"
            }),
        )
        .unwrap();
    let block = project["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .pop()
        .unwrap();
    project["scenes"][1]["blocks"] = json!([block]);
    project["scenes"][1]["title"] = json!("Horizon");
    project["characters"][0]["name"] = json!("Ash");
    project["lineFields"][0]["name"] = json!("New field");
    let next = db.call("save", json!({"project":project})).unwrap();
    let moved = read(&mut db, "block", "line");
    assert_eq!(moved["context"]["scene"]["id"], "open");
    assert_eq!(moved["context"]["ordinal"], 1);
    label(&moved, "character", "port", "Ash");
    let mut old = pinned(&mut db, "block", "line", 1);
    assert_eq!(old["version"], marker);
    assert_eq!(old["head"], 2);
    assert_eq!(old["context"]["parent"]["targetId"], "port");
    assert_eq!(old["context"]["lineFields"][0]["name"], "Director");
    label(&old, "character", "port", "Oak");
    label(&old, "scene", "open", "open");
    let mut stripped = script();
    stripped["revision"] = next["revision"].clone();
    db.call("save", json!({"project":stripped})).unwrap();
    for (kind, key) in [
        ("block", "line"),
        ("choice", "go"),
        ("asset", "guide"),
        ("group", "port"),
        ("group", "section-0"),
    ] {
        let missing = read(&mut db, kind, key);
        assert_eq!(missing["record"], Value::Null);
        assert_eq!(missing["version"]["revision"], 3);
        assert_eq!(
            missing["context"],
            json!({"labels":[],"assets":[],"truncated":false})
        );
    }
    old["head"] = json!(3);
    assert_eq!(pinned(&mut db, "block", "line", 1), old);
    let file = pinned(&mut db, "asset", "guide", 1);
    assert_eq!(file["record"]["hash"], old["context"]["assets"][0]["hash"]);
    db.call(
        "restore",
        json!({"id":"film","revision":3,"fromRevision":1}),
    )
    .unwrap();
    let restored = read(&mut db, "block", "line");
    assert_eq!(restored["context"], old["context"]);
    assert_eq!(restored["version"]["sourceRevision"], 1);
}

#[test]
fn revision_picker_is_bounded_and_checkpoint_filtering_precedes_the_cursor_limit() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = script();
    for r in 1..=53 {
        p["title"] = json!(format!("Version {r}"));
        p = store.call("save", json!({"project":p})).unwrap();
        if r == 1 || r == 52 {
            store
                .call(
                    "checkpointCreate",
                    json!({
                        "id":"film","revision":r,"name":"For notes","color":"rose"
                    }),
                )
                .unwrap();
        }
    }
    let all = store.call("history", json!({"id":"film"})).unwrap();
    let page = store
        .call("referenceVersions", json!({"id":"film"}))
        .unwrap();
    assert_eq!(page["head"], 53);
    assert_eq!(
        page["entries"].as_array().unwrap().as_slice(),
        &all.as_array().unwrap()[..50]
    );
    assert_eq!(page["nextBefore"], 4);
    let mut doc = p;
    doc["title"] = json!("Another save");
    store.call("save", json!({"project":doc})).unwrap();
    let next = store
        .call(
            "referenceVersions",
            json!({"id":"film","before":page["nextBefore"]}),
        )
        .unwrap();
    assert_eq!(next["head"], 54);
    assert_eq!(
        next["entries"].as_array().unwrap().as_slice(),
        &all.as_array().unwrap()[50..]
    );
    assert!(next.get("nextBefore").is_none());
    let checkpoints = store
        .call(
            "referenceVersions",
            json!({"id":"film","checkpointsOnly":true}),
        )
        .unwrap();
    assert_eq!(checkpoints["entries"], json!([all[1], all[52]]));
    assert_eq!(
        store
            .call("referenceVersions", json!({"id":"film","before":1}))
            .unwrap(),
        json!({"head":54,"entries":[]})
    );
}

#[test]
fn metadata_only_picker_never_decodes_blobs_and_missing_metadata_remains_readable() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let mut db = Store::open(file.path()).unwrap();
    db.call("save", json!({"project":script()})).unwrap();
    let sql = rusqlite::Connection::open(file.path()).unwrap();
    sql.execute("DELETE FROM revision_provenance", []).unwrap();
    let info = read(&mut db, "scene", "port")["version"].clone();
    assert_eq!(info["author"]["kind"], "unknown");
    assert_eq!(info["operation"], "unknown");
    sql.execute("UPDATE revisions SET document=x'00'", [])
        .unwrap();
    let page = db.call("referenceVersions", json!({"id":"film"})).unwrap();
    assert_eq!(page["entries"], json!([info]));
    assert_eq!(
        db.call("referenceRead", target("scene", "port"))
            .unwrap_err()
            .code(),
        "storage"
    );
}

#[test]
fn large_link_sets_are_deduplicated_and_keep_the_selected_speaker_and_cover_first() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = setup(&mut db);
    let mut blocks = Vec::new();
    for i in 0..300 {
        let id = format!("cast{i}");
        doc["characters"].as_array_mut().unwrap().push(json!({
            "id":id,"name":id,"color":"#101010","description":""
        }));
        blocks.push(json!({"id":format!("b{i}"),"kind":"dialogue","text":"Hello","speaker":id}));
    }
    doc["scenes"][1]["blocks"] = json!(blocks);
    let mut assets = Vec::new();
    for n in 0..72 {
        let id = format!("file{n}");
        let mut file = doc["assets"][1].clone();
        file["id"] = json!(id);
        doc["assets"].as_array_mut().unwrap().push(file);
        assets.push(id);
    }
    doc["characters"][0]["profile"]["assetIds"] = json!(assets);
    doc["characters"][0]["profile"]["portrait"] = json!("file71");
    doc["scenes"][0]["choices"][0]["label"] = json!("⚓".repeat(900));
    db.call("save", json!({"project":doc})).unwrap();
    let selected = read(&mut db, "block", "b299");
    let ctx = &selected["context"];
    assert_eq!(ctx["labels"].as_array().unwrap().len(), 256);
    assert_eq!(ctx["labels"][0]["targetId"], "cast299");
    assert_eq!(ctx["scene"]["blocks"].as_array().unwrap().len(), 300);
    assert_eq!(ctx["truncated"], true);
    assert_eq!(read(&mut db, "block", "b299"), selected);
    let person = read(&mut db, "character", "port");
    assert_eq!(person["context"]["assets"].as_array().unwrap().len(), 64);
    assert_eq!(person["context"]["assets"][0]["id"], "file71");
    assert_eq!(person["context"]["truncated"], true);
    let stage = read(&mut db, "stage", "launch");
    assert_eq!(stage["context"]["truncated"], true);
    label(&stage, "choice", "go", &format!("{}…", "⚓".repeat(255)));
}

#[test]
fn malformed_requests_and_archived_projects_do_not_fall_back_to_the_active_script() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("save", json!({"project":script()})).unwrap();
    for (action, body) in [
        ("referenceRead", json!(["film", "scene", "port", 1])),
        ("referenceRead", target("scene", "bad/id")),
        ("referenceRead", target("chapter", "port")),
        (
            "referenceRead",
            json!({"id":"film","kind":"scene","targetId":"port","revision":0}),
        ),
        (
            "referenceRead",
            json!({"id":"film","kind":"scene","targetId":"port","project":script()}),
        ),
        ("referenceVersions", json!({"id":"film","before":0})),
        (
            "referenceVersions",
            json!({"id":"film","checkpointsOnly":"true"}),
        ),
        ("referenceVersions", json!({"id":"film","revision":2})),
    ] {
        assert_eq!(db.call(action, body).unwrap_err().code(), "invalid");
    }
    let mut absent = target("scene", "port");
    absent["revision"] = json!(2);
    assert_eq!(
        db.call("referenceRead", absent).unwrap_err().code(),
        "not_found"
    );
    db.call("archive", json!({"id":"film","revision":1}))
        .unwrap();
    for (action, body) in [
        ("referenceRead", target("scene", "port")),
        ("referenceVersions", json!({"id":"film"})),
    ] {
        assert_eq!(db.call(action, body).unwrap_err().code(), "not_found");
    }
}

#[test]
fn current_editor_grant_required_for_historical_records_version_metadata_and_media() {
    let file = tempfile::NamedTempFile::new().unwrap();
    let mut db = Store::open(file.path()).unwrap();
    let mut old_tab = Store::open(file.path()).unwrap();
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
    let first = setup(&mut db);
    let mut stripped = script();
    stripped["revision"] = json!(1);
    db.call("save", json!({"project":stripped})).unwrap();
    let read = json!({"id":"film","kind":"asset","targetId":"guide","revision":1});
    let routes = [
        ("referenceRead", read.clone()),
        ("referenceVersions", json!({"id":"film"})),
    ];
    for (action, body) in &routes {
        assert_eq!(
            db.workspace_call(Some(reader), action, body.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.workspace_call(None, action, body.clone()).unwrap();
        db.workspace_call(Some(writer), action, body.clone())
            .unwrap();
    }
    db.enable_project_access().unwrap();
    let grant = |version, level| {
        json!({"id":"film","version":version,"owner":"admin","members":[
            {"username":"writer","access":level},{"username":"reader","access":"reviewer"}
        ]})
    };
    for (action, body) in &routes {
        assert_eq!(
            old_tab
                .managed_call(writer, &users, action, body.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.managed_call(admin, &users, "updateProjectAccess", grant(0, "editor"))
        .unwrap();
    let view = old_tab
        .managed_call(writer, &users, "referenceRead", read)
        .unwrap();
    assert_eq!(view["record"], first["assets"][0]);
    assert_eq!(view["head"], 2);
    let media = json!({"hash":view["record"]["hash"]});
    assert_eq!(
        old_tab
            .managed_call(writer, &users, "getAsset", media.clone())
            .unwrap()["mime"],
        "audio/wav"
    );
    db.managed_call(admin, &users, "updateProjectAccess", grant(1, "reviewer"))
        .unwrap();
    for (action, body) in &routes {
        for actor in [writer, reader] {
            assert_eq!(
                old_tab
                    .managed_call(actor, &users, action, body.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    assert_eq!(
        old_tab
            .managed_call(writer, &users, "getAsset", media)
            .unwrap_err()
            .code(),
        "not_found"
    );
    db.managed_call(admin, &users, "archive", json!({"id":"film","revision":2}))
        .unwrap();
    for (action, body) in &routes {
        assert_eq!(
            old_tab
                .managed_call(admin, &users, action, body.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn asset_links_continue_past_a_truncated_gallery_and_keep_script_order() {
    let mut db = Store::open(":memory:").unwrap();
    let original = setup(&mut db);
    let mut doc = script();
    doc["revision"] = json!(1);
    let mut other = original["assets"][1].clone();
    other["id"] = json!("poster");
    doc["assets"] = json!([original["assets"][0], original["assets"][1], other]);
    let mut scenes = Vec::new();
    for n in 0..300 {
        let mut row = scene(&format!("shot{}", 300 - n));
        row["assetIds"] = if n < 256 {
            json!(["guide", "poster"])
        } else {
            json!(["guide"])
        };
        if n == 1 || n == 299 {
            row["shots"] = json!([{"id":"close","title":"","framing":"","movement":"","lens":"",
                "setup":"","notes":"","minutes":1,"castIds":[],"panels":[
                {"id":"p","action":"","durationMs":1000,"imageId":"portrait"}]}]);
        }
        if n == 1 {
            row["assetIds"]
                .as_array_mut()
                .unwrap()
                .push(json!("portrait"));
        }
        if n == 2 {
            row["blocks"] = json!([{"id":"line","kind":"action","speaker":"","text":"Wait.",
                "timing":{"audioId":"guide","durationMs":1000}}]);
        }
        scenes.push(row);
    }
    doc["scenes"] = json!(scenes);
    let saved = db.call("save", json!({"project":doc})).unwrap();
    let ids = ["guide", "portrait", "poster"];
    let expected = ids.map(|id| read(&mut db, "asset", id)["context"].clone());
    assert_eq!(expected[0]["truncated"], true);
    assert_eq!(expected[0]["labels"].as_array().unwrap().len(), 256);
    assert_eq!(expected[0]["labels"][255]["targetId"], "shot45");
    assert_eq!(
        expected[1]["labels"],
        json!([
            {"kind":"scene","targetId":"shot299","title":"shot299"},
            {"kind":"scene","targetId":"shot1","title":"shot1"}
        ])
    );
    assert_eq!(expected[2]["truncated"], false);
    assert_eq!(expected[2]["labels"], expected[0]["labels"]);
    db.call(
        "expandScript",
        json!({"id":"film","revision":2,"project":saved,
        "requestId":uuid::Uuid::new_v4().to_string()}),
    )
    .unwrap();
    for (id, context) in ids.into_iter().zip(expected) {
        if id == "portrait" {
            // Resume the partially indexed gallery after an unrelated write.
            let mut other = script();
            other["id"] = json!("short");
            db.call("save", json!({"project":other})).unwrap();
        }
        assert_eq!(read(&mut db, "asset", id)["context"], context, "{id}");
    }
}

#[test]
fn paged_and_full_references_match_across_moved_lines_and_compaction() {
    let dir = tempfile::tempdir().unwrap();
    let mut db = Store::open(dir.path().join("writing.db")).unwrap();
    let mut doc = setup(&mut db);
    let mut reader = db.script_reader().unwrap().unwrap();
    let expected: Vec<_> = [
        ("scene", "port"),
        ("scene", "open"),
        ("block", "line"),
        ("choice", "go"),
        ("character", "port"),
        ("character", "mate"),
        ("asset", "portrait"),
        ("asset", "guide"),
        ("location", "harbor"),
        ("storyline", "story"),
        ("objective", "journal"),
        ("stage", "launch"),
        ("beat", "beat"),
        ("relationship", "pair"),
        ("turn", "turn"),
        ("event", "sunset"),
        ("variable", "ready"),
        ("group", "port"),
        ("entry", "boat"),
        ("block", "missing"),
        ("choice", "line"),
    ]
    .into_iter()
    .map(|(kind, id)| (kind, id, read(&mut reader, kind, id)))
    .collect();
    let expand = |db: &mut Store, doc: &Value| {
        db.call(
            "expandScript",
            json!({"id":"film","revision":doc["revision"],"project":doc,
            "requestId":uuid::Uuid::new_v4().to_string()}),
        )
        .unwrap();
    };
    expand(&mut db, &doc);
    for (kind, id, full) in &expected {
        let result = read(&mut reader, kind, id);
        assert_eq!(result["head"], 2);
        assert_eq!(result["record"], full["record"], "{kind}/{id}");
        assert_eq!(result["context"], full["context"], "{kind}/{id}");
    }
    db.call(
        "compactScript",
        json!({"id":"film","revision":2,
        "requestId":uuid::Uuid::new_v4().to_string()}),
    )
    .unwrap();
    doc["revision"] = json!(3);
    let line = doc["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .pop()
        .unwrap();
    doc["scenes"][1]["blocks"] = json!([line]);
    doc["scenes"][1]["title"] = json!("Horizon");
    doc["characters"][0]["name"] = json!("Ash");
    expand(&mut db, &doc);
    let audio = read(&mut reader, "asset", "guide");
    assert_eq!(
        audio["context"]["labels"],
        json!([{"kind":"scene","targetId":"open","title":"Horizon"}])
    );
    let now = read(&mut reader, "block", "line");
    assert_eq!(now["context"]["scene"]["id"], "open");
    label(&now, "character", "port", "Ash");
    label(
        &read(&mut reader, "scene", "port"),
        "scene",
        "open",
        "Horizon",
    );
    for (kind, id, full) in expected {
        let prior = pinned(&mut reader, kind, id, 2);
        assert_eq!(prior["head"], 4);
        assert_eq!(prior["version"]["revision"], 2);
        assert_eq!(prior["record"], full["record"], "{kind}/{id}");
        assert_eq!(prior["context"], full["context"], "{kind}/{id}");
    }
}

#[test]
fn references_read_a_large_paged_script_without_collecting_other_scenes() {
    let mut db = Store::open(":memory:").unwrap();
    let header = json!({"format":"plotema-script/1","sceneCount":4,"project":{
        "id":"film","revision":0,"updatedAt":0,"scenes":[],"title":"Night",
        "characters":[{"id":"guide","name":"Oak","color":"#202020","description":""}]}});
    let mut input = format!("{header}\n");
    for n in 0..4 {
        let mut row = scene(&format!("scene{n}"));
        if n < 3 {
            row["notes"] = json!("Private".repeat(450_000));
        }
        row["castIds"] = json!(["guide"]);
        input.push_str(&format!("{row}\n"));
    }
    db.import_paged(input.as_bytes()).unwrap();
    assert!(db.call("get", json!({"id":"film"})).is_err());
    let last = read(&mut db, "scene", "scene3");
    assert_eq!(last["context"]["ordinal"], 4);
    let person = read(&mut db, "character", "guide");
    assert_eq!(person["context"]["labels"].as_array().unwrap().len(), 4);
    for result in [last, person] {
        assert!(result.to_string().len() < 2048);
        assert!(!result.to_string().contains("Private"));
    }
}

#[test]
fn world_search_pages_include_nested_records_but_no_script_or_profile_bodies() {
    let mut db = Store::open(":memory:").unwrap();
    let mut doc = setup(&mut db);
    for i in 0..87 {
        doc["locations"].as_array_mut().unwrap().push(json!({
            "id":format!("room{i}"),"name":format!("Étage bleu {i}"),"description":"Private details"
        }));
    }
    db.call(
        "expandScript",
        json!({"id":"film","revision":1,"project":doc,
        "requestId":uuid::Uuid::new_v4().to_string()}),
    )
    .unwrap();
    let request = |query: &str, offset: usize| json!({"id":"film","revision":2,"query":query,"offset":offset});
    let action = "scriptReferencePage";
    let first = db.call(action, request("BLEU etage", 0)).unwrap();
    assert_eq!(first["matches"], 87);
    let step = first["pageSize"].as_u64().unwrap() as usize;
    assert_eq!(first["rows"].as_array().unwrap().len(), step);
    assert!(!first.to_string().contains("Private details"));
    let next = db.call(action, request("bleu étage", step)).unwrap();
    assert_eq!(
        next["rows"][0],
        json!({"kind":"location","targetId":format!("room{step}"),"title":format!("Étage bleu {step}")})
    );
    let targets = db.call(action, request("launch", 0)).unwrap();
    let rows = targets["rows"].as_array().unwrap();
    assert!(rows.contains(&json!({"kind":"group","targetId":"inner","title":"Launch"})));
    assert!(rows.contains(&json!({"kind":"stage","targetId":"launch","title":"Set sail"})));
    assert_eq!(db.call(action, request("Oak", 0)).unwrap()["matches"], 0);
    assert_eq!(db.call(action, request("Rain", 0)).unwrap()["matches"], 0);
    assert!(db.call(action, request("x", 1)).is_err());
    let mut old = request("", 0);
    old["revision"] = json!(1);
    assert_eq!(db.call(action, old).unwrap_err().code(), "conflict");
    let actor = Account {
        username: "reviewer".into(),
        display_name: "Reader".into(),
        role: Role::Reviewer,
    };
    assert_eq!(
        db.workspace_call(Some(&actor), action, request("", 0))
            .unwrap_err()
            .code(),
        "forbidden"
    );
}
