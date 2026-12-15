use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const REPORT: &str = "castPresence";

fn script(id: &str) -> Value {
    json!({
        "id":id,"revision":0,"updatedAt":0,"title":"Night crossing",
        "characters":[{"id":"carrier","name":"Rue","description":"Confidential alias","color":"#bbeda0"}],
        "variables":[{"id":"paid","name":"Ticket paid","description":"","kind":"switch","initial":0}],
        "scenes":[
            {"id":"office","title":"The office","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[],"choices":[]},
            {"id":"dock","title":"The dock","heading":"","synopsis":"","notes":"Confidential notes","status":"draft",
             "blocks":[{"id":"welcome","kind":"dialogue","speaker":"carrier","text":"Confidential words."}],
             "choices":[
                {"id":"signal","target":"dock","label":"Ring","condition":"cleared","effect":"","once":true},
                {"id":"board","target":"boat","label":"Board","condition":"","effect":"",
                 "prior":{"mode":"all","tests":[{"choice":"signal","taken":true}]},
                 "logic":{"mode":"all","tests":[{"variable":"paid","op":"eq","value":1}],"effects":[]}}
             ]},
            {"id":"boat","title":"The boat","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[],"choices":[]}
        ]
    })
}

fn capture() -> Value {
    json!({"id":"film","revision":1,"name":"Confidential route","notes":"Confidential checklist",
        "route":{"start":"dock","path":["signal","board"],"initial":["cleared"],"initialValues":{"paid":1}}})
}

fn setup(db: &mut Store) -> Value {
    db.call("save", json!({"project":script("film")})).unwrap();
    db.call("storyTestSave", capture()).unwrap()
}

fn head(revision: i64) -> Value {
    json!({"id":"film","revision":revision})
}

fn selected(revision: i64, case: &Value) -> Value {
    json!({"id":"film","revision":revision,"test":{"testId":case["testId"],"version":case["version"]}})
}

#[test]
fn desktop_reports_use_saved_inputs_retain_repeat_visits_and_leave_history_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("presence.db");
    let case = setup(&mut Store::open(&path).unwrap());
    let mut db = Store::open(&path).unwrap();
    let before = db.call("history", json!({"id":"film"})).unwrap();
    let script = db.call(REPORT, head(1)).unwrap();
    assert_eq!(script["revision"], 1);
    assert_eq!(script["visits"], json!(["office", "dock", "boat"]));
    assert!(script.get("result").is_none());
    let route = db.call(REPORT, selected(1, &case)).unwrap();
    assert_eq!(route["revision"], 1);
    assert_eq!(route["visits"], json!(["dock", "dock", "boat"]));
    assert_eq!(
        route["result"],
        json!({"passed":true,"steps":2,"sceneId":"boat","status":"ending"})
    );
    for report in [script, route] {
        assert!(!report.to_string().contains("Confidential"));
        for key in ["baseline", "author", "route", "project", "test", "notes"] {
            assert!(report.get(key).is_none());
        }
    }
    assert_eq!(db.call("history", json!({"id":"film"})).unwrap(), before);
    assert_eq!(db.call("storyTestList", head(1)).unwrap(), json!([case]));
}

#[test]
fn visit_trace_follows_current_draft_even_if_saved_expectations_fail() {
    let mut db = Store::open(":memory:").unwrap();
    let case = setup(&mut db);
    let mut doc = db.call("get", json!({"id":"film"})).unwrap();
    for (revision, destination, condition, visits, code) in [
        (2, "office", "", vec!["dock", "dock", "office"], "scene"),
        (3, "boat", "cancelled", vec!["dock", "dock"], "locked"),
        (4, "boat", "", vec![], "start"),
    ] {
        doc["scenes"][1]["choices"][1]["target"] = json!(destination);
        doc["scenes"][1]["choices"][1]["condition"] = json!(condition);
        if revision == 4 {
            doc["scenes"].as_array_mut().unwrap().remove(1);
        }
        doc = db.call("save", json!({"project":doc})).unwrap();
        let request = selected(revision, &case);
        let report = db.call(REPORT, request.clone()).unwrap();
        let run = db
            .call(
                "storyTestRun",
                json!({
                    "id":"film","revision":revision,"tests":[request["test"]]
                }),
            )
            .unwrap();
        let mut current = run["results"][0].clone();
        current.as_object_mut().unwrap().remove("testId");
        assert_eq!(report["result"], current);
        assert_eq!(report["result"]["passed"], false);
        assert_eq!(report["result"]["first"]["code"], code);
        assert_eq!(report["visits"], json!(visits));
        assert_eq!(report["revision"], revision);
    }
}

#[test]
fn rejects_route_injection_positional_selectors_and_invalid_versions() {
    let mut db = Store::open(":memory:").unwrap();
    let case = setup(&mut db);
    for malformed in [
        json!(["film", 1]),
        json!({"project":script("film")}),
        json!({"id":"film","revision":0}),
        json!({"id":"film","revision":1.0}),
        json!({"id":"film","revision":1,"project":script("other")}),
        json!({"id":"film","revision":1,"visits":["boat"]}),
        json!({"id":"film","revision":1,"route":capture()["route"]}),
        json!({"id":"film","revision":1,"test":null}),
        json!({"id":"film","revision":1,"test":[case["testId"],1]}),
        json!({"id":"film","revision":1,"test":case}),
        json!({"id":"film","revision":1,"test":{"testId":case["testId"]}}),
        json!({"id":"film","revision":1,"test":{"testId":case["testId"],"version":0}}),
        json!({"id":"film","revision":1,"test":{"testId":"bad id","version":1}}),
        json!({"id":"film","revision":1,"test":{"testId":case["testId"],"version":1,"id":"other"}}),
    ] {
        assert_eq!(
            db.call(REPORT, malformed.clone()).unwrap_err().code(),
            "invalid",
            "{malformed}"
        );
    }
}

#[test]
fn selectors_require_current_revision_and_exact_case_version_in_the_same_project() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("shared.db");
    let mut other = Store::open(&path).unwrap();
    let mut db = Store::open(&path).unwrap();
    let case = setup(&mut db);
    db.call("save", json!({"project":script("another")}))
        .unwrap();
    let mut wrong = selected(1, &case);
    wrong["id"] = json!("another");
    assert_eq!(other.call(REPORT, wrong).unwrap_err().code(), "conflict");
    let next = db
        .call(
            "storyTestUpdate",
            json!({"id":"film","revision":1,
        "testId":case["testId"],"version":1,"name":"New title","notes":"","recapture":false}),
        )
        .unwrap();
    assert_eq!(
        other.call(REPORT, selected(1, &case)).unwrap_err().code(),
        "conflict"
    );
    let mut doc = db.call("get", json!({"id":"film"})).unwrap();
    doc["title"] = json!("The departure");
    db.call("save", json!({"project":doc})).unwrap();
    for stale in [head(1), selected(1, &next)] {
        assert_eq!(other.call(REPORT, stale).unwrap_err().code(), "conflict");
    }
    assert_eq!(
        other.call(REPORT, selected(2, &next)).unwrap()["result"]["passed"],
        true
    );
    db.call(
        "storyTestDelete",
        json!({"id":"film","revision":2,
        "testId":case["testId"],"version":next["version"]}),
    )
    .unwrap();
    assert_eq!(
        other.call(REPORT, selected(2, &next)).unwrap_err().code(),
        "conflict"
    );
}

fn people() -> [Account; 5] {
    [
        ("studio", Role::Admin),
        ("owner", Role::Editor),
        ("writer", Role::Editor),
        ("review", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: format!("Confidential {name}"),
        role,
    })
}

#[test]
fn legacy_server_modes_allow_writers_but_deny_reviewers_and_archived_projects() {
    let mut db = Store::open(":memory:").unwrap();
    let users = people();
    let case = setup(&mut db);
    for request in [head(1), selected(1, &case)] {
        let local = db.call(REPORT, request.clone()).unwrap();
        for caller in [None, Some(&users[2])] {
            assert_eq!(
                db.workspace_call(caller, REPORT, request.clone()).unwrap(),
                local
            );
        }
        assert_eq!(
            db.workspace_call(Some(&users[3]), REPORT, request)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.call("archive", head(1)).unwrap();
    for request in [head(2), selected(2, &case)] {
        assert_eq!(
            db.workspace_call(None, REPORT, request).unwrap_err().code(),
            "not_found"
        );
    }
}

#[test]
fn managed_checks_project_scopes_even_after_downgrade_and_revocation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("managed.db");
    let mut other = Store::open(&path).unwrap();
    let mut owner = Store::open(&path).unwrap();
    let users = people();
    owner.enable_project_access().unwrap();
    owner
        .managed_call(&users[1], &users, "save", json!({"project":script("film")}))
        .unwrap();
    let case = owner
        .managed_call(&users[1], &users, "storyTestSave", capture())
        .unwrap();
    for (version, access) in [(1, Some("editor")), (2, Some("reviewer")), (3, None)] {
        let mut members = vec![json!({"username":"review","access":"reviewer"})];
        if let Some(role) = access {
            members.push(json!({"username":"writer","access":role}));
        }
        owner
            .managed_call(
                &users[1],
                &users,
                "updateProjectAccess",
                json!({
                    "id":"film","owner":"owner","version":version,"members":members
                }),
            )
            .unwrap();
        for request in [head(1), selected(1, &case)] {
            for (i, user) in users.iter().enumerate() {
                let report = other.managed_call(user, &users, REPORT, request.clone());
                if i < 2 || (i == 2 && access == Some("editor")) {
                    assert_eq!(report.unwrap()["revision"], 1);
                } else {
                    assert_eq!(report.unwrap_err().code(), "forbidden");
                }
            }
            assert_eq!(
                other.call(REPORT, request.clone()).unwrap_err().code(),
                "forbidden"
            );
            assert_eq!(
                other
                    .workspace_call(None, REPORT, request)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    owner
        .managed_call(&users[1], &users, "archive", head(1))
        .unwrap();
    for request in [head(2), selected(2, &case)] {
        for user in &users[..2] {
            assert_eq!(
                other
                    .managed_call(user, &users, REPORT, request.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
}
