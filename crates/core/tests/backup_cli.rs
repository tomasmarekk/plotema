use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};
use std::{fs, path::Path, process::Command};

const PRIVATE: &str = "Unreleased chapter";

fn cli() -> Command {
    Command::new(env!("CARGO_BIN_EXE_plotema-backup"))
}

fn success(cmd: &mut Command) -> Value {
    let output = cmd.output().unwrap();
    assert!(output.status.success(), "{output:?}");
    assert!(output.stderr.is_empty());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(!text.contains(PRIVATE));
    assert_eq!(text.lines().count(), 1);
    serde_json::from_str(&text).unwrap()
}

fn failure(cmd: &mut Command, code: i32) -> String {
    let output = cmd.output().unwrap();
    assert_eq!(output.status.code(), Some(code), "{output:?}");
    assert!(output.stdout.is_empty());
    let message = String::from_utf8(output.stderr).unwrap();
    assert!(message.starts_with("plotema-backup: "));
    assert!(!message.contains(PRIVATE));
    message
}

fn create(db: &Path, file: &Path) -> Command {
    let mut command = cli();
    command
        .args(["create", "--database"])
        .arg(db)
        .arg("--output")
        .arg(file);
    command
}

fn restore(file: &Path, to: &Path) -> Command {
    let mut command = cli();
    command.arg("restore").arg(file).arg("--database").arg(to);
    command
}

fn project(id: &str) -> Value {
    json!({"id":id,"revision":0,"updatedAt":0,"title":PRIVATE,"characters":[],
        "scenes":[{"id":"scene","title":"The crossing","heading":"","synopsis":"",
            "notes":PRIVATE,"status":"draft","blocks":[],"choices":[]}]})
}

#[test]
fn live_managed_snapshot_round_trips_permissions_reviews_and_archives() {
    let dir = tempfile::tempdir().unwrap();
    let original = dir.path().join("Žlutý most.sqlite3");
    let archive = dir.path().join("Unreleased chapter.plotema-backup");
    let recovered = dir.path().join("Restored ジ.sqlite3");
    let mut store = Store::open(&original).unwrap();
    store.enable_project_access().unwrap();
    let accounts =
        [("owner", Role::Admin), ("reader", Role::Reviewer)].map(|(name, role)| Account {
            username: name.into(),
            display_name: name.into(),
            role,
        });
    let manage = |db: &mut Store, who: usize, action: &str, payload: Value| {
        db.managed_call(&accounts[who], &accounts, action, payload)
            .unwrap()
    };
    let saved = manage(&mut store, 0, "save", json!({"project":project("open")}));
    manage(&mut store, 0, "save", json!({"project":project("old")}));
    manage(&mut store, 0, "archive", json!({"id":"old","revision":1}));
    let rights = manage(
        &mut store,
        0,
        "updateProjectAccess",
        json!({
            "id":"open","version":1,"owner":"owner","members":[{"username":"reader","access":"reviewer"}]
        }),
    );
    manage(
        &mut store,
        1,
        "reviewCreate",
        json!({
            "id":"open","requestId":uuid::Uuid::new_v4().to_string(),"body":PRIVATE,"priority":"normal",
            "anchor":{"kind":"scene","sceneId":"scene","targetId":"scene","revision":1}
        }),
    );
    // Keep the connection open. Commits in the WAL must be part of the snapshot.
    let report = success(&mut create(&original, &archive));
    let digest = report["sha256"].as_str().unwrap();
    assert_eq!(digest.len(), 64);
    assert_eq!(digest, digest.to_ascii_lowercase());
    assert!(digest.bytes().all(|b| b.is_ascii_hexdigit()));
    assert!(report["createdAt"].as_u64().unwrap() > 0);
    assert_eq!(report["bytes"], fs::metadata(&archive).unwrap().len());
    assert_eq!(report["managed"], true);
    assert_eq!(report["projects"], 1);
    assert_eq!(report["archived"], 1);
    assert_eq!(report["revisions"], 3);
    assert_eq!(report["threads"], 1);
    assert_eq!(report["media"], 0);
    assert_eq!(report["recordings"], 0);
    assert_eq!(success(cli().arg("verify").arg(&archive)), report);

    manage(&mut store, 0, "save", json!({"project":project("later")}));
    let restored = success(
        restore(&archive, &recovered)
            .arg("--expect-sha256")
            .arg(digest.to_uppercase()),
    );
    assert_eq!(restored, report);
    let mut copy = Store::open(&recovered).unwrap();
    assert!(copy.is_managed().unwrap());
    assert_eq!(
        copy.call("list", json!({})).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(
        manage(&mut copy, 0, "list", json!({}))
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        manage(&mut copy, 0, "list", json!({"archived":true}))[0]["id"],
        "old"
    );
    assert_eq!(
        manage(&mut copy, 0, "projectAccess", json!({"id":"open"})),
        rights
    );
    assert_eq!(manage(&mut copy, 1, "get", json!({"id":"open"})), saved);
    assert_eq!(
        manage(&mut copy, 1, "reviewList", json!({"id":"open"})),
        manage(&mut store, 1, "reviewList", json!({"id":"open"}))
    );
}

#[test]
fn refuses_to_replace_an_archive_database_or_leftover_sidecars() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("source.sqlite3");
    let archive = dir.path().join("snapshot.plotema-backup");
    let target = dir.path().join(PRIVATE);
    let mut store = Store::open(&db).unwrap();
    store
        .call("save", json!({"project":project("test")}))
        .unwrap();
    let report = success(&mut create(&db, &archive));
    assert!(failure(&mut create(&db, &archive), 1).contains("backupExists"));
    assert_eq!(success(cli().arg("verify").arg(&archive)), report);
    for suffix in ["", "-wal", "-shm", "-journal"] {
        let occupant = dir.path().join(format!("{PRIVATE}{suffix}"));
        fs::write(&occupant, b"preserve me").unwrap();
        assert!(failure(&mut restore(&archive, &target), 1).contains("backupExists"));
        assert_eq!(fs::read(&occupant).unwrap(), b"preserve me");
        fs::remove_file(occupant).unwrap();
        assert!(!target.exists());
    }
    assert_eq!(success(&mut restore(&archive, &target)), report);
    let mut restored = Store::open(&target).unwrap();
    assert_eq!(restored.call("list", json!({})).unwrap()[0]["id"], "test");
}

#[test]
fn corruption_or_a_different_expected_snapshot_cannot_publish_a_database() {
    let dir = tempfile::tempdir().unwrap();
    let db = dir.path().join("live.db");
    let archive = dir.path().join(PRIVATE);
    let target = dir.path().join("restore.db");
    let mut store = Store::open(&db).unwrap();
    store
        .call("save", json!({"project":project("story")}))
        .unwrap();
    success(&mut create(&db, &archive));
    let wrong = "a".repeat(64);
    let error = failure(
        cli()
            .arg("restore")
            .arg(&archive)
            .args(["--expect-sha256", &wrong, "--database"])
            .arg(&target),
        1,
    );
    assert!(error.contains("backupChanged"));
    assert!(!error.contains(&wrong));
    assert!(!target.exists());
    let mut bytes = fs::read(&archive).unwrap();
    let index = bytes.len() / 2;
    bytes[index] ^= 0x80;
    fs::write(&archive, bytes).unwrap();
    assert!(failure(cli().arg("verify").arg(&archive), 1).contains("backupInvalid"));
    failure(&mut restore(&archive, &target), 1);
    assert!(!target.exists());
}

#[test]
fn reject_bad_invocations_before_touching_files_or_echoing_arguments() {
    let dir = tempfile::tempdir().unwrap();
    for args in [
        vec![],
        vec![PRIVATE],
        vec!["create", "--output", PRIVATE],
        vec!["create", "--database", "--output", PRIVATE],
        vec![
            "create",
            "--database",
            "db",
            "--output",
            PRIVATE,
            "--database",
            "db",
        ],
        vec!["verify", PRIVATE, "--output", "new"],
        vec!["restore", PRIVATE, "--database", ""],
        vec![
            "restore",
            PRIVATE,
            "--database",
            "db",
            "--expect-sha256",
            "00",
        ],
        vec![
            "restore",
            PRIVATE,
            "--database",
            "db",
            "--expect-sha256",
            &"z".repeat(64),
        ],
        vec!["restore", PRIVATE, "--database", "db", "--force"],
    ] {
        failure(cli().args(args).current_dir(dir.path()), 2);
    }
    failure(
        cli().current_dir(dir.path()).args([
            "create",
            "--database",
            PRIVATE,
            "--output",
            "snapshot",
        ]),
        1,
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
    for arg in ["--help", "--version"] {
        let output = cli().arg(arg).output().unwrap();
        assert!(output.status.success());
        assert!(output.stderr.is_empty());
        assert!(output.stdout.starts_with(b"plotema-backup "));
    }
}

#[cfg(target_os = "linux")]
#[test]
fn archive_paths_preserve_non_utf8_bytes() {
    use std::{ffi::OsStr, os::unix::ffi::OsStrExt};
    let dir = tempfile::tempdir().unwrap();
    let source = dir.path().join("source.sqlite3");
    let archive = dir
        .path()
        .join(OsStr::from_bytes(b"take-\xff.plotema-backup"));
    let restored = dir.path().join("copy.sqlite3");
    let mut store = Store::open(&source).unwrap();
    store
        .call("save", json!({"project":project("take")}))
        .unwrap();
    let created = success(&mut create(&source, &archive));
    assert!(archive.is_file());
    assert_eq!(success(cli().arg("verify").arg(&archive)), created);
    assert_eq!(success(&mut restore(&archive, &restored)), created);
}
