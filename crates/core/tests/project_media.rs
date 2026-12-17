use plotema_core::{Account, Error, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};

const ADMIN: usize = 0;
const WRITER: usize = 1;
const EDITOR: usize = 2;
const READER: usize = 3;

fn accounts() -> Vec<Account> {
    [
        ("admin", Role::Admin),
        ("Writer", Role::Editor),
        ("editor", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .into_iter()
    .map(|(name, role)| Account {
        username: name.to_owned(),
        display_name: name.to_owned(),
        role,
    })
    .collect()
}

fn call(db: &mut Store, who: usize, action: &str, data: Value) -> Result<Value, Error> {
    let users = accounts();
    db.managed_call(&users[who], &users, action, data)
}

fn image() -> Value {
    json!({
        "mime":"image/png",
        "base64":"iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
    })
}

fn project(id: &str) -> Value {
    json!({
        "id":id, "title":"The last bus", "revision":0, "updatedAt":0, "characters":[],
        "scenes":[{"id":"s","title":"A stop","heading":"","synopsis":"","notes":"",
            "status":"draft","blocks":[],"choices":[]}]
    })
}

fn attach(mut story: Value, mut file: Value) -> Value {
    file["id"] = json!("image");
    file["name"] = json!("Stop.png");
    file["description"] = json!("");
    story["assets"] = json!([file]);
    story
}

fn share(db: &mut Store, id: &str, members: Value) {
    let acl = call(db, ADMIN, "projectAccess", json!({"id":id})).unwrap();
    call(
        db,
        ADMIN,
        "updateProjectAccess",
        json!({
            "id":id,"version":acl["version"],"owner":"Writer","members":members
        }),
    )
    .unwrap();
}

#[test]
fn receipt_requires_an_actual_upload_and_an_exact_account_name() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("media.db");
    let mut store = Store::open(&path).unwrap();
    store.enable_project_access().unwrap();
    let file = call(&mut store, WRITER, "putAsset", image()).unwrap();
    let key = json!({"hash":file["hash"]});
    drop(store);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(
        call(&mut store, WRITER, "getAsset", key.clone()).unwrap(),
        image()
    );
    let mut renamed = accounts();
    renamed[WRITER].username = "writer".into();
    assert_eq!(
        store
            .managed_call(&renamed[WRITER], &renamed, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    let mut downgraded = accounts();
    downgraded[WRITER].role = Role::Reviewer;
    assert_eq!(
        store
            .managed_call(&downgraded[WRITER], &downgraded, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    assert_eq!(
        call(&mut store, READER, "putAsset", image())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    assert_eq!(
        call(&mut store, READER, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    let story = attach(project("pending"), file.clone());
    assert_eq!(
        call(&mut store, EDITOR, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    let mut absent = story.clone();
    absent["assets"][0]["hash"] = json!("0".repeat(64));
    let unknown = call(&mut store, EDITOR, "save", json!({"project":absent})).unwrap_err();
    let hidden = call(&mut store, EDITOR, "save", json!({"project":story})).unwrap_err();
    assert_eq!(hidden.code(), "invalid");
    assert_eq!(unknown.code(), "invalid");
    assert_eq!(hidden.to_string(), unknown.to_string());
    assert_eq!(
        call(&mut store, EDITOR, "list", json!({})).unwrap(),
        json!([])
    );
    // An imported bundle uploads the actual file before assigning a project ID.
    assert_eq!(call(&mut store, EDITOR, "putAsset", image()).unwrap(), file);
    call(&mut store, EDITOR, "save", json!({"project":story})).unwrap();
    assert_eq!(call(&mut store, EDITOR, "getAsset", key).unwrap(), image());
    let disk = Connection::open(path).unwrap();
    assert_eq!(
        disk.query_row("SELECT COUNT(*) FROM media", [], |r| r.get::<_, i64>(0))
            .unwrap(),
        1
    );
}

#[test]
fn access_rechecks_membership_and_an_authorized_copy_has_its_own_history() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("projects.db");
    let mut owner = Store::open(&path).unwrap();
    owner.enable_project_access().unwrap();
    let file = call(&mut owner, WRITER, "putAsset", image()).unwrap();
    let key = json!({"hash":file["hash"]});
    let story = attach(project("source"), file.clone());
    call(&mut owner, WRITER, "save", json!({"project":story})).unwrap();
    let mut second = Store::open(path).unwrap();
    let own = call(
        &mut second,
        EDITOR,
        "save",
        json!({"project":project("copy")}),
    )
    .unwrap();
    let copy = attach(own, file);
    // A reviewer can know the exact hash, byte count and type from the script.
    share(
        &mut owner,
        "source",
        json!([{"username":"editor","access":"reviewer"}]),
    );
    assert_eq!(
        call(&mut second, EDITOR, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(
        call(&mut second, EDITOR, "save", json!({"project":copy}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    let grant = json!([{"username":"editor","access":"editor"}]);
    share(&mut owner, "source", grant.clone());
    assert_eq!(
        call(&mut second, EDITOR, "getAsset", key.clone()).unwrap(),
        image()
    );
    // A rejected revision cannot leave behind a new grant.
    let mut stale = copy.clone();
    stale["revision"] = json!(0);
    assert_eq!(
        call(&mut second, EDITOR, "save", json!({"project":stale}))
            .unwrap_err()
            .code(),
        "conflict"
    );
    share(&mut owner, "source", json!([]));
    assert_eq!(
        call(&mut second, EDITOR, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    share(&mut owner, "source", grant);
    let mut saved = call(&mut second, EDITOR, "save", json!({"project":copy})).unwrap();
    share(&mut owner, "source", json!([]));
    saved["assets"] = json!([]);
    call(&mut second, EDITOR, "save", json!({"project":saved})).unwrap();
    assert_eq!(call(&mut second, EDITOR, "getAsset", key).unwrap(), image());
    let restored = call(
        &mut second,
        EDITOR,
        "restore",
        json!({
            "id":"copy","revision":3,"fromRevision":2
        }),
    )
    .unwrap();
    assert_eq!(restored["assets"], copy["assets"]);
}

#[test]
fn enrollment_indexes_archived_history_without_granting_shared_uploads() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("legacy.db");
    let mut old = Store::open(&path).unwrap();
    let file = old.call("putAsset", image()).unwrap();
    let key = json!({"hash":file["hash"]});
    let story = attach(project("legacy"), file);
    let mut saved = old.call("save", json!({"project":story})).unwrap();
    saved["assets"] = json!([]);
    old.call("save", json!({"project":saved})).unwrap();
    old.call("archive", json!({"id":"legacy","revision":2}))
        .unwrap();
    drop(old);
    let mut managed = Store::open(&path).unwrap();
    managed.enable_project_access().unwrap();
    assert_eq!(
        call(&mut managed, ADMIN, "getAsset", key.clone()).unwrap(),
        image()
    );
    assert_eq!(
        call(&mut managed, EDITOR, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    call(
        &mut managed,
        ADMIN,
        "unarchive",
        json!({"id":"legacy","revision":3}),
    )
    .unwrap();
    share(
        &mut managed,
        "legacy",
        json!([{"username":"editor","access":"editor"}]),
    );
    let mut reopened = Store::open(&path).unwrap();
    let restored = call(
        &mut reopened,
        WRITER,
        "restore",
        json!({
            "id":"legacy","revision":4,"fromRevision":1
        }),
    )
    .unwrap();
    assert_eq!(restored["assets"], story["assets"]);
    assert_eq!(
        call(&mut reopened, EDITOR, "getAsset", key.clone()).unwrap(),
        image()
    );
    call(
        &mut reopened,
        WRITER,
        "archive",
        json!({"id":"legacy","revision":5}),
    )
    .unwrap();
    assert_eq!(
        call(&mut reopened, WRITER, "getAsset", key.clone()).unwrap(),
        image()
    );
    assert_eq!(
        call(&mut managed, EDITOR, "getAsset", key)
            .unwrap_err()
            .code(),
        "not_found"
    );
}

#[test]
fn rejected_legacy_migration_leaves_no_partial_access_index() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("unreadable.db");
    let mut store = Store::open(&path).unwrap();
    let file = store.call("putAsset", image()).unwrap();
    let story = attach(project("one"), file);
    store.call("save", json!({"project":story})).unwrap();
    store
        .call("save", json!({"project":project("two")}))
        .unwrap();
    let disk = Connection::open(path).unwrap();
    disk.execute("UPDATE revisions SET document = x'00' WHERE id = 'two'", [])
        .unwrap();
    assert!(matches!(store.enable_project_access(), Err(Error::Corrupt)));
    assert!(!store.is_managed().unwrap());
    assert_eq!(
        disk.query_row("SELECT COUNT(*) FROM project_media", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}

#[test]
fn enrollment_includes_media_used_only_by_a_large_historical_snapshot() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("staged.db");
    let mut store = Store::open(&path).unwrap();
    let file = store.call("putAsset", image()).unwrap();
    let key = json!({"hash":file["hash"]});
    let mut p = attach(project("old"), file);
    let mut second = p["scenes"][0].clone();
    second["id"] = json!("end");
    second["notes"] = json!("Water rising. ".repeat(21_000));
    p["scenes"].as_array_mut().unwrap().push(second);
    let mut saved = store.call("save", json!({"project":p})).unwrap();
    saved["assets"] = json!([]);
    saved["scenes"].as_array_mut().unwrap().truncate(1);
    store.call("save", json!({"project":saved})).unwrap();
    drop(store);
    let mut managed = Store::open(&path).unwrap();
    managed.enable_project_access().unwrap();
    assert_eq!(
        call(&mut managed, ADMIN, "getAsset", key.clone()).unwrap(),
        image()
    );
    assert_eq!(
        call(&mut managed, EDITOR, "getAsset", key)
            .unwrap_err()
            .code(),
        "not_found"
    );
}

fn history_with_media(path: &std::path::Path, shared: bool) -> (Store, Value) {
    let mut store = Store::open(path).unwrap();
    let file = store.call("putAsset", image()).unwrap();
    let mut p = attach(project("studio"), file.clone());
    if shared {
        p["scenes"][0]["notes"] = json!("Water rising. ".repeat(21_000));
    }
    let mut saved = store.call("save", json!({"project":p})).unwrap();
    saved["assets"] = json!([]);
    saved["scenes"][0]["notes"] = json!("");
    store.call("save", json!({"project":saved})).unwrap();
    (store, json!({"hash":file["hash"]}))
}

fn damage_byte(db: &Connection) {
    let mut bytes: Vec<u8> = db
        .query_row("SELECT data FROM media", [], |r| r.get(0))
        .unwrap();
    bytes[24] ^= 1; // Preserve both length and the PNG signature.
    assert_eq!(db.execute("UPDATE media SET data=?1", [bytes]).unwrap(), 1);
}

#[test]
fn damaged_media_cannot_replace_a_good_backup_and_an_older_copy_recovers_the_bytes() {
    use plotema_core::backup;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.db");
    let good = dir.path().join("good.plotema-backup");
    let bad = dir.path().join("bad.plotema-backup");
    let copy = dir.path().join("copy.db");
    let (mut db, key) = history_with_media(&path, true);
    let report = backup::create(&path, &good).unwrap();
    damage_byte(&Connection::open(&path).unwrap());
    assert!(matches!(
        db.call("getAsset", key.clone()),
        Err(Error::CorruptMedia)
    ));
    assert!(matches!(
        backup::create(&path, &bad),
        Err(backup::BackupError::Invalid)
    ));
    assert!(!bad.exists());
    backup::restore(&good, &copy, Some(&report.sha256), false).unwrap();
    assert_eq!(
        Store::open(copy)
            .unwrap()
            .call("getAsset", key.clone())
            .unwrap(),
        image()
    );
    assert!(matches!(db.call("getAsset", key), Err(Error::CorruptMedia)));
}

#[test]
fn missing_historical_media_blocks_backup_and_enrollment_even_for_an_empty_media_table() {
    for shared in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("studio.db");
        let (mut db, _) = history_with_media(&path, shared);
        let disk = Connection::open(&path).unwrap();
        disk.execute("DELETE FROM media", []).unwrap();
        let archive = dir.path().join("incomplete.plotema-backup");
        assert!(plotema_core::backup::create(&path, &archive).is_err());
        assert!(!archive.exists());
        assert!(db.enable_project_access().is_err());
        assert!(!db.is_managed().unwrap());
    }
}

#[test]
fn damaged_media_aborts_enrollment_without_leaving_partial_grants() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.db");
    let (mut db, _) = history_with_media(&path, false);
    let disk = Connection::open(path).unwrap();
    damage_byte(&disk);
    assert!(matches!(
        db.enable_project_access(),
        Err(Error::CorruptMedia)
    ));
    assert!(!db.is_managed().unwrap());
    assert_eq!(
        disk.query_row("SELECT COUNT(*) FROM project_media", [], |r| r
            .get::<_, i64>(0))
            .unwrap(),
        0
    );
}
