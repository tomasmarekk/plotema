use plotema_core::{Account, Error, Role, Store, backup};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::io::Cursor;
use tempfile::tempdir;

fn story() -> Vec<Value> {
    vec![
        json!({"format":"plotema-script/1","sceneCount":2,
         "project":{"id":"harbor","revision":0,"updatedAt":0,"scenes":[],
          "title":"A missing ferry","characters":[{"id":"ren","name":"Ren","color":"#063fff","description":""}]}}),
        json!({"id":"pier","title":"The pier","status":"review","heading":"","notes":"","synopsis":"",
         "blocks":[{"id":"one","kind":"dialogue","speaker":"ren","text":"Wait here.",
          "meta":{"voice":"recorded","translations":{"it":{"text":"Aspetta.","status":"final"}}}}],
         "choices":[{"id":"c","target":"inn","label":"Enter","condition":"","effect":"",
          "translations":{"it":{"text":"Entra","status":"final"}}}]}),
        json!({"id":"inn","title":"The inn","status":"draft","heading":"","notes":"","synopsis":"",
         "blocks":[{"id":"two","kind":"action","speaker":"","text":"A storm begins."}],"choices":[]}),
    ]
}

fn stream(rows: &[Value]) -> Cursor<Vec<u8>> {
    Cursor::new(
        rows.iter()
            .map(Value::to_string)
            .collect::<Vec<_>>()
            .join("\r\n")
            .into_bytes(),
    )
}

fn export(store: &Store) -> Vec<Value> {
    let mut data = Vec::new();
    let n = store.export_paged("harbor", None, &mut data).unwrap();
    assert_eq!(data.iter().filter(|&&b| b == b'\n').count(), n + 1);
    String::from_utf8(data)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect()
}

fn edit() -> Value {
    json!({"id":"harbor","position":0,"sceneId":"pier","lineId":"one","revision":1,"text":"Keep watch."})
}

#[test]
fn paged_import_search_edit_backup_and_round_trip_preserve_content() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("workspace.db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = story();
    rows[1]["notes"] = json!("a".repeat(3_400_000));
    rows[0]["sceneCount"] = json!(3);
    rows.push(json!({"id":"tide","title":"New tide","status":"draft","heading":"","notes":"b".repeat(3_400_000),"synopsis":"","blocks":[],"choices":[]}));
    for n in 0..35 {
        rows[2]["blocks"][0]["meta"]["translations"][format!("en-{n}")] =
            json!({"text":"t".repeat(55_000),"status":"review"});
    }
    assert!(stream(&rows).get_ref().len() > 8 * 1024 * 1024);
    assert_eq!(store.import_paged(stream(&rows)).unwrap(), "harbor");
    assert_eq!(store.call("list", json!({})).unwrap()[0]["paged"], true);
    assert!(matches!(
        store.call("get", json!({"id":"harbor"})),
        Err(Error::Invalid(_))
    ));
    assert_eq!(export(&store), rows);
    drop(store);
    let mut store = Store::open(&path).unwrap();
    let results = store
        .call(
            "scriptPage",
            json!({"id":"harbor","query":"wait","text":true}),
        )
        .unwrap();
    assert_eq!(results["rows"][0]["line"]["id"], "one");
    let ack = store.call("saveParagraph", edit()).unwrap();
    assert_eq!(ack["revision"], 2);
    assert!(matches!(
        store.call("saveParagraph", edit()),
        Err(Error::Conflict)
    ));
    let b = &mut rows[1]["blocks"][0];
    b["text"] = json!("Keep watch.");
    b["meta"]["voice"] = json!("pickup");
    b["meta"]["translations"]["it"]["status"] = json!("review");
    assert_eq!(export(&store), rows);
    let mut stale = Vec::new();
    assert!(matches!(
        store.export_paged("harbor", Some(1), &mut stale),
        Err(Error::Conflict)
    ));
    assert!(stale.is_empty());
    let events = store
        .call(
            "lineHistory",
            json!({"id":"harbor","lineId":"one","revision":2}),
        )
        .unwrap();
    assert_eq!(events["entries"].as_array().unwrap().len(), 2);
    drop(store);
    let file = tmp.path().join("backup");
    let copy = tmp.path().join("copy.db");
    let report = backup::create(&path, &file).unwrap();
    assert_eq!(report.revisions, 2);
    backup::restore(&file, &copy, Some(&report.sha256), false).unwrap();
    assert_eq!(export(&Store::open(copy).unwrap()), rows);
    let mut other = Store::open(":memory:").unwrap();
    other.import_paged(stream(&rows)).unwrap();
    assert_eq!(export(&other), rows);
}

#[test]
fn late_import_errors_roll_back_the_head_directory_and_line_history() {
    let mut store = Store::open(":memory:").unwrap();
    for case in 0..10 {
        let mut rows = story();
        match case {
            0 => rows[0]["sceneCount"] = json!(3),
            1 => rows[0]["sceneCount"] = json!(1),
            2 => rows[2]["blocks"][0]["id"] = json!("one"),
            3 => rows[2]["id"] = json!("pier"),
            4 => rows[2]["blocks"][0]["speaker"] = json!("unknown"),
            5 => rows[1]["choices"][0]["target"] = json!("unknown"),
            6 => rows[1]["choices"][0]["translations"]["it"]["text"] = json!("x".repeat(65537)),
            7 => {
                rows[1]["blocks"][0]["meta"]["translations"]["IT"] =
                    json!({"text":"Duplicate","status":"draft"})
            }
            8 => rows[2]["notes"] = json!("x".repeat(4 * 1024 * 1024)),
            _ => {
                rows[0]["project"]["assets"] = json!([{"id":"a","name":"Radio","description":"","hash":"a".repeat(64),"mime":"audio/wav","bytes":200}])
            }
        }
        assert!(store.import_paged(stream(&rows)).is_err(), "case {case}");
        assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
    }
    store.import_paged(stream(&story())).unwrap();
    assert!(matches!(
        store.import_paged(stream(&story())),
        Err(Error::Conflict)
    ));
    assert_eq!(export(&store), story());
}

#[test]
fn a_broken_group_blocks_other_edits_backups_and_export() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&story())).unwrap();
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions)",[]).unwrap();
    assert!(matches!(
        store.call("saveParagraph", edit()),
        Err(Error::Corrupt)
    ));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    assert!(store.export_paged("harbor", None, Vec::new()).is_err());
    let out = tmp.path().join("invalid");
    assert!(backup::create(&path, &out).is_err());
    assert!(!out.exists());
}

#[test]
fn local_transfer_never_bypasses_managed_workspace_access() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    store.enable_project_access().unwrap();
    assert!(matches!(
        store.export_paged("harbor", None, Vec::new()),
        Err(Error::Forbidden)
    ));
    assert!(matches!(
        store.import_paged(stream(&story())),
        Err(Error::Forbidden)
    ));
    let users = [("Admin", Role::Admin), ("Writer", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    assert_eq!(
        store
            .managed_call(&users[0], &users, "list", json!({}))
            .unwrap()[0]["paged"],
        true
    );
    assert_eq!(
        store
            .managed_call(&users[1], &users, "list", json!({}))
            .unwrap(),
        json!([])
    );
    assert!(matches!(
        store.managed_call(&users[1], &users, "saveParagraph", edit()),
        Err(Error::Forbidden)
    ));
    assert_eq!(
        store
            .managed_call(&users[0], &users, "saveParagraph", edit())
            .unwrap()["revision"],
        2
    );
}
