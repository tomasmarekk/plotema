use super::Store;
use crate::Error;
use rusqlite::ErrorCode;
use serde_json::{Value, json};
use std::fmt::Write;

#[test]
fn exhausted_database_rolls_back_first_shared_save_and_a_later_scene_edit() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("workspace.sqlite3");
    let mut store = Store::open(&file).unwrap();
    let scene = |id: &str| {
        json!({
            "id":id,"title":id,"status":"draft","synopsis":"","heading":"","notes":"",
            "blocks":[],"choices":[]
        })
    };
    let p = json!({"id":"p","revision":0,"updatedAt":0,"title":"Draft","characters":[],
        "scenes":[scene("first"),scene("second")]});
    let mut current = store.call("save", json!({"project":p})).unwrap();
    for stage in 1..=2 {
        let mut changed = current["scenes"][0].clone();
        let mut text = String::new();
        for n in 0..50_000 {
            write!(&mut text, "{stage}-{n:05} ").unwrap();
        }
        changed["notes"] = Value::String(text);
        let edit = json!({"id":"p","revision":stage,"scenes":[changed]});
        let pages: i64 = store
            .0
            .pragma_query_value(None, "page_count", |r| r.get(0))
            .unwrap();
        store
            .0
            .pragma_update(None, "max_page_count", pages)
            .unwrap();
        let Error::Database(err) = store.call("saveScenes", edit.clone()).unwrap_err() else {
            panic!("expected SQLite storage failure");
        };
        assert_eq!(err.sqlite_error_code(), Some(ErrorCode::DiskFull));
        drop(store);
        store = Store::open(&file).unwrap();
        assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), current);
        if stage == 1 {
            assert!(
                !store
                    .0
                    .prepare("SELECT 1 FROM sqlite_schema WHERE name='scene_versions'")
                    .unwrap()
                    .exists([])
                    .unwrap()
            );
        } else {
            assert_eq!(
                store
                    .0
                    .query_row("SELECT count(*) FROM scene_versions", [], |r| r
                        .get::<_, i64>(0))
                    .unwrap(),
                2
            );
        }
        assert_eq!(
            store.call("saveScenes", edit).unwrap()["revision"],
            stage + 1
        );
        current = store.call("get", json!({"id":"p"})).unwrap();
        assert_eq!(current["scenes"][0], changed);
    }
}
