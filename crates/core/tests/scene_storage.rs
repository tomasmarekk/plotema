use plotema_core::{Store, backup};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use tempfile::tempdir;

fn project(id: &str) -> Value {
    let scenes:Vec<_>=(0..9).map(|i|json!({
        "id":format!("s{i}"),"title":format!("Signal {i} 🌊"),"heading":"INT. BOATHOUSE – NIGHT",
        "synopsis":"","notes":"","status":"draft","choices":[],
        "blocks":[{"id":format!("b{i}"),"kind":"dialogue","speaker":"keeper",
            "text":format!("{i} {}", "A light on the water. ".repeat(1600)),
            "meta":{"direction":"Wait for the second bell.","translations":{"fr":{"text":"Un phare.","status":"final"}}}}]
    })).collect();
    json!({"id":id,"revision":0,"updatedAt":0,"title":"A \"scenes\":[ memory","scenes":scenes,
        "characters":[{"id":"keeper","name":"Sam","description":"Watches the bay.","color":"#225577"}]})
}
fn save(store: &mut Store, p: &Value) -> Value {
    store.call("save", json!({"project":p})).unwrap()
}
fn count(db: &Connection, id: &str) -> i64 {
    db.query_row(
        "SELECT count(*) FROM scene_versions WHERE project_id=?1",
        [id],
        |row| row.get(0),
    )
    .unwrap()
}
fn revision(store: &mut Store, id: &str, n: i64) -> Value {
    store.call("get", json!({"id":id,"revision":n})).unwrap()
}
fn blob(db: &Connection, id: &str, n: i64) -> Vec<u8> {
    db.query_row(
        "SELECT document FROM revisions WHERE id=?1 AND revision=?2",
        params![id, n],
        |row| row.get(0),
    )
    .unwrap()
}

#[test]
fn large_revisions_reuse_exact_content_across_edits_order_changes_restore_and_reopen() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("scripts.db");
    let mut store = Store::open(&file).unwrap();
    let first = save(&mut store, &project("p"));
    let db = Connection::open(&file).unwrap();
    assert_eq!(count(&db, "p"), 9);
    let original = blob(&db, "p", 1);
    assert!(original.starts_with(b"PLTSCN\0\x01"));
    assert_eq!(save(&mut store, &first), first);
    let mut scene = first["scenes"][5].clone();
    scene["blocks"][0]["text"] = json!("The fog lifts.");
    let ack = store
        .call(
            "saveScenes",
            json!({"id":"p","revision":1,"scenes":[scene]}),
        )
        .unwrap();
    assert_eq!(ack["revision"], 2);
    let second = revision(&mut store, "p", 2);
    assert_eq!(
        second["scenes"][5]["blocks"][0]["meta"]["translations"]["fr"]["status"],
        "review"
    );
    assert_eq!(count(&db, "p"), 10);
    let mut reorder = second.clone();
    reorder["title"] = json!("Crossing");
    reorder["scenes"].as_array_mut().unwrap().reverse();
    let third = save(&mut store, &reorder);
    assert_eq!(count(&db, "p"), 10);
    let restored = store
        .call("restore", json!({"id":"p","revision":3,"fromRevision":1}))
        .unwrap();
    assert_eq!(restored["scenes"], first["scenes"]);
    assert_eq!(count(&db, "p"), 10);
    assert_eq!(blob(&db, "p", 1), original);
    drop((store, db));
    let mut store = Store::open(&file).unwrap();
    for (i, expected) in [first, second, third, restored].iter().enumerate() {
        assert_eq!(revision(&mut store, "p", i as i64 + 1), *expected)
    }
}

#[test]
fn inline_and_shared_revisions_survive_backup_restore_and_switching_both_ways() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("scripts.db");
    let mut store = Store::open(&file).unwrap();
    let mut small = project("p");
    small["scenes"].as_array_mut().unwrap().truncate(1);
    let one = save(&mut store, &small);
    let db = Connection::open(&file).unwrap();
    let original = blob(&db, "p", 1);
    assert!(!original.starts_with(b"PLTSCN"));
    assert!(
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='scene_versions'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    let mut full = one.clone();
    full["scenes"] = project("p")["scenes"].take();
    let two = save(&mut store, &full);
    let three = store
        .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
        .unwrap();
    assert!(!blob(&db, "p", 3).starts_with(b"PLTSCN"));
    assert_eq!(blob(&db, "p", 1), original);
    let archive = dir.path().join("history.plotema-backup");
    let report = backup::create(&file, &archive).unwrap();
    assert_eq!(report.revisions, 3);
    assert_eq!(backup::verify(&archive).unwrap(), report);
    let destination = dir.path().join("copy.db");
    backup::restore(&archive, &destination, Some(&report.sha256), false).unwrap();
    let mut copy = Store::open(&destination).unwrap();
    for (i, expected) in [one, two, three].iter().enumerate() {
        assert_eq!(revision(&mut copy, "p", i as i64 + 1), *expected)
    }
}

#[test]
fn historical_damage_blocks_backups_and_cannot_substitute_another_projects_scenes() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("scripts.db");
    let mut store = Store::open(&file).unwrap();
    let one = save(&mut store, &project("p"));
    let other = save(&mut store, &project("other"));
    let mut changed = one.clone();
    changed["scenes"][0]["title"] = json!("Morning");
    let head = save(&mut store, &changed);
    let db = Connection::open(&file).unwrap();
    assert_eq!((count(&db, "p"), count(&db, "other")), (10, 9));
    // The first digest is referenced only by revision one after this edit.
    let payload = blob(&db, "p", 1);
    let clear = miniz_oxide::inflate::decompress_to_vec_zlib(&payload[40..]).unwrap();
    let first = &clear[8..40];
    let delete = db
        .execute(
            "DELETE FROM scene_versions WHERE project_id='p' AND digest=?1",
            [first],
        )
        .unwrap();
    assert_eq!(delete, 1);
    assert!(store.call("get", json!({"id":"p","revision":1})).is_err());
    assert_eq!(revision(&mut store, "other", 1), other);
    assert!(
        store
            .call("lineHistory", json!({"id":"p","lineId":"b0","revision":2}))
            .is_err()
    );
    assert_eq!(revision(&mut store, "p", 2), head);
    let broken = dir.path().join("broken.plotema-backup");
    assert_eq!(
        backup::create(&file, &broken).unwrap_err().code(),
        "backupInvalid"
    );
    assert!(!broken.exists());
    db.execute(
        "UPDATE scene_versions SET content=x'00' WHERE project_id='p'",
        [],
    )
    .unwrap();
    assert!(store.call("get", json!({"id":"p"})).is_err());
    assert!(store.call("save", json!({"project":head})).is_err());
    assert_eq!(revision(&mut store, "other", 1), other);
}

#[test]
fn failed_insert_rolls_back_new_content_head_and_history() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("scripts.db");
    let mut store = Store::open(&file).unwrap();
    let first = save(&mut store, &project("p"));
    let db = Connection::open(&file).unwrap();
    db.execute_batch("CREATE TRIGGER interrupt_write BEFORE INSERT ON revisions BEGIN SELECT RAISE(ABORT,'write interrupted'); END;").unwrap();
    let mut changed = first.clone();
    changed["scenes"][4]["notes"] = json!("changed notes");
    assert!(store.call("save", json!({"project":changed})).is_err());
    assert_eq!(count(&db, "p"), 9);
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), first);
    assert_eq!(
        store
            .call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    db.execute_batch("DROP TRIGGER interrupt_write").unwrap();
    assert_eq!(save(&mut store, &changed)["revision"], 2);
    assert_eq!(count(&db, "p"), 10);
}

#[test]
fn a_bad_manifest_cannot_be_used_for_read_or_restore() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("scripts.db");
    let mut store = Store::open(&file).unwrap();
    let mut p = save(&mut store, &project("p"));
    p["title"] = json!("New title");
    let head = save(&mut store, &p);
    let db = Connection::open(&file).unwrap();
    let mut bad = blob(&db, "p", 1);
    bad[8] ^= 1;
    db.execute("UPDATE revisions SET document=?1 WHERE revision=1", [bad])
        .unwrap();
    assert!(store.call("get", json!({"id":"p","revision":1})).is_err());
    assert!(
        store
            .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
            .is_err()
    );
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), head);
}

#[test]
fn short_neighbors_share_a_compression_window_and_retain_scene_boundaries() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("scripts.db");
    let mut store = Store::open(&file).unwrap();
    let mut p = project("p");
    let mut scenes: Vec<_> = (0..35).map(|i|json!({
        "id":format!("node{i}"),"title":format!("Node {i}"),"heading":"",
        "synopsis":"","notes":"A ],[ junction","status":"draft","blocks":[],
        "choices":[{"id":format!("c{i}"),"label":"Wait", "condition":"","effect":"", "target":"s0"}]
    })).collect();
    p["scenes"].as_array_mut().unwrap().append(&mut scenes);
    let first = save(&mut store, &p);
    let db = Connection::open(&file).unwrap();
    assert_eq!(count(&db, "p"), 9 + 3);
    let mut edit = first.clone();
    edit["scenes"][25]["choices"][0]["label"] = json!("Continue");
    let second = save(&mut store, &edit);
    assert_eq!(count(&db, "p"), 9 + 4);
    let result = store
        .call("lineHistory", json!({"id":"p","lineId":"c16","revision":2}))
        .unwrap();
    assert_eq!(result["entries"][0]["line"]["text"], "Continue");
    assert_eq!(result["entries"][1]["line"]["text"], "Wait");
    assert_eq!(revision(&mut store, "p", 1), first);
    assert_eq!(revision(&mut store, "p", 2), second);
}

#[test]
fn a_broken_format_tag_in_an_old_revision_stops_backup_publication() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("scripts.db");
    let mut store = Store::open(&file).unwrap();
    let mut p = save(&mut store, &project("p"));
    p["title"] = json!("Harbor");
    let head = save(&mut store, &p);
    let db = Connection::open(&file).unwrap();
    let mut damaged = blob(&db, "p", 1);
    damaged[0] ^= 1;
    db.execute(
        "UPDATE revisions SET document=?1 WHERE revision=1",
        [damaged],
    )
    .unwrap();
    assert_eq!(revision(&mut store, "p", 2), head);
    let archive = dir.path().join("reject.plotema-backup");
    assert_eq!(
        backup::create(&file, &archive).unwrap_err().code(),
        "backupInvalid"
    );
    assert!(!archive.exists());
}

#[test]
fn line_history_follows_moved_lines_and_revision_specific_names_across_storage_formats() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project("p");
    p["scenes"].as_array_mut().unwrap().truncate(1);
    let one = save(&mut store, &p);
    let mut draft = one.clone();
    draft["scenes"] = project("p")["scenes"].take();
    draft["scenes"][0]["blocks"][0]["text"] = json!("The shore is clear.");
    let mut two = save(&mut store, &draft);
    two["characters"][0]["name"] = json!("Alex");
    let mut three = save(&mut store, &two);
    let line = three["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    three["scenes"][8]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(line);
    three["scenes"].as_array_mut().unwrap().reverse();
    let mut four = save(&mut store, &three);
    four["scenes"][0]["blocks"].as_array_mut().unwrap().pop();
    save(&mut store, &four);
    let result = store
        .call("lineHistory", json!({"id":"p","lineId":"b0","revision":5}))
        .unwrap();
    let entries = result["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 5);
    assert_eq!(entries[0]["changes"], json!(["removed"]));
    assert!(entries[0].get("line").is_none());
    assert_eq!(entries[1]["line"]["sceneId"], "s8");
    assert_eq!(entries[1]["line"]["speaker"], "Alex");
    assert_eq!(entries[2]["line"]["sceneId"], "s0");
    assert_eq!(entries[2]["line"]["speaker"], "Alex");
    assert_eq!(entries[3]["line"]["speaker"], "Sam");
    assert_eq!(entries[3]["line"]["text"], "The shore is clear.");
    assert_eq!(entries[3]["line"]["translations"]["fr"]["status"], "review");
    assert_eq!(entries[4]["line"]["translations"]["fr"]["status"], "final");
    assert_eq!(
        entries[4]["line"]["text"],
        one["scenes"][0]["blocks"][0]["text"]
    );
}
