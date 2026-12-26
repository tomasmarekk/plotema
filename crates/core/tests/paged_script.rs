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
    assert!(matches!(
        store.workspace_call(None, "scriptTransfer", json!({"id":"harbor","revision":1})),
        Err(Error::Corrupt)
    ));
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
    for action in [
        "saveScriptScene",
        "placeScriptScene",
        "scriptCast",
        "prepareScriptEdit",
    ] {
        assert!(matches!(
            store.managed_call(&users[1], &users, action, draft()),
            Err(Error::Forbidden)
        ));
    }
    assert_eq!(
        store
            .managed_call(
                &users[0],
                &users,
                "prepareScriptEdit",
                json!({"id":"harbor","revision":1})
            )
            .unwrap(),
        Value::Null
    );
    assert_eq!(
        store
            .managed_call(&users[0], &users, "saveParagraph", edit())
            .unwrap()["revision"],
        2
    );
}

fn long_script(count: usize) -> Vec<Value> {
    let mut rows = story();
    rows[0]["sceneCount"] = json!(count);
    for i in 2..count {
        let mut scene = rows[2].clone();
        scene["id"] = json!(format!("extra-{i}"));
        scene["blocks"][0]["id"] = json!(format!("action-{i}"));
        rows.push(scene);
    }
    rows
}

#[test]
fn edits_share_unchanged_manifest_pages_across_boundaries_and_reverts() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = long_script(225);
    store.import_paged(stream(&rows)).unwrap();
    let db = Connection::open(&path).unwrap();
    let parts = || {
        db.query_row("SELECT count(*) FROM script_manifest_parts", [], |r| {
            r.get::<_, i64>(0)
        })
        .unwrap()
    };
    assert_eq!(parts(), 4); // Three key pages and the cast.
    for (i, pos) in [111, 112, 224, 111].into_iter().enumerate() {
        let text = if i == 3 {
            "A storm begins."
        } else {
            "A bell rings."
        };
        let ack = store
            .call(
                "saveParagraph",
                json!({
                    "id":"harbor","position":pos,"sceneId":format!("extra-{pos}"),
                    "lineId":format!("action-{pos}"),"revision":i+1,"text":text
                }),
            )
            .unwrap();
        assert_eq!(ack["revision"], i + 2);
        assert_eq!(parts(), (5 + i as i64).min(7));
        rows[pos + 1]["blocks"][0]["text"] = json!(text);
    }
    assert_eq!(export(&store), rows);
    drop(store);
    let largest: i64 = db
        .query_row("SELECT max(length(document)) FROM revisions", [], |r| {
            r.get(0)
        })
        .unwrap();
    assert!(largest < 512, "root should not include all 225 digests");
    let mut reopened = Store::open(&path).unwrap();
    assert_eq!(export(&reopened), rows);
    let history = reopened
        .call(
            "lineHistory",
            json!({"id":"harbor","lineId":"action-111","revision":5}),
        )
        .unwrap();
    let entries = history["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 3);
    for (i, revision) in [5, 2, 1].into_iter().enumerate() {
        assert_eq!(entries[i]["revision"], revision);
        assert_eq!(
            entries[i]["line"]["text"],
            if i == 1 {
                "A bell rings."
            } else {
                "A storm begins."
            }
        );
    }
}

#[test]
fn a_damaged_historical_page_blocks_backup_and_reuse_but_not_the_current_read() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&story())).unwrap();
    let db = Connection::open(&path).unwrap();
    let mut change = json!({"id":"harbor","position":1,"sceneId":"inn","lineId":"two","revision":1,"text":"A bell rings."});
    store.call("saveParagraph", change.clone()).unwrap();
    // Only the original root still names the first page.
    db.execute("UPDATE script_manifest_parts SET contents=zeroblob(length(contents)) WHERE digest=(SELECT substr(document,49,32) FROM revisions WHERE revision=1)",[]).unwrap();
    assert_eq!(export(&store)[2]["blocks"][0]["text"], "A bell rings.");
    let mut stale = draft();
    stale["reconcile"] = json!(true);
    assert!(matches!(
        store.call("saveScriptScene", stale),
        Err(Error::Corrupt)
    ));
    let out = dir.path().join("invalid");
    assert!(backup::create(&path, &out).is_err());
    assert!(!out.exists());
    change["revision"] = json!(2);
    change["text"] = json!("A storm begins.");
    assert!(matches!(
        store.call("saveParagraph", change),
        Err(Error::Corrupt)
    ));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 2);
    assert_eq!(export(&store)[2]["blocks"][0]["text"], "A bell rings.");
}

#[test]
fn missing_or_corrupt_manifest_parts_never_back_an_edit_or_export() {
    for sql in [
        "DELETE FROM script_manifest_parts WHERE length(contents)=64",
        "UPDATE script_manifest_parts SET contents=zeroblob(length(contents)) WHERE length(contents)<>64",
        "UPDATE revisions SET document=substr(document,1,length(document)-1)",
    ] {
        let dir = tempdir().unwrap();
        let path = dir.path().join("db");
        let mut store = Store::open(&path).unwrap();
        store.import_paged(stream(&story())).unwrap();
        let db = Connection::open(&path).unwrap();
        assert_eq!(db.execute(sql, []).unwrap(), 1);
        assert!(matches!(
            store.call("saveParagraph", edit()),
            Err(Error::Corrupt)
        ));
        assert!(matches!(
            store.export_paged("harbor", None, Vec::new()),
            Err(Error::Corrupt)
        ));
        assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    }
}

#[test]
fn a_version_two_workspace_upgrades_only_the_next_changed_revision() {
    use miniz_oxide::deflate::compress_to_vec_zlib;
    use sha2::{Digest, Sha256};

    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    Store::open(&path)
        .unwrap()
        .import_paged(stream(&story()))
        .unwrap();
    let db = Connection::open(&path).unwrap();
    let revision_one = || {
        db.query_row("SELECT document FROM revisions WHERE revision=1", [], |r| {
            r.get::<_, Vec<u8>>(0)
        })
        .unwrap()
    };
    // Rebuild the legacy single-page snapshot and its directory binding.
    let root = revision_one();
    let part = |digest: &[u8]| {
        db.query_row(
            "SELECT contents FROM script_manifest_parts WHERE digest=?1",
            [digest],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .unwrap()
    };
    let body = [
        &root[40..48],
        &part(&root[48..80]),
        &root[112..],
        &part(&root[80..112]),
    ]
    .concat();
    let compressed = compress_to_vec_zlib(&body, 3);
    let old = [
        b"PLTSCN\0\x02".as_slice(),
        Sha256::digest(&compressed).as_slice(),
        &compressed,
    ]
    .concat();
    let header: Vec<u8> = db
        .query_row(
            "SELECT contents FROM script_directory WHERE page=-1",
            [],
            |r| r.get(0),
        )
        .unwrap();
    let binding = Sha256::new()
        .chain_update(b"harbor\0")
        .chain_update(&old)
        .chain_update(header)
        .finalize();
    db.execute("UPDATE revisions SET document=?1", [&old])
        .unwrap();
    db.execute(
        "UPDATE script_directory SET binding=?1 WHERE page=-1",
        [binding.as_slice()],
    )
    .unwrap();
    db.execute_batch("DROP TABLE script_manifest_parts")
        .unwrap();

    let mut store = Store::open(&path).unwrap();
    assert_eq!(export(&store), story());
    let mut same = edit();
    same["text"] = json!("Wait here.");
    assert_eq!(store.call("saveParagraph", same).unwrap()["revision"], 1);
    assert!(
        !db.prepare("SELECT 1 FROM sqlite_schema WHERE name='script_manifest_parts'")
            .unwrap()
            .exists([])
            .unwrap()
    );
    assert_eq!(store.call("saveParagraph", edit()).unwrap()["revision"], 2);
    assert_eq!(revision_one(), old);
    drop(store);
    let out = dir.path().join("mixed");
    let copy = dir.path().join("restored");
    backup::create(&path, &out).unwrap();
    backup::restore(&out, &copy, None, false).unwrap();
    let mut store = Store::open(&copy).unwrap();
    assert_eq!(export(&store)[1]["blocks"][0]["text"], "Keep watch.");
    let history = store
        .call(
            "lineHistory",
            json!({"id":"harbor","lineId":"one","revision":2}),
        )
        .unwrap();
    assert_eq!(history["entries"][1]["line"]["text"], "Wait here.");
}

#[test]
fn a_failed_output_or_late_invalid_scene_cancels_the_scan_without_publishing() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut rows = long_script(259);
    rows[128]["notes"] = json!("longer".repeat(100_000));
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&rows)).unwrap();
    // Fail after the header with other scenes still in flight. A subsequent
    // attempt must stream every record once in the original order.
    let mut output = [0u8; 2048];
    assert!(matches!(
        store.export_paged("harbor", None, &mut output[..]),
        Err(Error::Invalid("Could not write the script file"))
    ));
    assert_eq!(export(&store), rows);
    let db = Connection::open(&path).unwrap();
    assert_eq!(db.execute(
        "UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions)",
        []
    ).unwrap(),1);
    assert!(matches!(
        store.call("saveParagraph", edit()),
        Err(Error::Corrupt)
    ));
    assert!(matches!(
        store.export_paged("harbor", None, Vec::new()),
        Err(Error::Corrupt)
    ));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    assert!(
        !db.prepare("SELECT 1 FROM revisions WHERE revision>1")
            .unwrap()
            .exists([])
            .unwrap()
    );
}

fn draft() -> Value {
    json!({"id":"harbor","revision":1,"position":0,"sceneId":"pier",
        "title":"Outgoing tide","heading":"EXT. OLD PIER - DAY","synopsis":"An unexpected visitor.","notes":"Wind.",
        "blocks":[{"id":"one","kind":"dialogue","speaker":"ren","text":"Wait here."}],
        "removed":[]})
}

fn scene_attempt(number: i64) -> Value {
    json!({"editor":"c6d545ed-03be-489e-9c96-a9c318ada0bf","number":number})
}

fn check_attempt(number: i64) -> Value {
    json!({"id":"harbor","sceneId":"pier","revision":1,"position":0,"attempt":scene_attempt(number)})
}

#[test]
fn a_scene_receipt_survives_a_restart_later_edits_and_backup_without_replaying_the_save() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("workspace.db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&long_script(225))).unwrap();
    let other = json!({"id":"harbor","revision":1,"position":224,"sceneId":"extra-224",
        "lineId":"action-224","text":"The ferry leaves."});
    store.call("saveParagraph", other).unwrap();
    let mut sent = draft();
    sent["attempt"] = scene_attempt(1);
    sent["reconcile"] = json!(true);
    let receipt = store.call("saveScriptScene", sent).unwrap();
    assert_eq!(receipt["revision"], 3);
    assert_eq!(receipt["reconciledFrom"], 1);
    let mut later = edit();
    later["revision"] = json!(3);
    store.call("saveParagraph", later).unwrap();
    drop(store);
    let mut reopened = Store::open(&path).unwrap();
    for _ in 0..2 {
        let check = reopened
            .call("checkScriptSceneSave", check_attempt(1))
            .unwrap();
        assert_eq!(check, json!({"saved":true,"receipt":receipt}));
        assert_eq!(reopened.call("list", json!({})).unwrap()[0]["revision"], 4);
        assert_eq!(export(&reopened)[1]["blocks"][0]["text"], "Keep watch.");
    }
    let file = tmp.path().join("workspace.backup");
    let copy = tmp.path().join("restored.db");
    let report = backup::create(&path, &file).unwrap();
    backup::restore(&file, &copy, Some(&report.sha256), false).unwrap();
    let mut restored = Store::open(copy).unwrap();
    assert_eq!(
        restored
            .call("checkScriptSceneSave", check_attempt(1))
            .unwrap()["receipt"],
        receipt
    );
}

#[test]
fn checking_before_delivery_fences_late_writes_and_keeps_only_the_newest_attempt() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut db = Store::open(&path).unwrap();
    db.import_paged(stream(&story())).unwrap();
    let mut writer = Store::open(&path).unwrap();
    let mut sent = draft();
    sent["attempt"] = scene_attempt(1);
    for _ in 0..2 {
        assert_eq!(
            db.call("checkScriptSceneSave", check_attempt(1)).unwrap(),
            json!({"saved":false})
        );
    }
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER unexpected_revision BEFORE INSERT ON revisions
         BEGIN SELECT RAISE(ABORT, 'Cancelled attempt reached revision storage'); END",
    )
    .unwrap();
    assert!(matches!(
        writer.call("saveScriptScene", sent.clone()),
        Err(Error::Conflict)
    ));
    conn.execute_batch("DROP TRIGGER unexpected_revision")
        .unwrap();
    assert_eq!(export(&db)[1], story()[1]);
    assert_eq!(db.call("list", json!({})).unwrap()[0]["revision"], 1);
    sent["attempt"] = scene_attempt(2);
    let saved = writer.call("saveScriptScene", sent.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    assert!(matches!(
        db.call("checkScriptSceneSave", check_attempt(1)),
        Err(Error::Conflict)
    ));
    let mut wrong = check_attempt(2);
    wrong["sceneId"] = json!("inn");
    assert!(matches!(
        db.call("checkScriptSceneSave", wrong),
        Err(Error::Conflict)
    ));
    sent["revision"] = json!(2);
    sent["title"] = json!("Unexpected replacement");
    assert!(matches!(
        writer.call("saveScriptScene", sent),
        Err(Error::Conflict)
    ));
    assert_eq!(
        db.call("checkScriptSceneSave", check_attempt(2)).unwrap()["receipt"],
        saved
    );
    assert_eq!(export(&db)[1], saved["scene"]);
    assert_eq!(
        conn.query_row("SELECT COUNT(*) FROM scene_save_receipts", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn scene_receipts_are_bound_to_the_account_and_require_current_write_access() {
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(stream(&story())).unwrap();
    db.enable_project_access().unwrap();
    let users = [
        ("Ada", Role::Admin),
        ("Lee", Role::Editor),
        ("Maria", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.to_ascii_lowercase(),
        display_name: name.into(),
        role,
    });
    let mut sent = draft();
    sent["attempt"] = scene_attempt(1);
    let receipt = db
        .managed_call(&users[0], &users, "saveScriptScene", sent)
        .unwrap();
    for denied in [&users[1], &users[2]] {
        assert!(matches!(
            db.managed_call(denied, &users, "checkScriptSceneSave", check_attempt(1)),
            Err(Error::Forbidden)
        ));
    }
    // Another editor with project access and the same opaque editor ID
    // has an independent sequence, even when that editor checks first.
    let access = db
        .managed_call(&users[0], &users, "projectAccess", json!({"id":"harbor"}))
        .unwrap();
    db.managed_call(
        &users[0],
        &users,
        "updateProjectAccess",
        json!({
            "id":"harbor","owner":"ada","version":access["version"],
            "members":[{"username":"lee","access":"editor"}]
        }),
    )
    .unwrap();
    assert_eq!(
        db.managed_call(&users[1], &users, "checkScriptSceneSave", check_attempt(1))
            .unwrap(),
        json!({"saved":false})
    );
    assert_eq!(
        db.managed_call(&users[0], &users, "checkScriptSceneSave", check_attempt(1))
            .unwrap()["receipt"],
        receipt
    );
}

#[test]
fn older_workspace_without_scene_receipts_can_be_verified_restored_and_edited() {
    let tmp = tempdir().unwrap();
    let original = tmp.path().join("old.db");
    let archive = tmp.path().join("old.backup");
    let restored = tmp.path().join("restored.db");
    let mut db = Store::open(&original).unwrap();
    db.import_paged(stream(&story())).unwrap();
    drop(db);
    Connection::open(&original)
        .unwrap()
        .execute_batch("DROP TABLE script_format_receipts; DROP TABLE scene_save_receipts")
        .unwrap();
    let report = backup::create(&original, &archive).unwrap();
    backup::restore(&archive, &restored, Some(&report.sha256), false).unwrap();
    let mut db = Store::open(&restored).unwrap();
    let mut sent = draft();
    sent["attempt"] = scene_attempt(1);
    let saved = db.call("saveScriptScene", sent).unwrap();
    assert_eq!(
        db.call("checkScriptSceneSave", check_attempt(1)).unwrap()["receipt"],
        saved
    );
}

#[test]
fn invalid_scene_attempts_and_receipt_write_failures_roll_back_the_scene() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut db = Store::open(&path).unwrap();
    db.import_paged(stream(&story())).unwrap();
    for value in [scene_attempt(0), json!({"editor":"invalid","number":1})] {
        let mut sent = draft();
        sent["attempt"] = value;
        assert!(matches!(
            db.call("saveScriptScene", sent),
            Err(Error::Invalid(_))
        ));
    }
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("CREATE TRIGGER skip_receipt BEFORE INSERT ON scene_save_receipts BEGIN SELECT RAISE(IGNORE); END").unwrap();
    let mut sent = draft();
    sent["attempt"] = scene_attempt(1);
    assert!(db.call("saveScriptScene", sent).is_err());
    assert_eq!(db.call("list", json!({})).unwrap()[0]["revision"], 1);
    assert_eq!(export(&db)[1], story()[1]);
}

#[test]
fn independent_script_and_paragraph_edits_advance_from_their_stored_base() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&long_script(225))).unwrap();
    let mut remote = json!({"id":"harbor","revision":1,"position":224,"sceneId":"extra-224",
        "lineId":"action-224","text":"The ferry leaves.","reconcile":true});
    let first = store.call("saveParagraph", remote.clone()).unwrap();
    assert_eq!(first["revision"], 2);
    assert!(first.get("reconciledFrom").is_none());
    assert!(matches!(
        store.call("saveScriptScene", draft()),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        store.call("saveParagraph", edit()),
        Err(Error::Conflict)
    ));

    // A cold connection has no cached base and must use the immutable revision.
    let mut writer = Store::open(&path).unwrap();
    let mut scene = draft();
    scene["reconcile"] = json!(true);
    let second = writer.call("saveScriptScene", scene.clone()).unwrap();
    assert_eq!(second["revision"], 3);
    assert_eq!(second["reconciledFrom"], 1);
    assert_eq!(second["speakers"]["ren"], "Ren");
    assert_eq!(
        second["scene"]["blocks"][0]["meta"],
        story()[1]["blocks"][0]["meta"]
    );
    let third = store
        .call(
            "saveParagraph",
            json!({"id":"harbor","revision":1,
        "position":112,"sceneId":"extra-112","lineId":"action-112",
        "text":"Lights appear.","reconcile":true}),
        )
        .unwrap();
    assert_eq!(third["revision"], 4);
    assert_eq!(third["reconciledFrom"], 1);
    // An unchanged proposal returns the current head without a synthetic revision.
    remote["revision"] = json!(2);
    let same = store.call("saveParagraph", remote).unwrap();
    assert_eq!(same["revision"], 4);
    assert_eq!(same["reconciledFrom"], 2);
    // A change to the scene heading alone also blocks a stale paragraph edit.
    let mut paragraph = edit();
    paragraph["reconcile"] = json!(true);
    assert!(matches!(
        store.call("saveParagraph", paragraph),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        writer.call("saveScriptScene", scene),
        Err(Error::Conflict)
    ));
    let rows = export(&store);
    assert_eq!(rows[1], second["scene"]);
    assert_eq!(rows[113], third["scene"]);
    assert_eq!(rows[225], first["scene"]);
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 4);
}

#[test]
fn reconciliation_still_checks_provenance_position_and_cross_scene_ids() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&story())).unwrap();
    let insert = json!({"id":"new-line","insert":true,"kind":"action","speaker":"","text":"Rain."});
    let mut other = draft();
    other["position"] = json!(1);
    other["sceneId"] = json!("inn");
    other["blocks"] = json!([story()[2]["blocks"][0], insert]);
    store.call("saveScriptScene", other).unwrap();
    let mut mine = draft();
    mine["reconcile"] = json!(true);
    for (field, value) in [
        ("revision", json!(0)),
        ("revision", json!(3)),
        ("position", json!(1)),
        ("sceneId", json!("inn")),
        ("blocks", json!([mine["blocks"][0], insert])),
    ] {
        let mut invalid = mine.clone();
        invalid[field] = value;
        assert!(store.call("saveScriptScene", invalid).is_err(), "{field}");
    }
    let db = Connection::open(&path).unwrap();
    db.execute("DELETE FROM revision_provenance WHERE revision=2", [])
        .unwrap();
    assert!(matches!(
        store.call("saveScriptScene", mine),
        Err(Error::Conflict)
    ));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 2);
    assert_eq!(export(&store)[1], story()[1]);
}

#[test]
fn scene_writing_preserves_production_data_and_reopens_changed_cues() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("workspace.db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = story();
    rows[1]["status"] = json!("final");
    rows[0]["project"]["characters"].as_array_mut().unwrap().push(json!({"id":"bee","name":"Beatrice","color":"#1a2b3c","description":"Private biography","profile":{"aliases":"B, Bee","notes":"Costume notes"}}));
    store.import_paged(stream(&rows)).unwrap();
    let cast = store
        .call(
            "scriptCast",
            json!({"id":"harbor","revision":1,"position":0,"sceneId":"pier"}),
        )
        .unwrap();
    assert_eq!(
        cast[1],
        json!({"id":"bee","name":"Beatrice","color":"#1a2b3c","aliases":"B, Bee"})
    );
    let mut change = draft();
    let first = store.call("saveScriptScene", change.clone()).unwrap();
    assert_eq!(first["scene"]["blocks"], rows[1]["blocks"]);
    assert_eq!(first["scene"]["choices"], rows[1]["choices"]);
    assert_eq!(first["revision"], 2);
    assert!(matches!(
        store.call("saveScriptScene", change.clone()),
        Err(Error::Conflict)
    ));
    change["revision"] = json!(2);
    let line = change["blocks"][0].clone();
    change["blocks"] = json!([{"id":"cue","insert":true,"kind":"parenthetical","speaker":"","text":"quietly"},
        line,{"id":"reply","insert":true,"kind":"dialogue","speaker":"bee","text":"Why?"}]);
    let next = store.call("saveScriptScene", change.clone()).unwrap();
    assert_eq!(next["speakers"]["bee"], "Beatrice");
    assert_eq!(
        next["scene"]["blocks"][1]["meta"],
        json!({"voice":"pickup","status":"review","translations":{"it":{"text":"Aspetta.","status":"review"}}})
    );
    assert_eq!(next["scene"]["blocks"][2]["meta"]["status"], "draft");
    change["revision"] = json!(3);
    change["removed"] = json!(["cue"]);
    change["blocks"] = json!([{"id":"reply","kind":"dialogue","speaker":"ren","text":"Where?"},
        {"id":"one","kind":"action","speaker":"","text":"She steps back."}]);
    let saved = store.call("saveScriptScene", change).unwrap();
    assert_eq!(saved["revision"], 4);
    assert_eq!(
        saved["scene"]["blocks"][1]["meta"],
        next["scene"]["blocks"][1]["meta"]
    );
    rows[1] = saved["scene"].clone();
    drop(store);
    assert_eq!(export(&Store::open(&path).unwrap()), rows);
}

fn linked_paragraphs() -> Vec<Value> {
    let mut rows = story();
    let header = &mut rows[0]["project"];
    header["storylines"] = json!([{"id":"storm","title":"Storm","status":"draft",
        "color":"#2266cc","summary":"","beats":[{"id":"b","sceneId":"pier","title":"Doors",
        "status":"draft","description":"","anchor":{"kind":"line","id":"one"}}]}]);
    header["facts"] = json!([{"id":"f","title":"Signal","initial":[],"notes":"","events":[
        {"id":"ev","kind":"learn","characterId":"ren","blockId":"fact"}]}]);
    header["world"] = json!({"templates":[{"id":"prop","name":"Prop","color":"#889977","fields":[]}],
        "entries":[{"id":"key","name":"Key","templateId":"prop","aliases":"","description":"",
            "tags":"","values":{},"assetIds":[],"links":[],"status":"draft"}]});
    header["worldTracks"] = json!([{"id":"stage","title":"Custody","entryId":"key","initial":"lost","notes":"",
        "states":[{"id":"lost","label":"Lost"},{"id":"found","label":"Found"}],
        "events":[{"id":"find","blockId":"track","next":"found","note":""}]}]);
    for id in ["fact", "track", "spare"] {
        rows[1]["blocks"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":id,"kind":"action","speaker":"","text":"The water rises."}));
    }
    rows
}

#[test]
fn paragraph_deletion_checks_the_exact_story_and_continuity_targets() {
    let mut store = Store::open(":memory:").unwrap();
    let rows = linked_paragraphs();
    store.import_paged(stream(&rows)).unwrap();
    let remove = |id: &str| {
        let mut edit = draft();
        let mut blocks = rows[1]["blocks"].as_array().unwrap().clone();
        blocks[0].as_object_mut().unwrap().remove("meta");
        blocks.retain(|line| line["id"] != id);
        edit["blocks"] = json!(blocks);
        edit["removed"] = json!([id]);
        edit
    };
    for target in ["one", "fact", "track"] {
        assert!(store.call("saveScriptScene", remove(target)).is_err());
    }
    assert_eq!(export(&store), rows);
    let saved = store.call("saveScriptScene", remove("spare")).unwrap();
    let after = export(&store);
    assert_eq!(saved["revision"], 2);
    assert_eq!(
        after[1]["blocks"],
        json!(&rows[1]["blocks"].as_array().unwrap()[..3])
    );
    for key in ["storylines", "facts", "worldTracks"] {
        assert_eq!(after[0]["project"][key], rows[0]["project"][key]);
    }
    assert_eq!(after[2], rows[2]);
}

#[test]
fn confirmed_cut_and_undo_preserve_placements_and_respect_later_edits() {
    for mode in ["undo", "retarget", "rename"] {
        let dir = tempdir().unwrap();
        let db = dir.path().join("links.db");
        let mut store = Store::open(&db).unwrap();
        let rows = linked_paragraphs();
        store.import_paged(stream(&rows)).unwrap();
        let impact =
            |revision| json!({"id":"harbor","revision":revision,"blockIds":["one","fact","track"]});
        let original = json!({"beats":1,"titles":["Doors"],"knowledge":1,"tracks":1});
        assert_eq!(store.call("scriptCutImpact", impact(1)).unwrap(), original);
        let mut cut = draft();
        cut["blocks"] = json!([rows[1]["blocks"][3]]);
        cut["removed"] = json!(["one", "fact", "track"]);
        cut["updateLinks"] = json!(true);
        let mut forged = cut.clone();
        forged["removed"][2] = json!("two");
        assert!(store.call("saveScriptScene", forged).is_err());
        assert_eq!(export(&store), rows);
        store.call("saveScriptScene", cut).unwrap();
        let now = export(&store);
        let project = &now[0]["project"];
        let beat = &project["storylines"][0]["beats"][0];
        assert_eq!(beat["id"], "b");
        assert!(beat.get("sceneId").is_none() && beat.get("anchor").is_none());
        for key in ["facts", "worldTracks"] {
            assert!(project[key][0]["events"][0].get("blockId").is_none());
        }
        assert_eq!(
            store.call("scriptCutImpact", impact(2)).unwrap(),
            json!({"beats":0,"titles":[],"knowledge":0,"tracks":0})
        );
        let mut revision = 2;
        if mode != "undo" {
            let mut beat = json!({"kind":"beat","beatId":"b","title":"Doors","description":"","status":"draft"});
            if mode == "retarget" {
                beat["sceneId"] = json!("inn");
                beat["anchor"] = json!({"kind":"line","id":"two"});
            } else {
                beat["title"] = json!("A different note");
            }
            store
                .call(
                    "saveScriptStoryline",
                    json!({"id":"harbor","revision":2,
                "storylineId":"storm","change":beat}),
                )
                .unwrap();
            revision = 3;
        }
        drop(store);
        let mut store = Store::open(&db).unwrap();
        let mut undo = draft();
        undo["revision"] = json!(revision);
        undo["blocks"] = rows[1]["blocks"].clone();
        undo["blocks"][0].as_object_mut().unwrap().remove("meta");
        for i in 0..3 {
            undo["blocks"][i]["insert"] = json!(true);
            undo["blocks"][i]["restore"] = json!({"revision":1,"position":0});
        }
        undo["updateLinks"] = json!(true);
        store.call("saveScriptScene", undo).unwrap();
        let saved = export(&store);
        assert_eq!(saved[1]["blocks"], rows[1]["blocks"]);
        let project = &saved[0]["project"];
        for key in ["facts", "worldTracks"] {
            assert_eq!(project[key], rows[0]["project"][key]);
        }
        let beat = &project["storylines"][0]["beats"][0];
        match mode {
            "retarget" => assert_eq!(beat["anchor"]["id"], "two"),
            "rename" => assert!(beat.get("anchor").is_none()),
            _ => assert_eq!(project["storylines"], rows[0]["project"]["storylines"]),
        }
        assert_eq!(store.call("scriptCutImpact", impact(1)).unwrap(), original);
        assert_eq!(saved[2], rows[2]);
    }
}

#[test]
fn scene_text_edits_keep_server_styles_between_changes_in_utf16_coordinates() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    let line = &mut rows[1]["blocks"][0];
    line["text"] = json!("A🚢B");
    line["emphasis"] = json!([{"start":1,"end":3,"bold":true,"italic":true}]);
    store.import_paged(stream(&rows)).unwrap();
    let mut change = draft();
    change["blocks"][0]["text"] = json!("🎤A🚢B!");
    change["blocks"][0]["textEdits"] = json!([[0, 0, 2], [4, 4, 1]]);
    let saved = store.call("saveScriptScene", change.clone()).unwrap();
    let block = &saved["scene"]["blocks"][0];
    assert_eq!(
        block["emphasis"],
        json!([{"start":3,"end":5,"bold":true,"italic":true}])
    );
    assert_eq!(block["meta"]["voice"], "pickup");
    assert_eq!(block["meta"]["translations"]["it"]["status"], "review");
    assert!(block.get("textEdits").is_none());
    assert_eq!(&export(&store)[1]["blocks"][0], block);

    // Inserting before a replacement at the same offset is unambiguous.
    change["revision"] = json!(2);
    change["blocks"][0]["text"] = json!("A new boatB");
    change["blocks"][0]["textEdits"] = json!([[0, 2, 0], [3, 3, 5], [3, 5, 4], [6, 7, 0]]);
    let saved = store.call("saveScriptScene", change.clone()).unwrap();
    assert_eq!(
        saved["scene"]["blocks"][0]["emphasis"],
        json!([{"start":6,"end":10,"bold":true,"italic":true}])
    );

    // Older clients still send just the new text.
    change["revision"] = json!(3);
    change["blocks"][0]
        .as_object_mut()
        .unwrap()
        .remove("textEdits");
    change["blocks"][0]["text"] = json!("A new boatB.");
    let legacy = store.call("saveScriptScene", change).unwrap();
    assert_eq!(
        legacy["scene"]["blocks"][0]["emphasis"],
        saved["scene"]["blocks"][0]["emphasis"]
    );
}

#[test]
fn scene_text_edits_can_narrow_replacement_styles_to_original_neighbors() {
    let mut rows = story();
    let line = &mut rows[1]["blocks"][0];
    line["text"] = json!("red");
    let marks = json!([
        {"start":0,"end":1,"bold":true,"italic":true},
        {"start":1,"end":2,"bold":true,"italic":true,"underline":true},
        {"start":2,"end":3,"bold":true,"underline":true}
    ]);
    line["emphasis"] = marks.clone();
    for (edit, expected) in [
        (json!([1, 2, 1]), marks.clone()),
        (
            json!([1, 2, 1, "left"]),
            json!([{"start":0,"end":2,"bold":true,"italic":true},marks[2]]),
        ),
        (
            json!([1, 2, 1, "right"]),
            json!([marks[0],{"start":1,"end":3,"bold":true,"underline":true}]),
        ),
        (
            json!([1, 2, 1, "both"]),
            json!([marks[0],{"start":1,"end":2,"bold":true},marks[2]]),
        ),
    ] {
        let mut store = Store::open(":memory:").unwrap();
        store.import_paged(stream(&rows)).unwrap();
        let mut change = draft();
        change["blocks"][0]["text"] = json!("rid");
        change["blocks"][0]["textEdits"] = json!([edit]);
        let saved = store.call("saveScriptScene", change).unwrap();
        let block = &saved["scene"]["blocks"][0];
        assert_eq!(block["emphasis"], expected, "{edit}");
        assert!(block.get("textEdits").is_none());
        assert_eq!(&export(&store)[1]["blocks"][0], block);
    }

    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&rows)).unwrap();
    for (text, edits) in [
        ("rid", json!([[1, 2, 1, "bold"]])),
        ("rid", json!([[1, 2, 1, 0]])),
        ("rid", json!([[1, 2, 1, null]])),
        ("rid", json!([[1,2,1,{"left":null}]])),
        ("rid", json!([[1, 2, 1, "left", "right"]])),
        ("bed", json!([[0, 1, 1, "left"]])),
        ("bed", json!([[0, 1, 1, "both"]])),
        ("rev", json!([[2, 3, 1, "right"]])),
        ("rev", json!([[2, 3, 1, "both"]])),
        ("bed", json!([[0, 1, 1, "right"]])), // the neighbor adds no restriction
        ("reed", json!([[1, 1, 1, "both"]])),
        ("rd", json!([[1, 2, 0, "left"]])),
        ("rid!", json!([[1, 2, 1, "both"], [1, 3, 2]])),
    ] {
        let mut change = draft();
        change["blocks"][0]["text"] = json!(text);
        change["blocks"][0]["textEdits"] = edits;
        assert_eq!(
            store
                .call("saveScriptScene", change.clone())
                .unwrap_err()
                .code(),
            "invalid",
            "{change}"
        );
    }
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    assert_eq!(export(&store), rows);
}

#[test]
fn scene_text_edits_reject_invalid_maps_without_publishing_a_revision() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    let line = &mut rows[1]["blocks"][0];
    line["text"] = json!("A🚢B");
    line["emphasis"] = json!([{"start":1,"end":3,"bold":true}]);
    store.import_paged(stream(&rows)).unwrap();
    let mut change = draft();
    for (text, edits) in [
        ("A🚢B!", Value::Null),
        ("A🚢B!", json!([])),
        ("A🚢B!", json!([[4, 4]])),
        ("A🚢B!", json!([[0, 0, 0], [4, 4, 1]])),
        ("A🚢B!", json!([[0, 1, 1], [4, 4, 1]])),
        ("A🚢B", json!([[0, 0, 1], [0, 1, 0]])),
        ("A🚢B!!", json!([[4, 4, 1], [4, 4, 1]])),
        ("A🚢B!", json!([[5, 5, 1]])),
        ("A🚢B!", json!([[4, 3, 1]])),
        ("AB", json!([[1, 3, 0], [1, 3, 0]])),
        ("Ab", json!([[3, 4, 1], [1, 3, 0]])),
        ("A🚀B", json!([[2, 3, 1]])),
        ("A🚀B", json!([[1, 3, 1], [3, 3, 1]])),
        ("A🚢B!", json!([[4, 4, u64::MAX]])),
        ("A🚢B!", json!([[1, u64::MAX, 1]])),
        ("X🚢B!", json!([[4, 4, 1]])),
        ("!A🚀B!", json!([[0, 0, 1], [4, 4, 1]])),
        ("!A🚢X", json!([[0, 0, 1]])),
    ] {
        change["blocks"][0]["text"] = json!(text);
        change["blocks"][0]["textEdits"] = edits;
        assert_eq!(
            store
                .call("saveScriptScene", change.clone())
                .unwrap_err()
                .code(),
            "invalid",
            "{change}"
        );
    }
    change["blocks"][0]["text"] = json!("A🚢B!");
    change["blocks"][0]["emphasis"] = json!([{"start":0,"end":1,"underline":true}]);
    change["blocks"][0]["textEdits"] = json!([[4, 4, 1]]);
    assert!(store.call("saveScriptScene", change).is_err());
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    assert_eq!(export(&store), rows);
}

#[test]
fn scene_text_edits_require_an_existing_formatted_paragraph() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    rows[1]["blocks"].as_array_mut().unwrap().push(json!({
        "id":"tail","kind":"action","speaker":"","text":"End",
        "emphasis":[{"start":0,"end":3,"bold":true}]
    }));
    store.import_paged(stream(&rows)).unwrap();
    let mut cut = draft();
    cut["removed"] = json!(["tail"]);
    let mut plain = cut.clone();
    plain["blocks"][0]["text"] = json!("Wait here.!");
    plain["blocks"][0]["textEdits"] = json!([[10, 10, 1]]);
    assert!(store.call("saveScriptScene", plain).is_err());
    store.call("saveScriptScene", cut).unwrap();
    let mut insert = draft();
    insert["revision"] = json!(2);
    insert["blocks"].as_array_mut().unwrap().push(json!({
        "id":"fresh","insert":true,"kind":"action","speaker":"","text":"End!","textEdits":[[3,3,1]]
    }));
    assert!(store.call("saveScriptScene", insert.clone()).is_err());
    insert["blocks"][1]["id"] = json!("tail");
    insert["blocks"][1]["restore"] = json!({"revision":1,"position":0});
    assert!(store.call("saveScriptScene", insert.clone()).is_err());
    insert["blocks"][1]
        .as_object_mut()
        .unwrap()
        .remove("textEdits");
    let restored = store.call("saveScriptScene", insert).unwrap();
    assert_eq!(restored["revision"], 3);
    assert_eq!(
        restored["scene"]["blocks"][1]["emphasis"],
        rows[1]["blocks"][1]["emphasis"]
    );
}

#[test]
fn restored_text_edits_use_each_historical_paragraph_and_reject_bad_maps_atomically() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    let blocks = rows[1]["blocks"].as_array_mut().unwrap();
    blocks[0]["text"] = json!("Go 🚢 now.");
    blocks[0]["emphasis"] = json!([{"start":3,"end":5,"bold":true,"italic":true}]);
    blocks.push(
        json!({"id":"tail","kind":"action","speaker":"","text":"red",
        "emphasis":[{"start":0,"end":1,"bold":true,"italic":true},
            {"start":1,"end":2,"bold":true,"italic":true,"underline":true},
            {"start":2,"end":3,"bold":true,"underline":true}]}),
    );
    store.import_paged(stream(&rows)).unwrap();
    let mut cut = draft();
    cut["blocks"] = json!([]);
    cut["removed"] = json!(["one", "tail"]);
    store.call("saveScriptScene", cut).unwrap();
    let deleted = export(&store);

    let mut undo = draft();
    undo["revision"] = json!(2);
    undo["blocks"] = json!([
        {"id":"one","kind":"dialogue","speaker":"ren","text":"🌊 Go 🚢 now.!","insert":true,
            "restore":{"revision":1,"position":0,"textEdits":[[0,0,3],[10,10,1]]}},
        {"id":"tail","kind":"action","speaker":"","text":"rid","insert":true,
            "restore":{"revision":1,"position":0,"textEdits":[[1,2,1,"both"]]}}
    ]);
    let reject = |db: &mut Store, request| {
        assert_eq!(
            db.call("saveScriptScene", request).unwrap_err().code(),
            "invalid"
        );
    };
    for edits in [
        Value::Null,
        json!([]),
        json!([[0, 0, 1], [10, 10, 1]]),
        json!([[0, 0, 3]]),
    ] {
        let mut bad = undo.clone();
        bad["blocks"][0]["restore"]["textEdits"] = edits;
        reject(&mut store, bad);
    }
    for (field, value) in [
        ("textEdits", json!([[1, 2, 1]])),
        ("emphasis", json!([{"start":0,"end":3,"underline":true}])),
    ] {
        let mut bad = undo.clone();
        bad["blocks"][1][field] = value;
        reject(&mut store, bad);
    }
    let mut bad = undo.clone();
    bad["blocks"][1]["restore"]["emphasis"] = json!([{"start":0,"end":3,"bold":true}]);
    reject(&mut store, bad);
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 2);
    assert_eq!(export(&store), deleted);

    let saved = store.call("saveScriptScene", undo).unwrap();
    assert_eq!(saved["revision"], 3);
    let blocks = &saved["scene"]["blocks"];
    assert_eq!(
        blocks[0]["emphasis"],
        json!([{"start":6,"end":8,"bold":true,"italic":true}])
    );
    assert_eq!(blocks[0]["meta"]["voice"], "pickup");
    assert_eq!(blocks[0]["meta"]["translations"]["it"]["status"], "review");
    assert_eq!(
        blocks[1]["emphasis"][1],
        json!({"start":1,"end":2,"bold":true})
    );
    assert!(!blocks.to_string().contains("textEdits"));
    assert_eq!(&export(&store)[1]["blocks"], blocks);
}

#[test]
fn inserted_dialogue_retains_author_formatting_but_cannot_supply_production_fields() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    rows[1]["status"] = json!("final");
    store.import_paged(stream(&rows)).unwrap();
    let mut edit = draft();
    let line = edit["blocks"][0].clone();
    let tail = json!({
        "id":"tail","insert":true,"kind":"dialogue","speaker":"ren","text":"🌊 High tide.",
        "emphasis":[{"start":0,"end":2,"bold":true}],"cueExtension":"(V.O.)"
    });
    let mut overwrite = edit.clone();
    overwrite["blocks"][0]["emphasis"] = tail["emphasis"].clone();
    assert!(store.call("saveScriptScene", overwrite).is_err());
    for (field, invalid) in [
        ("emphasis", json!([{"start":1,"end":2,"italic":true}])),
        ("emphasis", json!([{"start":0,"end":90,"bold":true}])),
        ("cueExtension", json!("\nINT. PIER")),
        ("kind", json!("action")),
        ("timing", json!({"durationMs":100})),
        ("meta", json!({"status":"final"})),
    ] {
        let mut bad = tail.clone();
        bad[field] = invalid;
        edit["blocks"] = json!([line, bad]);
        assert!(
            store.call("saveScriptScene", edit.clone()).is_err(),
            "{field}"
        );
    }
    assert_eq!(export(&store), rows);
    edit["blocks"] = json!([line, tail]);
    let saved = store.call("saveScriptScene", edit).unwrap();
    let fresh = &saved["scene"]["blocks"][1];
    assert_eq!(fresh["emphasis"], tail["emphasis"]);
    assert_eq!(fresh["cueExtension"], tail["cueExtension"]);
    assert_eq!(fresh["meta"], json!({"status":"draft"}));
    assert_eq!(saved["scene"]["blocks"][0], rows[1]["blocks"][0]);
    assert_eq!(export(&store)[1], saved["scene"]);
}

#[test]
fn incomplete_or_forged_scene_edits_cannot_drop_or_replace_paragraphs() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let mut change = draft();
    let line = change["blocks"][0].clone();
    for invalid in [
        json!([]),
        json!([line, line]),
        json!([line,{"id":"two","kind":"action","speaker":"","text":"Oops","insert":true}]),
        json!([line,{"id":"c","kind":"action","speaker":"","text":"Oops","insert":true}]),
        json!([{"id":"one","kind":"dialogue","speaker":"unknown","text":"Oops"}]),
        json!([{"id":"one","kind":"dialogue","speaker":"ren","text":"Oops","insert":true}]),
        json!([{"id":"one","kind":"dialogue","speaker":"ren","text":"Oops","meta":{"status":"final"}}]),
    ] {
        change["blocks"] = invalid;
        assert!(store.call("saveScriptScene", change.clone()).is_err());
    }
    for (field, value) in [
        ("removed", json!(["one"])),
        ("removed", json!(["two"])),
        ("sceneId", json!("inn")),
        ("position", json!(1)),
        ("choices", json!([])),
    ] {
        let mut change = draft();
        change[field] = value;
        assert!(store.call("saveScriptScene", change).is_err());
    }
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 1);
    assert_eq!(export(&store), story());
}

#[test]
fn paged_recovery_reads_the_pinned_scene_only_in_local_workspaces() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let location = json!({"id":"harbor","revision":1,"sceneId":"pier","position":0});
    let before = store.call("scriptScene", location.clone()).unwrap();
    assert!(before["updatedAt"].as_i64().unwrap() > 0);
    let saved = store.call("saveParagraph", edit()).unwrap();
    let base = store.paged_scene_at("harbor", Some(1), 0, "pier").unwrap();
    assert_eq!(base["scene"], before["scene"]);
    assert_eq!(base["updatedAt"], before["updatedAt"]);
    assert_eq!(base["projectTitle"], "A missing ferry");
    let latest = store.paged_scene_at("harbor", None, 0, "pier").unwrap();
    assert_eq!(latest["scene"], saved["scene"]);
    assert_eq!(latest["updatedAt"], saved["updatedAt"]);
    assert!(store.paged_scene_at("harbor", Some(1), 1, "pier").is_err());
    assert!(store.paged_scene_at("harbor", Some(3), 0, "pier").is_err());
    assert!(matches!(
        store.call("scriptScene", location.clone()),
        Err(Error::Conflict)
    ));
    assert!(store.call("pagedSceneAt", location).is_err());
    store.enable_project_access().unwrap();
    assert!(matches!(
        store.paged_scene_at("harbor", Some(1), 0, "pier"),
        Err(Error::Forbidden)
    ));
}

#[test]
fn locale_folding_checks_lowercase_and_mixed_case_tags_on_lines_and_choices() {
    for (kind, first, second) in [
        ("blocks", "en-GB", "en-gb"),
        ("choices", "EN-gb", "en-GB"),
        ("blocks", "It", "IT"),
    ] {
        let mut store = Store::open(":memory:").unwrap();
        let mut rows = story();
        let translations = json!({
            (first): {"text":"First","status":"review"},
            (second): {"text":"Second","status":"draft"}
        });
        if kind == "blocks" {
            rows[1][kind][0]["meta"]["translations"] = translations;
        } else {
            rows[1][kind][0]["translations"] = translations;
        }
        assert!(matches!(
            store.import_paged(stream(&rows)),
            Err(Error::Invalid("Duplicate language tag"))
        ));
        assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
    }
    let mut rows = story();
    rows[1]["blocks"][0]["meta"]["translations"] = json!({
        "en-GB":{"text":"First","status":"review"},
        "en-us":{"text":"Second","status":"draft"},
        "zh-Hant-TW":{"text":"Third","status":"final"}
    });
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&rows)).unwrap();
    assert_eq!(export(&store)[1], rows[1]);
}

fn comment() -> Value {
    json!({"id":"harbor","author":"Guest","priority":"normal","body":"Can we shorten this?",
        "requestId":uuid::Uuid::new_v4().to_string(),
        "anchor":{"revision":1,"position":0,"sceneId":"pier","kind":"block","targetId":"one","start":0,"end":4}})
}

#[test]
fn paged_comments_are_pinned_to_one_scene_and_survive_edits_and_retries() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let create = comment();
    for (key, value) in [
        ("position", json!(1)),
        ("targetId", json!("two")),
        ("end", json!(87)),
        ("text", json!("forged")),
    ] {
        let mut bad = comment();
        bad["anchor"][key] = value;
        assert!(store.call("reviewCreate", bad).is_err());
    }
    let mut proposal = comment();
    // A replacement may not silently repeat the selected text.
    proposal["suggestion"] = json!("Wait");
    assert!(store.call("reviewCreate", proposal).is_err());
    // Advancing a different scene still permits commenting on an exact quote.
    store
        .call(
            "saveParagraph",
            json!({"id":"harbor","revision":1,"position":1,
        "sceneId":"inn","lineId":"two","text":"A ship leaves."}),
        )
        .unwrap();
    let id = store.call("reviewCreate", create.clone()).unwrap();
    assert_eq!(id, json!({"threadId":1}));
    let mut other = comment();
    other["anchor"] =
        json!({"revision":2,"position":1,"sceneId":"inn","kind":"scene","targetId":"inn"});
    store.call("reviewCreate", other).unwrap();
    let mut choice = comment();
    choice["anchor"] =
        json!({"revision":2,"position":0,"sceneId":"pier","kind":"choice","targetId":"c"});
    store.call("reviewCreate", choice).unwrap();
    let mut edit = edit();
    edit["revision"] = json!(2);
    store.call("saveParagraph", edit).unwrap();
    assert_eq!(store.call("reviewCreate", create).unwrap(), id);
    assert!(matches!(
        store.call("reviewCreate", comment()),
        Err(Error::Conflict)
    ));
    let filter = json!({"id":"harbor","sceneId":"pier"});
    let result = store.call("reviewList", filter.clone()).unwrap();
    assert_eq!(result["revision"], 3);
    assert_eq!(result["version"], 3);
    let items = result["threads"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["anchor"]["text"], "Enter");
    assert_eq!(items[1]["anchor"]["speaker"], "Ren");
    assert_eq!(items[1]["anchor"]["text"], "Wait here.");
    assert_eq!(items[1]["anchor"]["revision"], 1);
    assert_eq!(items[1]["events"].as_array().unwrap().len(), 1);
    assert_eq!(
        store
            .call(
                "reviewList",
                json!({"id":"harbor","sceneId":"pier","since":3})
            )
            .unwrap(),
        json!({"revision":3,"version":3})
    );
    let reattach = json!({"id":"harbor","threadId":1,"version":1,"action":"reattach","author":"Writer",
        "requestId":uuid::Uuid::new_v4().to_string(),"anchor":{"revision":3,"position":1,"sceneId":"inn","kind":"block","targetId":"two"}});
    store.call("reviewUpdate", reattach).unwrap();
    assert_eq!(
        store.call("reviewList", filter).unwrap()["threads"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let moved = store
        .call("reviewList", json!({"id":"harbor","sceneId":"inn"}))
        .unwrap();
    assert_eq!(
        moved["threads"][0]["events"][1]["previousAnchor"]["text"],
        "Wait here."
    );
    assert_eq!(moved["threads"][0]["anchor"]["text"], "A ship leaves.");
}

#[test]
fn script_map_pages_parallel_edges_and_loops_without_sending_the_script() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    rows[0]["project"]["startSceneId"] = json!("inn");
    rows[1]["choices"][0]["label"] = json!("航".repeat(300));
    rows[2]["choices"] =
        json!([{"id":"loop","target":"inn","label":"Stay","condition":"","effect":""}]);
    for n in 1..36 {
        rows[1]["choices"].as_array_mut().unwrap().push(json!({
            "id":format!("edge{n}"),"target":"inn","label":format!("Route {n}"),"condition":"","effect":""
        }));
    }
    store.import_paged(stream(&rows)).unwrap();
    let page = |offset| json!({"id":"harbor","revision":1,"sceneId":"inn","offset":offset});
    let mut labels = Vec::new();
    for offset in [0, 16, 32] {
        let map = store.call("scriptMap", page(offset)).unwrap();
        assert_eq!(map["total"], 37);
        assert_eq!(map["rows"][0]["id"], "pier");
        assert_eq!(map["rows"][0]["choices"], 36);
        assert_eq!(map["rows"][1]["start"], true);
        assert!(map["rows"][0].get("blocks").is_none());
        assert!(!map.to_string().contains("Aspetta"));
        assert!(!map.to_string().contains("Wait here"));
        let edges = map["edges"].as_array().unwrap();
        assert!(edges.len() <= 16);
        if offset == 0 {
            assert_eq!(edges[0]["source"], "inn");
            assert_eq!(
                edges[1]["choice"]["label"]
                    .as_str()
                    .unwrap()
                    .chars()
                    .count(),
                120
            );
            assert!(edges[1]["choice"].get("translations").is_none());
        }
        labels.extend(
            edges
                .iter()
                .map(|edge| edge["choice"]["id"].as_str().unwrap().to_owned()),
        );
    }
    let mut expected = vec!["loop".to_owned(), "c".to_owned()];
    expected.extend((1..36).map(|n| format!("edge{n}")));
    assert_eq!(labels, expected);
    for (scene, route, offset) in [
        ("inn", "loop", 0),
        ("inn", "edge15", 16),
        ("pier", "edge15", 0),
        ("inn", "edge35", 32),
        ("pier", "edge35", 32),
    ] {
        let map = store
            .call(
                "scriptMap",
                json!({"id":"harbor","revision":1,"sceneId":scene,"choiceId":route}),
            )
            .unwrap();
        assert_eq!(map["offset"], offset);
        let mut query = page(offset);
        query["sceneId"] = json!(scene);
        assert_eq!(map, store.call("scriptMap", query).unwrap());
    }
    for (scene, route) in [("pier", "loop"), ("inn", "gone")] {
        assert!(matches!(
            store.call(
                "scriptMap",
                json!({"id":"harbor","revision":1,"sceneId":scene,"choiceId":route}),
            ),
            Err(Error::NotFound)
        ));
    }
    let mut ambiguous = page(16);
    ambiguous["choiceId"] = json!("edge15");
    assert!(matches!(
        store.call("scriptMap", ambiguous),
        Err(Error::Invalid(_))
    ));
    for offset in [1, 48, usize::MAX] {
        assert!(store.call("scriptMap", page(offset)).is_err());
    }
    assert_eq!(export(&store), rows);
    store
        .call(
            "saveScriptChoice",
            change_choice(1, 0, "pier", json!({"kind":"remove","id":"c"})),
        )
        .unwrap();
    assert!(matches!(
        store.call("scriptMap", page(0)),
        Err(Error::Conflict)
    ));
    let mut updated = page(0);
    updated["revision"] = json!(2);
    let next = store.call("scriptMap", updated.clone()).unwrap();
    assert_eq!(next["total"], 36);
    assert_eq!(next["edges"][1]["choice"]["id"], "edge1");
    updated["sceneId"] = json!("missing");
    assert!(matches!(
        store.call("scriptMap", updated),
        Err(Error::NotFound)
    ));
}

#[test]
fn script_map_scope_folds_groups_preserves_parallel_routes_and_pins_edits() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    rows[0]["project"]["outline"] = json!([
        {"type":"group","id":"empty","kind":"folder","title":"Harbor","summary":"","children":[]},
        {"type":"group","id":"chapter","kind":"act","title":"Harbor","summary":"Private notes","children":[
            {"type":"group","id":"interior","kind":"chapter","title":"Arrival","summary":"",
             "children":[{"type":"scene","id":"pier"}]}]},
        {"type":"scene","id":"inn"}
    ]);
    for i in 1..18 {
        rows[1]["choices"].as_array_mut().unwrap().push(json!({
            "id":format!("edge{i}"),"target":"inn","label":"Stay","condition":"","effect":""
        }));
    }
    rows[1]["choices"].as_array_mut().unwrap().push(json!({
        "id":"wait","target":"pier","label":"Wait again","condition":"","effect":""
    }));
    rows[2]["choices"] = json!([
        {"id":"return","target":"pier","label":"Return","condition":"","effect":""},
        {"id":"loop","target":"inn","label":"Start over","condition":"","effect":""}]);
    store.import_paged(stream(&rows)).unwrap();
    let call = |store: &mut Store, extra: Value| {
        let mut req = json!({"id":"harbor","revision":1});
        req.as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        store.call("scriptMapScope", req)
    };
    let map = call(&mut store, json!({"anchor":"pier"})).unwrap();
    assert_eq!(map["total"], 3);
    assert_eq!(map["focus"], 1);
    assert_eq!(map["rows"][0]["count"], 0);
    assert_eq!(map["rows"][1]["count"], 1);
    assert_eq!(map["rows"][1]["start"], true);
    assert_eq!(map["rows"][2]["position"], 1);
    assert_eq!(
        map["edges"],
        json!([
        {"source":1,"target":2,"count":18,"label":""},
        {"source":2,"target":1,"count":1,"label":"Return"},
        {"source":2,"target":2,"count":1,"label":"Start over"}])
    );
    assert_eq!(map["incoming"], 0);
    assert_eq!(map["outgoing"], 0);
    assert!(!map.to_string().contains("Private notes"));
    let pair = |offset| json!({"inspect":{"kind":"pair","source":1,"target":2,"offset":offset}});
    let first = call(&mut store, pair(0)).unwrap();
    assert_eq!(first["total"], 18);
    assert_eq!(first["routes"].as_array().unwrap().len(), 16);
    assert_eq!(first["routes"][0]["id"], "c");
    assert_eq!(first["routes"][0]["target"]["id"], "inn");
    for secret in ["translations", "blocks", "Wait here", "Entra"] {
        assert!(!first.to_string().contains(secret));
    }
    let last = call(&mut store, pair(16)).unwrap();
    assert_eq!(last["routes"][1]["id"], "edge17");
    let child = call(&mut store, json!({"scope":"interior"})).unwrap();
    assert_eq!(child["parent"], "chapter");
    assert_eq!(child["rows"][0]["id"], "pier");
    assert_eq!(child["edges"][0]["label"], "Wait again");
    assert_eq!(child["incoming"], 1);
    assert_eq!(child["outgoing"], 18);
    let links = call(
        &mut store,
        json!({"scope":"chapter","inspect":{"kind":"outside","offset":16}}),
    )
    .unwrap();
    assert_eq!(links["total"], 19);
    assert_eq!(links["routes"][2]["source"]["id"], "inn");
    assert_eq!(links["routes"][2]["target"]["id"], "pier");
    assert_eq!(
        call(&mut store, json!({"scope":"empty"})).unwrap()["rows"],
        json!([])
    );
    for invalid in [
        pair(1),
        pair(32),
        json!({"scope":"interior","anchor":"inn"}),
        json!({"scope":"missing"}),
        json!({"offset":usize::MAX}),
        json!({"inspect":{"kind":"pair","source":0,"target":2,"offset":0}}),
    ] {
        assert!(call(&mut store, invalid).is_err());
    }
    assert_eq!(export(&store), rows);
    store
        .call(
            "saveScriptChoice",
            change_choice(1, 0, "pier", json!({"kind":"remove","id":"c"})),
        )
        .unwrap();
    assert!(matches!(call(&mut store, pair(0)), Err(Error::Conflict)));
    let updated = store
        .call("scriptMapScope", json!({"id":"harbor","revision":2}))
        .unwrap();
    assert_eq!(updated["edges"][0]["count"], 17);
}

#[test]
fn script_map_scope_locates_a_late_scene_without_an_outline_or_losing_page_crossings() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    rows[0]["sceneCount"] = json!(65);
    for i in 2..65 {
        rows.push(
            json!({"id":format!("s{i}"),"title":"Road","heading":"","synopsis":"","notes":"",
            "status":"draft","blocks":[],"choices":[]}),
        );
    }
    rows[1]["choices"][0]["target"] = json!("s64");
    rows[65]["choices"] =
        json!([{"id":"back","target":"pier","label":"Back","condition":"","effect":""}]);
    store.import_paged(stream(&rows)).unwrap();
    let request = json!({"id":"harbor","revision":1});
    let first = store.call("scriptMapScope", request.clone()).unwrap();
    assert_eq!(first["rows"].as_array().unwrap().len(), 32);
    assert_eq!(first["total"], 65);
    assert_eq!(first["incoming"], 1);
    assert_eq!(first["outgoing"], 1);
    assert_eq!(first["external"][0], 2);
    assert_eq!(first["external"][1], 0);
    for (tile, total) in [(0, 2), (1, 0)] {
        let routes = store
            .call(
                "scriptMapScope",
                json!({"id":"harbor","revision":1,
            "inspect":{"kind":"outside","offset":0,"tile":tile}}),
            )
            .unwrap();
        assert_eq!(routes["total"], total);
    }
    assert!(matches!(
        store.call(
            "scriptMapScope",
            json!({"id":"harbor","revision":1,
        "inspect":{"kind":"outside","offset":0,"tile":32}})
        ),
        Err(Error::NotFound)
    ));
    let mut query = request.clone();
    query["anchor"] = json!("s64");
    let tail = store.call("scriptMapScope", query.clone()).unwrap();
    assert_eq!(tail["focus"], 0);
    assert_eq!(tail["offset"], 64);
    assert_eq!(tail["rows"][0]["id"], "s64");
    assert_eq!(tail["incoming"], 1);
    assert_eq!(tail["outgoing"], 1);
    query["offset"] = json!(32);
    assert!(store.call("scriptMapScope", query).is_err());
    assert_eq!(export(&store), rows);
}

#[test]
fn reviewers_can_read_current_paged_scenes_and_comment_only_while_authorized() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Reader", Role::Reviewer),
        ("Writer", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let location = json!({"id":"harbor","revision":1,"position":0,"sceneId":"pier"});
    let page = json!({"id":"harbor"});
    let current = store
        .workspace_call(Some(&accounts[1]), "scriptScene", location.clone())
        .unwrap();
    assert_eq!(current["scene"]["id"], "pier");
    assert!(matches!(
        store.workspace_call(Some(&accounts[1]), "saveParagraph", edit()),
        Err(Error::Forbidden)
    ));
    store.enable_project_access().unwrap();
    let mut run =
        |i, action: &str, payload| store.managed_call(&accounts[i], &accounts, action, payload);
    assert!(matches!(
        run(1, "scriptPage", page.clone()),
        Err(Error::Forbidden)
    ));
    let mut acl = run(0, "projectAccess", page.clone()).unwrap();
    let share = |version: Value, members: Value| json!({"id":"harbor","owner":"Admin","version":version,"members":members});
    run(0,"updateProjectAccess",share(acl["version"].take(),json!([{"username":"Reader","access":"reviewer"},{"username":"Writer","access":"reviewer"}]))).unwrap();
    for i in [1, 2] {
        assert_eq!(
            run(i, "scriptPage", page.clone()).unwrap()["rows"][0]["id"],
            "pier"
        );
        assert_eq!(run(i, "scriptScene", location.clone()).unwrap(), current);
        for (action, data) in [
            ("saveScriptScene", draft()),
            ("saveScriptTranslations", translation_edit()),
            ("saveScriptChoice", declare_switch(1, 0, "lamp", "Lantern")),
            ("scriptChoiceContext", location.clone()),
            ("scriptMapScope", json!({"id":"harbor","revision":1})),
            (
                "scriptMap",
                json!({"id":"harbor","revision":1,"sceneId":"pier"}),
            ),
            (
                "scriptCutImpact",
                json!({"id":"harbor","revision":1,"blockIds":["one"]}),
            ),
            ("scriptPlay", preview(&[])),
            ("storyTestList", json!({"id":"harbor","revision":1})),
            (
                "storyTestArcVisits",
                json!({"id":"harbor","revision":1,"arcId":"trust"}),
            ),
            (
                "storyTestCapturePreview",
                json!({"id":"harbor","revision":1,"route":preview(&[])["route"]}),
            ),
            (
                "storyTestSave",
                json!({"id":"harbor","revision":1,"name":"Test","notes":"","route":preview(&[])["route"]}),
            ),
            (
                "saveScriptChoice",
                change_choice(1, 0, "pier", json!({"kind":"remove","id":"c"})),
            ),
            (
                "placeScriptScene",
                placement(1, "inn", false, json!({"move":"pier"})),
            ),
            ("saveParagraph", edit()),
            ("scriptCast", location.clone()),
            ("scriptCharacters", json!({"id":"harbor","revision":1})),
            (
                "scriptCharacters",
                json!({"id":"harbor","revision":1,"view":{"kind":"page"}}),
            ),
            (
                "scriptCharacters",
                json!({"id":"harbor","revision":1,"view":{"kind":"profile","characterId":"ren"}}),
            ),
            (
                "scriptCharacters",
                json!({"id":"harbor","revision":1,"view":{"kind":"files"}}),
            ),
            (
                "scriptRelationships",
                json!({"id":"harbor","revision":1,"characterId":"ren","picker":{"only":true}}),
            ),
            (
                "scriptAppearances",
                json!({"id":"harbor","revision":1,"characterId":"ren"}),
            ),
            (
                "scriptCharacterArcs",
                json!({"id":"harbor","revision":1,"characterId":"ren"}),
            ),
            (
                "scriptRelationships",
                json!({"id":"harbor","revision":1,"characterId":"ren"}),
            ),
            (
                "saveScriptRelationship",
                json!({"id":"harbor","revision":1,"characterId":"ren","peerId":"lee",
                    "change":{"kind":"relationship","reverse":false,"label":"Follows","description":""}}),
            ),
            (
                "saveScriptArc",
                json!({"id":"harbor","revision":1,"characterId":"ren",
                "change":{"kind":"arc","title":"Trust","description":"","low":"","high":"","initial":0}}),
            ),
            (
                "scriptStorylines",
                json!({"id":"harbor","revision":1,"sceneId":"pier"}),
            ),
            (
                "saveScriptStoryline",
                json!({"id":"harbor","revision":1,
                "change":{"kind":"storyline","title":"The ferry","status":"draft","color":"#883342","summary":""}}),
            ),
            ("saveScriptCharacter", new_person()),
            ("reviewUpdate", page.clone()),
            ("prepareScriptEdit", page.clone()),
        ] {
            assert!(
                matches!(run(i, action, data), Err(Error::Forbidden)),
                "{action}"
            );
        }
    }
    run(1, "reviewCreate", comment()).unwrap();
    let review = run(2, "reviewList", page.clone()).unwrap();
    assert_eq!(review["threads"][0]["events"][0]["authorId"], "Reader");
    run(0, "saveParagraph", edit()).unwrap();
    assert!(matches!(
        run(1, "scriptScene", location.clone()),
        Err(Error::Conflict)
    ));
    let acl = run(0, "projectAccess", page.clone()).unwrap();
    run(
        0,
        "updateProjectAccess",
        share(acl["version"].clone(), json!([])),
    )
    .unwrap();
    for action in ["scriptPage", "reviewList", "reviewCreate", "scriptScene"] {
        assert!(matches!(
            run(1, action, page.clone()),
            Err(Error::Forbidden)
        ));
    }
}

#[test]
fn review_overview_pages_searches_replies_and_does_not_download_threads() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    for n in 1..=42 {
        let mut input = comment();
        input["body"] = json!(format!("Check the direction {n}."));
        if n % 10 == 0 {
            input["priority"] = json!("high");
            input["assignee"] = json!("Morgan");
        }
        store.call("reviewCreate", input).unwrap();
    }
    store
        .call(
            "reviewReply",
            json!({"id":"harbor","author":"Nina","body":"Café by the sea","threadId":1,
        "requestId":uuid::Uuid::new_v4().to_string()}),
        )
        .unwrap();
    store
        .call(
            "reviewUpdate",
            json!({"id":"harbor","author":"Writer","action":"resolve","threadId":40,"version":1,
        "requestId":uuid::Uuid::new_v4().to_string()}),
        )
        .unwrap();
    let mut search = |options: Value| {
        let result = store
            .call("reviewList", json!({"id":"harbor","overview":options}))
            .unwrap();
        assert!(result.get("threads").is_none());
        result["overview"].clone()
    };
    assert_eq!(
        search(json!({"scope":{"assigned":["mORgan"]}}))["matches"],
        3
    );
    assert_eq!(search(json!({"scope":"unassigned"}))["matches"], 38);
    assert_eq!(
        search(json!({"scope":"priority","status":"resolved"}))["matches"],
        1
    );
    assert_eq!(search(json!({"scope":{"scene":"inn"}}))["matches"], 0);
    assert_eq!(search(json!({"scope":"imported"}))["matches"], 0);
    assert_eq!(search(json!({"scope":"suggestions"}))["matches"], 0);
    let open = search(json!({}));
    assert_eq!(open["matches"], 41);
    assert_eq!(open["rows"].as_array().unwrap().len(), 40);
    assert_eq!(open["rows"][0]["threadId"], 1);
    assert_eq!(open["rows"][0]["position"], 0);
    assert_eq!(open["rows"][0]["body"], "Check the direction 1.");
    assert!(open["rows"][0].get("events").is_none());
    let end = search(json!({"offset":40}));
    assert_eq!(end["rows"].as_array().unwrap().len(), 1);
    assert_eq!(end["rows"][0]["threadId"], 2);
    assert_eq!(
        search(json!({"query":"cafe\u{301}"}))["rows"][0]["author"],
        "Nina"
    );
    assert_eq!(
        search(json!({"query":"NINA"}))["rows"][0]["body"],
        "Café by the sea"
    );
    for query in ["THE PIER", "Wait here", "Ren"] {
        assert_eq!(search(json!({"status":"all","query":query}))["matches"], 42);
    }
    assert_eq!(
        search(json!({"status":"high","query":"morGAN"}))["matches"],
        3
    );
    assert_eq!(
        search(json!({"status":"resolved"}))["rows"][0]["threadId"],
        40
    );
    let same = store
        .call(
            "reviewList",
            json!({"id":"harbor","overview":{},"since":44}),
        )
        .unwrap();
    assert!(same.get("overview").is_none() && same.get("threads").is_none());
    for request in [
        json!({"id":"harbor","overview":{},"sceneId":"pier"}),
        json!({"id":"harbor","overview":{"offset":100001}}),
        json!({"id":"harbor","overview":{"query":"x".repeat(161)},"since":44}),
        json!({"id":"harbor","overview":{"status":"unknown"}}),
        json!({"id":"harbor","overview":{"scope":{"assigned":[""]}}}),
        json!({"id":"harbor","overview":{"scope":{"assigned":["A","B","C","D"]}}}),
    ] {
        assert!(store.call("reviewList", request).is_err());
    }
}

fn placement(revision: i64, anchor: &str, before: bool, change: Value) -> Value {
    json!({"id":"harbor","revision":revision,"anchorId":anchor,"before":before,"change":change})
}

#[test]
fn arranging_scenes_keeps_immutable_content_and_outline_membership_across_pages() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut store = Store::open(&path).unwrap();
    let mut script = long_script(83);
    script[1]["productionNumber"] = json!("12B");
    script[1]["section"] = json!("Fog");
    let leaves: Vec<_> = script
        .iter()
        .skip(1)
        .map(|s| json!({"type":"scene","id":s["id"]}))
        .collect();
    script[0]["project"]["outline"] = json!([
        {"type":"group","id":"act1","title":"Arrival","summary":"","kind":"act","children":leaves[..40]},
        {"type":"group","id":"act2","title":"Crossing","summary":"","kind":"act","children":[
           {"type":"group","id":"ch2","title":"Night","summary":"","kind":"chapter","children":leaves[40..]}
        ]}
    ]);
    store.import_paged(stream(&script)).unwrap();
    store.call("reviewCreate", comment()).unwrap();
    let overview = json!({"id":"harbor","overview":{"status":"all","offset":0,"query":""}});
    let add = placement(
        1,
        "pier",
        true,
        json!({"insert":{"title":"  Low water  ","heading":"EXT. SEA - DAY","productionNumber":"12A"}}),
    );
    let first = store.call("placeScriptScene", add.clone()).unwrap();
    assert_eq!(first["position"], 0);
    assert_eq!(first["revision"], 2);
    assert!(matches!(
        store.call("placeScriptScene", add),
        Err(Error::Conflict)
    ));
    let rows = export(&store);
    assert_eq!(rows[0]["project"]["startSceneId"], "pier");
    assert_eq!(rows[1]["title"], "Low water");
    assert_eq!(rows[1]["section"], "Fog");
    assert_eq!(rows[1]["blocks"][0]["kind"], "action");
    assert_eq!(rows[1]["id"], first["sceneId"]);
    assert_eq!(&rows[2..], &script[1..]);
    let moved = store
        .call(
            "placeScriptScene",
            placement(2, "extra-82", false, json!({"move":"pier"})),
        )
        .unwrap();
    assert_eq!(moved["position"], 83);
    assert_eq!(moved["revision"], 3);
    let rows = export(&store);
    assert_eq!(rows[84], script[1]);
    assert_eq!(
        rows[0]["project"]["outline"][1]["children"][0]["children"][43]["id"],
        "pier"
    );
    assert_eq!(
        rows[0]["project"]["outline"][0]["children"][0]["id"],
        first["sceneId"]
    );
    assert_eq!(&rows[2..84], &script[2..]);
    let db = Connection::open(&path).unwrap();
    let count = |q| db.query_row(q, [], |r| r.get::<_, i64>(0)).unwrap();
    assert_eq!(count("SELECT count(*) FROM scene_versions"), 84);
    assert_eq!(
        count("SELECT count(*) FROM line_history_events WHERE revision>1"),
        1
    );
    assert_eq!(
        count("SELECT count(*) FROM revision_provenance WHERE operation='create' AND revision=1"),
        1
    );
    assert_eq!(
        count(
            "SELECT count(*) FROM revision_provenance WHERE operation='save' AND revision IN (2,3)"
        ),
        2
    );
    assert_eq!(
        store.call("reviewList", overview.clone()).unwrap()["overview"]["rows"][0]["position"],
        83
    );
    store.call("reviewCreate", comment()).unwrap();
    assert_eq!(
        store.call("reviewList", overview).unwrap()["overview"]["rows"][1]["position"],
        83
    );
    let anchor = store
        .call("reviewList", json!({"id":"harbor","sceneId":"pier"}))
        .unwrap();
    assert_eq!(anchor["threads"][0]["anchor"]["position"], 0);
    assert_eq!(
        store.paged_scene_at("harbor", None, 0, "pier").unwrap()["position"],
        83
    );
    assert!(store.paged_scene_at("harbor", Some(1), 83, "pier").is_err());
    let mut peer = draft();
    peer["reconcile"] = json!(true);
    let receipt = store.call("saveScriptScene", peer).unwrap();
    assert_eq!(receipt["position"], 83);
    assert_eq!(receipt["reconciledFrom"], 1);
    let mut stale = edit();
    stale["reconcile"] = json!(true);
    assert!(matches!(
        store.call("saveParagraph", stale),
        Err(Error::Conflict)
    ));
    let page = store
        .call(
            "scriptPage",
            json!({"id":"harbor","query":"Wait here","text":true}),
        )
        .unwrap();
    assert_eq!(page["rows"][0]["position"], 83);
    let after = export(&store);
    assert_eq!(after[84]["title"], "Outgoing tide");
    assert_eq!(after[84]["blocks"], script[1]["blocks"]);
    assert_eq!(after[84]["choices"], script[1]["choices"]);
    let mut copy = Store::open(":memory:").unwrap();
    copy.import_paged(stream(&after)).unwrap();
    assert_eq!(export(&copy), after);
}

#[test]
fn scene_placement_rejects_ambiguous_requests_and_invalidates_a_stale_proof() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut store = Store::open(&path).unwrap();
    let mut script = story();
    script[1]["productionNumber"] = json!("4b");
    script[0]["project"]["startSceneId"] = json!("inn");
    store.import_paged(stream(&script)).unwrap();
    for change in [
        json!({"move":"missing"}),
        json!({"move":"inn"}),
        json!({"insert":{"title":" "}}),
        json!({"insert":{"title":"Night","id":"x"}}),
        json!({"insert":{"title":"Night","productionNumber":"4B"}}),
        json!({"insert":{"title":"Night","productionNumber":"*"}}),
        json!({"insert":{"title":"Night"},"move":"pier"}),
    ] {
        assert!(
            store
                .call("placeScriptScene", placement(1, "inn", true, change))
                .is_err()
        );
    }
    let same = store
        .call(
            "placeScriptScene",
            placement(1, "inn", true, json!({"move":"pier"})),
        )
        .unwrap();
    assert_eq!(same["revision"], 1);
    assert_eq!(export(&store), script);
    let request = placement(1, "pier", true, json!({"move":"inn"}));
    let saved = store.call("placeScriptScene", request).unwrap();
    assert_eq!(saved["position"], 0);
    assert_eq!(export(&store)[0]["project"]["startSceneId"], "inn");
    let db = Connection::open(&path).unwrap();
    db.execute("UPDATE scene_versions SET content=x'00'", [])
        .unwrap();
    assert!(
        store
            .call(
                "placeScriptScene",
                placement(2, "inn", true, json!({"insert":{"title":"Late"}}))
            )
            .is_err()
    );
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 2);
}

fn change_choice(revision: i64, position: usize, scene: &str, change: Value) -> Value {
    json!({"id":"harbor","revision":revision,"position":position,"sceneId":scene,"change":change,"reconcile":true})
}

fn declare_switch(revision: i64, position: usize, key: &str, name: &str) -> Value {
    let (scene, target) = if position == 0 {
        ("pier", "inn")
    } else {
        ("inn", "pier")
    };
    let mut request = change_choice(
        revision,
        position,
        scene,
        json!({
            "kind":"add","index":0,"fields":{
                "label":"Remember this","target":target,"condition":"","effect":"",
                "logic":{"mode":"all","tests":[{"variable":key,"op":"eq","value":0}],
                    "effects":[{"variable":key,"op":"toggle","value":0}]}
            }
        }),
    );
    request["newVariables"] = json!([{"id":key,"name":name,"description":"One flag per visit","kind":"switch","initial":0}]);
    request
}

#[test]
fn choice_and_declarations_share_one_revision_and_survive_fresh_reads() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("variables.db");
    let mut store = Store::open(&path).unwrap();
    let mut expected = story();
    store.import_paged(stream(&expected)).unwrap();
    let mut request = declare_switch(1, 0, "gate", "Gate unlocked");
    request["newVariables"].as_array_mut().unwrap().extend([
        json!({"id":"keys","kind":"number","min":-2,"max":5,"initial":1,"name":"Keys","description":""}),
        json!({"id":"weather","kind":"enum","options":["Rain","Snow"],"initial":0,"name":"Weather","description":""}),
    ]);
    let mut choice = request["change"]["fields"].clone();
    choice["label"] = json!("Enter");
    choice["logic"]["tests"]
        .as_array_mut()
        .unwrap()
        .push(json!({"variable":"keys","op":"ge","value":1}));
    choice["logic"]["effects"]
        .as_array_mut()
        .unwrap()
        .push(json!({"variable":"weather","op":"set","value":1}));
    request["change"] = json!({"kind":"update","index":0,"id":"c","fields":choice});
    let receipt = store.call("saveScriptChoice", request.clone()).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["choiceId"], "c");
    assert!(matches!(
        store.call("saveScriptChoice", request.clone()),
        Err(Error::Conflict)
    ));
    expected[0]["project"]["variables"] = request["newVariables"].clone();
    expected[1]["choices"][0]["logic"] = choice["logic"].clone();
    assert_eq!(export(&store), expected);
    drop(store);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(export(&store), expected);
    let info = store
        .call(
            "scriptChoiceContext",
            json!({"id":"harbor","revision":2,"sceneId":"inn","position":1}),
        )
        .unwrap();
    assert_eq!(info["variables"], request["newVariables"]);
    let mut reuse = declare_switch(2, 1, "gate", "Gate unlocked");
    reuse.as_object_mut().unwrap().remove("newVariables");
    assert_eq!(
        store.call("saveScriptChoice", reuse).unwrap()["revision"],
        3
    );
    assert_eq!(export(&store)[0], expected[0]);
    let full = store
        .call(
            "copyScript",
            json!({"id":"harbor","revision":3,"title":"Second draft","paged":false}),
        )
        .unwrap();
    let project = store.call("get", json!({"id":full["id"]})).unwrap();
    assert_eq!(project["variables"], request["newVariables"]);
    assert_eq!(
        project["scenes"][0]["choices"][0],
        expected[1]["choices"][0]
    );
}

#[test]
fn unrelated_saves_preserve_concurrent_declarations_but_collisions_require_review() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let first = declare_switch(1, 1, "gate", "Gate");
    let second = declare_switch(1, 0, "light", "Light");
    store.call("saveScriptChoice", first.clone()).unwrap();
    for collision in [
        declare_switch(1, 0, "other", " gate "),
        declare_switch(1, 0, "gate", "Different"),
    ] {
        assert!(matches!(
            store.call("saveScriptChoice", collision),
            Err(Error::Conflict)
        ));
    }
    let result = store.call("saveScriptChoice", second.clone()).unwrap();
    assert_eq!(result["reconciledFrom"], 1);
    assert_eq!(result["revision"], 3);
    let saved = export(&store);
    assert_eq!(
        saved[0]["project"]["variables"],
        json!([first["newVariables"][0], second["newVariables"][0]])
    );
    for row in [1, 2] {
        let key = &saved[0]["project"]["variables"][2 - row]["id"];
        assert_eq!(
            saved[row]["choices"][0]["logic"]["tests"][0]["variable"],
            *key
        );
    }
    let mut paragraph = edit();
    paragraph["revision"] = json!(3);
    paragraph["reconcile"] = json!(true);
    store
        .call("saveScriptChoice", declare_switch(3, 1, "bell", "Bell"))
        .unwrap();
    assert_eq!(
        store.call("saveParagraph", paragraph).unwrap()["reconciledFrom"],
        3
    );
    assert_eq!(
        export(&store)[0]["project"]["variables"]
            .as_array()
            .unwrap()
            .len(),
        3
    );
}

#[test]
fn invalid_declarations_and_late_metadata_failures_roll_back_the_entire_choice() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("atomic.db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = story();
    rows[0]["project"]["variables"] =
        json!([{"id":"first","name":"Gate","description":"","kind":"switch","initial":0}]);
    store.import_paged(stream(&rows)).unwrap();
    let valid = declare_switch(1, 0, "lamp", "Lantern");
    let mut invalid = vec![
        declare_switch(1, 0, "first", "New name"),
        declare_switch(1, 0, "switch", "GATE"),
    ];
    for (pointer, value) in [
        ("/newVariables/0/id", json!("unused")),
        ("/newVariables/0/initial", json!(2)),
        (
            "/newVariables/0/description",
            json!("d".repeat(32 * 1024 * 1024)),
        ),
        ("/change/fields/logic/tests/0/value", json!(2)),
        ("/change", json!({"kind":"remove","id":"c"})),
        (
            "/newVariables",
            json!([valid["newVariables"][0], valid["newVariables"][0]]),
        ),
    ] {
        let mut bad = valid.clone();
        *bad.pointer_mut(pointer).unwrap() = value;
        invalid.push(bad);
    }
    let stats = || {
        Connection::open(&path).unwrap().query_row("SELECT (SELECT COUNT(*) FROM scene_versions),(SELECT COUNT(*) FROM revision_provenance),(SELECT COUNT(*) FROM line_history_events)", [], |row| Ok((row.get::<_,i64>(0)?,row.get::<_,i64>(1)?,row.get::<_,i64>(2)?))).unwrap()
    };
    let original = stats();
    for request in invalid {
        assert!(matches!(
            store.call("saveScriptChoice", request),
            Err(Error::Invalid(_))
        ));
        assert_eq!(stats(), original);
        assert_eq!(export(&store), rows);
    }
    assert_eq!(
        store.call("saveScriptChoice", valid).unwrap()["revision"],
        2
    );
    assert_eq!(stats().0, original.0 + 1);
}

#[test]
fn paged_choice_rules_order_translations_history_and_references_survive_reopening() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("script.db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = story();
    rows[0]["project"]["variables"] =
        json!([{"id":"lamp","name":"Light","description":"","kind":"switch","initial":0}]);
    store.import_paged(stream(&rows)).unwrap();
    let context =
        |rev| json!({"id":"harbor","revision":rev,"sceneId":"pier","position":0,"choiceId":"c"});
    let initial = store.call("scriptChoiceContext", context(1)).unwrap();
    assert_eq!(initial["target"]["title"], "The inn");
    assert_eq!(initial["variables"][0]["name"], "Light");
    let fields = json!({"target":"pier","label":"Go back","condition":"door","effect":"bell","once":true,
        "logic":{"mode":"any","tests":[{"variable":"lamp","op":"eq","value":0}],
        "effects":[{"variable":"lamp","op":"toggle","value":0}]},
        "prior":{"mode":"all","tests":[{"choice":"c","taken":true}]}});
    let add = change_choice(1, 1, "inn", json!({"kind":"add","fields":fields,"index":0}));
    let created = store.call("saveScriptChoice", add.clone()).unwrap();
    let key = created["choiceId"].as_str().unwrap();
    assert_eq!(created["scene"]["choices"][0]["id"], key);
    assert_eq!(created["scene"]["choices"][0]["logic"], fields["logic"]);
    assert!(matches!(
        store.call("saveScriptChoice", add),
        Err(Error::Conflict)
    ));
    let info = store.call("scriptChoiceContext", context(2)).unwrap();
    assert_eq!(info["usage"]["dependents"], 1);
    assert_eq!(info["usage"]["examples"][0]["id"], key);
    assert_eq!(info["usage"]["examples"][0]["scene"]["title"], "The inn");
    let removal = change_choice(1, 0, "pier", json!({"kind":"remove","id":"c"}));
    assert!(matches!(
        store.call("saveScriptChoice", removal),
        Err(Error::Invalid(_))
    ));
    let add = change_choice(
        1,
        0,
        "pier",
        json!({"kind":"add","fields":fields,"index":0}),
    );
    let next = store.call("saveScriptChoice", add).unwrap();
    assert_eq!(next["reconciledFrom"], 1);
    assert_eq!(next["revision"], 3);
    assert_eq!(next["scene"]["choices"][1], rows[1]["choices"][0]);
    let order = json!({"kind":"update","id":"c","index":0,"fields":{
        "label":"Enter","target":"inn","condition":"","effect":"","once":true}});
    let moved = store
        .call(
            "saveScriptChoice",
            change_choice(3, 0, "pier", order.clone()),
        )
        .unwrap();
    assert_eq!(
        moved["scene"]["choices"][0]["translations"]["it"]["status"],
        "final"
    );
    assert_eq!(moved["scene"]["choices"][0]["id"], "c");
    let same = store
        .call(
            "saveScriptChoice",
            change_choice(4, 0, "pier", order.clone()),
        )
        .unwrap();
    assert_eq!(same["revision"], 4);
    let mut reroute = order;
    reroute["fields"]["target"] = json!("pier");
    let result = store
        .call("saveScriptChoice", change_choice(4, 0, "pier", reroute))
        .unwrap();
    let choice = &result["scene"]["choices"][0];
    assert_eq!(
        choice["translations"]["it"],
        json!({"text":"Entra","status":"review"})
    );
    assert_eq!(result["scene"]["blocks"], rows[1]["blocks"]);
    let mut store = Store::open(&path).unwrap();
    let linked = store
        .call(
            "scriptChoiceContext",
            json!({"id":"harbor","sceneId":"inn",
       "position":1,"revision":5,"choiceId":key}),
        )
        .unwrap();
    assert_eq!(linked["prior"][0]["scene"]["id"], "pier");
    assert_eq!(linked["prior"][0]["label"], "Enter");
    assert_eq!(
        store.call("scriptChoiceContext", context(5)).unwrap()["usage"]["dependents"],
        2
    );
    for (rev, pos, scene, id) in [
        (5, 1, "inn", key),
        (6, 0, "pier", next["choiceId"].as_str().unwrap()),
        (7, 0, "pier", "c"),
    ] {
        let saved = store
            .call(
                "saveScriptChoice",
                change_choice(rev, pos, scene, json!({"kind":"remove","id":id})),
            )
            .unwrap();
        assert_eq!(saved["revision"], rev + 1);
    }
    let exported = export(&store);
    assert_eq!(exported[1]["choices"], json!([]));
    assert_eq!(exported[2]["choices"], json!([]));
    let db = Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row(
            "SELECT COUNT(*) FROM line_history_events WHERE line_id='c' AND revision IN (4,5,8)",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        3
    );
    let mut copy = Store::open(":memory:").unwrap();
    copy.import_paged(stream(&exported)).unwrap();
    assert_eq!(export(&copy), exported);
}

#[test]
fn paged_choice_edit_rejects_forged_metadata_dangling_references_and_stale_rules() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    rows[0]["project"]["storylines"] = json!([{"id":"storm","title":"Storm","status":"draft",
      "color":"#2266cc","summary":"","beats":[{"id":"b","sceneId":"pier","title":"Doors",
      "status":"draft","description":"","anchor":{"kind":"choice","id":"c"}}]}]);
    store.import_paged(stream(&rows)).unwrap();
    let context = store
        .call(
            "scriptChoiceContext",
            json!({"id":"harbor","revision":1,"sceneId":"pier","position":0,"choiceId":"c"}),
        )
        .unwrap();
    assert_eq!(context["usage"]["beat"], "Doors");
    let fields = json!({"label":"Open","condition":"","effect":"","target":"inn"});
    for mut f in [
        json!({"translations":{}}),
        json!({"target":"unknown"}),
        json!({"id":"c"}),
        json!({"prior":{"mode":"all","tests":[{"choice":"one","taken":true}]}}),
        json!({"prior":{"mode":"any","tests":[{"choice":"c","taken":false}]}}),
        json!({"logic":{"mode":"all","tests":[],"effects":[{"op":"set","variable":"unknown","value":0}]}}),
    ] {
        let mut bad = fields.clone();
        bad.as_object_mut()
            .unwrap()
            .append(f.as_object_mut().unwrap());
        let change = json!({"kind":"update","id":"c","fields":bad,"index":0});
        assert!(
            store
                .call("saveScriptChoice", change_choice(1, 0, "pier", change))
                .is_err()
        );
    }
    for change in [
        json!({"kind":"remove","id":"c"}),
        json!({"kind":"remove","id":"ghost"}),
        json!({"kind":"add","index":2,"fields":fields}),
        json!({"kind":"update","id":"one","index":0,"fields":fields}),
    ] {
        assert!(
            store
                .call("saveScriptChoice", change_choice(1, 0, "pier", change))
                .is_err()
        );
    }
    assert_eq!(export(&store), rows);
    let choice = change_choice(
        1,
        0,
        "pier",
        json!({"kind":"update","id":"c","index":0,"fields":fields}),
    );
    store
        .call(
            "placeScriptScene",
            placement(1, "inn", false, json!({"move":"pier"})),
        )
        .unwrap();
    let saved = store.call("saveScriptChoice", choice.clone()).unwrap();
    assert_eq!(saved["position"], 1);
    assert_eq!(saved["scene"]["choices"][0]["label"], "Open");
    assert!(matches!(
        store.call("saveScriptChoice", choice),
        Err(Error::Conflict)
    ));
}

#[test]
fn objective_triggers_and_flag_syntax_protect_paged_choices() {
    let mut rows = story();
    rows[0]["project"]["objectives"] = json!([{"id":"goal","title":"Safe passage","notes":"","published":true,
         "stages":[{"id":"stage","title":"Reach port","notes":"","text":"Arrive safely","mode":"all",
         "requires":[],"outcome":"active","trigger":{"kind":"choice","target":"c"}}]}]);
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&rows)).unwrap();
    let context = store
        .call(
            "scriptChoiceContext",
            json!({"id":"harbor","revision":1,"sceneId":"pier",
        "position":0,"choiceId":"c"}),
        )
        .unwrap();
    assert_eq!(context["usage"]["stage"], "Reach port");
    for change in [
        json!({"kind":"remove","id":"c"}),
        json!({"kind":"update","id":"c","index":0,"fields":{"target":"inn","label":"Visit","condition":"!","effect":""}}),
        json!({"kind":"add","index":0,"fields":{"target":"inn","label":"Wait","condition":"","effect":"if door"}}),
    ] {
        assert!(matches!(
            store.call("saveScriptChoice", change_choice(1, 0, "pier", change)),
            Err(Error::Invalid(_))
        ));
    }
    assert_eq!(export(&store), rows);
}

#[test]
fn background_choice_reads_release_the_workspace_and_recheck_the_requested_revision() {
    use std::time::{Duration, Instant};
    let dir = tempdir().unwrap();
    let path = dir.path().join("context.sqlite3");
    // Small projects take the synchronous path. Include enough scenes to
    // exercise the same background check used for production scripts.
    let mut rows = story();
    for i in 2..129 {
        let mut extra = rows[2].clone();
        extra["id"] = json!(format!("scene{i}"));
        extra["blocks"][0]["id"] = json!(format!("line{i}"));
        rows.push(extra);
    }
    rows[0]["sceneCount"] = json!(129);
    Store::open(&path)
        .unwrap()
        .import_paged(stream(&rows))
        .unwrap();
    let mut store = Store::open(&path).unwrap();
    let request = json!({"id":"harbor","revision":1,"sceneId":"pier","position":0,
        "choiceId":"c","background":true});
    assert_eq!(
        store.call("scriptChoiceContext", request.clone()).unwrap(),
        json!({"pending":true})
    );
    let page = store
        .call("scriptPage", json!({"id":"harbor","revision":1}))
        .unwrap();
    assert_eq!(page["rows"][1]["title"], "The inn");
    let deadline = Instant::now() + Duration::from_secs(10);
    let result = loop {
        let context = store.call("scriptChoiceContext", request.clone()).unwrap();
        if context["pending"] != true {
            break context;
        }
        assert!(Instant::now() < deadline);
        std::thread::sleep(Duration::from_millis(5));
    };
    assert_eq!(result["target"]["id"], "inn");
    assert_eq!(
        store.call("scriptChoiceContext", request.clone()).unwrap(),
        result
    );
    // If another writer publishes a revision while the dialog is open, the
    // original location can no longer stand in for the current dependencies.
    let mut store = Store::open(&path).unwrap();
    assert_eq!(
        store.call("scriptChoiceContext", request.clone()).unwrap(),
        json!({"pending":true})
    );
    store
        .call(
            "saveParagraph",
            json!({"id":"harbor","revision":1,"sceneId":"pier","position":0,
        "lineId":"one","text":"Wait for me."}),
        )
        .unwrap();
    assert!(matches!(
        store.call("scriptChoiceContext", request),
        Err(Error::Conflict)
    ));
}

fn new_person() -> Value {
    json!({"id":"harbor","revision":1,"fields":{"name":"Beatrice","color":"#5468af","description":"Radio operator",
        "profile":{"role":"Guide","aliases":"Bee, B","actor":"Mae","voice":"Soft","pronunciation":"Bee",
            "goals":"Get home.","fields":[{"name":"Uniform","value":"Blue"}]}}})
}

#[test]
fn paged_profile_edits_reuse_scene_records_and_track_both_sides_of_a_conversation() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("cast.db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = story();
    rows[2]["blocks"][0] = json!({"id":"two","kind":"dialogue","speaker":"ren","text":"Listen.",
        "meta":{"listener":"ren"}});
    rows[2]["castIds"] = json!(["ren"]);
    store.import_paged(stream(&rows)).unwrap();
    let created = store.call("saveScriptCharacter", new_person()).unwrap();
    let key = created["character"]["id"].as_str().unwrap();
    assert_eq!(created["revision"], 2);
    assert!(matches!(
        store.call("saveScriptCharacter", new_person()),
        Err(Error::Conflict)
    ));
    let mut rename = json!({"id":"harbor","revision":2,"characterId":"ren",
        "fields":{"name":"Renée","description":"Archivist","color":"#bb4422"}});
    let updated = store.call("saveScriptCharacter", rename.clone()).unwrap();
    assert_eq!(updated["revision"], 3);
    rename["revision"] = json!(3);
    assert_eq!(store.call("saveScriptCharacter", rename).unwrap(), updated);
    let db = Connection::open(&path).unwrap();
    assert_eq!(
        db.query_row("SELECT count(*) FROM scene_versions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    assert_eq!(
        db.query_row(
            "SELECT count(*) FROM line_history_events WHERE revision=3 AND flags=16",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        2
    );
    assert_eq!(
        store.paged_scene_at("harbor", Some(1), 0, "pier").unwrap()["speakers"]["ren"],
        "Ren"
    );
    assert_eq!(
        store.paged_scene_at("harbor", Some(3), 0, "pier").unwrap()["speakers"]["ren"],
        "Renée"
    );
    assert_eq!(export(&store)[1..], rows[1..]);
    let find = |rev: i64, k: &str| json!({"id":"harbor","revision":rev,"characterId":k});
    let hits = store.call("scriptAppearances", find(3, "ren")).unwrap();
    assert_eq!(hits["lines"], 2);
    assert_eq!(hits["listening"], 1);
    assert_eq!(hits["rows"][1]["listed"], true);
    let mut write = draft();
    write["blocks"][0]["speaker"] = json!(key);
    write["revision"] = json!(3);
    let saved = store.call("saveScriptScene", write).unwrap();
    assert_eq!(saved["speakers"][key], "Beatrice");
    assert_eq!(saved["scene"]["blocks"][0]["meta"]["voice"], "pickup");
    assert_eq!(
        store.call("scriptAppearances", find(4, "ren")).unwrap()["lines"],
        1
    );
    store
        .call(
            "placeScriptScene",
            placement(4, "inn", false, json!({"move":"pier"})),
        )
        .unwrap();
    let hits = store.call("scriptAppearances", find(5, key)).unwrap();
    assert_eq!(hits["rows"][0]["scene"]["position"], 1);
    assert_eq!(hits["rows"][0]["first"], "one");
    let mut other = Store::open(&path).unwrap();
    assert_eq!(other.call("scriptAppearances", find(5, key)).unwrap(), hits);
    let data = other
        .call("scriptCharacters", json!({"id":"harbor","revision":5}))
        .unwrap();
    assert!(data.get("scenes").is_none());
    assert_eq!(data["characters"][1], created["character"]);
    assert_eq!(data["characters"][0], updated["character"]);
}

#[test]
fn paged_profiles_reject_foreign_media_overwrites_and_dangling_portraits() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let mut asset = store
        .call("putAsset", json!({"mime":"image/png","base64":png}))
        .unwrap();
    asset["id"] = json!("pic");
    asset["name"] = json!("Portrait.png");
    asset["description"] = json!("");
    let mut create = new_person();
    create["fields"]["profile"]["portrait"] = json!("pic");
    create["fields"]["profile"]["assetIds"] = json!(["pic"]);
    assert!(store.call("saveScriptCharacter", create.clone()).is_err());
    let mut unlinked = new_person();
    unlinked["assets"] = json!([asset]);
    assert!(store.call("saveScriptCharacter", unlinked).is_err());
    create["assets"] = json!([asset]);
    let saved = store.call("saveScriptCharacter", create.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    let before = export(&store);
    assert_eq!(before[0]["project"]["assets"][0], asset);
    assert_eq!(
        before[0]["project"]["characters"][1]["profile"]["portrait"],
        "pic"
    );
    create["revision"] = json!(2);
    create["assets"][0]["name"] = json!("Overwrite.png");
    assert!(store.call("saveScriptCharacter", create.clone()).is_err());
    create["assets"] = json!([]);
    for (k, v) in [
        ("color", json!("blue")),
        ("name", json!(" ")),
        ("id", json!("ren")),
        ("description", json!("x".repeat(32 * 1024 * 1024))),
    ] {
        let mut bad = create.clone();
        bad["fields"][k] = v;
        assert!(store.call("saveScriptCharacter", bad).is_err());
    }
    assert_eq!(before, export(&store));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 2);
}

fn duplicate(id: &str, revision: i64, paged: bool, title: &str) -> Value {
    json!({"id":id,"revision":revision,"paged":paged,"title":title})
}

#[test]
fn library_copies_preserve_dialogue_translations_and_links_without_copying_history() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("workspace.db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&story())).unwrap();
    store.call("reviewCreate", comment()).unwrap();
    store.call("saveParagraph", edit()).unwrap();
    let mut snapshot = export(&store);
    let source = json!({"id":"harbor","revision":2});
    let preview = store.call("scriptCopyInfo", source.clone()).unwrap();
    assert_eq!(preview["scenes"], 2);
    assert_eq!(preview["entries"], 3);
    let original_title = snapshot[0]["project"]["title"].clone();
    let mut id = String::from("harbor");
    let mut revision = 2;
    for (paged, title) in [
        (true, "Night watch"),
        (false, "Harbour \"A\""),
        (false, "Harbour B"),
        (true, "夜景"),
    ] {
        let request = duplicate(&id, revision, paged, title);
        let info = store
            .call("scriptCopyInfo", json!({"id":id,"revision":revision}))
            .unwrap();
        let result = store.call("copyScript", request).unwrap();
        assert_ne!(result["id"], id);
        assert_eq!(result["revision"], 1);
        assert_eq!(result["paged"], paged);
        id = result["id"].as_str().unwrap().to_owned();
        revision = 1;
        let mut bytes = Vec::new();
        store.export_paged(&id, Some(1), &mut bytes).unwrap();
        snapshot[0]["project"]["id"] = json!(id);
        snapshot[0]["project"]["title"] = json!(title);
        let actual = String::from_utf8(bytes)
            .unwrap()
            .lines()
            .map(|l| serde_json::from_str(l).unwrap())
            .collect::<Vec<Value>>();
        assert_eq!(snapshot, actual);
        assert_eq!(
            store.call("reviewList", json!({"id":id})).unwrap()["threads"],
            json!([])
        );
        let history = store
            .call("lineHistory", json!({"id":id,"revision":1,"lineId":"one"}))
            .unwrap();
        assert_eq!(history["entries"].as_array().unwrap().len(), 1);
        if !paged {
            let project = store.call("get", json!({"id":id})).unwrap();
            assert_eq!(
                info["bytes"].as_u64().unwrap() as usize + serde_json::to_vec(title).unwrap().len()
                    - 2,
                serde_json::to_vec(&project).unwrap().len()
            );
        }
    }
    assert_eq!(export(&store)[0]["project"]["title"], original_title);
    let archive = store.call("archive", source).unwrap();
    assert_eq!(archive["revision"], 3);
    assert_eq!(archive["paged"], true);
    assert_eq!(
        store.call("list", json!({"archived":true})).unwrap(),
        json!([archive])
    );
    assert!(
        store
            .call("copyScript", duplicate("harbor", 3, true, "Hidden"))
            .is_err()
    );
    assert!(store.export_paged("harbor", None, Vec::new()).is_err());
    drop(store);
    let file = tmp.path().join("backup");
    let copy = tmp.path().join("restored.db");
    let report = backup::create(&path, &file).unwrap();
    backup::restore(&file, &copy, Some(&report.sha256), false).unwrap();
    let mut restored = Store::open(copy).unwrap();
    let live = restored
        .call("unarchive", json!({"id":"harbor","revision":3}))
        .unwrap();
    assert_eq!(live["revision"], 4);
    snapshot[0]["project"]["title"] = original_title;
    snapshot[0]["project"]["id"] = json!("harbor");
    assert_eq!(export(&restored), snapshot);
    assert_eq!(
        restored.call("reviewList", json!({"id":"harbor"})).unwrap()["threads"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let mut save = edit();
    save["revision"] = json!(4);
    save["text"] = json!("Try again.");
    assert_eq!(restored.call("saveParagraph", save).unwrap()["revision"], 5);
}

#[test]
fn library_copy_is_atomic_and_binds_the_source_revision() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("source.db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&story())).unwrap();
    let db = Connection::open(&path).unwrap();
    for action in ["scriptCopyInfo", "copyScript", "archive"] {
        let request = if action == "copyScript" {
            duplicate("harbor", 2, true, "Stale")
        } else {
            json!({"id":"harbor","revision":2})
        };
        assert!(matches!(store.call(action, request), Err(Error::Conflict)));
    }
    db.execute_batch("CREATE TRIGGER stop_copy BEFORE INSERT ON scene_versions
    WHEN NEW.project_id!='harbor' AND (SELECT count(*) FROM scene_versions WHERE project_id=NEW.project_id)>0
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END;").unwrap();
    assert!(
        store
            .call("copyScript", duplicate("harbor", 1, true, "Aborted"))
            .is_err()
    );
    for (table, key) in [
        ("projects", "id"),
        ("line_history_events", "id"),
        ("revisions", "id"),
        ("script_directory", "project_id"),
        ("scene_versions", "project_id"),
    ] {
        assert_eq!(
            db.query_row(
                &format!("SELECT count(*) FROM {table} WHERE {key}!='harbor'"),
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            0
        );
    }
    assert_eq!(export(&store), story());
    db.execute_batch("DROP TRIGGER stop_copy; UPDATE scene_versions SET content=x'00' WHERE rowid=(SELECT max(rowid) FROM scene_versions)").unwrap();
    assert!(matches!(
        store.call("copyScript", duplicate("harbor", 1, true, "Damaged")),
        Err(Error::Corrupt)
    ));
    assert!(matches!(
        store.call("archive", json!({"id":"harbor","revision":1})),
        Err(Error::Corrupt)
    ));
    assert_eq!(
        store
            .call("list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn library_permissions_follow_the_original_and_each_copy_has_its_own_owner() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    store.enable_project_access().unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Reader", Role::Reviewer),
        ("Writer", Role::Editor),
        ("Second", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut run =
        |i, action: &str, payload| store.managed_call(&accounts[i], &accounts, action, payload);
    let page = json!({"id":"harbor","revision":1});
    let acl = run(0, "projectAccess", json!({"id":"harbor"})).unwrap();
    run(0,"updateProjectAccess",json!({"id":"harbor","owner":"Admin","version":acl["version"],"members":[
        {"username":"Reader","access":"reviewer"},{"username":"Writer","access":"editor"},{"username":"Second","access":"reviewer"}
    ]})).unwrap();
    for i in [1, 3] {
        assert!(matches!(
            run(i, "scriptCopyInfo", page.clone()),
            Err(Error::Forbidden)
        ));
        assert!(matches!(
            run(i, "copyScript", duplicate("harbor", 1, true, "Other")),
            Err(Error::Forbidden)
        ));
    }
    assert!(matches!(
        run(2, "archive", page.clone()),
        Err(Error::Forbidden)
    ));
    let copy = run(2, "copyScript", duplicate("harbor", 1, true, "My draft")).unwrap();
    let rights = run(2, "projectAccess", json!({"id":copy["id"]})).unwrap();
    assert_eq!(rights["owner"], "Writer");
    assert_eq!(rights["members"], json!([]));
    run(0, "archive", page).unwrap();
    assert!(matches!(
        run(2, "copyScript", duplicate("harbor", 2, true, "Hidden")),
        Err(Error::Forbidden)
    ));
    assert!(matches!(
        run(2, "unarchive", json!({"id":"harbor","revision":2})),
        Err(Error::Forbidden)
    ));
    assert_eq!(run(2, "list", json!({})).unwrap()[0]["id"], copy["id"]);
    run(0, "unarchive", json!({"id":"harbor","revision":2})).unwrap();
    assert_eq!(run(1, "list", json!({})).unwrap()[0]["revision"], 3);
}

#[test]
fn library_new_script_rejects_replacing_existing_or_oversized_inputs() {
    let mut store = Store::open(":memory:").unwrap();
    let rows = story();
    let mut project = rows[0]["project"].clone();
    project["scenes"] = json!(rows[1..]);
    let seed = json!({"project":project});
    let result = store.call("createPagedScript", seed.clone()).unwrap();
    assert_eq!(result["id"], "harbor");
    assert_eq!(result["revision"], 1);
    assert_eq!(export(&store), rows);
    assert!(matches!(
        store.call("createPagedScript", seed),
        Err(Error::Conflict)
    ));
    project["revision"] = json!(1);
    assert!(
        store
            .call("createPagedScript", json!({"project":project}))
            .is_err()
    );
    project["revision"] = json!(0);
    project["id"] = json!("heavy");
    project["scenes"][0]["notes"] = json!("A".repeat(4 * 1024 * 1024));
    assert!(
        store
            .call("createPagedScript", json!({"project":project}))
            .is_err()
    );
    store.call("save", json!({"project":project})).unwrap();
    let info = store
        .call("scriptCopyInfo", json!({"id":"heavy","revision":1}))
        .unwrap();
    assert_eq!(info["largeScene"], true);
    assert!(
        store
            .call("copyScript", duplicate("heavy", 1, true, "Too large"))
            .is_err()
    );
    assert_eq!(
        store
            .call("list", json!({}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

fn preview(path: &[&str]) -> Value {
    json!({"id":"harbor","revision":1,"setup":true,
        "route":{"start":"pier","initial":[],"initialValues":{},"path":path}})
}

#[test]
fn paged_play_replays_the_same_decisions_state_and_journal_as_the_full_script() {
    let mut rows = story();
    rows[0]["project"]["variables"] = json!([
        {"id":"cash","name":"Coins","kind":"number","min":0,"max":6,"initial":3,"description":""},
        {"id":"wet","name":"Wet","kind":"switch","initial":0,"description":""},
        {"id":"sky","name":"Sky","kind":"enum","initial":0,"options":["Rain","Snow"],"description":""}
    ]);
    rows[0]["project"]["startSceneId"] = json!("inn");
    rows[0]["project"]["objectives"] = json!([{"id":"goal","title":"Safe passage","notes":"","published":true,
         "stages":[{"id":"stage","title":"Reach port","notes":"","text":"Arrive safely","mode":"all",
         "requires":[],"outcome":"active","trigger":{"kind":"choice","target":"c"}}]}]);
    rows[1]["choices"][0]["once"] = json!(true);
    rows[1]["choices"][0]["effect"] = json!("paid");
    rows[1]["choices"][0]["logic"] = json!({"mode":"any","tests":[
        {"variable":"cash","op":"ge","value":2},{"variable":"wet","op":"eq","value":1}],
        "effects":[{"variable":"cash","op":"add","value":-2},{"variable":"wet","op":"toggle","value":0},
        {"variable":"sky","op":"set","value":1}]});
    rows[2]["choices"] = json!([
        {"id":"exit","target":"pier","condition":"","effect":"!paid","label":"Return"},
        {"id":"again","target":"inn","condition":"paid","effect":"","label":"Wait",
        "prior":{"mode":"all","tests":[{"choice":"c","taken":true}]},
        "logic":{"mode":"all","tests":[],"effects":[{"variable":"cash","op":"add","value":4}]}}
    ]);
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&rows)).unwrap();
    let mut full = rows[0]["project"].clone();
    full["scenes"] = json!(&rows[1..]);
    for path in [
        &[][..],
        &["c"],
        &["c", "again"],
        &["c", "again", "again"],
        &["c", "exit"],
        &["c"],
        &[],
    ] {
        let page = store.call("scriptPlay", preview(path)).unwrap();
        let frame = store
            .call("play", json!({"project":full,"path":path,"start":"pier"}))
            .unwrap();
        assert_eq!(page["frame"], frame);
        assert_eq!(page["scene"]["id"], frame["sceneId"]);
        let mut source = rows[1 + page["position"].as_u64().unwrap() as usize].clone();
        source["blocks"][0].as_object_mut().unwrap().remove("meta");
        source["choices"][0]
            .as_object_mut()
            .unwrap()
            .remove("translations");
        assert_eq!(page["scene"], source);
        assert_eq!(page["variables"], full["variables"]);
        if path.last() == Some(&"exit") {
            assert_eq!(frame["blocked"][0]["consumed"], true);
            assert_eq!(frame["flags"], json!([]));
        }
    }
    let mut req = preview(&[]);
    req["route"]["start"] = json!("");
    req["setup"] = json!(false);
    let default = store.call("scriptPlay", req).unwrap();
    assert_eq!(default["scene"]["id"], "inn");
    assert_eq!(default["frame"]["blocked"][0]["priorFailed"], json!([0]));
    assert_eq!(default["prior"]["c"], "Enter");
    assert!(default.get("variables").is_none());
    let mut req = preview(&["c"]);
    req["route"]["initialValues"] = json!({"cash":0,"wet":1});
    req["route"]["initial"] = json!(["night"]);
    let frame = store.call("scriptPlay", req).unwrap()["frame"].take();
    assert_eq!(frame["values"], json!({"cash":0,"wet":0,"sky":1}));
    assert_eq!(frame["flags"], json!(["night", "paid"]));
    assert_eq!(export(&store), rows);
}

#[test]
fn paged_play_rejects_invalid_steps_and_refreshes_unchanged_labels_on_edit() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let mut req = preview(&["c"]);
    req["route"]["start"] = json!("");
    assert_eq!(
        store.call("scriptPlay", req.clone()).unwrap()["scene"]["id"],
        "inn"
    );
    for (field, value) in [
        ("start", json!("missing")),
        ("path", json!(["one"])),
        ("path", json!(["c", "c"])),
        ("initialValues", json!({"coins":3})),
        ("initial", json!(["!flag"])),
        ("path", json!(vec!["c"; 100_001])),
        ("values", json!({})),
    ] {
        let mut bad = preview(&[]);
        bad["route"][field] = value;
        assert!(
            matches!(store.call("scriptPlay", bad), Err(Error::Invalid(_))),
            "{field}"
        );
    }
    let request = change_choice(
        1,
        0,
        "pier",
        json!({"kind":"update","id":"c","index":0,
        "fields":{"label":"Enter","target":"pier","condition":"ticket","effect":"!ticket","once":true}}),
    );
    store.call("saveScriptChoice", request).unwrap();
    assert!(matches!(
        store.call("scriptPlay", req.clone()),
        Err(Error::Conflict)
    ));
    req["revision"] = json!(2);
    assert!(matches!(
        store.call("scriptPlay", req.clone()),
        Err(Error::Invalid(_))
    ));
    req["route"]["initial"] = json!(["ticket"]);
    let page = store.call("scriptPlay", req.clone()).unwrap();
    assert_eq!(page["frame"]["trail"], json!(["pier", "pier"]));
    assert_eq!(page["frame"]["flags"], json!([]));
    assert_eq!(page["frame"]["blocked"][0]["consumed"], true);
    req["route"]["path"] = json!(["c", "c"]);
    assert!(matches!(
        store.call("scriptPlay", req),
        Err(Error::Invalid(_))
    ));
}

#[test]
fn paged_play_transmits_only_the_source_reading_copy() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    rows[1]["notes"] = json!("a".repeat(500_000));
    rows[1]["synopsis"] = json!("not on the page");
    rows[1]["blocks"][0]["cueExtension"] = json!("(V.O.)");
    rows[1]["blocks"][0]["meta"]["translations"]["it"]["text"] = json!("y".repeat(50_000));
    rows[1]["choices"][0]["translations"]["it"]["text"] = json!("z".repeat(50_000));
    store.import_paged(stream(&rows)).unwrap();
    let page = store.call("scriptPlay", preview(&[])).unwrap();
    assert!(page.to_string().len() < 2048);
    assert_eq!(page["scene"]["blocks"][0]["cueExtension"], "(V.O.)");
    assert_eq!(page["scene"]["blocks"][0]["text"], "Wait here.");
    assert_eq!(page["speakers"]["ren"], "Ren");
    assert_eq!(page["scene"]["notes"], "");
    assert_eq!(page["scene"]["synopsis"], "");
    assert!(page["scene"]["blocks"][0].get("meta").is_none());
    assert!(page["scene"]["choices"][0].get("translations").is_none());
    let current = store
        .call(
            "scriptScene",
            json!({"id":"harbor","revision":1,"position":0,"sceneId":"pier"}),
        )
        .unwrap();
    assert_eq!(current["scene"], rows[1]);
    assert_eq!(export(&store), rows);
}

#[test]
fn paged_story_tests_match_full_replay_including_loops_menu_order_and_other_starts() {
    let mut rows = story();
    rows[0]["sceneCount"] = json!(3);
    rows[0]["project"]["startSceneId"] = json!("inn");
    rows[0]["project"]["variables"] = json!([
        {"id":"cash","name":"Coins","kind":"number","min":0,"max":6,"initial":3,"description":""}
    ]);
    rows[1]["choices"][0]["effect"] = json!("paid");
    rows[1]["choices"][0]["logic"] = json!({"mode":"all","tests":[],
        "effects":[{"variable":"cash","op":"add","value":-1}]});
    rows[2]["choices"] = json!([
        {"id":"z","target":"pier","condition":"","effect":"","label":"Return"},
        {"id":"a","target":"inn","condition":"paid","effect":"","label":"Wait",
            "prior":{"mode":"all","tests":[{"choice":"c","taken":true}]}},
        {"id":"b","target":"bay","condition":"","effect":"","label":"Leave"}
    ]);
    rows.push(json!({"id":"bay","title":"The bay","status":"draft","heading":"","notes":"","synopsis":"",
        "blocks":[],"choices":[{"id":"d","target":"pier","condition":"","effect":"","label":"Row back"}]}));
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(stream(&rows)).unwrap();
    let before = export(&db);
    let mut project = rows[0]["project"].clone();
    project["scenes"] = json!(&rows[1..]);
    let mut full = Store::open(":memory:").unwrap();
    full.call("save", json!({"project":project})).unwrap();
    let mut selection = json!({"id":"harbor","revision":1,"tests":[]});
    let mut normal = selection.clone();
    for (name, start, path) in [
        ("From entry", "", vec!["z", "c", "a", "z", "c"]),
        ("Explicit", "pier", vec!["c"]),
    ] {
        let request = json!({"id":"harbor","revision":1,"name":name,"notes":"Director",
            "route":{"start":start,"initial":[],"initialValues":{"cash":5},"path":path}});
        for (store, target) in [(&mut db, &mut selection), (&mut full, &mut normal)] {
            let case = store.call("storyTestSave", request.clone()).unwrap();
            target["tests"]
                .as_array_mut()
                .unwrap()
                .push(json!({"testId":case["testId"],"version":1}));
        }
    }
    let mut report = db.call("storyTestRun", selection.clone()).unwrap();
    let expected = full.call("storyTestRun", normal).unwrap();
    assert_eq!(report["script"]["scenes"], 3);
    assert_eq!(report["script"]["choices"], 5);
    assert_eq!(
        report["script"]["titles"],
        json!({"inn":"The inn","pier":"The pier"})
    );
    assert_eq!(report["coverage"]["taken"].as_array().unwrap().len(), 3);
    assert_eq!(report["coverage"]["allowed"].as_array().unwrap().len(), 4);
    report.as_object_mut().unwrap().remove("script");
    for (row, reference) in report["results"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .zip(expected["results"].as_array().unwrap())
    {
        assert_eq!(row["passed"], true);
        row["testId"] = reference["testId"].clone();
    }
    assert_eq!(report, expected);
    let portable = db.call("storyTestExport", selection.clone()).unwrap();
    assert!(!portable.as_str().unwrap().contains("Director"));
    let replay = plotema_core::run_story_tests(
        project,
        serde_json::from_str(portable.as_str().unwrap()).unwrap(),
    )
    .unwrap();
    assert_eq!(replay["passed"], 2);
    selection["continuity"] = json!(true);
    assert!(db.call("storyTestRun", selection).is_err());
    let mut play = preview(&["c", "z", "c", "a"]);
    play["history"] = json!(true);
    let labels = db.call("scriptPlay", play).unwrap();
    assert_eq!(
        labels["history"],
        json!({"titles":{"pier":"The pier","inn":"The inn"},"prompts":{"c":"Enter","z":"Return","a":"Wait"}})
    );
    assert_eq!(before, export(&db));
}

#[test]
fn paged_story_tests_recheck_current_rules_versions_and_failed_recaptures() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("script.db");
    let mut db = Store::open(&path).unwrap();
    db.import_paged(stream(&story())).unwrap();
    let case = db
        .call(
            "storyTestSave",
            json!({"id":"harbor","revision":1,"name":"Visit the inn","notes":"",
        "route":preview(&["c"])["route"]}),
        )
        .unwrap();
    let select = |revision, version| json!({"id":"harbor","revision":revision,"tests":[{"testId":case["testId"],"version":version}]});
    let update = |revision, version| {
        json!({"id":"harbor","revision":revision,"testId":case["testId"],"version":version,
        "name":"Updated","notes":"Crossing","recapture":true})
    };
    let change = |revision, condition: &str| {
        change_choice(
            revision,
            0,
            "pier",
            json!({"kind":"update","id":"c","index":0,"fields":{
            "label":"Visit","target":"inn","condition":condition,"effect":"ticket"}}),
        )
    };
    db.call("saveParagraph", edit()).unwrap();
    assert!(matches!(
        db.call("storyTestRun", select(1, 1)),
        Err(Error::Conflict)
    ));
    assert_eq!(
        db.call("storyTestRun", select(2, 1)).unwrap()["results"][0]["passed"],
        true
    );
    db.call("saveScriptChoice", change(2, "")).unwrap();
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let changed = db.call("storyTestRun", select(3, 1)).unwrap();
    assert_eq!(changed["results"][0]["first"]["at"], 1);
    assert_eq!(changed["results"][0]["first"]["key"], "ticket");
    assert_eq!(
        db.call("storyTestUpdate", update(3, 1)).unwrap()["version"],
        2
    );
    assert!(matches!(
        db.call("storyTestRun", select(3, 1)),
        Err(Error::Conflict)
    ));
    assert_eq!(
        db.call("storyTestRun", select(3, 2)).unwrap()["results"][0]["passed"],
        true
    );
    db.call("saveScriptChoice", change(3, "permit")).unwrap();
    let locked = db.call("storyTestRun", select(4, 2)).unwrap();
    assert_eq!(locked["results"][0]["steps"], 0);
    assert_eq!(locked["results"][0]["first"]["code"], "locked");
    assert_eq!(locked["script"]["prompts"]["c"], "Visit");
    assert!(db.call("storyTestUpdate", update(4, 2)).is_err());
    let head = json!({"id":"harbor","revision":4});
    let cases = db.call("storyTestList", head.clone()).unwrap();
    assert_eq!(cases[0]["version"], 2);
    assert_eq!(cases[0]["revision"], 3);
    db.call(
        "storyTestDelete",
        json!({"id":"harbor","revision":4,"testId":case["testId"],"version":2}),
    )
    .unwrap();
    assert_eq!(db.call("storyTestList", head).unwrap(), json!([]));
}

#[test]
fn capture_preview_checks_the_path_and_shares_only_the_visited_turns() {
    let mut rows = story();
    rows[0]["project"]["characterArcs"] = json!([{
        "id":"trust","characterId":"ren","title":"Trust","initial":-1,"description":"Private notes",
        "low":"","high":"","points":[{"id":"confide","sceneId":"inn","title":"Confession",
        "motivation":"Private motive","action":"","outcome":"","value":3,"expected":0},
        {"id":"future","title":"Unplaced","motivation":"","action":"","outcome":"","value":1}]
    }]);
    rows[1]["choices"][0]["condition"] = json!("key");
    rows[2]["choices"] =
        json!([{"id":"back","target":"pier","label":"Return","condition":"","effect":""}]);
    let mut project = rows[0]["project"].clone();
    project["scenes"] = json!(&rows[1..]);
    let mut full = Store::open(":memory:").unwrap();
    full.call("save", json!({"project":project})).unwrap();
    let mut paged = Store::open(":memory:").unwrap();
    paged.import_paged(stream(&rows)).unwrap();
    let request = |path: &[&str]| {
        json!({"id":"harbor","revision":1,
        "route":{"start":"pier","initial":["key"],"initialValues":{},"path":path}})
    };
    let action = "storyTestCapturePreview";
    for db in [&mut paged, &mut full] {
        let empty = db.call(action, request(&[])).unwrap();
        assert_eq!(
            empty,
            json!({"trail":["pier"],"status":"playing","titles":{"pier":"The pier"},
            "prompts":{},"cast":{},"characterArcs":[]})
        );
        let mut locked = request(&["c"]);
        locked["route"]["initial"] = json!([]);
        assert!(matches!(db.call(action, locked), Err(Error::Invalid(_))));
        let mut forged = request(&[]);
        forged["trail"] = json!(["inn"]);
        assert!(matches!(db.call(action, forged), Err(Error::Invalid(_))));
        let mut route = request(&["c", "back", "c"]);
        let result = db.call(action, route.clone()).unwrap();
        assert_eq!(
            result,
            json!({"trail":["pier","inn","pier","inn"],"status":"playing",
            "titles":{"pier":"The pier","inn":"The inn"},"prompts":{"c":"Enter","back":"Return"},
            "cast":{"ren":"Ren"},"characterArcs":[{"id":"trust","characterId":"ren","title":"Trust","initial":-1,
            "points":[{"id":"confide","sceneId":"inn","title":"Confession","value":3,"expected":0}]}]})
        );
        let head = json!({"id":"harbor","revision":1});
        assert_eq!(db.call("storyTestList", head).unwrap(), json!([]));
        // The checked scene is neither the start nor the end.
        route["route"]["path"] = json!(["c", "back", "c", "back"]);
        route["turns"] = json!([
            {"step":3,"arcId":"trust","pointId":"confide","useExpected":false},
            {"step":1,"arcId":"trust","pointId":"confide","useExpected":true}
        ]);
        route["name"] = json!("Confession");
        route["notes"] = json!("");
        let saved = db.call("storyTestSave", route).unwrap();
        assert_eq!(saved["turns"][0]["arrival"], 0);
        assert_eq!(saved["turns"][1]["arrival"], 3);
        let view = db
            .call(
                "storyTestArcVisits",
                json!({"id":"harbor","revision":1,"arcId":"trust"}),
            )
            .unwrap();
        assert_eq!(
            view,
            json!({
                "revision":1,"scenes":["pier","inn"],
                "sites":[{"sceneId":"inn","title":"The inn","characterId":"ren","pointId":"confide"}],
                "tests":[{"testId":saved["testId"],"name":"Confession","version":1,"visits":[0,1,0,1],
                "checks":[{"step":1,"site":0,"arrival":0,"after":3},{"step":3,"site":0,"arrival":3,"after":3}]}]
            })
        );
        assert_eq!(
            db.call(
                "storyTestArcVisits",
                json!({"id":"harbor","revision":1,"arcId":"other"})
            )
            .unwrap(),
            json!({"revision":1,"scenes":[],"sites":[],"tests":[]})
        );
        assert!(
            db.call(
                "storyTestArcVisits",
                json!({"id":"harbor","revision":1,"arcId":"trust","visits":[0]})
            )
            .is_err()
        );
    }
    let saved = paged
        .call("storyTestList", json!({"id":"harbor","revision":1}))
        .unwrap();
    let report = paged
        .call(
            "storyTestRun",
            json!({"id":"harbor","revision":1,
        "tests":[{"testId":saved[0]["testId"],"version":1}]}),
        )
        .unwrap();
    assert_eq!(report["script"]["titles"]["inn"], "The inn");
    assert_eq!(export(&paged), rows);
    // The return trip no longer exists. The second check still belongs to
    // the fourth visit and must not be applied to the first visit instead.
    paged
        .call(
            "saveScriptChoice",
            change_choice(1, 1, "inn", json!({"kind":"remove","id":"back"})),
        )
        .unwrap();
    let request = |revision| json!({"id":"harbor","revision":revision,"arcId":"trust"});
    assert!(matches!(
        paged.call("storyTestArcVisits", request(1)),
        Err(Error::Conflict)
    ));
    let changed = paged.call("storyTestArcVisits", request(2)).unwrap();
    assert_eq!(changed["tests"][0]["visits"], json!([0, 1]));
    assert_eq!(changed["tests"][0]["checks"][1]["step"], 3);
    assert_eq!(
        paged
            .call("storyTestList", json!({"id":"harbor","revision":2}))
            .unwrap(),
        saved
    );
}

#[test]
fn a_paged_import_compares_incoming_paths_and_preserves_expectations_and_arc_checks() {
    let mut rows = story();
    rows[0]["project"]["characterArcs"] = json!([{
        "id":"trust","characterId":"ren","title":"Trust","initial":0,"description":"Private arc notes",
        "low":"","high":"","points":[{"id":"confide","sceneId":"inn","title":"Confession",
        "motivation":"Private motive","action":"","outcome":"","value":3}]
    }]);
    let mut project = rows[0]["project"].clone();
    project["id"] = json!("origin");
    project["scenes"] = json!(&rows[1..]);
    let mut source = Store::open(":memory:").unwrap();
    source.call("save", json!({"project":project})).unwrap();
    let mut keys = Vec::new();
    for (name, start, path) in [("Crossing", "pier", vec!["c"]), ("Arrival", "inn", vec![])] {
        let test = source.call("storyTestSave",json!({"id":"origin","revision":1,
            "name":name,"notes":"Private test notes",
            "route":{"start":start,"initial":[],"initialValues":{},"path":path},
            "turn":{"step":path.len(),"arcId":"trust","pointId":"confide","useExpected":false}
        })).unwrap();
        keys.push(json!({"testId":test["testId"],"version":1}));
    }
    let text = source
        .call(
            "storyTestExport",
            json!({"id":"origin","revision":1,"tests":keys}),
        )
        .unwrap();
    rows[1]["choices"][0]["condition"] = json!("ticket");
    let folder = tempdir().unwrap();
    let path = folder.path().join("draft.sqlite3");
    let mut db = Store::open(&path).unwrap();
    db.import_paged(stream(&rows)).unwrap();
    let before = export(&db);
    let preview = json!({"id":"harbor","revision":1,"text":text});
    let plan = db.call("storyTestImportPreview", preview.clone()).unwrap();
    assert_eq!(plan["foreign"], true);
    assert_eq!(plan["rows"][0]["result"]["first"]["code"], "locked");
    assert_eq!(plan["rows"][1]["result"]["passed"], true);
    assert_eq!(plan["script"]["titles"]["inn"], "The inn");
    assert_eq!(plan["script"]["prompts"]["c"], "Enter");
    assert_eq!(plan["script"]["cast"]["ren"], "Ren");
    assert_eq!(
        plan["script"]["arcs"]["trust"]["points"]["confide"],
        "Confession"
    );
    assert!(!plan.to_string().contains("Private"));
    let mut apply = json!({"id":"harbor","revision":1,"text":text,"stamp":plan["stamp"],
        "picks":[keys[0]["testId"],keys[1]["testId"]],"allowCopy":false});
    assert!(matches!(
        db.call("storyTestImport", apply.clone()),
        Err(Error::Invalid(_))
    ));
    apply["allowCopy"] = json!(true);
    let sql = Connection::open(&path).unwrap();
    sql.execute_batch(
        "CREATE TRIGGER stop_batch BEFORE INSERT ON story_tests
        WHEN (SELECT count(*) FROM story_tests)=1 BEGIN SELECT RAISE(ABORT,'interrupted'); END;",
    )
    .unwrap();
    assert!(db.call("storyTestImport", apply.clone()).is_err());
    let head = json!({"id":"harbor","revision":1});
    assert_eq!(db.call("storyTestList", head.clone()).unwrap(), json!([]));
    assert_eq!(
        sql.query_row("SELECT count(*) FROM story_test_sources", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
    sql.execute_batch("DROP TRIGGER stop_batch").unwrap();
    let imported = db.call("storyTestImport", apply.clone()).unwrap();
    assert_eq!(
        imported["run"]["results"][0]["first"],
        plan["rows"][0]["result"]["first"]
    );
    assert_eq!(imported["run"]["results"][1]["passed"], true);
    assert_eq!(imported["run"]["script"], plan["script"]);
    assert_ne!(imported["run"]["results"][0]["testId"], keys[0]["testId"]);
    assert!(matches!(
        db.call("storyTestImport", apply),
        Err(Error::Conflict)
    ));
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let list = db.call("storyTestList", head).unwrap();
    assert_eq!(list, imported["tests"]);
    for item in list.as_array().unwrap() {
        assert_eq!(item["sourceRevision"], 1);
        assert_eq!(item["notes"], "");
        assert_eq!(item["turn"]["pointId"], "confide");
    }
    let duplicates = db.call("storyTestImportPreview", preview).unwrap();
    assert_eq!(duplicates["rows"][0]["duplicate"], "Crossing");
    assert_eq!(duplicates["rows"][1]["duplicate"], "Arrival");
    assert_eq!(before, export(&db));
}

#[test]
fn paged_import_requires_current_test_versions_and_matching_foreign_start_ids() {
    let mut source = Store::open(":memory:").unwrap();
    source.import_paged(stream(&story())).unwrap();
    let mut keys = vec![];
    for (name, start) in [("Pier", "pier"), ("Inn", "inn")] {
        let saved = source
            .call(
                "storyTestSave",
                json!({"id":"harbor","revision":1,"name":name,"notes":"",
            "route":{"start":start,"initial":[],"initialValues":{},"path":[]}}),
            )
            .unwrap();
        keys.push(json!({"testId":saved["testId"],"version":1}));
    }
    let text = source
        .call(
            "storyTestExport",
            json!({"id":"harbor","revision":1,"tests":keys}),
        )
        .unwrap();
    let mut copy = story();
    copy[0]["project"]["id"] = json!("copy");
    copy[2]["id"] = json!("lighthouse");
    copy[1]["choices"][0]["target"] = json!("lighthouse");
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(stream(&copy)).unwrap();
    let request = json!({"id":"copy","revision":1,"text":text});
    let plan = db.call("storyTestImportPreview", request.clone()).unwrap();
    assert_eq!(plan["rows"][0]["disconnected"], false);
    assert_eq!(plan["rows"][1]["disconnected"], true);
    let mut apply = json!({"id":"copy","revision":1,"text":text,"stamp":plan["stamp"],
        "picks":[keys[0]["testId"],keys[1]["testId"]],"allowCopy":true});
    assert!(matches!(
        db.call("storyTestImport", apply.clone()),
        Err(Error::Invalid(_))
    ));
    apply["picks"] = json!([keys[0]["testId"]]);
    db.call(
        "storyTestSave",
        json!({"id":"copy","revision":1,"name":"Pier","notes":"",
       "route":{"start":"pier","initial":[],"initialValues":{},"path":["c"]}}),
    )
    .unwrap();
    assert!(matches!(
        db.call("storyTestImport", apply.clone()),
        Err(Error::Conflict)
    ));
    let refreshed = db.call("storyTestImportPreview", request).unwrap();
    assert_eq!(refreshed["rows"][0]["target"], "Pier (2)");
    apply["stamp"] = refreshed["stamp"].clone();
    let result = db.call("storyTestImport", apply).unwrap();
    assert_eq!(result["tests"].as_array().unwrap().len(), 2);
    assert_eq!(result["run"]["results"].as_array().unwrap().len(), 1);
    assert_eq!(result["run"]["results"][0]["passed"], true);
    assert_eq!(
        result["run"]["script"]["titles"],
        json!({"pier":"The pier"})
    );
}

#[test]
fn paged_arc_edits_preserve_other_owners_scenes_and_saved_test_expectations() {
    let mut rows = story();
    rows[0]["project"]["characters"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"lee","name":"Lee","color":"#e67140","description":""}));
    rows[0]["project"]["storylines"] = json!([{"id":"storm","title":"Storm","status":"draft",
        "color":"#2266cc","summary":"Other notes","beats":[]}]);
    rows[0]["project"]["characterArcs"] = json!([{
        "id":"other","characterId":"lee","title":"Grief","initial":0,"low":"","high":"","description":"",
        "points":[{"id":"loss","sceneId":"pier","title":"Loss","value":-4,"motivation":"","action":"","outcome":""}]
    }]);
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(stream(&rows)).unwrap();
    let query = |revision| json!({"id":"harbor","revision":revision,"characterId":"ren"});
    let edit = |revision, change: Value| {
        let mut req = query(revision);
        req["change"] = change;
        req
    };
    let save = "saveScriptArc";
    let read = "scriptCharacterArcs";
    let mut arc = json!({"kind":"arc","title":"Trust","description":"On the ferry","initial":-1,
        "low":"Fear","high":"Belief","storylineId":"storm"});
    let created = db.call(save, edit(1, arc.clone())).unwrap();
    assert_eq!(created["revision"], 2);
    let id = &created["arcId"];
    arc["arcId"] = id.clone();
    assert_eq!(db.call(save, edit(2, arc.clone())).unwrap(), created);
    assert!(db.call(save, edit(1, arc.clone())).is_err());
    let mut turn = json!({"kind":"point","arcId":id,"sceneId":"inn","title":"Reveal","value":3,
        "expected":-1,"motivation":"Doubt","action":"Ask","outcome":"Acceptance"});
    let first = db.call(save, edit(2, turn.clone())).unwrap();
    let snapshot = export(&db);
    for invalid in [
        turn.clone(),
        json!({"kind":"removeArc","arcId":"other"}),
        json!({"kind":"removePoint","arcId":id,"pointId":"missing"}),
        json!({"kind":"removePoint","arcId":"other","pointId":"loss"}),
    ] {
        assert!(db.call(save, edit(3, invalid)).is_err());
    }
    for (mut change, key, value) in [
        (turn.clone(), "sceneId", json!("missing")),
        (turn.clone(), "expected", json!(9)),
        (turn.clone(), "pointId", json!("missing")),
        (arc.clone(), "storylineId", json!("missing")),
        (arc.clone(), "points", json!([])),
        (arc.clone(), "characterId", json!("lee")),
        (arc.clone(), "title", json!("  ")),
    ] {
        change[key] = value;
        assert!(db.call(save, edit(3, change)).is_err());
    }
    assert_eq!(export(&db), snapshot);
    let view = db.call(read, query(3)).unwrap();
    assert_eq!(
        view["arcs"],
        json!([snapshot[0]["project"]["characterArcs"][1]])
    );
    assert_eq!(view["arcCount"], 2);
    assert_eq!(view["pointCount"], 2);
    assert_eq!(view["scenes"].as_array().unwrap().len(), 1);
    assert_eq!(view["scenes"][0]["position"], 1);
    assert_eq!(view["scenes"][0]["id"], "inn");
    assert_eq!(
        view["storylines"],
        json!([{"id":"storm","title":"Storm","color":"#2266cc"}])
    );
    let point = &first["pointId"];
    let test = db
        .call(
            "storyTestSave",
            json!({"id":"harbor","revision":3,"name":"Arrival","notes":"",
        "route":{"start":"pier","initial":[],"initialValues":{},"path":["c"]},
        "turns":[{"step":1,"arcId":id,"pointId":point,"useExpected":true}]}),
        )
        .unwrap();
    let run = |revision| json!({"id":"harbor","revision":revision,"tests":[{"testId":test["testId"],"version":1}]});
    assert_eq!(
        db.call("storyTestRun", run(3)).unwrap()["results"][0]["passed"],
        true
    );
    arc["title"] = json!("Faith");
    db.call(save, edit(3, arc)).unwrap();
    assert_eq!(
        db.call("storyTestRun", run(4)).unwrap()["results"][0]["passed"],
        true
    );
    turn["pointId"] = point.clone();
    turn["value"] = json!(4);
    db.call(save, edit(4, turn.clone())).unwrap();
    assert_eq!(
        db.call("storyTestRun", run(5)).unwrap()["results"][0]["passed"],
        false
    );
    turn.as_object_mut().unwrap().remove("sceneId");
    db.call(save, edit(5, turn)).unwrap();
    assert_eq!(db.call(read, query(6)).unwrap()["scenes"], json!([]));
    db.call(
        save,
        edit(6, json!({"kind":"removePoint","arcId":id,"pointId":point})),
    )
    .unwrap();
    assert_eq!(
        db.call(read, query(7)).unwrap()["arcs"][0]["points"],
        json!([])
    );
    db.call(save, edit(7, json!({"kind":"removeArc","arcId":id})))
        .unwrap();
    assert_eq!(db.call(read, query(8)).unwrap()["arcs"], json!([]));
    assert_eq!(export(&db), rows);
}

#[test]
fn paged_relationships_follow_both_ends_without_rewriting_dialogue() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("script.db");
    let mut rows = long_script(151);
    for id in ["lee", "kit", "sol"] {
        rows[0]["project"]["characters"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":id,"name":id,"color":"#ffaa11","description":""}));
    }
    let other = json!({"id":"other","from":"kit","to":"lee","label":"Knows","description":"Hidden notes","turns":[
        {"id":"there","sceneId":"inn","label":"Other turn","description":""}]});
    rows[0]["project"]["relationships"] = json!([other]);
    rows[1]["blocks"][0]["meta"]["listener"] = json!("lee");
    rows[1]["castIds"] = json!(["ren", "lee"]);
    for row in &mut rows[2..48] {
        row["castIds"] = json!(["lee", "ren"]);
    }
    rows[151]["omitted"] = json!(true);
    rows[151]["productionNumber"] = json!("151");
    let mut db = Store::open(&path).unwrap();
    db.import_paged(stream(&rows)).unwrap();
    let query =
        |revision| json!({"id":"harbor","revision":revision,"characterId":"ren","peerId":"lee"});
    let edit = |n, change: Value| {
        let mut r = query(n);
        r["change"] = change;
        r
    };
    let read = "scriptRelationships";
    let save = "saveScriptRelationship";
    let sheet = db
        .call(
            read,
            json!({"id":"harbor","revision":1,"characterId":"ren"}),
        )
        .unwrap();
    assert_eq!(sheet["peerId"], "lee");
    assert_eq!(sheet["peers"], json!([{"id":"lee","shared":47,"links":0}]));
    assert_eq!(sheet["relationships"], json!([]));
    let mut shared = query(1);
    shared["offset"] = json!(40);
    let last = db.call("scriptAppearances", shared).unwrap();
    assert_eq!(last["total"], 47);
    assert_eq!(last["rows"].as_array().unwrap().len(), 7);
    assert_eq!(last["rows"][0]["scene"]["position"], 40);
    let mut rel = json!({"kind":"relationship","reverse":true,"label":"Owes","description":"A favour","tone":"mixed"});
    let created = db.call(save, edit(1, rel.clone())).unwrap();
    let id = &created["relationshipId"];
    rel["relationshipId"] = id.clone();
    assert_eq!(db.call(save, edit(2, rel.clone())).unwrap(), created);
    let turn = json!({"kind":"turn","relationshipId":id,"sceneId":"extra-150","label":"Forgiven","description":"At last","tone":"warm"});
    let added = db.call(save, edit(2, turn.clone())).unwrap();
    let tid = &added["turnId"];
    assert!(matches!(
        db.call(save, edit(2, turn.clone())),
        Err(Error::Conflict)
    ));
    let saved = export(&db);
    for invalid in [
        turn.clone(),
        json!({"kind":"turn","relationshipId":id,"label":"A","description":"","sceneId":"missing"}),
        json!({"kind":"turn","relationshipId":id,"label":"A","description":"","turnId":"there"}),
        json!({"kind":"removeRelationship","relationshipId":"other"}),
        json!({"kind":"removeTurn","relationshipId":id,"turnId":"there"}),
        json!({"kind":"relationship","reverse":true,"label":"   ","description":""}),
        json!({"kind":"relationship","reverse":true,"label":"B","description":"","turns":[]}),
    ] {
        assert!(db.call(save, edit(3, invalid)).is_err());
    }
    for peer in ["ren", "kit", "missing"] {
        let mut data = edit(3, rel.clone());
        data["peerId"] = json!(peer);
        assert!(db.call(save, data).is_err());
    }
    assert_eq!(export(&db), saved);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let inverse = db
        .call(
            read,
            json!({"id":"harbor","revision":3,"characterId":"lee","peerId":"ren"}),
        )
        .unwrap();
    assert_eq!(inverse["relationships"][0]["from"], "lee");
    assert_eq!(inverse["relationships"][0]["turns"][0]["id"], *tid);
    assert_eq!(inverse["scenes"][0]["position"], 150);
    assert_eq!(inverse["scenes"][0]["omitted"], true);
    assert_eq!(inverse["scenes"].as_array().unwrap().len(), 1);
    assert!(!inverse.to_string().contains("Hidden notes"));
    rel["reverse"] = json!(false);
    db.call(save, edit(3, rel)).unwrap();
    let mut moved = turn.clone();
    moved["turnId"] = tid.clone();
    moved["sceneId"] = Value::Null;
    db.call(save, edit(4, moved)).unwrap();
    let sheet = db.call(read, query(5)).unwrap();
    assert_eq!(sheet["relationships"][0]["from"], "ren");
    assert_eq!(sheet["relationships"][0]["turns"][0]["id"], *tid);
    assert_eq!(sheet["scenes"], json!([]));
    db.call(
        save,
        edit(
            5,
            json!({"kind":"removeTurn","relationshipId":id,"turnId":tid}),
        ),
    )
    .unwrap();
    db.call(
        save,
        edit(6, json!({"kind":"removeRelationship","relationshipId":id})),
    )
    .unwrap();
    assert_eq!(export(&db), rows);
    let raw = Connection::open(path).unwrap();
    assert_eq!(
        raw.query_row("SELECT count(*) FROM scene_versions", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        151
    );
    assert_eq!(
        raw.query_row("SELECT count(*) FROM revisions", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        7
    );
}

#[test]
fn paged_storylines_order_anchored_beats_without_rewriting_scenes() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("stories.db");
    let mut db = Store::open(&path).unwrap();
    let rows = long_script(126);
    db.import_paged(stream(&rows)).unwrap();
    let read = "scriptStorylines";
    let save = "saveScriptStoryline";
    let query = |rev| json!({"id":"harbor","revision":rev,"sceneId":"pier"});
    assert_eq!(db.call(read, query(1)).unwrap()["catalog"], json!([]));
    let create = json!({"kind":"storyline","title":"Evacuation","summary":"Who will stay?","color":"#9933aa","status":"draft"});
    let id = db
        .call(save, json!({"id":"harbor","revision":1,"change":create}))
        .unwrap()["storylineId"]
        .clone();
    let write =
        |rev, change: Value| json!({"id":"harbor","revision":rev,"storylineId":id,"change":change});
    assert_eq!(
        db.call(save, write(2, create.clone())).unwrap()["revision"],
        2
    );
    assert!(matches!(
        db.call(save, write(1, create)),
        Err(Error::Conflict)
    ));
    let mut cards: Vec<_> = (0..83)
        .map(|n| json!({"title":format!("Crossing {n}"),"description":"A launch."}))
        .collect();
    cards[82]["title"] = json!(" ");
    assert!(
        db.call(save, write(2, json!({"kind":"outline","cards":cards})))
            .is_err()
    );
    assert_eq!(db.call(read, query(2)).unwrap()["matches"], 0);
    cards[82]["title"] = json!("Lights");
    db.call(save, write(2, json!({"kind":"outline","cards":cards})))
        .unwrap();
    let mut q = query(3);
    let first = db.call(read, q.clone()).unwrap();
    assert_eq!(first["beats"].as_array().unwrap().len(), 40);
    assert_eq!(first["matches"], 83);
    q["offset"] = json!(80);
    let tail = db.call(read, q).unwrap();
    let last = &tail["beats"][2]["beat"]["id"];
    let mut change = json!({"kind":"beat","beatId":last,"index":0,"sceneId":"extra-125","anchor":{"kind":"line","id":"one"},
        "title":"Lights","description":"The signal returns.","status":"final"});
    assert!(db.call(save, write(3, change.clone())).is_err());
    change["anchor"]["id"] = json!("action-125");
    db.call(save, write(3, change.clone())).unwrap();
    let mut other = change.clone();
    other["beatId"] = first["beats"][0]["beat"]["id"].clone();
    other["sceneId"] = json!("pier");
    other["index"] = json!(82);
    other["anchor"] = json!({"kind":"choice","id":"c"});
    db.call(save, write(4, other)).unwrap();
    let mut q = query(5);
    let now = db.call(read, q.clone()).unwrap();
    assert_eq!(now["beats"][0]["beat"]["id"], *last);
    assert_eq!(now["scenes"][0]["position"], 125);
    assert_eq!(now["sceneCount"], 2);
    assert_eq!(now["catalog"][0]["placed"], 2);
    assert_eq!(now["catalog"][0]["here"], true);
    q["view"] = json!("script");
    let ordered = db.call(read, q.clone()).unwrap();
    assert_eq!(ordered["beats"][0]["index"], 82);
    assert_eq!(ordered["beats"][1]["index"], 0);
    q["view"] = json!("current");
    assert_eq!(db.call(read, q.clone()).unwrap()["matches"], 1);
    q["view"] = json!("unplaced");
    assert_eq!(db.call(read, q.clone()).unwrap()["matches"], 81);
    q["locate"] = first["beats"][1]["beat"]["id"].clone();
    q["offset"] = json!(80);
    assert_eq!(db.call(read, q.clone()).unwrap()["offset"], 0);
    q["view"] = json!("beats");
    q["offset"] = json!(0);
    q["query"] = json!("SIGnal");
    assert_eq!(db.call(read, q).unwrap()["matches"], 2);
    assert!(
        db.call(save, write(5, json!({"kind":"removeStoryline"})))
            .is_err()
    );
    change["index"] = json!(83);
    assert!(db.call(save, write(5, change)).is_err());
    drop(db);
    let reopened = Store::open(&path).unwrap();
    let mut actual = export(&reopened);
    let stories = actual[0]["project"]
        .as_object_mut()
        .unwrap()
        .remove("storylines")
        .unwrap();
    assert_eq!(stories[0]["beats"][82]["anchor"]["id"], "c");
    assert_eq!(stories[0]["beats"][0]["anchor"]["id"], "action-125");
    assert_eq!(actual, rows);
    assert_eq!(
        Connection::open(&path)
            .unwrap()
            .query_row("SELECT count(*) FROM scene_versions", [], |row| row
                .get::<_, i64>(0))
            .unwrap(),
        126
    );
}

#[test]
fn paged_storylines_protect_direct_links_and_cross_story_setups() {
    let dir = tempdir().unwrap();
    let mut db = Store::open(dir.path().join("threads.db")).unwrap();
    let mut rows = story();
    rows[0]["project"]["storylines"] = json!([
        {"id":"promise","title":"Promise","summary":"","status":"draft","color":"#118822",
        "beats":[{"id":"key","title":"Key","description":"","status":"review","sceneId":"inn"}]},
        {"id":"return","title":"Return","summary":"","status":"draft","color":"#552211",
        "beats":[{"id":"open","title":"Open","description":"","status":"draft","payoff":{"setups":["key"],"origins":{"key":"promise"},"mode":"all","required":true}}]},
        {"id":"silent","title":"Silence","summary":"","status":"draft","color":"#5511ff","beats":[]}
    ]);
    rows[1]["storylineIds"] = json!(["silent"]);
    rows[2]["storylineIds"] = json!(["promise"]);
    db.import_paged(stream(&rows)).unwrap();
    let read = "scriptStorylines";
    let save = "saveScriptStoryline";
    let mut q = json!({"id":"harbor","revision":1,"sceneId":"pier","view":"scenes"});
    let linked = db.call(read, q.clone()).unwrap();
    assert_eq!(linked["storylineId"], "silent");
    assert_eq!(linked["references"], 1);
    assert_eq!(linked["scenes"][0]["count"], 0);
    let edit = |story: &str, change: Value| json!({"id":"harbor","revision":1,"storylineId":story,"change":change});
    assert!(
        db.call(save, edit("silent", json!({"kind":"removeStoryline"})))
            .is_err()
    );
    q["storylineId"] = json!("promise");
    q["view"] = json!("beats");
    let info = db.call(read, q).unwrap();
    assert_eq!(info["sceneCount"], 1);
    assert_eq!(info["beats"][0]["used"], true);
    assert!(
        db.call(
            save,
            edit("promise", json!({"kind":"removeBeat","beatId":"key"}))
        )
        .is_err()
    );
    let mut paid = json!({"kind":"beat","beatId":"open","title":"Unlock","status":"final","description":"The gates open."});
    assert!(db.call(save, edit("promise", paid.clone())).is_err());
    paid["anchor"] = json!({"kind":"line","id":"one"});
    assert!(db.call(save, edit("return", paid.clone())).is_err());
    paid["sceneId"] = json!("pier");
    db.call(save, edit("return", paid)).unwrap();
    let after = export(&db);
    assert_eq!(
        after[0]["project"]["storylines"][1]["beats"][0]["payoff"],
        rows[0]["project"]["storylines"][1]["beats"][0]["payoff"]
    );
    assert_eq!(&after[1..], &rows[1..]);
}

fn change_profile(revision: i64, description: &str) -> Value {
    json!({"id":"harbor","revision":revision,"characterId":"ren",
        "fields":{"name":"Ren","color":"#063fff","description":description}})
}

#[test]
fn large_cast_edits_share_pages_and_leave_paragraphs_editable_after_reopening() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("large-cast.db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = story();
    // Different text in each record. Repeating identical pages could hide
    // a writer that shifts every page after an insertion at the start.
    let cast = rows[0]["project"]["characters"].as_array_mut().unwrap();
    let mut seed = 7u32;
    for i in 0..1024 {
        let text: String = (0..8192)
            .map(|_| {
                seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
                char::from(b'a' + ((seed >> 24) % 26) as u8)
            })
            .collect();
        cast.push(json!({"id":format!("p{i}"),"name":format!("Actor {i}"),
            "color":"#063fff","description":text}));
    }
    store.import_paged(stream(&rows)).unwrap();
    let info = store
        .call("scriptCopyInfo", json!({"id":"harbor","revision":1}))
        .unwrap();
    assert_eq!(info["limits"]["metadataBytes"], 32 * 1024 * 1024);
    assert!(info["metadataBytes"].as_u64().unwrap() > 8 * 1024 * 1024);
    assert!(matches!(
        store.call("copyScript", duplicate("harbor", 1, false, "Small")),
        Err(Error::Invalid(_))
    ));
    let db = Connection::open(&path).unwrap();
    let bytes = || {
        db.query_row(
            "SELECT sum(length(contents)) FROM script_manifest_parts",
            [],
            |r| r.get::<_, i64>(0),
        )
        .unwrap()
    };
    let before = bytes();
    let description = "First mate. 航海士";
    assert_eq!(
        store
            .call("saveScriptCharacter", change_profile(1, description))
            .unwrap()["revision"],
        2
    );
    assert!((1..256 * 1024).contains(&(bytes() - before)));
    rows[0]["project"]["characters"][0]["description"] = json!(description);
    drop(store);
    let mut store = Store::open(&path).unwrap();
    let mut change = edit();
    change["revision"] = json!(2);
    let previous = bytes();
    assert_eq!(store.call("saveParagraph", change).unwrap()["revision"], 3);
    // Only the prefix and scene key page should have changed.
    assert!((1..1024).contains(&(bytes() - previous)));
    let block = &mut rows[1]["blocks"][0];
    block["text"] = json!("Keep watch.");
    block["meta"]["voice"] = json!("pickup");
    block["meta"]["translations"]["it"]["status"] = json!("review");
    assert_eq!(export(&store), rows);
    drop(store);
    let archive = dir.path().join("archive");
    let restored = dir.path().join("restored.db");
    let report = backup::create(&path, &archive).unwrap();
    assert_eq!(report.revisions, 3);
    backup::restore(&archive, &restored, Some(&report.sha256), false).unwrap();
    assert_eq!(export(&Store::open(restored).unwrap()), rows);
}

#[test]
fn crossing_the_metadata_threshold_keeps_mixed_history_and_checks_historical_pages() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&story())).unwrap();
    let db = Connection::open(&path).unwrap();
    let root = |rev: i64| {
        db.query_row(
            "SELECT document FROM revisions WHERE revision=?1",
            [rev],
            |r| r.get::<_, Vec<u8>>(0),
        )
        .unwrap()
    };
    let original = root(1);
    let note = "夜".repeat(110_000);
    store
        .call("saveScriptCharacter", change_profile(1, &note))
        .unwrap();
    assert_eq!(root(1), original);
    let large = root(2);
    assert!(large.starts_with(b"PLTSCN\0\x04"));
    assert!(large.len() < 2048);
    assert_eq!(
        export(&store)[0]["project"]["characters"][0]["description"],
        note
    );
    store
        .call("saveScriptCharacter", change_profile(2, ""))
        .unwrap();
    assert!(root(3).starts_with(b"PLTSCN\0\x03"));
    assert_eq!(root(2), large);
    assert_eq!(
        backup::create(&path, &dir.path().join("good"))
            .unwrap()
            .revisions,
        3
    );
    // The large suffix was only reachable from revision 2.
    assert!(db.execute("UPDATE script_manifest_parts SET contents=zeroblob(length(contents)) WHERE length(contents)>8192",[]).unwrap()>0);
    assert_eq!(export(&store), story());
    assert!(matches!(
        store.call("saveScriptCharacter", change_profile(3, &note)),
        Err(Error::Corrupt)
    ));
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 3);
    let bad = dir.path().join("bad");
    assert!(backup::create(&path, &bad).is_err());
    assert!(!bad.exists());
}

#[test]
fn repeated_directory_reads_observe_other_writers_and_detect_damaged_metadata() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("shared.db");
    let mut reader = Store::open(&path).unwrap();
    let mut rows = story();
    rows[0]["project"]["characters"][0]["description"] = json!("x".repeat(300_000));
    reader.import_paged(stream(&rows)).unwrap();
    let scene = |revision| json!({"id":"harbor","revision":revision,"sceneId":"pier","position":0});
    let page = |revision| json!({"id":"harbor","revision":revision});
    assert_eq!(reader.call("scriptPage", page(1)).unwrap()["total"], 2);
    for _ in 0..2 {
        assert_eq!(
            reader.call("scriptScene", scene(1)).unwrap()["speakers"]["ren"],
            "Ren"
        );
    }
    let mut writer = Store::open(&path).unwrap();
    let mut update = change_profile(1, &"b".repeat(300_000));
    update["fields"]["name"] = json!("Mira");
    writer.call("saveScriptCharacter", update).unwrap();
    assert!(matches!(
        reader.call("scriptScene", scene(1)),
        Err(Error::Conflict)
    ));
    assert_eq!(
        reader.call("scriptCharacters", page(2)).unwrap()["characters"][0]["name"],
        "Mira"
    );
    assert_eq!(
        reader.call("scriptScene", scene(2)).unwrap()["speakers"]["ren"],
        "Mira"
    );
    let mut update = edit();
    update["revision"] = json!(2);
    reader.call("saveParagraph", update).unwrap();
    assert_eq!(
        reader.call("scriptScene", scene(3)).unwrap()["scene"]["blocks"][0]["text"],
        "Keep watch."
    );
    // Another connection can change a part without touching the head.
    let db = Connection::open(&path).unwrap();
    assert!(
        db.execute(
            "DELETE FROM script_manifest_parts WHERE length(contents)>8192",
            []
        )
        .unwrap()
            > 0
    );
    for (action, payload) in [
        ("scriptPage", page(3)),
        ("scriptScene", scene(3)),
        ("scriptCharacters", page(3)),
    ] {
        assert!(matches!(reader.call(action, payload), Err(Error::Corrupt)));
    }
}

#[test]
fn cast_pages_find_profiles_across_the_whole_script_and_only_return_the_requested_detail() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    let cast = rows[0]["project"]["characters"].as_array_mut().unwrap();
    for i in 1..=88 {
        cast.push(
            json!({"id":format!("a{i}"),"name":format!("Player {i}"),"color":"#0422aa",
        "description":"not in any list".repeat(300),"profile":{"backstory":"Private biography"}}),
        );
    }
    cast[83]["profile"] = json!({"aliases":"Mélodie","role":"Captain","actor":"Kāi","occupation":"Pilot","goals":"Escape"});
    cast[84]["name"] = json!("Mélodie");
    rows[1]["blocks"][0]["meta"]["listener"] = json!("a83");
    rows[1]["castIds"] = json!(["a81"]);
    store.import_paged(stream(&rows)).unwrap();
    let view = |v: Value| json!({"id":"harbor","revision":1,"view":v});
    let action = "scriptCharacters";
    let result = store
        .call(action, view(json!({"kind":"page","offset":40})))
        .unwrap();
    assert_eq!(result["rows"].as_array().unwrap().len(), 40);
    assert_eq!(result["rows"][0]["id"], "a40");
    assert_eq!(result["matches"], 89);
    assert!(result.to_string().len() < 8000);
    assert!(!result.to_string().contains("biography"));
    let q = store
        .call(
            action,
            view(json!({"kind":"page","query":"pilot kai MELODIE"})),
        )
        .unwrap();
    assert_eq!(q["matches"], 1);
    assert_eq!(q["rows"][0]["detail"], "Captain");
    assert_eq!(q["rows"][0]["hasActor"], true);
    let local = store
        .call(
            action,
            view(json!({"kind":"page","filter":"scene","scene":{"sceneId":"pier","position":0}})),
        )
        .unwrap();
    assert_eq!(
        local["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c["id"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["ren", "a81", "a83"]
    );
    assert_eq!(
        store
            .call(action, view(json!({"kind":"page","filter":"noActor"})))
            .unwrap()["matches"],
        88
    );
    assert_eq!(
        store
            .call(
                action,
                view(json!({"kind":"name","name":"MELODIE","characterId":"ren"}))
            )
            .unwrap()["duplicate"],
        true
    );
    let detail = store
        .call(action, view(json!({"kind":"profile","characterId":"a83"})))
        .unwrap();
    assert_eq!(detail["offset"], 80);
    assert_eq!(detail["character"], rows[0]["project"]["characters"][83]);
    assert!(!detail.to_string().contains("Private biography"));
    let peers = |picker: Value| json!({"id":"harbor","revision":1,"characterId":"ren","peerId":"a83","picker":picker});
    let pair = store.call("scriptRelationships", peers(json!({}))).unwrap();
    assert_eq!(pair["peer"]["name"], "Player 83");
    assert_eq!(pair["shared"], 1);
    assert_eq!(pair["options"]["matches"], 88);
    assert_eq!(pair["options"]["rows"].as_array().unwrap().len(), 40);
    assert!(pair.get("peers").is_none());
    assert!(!pair.to_string().contains("Escape"));
    let found = store
        .call(
            "scriptRelationships",
            peers(json!({"only":true,"query":"pilot kai"})),
        )
        .unwrap();
    assert_eq!(found["options"]["rows"][0]["id"], "a83");
    assert!(found.get("relationships").is_none());
    for bad in [
        json!({"kind":"page","offset":3}),
        json!({"kind":"page","query":"a".repeat(161)}),
        json!({"kind":"page","filter":"scene"}),
        json!({"kind":"page","filter":"scene","scene":{"sceneId":"inn","position":0}}),
        json!({"kind":"profile","characterId":"missing"}),
        json!({"kind":"file","hash":"bad"}),
        json!({"kind":"files","offset":9}),
        json!({"kind":"page","extra":true}),
    ] {
        assert!(store.call(action, view(bad)).is_err());
    }
    store.call("saveParagraph", edit()).unwrap();
    assert!(matches!(
        store.call(action, view(json!({"kind":"page"}))),
        Err(Error::Conflict)
    ));
}

#[test]
fn roster_files_keep_portraits_and_exclude_unrelated_metadata_and_existing_links() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    let mut asset=store.call("putAsset",json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})).unwrap();
    asset["name"] = json!("Portrait.png");
    asset["description"] = json!("Unused private notes");
    rows[0]["project"]["assets"] = Value::Array(
        (0..45)
            .map(|i| {
                let mut a = asset.clone();
                a["id"] = json!(format!("file{i}"));
                if i == 43 {
                    a["description"] = json!("Novelty hat");
                }
                a
            })
            .collect(),
    );
    rows[0]["project"]["characters"][0]["profile"] =
        json!({"portrait":"file2","assetIds":["file2","file4"]});
    store.import_paged(stream(&rows)).unwrap();
    let mut pick = |view: Value| {
        store
            .call(
                "scriptCharacters",
                json!({"id":"harbor","revision":1,"view":view}),
            )
            .unwrap()
    };
    let selected = pick(json!({"kind":"profile"}));
    assert_eq!(selected["assets"].as_array().unwrap().len(), 2);
    assert_eq!(selected["assets"][0]["id"], "file2");
    assert!(!selected.to_string().contains("private notes"));
    assert_eq!(
        pick(json!({"kind":"page","filter":"noPortrait"}))["matches"],
        0
    );
    assert_eq!(pick(json!({"kind":"create"}))["assets"], json!([]));
    assert_eq!(
        pick(json!({"kind":"files","query":"novelty hat"}))["rows"][0]["id"],
        "file43"
    );
    assert_eq!(
        pick(json!({"kind":"files","exclude":["file2","file4"],"offset":40}))["rows"][0]["id"],
        "file42"
    );
    assert_eq!(
        pick(json!({"kind":"file","hash":asset["hash"]}))["asset"]["id"],
        "file0"
    );
    assert_eq!(export(&store), rows);
}

#[test]
fn speaker_pages_rank_the_whole_cast_but_open_only_the_scene_and_recovered_cues() {
    let tmp = tempdir().unwrap();
    let mut store = Store::open(tmp.path().join("workspace.db")).unwrap();
    let mut rows = story();
    let cast = rows[0]["project"]["characters"].as_array_mut().unwrap();
    for i in 1..96 {
        cast.push(json!({"id":format!("extra{i}"),"name":format!("Pilot {i}"),
            "color":"#0864aa","description":"Unrelated biography".repeat(100)}));
    }
    cast[1]["name"] = json!("Renée");
    cast[3]["name"] = json!("Pilot");
    cast[12]["name"] = json!("Reserve pilot");
    cast[22]["name"] = json!("ガラス");
    cast[23]["name"] = json!("カラス");
    cast[94]["name"] = json!("Renee");
    cast[94]["profile"] = json!({"aliases":"Guard|Zoë Noël、Signal，Pilot"});
    cast[95]["name"] = json!("Pilot 42");
    rows[1]["castIds"] = json!(["extra57"]);
    rows[1]["blocks"][0]["meta"]["listener"] = json!("extra42");
    store.import_paged(stream(&rows)).unwrap();
    let request = |view: Value| json!({"id":"harbor","revision":1,"view":view});
    let cues = json!({"kind":"cues","scene":{"position":0,"sceneId":"pier"},
                      "include":["extra94","ren","missing"]});
    let scene = store
        .call("scriptCharacters", request(cues.clone()))
        .unwrap();
    let ids = |items: &Value| {
        items
            .as_array()
            .unwrap()
            .iter()
            .map(|r| r["id"].as_str().unwrap().to_owned())
            .collect::<Vec<_>>()
    };
    assert_eq!(
        ids(&scene),
        ["ren", "extra1", "extra42", "extra57", "extra94"]
    );
    assert!(
        scene
            .as_array()
            .unwrap()
            .iter()
            .all(|r| r.as_object().unwrap().len() == 3)
    );
    let find = |q: &str, start: usize| {
        request(json!({"kind":"speakers","query":q,"offset":start,
        "priority":["extra12","extra42","extra57","extra94","extra42","missing"]}))
    };
    let page = store.call("scriptCharacters", find("", 0)).unwrap();
    assert_eq!(page["matches"], 96);
    assert_eq!(
        &ids(&page["rows"])[..5],
        ["extra12", "extra42", "extra57", "extra94", "ren"]
    );
    assert_eq!(page["rows"][1]["duplicate"], true);
    assert_eq!(page["rows"][3]["duplicate"], true);
    assert!(!page.to_string().contains("biography"));
    let mut all = Vec::new();
    for start in [0, 40, 80] {
        let found = store
            .call("scriptCharacters", find("pilot", start))
            .unwrap();
        assert_eq!(found["offset"], start);
        assert_eq!(found["matches"], 92);
        assert!(found["rows"].as_array().unwrap().len() <= 40);
        all.extend(ids(&found["rows"]));
    }
    assert_eq!(all.len(), 92);
    assert_eq!(
        all.iter().collect::<std::collections::HashSet<_>>().len(),
        92
    );
    assert_eq!(&all[..4], ["extra94", "extra3", "extra42", "extra57"]);
    assert_eq!(all.last().unwrap(), "extra12");
    for (q, expected) in [
        ("zoe noel", "extra94"),
        ("Extra95", "extra95"),
        ("か", ""),
        ("カラス", "extra23"),
        ("ガラス", "extra22"),
    ] {
        let found = store.call("scriptCharacters", find(q, 0)).unwrap();
        if expected.is_empty() {
            assert_eq!(found["matches"], 0);
        } else {
            assert_eq!(ids(&found["rows"]), [expected]);
        }
    }
    let mut wrong = cues.clone();
    wrong["scene"]["position"] = json!(1);
    assert!(matches!(
        store.call("scriptCharacters", request(wrong)),
        Err(Error::NotFound)
    ));
    for bad in [
        find("", 1),
        find(&"a".repeat(4097), 0),
        request(json!({"kind":"speakers","priority":["bad id"]})),
        request(json!({"kind":"cues","scene":{"position":0,"sceneId":"pier"},"include":["!"]})),
    ] {
        assert!(matches!(
            store.call("scriptCharacters", bad),
            Err(Error::Invalid(_))
        ));
    }
    store.call("saveParagraph", edit()).unwrap();
    for stale in [request(cues), find("zoe", 0)] {
        assert!(matches!(
            store.call("scriptCharacters", stale),
            Err(Error::Conflict)
        ));
    }
}

#[test]
fn a_following_reader_gets_only_the_selected_scene_and_follows_outline_moves() {
    let temp = tempdir().unwrap();
    let mut writer = Store::open(temp.path().join("follow.db")).unwrap();
    writer.import_paged(stream(&story())).unwrap();
    let mut reader = writer.script_reader().unwrap().unwrap();
    let changes = |rev, pos, scene: &str| json!({"id":"harbor","revision":rev,"position":pos,"sceneId":scene});
    let check = "scriptSceneChanges";
    assert_eq!(
        reader.call(check, changes(1, 0, "pier")).unwrap(),
        json!({"revision":1})
    );
    assert!(matches!(
        reader.call(check, changes(2, 0, "pier")),
        Err(Error::Conflict)
    ));
    let mut bad = changes(1, 0, "pier");
    bad["text"] = json!("never send a draft");
    assert!(reader.call(check, bad).is_err());

    writer.call("saveParagraph", edit()).unwrap();
    let other = reader.call(check, changes(1, 1, "inn")).unwrap();
    assert_eq!(other["revision"], 2);
    assert_eq!(other["position"], 1);
    assert_eq!(other["review"], false);
    assert!(other.get("scene").is_none() && other.get("speakers").is_none());
    assert!(other.to_string().len() < 160);
    let next = reader.call(check, changes(1, 0, "pier")).unwrap();
    assert_eq!(next["scene"]["id"], "pier");
    assert_eq!(next["scene"]["blocks"][0]["text"], "Keep watch.");
    assert_eq!(next["speakers"]["ren"], "Ren");
    assert_eq!(next["review"], false);
    assert!(!next.to_string().contains("A storm begins."));
    assert_eq!(next["author"]["kind"], "desktop");
    assert!(matches!(
        reader.call(check, changes(1, 1, "unknown")),
        Err(Error::NotFound)
    ));

    writer
        .call(
            "placeScriptScene",
            placement(2, "inn", false, json!({"move":"pier"})),
        )
        .unwrap();
    let moved = reader.call(check, changes(2, 0, "pier")).unwrap();
    assert_eq!(moved["revision"], 3);
    assert_eq!(moved["position"], 1);
    assert_eq!(moved["review"], false);
    assert!(moved.get("scene").is_none());
    let both = reader.call(check, changes(1, 0, "pier")).unwrap();
    assert_eq!(both["position"], 1);
    assert_eq!(both["scene"], next["scene"]);
    assert_eq!(reader.call("list", json!({})).unwrap()[0]["revision"], 3);
}

#[test]
fn follow_rechecks_managed_access_for_every_read_including_idle_checks() {
    let temp = tempdir().unwrap();
    let mut writer = Store::open(temp.path().join("team.db")).unwrap();
    writer.import_paged(stream(&story())).unwrap();
    writer.enable_project_access().unwrap();
    let mut reader = writer.script_reader().unwrap().unwrap();
    let users = [
        ("admin", Role::Admin),
        ("dan", Role::Editor),
        ("jo", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let watch = |reader: &mut Store, i: usize, revision: i64| {
        reader.managed_call(
            &users[i],
            &users,
            "scriptSceneChanges",
            json!({"id":"harbor","sceneId":"pier","position":0,"revision":revision}),
        )
    };
    let set = |writer: &mut Store, version: i64, role: &str| {
        writer
            .managed_call(
                &users[0],
                &users,
                "updateProjectAccess",
                json!({"id":"harbor","owner":"admin","version":version,"members":[
                    {"username":"dan","access":role},{"username":"jo","access":"reviewer"}
                ]}),
            )
            .unwrap()
    };
    assert!(matches!(watch(&mut reader, 1, 1), Err(Error::Forbidden)));
    set(&mut writer, 0, "editor");
    assert!(matches!(watch(&mut reader, 2, 1), Err(Error::Forbidden)));
    assert_eq!(watch(&mut reader, 1, 1).unwrap()["revision"], 1);
    writer
        .managed_call(&users[0], &users, "saveParagraph", edit())
        .unwrap();
    assert_eq!(
        watch(&mut reader, 1, 1).unwrap()["author"]["username"],
        "admin"
    );
    set(&mut writer, 1, "reviewer");
    assert!(matches!(watch(&mut reader, 1, 2), Err(Error::Forbidden)));
    assert!(matches!(watch(&mut reader, 1, 1), Err(Error::Forbidden)));
}

#[test]
fn following_regular_scripts_requires_review_across_project_context_changes() {
    let mut store = Store::open(":memory:").unwrap();
    let rows = story();
    let mut book = rows[0]["project"].clone();
    book["scenes"] = json!(rows[1..]);
    let first = store.call("save", json!({"project":book})).unwrap();
    let mut second = first;
    second["scenes"][0]["blocks"][0]["text"] = json!("Wait for Ren.");
    let mut third = store.call("save", json!({"project":second})).unwrap();
    let check = |store: &mut Store, revision: i64| {
        store
            .call(
                "scriptSceneChanges",
                json!({"id":"harbor","sceneId":"pier","position":0,"revision":revision}),
            )
            .unwrap()
    };
    let incoming = check(&mut store, 1);
    assert_eq!(incoming["review"], false);
    assert_eq!(incoming["scene"]["blocks"][0]["text"], "Wait for Ren.");
    third["characters"][0]["name"] = json!("Renamed");
    store.call("save", json!({"project":third})).unwrap();
    let context = check(&mut store, 2);
    assert_eq!(context["review"], true);
    assert_eq!(context["speakers"]["ren"], "Renamed");
}

fn translation_edit() -> Value {
    json!({"id":"harbor","revision":1,"position":0,"sceneId":"pier","locale":"fr-CA","reconcile":true,
    "changes":[
        {"lineId":"one","source":"Wait here.","text":"Attendez ici.","status":"draft"},
        {"lineId":"c","source":"Enter","text":"Entrer à l’auberge","status":"review"}
    ]})
}

fn language_search(store: &mut Store, filter: Value, query: &str) -> Value {
    store
        .call(
            "scriptPage",
            json!({"id":"harbor","text":true,"lineFilter":filter,"query":query}),
        )
        .unwrap()
}

#[test]
fn translation_queue_follows_scene_edits_without_mixing_languages_or_approvals() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("workspace.db");
    let mut store = Store::open(&path).unwrap();
    store.import_paged(stream(&story())).unwrap();
    let mut writer = Store::open(&path).unwrap();
    let missing = json!({"locale":"fr-ca","translation":"missing"});
    assert_eq!(
        language_search(&mut store, missing.clone(), "")["matches"],
        3
    );
    let saved = writer
        .call("saveScriptTranslations", translation_edit())
        .unwrap();
    assert_eq!(saved["revision"], 2);
    let fr = json!({"locale":"FR-ca"});
    assert_eq!(language_search(&mut store, missing, "")["matches"], 1);
    let found = language_search(&mut store, fr.clone(), "A\u{300} L’AUBERGE");
    assert_eq!(found["matches"], 1);
    let hit = &found["rows"][0]["line"];
    assert_eq!(hit["choice"], true);
    assert_eq!(hit["excerpt"]["after"], "Enter");
    assert_eq!(hit["translation"]["excerpt"]["match"], "à l’auberge");
    assert_eq!(hit["translation"]["status"], "review");
    assert!(!found.to_string().contains("Entra"));
    let dialogue = language_search(
        &mut store,
        json!({"locale":"fr-CA","speaker":"ren","voice":"recorded","translation":"draft"}),
        "wait",
    );
    assert_eq!(dialogue["matches"], 1);
    assert_eq!(dialogue["rows"][0]["line"]["name"], "Ren");
    assert_eq!(
        dialogue["rows"][0]["line"]["translation"]["excerpt"]["after"],
        "Attendez ici."
    );
    assert_eq!(
        language_search(&mut store, json!({"locale":"it","translation":"final"}), "")["matches"],
        2
    );
    assert_eq!(
        language_search(&mut store, json!({}), "entra")["matches"],
        0
    );
    assert_eq!(language_search(&mut store, fr, "entra")["matches"], 0);

    let mut update = translation_edit();
    update["revision"] = json!(2);
    update["locale"] = json!("fr-ca");
    update["changes"].as_array_mut().unwrap().pop();
    update["changes"][0]["status"] = json!("final");
    writer.call("saveScriptTranslations", update).unwrap();
    let mut expected = story();
    let translations = &mut expected[1]["blocks"][0]["meta"]["translations"];
    translations["fr-CA"] = json!({"text":"Attendez ici.","status":"final"});
    expected[1]["choices"][0]["translations"]["fr-CA"] =
        json!({"text":"Entrer à l’auberge","status":"review"});
    assert_eq!(export(&store), expected);
    let unfinished = json!({"locale":"fr-CA","translation":"unfinished"});
    assert_eq!(
        language_search(&mut store, unfinished.clone(), "")["matches"],
        2
    );
    let mut source = edit();
    source["revision"] = json!(3);
    writer.call("saveParagraph", source).unwrap();
    assert_eq!(language_search(&mut store, unfinished, "")["matches"], 3);
    assert_eq!(
        export(&store)[1]["blocks"][0]["meta"]["translations"]["fr-CA"]["status"],
        "review"
    );
}

#[test]
fn translation_batches_fail_atomically_and_only_advance_over_independent_edits() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    for (field, bad) in [
        ("source", json!("Stay")),
        ("lineId", json!("one")),
        ("lineId", json!("two")),
        ("text", json!("   ")),
        ("text", json!("ü".repeat(32769))),
        ("status", json!("approved")),
        ("target", json!("inn")),
    ] {
        let mut batch = translation_edit();
        batch["changes"][1][field] = bad;
        assert!(
            store.call("saveScriptTranslations", batch).is_err(),
            "{field}"
        );
    }
    for filter in [
        json!({"locale":"de_DE"}),
        json!({"translation":"draft"}),
        json!({"locale":"fr","kind":"action","choicesOnly":true}),
        json!({"locale":"it","translation":"extra"}),
    ] {
        assert!(
            store
                .call(
                    "scriptPage",
                    json!({"id":"harbor","text":true,"lineFilter":filter})
                )
                .is_err()
        );
    }
    for (key, value) in [
        ("changes", json!([])),
        ("locale", json!("bad/locale")),
        ("sceneId", json!("inn")),
    ] {
        let mut batch = translation_edit();
        batch[key] = value;
        assert!(store.call("saveScriptTranslations", batch).is_err());
    }
    assert_eq!(export(&store), story());
    store.call("saveParagraph",json!({"id":"harbor","revision":1,"sceneId":"inn","position":1,"lineId":"two","text":"Rain."})).unwrap();
    let saved = store
        .call("saveScriptTranslations", translation_edit())
        .unwrap();
    assert_eq!(saved["reconciledFrom"], 1);
    assert_eq!(saved["revision"], 3);
    assert_eq!(export(&store)[2]["blocks"][0]["text"], "Rain.");
    assert!(matches!(
        store.call("saveScriptTranslations", translation_edit()),
        Err(Error::Conflict)
    ));
}

#[test]
fn translation_pages_count_choice_only_scenes_and_skip_omitted_or_blank_lines() {
    let mut rows = long_script(54);
    rows[1]["blocks"][0]["text"] = json!("  ");
    for (i, scene) in rows.iter_mut().enumerate().skip(2) {
        scene["blocks"] = json!([]);
        scene["choices"] = json!([{"id":format!("continue-{i}"),"label":"Continue","condition":"","effect":"","target":"pier"}]);
    }
    rows[2]["omitted"] = json!(true);
    rows[2]["productionNumber"] = json!("2");
    rows[3]["choices"][0]["label"] = json!("");
    rows[4]["choices"][0]["translations"] = json!({"de":{"text":" ","status":"final"}});
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&rows)).unwrap();
    let filter = json!({"locale":"de","translation":"missing"});
    let first = language_search(&mut store, filter.clone(), "");
    assert_eq!(first["matches"], 52);
    assert_eq!(first["rows"][1]["line"]["id"], "continue-4");
    let rest = store
        .call(
            "scriptPage",
            json!({"id":"harbor","text":true,"lineFilter":filter,"offset":first["pageSize"]}),
        )
        .unwrap();
    assert_eq!(
        rest["rows"].as_array().unwrap().last().unwrap()["line"]["id"],
        "continue-54"
    );
    let mut change = translation_edit();
    change["position"] = json!(1);
    change["sceneId"] = json!("inn");
    change["changes"] =
        json!([{"lineId":"continue-2","source":"Continue","text":"Weiter","status":"review"}]);
    assert!(store.call("saveScriptTranslations", change).is_err());
}

#[test]
fn translation_search_distinguishes_directions_and_choices_and_detects_stale_wording() {
    let mut store = Store::open(":memory:").unwrap();
    store.import_paged(stream(&story())).unwrap();
    let save = json!({"id":"harbor","revision":1,"position":1,"sceneId":"inn","locale":"de",
        "changes":[{"lineId":"two","source":"A storm begins.","text":"Ein Sturm zieht auf.","status":"final"}]});
    store.call("saveScriptTranslations", save).unwrap();
    let choice = language_search(&mut store, json!({"locale":"de","choicesOnly":true}), "");
    assert_eq!(choice["matches"], 1);
    assert_eq!(choice["rows"][0]["line"]["id"], "c");
    store.call("saveParagraph",json!({"id":"harbor","revision":2,"sceneId":"inn","position":1,"lineId":"two","text":"Rain falls."})).unwrap();
    let action = language_search(
        &mut store,
        json!({"locale":"de","kind":"action","translation":"review"}),
        "Sturm",
    );
    assert_eq!(action["matches"], 1);
    assert_eq!(action["rows"][0]["line"]["id"], "two");
}

#[test]
fn final_translations_require_matching_tokens_and_printf_argument_order() {
    let mut rows = story();
    let source = "{name}, %s × %d";
    rows[1]["blocks"][0]["text"] = json!(source);
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(stream(&rows)).unwrap();
    let mut batch = translation_edit();
    batch["changes"][0]["source"] = json!(source);
    batch["changes"][0]["status"] = json!("final");
    for text in ["%s × %d", "{name}, %d × %s", "{name}, {name}, %s × %d"] {
        batch["changes"][0]["text"] = json!(text);
        assert!(matches!(
            db.call("saveScriptTranslations", batch.clone()),
            Err(Error::Invalid("Translation placeholders do not match"))
        ));
    }
    batch["changes"][0]["text"] = json!("Bonjour {name} — %s × %d");
    db.call("saveScriptTranslations", batch).unwrap();
}

fn regular_story() -> Value {
    let rows = story();
    let mut project = rows[0]["project"].clone();
    project["scenes"] = json!(rows[1..]);
    project
}

#[test]
fn paged_threads_follow_live_lines_without_rewriting_original_anchors() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = store
        .call("save", json!({"project":regular_story()}))
        .unwrap();
    for (kind, target) in [("block", "one"), ("choice", "c"), ("scene", "pier")] {
        let mut note = comment();
        note["anchor"] = json!({"revision":1,"sceneId":"pier","kind":kind,"targetId":target});
        store.call("reviewCreate", note).unwrap();
    }
    let before = store.call("reviewList", json!({"id":"harbor"})).unwrap();
    let source = project["scenes"].as_array_mut().unwrap().remove(0);
    project["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(source["blocks"][0].clone());
    project["scenes"][0]["choices"] = source["choices"].clone();
    store.call("expandScript", json!({"id":"harbor","revision":1,"project":project,"requestId":uuid::Uuid::new_v4().to_string()})).unwrap();
    let page = store
        .call("reviewList", json!({"id":"harbor","overview":{}}))
        .unwrap();
    let rows = page["overview"]["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    assert_eq!(rows[0]["removed"], true);
    assert!(rows[0]["position"].is_null());
    for row in &rows[1..] {
        assert_eq!(row["sceneId"], "inn");
        assert_eq!(row["sceneTitle"], "The inn");
        assert_eq!(row["position"], 0);
        assert_eq!(row["removed"], false);
    }
    for (scope, count) in [("removed", 1), ("moved", 2)] {
        let result = store
            .call(
                "reviewList",
                json!({"id":"harbor","overview":{"scope":scope}}),
            )
            .unwrap();
        assert_eq!(result["overview"]["matches"], count);
    }
    let lookup = store
        .call(
            "reviewList",
            json!({"id":"harbor","overview":{"query":"#2"}}),
        )
        .unwrap();
    assert_eq!(lookup["overview"]["matches"], 1);
    let at_inn = store
        .call("reviewList", json!({"id":"harbor","sceneId":"inn"}))
        .unwrap();
    assert_eq!(at_inn["threads"].as_array().unwrap().len(), 2);
    assert_eq!(at_inn["threads"][0]["anchor"]["sceneId"], "pier");
    let orphan = store
        .call(
            "reviewList",
            json!({"id":"harbor","sceneId":"inn","includeThread":3}),
        )
        .unwrap();
    assert_eq!(orphan["threads"], before["threads"]);
    let old = store
        .call(
            "reviewList",
            json!({"id":"harbor","sceneId":"pier","includeThread":1}),
        )
        .unwrap();
    assert_eq!(old["threads"].as_array().unwrap().len(), 1);
    assert_eq!(old["threads"][0]["id"], 3);
    assert!(
        store
            .call("reviewList", json!({"id":"harbor","includeThread":3}))
            .is_err()
    );
    store
        .call(
            "compactScript",
            json!({"id":"harbor","revision":2,"requestId":uuid::Uuid::new_v4().to_string()}),
        )
        .unwrap();
    assert_eq!(
        store.call("reviewList", json!({"id":"harbor"})).unwrap()["threads"],
        before["threads"]
    );
}

#[test]
fn format_change_keeps_collaboration_and_prior_versions_in_both_directions() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("project.db");
    let mut store = Store::open(&path).unwrap();
    store.enable_project_access().unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Writer", Role::Editor),
        ("Reader", Role::Reviewer),
        ("Other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut run =
        |i, action: &str, payload| store.managed_call(&accounts[i], &accounts, action, payload);
    let image = json!({
        "mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    });
    let mut asset = run(0, "putAsset", image.clone()).unwrap();
    let media = json!({"hash":asset["hash"]});
    asset["id"] = json!("map");
    asset["name"] = json!("Pier.png");
    asset["description"] = json!("Landing point");
    let mut project = regular_story();
    project["assets"] = json!([asset]);
    project["scenes"][0]["assetIds"] = json!(["map"]);
    let saved = run(0, "save", json!({"project":project})).unwrap();
    let id = json!({"id":"harbor"});
    let first = json!({"id":"harbor","revision":1});
    let acl = run(0, "projectAccess", id.clone()).unwrap();
    run(
        0,
        "updateProjectAccess",
        json!({"id":"harbor","owner":"Admin","version":acl["version"],"members":[
        {"username":"Reader","access":"reviewer"},{"username":"Writer","access":"editor"}]}),
    )
    .unwrap();
    let rights = run(0, "projectAccess", id.clone()).unwrap();
    let edition = run(
        1,
        "editionCreate",
        json!({"id":"harbor","revision":1,"latest":0,"base":null,"name":"First issue",
            "color":"white","date":"2026-03-16","paper":"a4","includeTitle":false,"showNumbers":true}),
    )
    .unwrap();
    let issued = json!({"id":"harbor","seq":1});
    let pdf = run(1, "editionPdf", issued.clone()).unwrap();
    let mut note = comment();
    note["anchor"].as_object_mut().unwrap().remove("position");
    run(2, "reviewCreate", note).unwrap();
    let discussion = json!({"id":"harbor","sceneId":"pier"});
    let original = run(2, "reviewList", discussion.clone()).unwrap();
    run(
        0,
        "checkpointCreate",
        json!({"id":"harbor","revision":1,"name":"Table read","note":"First cut","color":"mint"}),
    )
    .unwrap();
    run(0,"assignScenes",json!({"id":"harbor","revision":1,"edit":{"scenes":[{"id":"pier","version":0}],"writer":"@Writer","brief":"Check tides"}})).unwrap();
    let brief = |revision: i64| json!({"id":"harbor","revision":revision,"sceneId":"pier"});
    let job = run(1, "sceneBrief", brief(1)).unwrap();
    assert_eq!(job["assignment"]["brief"], "Check tides");
    run(
        1,
        "updateSceneReservation",
        json!({"id":"harbor","sceneId":"pier","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    for who in [2, 3] {
        assert!(matches!(
            run(who, "expandScript", first.clone()),
            Err(Error::Forbidden)
        ));
    }
    let mut draft = saved.clone();
    draft["scenes"][0]["blocks"][0]["text"] = json!("Keep watch.");
    let update = json!({"id":"harbor","revision":1,"project":draft});
    assert_eq!(
        run(0, "expandScript", update.clone()).unwrap_err().code(),
        "sceneReserved"
    );
    assert_eq!(run(1, "get", id.clone()).unwrap(), saved);
    let result = run(1, "expandScript", update.clone()).unwrap();
    assert_eq!(result["id"], "harbor");
    assert_eq!(result["revision"], 2);
    assert_eq!(result["paged"], true);
    assert!(matches!(
        run(1, "expandScript", update),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        run(1, "save", json!({"project":saved})),
        Err(Error::Conflict)
    ));
    assert_eq!(run(0, "projectAccess", id.clone()).unwrap(), rights);
    assert_eq!(run(1, "get", first).unwrap(), saved);
    assert_eq!(run(1, "sceneBrief", brief(2)).unwrap(), job);
    let thread = run(2, "reviewList", json!({"id":"harbor","sceneId":"pier"})).unwrap();
    assert_eq!(thread["threads"][0]["events"][0]["authorId"], "Reader");
    assert_eq!(thread["threads"], original["threads"]);
    assert_eq!(run(1, "editionRead", issued.clone()).unwrap(), edition);
    assert_eq!(run(1, "getAsset", media.clone()).unwrap(), image);
    let mut line = edit();
    line["revision"] = json!(2);
    line["text"] = json!("Listen for the bell.");
    assert_eq!(
        run(0, "saveParagraph", line.clone()).unwrap_err().code(),
        "sceneReserved"
    );
    run(1, "saveParagraph", line).unwrap();
    let info = run(
        1,
        "scriptCopyInfo",
        json!({"id":"harbor","revision":3,"sameProject":true}),
    )
    .unwrap();
    let third = json!({"id":"harbor","revision":3});
    for who in [2, 3] {
        for action in ["scriptAsset", "saveScriptAsset"] {
            assert!(matches!(
                run(
                    who,
                    action,
                    json!({"id":"harbor","revision":3,"assetId":"guess"})
                ),
                Err(Error::Forbidden)
            ));
        }
        assert!(matches!(
            run(who, "scriptAssets", json!({"id":"harbor","revision":3})),
            Err(Error::Forbidden)
        ));
        assert!(matches!(
            run(
                who,
                "scriptAssets",
                json!({"id":"harbor","revision":3,"assetId":"guess"})
            ),
            Err(Error::Forbidden)
        ));
        assert!(matches!(
            run(
                who,
                "scriptMediaPage",
                json!({"id":"harbor","revision":3,"offset":0})
            ),
            Err(Error::Forbidden)
        ));
        assert!(matches!(
            run(who, "compactScript", third.clone()),
            Err(Error::Forbidden)
        ));
    }
    let result = run(1, "compactScript", third).unwrap();
    assert_eq!(result["revision"], 4);
    assert!(matches!(
        run(
            2,
            "scriptLineSnapshot",
            json!({"id":"harbor","revision":2,"lineId":"one"})
        ),
        Err(Error::Forbidden)
    ));
    let old = run(1, "get", json!({"id":"harbor","revision":2})).unwrap();
    // Editing the source also reopens an approved translation.
    draft["scenes"][0]["blocks"][0]["meta"]["translations"]["it"]["status"] = json!("review");
    assert_eq!(old["scenes"], draft["scenes"]);
    assert!(matches!(
        run(2, "get", json!({"id":"harbor","revision":2})),
        Err(Error::Forbidden)
    ));
    let full = run(1, "get", id.clone()).unwrap();
    assert_eq!(info["bytes"], serde_json::to_vec(&full).unwrap().len());
    assert_eq!(result, full);
    assert_eq!(
        full["scenes"][0]["blocks"][0]["text"],
        "Listen for the bell."
    );
    assert_eq!(full["assets"], saved["assets"]);
    assert_eq!(full["scenes"][0]["assetIds"], json!(["map"]));
    assert_eq!(full["scenes"][0]["choices"], saved["scenes"][0]["choices"]);
    assert_eq!(
        full["scenes"][0]["blocks"][0]["meta"]["translations"],
        old["scenes"][0]["blocks"][0]["meta"]["translations"]
    );
    assert_eq!(run(1, "sceneBrief", brief(4)).unwrap(), job);
    assert_eq!(run(0, "projectAccess", id.clone()).unwrap(), rights);
    let history = run(1, "history", id.clone()).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 4);
    assert!(history[3].to_string().contains("Table read"));
    let events = run(
        1,
        "lineHistory",
        json!({"id":"harbor","revision":4,"lineId":"one"}),
    )
    .unwrap();
    assert_eq!(events["entries"].as_array().unwrap().len(), 3);
    assert_eq!(
        run(0, "list", json!({})).unwrap().as_array().unwrap().len(),
        1
    );
    // The writer never uploaded the image. Reading its bytes must still
    // depend on the project grant, even after restoring the workspace.
    let check_links = |db: &mut Store, revision| {
        let mut read =
            |i, action: &str, payload| db.managed_call(&accounts[i], &accounts, action, payload);
        assert_eq!(read(0, "projectAccess", id.clone()).unwrap(), rights);
        assert_eq!(read(1, "sceneBrief", brief(revision)).unwrap(), job);
        let current = read(2, "reviewList", discussion.clone()).unwrap();
        assert_eq!(current["revision"], revision);
        assert_eq!(current["threads"], original["threads"]);
        for (action, request, expected) in [
            ("getAsset", &media, &image),
            ("editionRead", &issued, &edition),
            ("editionPdf", &issued, &pdf),
        ] {
            assert_eq!(read(1, action, request.clone()).unwrap(), *expected);
            assert!(matches!(
                read(2, action, request.clone()),
                Err(Error::Forbidden)
            ));
        }
    };
    check_links(&mut store, 4);
    drop(store);
    let file = tmp.path().join("backup");
    let report = backup::create(&path, &file).unwrap();
    assert_eq!(report.revisions, 4);
    let copy = tmp.path().join("restored.db");
    backup::restore(&file, &copy, Some(&report.sha256), true).unwrap();
    let mut reopened = Store::open(copy).unwrap();
    assert_eq!(
        reopened
            .managed_call(&accounts[1], &accounts, "get", id.clone())
            .unwrap(),
        full
    );
    let restored = reopened
        .managed_call(
            &accounts[1],
            &accounts,
            "restore",
            json!({"id":"harbor","revision":4,"fromRevision":2}),
        )
        .unwrap();
    assert_eq!(restored["revision"], 5);
    assert_eq!(restored["scenes"], old["scenes"]);
    assert_eq!(restored["assets"], saved["assets"]);
    check_links(&mut reopened, 5);

    let restore = json!({"id":"harbor","revision":5,"fromRevision":3});
    for who in [2, 3] {
        assert!(matches!(
            reopened.managed_call(
                &accounts[who],
                &accounts,
                "restoreScriptRevision",
                restore.clone()
            ),
            Err(Error::Forbidden)
        ));
    }
    let paged = reopened
        .managed_call(&accounts[1], &accounts, "restoreScriptRevision", restore)
        .unwrap();
    assert_eq!(paged["id"], "harbor");
    assert_eq!(paged["revision"], 6);
    assert_eq!(paged["paged"], true);
    check_links(&mut reopened, 6);
    let pier = reopened
        .managed_call(
            &accounts[1],
            &accounts,
            "scriptScene",
            json!({"id":"harbor","revision":6,"position":0,"sceneId":"pier"}),
        )
        .unwrap();
    assert_eq!(pier["scene"], full["scenes"][0]);
    let after = reopened
        .managed_call(&accounts[1], &accounts, "history", id)
        .unwrap();
    assert_eq!(after[0]["sourceRevision"], 3);
    assert_eq!(after[1]["sourceRevision"], 2);
    assert_eq!(&after.as_array().unwrap()[2..], history.as_array().unwrap());
}

#[test]
fn format_change_preserves_the_edit_that_crosses_the_full_save_limit() {
    let mut store = Store::open(":memory:").unwrap();
    let mut draft = store
        .call("save", json!({"project":regular_story()}))
        .unwrap();
    for n in 0..3 {
        let mut row = draft["scenes"][1].clone();
        row["id"] = json!(format!("extra{n}"));
        row["blocks"][0]["id"] = json!(format!("act{n}"));
        row["notes"] = json!("a".repeat(2_900_000));
        draft["scenes"].as_array_mut().unwrap().push(row);
    }
    let id = json!({"id":"harbor","revision":1});
    assert!(matches!(
        store.call("save", json!({"project":draft})),
        Err(Error::Invalid(_))
    ));
    let mut bad = id.clone();
    bad["project"] = draft.clone();
    bad["project"]["id"] = json!("wrong");
    assert!(matches!(
        store.call("expandScript", bad),
        Err(Error::Conflict)
    ));
    let mut request = id.clone();
    request["project"] = draft.clone();
    let result = store.call("expandScript", request).unwrap();
    assert_eq!(result["revision"], 2);
    assert_eq!(export(&store)[1..], draft["scenes"].as_array().unwrap()[..]);
    assert!(matches!(
        store.call("compactScript", json!({"id":"harbor","revision":2})),
        Err(Error::Invalid(_))
    ));
    assert_eq!(export(&store)[1..], draft["scenes"].as_array().unwrap()[..]);
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 2);
    assert_eq!(
        store.call("get", id).unwrap()["scenes"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn restore_text_across_formats_reads_stored_words_and_reopens_approvals() {
    let mut db = Store::open(":memory:").unwrap();
    let first = db.call("save", json!({"project":regular_story()})).unwrap();
    db.call("expandScript", json!({"id":"harbor","revision":1}))
        .unwrap();
    let mut change = edit();
    change["revision"] = json!(2);
    db.call("saveParagraph", change).unwrap();
    let inspect = db
        .call(
            "scriptLineSnapshot",
            json!({"id":"harbor","revision":3,"lineId":"one"}),
        )
        .unwrap();
    assert_eq!(inspect["scenes"].as_array().unwrap().len(), 1);
    assert_eq!(inspect["scenes"][0]["blocks"][0]["text"], "Keep watch.");
    assert_eq!(inspect["characters"], json!([{"id":"ren","name":"Ren"}]));
    let restore = json!({"id":"harbor","revision":3,"fromRevision":1,"sceneId":"pier","position":0,"lineId":"one"});
    for (key, value) in [
        ("sceneId", json!("inn")),
        ("fromRevision", json!(3)),
        ("lineId", json!("two")),
        ("text", json!("Rejected")),
    ] {
        let mut wrong = restore.clone();
        wrong[key] = value;
        assert!(db.call("restoreScriptText", wrong).is_err());
    }
    let receipt = db.call("restoreScriptText", restore.clone()).unwrap();
    assert_eq!(receipt["revision"], 4);
    assert_eq!(
        receipt["scene"]["blocks"][0]["text"],
        first["scenes"][0]["blocks"][0]["text"]
    );
    assert_eq!(
        receipt["scene"]["blocks"][0]["meta"]["translations"]["it"]["status"],
        "review"
    );
    assert!(matches!(
        db.call("restoreScriptText", restore),
        Err(Error::Conflict)
    ));
    let history = db.call("history", json!({"id":"harbor"})).unwrap();
    assert_eq!(history[0]["operation"], "restoreText");
    let full = db
        .call("compactScript", json!({"id":"harbor","revision":4}))
        .unwrap();
    assert_eq!(full["scenes"][0], receipt["scene"]);
    let result = db
        .call(
            "restoreText",
            json!({"id":"harbor","revision":5,"lineId":"one","fromRevision":3}),
        )
        .unwrap();
    assert_eq!(result["scenes"][0]["blocks"][0]["text"], "Keep watch.");
    assert_eq!(result["revision"], 6);
}

#[test]
fn media_inventory_is_bounded_pinned_and_excludes_private_details() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = regular_story();
    let file=store.call("putAsset",json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})).unwrap();
    project["assets"] = json!(
        (0..519)
            .map(|i| {
                let mut asset = file.clone();
                asset["id"] = json!(format!("pic{i}"));
                asset["name"] = json!(format!("portrait {i}.png"));
                asset["description"] = json!("Do not include this description in the file index");
                asset
            })
            .collect::<Vec<_>>()
    );
    store
        .call("createPagedScript", json!({"project":project}))
        .unwrap();
    let query = |offset| json!({"id":"harbor","revision":1,"offset":offset});
    let page = store.call("scriptMediaPage", query(0)).unwrap();
    assert_eq!(page["total"], 519);
    assert_eq!(page["rows"].as_array().unwrap().len(), 256);
    assert_eq!(page["rows"][0]["hash"], file["hash"]);
    assert!(page["rows"][0].get("description").is_none());
    assert!(page.get("scenes").is_none());
    let tail = store.call("scriptMediaPage", query(512)).unwrap();
    assert_eq!(tail["rows"][6]["name"], "portrait 518.png");
    assert!(store.call("scriptMediaPage", query(520)).is_err());
    store.call("saveParagraph", edit()).unwrap();
    assert!(matches!(
        store.call("scriptMediaPage", query(256)),
        Err(Error::Conflict)
    ));
}

#[test]
fn format_receipts_survive_restarts_and_never_replace_another_writers_edit() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("draft.db");
    let mut db = Store::open(&path).unwrap();
    let mut draft = db.call("save", json!({"project":regular_story()})).unwrap();
    draft["scenes"][0]["blocks"][0]["text"] = json!("Listen.");
    let request = json!({"id":"harbor","revision":1,"project":draft,
        "requestId":"57d3f432-5bde-412e-bb02-d04619c04b66"});
    let first = db.call("expandScript", request.clone()).unwrap();
    drop(db);
    let mut db = Store::open(&path).unwrap();
    assert_eq!(db.call("expandScript", request.clone()).unwrap(), first);
    let mut different = request.clone();
    different["project"]["scenes"][0]["blocks"][0]["text"] = json!("Something else");
    assert!(matches!(
        db.call("expandScript", different),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        db.call(
            "compactScript",
            json!({"id":"harbor","revision":2,"requestId":request["requestId"]})
        ),
        Err(Error::Conflict)
    ));
    let mut change = edit();
    change["revision"] = json!(2);
    change["text"] = json!("Another writer.");
    db.call("saveParagraph", change).unwrap();
    assert_eq!(
        db.call("expandScript", request.clone()).unwrap()["revision"],
        3
    );
    let compact =
        json!({"id":"harbor","revision":3,"requestId":"df3ed480-7cf6-4704-a261-ddaca7f594d8"});
    let full = db.call("compactScript", compact.clone()).unwrap();
    assert_eq!(full["scenes"][0]["blocks"][0]["text"], "Another writer.");
    assert_eq!(db.call("compactScript", compact.clone()).unwrap(), full);
    assert!(matches!(
        db.call("expandScript", request),
        Err(Error::Conflict)
    ));
    let mut changed = full.clone();
    changed["title"] = json!("Updated");
    let latest = db.call("save", json!({"project":changed})).unwrap();
    assert_eq!(db.call("compactScript", compact.clone()).unwrap(), latest);
    assert_eq!(latest["revision"], 5);
    drop(db);
    let archive = dir.path().join("saved.backup");
    let report = backup::create(&path, &archive).unwrap();
    let restored = dir.path().join("restored.db");
    backup::restore(&archive, &restored, Some(&report.sha256), false).unwrap();
    assert_eq!(
        Store::open(&restored)
            .unwrap()
            .call("compactScript", compact)
            .unwrap(),
        latest
    );
}

#[test]
fn format_receipt_is_authorized_on_retry_and_scoped_to_the_original_actor() {
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let users = ["Ada", "Ben"].map(|name| Account {
        username: name.into(),
        display_name: name.into(),
        role: if name == "Ada" {
            Role::Admin
        } else {
            Role::Editor
        },
    });
    let mut run = |i, action: &str, payload| db.managed_call(&users[i], &users, action, payload);
    run(0, "save", json!({"project":regular_story()})).unwrap();
    let access = run(0, "projectAccess", json!({"id":"harbor"})).unwrap();
    run(
        0,
        "updateProjectAccess",
        json!({"id":"harbor","version":access["version"],"owner":"Ada",
        "members":[{"username":"Ben","access":"editor"}]}),
    )
    .unwrap();
    let req =
        json!({"id":"harbor","revision":1,"requestId":"7325c099-9faa-4330-9833-87d55ba3748c"});
    run(1, "expandScript", req.clone()).unwrap();
    assert!(matches!(
        run(0, "expandScript", req.clone()),
        Err(Error::Conflict)
    ));
    let access = run(0, "projectAccess", json!({"id":"harbor"})).unwrap();
    run(
        0,
        "updateProjectAccess",
        json!({"id":"harbor","version":access["version"],"owner":"Ada","members":[]}),
    )
    .unwrap();
    assert!(matches!(run(1, "expandScript", req), Err(Error::Forbidden)));
}

#[test]
fn failed_format_receipts_roll_back_the_switch_and_pre_receipt_backups_still_open() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("script.db");
    let mut db = Store::open(&path).unwrap();
    let full = db.call("save", json!({"project":regular_story()})).unwrap();
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch("CREATE TRIGGER deny_format BEFORE INSERT ON script_format_receipts BEGIN SELECT RAISE(IGNORE); END").unwrap();
    for token in [
        "",
        "00000000-0000-0000-0000-000000000000",
        "bad",
        "7325c099-9faa-4330-9833-87d55ba3748c",
    ] {
        assert!(
            db.call(
                "expandScript",
                json!({"id":"harbor","revision":1,"requestId":token})
            )
            .is_err()
        );
    }
    assert_eq!(db.call("get", json!({"id":"harbor"})).unwrap(), full);
    drop(db);
    conn.execute_batch("DROP TABLE script_format_receipts")
        .unwrap();
    drop(conn);
    let archive = dir.path().join("legacy.db");
    let report = backup::create(&path, &archive).unwrap();
    assert_eq!(report.revisions, 1);
    let target = dir.path().join("restored.db");
    backup::restore(&archive, &target, Some(&report.sha256), false).unwrap();
    let mut restored = Store::open(&target).unwrap();
    assert_eq!(restored.call("expandScript",json!({"id":"harbor","revision":1,"requestId":"7325c099-9faa-4330-9833-87d55ba3748c"})).unwrap()["revision"],2);
}

#[test]
fn script_revision_comparison_and_restore_stream_oversized_translations_without_dropping_history() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("story.db");
    let mut db = Store::open(&path).unwrap();
    let mut rows = story();
    for i in 0..82 {
        let mut row = rows[2].clone();
        row["id"] = json!(format!("extra{i}"));
        row["blocks"][0]["id"] = json!(format!("block{i}"));
        row["title"] = json!(format!("Scene {i}"));
        if i < 3 {
            row["notes"] = json!("a".repeat(2_900_000));
        }
        rows.push(row);
    }
    rows[0]["sceneCount"] = json!(rows.len() - 1);
    assert!(stream(&rows).get_ref().len() > 8 * 1024 * 1024);
    db.import_paged(stream(&rows)).unwrap();
    let original = export(&db);
    db.call("saveScriptTranslations", translation_edit())
        .unwrap();
    let edited = export(&db);
    let page = json!({"id":"harbor","revision":2,"sourceRevision":1});
    let mut last = page.clone();
    last["offset"] = json!(80);
    let end = db.call("scriptRevisionPage", last).unwrap();
    assert_eq!(end["total"], 84);
    assert_eq!(end["rows"].as_array().unwrap().len(), 4);
    assert_eq!(end["rows"][3]["id"], "extra81");
    let mut comparison = page.clone();
    comparison["compareRevision"] = json!(2);
    let summary = db.call("scriptRevisionPage", comparison.clone()).unwrap();
    assert_eq!(summary["matches"], 1);
    assert_eq!(summary["rows"][0]["change"], "edited");
    assert_eq!(summary["rows"][0]["id"], "pier");
    assert_eq!(summary["fields"], json!([]));
    assert!(!summary.to_string().contains("Wait here."));
    comparison["query"] = json!("NO MATCH");
    assert_eq!(
        db.call("scriptRevisionPage", comparison).unwrap()["matches"],
        0
    );
    let mut pick = page.clone();
    pick["sceneId"] = json!("pier");
    let snapshot = db.call("scriptRevisionScene", pick).unwrap();
    assert_eq!(snapshot["scenes"], json!([original[1]]));
    assert_eq!(snapshot["targets"]["inn"], "The inn");
    assert!(!snapshot.to_string().contains("A storm begins."));
    let restore = json!({"id":"harbor","revision":2,"fromRevision":1});
    let mut recoverable = restore.clone();
    recoverable["requestId"] = json!("942677b2-63b4-49b9-b2b6-bd2236e69945");
    let result = db
        .call("restoreScriptRevision", recoverable.clone())
        .unwrap();
    assert_eq!(
        db.call("restoreScriptRevision", recoverable.clone())
            .unwrap(),
        result
    );
    recoverable["fromRevision"] = json!(2);
    assert!(matches!(
        db.call("restoreScriptRevision", recoverable),
        Err(Error::Conflict)
    ));
    assert_eq!(result["revision"], 3);
    assert_eq!(result["paged"], true);
    assert_eq!(export(&db)[1..], original[1..]);
    assert!(matches!(
        db.call("restoreScriptRevision", restore),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        db.call("scriptRevisionPage", page),
        Err(Error::Conflict)
    ));
    for line in ["one", "c"] {
        let events = db
            .call(
                "lineHistory",
                json!({"id":"harbor","revision":3,"lineId":line}),
            )
            .unwrap();
        assert_eq!(events["entries"][0]["revision"], 3);
        assert_eq!(events["entries"][0]["changes"], json!(["translations"]));
        assert_eq!(events["entries"][0]["locales"], json!(["fr-CA"]));
    }
    db.call(
        "restoreScriptRevision",
        json!({"id":"harbor","revision":3,"fromRevision":2}),
    )
    .unwrap();
    assert_eq!(export(&db)[1..], edited[1..]);
    let history = db.call("history", json!({"id":"harbor"})).unwrap();
    assert_eq!(history[0]["operation"], "restore");
    assert_eq!(history[0]["sourceRevision"], 2);
    drop(db);
    assert_eq!(
        backup::create(&path, &dir.path().join("backup"))
            .unwrap()
            .revisions,
        4
    );
}

#[test]
fn script_revision_restores_regular_sources_and_follows_lines_across_scene_boundaries() {
    let mut db = Store::open(":memory:").unwrap();
    let original = db.call("save", json!({"project":regular_story()})).unwrap();
    let mut draft = original.clone();
    draft["title"] = json!("Another crossing");
    draft["characters"][0]["name"] = json!("Captain");
    let moved = draft["scenes"][1]["blocks"]
        .as_array_mut()
        .unwrap()
        .pop()
        .unwrap();
    draft["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(moved);
    let mut new_scene = draft["scenes"][1].clone();
    new_scene["id"] = json!("new");
    new_scene["blocks"] = json!([{"id":"added","speaker":"","text":"Hello","kind":"action"}]);
    draft["scenes"].as_array_mut().unwrap().insert(0, new_scene);
    db.call(
        "expandScript",
        json!({"id":"harbor","revision":1,"project":draft}),
    )
    .unwrap();
    let diff = db
        .call(
            "scriptRevisionPage",
            json!({"id":"harbor","revision":2,"sourceRevision":2,"compareRevision":1}),
        )
        .unwrap();
    assert_eq!(diff["fields"], json!(["characters", "title"]));
    assert_eq!(diff["rows"][0]["change"], "added");
    assert_eq!(diff["rows"][1]["change"], "edited");
    let second = export(&db);
    db.call(
        "restoreScriptRevision",
        json!({"id":"harbor","revision":2,"fromRevision":1}),
    )
    .unwrap();
    assert_eq!(export(&db)[1..], original["scenes"].as_array().unwrap()[..]);
    for (line, change) in [("added", "removed"), ("one", "context"), ("two", "moved")] {
        let events = db
            .call(
                "lineHistory",
                json!({"id":"harbor","lineId":line,"revision":3}),
            )
            .unwrap();
        assert_eq!(events["entries"][0]["revision"], 3);
        assert!(
            events["entries"][0]["changes"]
                .as_array()
                .unwrap()
                .contains(&json!(change))
        );
    }
    db.call(
        "restoreScriptRevision",
        json!({"id":"harbor","revision":3,"fromRevision":2}),
    )
    .unwrap();
    assert_eq!(export(&db)[1..], second[1..]);
    assert_eq!(
        db.call(
            "lineHistory",
            json!({"id":"harbor","lineId":"added","revision":4})
        )
        .unwrap()["entries"][0]["changes"],
        json!(["added"])
    );
}

#[test]
fn script_revision_checks_actor_reservations_and_cached_history_after_external_damage() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("db");
    let mut db = Store::open(&path).unwrap();
    db.enable_project_access().unwrap();
    let users = [
        ("Ada", Role::Admin),
        ("Ben", Role::Editor),
        ("Lou", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut run = |i, action: &str, payload| db.managed_call(&users[i], &users, action, payload);
    run(0, "createPagedScript", json!({"project":regular_story()})).unwrap();
    let access = run(0, "projectAccess", json!({"id":"harbor"})).unwrap();
    run(
        0,
        "updateProjectAccess",
        json!({"id":"harbor","version":access["version"],"owner":"Ada","members":[
        {"username":"Ben","access":"editor"},{"username":"Lou","access":"reviewer"}]}),
    )
    .unwrap();
    run(1, "saveScriptTranslations", translation_edit()).unwrap();
    run(
        1,
        "updateSceneReservation",
        json!({"id":"harbor","sceneId":"pier","edit":{"kind":"reserve","revision":2}}),
    )
    .unwrap();
    let page = json!({"id":"harbor","sourceRevision":1,"revision":2});
    let restore = json!({"id":"harbor","fromRevision":1,"revision":2});
    for (action, request) in [
        ("scriptRevisionPage", page.clone()),
        (
            "scriptRevisionScene",
            json!({"id":"harbor","sourceRevision":1,"revision":2,"sceneId":"pier"}),
        ),
        ("restoreScriptRevision", restore.clone()),
    ] {
        assert!(matches!(run(2, action, request), Err(Error::Forbidden)));
    }
    assert_eq!(
        run(0, "restoreScriptRevision", restore.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    assert_eq!(
        run(0, "scriptRevisionPage", page.clone()).unwrap()["total"],
        2
    );
    let conn = Connection::open(&path).unwrap();
    conn.execute("UPDATE script_manifest_parts SET contents=zeroblob(length(contents)) WHERE digest=(SELECT substr(document,49,32) FROM revisions WHERE revision=1)",[]).unwrap();
    assert!(matches!(
        run(0, "scriptRevisionPage", page),
        Err(Error::Corrupt)
    ));
    assert!(matches!(
        run(1, "restoreScriptRevision", restore),
        Err(Error::Corrupt)
    ));
    assert_eq!(
        run(0, "history", json!({"id":"harbor"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn full_editor_can_reopen_an_oversized_version_after_compaction_in_one_revision() {
    let mut db = Store::open(":memory:").unwrap();
    let mut draft = db.call("save", json!({"project":regular_story()})).unwrap();
    draft["scenes"][0]["blocks"][0]["text"] = json!("Stay on the pier.");
    draft["scenes"][0]["blocks"][0]["meta"]["translations"]["it"]["text"] =
        json!("Resta sul molo.");
    let mut extra = draft["scenes"][1].clone();
    extra["id"] = json!("yard");
    extra["blocks"][0]["id"] = json!("three");
    draft["scenes"].as_array_mut().unwrap().push(extra);
    for scene in draft["scenes"].as_array_mut().unwrap() {
        scene["notes"] = json!("x".repeat(3_000_000));
    }
    db.call(
        "expandScript",
        json!({"id":"harbor","revision":1,"project":draft}),
    )
    .unwrap();
    let large = export(&db);
    db.call(
        "restoreScriptRevision",
        json!({"id":"harbor","revision":2,"fromRevision":1}),
    )
    .unwrap();
    db.call("compactScript", json!({"id":"harbor","revision":3}))
        .unwrap();
    assert!(matches!(
        db.call("get", json!({"id":"harbor","revision":2})),
        Err(Error::Invalid(_))
    ));
    let preview = |n| json!({"id":"harbor","revision":n,"allowPagedPreview":true});
    assert_eq!(
        db.call("get", preview(2)).unwrap(),
        json!({"id":"harbor","revision":2,"paged":true})
    );
    assert_eq!(
        db.call("get", preview(3)).unwrap()["scenes"],
        regular_story()["scenes"]
    );
    let diff = db
        .call(
            "scriptRevisionPage",
            json!({"id":"harbor","revision":4,"sourceRevision":2,"compareRevision":4}),
        )
        .unwrap();
    assert_eq!(diff["matches"], 3);
    let restore = json!({"id":"harbor","revision":4,"fromRevision":2,"requestId":"81a790a6-6f60-4615-a89a-2c678efcfe17"});
    for _ in 0..2 {
        let saved = db.call("restoreScriptRevision", restore.clone()).unwrap();
        assert_eq!(saved["revision"], 5);
        assert_eq!(saved["paged"], true);
    }
    assert_eq!(export(&db)[1..], large[1..]);
    let history = db.call("history", json!({"id":"harbor"})).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 5);
    assert_eq!(history[0]["sourceRevision"], 2);
    let line = db
        .call(
            "lineHistory",
            json!({"id":"harbor","lineId":"one","revision":5}),
        )
        .unwrap();
    assert_eq!(line["entries"][0]["revision"], 5);
    assert_eq!(line["entries"][0]["locales"], json!(["it"]));
}

#[test]
fn timing_choices_keep_the_catalog_position_and_limit_details_to_matching_audio() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = regular_story();
    let take = store
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgQAAABXQVZF"}),
        )
        .unwrap();
    let mut cover = store.call("putAsset",json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})).unwrap();
    cover["id"] = json!("cover");
    cover["name"] = json!("Cover.png");
    cover["description"] = json!("Off-topic image");
    let mut assets = vec![cover];
    for i in 0..42 {
        let mut audio = take.clone();
        audio["id"] = json!(format!("recording-{i}"));
        audio["name"] = json!(if i == 0 || i == 41 {
            "Echo.wav"
        } else {
            "Room.wav"
        });
        audio["description"] = json!(if i == 41 {
            format!("Booth {}hidden", "海".repeat(220))
        } else {
            format!("Outdoor {i}")
        });
        assets.push(audio);
    }
    project["assets"] = json!(assets);
    store
        .call("createPagedScript", json!({"project":project}))
        .unwrap();
    let mut request = json!({"id":"harbor","revision":1,"filter":"audio","offset":40});
    let plain = store.call("scriptAssets", request.clone()).unwrap();
    assert!(!plain.to_string().contains("Booth"));
    request["audioDetails"] = json!(true);
    let tail = store.call("scriptAssets", request.clone()).unwrap();
    assert_eq!(tail["matches"], 42);
    assert_eq!(tail["rows"].as_array().unwrap().len(), 2);
    let row = &tail["rows"][1];
    assert_eq!(row["position"], 42);
    assert_eq!(row["duplicate"], true);
    assert_eq!(row["description"].as_str().unwrap().chars().count(), 97);
    assert!(!tail.to_string().contains("hidden"));
    assert!(!tail.to_string().contains("Off-topic"));
    request["offset"] = json!(0);
    request["query"] = json!("hidden");
    let one = store.call("scriptAssets", request.clone()).unwrap();
    assert_eq!(one["matches"], 1);
    assert_eq!(&one["rows"][0], row);
    assert!(!one.to_string().contains("Outdoor"));
    request["filter"] = json!("image");
    assert!(store.call("scriptAssets", request.clone()).is_err());
    request["filter"] = json!("audio");
    request["revision"] = json!(2);
    assert!(store.call("scriptAssets", request).is_err());
}

#[test]
fn media_usage_is_paginated_by_record_searches_cues_and_follows_the_verified_revision() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = regular_story();
    let picture=store.call("putAsset",json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})).unwrap();
    let audio = store
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgQAAABXQVZF"}),
        )
        .unwrap();
    let mut files = Vec::new();
    for i in 0..44 {
        let mut item = picture.clone();
        item["name"] = json!(format!("Weather {i}.png"));
        item["id"] = json!(format!("pic{i}"));
        item["description"] = json!("Private context of an unrelated project asset");
        files.push(item);
    }
    let mut take = audio.clone();
    take["id"] = json!("take");
    take["name"] = json!("x91.wav");
    take["description"] = json!("Dockside");
    files.push(take);
    project["assets"] = json!(files);
    project["characters"][0]["profile"] =
        json!({"role":"Pilot","assetIds":["pic0"],"portrait":"pic0"});
    project["scenes"][0]["assetIds"] = json!(["pic0"]);
    project["scenes"][0]["shots"] = json!([{"id":"camera","title":"Close shot","framing":"","movement":"","lens":"","setup":"","minutes":1,
        "notes":"","castIds":[],"panels":[{"id":"frame","action":"Foghorn","imageId":"pic0","durationMs":1000}]}]);
    project["scenes"][0]["blocks"][0]["timing"] =
        json!({"durationMs":880,"offsetMs":12,"audioId":"take"});
    for i in 0..42 {
        project["scenes"][1]["blocks"].as_array_mut().unwrap().push(json!({
            "id":format!("voice{i}"),"kind":"dialogue","speaker":"ren",
            "text":if i==41 {format!("{}Cafe\u{301}","word ".repeat(500))}else{format!("Read {i}")},
            "timing":{"durationMs":1800,"audioId":"take"}
        }));
    }
    store
        .call("createPagedScript", json!({"project":project}))
        .unwrap();
    let query = |v: Value| {
        let mut request = json!({"id":"harbor","revision":1});
        request
            .as_object_mut()
            .unwrap()
            .extend(v.as_object().unwrap().clone());
        request
    };
    let page = store.call("scriptAssets", query(json!({}))).unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len(), 40);
    assert_eq!(page["total"], 45);
    assert_eq!(page["rows"][0]["usage"], 3);
    assert_eq!(page["rows"][1]["usage"], 0);
    assert!(!page.to_string().contains("Private context"));
    assert_eq!(
        store
            .call("scriptAssets", query(json!({"offset":40})))
            .unwrap()["rows"][4]["id"],
        "take"
    );
    // Locate by identity in the filtered order. All pictures have the same
    // digest, and removing the first result changes the page boundary.
    let mut locate = |id: &str| {
        store
            .call(
                "scriptAssets",
                query(json!({"locateId":id,"filter":"unused","query":"WEATHER"})),
            )
            .unwrap()
    };
    let last = locate("pic43");
    assert_eq!(last["offset"], 40);
    assert_eq!(last["matches"], 43);
    assert_eq!(last["rows"][0]["id"], "pic41");
    assert_eq!(last["rows"][2]["id"], "pic43");
    for id in ["pic40", "pic0", "removed"] {
        let first = locate(id);
        assert_eq!(first["offset"], 0);
        assert_eq!(first["rows"][0]["id"], "pic1");
        assert_eq!(first["rows"][39]["id"], "pic40");
    }
    for invalid in [
        json!({"locateId":"pic43","offset":40}),
        json!({"locateId":"pic43","assetId":"take"}),
        json!({"locateId":"pic43","hashes":[picture["hash"]]}),
        json!({"locateId":""}),
    ] {
        assert!(store.call("scriptAssets", query(invalid)).is_err());
    }
    for (filter, count) in [
        ("unused", 43),
        ("character", 1),
        ("panel", 1),
        ("scene", 1),
        ("cue", 1),
        ("audio", 1),
        ("image", 44),
    ] {
        assert_eq!(
            store
                .call("scriptAssets", query(json!({"filter":filter})))
                .unwrap()["matches"],
            count
        );
    }
    // Translated dialogue and choice text are not labels for the source take.
    for text in ["Aspetta.", "Entra"] {
        let page = store
            .call(
                "scriptAssets",
                query(json!({"query":text,"filter":"audio"})),
            )
            .unwrap();
        assert_eq!(page["matches"], 0);
    }
    for text in ["Ren", "CAFÉ", "Dockside", "Wait here."] {
        let page = store
            .call(
                "scriptAssets",
                query(json!({"query":text,"filter":"audio"})),
            )
            .unwrap();
        assert_eq!(page["matches"], 1);
        assert_eq!(page["rows"][0]["id"], "take");
        assert_eq!(page["rows"][0]["usage"], 43);
    }
    let usage = |id: &str, offset| query(json!({"assetId":id,"offset":offset}));
    let catalog = store
        .call("scriptMediaPage", query(json!({"offset":40})))
        .unwrap();
    assert!(catalog["rows"][4].get("cue").is_none());
    let labeled = store
        .call(
            "scriptMediaPage",
            query(json!({"offset":40,"withCues":true})),
        )
        .unwrap();
    assert_eq!(
        labeled["rows"][4]["cue"],
        json!({"label":"The pier · 01 · Ren","detail":"Wait here."})
    );
    assert!(labeled["rows"][4].get("description").is_none());
    let roles = store.call("scriptAssets", usage("pic0", 0)).unwrap();
    assert_eq!(roles["rows"][0]["primary"], "cmPortrait");
    assert_eq!(roles["rows"][1]["ref"]["kind"], "scene");
    assert_eq!(
        roles["rows"][2]["ref"],
        json!({"kind":"panel","owner":"pier","id":"frame"})
    );
    assert_eq!(roles["rows"][2]["context"], "camera");
    let cues = store.call("scriptAssets", usage("take", 0)).unwrap();
    assert_eq!(cues["rows"].as_array().unwrap().len(), 40);
    assert_eq!(cues["rows"][0]["offset"], 12);
    assert_eq!(cues["rows"][0]["duration"], 880);
    let tail = store.call("scriptAssets", usage("take", 40)).unwrap();
    assert_eq!(tail["rows"].as_array().unwrap().len(), 3);
    assert_eq!(tail["rows"][2]["ref"]["id"], "voice41");
    assert!(tail["rows"][2]["detail"].as_str().unwrap().chars().count() <= 321);
    let result = store
        .call(
            "scriptAssets",
            query(json!({"assetId":"take","query":"café"})),
        )
        .unwrap();
    assert_eq!(result["matches"], 1);
    assert_eq!(result["rows"][0]["ref"]["owner"], "inn");
    assert!(
        result["rows"][0]["detail"]
            .as_str()
            .unwrap()
            .ends_with("Café")
    );
    assert!(matches!(
        store.call("scriptAssets", usage("foreign", 0)),
        Err(Error::NotFound)
    ));
    assert!(
        store
            .call("scriptAssets", query(json!({"filter":"other"})))
            .is_err()
    );
    store.call("saveParagraph", edit()).unwrap();
    assert!(matches!(
        store.call("scriptAssets", usage("take", 0)),
        Err(Error::Conflict)
    ));
    let updated = store
        .call(
            "scriptAssets",
            json!({"id":"harbor","revision":2,"query":"Wait here."}),
        )
        .unwrap();
    assert_eq!(updated["matches"], 0);
}

#[test]
fn edit_one_asset_preserves_aliases_cues_and_history_and_retries_only_the_same_change() {
    let tmp = tempdir().unwrap();
    let path = tmp.path().join("media.db");
    let mut store = Store::open(&path).unwrap();
    let mut project = regular_story();
    let mut asset = store
        .call(
            "putAsset",
            json!({"mime":"audio/wav","base64":"UklGRgQAAABXQVZF"}),
        )
        .unwrap();
    let original = "A long description 🌅".repeat(220);
    asset["name"] = json!("First.wav");
    asset["description"] = json!(original);
    asset["id"] = json!("oneFile");
    let mut alias = asset.clone();
    alias["id"] = json!("anotherFile");
    project["assets"] = json!([asset, alias]);
    project["scenes"][0]["blocks"][0]["timing"] =
        json!({"audioId":"oneFile","durationMs":1230,"offsetMs":11});
    store
        .call("createPagedScript", json!({"project":project}))
        .unwrap();
    let before = export(&store);
    let read = |r| json!({"id":"harbor","revision":r,"assetId":"oneFile"});
    assert_eq!(
        store.call("scriptAsset", read(1)).unwrap()["description"],
        original
    );
    let mut edit = read(1);
    edit["requestId"] = json!("388fbea9-6104-4120-ad1b-3653ebaa3cd4");
    edit["name"] = json!("Second.wav");
    edit["description"] = json!("Revised note");
    let mut invalid = edit.clone();
    invalid["hash"] = asset["hash"].clone();
    assert!(store.call("saveScriptAsset", invalid).is_err());
    let mut invalid = edit.clone();
    invalid["name"] = json!(" ");
    assert!(store.call("saveScriptAsset", invalid).is_err());
    let saved = store.call("saveScriptAsset", edit.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    drop(store);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(store.call("saveScriptAsset", edit.clone()).unwrap(), saved);
    let mut competing = edit.clone();
    competing["name"] = json!("Third.wav");
    assert!(matches!(
        store.call("saveScriptAsset", competing.clone()),
        Err(Error::Conflict)
    ));
    competing.as_object_mut().unwrap().remove("requestId");
    assert!(matches!(
        store.call("saveScriptAsset", competing),
        Err(Error::Conflict)
    ));
    let updated = export(&store);
    assert_eq!(updated[1..], before[1..]);
    let mut expected = asset.clone();
    expected["name"] = edit["name"].clone();
    expected["description"] = edit["description"].clone();
    assert_eq!(updated[0]["project"]["assets"], json!([expected, alias]));
    let hits = store
        .call(
            "scriptAssets",
            json!({"id":"harbor","revision":2,"query":"Revised note"}),
        )
        .unwrap();
    assert_eq!(hits["matches"], 1);
    assert_eq!(hits["rows"][0]["usage"], 1);
    let mut same = edit.clone();
    same.as_object_mut().unwrap().remove("requestId");
    same["revision"] = json!(2);
    assert_eq!(store.call("saveScriptAsset", same).unwrap()["revision"], 2);
    store
        .call(
            "restoreScriptRevision",
            json!({"id":"harbor","revision":2,"fromRevision":1}),
        )
        .unwrap();
    assert!(matches!(
        store.call("saveScriptAsset", edit),
        Err(Error::Conflict)
    ));
    assert_eq!(
        store.call("scriptAsset", read(3)).unwrap()["description"],
        original
    );
    assert_eq!(
        export(&store)[0]["project"]["assets"],
        before[0]["project"]["assets"]
    );
}

#[test]
fn paged_links_check_every_reservation_before_publishing_a_mixed_selection() {
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let accounts = [
        ("Admin", Role::Admin),
        ("Writer", Role::Editor),
        ("Reader", Role::Reviewer),
        ("Outside", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut run =
        |i, action: &str, payload| store.managed_call(&accounts[i], &accounts, action, payload);
    let mut photo=run(0,"putAsset",json!({"mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="})).unwrap();
    photo["name"] = json!("Map.png");
    photo["id"] = json!("map");
    photo["description"] = json!("");
    let mut project = regular_story();
    project["assets"] = json!([photo]);
    run(0, "createPagedScript", json!({"project":project})).unwrap();
    let access = run(0, "projectAccess", json!({"id":"harbor"})).unwrap();
    run(
        0,
        "updateProjectAccess",
        json!({"id":"harbor","owner":"Admin","version":access["version"],"members":[
        {"username":"Reader","access":"reviewer"},{"username":"Writer","access":"editor"}]}),
    )
    .unwrap();
    run(
        1,
        "updateSceneReservation",
        json!({"id":"harbor","sceneId":"inn","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    let preview = json!({"id":"harbor","revision":1,"assetId":"map","replace":false});
    let change = json!({"id":"harbor","revision":1,"assetId":"map","expected":3,
        "requestId":"ed3b13ff-aa02-46cc-9a7f-d28f2991c5fb",
        "selection":{"groups":[{"checked":true,"filter":{}}]}});
    for who in [2, 3] {
        assert!(matches!(
            run(who, "scriptLinkPage", preview.clone()),
            Err(Error::Forbidden)
        ));
        for action in ["saveScriptLinks", "addScriptAssets", "removeScriptAsset"] {
            assert!(matches!(
                run(who, action, change.clone()),
                Err(Error::Forbidden)
            ));
        }
    }
    assert_eq!(
        run(0, "saveScriptLinks", change.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    let untouched = run(0, "scriptLinkPage", preview).unwrap();
    assert_eq!(untouched["total"], 3);
    let saved = run(1, "saveScriptLinks", change.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(run(1, "saveScriptLinks", change.clone()).unwrap(), saved);
    assert!(matches!(
        run(0, "saveScriptLinks", change),
        Err(Error::Conflict)
    ));
    let linked = run(
        1,
        "scriptAssets",
        json!({"id":"harbor","revision":2,"assetId":"map"}),
    )
    .unwrap();
    assert_eq!(linked["matches"], 3);
    let undo = json!({"id":"harbor","revision":2,"fromRevision":1});
    assert_eq!(
        run(0, "restoreScriptRevision", undo.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    assert_eq!(
        run(1, "restoreScriptRevision", undo).unwrap()["revision"],
        3
    );
    let linked = run(
        0,
        "scriptAssets",
        json!({"id":"harbor","revision":3,"assetId":"map"}),
    )
    .unwrap();
    assert_eq!(linked["matches"], 0);
}

#[test]
fn writing_position_tracks_a_moved_paragraph_across_pages_and_falls_back_after_removal() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows = story();
    let last = rows.pop().unwrap();
    for n in 0..87 {
        rows.push(
            json!({"id":format!("s{n}"),"title":"Extra","status":"draft",
            "heading":"","notes":"","synopsis":"","blocks":[],"choices":[]}),
        );
    }
    rows.push(last);
    rows[0]["sceneCount"] = json!(rows.len() - 1);
    store.import_paged(stream(&rows)).unwrap();
    for revision in [1, 2] {
        let find = |scene: &str, block: &str| {
            json!({"id":"harbor","revision":revision,
            "locate":scene,"locateBlock":block})
        };
        let same = store.call("scriptPage", find("pier", "one")).unwrap();
        assert_eq!(same["located"], "pier");
        for old in ["pier", "gone", "inn"] {
            let page = store.call("scriptPage", find(old, "two")).unwrap();
            assert_eq!(page["located"], "inn");
            assert_eq!(page["offset"], 80);
            assert_eq!(page["rows"][8]["id"], "inn");
            assert_eq!(page["revision"], revision);
            assert!(!page.to_string().contains("A storm begins."));
        }
        // Choice IDs cannot be substituted for a paragraph.
        for missing in ["deleted", "c"] {
            let page = store.call("scriptPage", find("inn", missing)).unwrap();
            assert_eq!(page["located"], "inn");
            assert!(matches!(
                store.call("scriptPage", find("gone", missing)),
                Err(Error::NotFound)
            ));
        }
        let mut stale = find("pier", "two");
        stale["revision"] = json!(revision + 1);
        assert!(matches!(
            store.call("scriptPage", stale),
            Err(Error::Conflict)
        ));
        for bad in [
            find("pier", " "),
            json!({"id":"harbor","locateBlock":"one"}),
            json!({"id":"harbor","locate":"inn","locateBlock":"one","query":"inn"}),
        ] {
            assert!(matches!(
                store.call("scriptPage", bad),
                Err(Error::Invalid(_))
            ));
        }
        if revision == 1 {
            store
                .call("compactScript", json!({"id":"harbor","revision":1}))
                .unwrap();
        }
    }
}

#[test]
fn deleted_paragraphs_restore_production_data_from_the_same_scene_only() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("writing.db");
    let mut store = Store::open(&path).unwrap();
    let mut rows = story();
    rows[1]["blocks"][0]["timing"] = json!({"durationMs":1800});
    rows[1]["blocks"][0]["cueExtension"] = json!("(V.O.)");
    rows[1]["blocks"][0]["meta"]["status"] = json!("final");
    store.import_paged(stream(&rows)).unwrap();
    let cut = |revision| {
        let mut edit = draft();
        edit["revision"] = json!(revision);
        edit["blocks"] = json!([]);
        edit["removed"] = json!(["one"]);
        edit
    };
    store.call("saveScriptScene", cut(1)).unwrap();
    drop(store);
    let mut store = Store::open(&path).unwrap();
    let mut redo = draft();
    redo["revision"] = json!(2);
    redo["blocks"][0]["insert"] = json!(true);
    redo["blocks"][0]["restore"] = json!({"revision":1,"position":0});
    for (field, value) in [
        ("insert", json!(false)),
        ("restore", json!({"revision":1,"position":1})),
        ("restore", json!({"revision":1,"position":999999})),
        ("restore", json!({"revision":2,"position":0})),
        ("restore", json!({"revision":0,"position":0})),
        (
            "restore",
            json!({"revision":1,"position":0,"project":"elsewhere"}),
        ),
        ("id", json!("two")),
        ("id", json!("unknown")),
        ("kind", json!("action")),
        ("timing", json!({"durationMs":100})),
        ("meta", json!({"voice":"recorded"})),
    ] {
        let mut bad = redo.clone();
        bad["blocks"][0][field] = value;
        assert!(
            matches!(store.call("saveScriptScene", bad), Err(Error::Invalid(_))),
            "{field}"
        );
    }
    assert_eq!(store.call("list", json!({})).unwrap()[0]["revision"], 2);
    let saved = store.call("saveScriptScene", redo.clone()).unwrap();
    assert_eq!(saved["scene"]["blocks"], rows[1]["blocks"]);
    assert_eq!(export(&store)[2], rows[2]);
    redo["revision"] = json!(3);
    assert!(store.call("saveScriptScene", redo.clone()).is_err());
    store.call("saveScriptScene", cut(3)).unwrap();
    redo["revision"] = json!(4);
    redo["blocks"][0]["text"] = json!("Wait there.");
    let changed = store.call("saveScriptScene", redo).unwrap();
    let restored = &changed["scene"]["blocks"][0];
    assert_eq!(restored["meta"]["status"], "review");
    assert_eq!(restored["meta"]["voice"], "pickup");
    assert_eq!(restored["meta"]["translations"]["it"]["status"], "review");
    assert_eq!(restored["timing"], rows[1]["blocks"][0]["timing"]);
    assert_eq!(restored["cueExtension"], "(V.O.)");
}

#[test]
fn paged_undo_can_source_a_deleted_cue_from_the_full_editor() {
    let mut store = Store::open(":memory:").unwrap();
    let mut first = store
        .call("save", json!({"project":regular_story()}))
        .unwrap();
    let original = first["scenes"][0]["blocks"].take();
    first["scenes"][0]["blocks"] = json!([]);
    store.call("save", json!({"project":first})).unwrap();
    store
        .call("expandScript", json!({"id":"harbor","revision":2}))
        .unwrap();
    let mut undo = draft();
    undo["revision"] = json!(3);
    undo["blocks"][0]["insert"] = json!(true);
    undo["blocks"][0]["restore"] = json!({"revision":1,"position":0});
    let mut wrong = undo.clone();
    wrong["blocks"][0]["restore"]["position"] = json!(1);
    assert!(matches!(
        store.call("saveScriptScene", wrong),
        Err(Error::Invalid(_))
    ));
    let saved = store.call("saveScriptScene", undo).unwrap();
    assert_eq!(saved["scene"]["blocks"], original);
    assert_eq!(saved["revision"], 4);
}

fn paired_draft() -> Value {
    let mut scene = draft();
    scene["reconcile"] = json!(true);
    scene["attempt"] = scene_attempt(1);
    scene["blocks"][0]["text"] = json!("Board now.");
    scene["companion"] = json!({
        "id":"harbor","revision":1,"position":224,"sceneId":"extra-224",
        "reconcile":true,"attempt":{"editor":"8d11cbd8-7050-4b19-a9a8-7488218e34ea","number":1},
        "title":"The final crossing","heading":"INT. BOAT","synopsis":"","notes":"Click.",
        "blocks":[{"id":"action-224","kind":"action","speaker":"","text":"The engine stops."}],
        "removed":[]
    });
    scene
}

#[test]
fn choice_target_windows_return_only_the_visible_routes_at_the_requested_revision() {
    let mut db = Store::open(":memory:").unwrap();
    let mut rows = long_script(225);
    rows[1]["choices"] = json!((0..33).map(|i|json!({
        "id":format!("route-{i}"), "label":format!("Secret text {i}"), "condition":"", "effect":"",
        "target":if i % 2 == 0 { "extra-224" } else { "inn" }
    })).collect::<Vec<_>>());
    db.import_paged(stream(&rows)).unwrap();
    let query = json!({"id":"harbor","revision":1,"sceneId":"pier","position":0,"targetOffset":16});
    let result = db.call("scriptChoiceContext", query.clone()).unwrap();
    let targets = result["targets"].as_array().unwrap();
    assert_eq!(targets.len(), 16);
    assert_eq!(
        targets[0],
        json!({"id":"extra-224","title":"The inn","position":224})
    );
    assert_eq!(
        targets[1],
        json!({"id":"inn","title":"The inn","position":1})
    );
    assert_eq!(result.as_object().unwrap().len(), 1);
    let mut last = query.clone();
    last["targetOffset"] = json!(32);
    let end = db.call("scriptChoiceContext", last).unwrap();
    assert_eq!(end["targets"], json!([targets[0]]));
    for (field, value) in [("targetOffset", json!(33)), ("choiceId", json!("route-1"))] {
        let mut bad = query.clone();
        bad[field] = value;
        assert!(db.call("scriptChoiceContext", bad).is_err());
    }
    db.call("saveParagraph", edit()).unwrap();
    assert!(matches!(
        db.call("scriptChoiceContext", query),
        Err(Error::Conflict)
    ));
}

#[test]
fn paired_choice_labels_change_only_wording_and_reopen_its_approved_translations() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("choice-wording");
    let mut db = Store::open(&path).unwrap();
    let mut rows = long_script(225);
    rows[1]["choices"][0]["once"] = json!(true);
    let mut another = rows[1]["choices"][0].clone();
    another["id"] = json!("c2");
    rows[1]["choices"].as_array_mut().unwrap().push(another);
    rows[225]["choices"] = json!([{"id":"back","target":"pier","label":"Return",
        "condition":"","effect":"","translations":{"de":{"text":"Zurück","status":"review"}}}]);
    db.import_paged(stream(&rows)).unwrap();
    let mut sent = paired_draft();
    sent["choiceLabels"] = json!([{"id":"c","label":"🌊 Salire a bordo"}]);
    sent["companion"]["choiceLabels"] = json!([{"id":"back","label":""}]);
    for bad in [
        json!([{"id":"c","label":"Wrong scene"}]),
        json!([{"id":"back","label":"One"},{"id":"back","label":"Two"}]),
        json!([{"id":"back","target":"inn","label":"Redirect"}]),
        json!([{"id":"back","translations":{},"label":"Erase"}]),
        json!([{"id":"back","label":"Bypass","condition":""}]),
    ] {
        let mut invalid = sent.clone();
        invalid["companion"]["choiceLabels"] = bad;
        assert!(db.call("saveScriptScene", invalid).is_err());
        assert_eq!(export(&db), rows);
    }
    let receipt = db.call("saveScriptScene", sent).unwrap();
    assert_eq!(receipt["revision"], 2);
    assert_eq!(receipt["companion"]["revision"], 2);
    drop(db);
    let mut db = Store::open(&path).unwrap();
    let saved = export(&db);
    rows[1]["choices"][0]["label"] = json!("🌊 Salire a bordo");
    rows[1]["choices"][0]["translations"]["it"]["status"] = json!("review");
    rows[225]["choices"][0]["label"] = json!("");
    for index in [1, 225] {
        assert_eq!(saved[index]["choices"], rows[index]["choices"]);
    }
    let replay = db.call("checkScriptSceneSave", check_attempt(1)).unwrap();
    assert_eq!(replay["receipt"]["scene"]["choices"], rows[1]["choices"]);
    assert_eq!(
        replay["receipt"]["scene"]["blocks"][0]["text"],
        "Board now."
    );
    let mut conflict = draft();
    conflict["reconcile"] = json!(true);
    conflict["choiceLabels"] = json!([{"id":"c","label":"Stale"}]);
    assert!(matches!(
        db.call("saveScriptScene", conflict),
        Err(Error::Conflict)
    ));
    assert_eq!(export(&db), saved);
}

#[test]
fn paired_scene_edits_publish_one_revision_and_two_receipts_across_pages() {
    let dir = tempdir().unwrap();
    let path = dir.path().join("scene-pair");
    let mut db = Store::open(&path).unwrap();
    db.import_paged(stream(&long_script(225))).unwrap();
    let sent = paired_draft();
    let other = json!({"id":"harbor","revision":1,"position":224,"sceneId":"extra-224",
        "attempt":sent["companion"]["attempt"]});
    db.call(
        "saveParagraph",
        json!({"id":"harbor","revision":1,"position":1,
        "sceneId":"inn","lineId":"two","text":"Earlier storm."}),
    )
    .unwrap();
    let mut receipt = db.call("saveScriptScene", sent.clone()).unwrap();
    let companion = receipt
        .as_object_mut()
        .unwrap()
        .remove("companion")
        .unwrap();
    for row in [&receipt, &companion] {
        assert_eq!(row["revision"], 3);
        assert_eq!(row["reconciledFrom"], 1);
    }
    assert_eq!(receipt["scene"]["blocks"][0]["meta"]["voice"], "pickup");
    assert_eq!(
        receipt["scene"]["blocks"][0]["meta"]["translations"]["it"]["status"],
        "review"
    );
    assert_eq!(companion["scene"]["title"], "The final crossing");
    assert_eq!(
        db.call(
            "referenceRead",
            json!({"id":"harbor","revision":3,"kind":"block","targetId":"action-224"})
        )
        .unwrap()["context"]["scenePosition"],
        224
    );
    assert!(db.call("saveScriptScene", sent).is_err());
    let mut later = edit();
    later["revision"] = json!(3);
    db.call("saveParagraph", later).unwrap();
    drop(db);
    let mut db = Store::open(&path).unwrap();
    for (check, expected) in [(check_attempt(1), receipt), (other, companion)] {
        assert_eq!(
            db.call("checkScriptSceneSave", check).unwrap(),
            json!({"saved":true,"receipt":expected})
        );
    }
    let rows = export(&db);
    assert_eq!(rows[2]["blocks"][0]["text"], "Earlier storm.");
    assert_eq!(rows[225]["blocks"][0]["text"], "The engine stops.");
}

#[test]
fn paired_edits_reject_broken_binding_transfers_and_cancelled_attempts_without_partial_writes() {
    let mut db = Store::open(":memory:").unwrap();
    let rows = long_script(225);
    db.import_paged(stream(&rows)).unwrap();
    for (field, bad) in [
        ("id", json!("different")),
        ("sceneId", json!("pier")),
        ("revision", json!(2)),
        ("position", json!(23)),
        ("attempt", scene_attempt(1)),
        ("attempt", scene_attempt(2)),
        ("reconcile", json!(false)),
        ("blocks", json!([])),
    ] {
        let mut sent = paired_draft();
        sent["companion"][field] = bad;
        assert!(db.call("saveScriptScene", sent).is_err(), "{field}");
        assert_eq!(db.call("list", json!({})).unwrap()[0]["revision"], 1);
    }
    let mut moved = paired_draft();
    moved["removed"] = json!(["one"]);
    moved["blocks"] = json!([]);
    moved["companion"]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(json!({"insert":true,"id":"one","kind":"action","speaker":"","text":"Moved"}));
    assert!(db.call("saveScriptScene", moved).is_err());
    let sent = paired_draft();
    let cancel = json!({"id":"harbor","revision":1,"position":224,"sceneId":"extra-224","attempt":sent["companion"]["attempt"]});
    assert_eq!(
        db.call("checkScriptSceneSave", cancel).unwrap()["saved"],
        false
    );
    assert!(matches!(
        db.call("saveScriptScene", sent),
        Err(Error::Conflict)
    ));
    assert_eq!(
        db.call("checkScriptSceneSave", check_attempt(1)).unwrap()["saved"],
        false
    );
    assert_eq!(export(&db), rows);
}

#[test]
fn conflict_in_the_companion_preserves_both_originals_and_the_peers_change() {
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(stream(&long_script(225))).unwrap();
    db.call(
        "saveParagraph",
        json!({"id":"harbor","revision":1,"position":224,
        "sceneId":"extra-224","lineId":"action-224","text":"After the storm."}),
    )
    .unwrap();
    assert!(matches!(
        db.call("saveScriptScene", paired_draft()),
        Err(Error::Conflict)
    ));
    let rows = export(&db);
    assert_eq!(rows[1], story()[1]);
    assert_eq!(rows[225]["blocks"][0]["text"], "After the storm.");
    assert_eq!(db.call("list", json!({})).unwrap()[0]["revision"], 2);
}

#[test]
fn hosted_transfer_matches_native_bytes_and_imports_in_an_empty_workspace() {
    let rows = long_script(519);
    for paged in [false, true] {
        let mut db = Store::open(":memory:").unwrap();
        if paged {
            db.import_paged(stream(&rows)).unwrap();
        } else {
            let mut project = rows[0]["project"].clone();
            project["scenes"] = json!(rows[1..]);
            db.call("save", json!({"project":project})).unwrap();
        }
        let mut native = Vec::new();
        db.export_paged("harbor", Some(1), &mut native).unwrap();
        let mut output = String::new();
        for (offset, next) in [(0, 256), (256, 512), (512, 519)] {
            let req = json!({"id":"harbor","revision":1,"offset":offset});
            let page = db
                .workspace_call(None, "scriptTransfer", req.clone())
                .unwrap();
            assert_eq!(page["next"], next);
            assert_eq!(page["count"], 519);
            assert_eq!(
                page,
                db.workspace_call(None, "scriptTransfer", req).unwrap()
            );
            output.push_str(page["text"].as_str().unwrap());
        }
        assert_eq!(native, output.as_bytes());
        let mut imported = Store::open(":memory:").unwrap();
        imported.import_paged(Cursor::new(output)).unwrap();
        assert_eq!(export(&imported), export(&db));
        assert!(
            db.workspace_call(
                None,
                "scriptTransfer",
                json!({"id":"harbor","revision":1,"offset":519})
            )
            .is_err()
        );
    }
}

#[test]
fn hosted_transfer_checks_membership_and_current_revision_for_each_page() {
    let mut db = Store::open(":memory:").unwrap();
    db.import_paged(stream(&long_script(260))).unwrap();
    let users = [
        ("ada", Role::Admin),
        ("lee", Role::Editor),
        ("kim", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let first = json!({"id":"harbor","revision":1});
    let last = json!({"id":"harbor","revision":1,"offset":256});
    assert!(matches!(
        db.workspace_call(Some(&users[2]), "scriptTransfer", first.clone()),
        Err(Error::Forbidden)
    ));
    db.enable_project_access().unwrap();
    let mut run = |who: usize, action: &str, payload: Value| {
        db.managed_call(&users[who], &users, action, payload)
    };
    assert!(matches!(
        run(1, "scriptTransfer", first.clone()),
        Err(Error::Forbidden)
    ));
    let share = |version: Value, access: &str| {
        json!({"id":"harbor","owner":"ada","version":version,
        "members":[{"username":"lee","access":access},{"username":"kim","access":"reviewer"}]})
    };
    let version = run(0, "projectAccess", json!({"id":"harbor"})).unwrap()["version"].take();
    run(0, "updateProjectAccess", share(version, "editor")).unwrap();
    assert_eq!(
        run(1, "scriptTransfer", first.clone()).unwrap()["next"],
        256
    );
    assert!(matches!(
        run(2, "scriptTransfer", last.clone()),
        Err(Error::Forbidden)
    ));
    let version = run(0, "projectAccess", json!({"id":"harbor"})).unwrap()["version"].take();
    run(0, "updateProjectAccess", share(version, "reviewer")).unwrap();
    assert!(matches!(
        run(1, "scriptTransfer", last.clone()),
        Err(Error::Forbidden)
    ));
    run(0, "saveParagraph", edit()).unwrap();
    assert!(matches!(
        run(0, "scriptTransfer", last),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        run(0, "scriptTransfer", first),
        Err(Error::Conflict)
    ));
}

mod hosted_import {
    use super::*;
    use plotema_core::PagedImport;
    use std::{
        fs::File,
        io::{Seek, Write},
    };

    fn file(rows: &[Value]) -> File {
        let mut file = tempfile::tempfile().unwrap();
        file.write_all(stream(rows).get_ref()).unwrap();
        file
    }

    fn users() -> [Account; 3] {
        [
            ("ada", Role::Admin),
            ("lee", Role::Editor),
            ("kim", Role::Reviewer),
        ]
        .map(|(name, role)| Account {
            username: name.into(),
            display_name: name.into(),
            role,
        })
    }

    #[test]
    fn a_hidden_id_never_selects_the_source_and_the_copy_is_private() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("workspace.db");
        let mut db = Store::open(&path).unwrap();
        db.import_paged(stream(&story())).unwrap();
        db.call("saveParagraph", edit()).unwrap();
        db.enable_project_access().unwrap();
        let users = users();
        let author = Some(&users[1]);
        let accounts = Some(users.as_slice());
        let mut rows = long_script(260);
        rows[0]["project"]["title"] = json!("Zoë’s Ferry");
        let mut upload = PagedImport::read(file(&rows)).unwrap();
        let preview = db.preview_paged_import(author, accounts, &upload).unwrap();
        let id = preview["id"].as_str().unwrap();
        assert_ne!(id, "harbor");
        assert_eq!(
            preview,
            json!({
                "id":id,"title":"Zoë’s Ferry","scenes":260,"lines":260,"choices":1,"assets":0
            })
        );
        // A second connection sees the new project only once the session guard
        // can be released. Dropping the guard before commit would race logout.
        struct Session<'a> {
            peer: Store,
            users: &'a [Account],
            id: &'a str,
        }
        impl Drop for Session<'_> {
            fn drop(&mut self) {
                let list = self
                    .peer
                    .managed_call(&self.users[1], self.users, "list", json!({}))
                    .unwrap();
                assert_eq!(list[0]["id"], self.id);
            }
        }
        let mut peer = Store::open(&path).unwrap();
        let saved = db
            .apply_paged_import(author, accounts, &mut upload, || {
                assert_eq!(
                    peer.managed_call(&users[1], &users, "list", json!({}))
                        .unwrap(),
                    json!([])
                );
                Some(Session {
                    peer,
                    users: &users,
                    id,
                })
            })
            .unwrap();
        assert_eq!(saved, json!({"id":id}));
        assert!(matches!(
            db.apply_paged_import(author, accounts, &mut upload, || Some(())),
            Err(Error::Conflict)
        ));
        drop(db);
        let mut db = Store::open(&path).unwrap();
        let mut call = |who: usize, cmd: &str, data: Value| {
            db.managed_call(&users[who], &users, cmd, data).unwrap()
        };
        let acl = call(1, "projectAccess", saved.clone());
        assert_eq!(acl["owner"], "lee");
        assert_eq!(acl["members"], json!([]));
        assert_eq!(call(2, "list", json!({})), json!([]));
        let history = call(1, "history", saved);
        assert_eq!(history.as_array().unwrap().len(), 1);
        assert_eq!(history[0]["author"]["username"], "lee");
        assert_eq!(call(0, "history", json!({"id":"harbor"}))[0]["revision"], 2);
        rows[0]["project"]["id"] = json!(id);
        let mut actual = Vec::new();
        for offset in [0, 256] {
            let page = call(
                1,
                "scriptTransfer",
                json!({"id":id,"revision":1,"offset":offset}),
            );
            actual.extend(
                page["text"]
                    .as_str()
                    .unwrap()
                    .lines()
                    .map(|line| serde_json::from_str::<Value>(line).unwrap()),
            );
        }
        assert_eq!(actual, rows);
    }

    #[test]
    fn checks_the_last_record_and_binds_the_original_bytes_before_commit() {
        let mut rows = story();
        rows[2]["blocks"][0]["id"] = json!("one");
        assert!(matches!(
            PagedImport::read(file(&rows)),
            Err(Error::Invalid(_))
        ));
        let mut extra = file(&story());
        extra.write_all(b"\n{}").unwrap();
        assert!(matches!(PagedImport::read(extra), Err(Error::Invalid(_))));

        let mut db = Store::open(":memory:").unwrap();
        let mut original = file(&story());
        let mut upload = PagedImport::read(original.try_clone().unwrap()).unwrap();
        let preview = db.preview_paged_import(None, None, &upload).unwrap();
        let mut changed = story();
        changed[2]["blocks"][0]["text"] = json!("A storm begins!");
        original.rewind().unwrap();
        original.write_all(stream(&changed).get_ref()).unwrap();
        assert!(matches!(
            db.apply_paged_import(None, None, &mut upload, || Some(())),
            Err(Error::Conflict)
        ));
        original.rewind().unwrap();
        original.write_all(stream(&story()).get_ref()).unwrap();
        assert!(matches!(
            db.apply_paged_import(None, None, &mut upload, || None::<()>),
            Err(Error::Forbidden)
        ));
        assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
        let saved = db
            .apply_paged_import(None, None, &mut upload, || Some(()))
            .unwrap();
        assert_eq!(saved["id"], preview["id"]);
        assert_eq!(
            db.call("history", saved).unwrap()[0]["author"]["kind"],
            "shared"
        );
    }

    #[test]
    fn mode_and_account_must_still_match_at_apply() {
        let mut db = Store::open(":memory:").unwrap();
        let mut upload = PagedImport::read(file(&story())).unwrap();
        let mut users = users();
        let editor = users[1].clone();
        db.preview_paged_import(Some(&editor), None, &upload)
            .unwrap();
        let mut denied = |db: &mut Store, user: Option<&Account>, directory: Option<&[Account]>| {
            assert!(matches!(
                db.preview_paged_import(user, directory, &upload),
                Err(Error::Forbidden)
            ));
            assert!(matches!(
                db.apply_paged_import(user, directory, &mut upload, || Some(())),
                Err(Error::Forbidden)
            ));
        };
        denied(&mut db, Some(&users[2]), None);
        denied(&mut db, Some(&editor), Some(&users));
        db.enable_project_access().unwrap();
        denied(&mut db, None, None);
        denied(&mut db, Some(&editor), None);
        denied(&mut db, None, Some(&users));
        users[1].role = Role::Reviewer;
        denied(&mut db, Some(&editor), Some(&users));
        denied(&mut db, Some(&users[1]), Some(&users));
        assert_eq!(
            db.managed_call(&users[0], &users, "list", json!({}))
                .unwrap(),
            json!([])
        );
        let mut own = PagedImport::read(file(&story())).unwrap();
        db.preview_paged_import(Some(&users[0]), Some(&users), &own)
            .unwrap();
        db.apply_paged_import(Some(&users[0]), Some(&users), &mut own, || Some(()))
            .unwrap();
    }

    fn bundle() -> Vec<Value> {
        let mut source = Store::open(":memory:").unwrap();
        let data = json!({"mime":"text/plain","base64":"V2FpdA=="});
        let mut asset = source.call("putAsset", data.clone()).unwrap();
        asset["id"] = json!("plan");
        asset["name"] = json!("plan.txt");
        asset["description"] = json!("");
        let mut alternate = asset.clone();
        alternate["id"] = json!("translation");
        alternate["name"] = json!("Translation · Zoë");
        let mut rows = story();
        rows[0]["format"] = json!("plotema-script-media/1");
        rows[0]["project"]["assets"] = json!([asset, alternate]);
        let mut record = data;
        record["hash"] = asset["hash"].clone();
        rows.insert(1, record);
        rows
    }

    #[test]
    fn supplied_files_and_grants_appear_only_with_the_confirmed_copy() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("workspace.db");
        let mut db = Store::open(&path).unwrap();
        db.enable_project_access().unwrap();
        let users = users();
        let author = Some(&users[1]);
        let accounts = Some(users.as_slice());
        let rows = bundle();
        let mut import = PagedImport::read(file(&rows)).unwrap();
        let preview = db.preview_paged_import(author, accounts, &import).unwrap();
        assert_eq!(preview["assets"], 2);
        assert_eq!(preview["media"], json!({"files":1,"bytes":4}));
        let conn = Connection::open(&path).unwrap();
        let count = |table: &str| {
            conn.query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| {
                r.get::<_, i64>(0)
            })
            .unwrap()
        };
        let empty = || {
            for table in [
                "media",
                "projects",
                "revisions",
                "media_uploads",
                "project_media",
            ] {
                assert_eq!(count(table), 0, "{table}");
            }
        };
        empty();
        assert!(matches!(
            db.apply_paged_import(author, accounts, &mut import, || None::<()>),
            Err(Error::Forbidden)
        ));
        empty();
        assert!(matches!(
            db.apply_paged_import(Some(&users[2]), accounts, &mut import, || Some(())),
            Err(Error::Forbidden)
        ));
        empty();
        let result = db
            .apply_paged_import(author, accounts, &mut import, || Some(()))
            .unwrap();
        assert_eq!(result["id"], preview["id"]);
        for table in [
            "media",
            "projects",
            "revisions",
            "media_uploads",
            "project_media",
        ] {
            assert_eq!(count(table), 1, "{table}");
        }
        drop(db);
        let mut db = Store::open(&path).unwrap();
        let key = json!({"hash":rows[1]["hash"]});
        let fetched = db
            .managed_call(&users[1], &users, "getAsset", key.clone())
            .unwrap();
        assert_eq!(fetched["base64"], rows[1]["base64"]);
        assert!(db.managed_call(&users[2], &users, "getAsset", key).is_err());
    }

    #[test]
    fn a_bad_file_or_last_scene_never_leaves_media_behind() {
        let tmp = tempdir().unwrap();
        let path = tmp.path().join("workspace.db");
        let mut db = Store::open(&path).unwrap();
        let conn = Connection::open(&path).unwrap();
        let empty = || {
            assert_eq!(
                conn.query_row("SELECT COUNT(*) FROM media", [], |r| r.get::<_, i64>(0))
                    .unwrap(),
                0
            );
        };
        let rows = bundle();
        for change in 0..9 {
            let mut bad = rows.clone();
            match change {
                0 => bad[1]["base64"] = json!("V2FpdQ=="),
                1 => bad[1]["hash"] = json!("a".repeat(64)),
                2 => bad[1]["mime"] = json!("image/png"),
                3 => bad[0]["project"]["assets"][1]["bytes"] = json!(5),
                4 => {
                    bad.remove(1);
                }
                5 => bad.insert(2, rows[1].clone()),
                6 => bad.last_mut().unwrap()["id"] = bad[2]["id"].clone(),
                7 => bad[1]["base64"] = json!("bad!data"),
                _ => bad[1]["private"] = json!("unlisted"),
            }
            assert!(PagedImport::read(file(&bad)).is_err(), "preview {change}");
            assert!(db.import_paged(stream(&bad)).is_err(), "import {change}");
            empty();
        }
        // An existing row with the same hash and length is not enough.
        conn.execute(
            "INSERT INTO media(hash,mime,data) VALUES (?1,'text/plain',?2)",
            rusqlite::params![rows[1]["hash"].as_str().unwrap(), b"oops"],
        )
        .unwrap();
        assert!(matches!(
            db.import_paged(stream(&rows)),
            Err(Error::CorruptMedia)
        ));
        assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
    }

    #[test]
    fn rechecks_live_media_grants_and_records_only_committed_links() {
        let mut db = Store::open(":memory:").unwrap();
        db.enable_project_access().unwrap();
        let users = users();
        let author = Some(&users[1]);
        let accounts = Some(users.as_slice());
        let data = json!({"mime":"text/plain","base64":"V2FpdA=="});
        let mut asset = db
            .managed_call(&users[0], &users, "putAsset", data.clone())
            .unwrap();
        let key = json!({"hash":asset["hash"]});
        asset["id"] = json!("plan");
        asset["name"] = json!("plan.txt");
        asset["description"] = json!("");
        let mut rows = story();
        rows[0]["project"]["assets"] = json!([asset]);
        let mut project = rows[0]["project"].clone();
        project["scenes"] = json!(rows[1..]);
        db.managed_call(&users[0], &users, "save", json!({"project":project}))
            .unwrap();
        let mut upload = PagedImport::read(file(&rows)).unwrap();
        rows[0]["project"]["assets"][0]["hash"] = json!("0".repeat(64));
        let mut missing = PagedImport::read(file(&rows)).unwrap();
        for candidate in [&mut missing, &mut upload] {
            assert!(matches!(
                db.preview_paged_import(author, accounts, candidate),
                Err(Error::MissingAsset)
            ));
            assert!(matches!(
                db.apply_paged_import(author, accounts, candidate, || Some(())),
                Err(Error::MissingAsset)
            ));
        }
        let share = |db: &mut Store, version: i64, members: Value| {
            db.managed_call(
                &users[0],
                &users,
                "updateProjectAccess",
                json!({"id":"harbor","owner":"ada","version":version,"members":members}),
            )
            .unwrap();
        };
        let grant = json!([{"username":"lee","access":"editor"}]);
        share(&mut db, 1, grant.clone());
        assert_eq!(
            db.preview_paged_import(author, accounts, &upload).unwrap()["assets"],
            1
        );
        share(&mut db, 2, json!([]));
        assert!(matches!(
            db.apply_paged_import(author, accounts, &mut upload, || Some(())),
            Err(Error::MissingAsset)
        ));
        assert_eq!(
            db.managed_call(&users[1], &users, "list", json!({}))
                .unwrap(),
            json!([])
        );
        share(&mut db, 3, grant);
        db.apply_paged_import(author, accounts, &mut upload, || Some(()))
            .unwrap();
        share(&mut db, 4, json!([]));
        assert_eq!(
            db.managed_call(&users[1], &users, "getAsset", key).unwrap(),
            data
        );
    }
}
