use miniz_oxide::deflate::compress_to_vec_zlib;
use plotema_core::{Account, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};

fn script() -> Value {
    json!({
        "id":"p","title":"Harbor","revision":0,"updatedAt":0,
        "characters":[{"id":"a","name":"Ari","color":"#fefefe","description":""}],
        "scenes":[{"id":"s","title":"Dock","heading":"","notes":"","synopsis":"","status":"draft",
            "blocks":[{"id":"line","kind":"dialogue","text":"Wait for me.","speaker":"a"}],
            "choices":[]
        }]
    })
}

fn checkpoint(revision: i64) -> Value {
    json!({"id":"p","revision":revision,"name":"  Table read  ","note":"Cut B\nNew ending","color":"mint"})
}

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn history(db: &mut Store) -> Value {
    call(db, "history", json!({"id":"p"}))
}

#[test]
fn desktop_operations_keep_verified_source_revisions_and_skip_identical_saves() {
    let mut db = Store::open(":memory:").unwrap();
    let first = call(&mut db, "save", json!({"project":script()}));
    let mut second = first.clone();
    second["title"] = json!("Tide");
    let current = call(&mut db, "save", json!({"project":second}));
    let same = db
        .workspace_call(None, "save", json!({"project":current}))
        .unwrap();
    assert_eq!(same, current);
    let mut draft = first;
    draft["scenes"][0]["blocks"][0]["text"] = json!("Go on ahead.");
    call(
        &mut db,
        "mergeApply",
        json!({"project":draft,"latestRevision":2}),
    );
    let restored = call(
        &mut db,
        "restoreText",
        json!({
            "id":"p","revision":3,"fromRevision":1,"lineId":"line"
        }),
    );
    assert_eq!(restored["title"], "Tide");
    assert_eq!(restored["scenes"][0]["blocks"][0]["text"], "Wait for me.");
    call(&mut db, "archive", json!({"id":"p","revision":4}));
    assert_eq!(
        db.call("checkpointCreate", checkpoint(4))
            .unwrap_err()
            .code(),
        "not_found"
    );
    call(&mut db, "unarchive", json!({"id":"p","revision":5}));
    call(
        &mut db,
        "restore",
        json!({"id":"p","revision":6,"fromRevision":3}),
    );
    let rows = history(&mut db);
    let rows = rows.as_array().unwrap();
    assert_eq!(rows.len(), 7);
    for (row, (operation, source)) in rows.iter().rev().zip([
        ("create", None),
        ("save", None),
        ("merge", Some(1)),
        ("restoreText", Some(1)),
        ("archive", None),
        ("unarchive", None),
        ("restore", Some(3)),
    ]) {
        assert_eq!(row["operation"], operation);
        assert_eq!(
            row.get("sourceRevision").map(|v| v.as_i64().unwrap()),
            source
        );
        assert_eq!(row["author"], json!({"kind":"desktop"}));
        assert!(row.get("checkpoint").is_none());
    }
}

#[test]
fn recording_changes_point_to_the_issued_script_even_after_a_later_save() {
    let mut db = Store::open(":memory:").unwrap();
    let mut project = call(&mut db, "save", json!({"project":script()}));
    let session = "67ff1222-92e7-4e31-bd8e-37b4c8ad2744";
    let read = "d4d8e439-01cd-4a95-b3b2-ff17b046da30";
    call(
        &mut db,
        "recordingIssue",
        json!({
            "id":"p","revision":1,"sessionId":session,
            "plan":{"alias":"Port","role":"Voice","brief":"","locale":"","fps":24,"picture":"",
                "reads":[{"readId":read,"lineId":"line","cueId":"","direction":"","listener":"",
                  "variant":"","sync":"free","inTime":"","outTime":""}]}
        }),
    );
    call(
        &mut db,
        "recordingLog",
        json!({
            "id":"p","sessionId":session,"version":1,"readId":read,"action":"pickup","reason":"Timing"
        }),
    );
    project["title"] = json!("New title");
    call(&mut db, "save", json!({"project":project}));
    db.workspace_call(
        None,
        "recordingApply",
        json!({
            "id":"p","sessionId":session,"version":2,"revision":2,"lineIds":["line"]
        }),
    )
    .unwrap();
    let latest = &history(&mut db)[0];
    assert_eq!(latest["operation"], "recording");
    assert_eq!(latest["sourceRevision"], 1);
    assert_eq!(latest["revision"], 3);
    assert_eq!(latest["author"], json!({"kind":"shared"}));
}

#[test]
fn old_revisions_are_unknown_and_can_be_named_without_changing_the_script() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("legacy.db");
    let mut project = script();
    project["revision"] = json!(1);
    project["updatedAt"] = json!(123);
    let original = compress_to_vec_zlib(&serde_json::to_vec(&project).unwrap(), 3);
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TABLE projects(id TEXT PRIMARY KEY,revision INTEGER NOT NULL,archived INTEGER NOT NULL DEFAULT 0);
         CREATE TABLE revisions(id TEXT REFERENCES projects(id),revision INTEGER NOT NULL,
           title TEXT NOT NULL,updated_at INTEGER NOT NULL,document BLOB NOT NULL,PRIMARY KEY(id,revision));
         INSERT INTO projects VALUES('p',1,0);",
    ).unwrap();
    db.execute(
        "INSERT INTO revisions VALUES('p',1,'Harbor',123,?1)",
        [&original],
    )
    .unwrap();
    drop(db);

    let mut first = Store::open(&path).unwrap();
    assert_eq!(
        history(&mut first),
        json!([{
            "revision":1,"title":"Harbor","updatedAt":123,
            "operation":"unknown","author":{"kind":"unknown"}
        }])
    );
    let mut other = Store::open(&path).unwrap();
    project["title"] = json!("Sunrise");
    let head = call(&mut first, "save", json!({"project":project}));
    let mut person = Account {
        username: "writer".into(),
        display_name: "Ari".into(),
        role: Role::Editor,
    };
    let row = first
        .workspace_call(Some(&person), "checkpointCreate", checkpoint(1))
        .unwrap();
    assert_eq!(row["checkpoint"]["name"], "Table read");
    assert_eq!(row["checkpoint"]["note"], "Cut B\nNew ending");
    assert_eq!(row["checkpoint"]["color"], "mint");
    assert!(row["checkpoint"]["createdAt"].as_i64().unwrap() > 0);
    assert_eq!(
        row["checkpoint"]["author"],
        json!({
            "kind":"account","username":"writer","displayName":"Ari"
        })
    );
    assert_eq!(row["author"], json!({"kind":"unknown"}));
    person.display_name = "Different name".into();
    let mut duplicate = checkpoint(1);
    duplicate["name"] = json!("Unrelated");
    assert_eq!(
        other
            .workspace_call(Some(&person), "checkpointCreate", duplicate)
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(call(&mut other, "get", json!({"id":"p"})), head);
    drop((first, other));
    let mut reopened = Store::open(&path).unwrap();
    let rows = history(&mut reopened);
    assert_eq!(rows.as_array().unwrap().len(), 2);
    assert_eq!(rows[1], row);
    assert_eq!(rows[0]["operation"], "save");
    let raw = Connection::open(path).unwrap();
    let bytes: Vec<u8> = raw
        .query_row(
            "SELECT document FROM revisions WHERE revision=1",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(bytes, original);
}

#[test]
fn checkpoints_validate_unicode_bounds_color_and_trusted_fields() {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":script()}));
    for (key, value) in [
        ("name", json!("  ")),
        ("name", json!("A\nB")),
        ("name", json!("𝄞".repeat(81))),
        ("note", json!("語".repeat(501))),
        ("note", json!("Broken\0note")),
        ("color", json!("amber")),
        ("author", json!({"kind":"account","username":"forged"})),
        ("createdAt", json!(0)),
    ] {
        let mut payload = checkpoint(1);
        payload[key] = value;
        assert_eq!(
            db.call("checkpointCreate", payload).unwrap_err().code(),
            "invalid",
            "{key}"
        );
    }
    assert_eq!(
        db.call("checkpointCreate", checkpoint(2))
            .unwrap_err()
            .code(),
        "not_found"
    );
    let mut valid = checkpoint(1);
    valid["name"] = json!("𝄞".repeat(80));
    valid["note"] = json!("語".repeat(500));
    let result = call(&mut db, "checkpointCreate", valid);
    assert_eq!(result["checkpoint"]["name"], "𝄞".repeat(80));
    assert_eq!(result["checkpoint"]["author"], json!({"kind":"desktop"}));
    assert_eq!(history(&mut db), json!([result]));
}

#[test]
fn provenance_failure_rolls_back_the_head_and_snapshot_together() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("history.db");
    let mut db = Store::open(&path).unwrap();
    let head = call(&mut db, "save", json!({"project":script()}));
    let connection = Connection::open(path).unwrap();
    connection
        .execute_batch(
            "CREATE TRIGGER reject_provenance BEFORE INSERT ON revision_provenance
         BEGIN SELECT RAISE(ABORT,'provenance unavailable'); END;",
        )
        .unwrap();
    assert_eq!(
        db.call("archive", json!({"id":"p","revision":1}))
            .unwrap_err()
            .code(),
        "storage"
    );
    assert_eq!(history(&mut db).as_array().unwrap().len(), 1);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), head);
    assert_eq!(call(&mut db, "list", json!({}))[0]["revision"], 1);
}
