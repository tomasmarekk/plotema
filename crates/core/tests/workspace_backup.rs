use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{
    Account, Role, Store,
    backup::{Report, create, create_local, restore, verify},
};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::Path,
    sync::Barrier,
    thread,
    time::{Duration, Instant},
};
use tempfile::tempdir;
use uuid::Uuid;

fn project(id: &str) -> Value {
    json!({
        "id":id,"revision":0,"updatedAt":0,"title":"Night crossing",
        "characters":[{"id":"c","name":"Dev","description":"","color":"#012345"}],
        "scenes":[{"id":"s","title":"The pier","heading":"","synopsis":"","notes":"",
            "status":"draft","choices":[],"blocks":[
                {"id":"line","kind":"dialogue","text":"Can you hear me?","speaker":"c"}
            ]}]
    })
}

fn save(store: &mut Store, project: &Value) -> Value {
    store.call("save", json!({"project":project})).unwrap()
}

fn check_private(directory: &Path) {
    for entry in fs::read_dir(directory).unwrap() {
        assert!(
            !entry
                .unwrap()
                .file_name()
                .to_string_lossy()
                .starts_with(".plotema-backup-")
        );
    }
}

fn check_permissions(path: &Path) {
    assert!(path.is_file());
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
    }
}

#[test]
fn committed_wal_includes_revisions_archives_reviews_recording_audio_and_media() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("live.sqlite3");
    let archive = dir.path().join("live.plotema-backup");
    let destination = dir.path().join("restored.sqlite3");
    let mut store = Store::open(&db).unwrap();
    let mut bytes = vec![0xff, 0xd8, 0xff];
    bytes.resize(1_200_000, 42); // More than one SQLite backup step and several copy buffers.
    let upload = json!({"mime":"image/jpeg","base64":STANDARD.encode(bytes)});
    let mut asset = store.call("putAsset", upload.clone()).unwrap();
    asset["id"] = json!("cover");
    asset["name"] = json!("Pier");
    asset["description"] = json!("");
    let mut story = project("active");
    story["assets"] = json!([asset]);
    let first = save(&mut store, &story);
    let mut next = first.clone();
    next["title"] = json!("Storm warning");
    let second = save(&mut store, &next);
    save(&mut store, &project("shelved"));
    store
        .call("archive", json!({"id":"shelved","revision":1}))
        .unwrap();
    store.call("reviewCreate", json!({
        "id":"active","author":"Editor","priority":"normal","requestId":Uuid::new_v4().to_string(),
        "body":"Check timing","anchor":{"kind":"block","revision":2,"sceneId":"s","targetId":"line"}
    })).unwrap();
    let session = Uuid::new_v4().to_string();
    let read = Uuid::new_v4().to_string();
    let take = Uuid::new_v4().to_string();
    store.call("recordingIssue", json!({
        "id":"active","sessionId":session,"revision":2,
        "plan":{"alias":"Crossing","role":"Lead","brief":"","locale":"","fps":24,"picture":"",
            "reads":[{"readId":read,"lineId":"line","cueId":"","direction":"","listener":"",
                "variant":"","sync":"free","inTime":"","outTime":""}]}
    })).unwrap();
    let wav=STANDARD.encode(b"RIFF\x26\0\0\0WAVEfmt \x10\0\0\0\x01\0\x01\0\x40\x1f\0\0\x80\x3e\0\0\x02\0\x10\0data\x02\0\0\0\xef\xff");
    store
        .call(
            "recordingAudioAdd",
            json!({
                "id":"active","sessionId":session,"version":1,"readId":read,"takeId":take,
                "actual":"Hear me?","note":"Alternate","base64":wav
            }),
        )
        .unwrap();
    let queries = [
        ("get", json!({"id":"active","revision":1})),
        ("get", json!({"id":"active"})),
        ("history", json!({"id":"active"})),
        ("list", json!({"archived":true})),
        ("reviewList", json!({"id":"active"})),
        ("recordingGet", json!({"id":"active","sessionId":session})),
        (
            "recordingAudioGet",
            json!({"id":"active","sessionId":session,"takeId":take,"format":"original"}),
        ),
        ("getAsset", json!({"hash":asset["hash"]})),
    ];
    let values = |db: &mut Store| {
        queries
            .iter()
            .map(|(name, data)| db.call(name, data.clone()).unwrap())
            .collect::<Vec<_>>()
    };
    let expected = values(&mut store);
    assert_eq!(expected[0], first);
    assert_eq!(expected[1], second);
    assert_eq!(expected[6]["base64"], wav);
    assert_eq!(expected[7], upload);
    assert!(
        fs::metadata(dir.path().join("live.sqlite3-wal"))
            .unwrap()
            .len()
            > 0
    );
    let writer = Connection::open(&db).unwrap();
    writer
        .execute_batch("BEGIN IMMEDIATE; UPDATE projects SET archived=1 WHERE id='active'")
        .unwrap();
    let summary = create(&db, &archive).unwrap();
    writer.execute_batch("ROLLBACK").unwrap();
    assert_eq!(
        (summary.projects, summary.archived, summary.revisions),
        (1, 1, 4)
    );
    assert_eq!(
        (summary.media, summary.threads, summary.recordings),
        (1, 1, 1)
    );
    assert!(!summary.managed);
    assert_eq!(summary.bytes, fs::metadata(&archive).unwrap().len());
    assert!(summary.bytes > 1_200_000);
    assert_eq!(summary.sha256.len(), 64);
    assert_eq!(
        summary,
        serde_json::from_value::<Report>(json!(summary)).unwrap()
    );
    check_permissions(&archive);
    assert_eq!(verify(&archive).unwrap(), summary);
    let mut newer = second.clone();
    newer["title"] = json!("Not in the snapshot");
    save(&mut store, &newer);
    assert_eq!(
        restore(&archive, &destination, Some(&summary.sha256), false).unwrap(),
        summary
    );
    check_permissions(&destination);
    let mut copy = Store::open(&destination).unwrap();
    assert_eq!(values(&mut copy), expected);
    assert_eq!(save(&mut copy, &newer)["revision"], 3);
    check_private(dir.path());
}

#[test]
fn managed_restore_needs_explicit_permission_and_retains_grants() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("studio");
    let backup = dir.path().join("archive");
    let copy = dir.path().join("restored");
    let mut store = Store::open(&db).unwrap();
    let original = dir.path().join("local");
    assert!(!create_local(&db, &original).unwrap().managed);
    store.enable_project_access().unwrap();
    assert_eq!(
        create_local(&db, &backup).unwrap_err().code(),
        "backupManaged"
    );
    assert!(!backup.exists());
    let people = [
        ("admin", Role::Admin),
        ("reader", Role::Reviewer),
        ("author", Role::Editor),
    ]
    .map(|(username, role)| Account {
        username: username.into(),
        display_name: username.into(),
        role,
    });
    let call = |db: &mut Store, who: usize, action: &str, payload: Value| {
        db.managed_call(&people[who], &people, action, payload)
    };
    call(&mut store, 2, "save", json!({"project":project("script")})).unwrap();
    let grants=call(&mut store,2,"updateProjectAccess",json!({
        "id":"script","owner":"author","version":1,"members":[{"username":"reader","access":"reviewer"}]
    })).unwrap();
    let info = create(&db, &backup).unwrap();
    assert!(info.managed);
    assert_eq!(verify(&backup).unwrap(), info);
    assert_eq!(
        restore(&backup, &copy, None, false).unwrap_err().code(),
        "backupManaged"
    );
    assert!(!copy.exists());
    assert_eq!(
        restore(&backup, &copy, Some(&info.sha256.to_uppercase()), true).unwrap(),
        info
    );
    let mut restored = Store::open(copy).unwrap();
    assert!(restored.is_managed().unwrap());
    assert_eq!(
        restored.call("list", json!({})).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(
        call(&mut restored, 2, "projectAccess", json!({"id":"script"})).unwrap(),
        grants
    );
    assert_eq!(
        call(&mut restored, 1, "list", json!({})).unwrap()[0]["access"],
        "reviewer"
    );
    assert_eq!(
        call(&mut restored, 1, "history", json!({"id":"script"}))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    check_private(dir.path());
}

#[test]
fn wrong_input_does_not_initialize_sources_or_expose_paths() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("private-source");
    let target = dir.path().join("output");
    let error = create(&db, &target).unwrap_err();
    assert_eq!(error.code(), "backupStorage");
    assert!(!format!("{error} {error:?}").contains("private-source"));
    assert!(!db.exists());
    for wrong in [b"".as_slice(), b"not a database", b"SQLite format 3\0"] {
        fs::write(&db, wrong).unwrap();
        assert_eq!(create(&db, &target).unwrap_err().code(), "backupInvalid");
        assert_eq!(verify(&db).unwrap_err().code(), "backupInvalid");
        assert_eq!(fs::read(&db).unwrap(), wrong);
        assert!(!target.exists());
    }
    let other = dir.path().join("other.sqlite3");
    let conn = Connection::open(&other).unwrap();
    conn.execute_batch("CREATE TABLE projects(id TEXT); CREATE TABLE revisions(id TEXT);")
        .unwrap();
    assert_eq!(create(&other, &target).unwrap_err().code(), "backupInvalid");
    assert_eq!(
        conn.query_row("SELECT count(*) FROM sqlite_schema", [], |row| row
            .get::<_, i64>(0))
            .unwrap(),
        2
    );
    check_private(dir.path());
}

#[test]
fn destinations_and_sidecars_are_never_overwritten() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("empty.db");
    let good = dir.path().join("good");
    let blocked = dir.path().join("blocked.db");
    let store = Store::open(&source).unwrap();
    let info = create(&source, &good).unwrap();
    assert_eq!((info.projects, info.archived, info.revisions), (0, 0, 0));
    assert_eq!(verify(&good).unwrap(), info);
    assert_eq!(create(&source, &source).unwrap_err().code(), "backupExists");
    for suffix in ["-wal", "-shm", "-journal", ""] {
        let occupied = dir.path().join(format!("blocked.db{suffix}"));
        fs::write(&occupied, b"keep").unwrap();
        assert_eq!(
            create(&source, &blocked).unwrap_err().code(),
            "backupExists"
        );
        assert_eq!(
            restore(&good, &blocked, None, false).unwrap_err().code(),
            "backupExists"
        );
        assert_eq!(fs::read(&occupied).unwrap(), b"keep");
        if !suffix.is_empty() {
            assert!(!blocked.exists());
        }
        fs::remove_file(occupied).unwrap();
    }
    drop(store);
    let sidecar = dir.path().join("empty.db-wal");
    assert_eq!(
        create(&source, &sidecar).unwrap_err().code(),
        "backupInvalid"
    );
    assert_eq!(
        restore(&good, &sidecar, None, false).unwrap_err().code(),
        "backupInvalid"
    );
    check_private(dir.path());
}

#[test]
fn concurrent_no_replace_publish_has_exactly_one_winner() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("workspace");
    let backup = dir.path().join("backup");
    let restored = dir.path().join("restored");
    save(&mut Store::open(&db).unwrap(), &project("saved"));
    let info = create(&db, &backup).unwrap();
    let ready = Barrier::new(4);
    let jobs = || {
        ready.wait();
        restore(&backup, &restored, None, false)
    };
    thread::scope(|s| {
        let handles = (0..4).map(|_| s.spawn(jobs)).collect::<Vec<_>>();
        let outcomes = handles
            .into_iter()
            .map(|h| h.join().unwrap())
            .collect::<Vec<_>>();
        assert_eq!(outcomes.iter().filter(|v| v.is_ok()).count(), 1);
        for result in outcomes {
            match result {
                Ok(report) => assert_eq!(report, info),
                Err(e) => assert_eq!(e.code(), "backupExists"),
            }
        }
    });
    assert_eq!(
        Store::open(&restored)
            .unwrap()
            .call("list", json!({}))
            .unwrap()[0]["id"],
        "saved"
    );
    check_private(dir.path());
}

#[test]
fn envelope_binds_timestamp_size_and_contents_and_checks_expected_digest() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("workspace");
    let backup = dir.path().join("snapshot");
    let broken = dir.path().join("other");
    let target = dir.path().join("restore");
    save(&mut Store::open(&db).unwrap(), &project("p"));
    let info = create(&db, &backup).unwrap();
    let bytes = fs::read(&backup).unwrap();
    assert_eq!(
        u64::from_le_bytes(bytes[16..24].try_into().unwrap()),
        info.created_at
    );
    assert_eq!(
        u64::from_le_bytes(bytes[24..32].try_into().unwrap()),
        info.bytes - 64
    );
    assert_eq!(&bytes[64..80], b"SQLite format 3\0");
    let hash = Sha256::new()
        .chain_update(&bytes[..32])
        .chain_update(&bytes[64..])
        .finalize();
    assert_eq!(&bytes[32..64], hash.as_slice());
    let reject = |data: &[u8]| {
        fs::write(&broken, data).unwrap();
        assert_eq!(verify(&broken).unwrap_err().code(), "backupInvalid");
        assert_eq!(
            restore(&broken, &target, None, false).unwrap_err().code(),
            "backupInvalid"
        );
        assert!(!target.exists());
    };
    for at in [0, 15, 16, 24, 32, 64, bytes.len() - 1] {
        let mut changed = bytes.clone();
        changed[at] ^= 1;
        reject(&changed);
    }
    reject(&bytes[..bytes.len() - 1]);
    let mut longer = bytes;
    longer.push(0);
    reject(&longer);
    for expected in ["", "xx", &"g".repeat(64)] {
        assert_eq!(
            restore(&backup, &target, Some(expected), false)
                .unwrap_err()
                .code(),
            "backupInvalid"
        )
    }
    assert_eq!(
        restore(&backup, &target, Some(&"0".repeat(64)), false)
            .unwrap_err()
            .code(),
        "backupChanged"
    );
    assert!(!target.exists());
    check_private(dir.path());
}

// A digest catches transport damage, not incompatible database contents.
// Simulate an independently written archive whose digest matches its payload.
fn wrap(db: &Path, file: &Path) {
    let payload = fs::read(db).unwrap();
    let mut bytes = b"PLOTEMA-BACKUP\0\x01".to_vec();
    bytes.extend(1000u64.to_le_bytes());
    bytes.extend((payload.len() as u64).to_le_bytes());
    let hash = Sha256::new()
        .chain_update(&bytes)
        .chain_update(&payload)
        .finalize();
    bytes.extend(hash);
    bytes.extend(payload);
    fs::write(file, bytes).unwrap();
}

#[test]
fn backups_before_scene_discussions_restore_and_rebuild_both_review_indexes() {
    let dir = tempdir().unwrap();
    let source = dir.path().join("source");
    let archive = dir.path().join("artifact");
    let target = dir.path().join("target");
    let saved = save(&mut Store::open(&source).unwrap(), &project("p"));
    // Review indexes were added together, before scene reservations.
    let db = Connection::open(&source).unwrap();
    db.execute_batch(
        "DROP TABLE script_format_receipts; DROP TABLE scene_save_receipts;
         DROP TABLE scene_reservations;",
    )
    .unwrap();
    drop(db);
    for index in ["review_by_scene", "review_by_thread"] {
        let partial = dir.path().join(index);
        fs::copy(&source, &partial).unwrap();
        Connection::open(&partial)
            .unwrap()
            .execute_batch(&format!("DROP INDEX {index}"))
            .unwrap();
        wrap(&partial, &archive);
        assert_eq!(verify(&archive).unwrap_err().code(), "backupInvalid");
    }
    Connection::open(&source)
        .unwrap()
        .execute_batch("DROP INDEX review_by_scene; DROP INDEX review_by_thread;")
        .unwrap();
    wrap(&source, &archive);
    verify(&archive).unwrap();
    // Reproduce the earlier workspace from 2d95a0c, before imported tests.
    Connection::open(&source)
        .unwrap()
        .execute_batch(
            "DROP TABLE scene_reviews; DROP TABLE assignment_history; DROP TABLE scene_assignments;
             DROP TABLE draft_reviews; DROP TABLE response_tests; DROP TABLE writing_targets;
             DROP TABLE cast_views; DROP TABLE story_test_sources;
             DROP TABLE script_collections; DROP TABLE project_templates;",
        )
        .unwrap();
    wrap(&source, &archive);
    let info = verify(&archive).unwrap();
    assert_eq!(restore(&archive, &target, None, false).unwrap(), info);
    let mut store = Store::open(&target).unwrap();
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), saved);
    drop(store);
    let count: i64 = Connection::open(&target)
        .unwrap()
        .query_row(
            "SELECT count(*) FROM sqlite_schema WHERE type='index'
             AND name IN ('review_by_scene','review_by_thread')",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert_eq!(count, 2);
    create(&target, &dir.path().join("upgraded")).unwrap();
}

#[test]
fn fresh_digest_does_not_hide_wrong_schema_foreign_keys_or_unusable_heads() {
    for change in [
        "ALTER TABLE projects ADD COLUMN newer TEXT",
        "DROP TABLE review_threads",
        "DROP TABLE story_test_sources",
        "DROP INDEX review_by_scene; DROP INDEX review_by_thread",
        "DROP INDEX review_by_thread; CREATE INDEX review_by_thread ON review_events(project_id)",
        "CREATE TRIGGER foreign_changes AFTER INSERT ON projects BEGIN DELETE FROM revisions; END",
        "CREATE VIEW extra AS SELECT * FROM revisions",
        "PRAGMA user_version=9",
        "PRAGMA application_id=42",
        "UPDATE projects SET revision=4",
        "UPDATE projects SET archived=-1",
        "UPDATE revisions SET title='Other'",
        "UPDATE revisions SET document=x'010203'",
        // An unused upload can still be shared with another project later.
        "INSERT INTO media VALUES(lower(hex(zeroblob(32))), 'image/jpeg', x'FFD8FFDA')",
        "PRAGMA foreign_keys=OFF; INSERT INTO project_members VALUES('absent','person','editor')",
        "INSERT INTO project_access(project_id,version) VALUES('p',1)",
    ] {
        let dir = tempdir().unwrap();
        let source = dir.path().join("source");
        let archive = dir.path().join("artifact");
        let target = dir.path().join("target");
        save(&mut Store::open(&source).unwrap(), &project("p"));
        Connection::open(&source)
            .unwrap()
            .execute_batch(change)
            .unwrap();
        wrap(&source, &archive);
        assert_eq!(
            verify(&archive).unwrap_err().code(),
            "backupInvalid",
            "{change}"
        );
        assert_eq!(
            restore(&archive, &target, None, true).unwrap_err().code(),
            "backupInvalid"
        );
        assert_eq!(
            create(&source, &target).unwrap_err().code(),
            "backupInvalid"
        );
        assert!(!target.exists());
        check_private(dir.path());
    }
}

#[test]
fn lock_contention_fails_promptly_and_the_same_target_can_be_retried() {
    let dir = tempdir().unwrap();
    let db = dir.path().join("workspace");
    let target = dir.path().join("archive");
    save(&mut Store::open(&db).unwrap(), &project("p"));
    let writer = Connection::open(&db).unwrap();
    writer
        .execute_batch("PRAGMA journal_mode=DELETE; BEGIN EXCLUSIVE")
        .unwrap();
    let started = Instant::now();
    assert_eq!(create(&db, &target).unwrap_err().code(), "backupBusy");
    assert!(started.elapsed() < Duration::from_secs(8));
    assert!(!target.exists());
    writer.execute_batch("ROLLBACK").unwrap();
    assert_eq!(create(&db, &target).unwrap(), verify(&target).unwrap());
    check_private(dir.path());
}
