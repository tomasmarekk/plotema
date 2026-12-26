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

fn browse_project(large: bool) -> Value {
    let mut p = project("p");
    p["scenes"] = json!(
        (0..103)
            .map(|i| json!({
                "id":format!("scene-{i}"),"title":if i==86 {"The CAFÉ"}else{"The ferry"},
                "heading":format!("INT. TOWER {i}"),"status":if i%2==0{"review"}else{"draft"},
                "notes":if large && i%17==0{"Rising water. ".repeat(4096)}else{String::new()},
                "synopsis":"","choices":[],
                "blocks":[{"kind":"dialogue","id":format!("reply-{i}"),"speaker":"keeper",
                "text":format!("Stop number {i}")}]
            }))
            .collect::<Vec<_>>()
    );
    p
}

fn read_at(i: usize, rev: i64) -> Value {
    json!({"id":"p","revision":rev,"position":i,"sceneId":format!("scene-{i}")})
}

#[test]
fn browse_inline_and_shared_scene_pages_across_filters_reordering_and_archiving() {
    for large in [false, true] {
        let mut s = Store::open(":memory:").unwrap();
        let mut p = save(&mut s, &browse_project(large));
        let a = s.call("scriptPage", json!({"id":"p","offset":80})).unwrap();
        assert_eq!(a["total"], 103);
        assert_eq!(a["matches"], 103);
        assert_eq!(a["rows"][0]["position"], 80);
        assert_eq!(a["rows"].as_array().unwrap().len(), 23);
        assert!(a["rows"][0]["blocks"].is_number());
        let by_title = s
            .call(
                "scriptPage",
                json!({"id":"p","revision":1,"query":"cafe\u{301}"}),
            )
            .unwrap();
        assert_eq!(by_title["matches"], 1);
        assert_eq!(by_title["rows"][0]["id"], "scene-86");
        let filtered = s
            .call(
                "scriptPage",
                json!({"id":"p","query":"tower","status":"review","offset":40}),
            )
            .unwrap();
        assert_eq!(filtered["matches"], 52);
        assert_eq!(filtered["rows"][0]["position"], 80);
        let target = s
            .call("scriptPage", json!({"id":"p","locate":"scene-102"}))
            .unwrap();
        assert_eq!(target["offset"], 80);
        assert_eq!(target["rows"], a["rows"]);
        for i in [0, 1, 16, 17, 18, 39, 40, 79, 80, 102] {
            let item = s.call("scriptScene", read_at(i, 1)).unwrap();
            assert_eq!(item["scene"], p["scenes"][i]);
            assert_eq!(item["speakers"], json!({"keeper":"Sam"}));
        }
        let mut mismatch = read_at(1, 1);
        mismatch["sceneId"] = json!("scene-2");
        assert_eq!(
            s.call("scriptScene", mismatch).unwrap_err().code(),
            "not_found"
        );
        p["scenes"].as_array_mut().unwrap().swap(1, 80);
        let changed = save(&mut s, &p);
        assert_eq!(
            s.call("scriptScene", read_at(1, 1)).unwrap_err().code(),
            "conflict"
        );
        assert_eq!(
            s.call("scriptPage", json!({"id":"p","revision":1}))
                .unwrap_err()
                .code(),
            "conflict"
        );
        let a = s
            .call("scriptPage", json!({"id":"p","locate":"scene-1"}))
            .unwrap();
        assert_eq!(a["rows"][0]["id"], "scene-1");
        assert_eq!(a["revision"], changed["revision"]);
        s.call("archive", json!({"id":"p","revision":2})).unwrap();
        assert_eq!(
            s.call("scriptPage", json!({"id":"p"})).unwrap_err().code(),
            "not_found"
        );
    }
}

#[test]
fn reading_one_group_does_not_fetch_unrelated_scene_bodies_or_another_projects_data() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("isolation.db");
    let mut s = Store::open(&file).unwrap();
    let p = save(&mut s, &browse_project(true));
    let mut second = browse_project(true);
    second["id"] = json!("other");
    save(&mut s, &second);
    drop(s);
    let db = Connection::open(&file).unwrap();
    let manifest = blob(&db, "p", 1);
    let plain = miniz_oxide::inflate::decompress_to_vec_zlib(&manifest[40..]).unwrap();
    assert_eq!(
        db.execute(
            "UPDATE scene_versions SET content=x'00' WHERE project_id='p' AND digest=?1",
            [&plain[8..40]]
        )
        .unwrap(),
        1
    );
    let mut s = Store::open(&file).unwrap();
    assert_eq!(
        s.call("scriptPage", json!({"id":"p","query":"ferry"}))
            .unwrap()["matches"],
        102
    );
    assert_eq!(
        s.call("scriptScene", read_at(102, 1)).unwrap()["scene"],
        p["scenes"][102]
    );
    assert!(s.call("scriptScene", read_at(0, 1)).is_err());
    assert!(s.call("get", json!({"id":"p"})).is_err());
    assert!(backup::create(&file, &dir.path().join("bad")).is_err());
}

#[test]
fn older_shared_scripts_build_disposable_pages_and_reindex_on_the_next_edit() {
    let dir = tempdir().unwrap();
    let file = dir.path().join("legacy.db");
    let mut s = Store::open(&file).unwrap();
    let p = save(&mut s, &browse_project(true));
    drop(s);
    let db = Connection::open(&file).unwrap();
    db.execute("DROP TABLE script_directory", []).unwrap();
    let before = blob(&db, "p", 1);
    let mut s = Store::open(&file).unwrap();
    assert_eq!(
        s.call("scriptPage", json!({"id":"p","offset":40})).unwrap()["rows"][0]["id"],
        "scene-40"
    );
    assert_eq!(
        s.call("scriptScene", read_at(99, 1)).unwrap()["scene"],
        p["scenes"][99]
    );
    assert!(
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='script_directory'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert_eq!(before, blob(&db, "p", 1));
    backup::create(&file, &dir.path().join("old")).unwrap();
    let mut edit = p["scenes"][99].clone();
    edit["title"] = json!("Breakwater");
    s.call("saveScenes", json!({"id":"p","revision":1,"scenes":[edit]}))
        .unwrap();
    let result = s
        .call("scriptPage", json!({"id":"p","query":"breakwater"}))
        .unwrap();
    assert_eq!(result["rows"][0]["id"], "scene-99");
    assert_eq!(result["revision"], 2);
    let archive = dir.path().join("current");
    backup::create(&file, &archive).unwrap();
    let copy = dir.path().join("copy.db");
    backup::restore(&archive, &copy, None, false).unwrap();
    let mut restored = Store::open(copy).unwrap();
    assert_eq!(
        restored.call("scriptScene", read_at(99, 2)).unwrap()["scene"],
        edit
    );
    db.execute(
        "UPDATE script_directory SET contents=x'00' WHERE project_id='p' AND page=2",
        [],
    )
    .unwrap();
    assert!(s.call("scriptScene", read_at(99, 2)).is_err());
    assert_eq!(
        s.call("get", json!({"id":"p"})).unwrap()["scenes"][99],
        edit
    );
}

#[test]
fn filtered_match_index_tracks_a_choice_across_pages_without_moving_the_requested_page() {
    let mut store = Store::open(":memory:").unwrap();
    let mut draft = browse_project(true);
    draft["scenes"][39]["choices"] = json!([{
        "id":"stay","label":"Stay","target":"scene-40","condition":"","effect":""
    }]);
    let mut current = save(&mut store, &draft);
    let check = |store: &mut Store, mut req: Value, target: Value, index: Option<usize>| {
        req["id"] = json!("p");
        let mut expected = store.call("scriptPage", req.clone()).unwrap();
        assert!(expected.get("matchIndex").is_none());
        if let Some(i) = index {
            expected["matchIndex"] = json!(i);
        }
        req["matchTarget"] = target;
        assert_eq!(store.call("scriptPage", req).unwrap(), expected);
    };

    let scene = |i: usize| json!({"sceneId":format!("scene-{i}")});
    let reply =
        |i: usize, n: usize| json!({"sceneId":format!("scene-{i}"),"lineId":format!("reply-{n}")});
    let scenes = json!({"query":"ferry","status":"review"});
    check(&mut store, scenes.clone(), scene(90), Some(44));
    check(&mut store, scenes.clone(), scene(86), None);
    check(&mut store, scenes, scene(89), None);
    let status = json!({"status":"review","text":true,"query":"  ","offset":40});
    check(&mut store, status, scene(0), Some(0));
    let text = json!({"text":true,"query":"stop"});
    check(&mut store, text.clone(), reply(80, 80), Some(80));
    check(&mut store, text, reply(79, 80), None);

    let choice = json!({"sceneId":"scene-39","lineId":"stay"});
    let mut missing = json!({"text":true,"lineFilter":{"locale":"fr","translation":"missing"}});
    check(&mut store, missing.clone(), choice.clone(), Some(40));
    current["scenes"][0]["blocks"][0]["meta"] =
        json!({"translations":{"fr":{"status":"final","text":"Arrêt zéro"}}});
    save(&mut store, &current);
    missing["offset"] = json!(40);
    check(&mut store, missing.clone(), choice, Some(39));
    check(&mut store, missing, reply(0, 0), None);
}

#[test]
fn filtered_match_target_rejects_bad_ids_and_ambiguous_searches() {
    let mut store = Store::open(":memory:").unwrap();
    save(&mut store, &browse_project(false));
    let scene = json!({"sceneId":"scene-0"});
    let line = json!({"sceneId":"scene-0","lineId":"reply-0"});
    for mut req in [
        json!({"matchTarget":scene}),
        json!({"text":true,"query":"  ","matchTarget":line}),
        json!({"query":"tower","matchTarget":line}),
        json!({"text":true,"query":"stop","matchTarget":scene}),
        json!({"text":true,"lineFilter":{"locale":"fr"},"matchTarget":scene}),
        json!({"query":"tower","locate":"scene-0","matchTarget":scene}),
        json!({"query":"tower","locateBlock":"reply-0","matchTarget":scene}),
        json!({"query":"tower","matchTarget":null}),
        json!({"query":"tower","matchTarget":["scene-0"]}),
        json!({"query":"tower","matchTarget":{"sceneId":""}}),
        json!({"query":"tower","matchTarget":{"sceneId":"scene-0","lineId":null}}),
        json!({"query":"tower","matchTarget":{"sceneId":"scene-0","extra":true}}),
        json!({"text":true,"query":"stop","matchTarget":{"sceneId":"scene-0","lineId":"bad id"}}),
    ] {
        req["id"] = json!("p");
        assert_eq!(
            store.call("scriptPage", req.clone()).unwrap_err().code(),
            "invalid",
            "{req}"
        );
    }
}

#[test]
fn paragraph_search_preserves_script_order_across_pages_and_uses_current_text() {
    for large in [false, true] {
        let mut store = Store::open(":memory:").unwrap();
        let mut draft = browse_project(large);
        draft["scenes"][39]["blocks"].as_array_mut().unwrap().push(json!({
            "kind":"action","id":"echo","speaker":"","text":"Stop, stop. The CAFÉ opens at dawn. 駅で待つ。"
        }));
        draft["scenes"][40]["omitted"] = json!(true);
        draft["scenes"][40]["productionNumber"] = json!("41");
        draft["scenes"][55]["blocks"][0]["text"] = json!(format!(
            "Stop {}İstanbul{}",
            "🌙".repeat(50),
            "界".repeat(80)
        ));
        let mut current = save(&mut store, &draft);
        let query = |s: &mut Store, q: &str, offset: usize| {
            s.call(
                "scriptPage",
                json!({"id":"p","text":true,"query":q,"offset":offset}),
            )
            .unwrap()
        };
        let page = query(&mut store, "stop", 0);
        assert_eq!(page["matches"], 103);
        assert_eq!(page["total"], 103);
        assert_eq!(page["rows"][39]["line"]["id"], "reply-39");
        let next = query(&mut store, "stoP", 40);
        assert_eq!(next["rows"][0]["id"], "scene-39");
        assert_eq!(next["rows"][0]["line"]["id"], "echo");
        assert_eq!(next["rows"][0]["line"]["index"], 1);
        assert_eq!(next["rows"][1]["position"], 41);
        assert_eq!(
            query(&mut store, "CAFE\u{301}", 0)["rows"][0]["line"]["excerpt"]["match"],
            "CAFÉ"
        );
        assert_eq!(query(&mut store, "駅で待つ", 0)["matches"], 1);
        let excerpt = query(&mut store, "İSTANBUL", 0)["rows"][0]["line"]["excerpt"].clone();
        assert_eq!(excerpt["match"], "İstanbul");
        assert_eq!(excerpt["before"], "🌙".repeat(24));
        assert_eq!(excerpt["after"], "界".repeat(52));
        assert_eq!(excerpt["left"], true);
        assert_eq!(excerpt["right"], true);
        let filtered = store
            .call(
                "scriptPage",
                json!({"id":"p","query":"stop","text":true,"status":"review"}),
            )
            .unwrap();
        assert_eq!(filtered["matches"], 51);
        assert_eq!(query(&mut store, "the ferry", 0)["matches"], 0);
        current["scenes"].as_array_mut().unwrap().reverse();
        save(&mut store, &current);
        assert_eq!(query(&mut store, "駅で待つ", 0)["rows"][0]["position"], 63);
        assert!(
            store
                .call(
                    "scriptPage",
                    json!({"id":"p","query":"stop","text":true,"revision":1})
                )
                .is_err()
        );
    }
}
