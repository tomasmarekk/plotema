use plotema_core::{Account, Role, Store, backup};
use rusqlite::Connection;
use serde_json::{Value, json};
use tempfile::tempdir;
use uuid::Uuid;

fn template(name: &str) -> Value {
    json!({
        "format":"plotema-template-1","name":name,"description":"Opening\nOne scene",
        "outline":[{"type":"scene","title":"Scene 1"}],"start":0,"links":[],
        "storylines":[],"lineFields":[],"worldTemplates":[]
    })
}

fn script() -> Value {
    json!({
        "id":"script","revision":0,"updatedAt":0,"title":"Night train","characters":[],
        "scenes":[{
            "id":"station","title":"Booking office","heading":"","synopsis":"","notes":"Private note",
            "status":"draft","choices":[],
            "blocks":[{"id":"line","kind":"action","speaker":"","text":"The last passenger arrives."}]
        }]
    })
}

fn extract() -> Value {
    json!({
        "id":"script", "revision":1, "name":"New play","description":"",
        "outline":true,"names":true,"links":false,"labels":false,"storylines":false,
        "lineFields":false,"worldTemplates":false,
        "groupLabel":"Group","sceneLabel":"Scene","choiceLabel":"Choice"
    })
}

fn account(name: &str, role: Role) -> Account {
    Account {
        username: name.into(),
        display_name: name.into(),
        role,
    }
}

fn create(store: &mut Store, name: &str) -> Value {
    store
        .call("templateSave", json!({"template":template(name)}))
        .unwrap()
}

fn request(row: &Value) -> Value {
    json!({"id": row["id"], "version": row["version"]})
}

fn edit(row: &Value, name: &str) -> Value {
    let mut payload = request(row);
    payload["template"] = template(name);
    payload
}

fn get(row: &Value) -> Value {
    json!({"id": row["id"]})
}

fn reject(store: &mut Store, action: &str, payload: Value, code: &str) {
    assert_eq!(
        store.call(action, payload).unwrap_err().code(),
        code,
        "{action}"
    );
}

#[test]
fn create_edit_and_delete_are_ordered_persistent_and_optimistic_across_connections() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("workspace");
    let mut first = Store::open(&db).unwrap();
    let mut second = Store::open(&db).unwrap();
    let original = create(&mut first, "Pilot");
    let other = create(&mut first, "Season");
    assert_eq!(original["version"], 1);
    assert_eq!(original["template"], template("Pilot"));
    assert_eq!(
        Uuid::parse_str(original["id"].as_str().unwrap())
            .unwrap()
            .get_version_num(),
        4
    );
    assert_ne!(original["id"], other["id"]);
    assert_eq!(
        second.call("templateGet", get(&original)).unwrap(),
        original
    );
    let changed = second
        .call("templateSave", edit(&original, "Pilot outline"))
        .unwrap();
    assert_eq!(changed["id"], original["id"]);
    assert_eq!(changed["version"], 2);
    assert!(changed["updatedAt"].as_i64().unwrap() > other["updatedAt"].as_i64().unwrap());
    reject(
        &mut first,
        "templateSave",
        edit(&original, "Lost update"),
        "conflict",
    );
    reject(&mut first, "templateDelete", request(&original), "conflict");
    drop(second);
    drop(first);
    let mut reopened = Store::open(&db).unwrap();
    let rows = reopened.call("templateList", json!({})).unwrap();
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(
        rows[0],
        json!({
            "id":changed["id"], "version":2, "updatedAt":changed["updatedAt"],
            "name":"Pilot outline", "description":"Opening\nOne scene"
        })
    );
    assert_eq!(rows[1]["id"], other["id"]);
    assert_eq!(
        reopened.call("templateGet", get(&original)).unwrap(),
        changed
    );
    assert_eq!(
        reopened.call("templateDelete", request(&changed)).unwrap(),
        json!({})
    );
    reject(&mut reopened, "templateGet", get(&original), "not_found");
    reject(
        &mut reopened,
        "templateSave",
        edit(&changed, "Pilot"),
        "not_found",
    );
    let replacement = create(&mut reopened, "Pilot outline");
    assert_ne!(replacement["id"], original["id"]);
    assert_eq!(reopened.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn simultaneous_edits_of_the_same_version_have_exactly_one_winner() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("workspace");
    let mut store = Store::open(&db).unwrap();
    let row = create(&mut store, "Original");
    let clients = ["A", "B"].map(|name| (Store::open(&db).unwrap(), edit(&row, name)));
    let barrier = std::sync::Barrier::new(2);
    let results = std::thread::scope(|scope| {
        let jobs = clients.map(|(mut client, payload)| {
            let gate = &barrier;
            scope.spawn(move || {
                gate.wait();
                client.call("templateSave", payload).map_err(|e| e.code())
            })
        });
        jobs.map(|job| job.join().unwrap())
    });
    let saved = store.call("templateGet", get(&row)).unwrap();
    assert_eq!(saved["version"], 2);
    assert!(results.contains(&Err("conflict")));
    assert!(results.contains(&Ok(saved)));
}

#[test]
fn oversized_update_preserves_the_original_version_and_allows_retry() {
    let mut store = Store::open(":memory:").unwrap();
    let row = create(&mut store, "Original");
    let mut payload = edit(&row, "Oversized");
    payload["template"]["outline"] =
        Value::Array(vec![json!({"type":"scene","title":"a".repeat(900)}); 2400]);
    assert!(payload["template"].to_string().len() > 2 * 1024 * 1024);
    reject(&mut store, "templateSave", payload, "invalid");
    assert_eq!(store.call("templateGet", get(&row)).unwrap(), row);
    let saved = store.call("templateSave", edit(&row, "Revised")).unwrap();
    assert_eq!(saved["version"], 2);
}

#[test]
fn name_normalization_and_capacity_apply_per_principal_and_preserve_existing_rows() {
    let mut store = Store::open(":memory:").unwrap();
    let saved = create(&mut store, "Café");
    let duplicate = json!({"template": template("CAFE\u{301}")});
    reject(&mut store, "templateSave", duplicate.clone(), "invalid");
    let second = create(&mut store, "Road trip");
    reject(&mut store, "templateSave", edit(&second, "café"), "invalid");
    assert_eq!(store.call("templateGet", get(&second)).unwrap(), second);
    for i in 2..64 {
        create(&mut store, &format!("Act {i}"));
    }
    reject(
        &mut store,
        "templateSave",
        json!({"template":template("Extra")}),
        "invalid",
    );
    let updated = store.call("templateSave", edit(&saved, "CAFÉ")).unwrap();
    assert_eq!(updated["version"], 2);
    store
        .workspace_call(None, "templateSave", duplicate)
        .unwrap();
    store.call("templateDelete", request(&updated)).unwrap();
    create(&mut store, "Extra");
    assert_eq!(
        store
            .call("templateList", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        64
    );
}

#[test]
fn desktop_shared_named_and_managed_identities_never_share_a_private_library() {
    let mut store = Store::open(":memory:").unwrap();
    let editor = account("editor", Role::Editor);
    let peer = account("second", Role::Editor);
    let admin = account("admin", Role::Admin);
    let desktop = create(&mut store, "Opening scene");
    let payload = json!({"template":template("Opening scene")});
    let shared = store
        .workspace_call(None, "templateSave", payload.clone())
        .unwrap();
    let mine = store
        .workspace_call(Some(&editor), "templateSave", payload.clone())
        .unwrap();
    for (actor, row) in [
        (None, &desktop),
        (None, &mine),
        (Some(&editor), &shared),
        (Some(&peer), &mine),
    ] {
        for (command, payload) in [
            ("templateGet", get(row)),
            ("templateSave", edit(row, "New name")),
            ("templateDelete", request(row)),
        ] {
            assert_eq!(
                store
                    .workspace_call(actor, command, payload)
                    .unwrap_err()
                    .code(),
                "not_found"
            );
        }
    }
    let mut renamed = editor.clone();
    renamed.display_name = "Different display name".into();
    assert_eq!(
        store
            .workspace_call(Some(&renamed), "templateGet", get(&mine))
            .unwrap(),
        mine
    );
    assert_eq!(
        store
            .workspace_call(Some(&peer), "templateList", json!({}))
            .unwrap(),
        json!([])
    );
    store.enable_project_access().unwrap();
    let users = [admin, editor, peer];
    let mut call = |i: usize, action: &str, payload: Value| {
        store.managed_call(&users[i], &users, action, payload)
    };
    assert_eq!(call(1, "templateList", json!({})).unwrap(), json!([]));
    assert_eq!(
        call(1, "templateGet", get(&mine)).unwrap_err().code(),
        "not_found"
    );
    let managed = call(1, "templateSave", payload).unwrap();
    for i in [0, 2] {
        assert_eq!(call(i, "templateList", json!({})).unwrap(), json!([]));
        assert_eq!(
            call(i, "templateGet", get(&managed)).unwrap_err().code(),
            "not_found"
        );
        assert_eq!(
            call(i, "templateDelete", request(&managed))
                .unwrap_err()
                .code(),
            "not_found"
        );
        assert_eq!(
            call(i, "templateSave", edit(&managed, "Replaced"))
                .unwrap_err()
                .code(),
            "not_found"
        );
    }
    assert_eq!(call(1, "templateGet", get(&managed)).unwrap(), managed);
}

#[test]
fn reviewer_role_has_no_template_actions_in_either_server_mode() {
    let mut store = Store::open(":memory:").unwrap();
    let users = [
        account("admin", Role::Admin),
        account("reader", Role::Reviewer),
    ];
    let actions = || {
        [
            ("templateList", json!({})),
            ("templateSave", json!({"template":template("Pilot")})),
            ("templateGet", json!({"id":"any"})),
            ("templateDelete", json!({"id":"any","version":1})),
            ("templateExtract", extract()),
            (
                "templateBuild",
                json!({"template":template("Story"),"title":"New project"}),
            ),
            (
                "templateImport",
                json!({"text":template("Opening").to_string()}),
            ),
        ]
    };
    for (command, request) in actions() {
        assert_eq!(
            store
                .workspace_call(Some(&users[1]), command, request)
                .unwrap_err()
                .code(),
            "forbidden",
            "{command}"
        );
    }
    store.enable_project_access().unwrap();
    for (command, request) in actions() {
        assert_eq!(
            store
                .managed_call(&users[1], &users, command, request)
                .unwrap_err()
                .code(),
            "forbidden",
            "{command}"
        );
    }
}

#[test]
fn extraction_checks_active_editor_access_at_the_time_of_the_read() {
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let users = [
        account("admin", Role::Admin),
        account("author", Role::Editor),
        account("assistant", Role::Editor),
    ];
    let mut call = |i: usize, action: &str, payload: Value| {
        store.managed_call(&users[i], &users, action, payload)
    };
    let mut saved = call(1, "save", json!({"project":script()})).unwrap();
    let acl = |version: i64, access: &str| {
        json!({
            "id":"script","owner":"author","version":version,"members":[{"username":"assistant","access":access}]
        })
    };
    assert_eq!(
        call(2, "templateExtract", extract()).unwrap_err().code(),
        "forbidden"
    );
    call(1, "updateProjectAccess", acl(1, "reviewer")).unwrap();
    assert_eq!(
        call(2, "templateExtract", extract()).unwrap_err().code(),
        "forbidden"
    );
    call(1, "updateProjectAccess", acl(2, "editor")).unwrap();
    let output = call(2, "templateExtract", extract()).unwrap();
    assert_eq!(output, call(0, "templateExtract", extract()).unwrap());
    assert_eq!(output["outline"][0]["title"], "Booking office");
    assert!(!output.to_string().contains("Private note"));
    assert!(!output.to_string().contains("The last passenger arrives."));
    let private = call(2, "templateSave", json!({"template":output})).unwrap();
    call(1, "updateProjectAccess", acl(3, "reviewer")).unwrap();
    assert_eq!(
        call(2, "templateExtract", extract()).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(call(2, "templateGet", get(&private)).unwrap(), private);
    saved["title"] = json!("Next draft");
    call(1, "save", json!({"project":saved})).unwrap();
    assert_eq!(
        call(1, "templateExtract", extract()).unwrap_err().code(),
        "conflict"
    );
    call(1, "archive", json!({"id":"script","revision":2})).unwrap();
    let mut req = extract();
    req["revision"] = json!(3);
    for actor in [0, 1] {
        assert_eq!(
            call(actor, "templateExtract", req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn extracting_importing_and_building_never_save_a_project_or_a_library_entry() {
    let mut store = Store::open(":memory:").unwrap();
    let original = store.call("save", json!({"project":script()})).unwrap();
    let file = store.call("templateExtract", extract()).unwrap();
    let parsed = store
        .call("templateImport", json!({"text":file.to_string()}))
        .unwrap();
    assert_eq!(parsed, file);
    let draft = store
        .call(
            "templateBuild",
            json!({"template":parsed,"title":"Second platform"}),
        )
        .unwrap();
    assert_eq!(draft["revision"], 0);
    assert_ne!(draft["id"], original["id"]);
    assert_eq!(draft["title"], "Second platform");
    assert_eq!(store.call("get", json!({"id":"script"})).unwrap(), original);
    assert_eq!(
        store
            .call("list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(store.call("templateList", json!({})).unwrap(), json!([]));
    store
        .call("archive", json!({"id":"script","revision":1}))
        .unwrap();
    reject(&mut store, "templateExtract", extract(), "not_found");
}

#[test]
fn malformed_envelopes_cannot_create_or_retarget_a_personal_template() {
    let mut store = Store::open(":memory:").unwrap();
    let row = create(&mut store, "First");
    let valid = template("Second");
    let mut injected = extract();
    injected["project"] = script();
    store.call("save", json!({"project":script()})).unwrap();
    for (action, payload) in [
        ("templateList", json!({"owner":"named:other"})),
        ("templateList", json!([])),
        ("templateGet", json!([row["id"]])),
        ("templateSave", json!({"template":valid,"id":row["id"]})),
        ("templateSave", json!({"template":valid,"version":1})),
        (
            "templateSave",
            json!({"template":valid,"id":null,"version":null}),
        ),
        (
            "templateSave",
            json!({"template":valid,"id":row["id"],"version":0}),
        ),
        ("templateSave", json!({"template":valid,"owner":"desktop"})),
        (
            "templateDelete",
            json!({"id":row["id"],"version":1,"owner":"desktop"}),
        ),
        ("templateDelete", json!({"id":row["id"],"version":-1})),
        ("templateExtract", injected),
        (
            "templateBuild",
            json!({"template":valid,"title":"Draft","id":"script"}),
        ),
        ("templateImport", json!({"text":"{}","owner":"desktop"})),
    ] {
        reject(&mut store, action, payload, "invalid");
    }
    let mut extra = valid.clone();
    extra["outline"][0]["notes"] = json!("Unexpected content");
    let mut tuple = valid;
    tuple["outline"][0] = json!(["scene", "Scene 1"]);
    for bad in [extra, tuple, template(&"x".repeat(121))] {
        reject(
            &mut store,
            "templateSave",
            json!({"template":bad}),
            "invalid",
        );
        reject(
            &mut store,
            "templateBuild",
            json!({"template":bad,"title":"Draft"}),
            "invalid",
        );
        reject(
            &mut store,
            "templateImport",
            json!({"text":bad.to_string()}),
            "invalid",
        );
    }
    assert_eq!(store.call("templateGet", get(&row)).unwrap(), row);
    assert_eq!(
        store
            .call("templateList", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn backups_round_trip_templates_and_migrate_only_the_known_pre_library_schema() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("original");
    let old_archive = dir.path().join("old.plotema-backup");
    let next = dir.path().join("migrated");
    let new_archive = dir.path().join("new.plotema-backup");
    let restored = dir.path().join("recovered");
    let mut store = Store::open(&file).unwrap();
    let saved = store.call("save", json!({"project":script()})).unwrap();
    drop(store);
    // Reproduce the previous schema on the test database only.
    Connection::open(&file)
        .unwrap()
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments; DROP TABLE draft_reviews; DROP TABLE response_tests; DROP TABLE writing_targets; DROP TABLE cast_views; DROP TABLE script_collections; DROP TABLE project_templates;",
        )
        .unwrap();
    let old = backup::create(&file, &old_archive).unwrap();
    assert_eq!(backup::verify(&old_archive).unwrap(), old);
    backup::restore(&old_archive, &next, Some(&old.sha256), false).unwrap();
    let mut migrated = Store::open(&next).unwrap();
    assert_eq!(migrated.call("get", json!({"id":"script"})).unwrap(), saved);
    assert_eq!(migrated.call("templateList", json!({})).unwrap(), json!([]));
    let row = create(&mut migrated, "Film");
    let new = backup::create(&next, &new_archive).unwrap();
    assert_eq!(backup::verify(&new_archive).unwrap(), new);
    backup::restore(&new_archive, &restored, Some(&new.sha256), false).unwrap();
    let mut reopened = Store::open(&restored).unwrap();
    assert_eq!(reopened.call("templateGet", get(&row)).unwrap(), row);
    assert_eq!(
        reopened
            .workspace_call(None, "templateList", json!({}))
            .unwrap(),
        json!([])
    );
    Connection::open(&file)
        .unwrap()
        .execute("CREATE TABLE project_templates(id TEXT)", [])
        .unwrap();
    assert_eq!(
        backup::create(&file, &dir.path().join("bad"))
            .unwrap_err()
            .code(),
        "backupInvalid"
    );
}
