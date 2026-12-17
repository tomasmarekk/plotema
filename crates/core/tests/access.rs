use plotema_core::{Account, Error, Role, Store};
use serde_json::{Value, json};
use std::sync::{Arc, Barrier};
use uuid::Uuid;

const ADMIN: usize = 0;
const OWNER: usize = 1;
const WRITER: usize = 2;
const READER: usize = 3;
const OTHER: usize = 4;

fn accounts() -> Vec<Account> {
    [
        ("Studio", Role::Admin),
        ("Lead", Role::Editor),
        ("Writer", Role::Editor),
        ("Reader", Role::Reviewer),
        ("Freelance", Role::Editor),
    ]
    .into_iter()
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: format!("{name} A."),
        role,
    })
    .collect()
}

fn run(store: &mut Store, who: usize, action: &str, payload: Value) -> Result<Value, Error> {
    let users = accounts();
    store.managed_call(&users[who], &users, action, payload)
}

fn call(store: &mut Store, who: usize, action: &str, payload: Value) -> Value {
    run(store, who, action, payload).unwrap_or_else(|e| panic!("{who} {action}: {e}"))
}

fn denied(store: &mut Store, who: usize, action: &str, payload: Value) {
    assert_eq!(
        run(store, who, action, payload).unwrap_err().code(),
        "forbidden",
        "{who} {action}"
    );
}

fn project(id: &str) -> Value {
    json!({"id":id,"revision":0,"updatedAt":0,"title":"The station","characters":[],
        "scenes":[{"id":"s","title":"A whistle","heading":"","synopsis":"","notes":"",
        "status":"draft","blocks":[],"choices":[]}]})
}

fn acl(version: i64) -> Value {
    json!({"id":"p","version":version,"owner":"Lead","members":[
        {"username":"Reader","access":"reviewer"},{"username":"Writer","access":"editor"}
    ]})
}

fn initialize(store: &mut Store) -> Value {
    store.enable_project_access().unwrap();
    call(store, OWNER, "save", json!({"project":project("p")}))
}

fn note() -> Value {
    json!({"id":"p","requestId":Uuid::new_v4().to_string(),"author":"Wrong","authorId":"Studio",
        "anchor":{"kind":"scene","sceneId":"s","targetId":"s","revision":1},
        "body":"Check timing","priority":"normal"})
}

#[test]
fn enrollment_is_persistent_and_closes_legacy_paths_on_already_open_connections() {
    let folder = tempfile::tempdir().unwrap();
    let path = folder.path().join("workspace.db");
    let mut store = Store::open(&path).unwrap();
    let mut old = Store::open(&path).unwrap();
    assert!(!old.is_managed().unwrap());
    denied(&mut old, ADMIN, "list", json!({}));
    let saved = old.call("save", json!({"project":project("p")})).unwrap();
    assert_eq!(old.review_project("p").unwrap(), saved);
    store.enable_project_access().unwrap();
    assert!(old.is_managed().unwrap());
    for (action, payload) in [
        ("list", json!({})),
        ("get", json!({"id":"p"})),
        ("save", json!({"project":saved})),
        ("reviewCreate", note()),
        ("projectAccess", json!({"id":"p"})),
    ] {
        assert_eq!(old.call(action, payload).unwrap_err().code(), "forbidden");
    }
    assert_eq!(old.review_project("p").unwrap_err().code(), "forbidden");
    assert_eq!(call(&mut old, OWNER, "list", json!({})), json!([]));
    assert_eq!(call(&mut old, ADMIN, "get", json!({"id":"p"})), saved);
    assert_eq!(
        call(&mut old, ADMIN, "projectAccess", json!({"id":"p"})),
        json!({"version":0,"owner":null,"accounts":accounts(),"members":[]})
    );
    let first = call(&mut store, ADMIN, "updateProjectAccess", acl(0));
    assert_eq!(first["version"], 1);
    assert_eq!(first["owner"], "Lead");
    drop(store);
    drop(old);
    let mut reopened = Store::open(&path).unwrap();
    assert!(reopened.is_managed().unwrap());
    reopened.enable_project_access().unwrap();
    assert_eq!(
        call(&mut reopened, OWNER, "projectAccess", json!({"id":"p"})),
        first
    );
    assert_eq!(call(&mut reopened, WRITER, "get", json!({"id":"p"})), saved);
    assert_eq!(
        call(&mut reopened, OWNER, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn new_projects_are_private_and_reject_missing_or_ambiguous_principals() {
    let mut store = Store::open(":memory:").unwrap();
    let saved = initialize(&mut store);
    assert_eq!(
        call(&mut store, OWNER, "projectAccess", json!({"id":"p"})),
        json!({"version":1,"owner":"Lead","accounts":accounts(),"members":[]})
    );
    for who in [ADMIN, OWNER] {
        assert_eq!(
            call(&mut store, who, "list", json!({}))[0]["access"],
            "owner"
        );
        assert_eq!(
            call(&mut store, who, "openProject", json!({"id":"p"})),
            json!({"access":"owner","project":saved})
        );
    }
    for who in [READER, WRITER, OTHER] {
        assert_eq!(call(&mut store, who, "list", json!({})), json!([]));
        for id in ["p", "absent"] {
            for action in [
                "get",
                "history",
                "openProject",
                "reviewList",
                "projectAccess",
                "archive",
                "updateProjectAccess",
            ] {
                denied(&mut store, who, action, json!({"id":id}));
            }
        }
        denied(&mut store, who, "save", json!({"project":saved}));
        denied(&mut store, who, "save", json!({"project":project("p")}));
    }
    for who in [OWNER, ADMIN, WRITER, READER] {
        denied(&mut store, who, "unrecognized", json!({}));
    }
    let users = accounts();
    let mut duplicate = accounts();
    duplicate[OTHER].username = "LEAD".into();
    for directory in [&users[1..], &users[2..], &duplicate] {
        assert_eq!(
            store
                .managed_call(&users[OWNER], directory, "list", json!({}))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    let mut stale = users[READER].clone();
    stale.role = Role::Admin;
    assert_eq!(
        store
            .managed_call(&stale, &users, "list", json!({}))
            .unwrap_err()
            .code(),
        "forbidden"
    );
}

#[test]
fn effective_reviewers_only_read_the_head_and_post_attributed_comments() {
    let mut store = Store::open(":memory:").unwrap();
    let saved = initialize(&mut store);
    let mut update = acl(1);
    update["members"][1]["access"] = json!("reviewer");
    call(&mut store, OWNER, "updateProjectAccess", update);
    for who in [WRITER, READER] {
        assert_eq!(
            call(&mut store, who, "list", json!({"archived":false}))[0]["access"],
            "reviewer"
        );
        assert_eq!(call(&mut store, who, "get", json!({"id":"p"})), saved);
        assert_eq!(
            call(&mut store, who, "openProject", json!({"id":"p"})),
            json!({"project":saved,"access":"reviewer"})
        );
        for extra in [
            json!({"id":"p","revision":1}),
            json!({"id":"p","revision":null}),
            json!({"id":"p","old":true}),
        ] {
            denied(&mut store, who, "get", extra);
        }
        for action in [
            "reviewUpdate",
            "history",
            "archive",
            "restore",
            "unarchive",
            "projectAccess",
            "updateProjectAccess",
        ] {
            denied(&mut store, who, action, json!({"id":"p","threadId":1}));
        }
        for action in [
            "save",
            "play",
            "validate",
            "analyze",
            "export",
            "translations",
            "worldCsv",
        ] {
            denied(
                &mut store,
                who,
                action,
                json!({"project":saved,"format":"json"}),
            );
        }
    }
    denied(&mut store, READER, "list", json!({"archived":true}));
    denied(
        &mut store,
        READER,
        "import",
        json!({"format":"json","text":saved.to_string()}),
    );
    denied(
        &mut store,
        READER,
        "save",
        json!({"project":project("new")}),
    );
    assert_eq!(
        call(&mut store, WRITER, "reviewCreate", note()),
        json!({"threadId":1})
    );
    let reply =
        json!({"id":"p","threadId":1,"body":"Agreed","requestId":Uuid::new_v4().to_string()});
    call(&mut store, READER, "reviewReply", reply);
    let report = call(&mut store, READER, "reviewList", json!({"id":"p"}));
    assert_eq!(report["access"], "reviewer");
    let events = &report["threads"][0]["events"];
    assert_eq!(events[0]["authorId"], "Writer");
    assert_eq!(events[0]["author"], "Writer A.");
    assert_eq!(events[1]["authorId"], "Reader");
    let poll = json!({"id":"p","since":2});
    assert_eq!(
        call(&mut store, WRITER, "reviewList", poll.clone()),
        json!({"access":"reviewer","revision":1,"version":2})
    );
    call(&mut store, OWNER, "updateProjectAccess", acl(2));
    assert_eq!(
        call(&mut store, WRITER, "reviewList", poll),
        json!({"access":"editor","revision":1,"version":2})
    );
    call(
        &mut store,
        WRITER,
        "reviewUpdate",
        json!({"id":"p","threadId":1,"version":2,
        "action":"resolve","requestId":Uuid::new_v4().to_string()}),
    );
    assert_eq!(
        call(&mut store, OWNER, "reviewList", json!({"id":"p"}))["threads"][0]["resolved"],
        true
    );
}

#[test]
fn editors_can_restore_and_copy_but_never_inherit_grants_or_manage_the_original() {
    let mut store = Store::open(":memory:").unwrap();
    let first = initialize(&mut store);
    let permissions = call(&mut store, OWNER, "updateProjectAccess", acl(1));
    denied(&mut store, WRITER, "projectAccess", json!({"id":"p"}));
    denied(&mut store, WRITER, "updateProjectAccess", acl(2));
    denied(
        &mut store,
        WRITER,
        "archive",
        json!({"id":"p","revision":1}),
    );
    let mut edited = first.clone();
    edited["title"] = json!("Rewritten");
    let second = call(&mut store, WRITER, "save", json!({"project":edited}));
    assert_eq!(second["revision"], 2);
    assert_eq!(
        call(&mut store, WRITER, "get", json!({"id":"p","revision":1})),
        first
    );
    let restored = call(
        &mut store,
        WRITER,
        "restore",
        json!({"id":"p","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["title"], first["title"]);
    assert_eq!(restored["revision"], 3);
    assert_eq!(
        call(&mut store, WRITER, "history", json!({"id":"p"}))
            .as_array()
            .unwrap()
            .len(),
        3
    );
    assert_eq!(
        call(&mut store, OWNER, "projectAccess", json!({"id":"p"})),
        permissions
    );
    let text = call(
        &mut store,
        WRITER,
        "export",
        json!({"project":restored,"format":"json"}),
    );
    assert_eq!(
        serde_json::from_str::<Value>(text.as_str().unwrap()).unwrap(),
        restored
    );
    assert!(!text.as_str().unwrap().contains("Lead"));
    let copy = call(
        &mut store,
        WRITER,
        "import",
        json!({"format":"json","text":text}),
    );
    let copy_id = &copy["id"];
    assert_eq!(
        call(&mut store, WRITER, "validate", json!({"project":copy})),
        Value::Null
    );
    call(&mut store, WRITER, "save", json!({"project":copy}));
    assert_eq!(
        call(&mut store, WRITER, "projectAccess", json!({"id":copy_id})),
        json!({"version":1,"owner":"Writer","accounts":accounts(),"members":[]})
    );
    denied(&mut store, OWNER, "get", json!({"id":copy_id}));
    denied(&mut store, OWNER, "save", json!({"id":"p","project":copy}));
    denied(
        &mut store,
        OWNER,
        "get",
        json!({"id":copy_id,"project":restored}),
    );
    let mut forged = restored;
    forged["owner"] = json!("Writer");
    assert_eq!(
        run(&mut store, WRITER, "save", json!({"project":forged}))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn owner_transfer_is_explicit_and_never_promotes_a_workspace_reviewer() {
    let mut store = Store::open(":memory:").unwrap();
    initialize(&mut store);
    let baseline = call(&mut store, OWNER, "projectAccess", json!({"id":"p"}));
    for (field, bad) in [
        ("owner", json!("lead")),
        ("owner", json!("unknown")),
        ("owner", json!("Reader")),
        ("members", json!([{"username":"Missing","access":"editor"}])),
        (
            "members",
            json!([{"username":"writer","access":"reviewer"}]),
        ),
        ("members", json!([{"username":"Lead","access":"reviewer"}])),
        ("members", json!([{"username":"Studio","access":"editor"}])),
        ("members", json!([{"username":"Reader","access":"editor"}])),
        ("members", json!([{"username":"Writer","access":"owner"}])),
        ("members", json!([{"username":"Writer","access":"admin"}])),
        (
            "members",
            json!([{"username":"Writer","access":"editor"},{"username":"Writer","access":"reviewer"}]),
        ),
        ("actor", json!({"role":"admin"})),
    ] {
        let mut bad_update = acl(1);
        bad_update[field] = bad;
        assert_eq!(
            run(&mut store, OWNER, "updateProjectAccess", bad_update)
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let mut clear = acl(1);
    clear["owner"] = Value::Null;
    denied(&mut store, OWNER, "updateProjectAccess", clear.clone());
    clear.as_object_mut().unwrap().remove("owner");
    assert_eq!(
        run(&mut store, ADMIN, "updateProjectAccess", clear)
            .unwrap_err()
            .code(),
        "invalid"
    );
    assert_eq!(
        call(&mut store, OWNER, "projectAccess", json!({"id":"p"})),
        baseline
    );
    let transfer = json!({"id":"p","version":1,"owner":"Writer","members":[{"username":"Lead","access":"editor"}]});
    let result = call(&mut store, OWNER, "updateProjectAccess", transfer);
    assert_eq!(result["version"], 2);
    assert_eq!(result["owner"], "Writer");
    assert_eq!(
        call(&mut store, OWNER, "list", json!({}))[0]["access"],
        "editor"
    );
    denied(&mut store, OWNER, "projectAccess", json!({"id":"p"}));
    let transfer = json!({"id":"p","version":2,"owner":"Studio","members":[]});
    call(&mut store, WRITER, "updateProjectAccess", transfer);
    denied(&mut store, WRITER, "openProject", json!({"id":"p"}));
    let clear = json!({"id":"p","version":3,"owner":null,"members":[]});
    let result = call(&mut store, ADMIN, "updateProjectAccess", clear);
    assert!(result["owner"].is_null());
    assert_eq!(result["version"], 4);
    assert_eq!(call(&mut store, OWNER, "list", json!({})), json!([]));
}

#[test]
fn missing_names_remain_visible_to_clean_up_and_role_downgrades_take_effect_immediately() {
    let mut store = Store::open(":memory:").unwrap();
    let script = initialize(&mut store);
    call(&mut store, OWNER, "updateProjectAccess", acl(1));
    let mut changed = accounts();
    changed[WRITER].username = "writer".into();
    changed[OWNER].username = "NewLead".into();
    changed.remove(READER);
    let acl = store
        .managed_call(
            &changed[ADMIN],
            &changed,
            "projectAccess",
            json!({"id":"p"}),
        )
        .unwrap();
    assert_eq!(acl["owner"], "Lead");
    assert_eq!(acl["members"].as_array().unwrap().len(), 2);
    assert_eq!(acl["accounts"], json!(changed));
    for actor in [&changed[OWNER], &changed[WRITER]] {
        assert_eq!(
            store
                .managed_call(actor, &changed, "list", json!({}))
                .unwrap(),
            json!([])
        );
    }
    let mut demoted = accounts();
    demoted[WRITER].role = Role::Reviewer;
    demoted[OWNER].role = Role::Reviewer;
    for actor in [&demoted[OWNER], &demoted[WRITER]] {
        for action in ["list", "openProject", "reviewList"] {
            let args = if action == "list" {
                json!({})
            } else {
                json!({"id":"p"})
            };
            let out = store.managed_call(actor, &demoted, action, args).unwrap();
            let rights = if action == "list" {
                &out[0]["access"]
            } else {
                &out["access"]
            };
            assert_eq!(rights, "reviewer");
        }
        for action in [
            "archive",
            "save",
            "updateProjectAccess",
            "history",
            "reviewUpdate",
        ] {
            assert_eq!(
                store
                    .managed_call(actor, &demoted, action, json!({"id":"p","project":script}))
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    let cleanup = json!({"id":"p","version":2,"owner":"NewLead","members":[]});
    let updated = store
        .managed_call(&changed[ADMIN], &changed, "updateProjectAccess", cleanup)
        .unwrap();
    assert_eq!(updated["owner"], "NewLead");
    assert_eq!(updated["members"], json!([]));
    denied(&mut store, OWNER, "openProject", json!({"id":"p"}));
    denied(&mut store, WRITER, "openProject", json!({"id":"p"}));
}

#[test]
fn archival_and_revocation_hide_open_scripts_and_review_polls_on_other_connections() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("db");
    let mut store = Store::open(&file).unwrap();
    initialize(&mut store);
    call(&mut store, OWNER, "updateProjectAccess", acl(1));
    let mut other = Store::open(&file).unwrap();
    call(&mut other, READER, "reviewCreate", note());
    call(&mut store, OWNER, "archive", json!({"id":"p","revision":1}));
    for who in [ADMIN, OWNER, WRITER, READER] {
        assert_eq!(call(&mut other, who, "list", json!({})), json!([]));
        denied(&mut other, who, "openProject", json!({"id":"p"}));
        denied(&mut other, who, "reviewList", json!({"id":"p","since":1}));
    }
    for who in [OWNER, ADMIN] {
        assert_eq!(
            call(&mut other, who, "list", json!({"archived":true}))[0]["access"],
            "owner"
        );
    }
    assert_eq!(
        call(&mut other, WRITER, "list", json!({"archived":true})),
        json!([])
    );
    for who in [WRITER, READER] {
        denied(&mut other, who, "get", json!({"id":"p"}));
        denied(&mut other, who, "unarchive", json!({"id":"p","revision":2}));
    }
    let script = call(
        &mut store,
        ADMIN,
        "unarchive",
        json!({"id":"p","revision":2}),
    );
    assert_eq!(
        call(&mut other, WRITER, "openProject", json!({"id":"p"}))["project"],
        script
    );
    let before = call(&mut other, WRITER, "reviewList", json!({"id":"p"}));
    assert_eq!(before["version"], 1);
    call(
        &mut store,
        OWNER,
        "updateProjectAccess",
        json!({"id":"p","version":2,"owner":"Lead","members":[]}),
    );
    denied(&mut other, WRITER, "save", json!({"project":script}));
    denied(
        &mut other,
        WRITER,
        "reviewList",
        json!({"id":"p","since":1}),
    );
    denied(&mut other, READER, "reviewCreate", note());
    denied(&mut other, READER, "get", json!({"id":"p"}));
    assert_eq!(
        call(&mut store, OWNER, "reviewList", json!({"id":"p"}))["threads"],
        before["threads"]
    );
}

#[test]
fn concurrent_access_changes_have_one_winner_and_do_not_advance_the_script() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("db");
    let mut store = Store::open(&file).unwrap();
    let initial = initialize(&mut store);
    let barrier = Arc::new(Barrier::new(2));
    let handles = [OWNER, ADMIN].map(|actor| {
        let mut tx = Store::open(&file).unwrap();
        let barrier = barrier.clone();
        std::thread::spawn(move || {
            let mut payload = acl(1);
            if actor == ADMIN {
                payload["members"] = json!([]);
            }
            barrier.wait();
            run(&mut tx, actor, "updateProjectAccess", payload)
        })
    });
    let mut results = handles.map(|h| h.join().unwrap());
    results.sort_by_key(Result::is_err);
    let [success, failure] = results;
    let winner = success.unwrap();
    assert_eq!(winner["version"], 2);
    assert_eq!(failure.unwrap_err().code(), "conflict");
    assert_eq!(
        call(&mut store, ADMIN, "projectAccess", json!({"id":"p"})),
        winner
    );
    assert_eq!(call(&mut store, ADMIN, "get", json!({"id":"p"})), initial);
}

#[test]
fn creation_and_permission_replacement_are_atomic_on_storage_failure() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("db");
    let mut store = Store::open(&file).unwrap();
    store.enable_project_access().unwrap();
    let raw = rusqlite::Connection::open(&file).unwrap();
    raw.execute_batch(
        "CREATE TRIGGER stop_owner BEFORE INSERT ON project_access
        BEGIN SELECT RAISE(ABORT, 'prevent ownership'); END;",
    )
    .unwrap();
    assert_eq!(
        run(&mut store, OWNER, "save", json!({"project":project("p")}))
            .unwrap_err()
            .code(),
        "storage"
    );
    assert_eq!(call(&mut store, ADMIN, "list", json!({})), json!([]));
    raw.execute_batch("DROP TRIGGER stop_owner;").unwrap();
    initialize(&mut store);
    let initial = call(&mut store, OWNER, "updateProjectAccess", acl(1));
    raw.execute_batch(
        "CREATE TRIGGER stop_member BEFORE INSERT ON project_members
        BEGIN SELECT RAISE(ABORT, 'prevent membership'); END;",
    )
    .unwrap();
    let change = json!({"id":"p","version":2,"owner":"Writer","members":[{"username":"Lead","access":"editor"}]});
    assert_eq!(
        run(&mut store, ADMIN, "updateProjectAccess", change)
            .unwrap_err()
            .code(),
        "storage"
    );
    assert_eq!(
        call(&mut store, OWNER, "projectAccess", json!({"id":"p"})),
        initial
    );
}

#[test]
fn mismatched_snapshot_cannot_redirect_a_read_or_restore_to_another_project() {
    let folder = tempfile::tempdir().unwrap();
    let file = folder.path().join("db");
    let mut store = Store::open(&file).unwrap();
    initialize(&mut store);
    let other = call(
        &mut store,
        OTHER,
        "save",
        json!({"project":project("other")}),
    );
    let raw = rusqlite::Connection::open(&file).unwrap();
    raw.execute("UPDATE revisions SET document = (SELECT document FROM revisions WHERE id='other') WHERE id='p'",[]).unwrap();
    for action in ["get", "openProject", "restore"] {
        let request = if action == "restore" {
            json!({"id":"p","revision":1,"fromRevision":1})
        } else {
            json!({"id":"p"})
        };
        assert_eq!(
            run(&mut store, OWNER, action, request).unwrap_err().code(),
            "storage"
        );
    }
    assert_eq!(call(&mut store, OTHER, "get", json!({"id":"other"})), other);
}

#[test]
fn scene_saves_recheck_current_editor_membership_and_project_scope() {
    let mut store = Store::open(":memory:").unwrap();
    let first = initialize(&mut store);
    let mut scene = first["scenes"][0].clone();
    scene["notes"] = json!("For the director.");
    let mut input = json!({"id":"p","revision":1,"scenes":[scene]});
    denied(&mut store, WRITER, "saveScenes", input.clone());
    call(&mut store, OWNER, "updateProjectAccess", acl(1));
    denied(&mut store, READER, "saveScenes", input.clone());
    denied(&mut store, OTHER, "saveScenes", input.clone());
    assert_eq!(
        call(&mut store, WRITER, "saveScenes", input.clone())["revision"],
        2
    );
    let mut access = acl(2);
    access["members"][1]["access"] = json!("reviewer");
    call(&mut store, OWNER, "updateProjectAccess", access);
    input["reconcile"] = json!(true);
    denied(&mut store, WRITER, "saveScenes", input.clone());
    denied(&mut store, OTHER, "saveScenes", input.clone());
    input["revision"] = json!(2);
    input["scenes"][0]["notes"] = json!("No longer allowed");
    denied(&mut store, WRITER, "saveScenes", input);
    let saved = call(&mut store, OWNER, "get", json!({"id":"p"}));
    assert_eq!(saved["scenes"][0], scene);
}

#[test]
fn script_pages_recheck_membership_for_every_request() {
    let mut store = Store::open(":memory:").unwrap();
    initialize(&mut store);
    call(&mut store, OWNER, "updateProjectAccess", acl(1));
    let page = json!({"id":"p","revision":1});
    let scene = json!({"id":"p","revision":1,"position":0,"sceneId":"s"});
    let search = json!({"id":"p","text":true,"query":"a"});
    for (action, data) in [
        ("scriptPage", &page),
        ("scriptScene", &scene),
        ("scriptPage", &search),
    ] {
        call(&mut store, WRITER, action, data.clone());
        denied(&mut store, OTHER, action, data.clone());
        denied(&mut store, READER, action, data.clone());
    }
    let mut membership = acl(2);
    membership["members"] = json!([]);
    call(&mut store, OWNER, "updateProjectAccess", membership);
    denied(&mut store, WRITER, "scriptPage", page);
    denied(&mut store, WRITER, "scriptPage", search);
    denied(&mut store, WRITER, "scriptScene", scene);
}

#[test]
fn page_edits_require_current_write_access() {
    let mut store = Store::open(":memory:").unwrap();
    initialize(&mut store);
    call(&mut store, OWNER, "updateProjectAccess", acl(1));
    let mut head = call(&mut store, OWNER, "get", json!({"id":"p"}));
    head["scenes"][0]["blocks"] = json!([{"id":"a","kind":"action","speaker":"","text":"Dusk."}]);
    call(&mut store, OWNER, "save", json!({"project":head}));
    let mut edit = json!({"id":"p","position":0,"revision":2,"sceneId":"s","lineId":"a","text":"Night falls."});
    denied(&mut store, OTHER, "saveParagraph", edit.clone());
    denied(&mut store, READER, "saveParagraph", edit.clone());
    let saved = call(&mut store, WRITER, "saveParagraph", edit.clone());
    assert_eq!(saved["revision"], 3);
    assert_eq!(saved["scene"]["blocks"][0]["text"], "Night falls.");
    let mut membership = acl(2);
    membership["members"] = json!([]);
    call(&mut store, OWNER, "updateProjectAccess", membership);
    edit["revision"] = json!(3);
    edit["text"] = json!("Morning.");
    denied(&mut store, WRITER, "saveParagraph", edit);
    let head = call(&mut store, OWNER, "get", json!({"id":"p"}));
    assert_eq!(head["revision"], 3);
    assert_eq!(head["scenes"][0], saved["scene"]);
}
