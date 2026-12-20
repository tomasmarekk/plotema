use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Error, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};
use uuid::Uuid;

const SOURCE: &str = "castCopySource";
const PREVIEW: &str = "castCopyPreview";
const APPLY: &str = "castCopyApply";

fn call(db: &mut Store, action: &str, data: Value) -> Value {
    db.call(action, data)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn target() -> Value {
    json!({"id":"local","title":"The Return","updatedAt":0,"revision":0,
        "characters":[
            {"id":"a","name":"Renée","color":"#223344","description":"The lead",
             "profile":{"actor":"Local actor","role":"Mayor","fields":[
                 {"name":"Rank","value":"1"},{"name":"Local","value":"Keep"}]}},
            {"id":"b","name":"Ray","color":"#556677","description":""}
        ],
        "scenes":[{"id":"s","title":"Gate","notes":"","heading":"","synopsis":"","status":"final",
            "castIds":["a","b"],"blocks":[{"id":"line","kind":"dialogue","speaker":"a","text":"Ray?",
              "meta":{"listener":"b","voice":"recorded","status":"final",
              "translations":{"de":{"text":"Ray?","status":"final"}}}}],"choices":[]}]
    })
}

fn original() -> Value {
    let mut p = target();
    p["id"] = json!("foreign");
    p["title"] = json!("Hidden project");
    p["scenes"][0]["notes"] = json!("Confidential scene notes");
    p["characters"] = json!([
        {"id":"a","name":"Scout","description":"Knows the river","color":"#103358",
         "profile":{"role":"Guide","age":"31","gender":"Female","occupation":"Excavator",
             "goals":"Return","conflict":"Owes the mayor","arc":"Redemption","aliases":"S",
             "personality":"Quiet","backstory":"Born here","voice":"Slow","actor":"Secret actor",
             "pronunciation":"One syllable","notes":"Secret notes",
             "fields":[{"name":" rank ","value":"5"},{"name":"Route","value":"East"}]}},
        {"id":"b","name":"Jules","description":"Pilot","color":"#004411","profile":{"notes":"Not selected"}}
    ]);
    p["relationships"] = json!([{"id":"link","from":"a","to":"b","label":"Partners",
        "description":"Shipmates","tone":"warm","turns":[{"id":"later","sceneId":"s",
        "label":"Friends","description":"Reunion","tone":"mixed"}]}]);
    p
}

fn pair(source: Value, destination: Value) -> Store {
    let mut db = Store::open(":memory:").unwrap();
    for project in [source, destination] {
        call(&mut db, "save", json!({"project":project}));
    }
    db
}

fn head(db: &mut Store, id: &str) -> Value {
    call(db, "get", json!({"id":id}))
}

fn selection(source: &str, target: &str, name: &str) -> Value {
    json!({"sourceId":source,"targetId":target,"name":name,"fields":[],
        "allowDuplicateName":false,"custom":[],"assetIds":[]})
}

fn transfer(items: Value) -> Value {
    json!({"id":"local","revision":1,"sourceId":"foreign","sourceRevision":1,
        "characters":items,"relationshipIds":[]})
}

fn request() -> Value {
    let mut req = transfer(json!([
        selection("b", "", "  Pilot  "),
        selection("a", "a", "")
    ]));
    req["characters"][1]["fields"] = json!(["description", "role", "color", "aliases", "age"]);
    req["characters"][1]["custom"] = json!([1, 0]);
    req["relationshipIds"] = json!(["link"]);
    req
}

fn rejected(db: &mut Store, req: Value, code: &str) {
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            db.call(action, req.clone()).unwrap_err().code(),
            code,
            "{action}"
        );
    }
}

#[test]
fn summaries_are_scoped_and_transfers_use_only_selected_details_and_new_local_ids() {
    let mut db = pair(original(), target());
    let old = head(&mut db, "local");
    let source = head(&mut db, "foreign");
    let brief = call(&mut db, SOURCE, json!({"id":"foreign","revision":1}));
    assert_eq!(
        brief,
        json!({"id":"foreign","title":source["title"],"revision":1,
        "characters":source["characters"],"relationships":[{"id":"link","from":"a","to":"b",
            "label":"Partners","tone":"warm","description":"Shipmates"}],"assets":[]})
    );
    let preview = call(&mut db, PREVIEW, request());
    assert_eq!(head(&mut db, "local"), old);
    assert_eq!(preview["project"]["revision"], 1);
    let applied = call(&mut db, APPLY, request());
    assert_eq!(head(&mut db, "foreign"), source);
    assert_eq!(head(&mut db, "local"), applied["project"]);
    assert_eq!(applied["project"]["revision"], 2);
    for output in [preview, applied] {
        let p = &output["project"];
        assert_eq!(p["scenes"], old["scenes"]);
        let new_id = &output["characterIds"][0];
        Uuid::parse_str(new_id.as_str().unwrap()).unwrap();
        assert_eq!(output["characterIds"], json!([new_id, "a"]));
        assert_eq!(
            p["characters"],
            json!([
                {"id":"a","name":"Renée","color":"#103358","description":"Knows the river",
                 "profile":{"actor":"Local actor","role":"Guide","age":"31","aliases":"S","fields":[
                     {"name":"Rank","value":"5"},{"name":"Local","value":"Keep"},{"name":"Route","value":"East"}]}},
                old["characters"][1],
                {"id":new_id,"name":"Pilot","description":"","color":"#004411"}
            ])
        );
        let link = &p["relationships"][0];
        Uuid::parse_str(link["id"].as_str().unwrap()).unwrap();
        assert_eq!(
            p["relationships"],
            json!([{"id":link["id"],"from":"a","to":new_id,
            "label":"Partners","description":"Shipmates","tone":"warm"}])
        );
        assert!(!output.to_string().contains("Hidden project"));
    }
    rejected(&mut db, request(), "conflict");
    assert_eq!(
        call(&mut db, "history", json!({"id":"local"}))
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let undo = call(
        &mut db,
        "restore",
        json!({"id":"local","revision":2,"fromRevision":1}),
    );
    assert_eq!(undo["characters"], old["characters"]);
    assert!(undo.get("relationships").is_none());
}

#[test]
fn explicit_counterparts_can_map_for_links_alone_and_keep_local_approvals() {
    let mut db = pair(original(), target());
    let mut req = transfer(json!([selection("b", "a", ""), selection("a", "b", "")]));
    rejected(&mut db, req.clone(), "invalid");
    req["relationshipIds"] = json!(["link"]);
    let saved = call(&mut db, APPLY, req.clone());
    let p = &saved["project"];
    assert_eq!(p["characters"], target()["characters"]);
    assert_eq!(p["scenes"], target()["scenes"]);
    assert_eq!(p["relationships"][0]["from"], "b");
    assert_eq!(p["relationships"][0]["to"], "a");
    req["revision"] = json!(2);
    rejected(&mut db, req, "invalid");

    let mut scalar = transfer(json!([selection("a", "a", "")]));
    scalar["revision"] = json!(2);
    scalar["characters"][0]["fields"] = json!([
        "role",
        "age",
        "gender",
        "aliases",
        "occupation",
        "goals",
        "conflict",
        "arc",
        "backstory",
        "personality",
        "voice",
        "pronunciation",
        "actor",
        "notes"
    ]);
    let updated = call(&mut db, APPLY, scalar.clone());
    let mut expected = original()["characters"][0]["profile"].clone();
    expected["fields"] = target()["characters"][0]["profile"]["fields"].clone();
    assert_eq!(updated["project"]["characters"][0]["profile"], expected);
    assert_eq!(updated["project"]["scenes"], target()["scenes"]);
    scalar["revision"] = json!(3);
    rejected(&mut db, scalar, "invalid");
}

#[test]
fn duplicate_names_require_explicit_consent_against_existing_and_new_characters() {
    let mut db = pair(original(), target());
    let mut req = transfer(json!([selection("a", "", " REne\u{301}E ")]));
    rejected(&mut db, req.clone(), "invalid");
    req["characters"][0]["allowDuplicateName"] = json!(true);
    let preview = call(&mut db, PREVIEW, req);
    assert_eq!(preview["project"]["characters"][2]["name"], "REne\u{301}E");
    let mut req = transfer(json!([
        selection("a", "", "  May "),
        selection("b", "", "MAY")
    ]));
    rejected(&mut db, req.clone(), "invalid");
    req["characters"][1]["allowDuplicateName"] = json!(true);
    let saved = call(&mut db, APPLY, req);
    assert_ne!(saved["characterIds"][0], saved["characterIds"][1]);
    assert_eq!(saved["project"]["characters"][2]["name"], "May");
}

#[test]
fn malformed_or_invalid_selections_cannot_partially_commit() {
    let mut db = pair(original(), target());
    let start = head(&mut db, "local");
    let row = selection("b", "", "Another");
    let mut missing = row.clone();
    missing
        .as_object_mut()
        .unwrap()
        .remove("allowDuplicateName");
    for invalid in [
        json!([]),
        json!([["b", "", "Another", false, [], [], []]]),
        json!([missing]),
        json!([row, row]),
        json!([row, selection("x", "", "Ghost")]),
        json!([selection("b", "a", ""), selection("a", "a", "")]),
    ] {
        rejected(&mut db, transfer(invalid), "invalid");
    }
    for (field, value) in [
        ("targetId", json!("unknown")),
        ("name", json!("Other")),
        ("allowDuplicateName", json!(true)),
        ("fields", json!(["portrait"])),
        ("fields", json!(["name"])),
        ("fields", json!(["notes", "notes"])),
        ("assetIds", json!(["x"])),
        ("custom", json!([0, 0])),
        ("custom", json!([-1])),
        ("custom", json!([2])),
        ("extra", json!("forged")),
    ] {
        let mut req = request();
        req["characters"][1][field] = value;
        rejected(&mut db, req, "invalid");
    }
    for (field, value) in [
        ("sourceId", json!("local")),
        ("relationshipIds", json!(["link", "link"])),
        ("relationshipIds", json!(["missing"])),
        ("characters", json!([row])),
        ("project", target()),
        ("author", json!("spoofed")),
    ] {
        let mut req = request();
        req[field] = value;
        rejected(&mut db, req, "invalid");
    }
    for (field, value) in [
        ("fields", json!(["color"])),
        ("name", json!(" ")),
        ("name", json!("a\nb")),
    ] {
        let mut req = request();
        req["characters"][0][field] = value;
        rejected(&mut db, req, "invalid");
    }
    assert!(db.call(SOURCE, json!(["foreign", 1])).is_err());
    assert!(
        db.call(SOURCE, json!({"id":"foreign","revision":1,"text":"Other"}))
            .is_err()
    );
    assert_eq!(head(&mut db, "local"), start);
}

#[test]
fn ambiguous_custom_fields_and_repeated_relationships_fail_closed() {
    for source_ambiguous in [false, true] {
        let mut src = original();
        let mut dst = target();
        let side = if source_ambiguous { &mut src } else { &mut dst };
        side["characters"][0]["profile"]["fields"][1]["name"] = json!(" RANK ");
        rejected(&mut pair(src, dst), request(), "invalid");
    }
    let mut dst = target();
    dst["relationships"] =
        json!([{"id":"edge","from":"a","to":"b","label":" PARTNERS ","description":""}]);
    let mut req = request();
    req["characters"][0] = selection("b", "b", "");
    rejected(&mut pair(original(), dst), req, "invalid");
    let mut src = original();
    src["characters"][0]["profile"]["role"] = json!("  ");
    rejected(&mut pair(src, target()), request(), "invalid");
}

#[test]
fn both_heads_must_remain_current_and_active() {
    for id in ["foreign", "local"] {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("store.db");
        let mut db = Store::open(&path).unwrap();
        for project in [original(), target()] {
            call(&mut db, "save", json!({"project":project}));
        }
        let mut concurrent = Store::open(&path).unwrap();
        call(&mut db, PREVIEW, request());
        let mut changed = head(&mut concurrent, id);
        changed["title"] = json!("Rewritten");
        call(&mut concurrent, "save", json!({"project":changed}));
        rejected(&mut db, request(), "conflict");
        assert_eq!(
            db.call(SOURCE, json!({"id":id,"revision":1}))
                .unwrap_err()
                .code(),
            "conflict"
        );
        call(&mut concurrent, "archive", json!({"id":id,"revision":2}));
        rejected(&mut db, request(), "not_found");
        assert_eq!(
            db.call(SOURCE, json!({"id":id,"revision":3}))
                .unwrap_err()
                .code(),
            "not_found"
        );
    }
}

fn image(index: u8) -> Value {
    let data = [b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".as_slice(), &[index]].concat();
    json!({"mime":"image/png","base64":STANDARD.encode(data)})
}

fn asset(mut upload: Value, id: &str, name: &str, caption: &str) -> Value {
    upload["id"] = json!(id);
    upload["name"] = json!(name);
    upload["description"] = json!(caption);
    upload
}

fn with_portrait(file: Value) -> Value {
    let mut src = original();
    src["assets"] = json!([asset(file, "portrait", "face.png", "Front")]);
    src["characters"][0]["profile"]["portrait"] = json!("portrait");
    src
}

fn portrait_request() -> Value {
    let mut req = transfer(json!([selection("a", "a", "")]));
    req["characters"][0]["fields"] = json!(["portrait"]);
    req
}

#[test]
fn media_copies_dedupe_only_identical_metadata_and_survive_portable_export() {
    let mut db = Store::open(":memory:").unwrap();
    let mut upload = |index| call(&mut db, "putAsset", image(index));
    let face = upload(1);
    let mut src = with_portrait(face.clone());
    src["assets"].as_array_mut().unwrap().extend([
        asset(face.clone(), "identical", "face.png", "Front"),
        asset(face.clone(), "renamed", "flight.png", "Front"),
        asset(face.clone(), "caption", "face.png", "Pilot"),
        asset(upload(2), "different", "face.png", "Front"),
        asset(upload(3), "private", "other.png", "Unlinked"),
    ]);
    src["characters"][0]["profile"]["assetIds"] =
        json!(["identical", "renamed", "caption", "different"]);
    src["characters"][1]["profile"]["portrait"] = json!("portrait");
    let mut dst = target();
    dst["assets"] = json!([
        asset(upload(4), "portrait", "old.png", "Original"),
        asset(face, "local-id", "face.png", "Front")
    ]);
    dst["characters"][0]["profile"]["portrait"] = json!("portrait");
    dst["characters"][0]["profile"]["assetIds"] = json!(["portrait"]);
    for project in [&src, &dst] {
        call(&mut db, "save", json!({"project":project}));
    }
    let brief = call(&mut db, SOURCE, json!({"id":"foreign","revision":1}));
    assert_eq!(brief["assets"].as_array().unwrap().len(), 5);
    assert!(!brief.to_string().contains("Unlinked"));
    let mut req = portrait_request();
    for invalid in [
        json!(["private"]),
        json!(["portrait"]),
        json!(["identical", "identical"]),
    ] {
        req["characters"][0]["assetIds"] = invalid;
        rejected(&mut db, req.clone(), "invalid");
    }
    req["characters"][0]["assetIds"] = src["characters"][0]["profile"]["assetIds"].clone();
    let mut extra = selection("b", "", "Passenger");
    extra["fields"] = json!(["portrait"]);
    req["characters"].as_array_mut().unwrap().push(extra);
    for action in [PREVIEW, APPLY] {
        let output = call(&mut db, action, req.clone());
        let p = &output["project"];
        assert_eq!(p["assets"].as_array().unwrap().len(), 5);
        assert_eq!(p["assets"][0], dst["assets"][0]);
        assert_eq!(p["assets"][1], dst["assets"][1]);
        let profile = &p["characters"][0]["profile"];
        assert_eq!(profile["portrait"], "local-id");
        assert_eq!(
            p["characters"][2]["profile"],
            json!({"portrait":"local-id"})
        );
        assert_eq!(
            profile["assetIds"],
            json!([
                "portrait",
                "local-id",
                p["assets"][2]["id"],
                p["assets"][3]["id"],
                p["assets"][4]["id"]
            ])
        );
        for i in 2..=4 {
            let mut item = p["assets"][i].clone();
            Uuid::parse_str(item["id"].as_str().unwrap()).unwrap();
            item["id"] = src["assets"][i]["id"].clone();
            assert_eq!(item, src["assets"][i]);
        }
    }
    let p = head(&mut db, "local");
    let mut repeat = portrait_request();
    repeat["revision"] = json!(2);
    repeat["characters"][0]["assetIds"] = req["characters"][0]["assetIds"].clone();
    rejected(&mut db, repeat, "invalid");
    call(&mut db, "archive", json!({"id":"foreign","revision":1}));
    let text = call(&mut db, "export", json!({"format":"json","project":p}));
    let mut portable = Store::open(":memory:").unwrap();
    let project = call(
        &mut portable,
        "import",
        json!({"format":"json","text":text}),
    );
    for file in p["assets"].as_array().unwrap() {
        let data = call(&mut db, "getAsset", json!({"hash":file["hash"]}));
        assert_eq!(call(&mut portable, "putAsset", data)["hash"], file["hash"]);
    }
    let imported = call(&mut portable, "save", json!({"project":project}));
    for key in ["characters", "assets", "scenes"] {
        assert_eq!(imported[key], p[key]);
    }
}

#[test]
fn original_bytes_are_checked_again_even_after_preview() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("store.db");
    let mut db = Store::open(&path).unwrap();
    let source = with_portrait(call(&mut db, "putAsset", image(1)));
    call(&mut db, "save", json!({"project":source}));
    let before = call(&mut db, "save", json!({"project":target()}));
    call(&mut db, PREVIEW, portrait_request());
    let conn = Connection::open(&path).unwrap();
    conn.execute("UPDATE media SET data = zeroblob(length(data))", [])
        .unwrap();
    rejected(&mut db, portrait_request(), "storage");
    assert_eq!(head(&mut db, "local"), before);
}

const OWNER: usize = 0;
const LOCAL: usize = 1;
const EDITOR: usize = 2;
const REVIEWER: usize = 3;

fn directory() -> Vec<Account> {
    ["Writer", "Local", "Guest", "Reader", "Admin"]
        .into_iter()
        .enumerate()
        .map(|(i, name)| Account {
            username: name.into(),
            display_name: name.into(),
            role: match i {
                REVIEWER => Role::Reviewer,
                4 => Role::Admin,
                _ => Role::Editor,
            },
        })
        .collect()
}

fn managed(db: &mut Store, user: usize, action: &str, data: Value) -> Result<Value, Error> {
    let users = directory();
    db.managed_call(&users[user], &users, action, data)
}

fn share(db: &mut Store, id: &str, owner: usize, grant: Option<&str>) {
    let acl = managed(db, owner, "projectAccess", json!({"id":id})).unwrap();
    let mut members = vec![json!({"username":"Reader","access":"reviewer"})];
    if let Some(access) = grant {
        members.push(json!({"username":"Guest","access":access}));
    }
    managed(
        db,
        owner,
        "updateProjectAccess",
        json!({"id":id,"version":acl["version"],
        "owner":directory()[owner].username,"members":members}),
    )
    .unwrap();
}

fn blocked(db: &mut Store, user: usize, action: &str, payload: Value) {
    assert_eq!(
        managed(db, user, action, payload).unwrap_err().code(),
        "forbidden",
        "{action}"
    );
}

#[test]
fn both_live_editor_grants_required_and_only_saved_media_becomes_independent() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("store.db");
    let mut db = Store::open(&path).unwrap();
    db.enable_project_access().unwrap();
    let mut other = Store::open(&path).unwrap();
    let face = managed(&mut db, OWNER, "putAsset", image(1)).unwrap();
    let secret = managed(&mut db, OWNER, "putAsset", image(2)).unwrap();
    let key = json!({"hash":face["hash"]});
    let private = json!({"hash":secret["hash"]});
    let mut src = with_portrait(face);
    src["assets"]
        .as_array_mut()
        .unwrap()
        .push(asset(secret, "private", "Old.png", "Draft"));
    src["characters"][1]["profile"]["assetIds"] = json!(["private"]);
    managed(&mut db, OWNER, "save", json!({"project":src})).unwrap();
    let before = managed(&mut db, LOCAL, "save", json!({"project":target()})).unwrap();
    let read = json!({"id":"foreign","revision":1});
    share(&mut other, "local", LOCAL, Some("editor"));
    share(&mut other, "foreign", OWNER, Some("reviewer"));
    for who in [LOCAL, EDITOR, REVIEWER] {
        blocked(&mut db, who, SOURCE, read.clone());
        blocked(&mut db, who, PREVIEW, portrait_request());
        blocked(&mut db, who, APPLY, portrait_request());
    }
    share(&mut other, "foreign", OWNER, Some("editor"));
    managed(&mut db, EDITOR, SOURCE, read.clone()).unwrap();
    managed(&mut db, EDITOR, PREVIEW, portrait_request()).unwrap();
    assert_eq!(
        managed(&mut db, LOCAL, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    share(&mut other, "foreign", OWNER, None);
    blocked(&mut db, EDITOR, APPLY, portrait_request());
    share(&mut other, "foreign", OWNER, Some("editor"));
    share(&mut other, "local", LOCAL, Some("reviewer"));
    blocked(&mut db, EDITOR, PREVIEW, portrait_request());
    blocked(&mut db, EDITOR, APPLY, portrait_request());
    share(&mut other, "local", LOCAL, Some("editor"));
    for data in [
        json!(["local", 1, "foreign", 1, [], []]),
        json!({"id":"local","sourceId":["foreign"]}),
    ] {
        assert_eq!(
            managed(&mut db, EDITOR, APPLY, data).unwrap_err().code(),
            "invalid"
        );
    }

    // Fail after revision/author writes to check rollback of all tables.
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER reject_copy BEFORE INSERT ON project_media
        WHEN NEW.project_id='local' BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert_eq!(
        managed(&mut db, EDITOR, APPLY, portrait_request())
            .unwrap_err()
            .code(),
        "storage"
    );
    conn.execute_batch("DROP TRIGGER reject_copy").unwrap();
    assert_eq!(
        managed(&mut db, LOCAL, "get", json!({"id":"local"})).unwrap(),
        before
    );
    assert_eq!(
        managed(&mut db, LOCAL, "getAsset", key.clone())
            .unwrap_err()
            .code(),
        "not_found"
    );
    let res = managed(&mut db, EDITOR, APPLY, portrait_request()).unwrap();
    assert_eq!(res["project"]["revision"], 2);
    let history = managed(&mut db, LOCAL, "history", json!({"id":"local"})).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 2);
    assert_eq!(
        history[0]["author"],
        json!({"kind":"account","username":"Guest","displayName":"Guest"})
    );
    assert_eq!(history[0]["operation"], "save");
    managed(&mut other, OWNER, "archive", read.clone()).unwrap();
    blocked(&mut db, OWNER, SOURCE, read);
    blocked(&mut db, EDITOR, PREVIEW, portrait_request());
    assert_eq!(managed(&mut db, LOCAL, "getAsset", key).unwrap(), image(1));
    assert_eq!(
        managed(&mut db, LOCAL, "getAsset", private)
            .unwrap_err()
            .code(),
        "not_found"
    );
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM media_uploads WHERE username <> 'Writer'",
            [],
            |row| row.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn workspace_reviewers_cannot_access_cast_transfers() {
    let mut db = pair(original(), target());
    let accounts = directory();
    for (action, req) in [
        (SOURCE, json!({"id":"foreign","revision":1})),
        (PREVIEW, request()),
        (APPLY, request()),
    ] {
        assert_eq!(
            db.workspace_call(Some(&accounts[REVIEWER]), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.workspace_call(None, action, req).unwrap();
    }
    assert_eq!(head(&mut db, "local")["revision"], 2);
}

#[test]
fn count_and_combined_project_limits_are_checked_before_commit() {
    let mut src = original();
    let mut items = Vec::new();
    for i in 0..=500 {
        let id = format!("new-{i}");
        src["characters"].as_array_mut().unwrap().push(json!({
            "id":id,"name":id,"description":"","color":"#010101"
        }));
        items.push(selection(&id, "", &id));
    }
    let mut db = pair(src, target());
    rejected(&mut db, transfer(json!(items)), "invalid");
    items.pop();
    let preview = call(&mut db, PREVIEW, transfer(json!(items)));
    assert_eq!(preview["characterIds"].as_array().unwrap().len(), 500);
    let mut src = original();
    let mut dst = target();
    src["characters"][0]["description"] = json!("a".repeat(4 * 1024 * 1024));
    dst["scenes"][0]["notes"] = json!("b".repeat(4 * 1024 * 1024));
    let mut db = pair(src, dst);
    rejected(&mut db, request(), "invalid");
    assert_eq!(head(&mut db, "local")["revision"], 1);
}

#[test]
fn selected_media_budget_charges_each_original_once_before_reading_blobs() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("store.db");
    let mut db = Store::open(&path).unwrap();
    call(&mut db, "save", json!({"project":target()}));
    let mut src = call(&mut db, "save", json!({"project":original()}));
    // Install metadata only. At the exact budget, file verification should
    // fail for missing originals. Over budget, fail before any file lookup.
    let mut ids = Vec::new();
    let mut files = Vec::new();
    for n in 0..34 {
        let id = format!("photo-{n}");
        let hash = format!("{:064x}", if n == 32 { 0 } else { n });
        let bytes = if n == 33 { 1 } else { 4 * 1024 * 1024 };
        files.push(json!({"id":id,"hash":hash,"mime":"image/png","bytes":bytes,
            "name":id,"description":""}));
        ids.push(id);
    }
    src["characters"][0]["profile"]["assetIds"] = json!(ids);
    src["assets"] = json!(files);
    let data = miniz_oxide::deflate::compress_to_vec_zlib(src.to_string().as_bytes(), 3);
    Connection::open(path)
        .unwrap()
        .execute(
            "UPDATE revisions SET document=?1 WHERE id='foreign'",
            [data],
        )
        .unwrap();
    let mut req = transfer(json!([selection("a", "a", "")]));
    req["characters"][0]["assetIds"] = json!(ids);
    rejected(&mut db, req.clone(), "invalid");
    ids.pop();
    req["characters"][0]["assetIds"] = json!(ids);
    rejected(&mut db, req, "not_found");
}

#[test]
fn cast_library_accepts_both_storage_modes_and_replays_committed_ids() {
    for from_paged in [false, true] {
        for to_paged in [false, true] {
            let mut db = Store::open(":memory:").unwrap();
            for (project, paged) in [(original(), from_paged), (target(), to_paged)] {
                call(
                    &mut db,
                    if paged { "createPagedScript" } else { "save" },
                    json!({"project":project}),
                );
            }
            let brief = call(&mut db, SOURCE, json!({"id":"foreign","revision":1}));
            assert_eq!(brief["characters"], original()["characters"]);
            assert!(!brief.to_string().contains("Confidential scene notes"));
            assert!(brief["relationships"][0].get("turns").is_none());
            let mut req = request();
            req["paged"] = json!(!to_paged);
            rejected(&mut db, req.clone(), "conflict");
            req["paged"] = json!(to_paged);
            let preview = call(&mut db, PREVIEW, req.clone());
            assert_eq!(preview["project"]["revision"], 1);
            if to_paged {
                req["requestId"] = json!(Uuid::new_v4().to_string());
                let target = call(
                    &mut db,
                    "scriptCopyTarget",
                    json!({"id":"local","revision":1,"kind":"cast"}),
                );
                assert_eq!(target["characters"].as_array().unwrap().len(), 2);
                assert_eq!(preview["project"]["scenes"], json!([]));
                assert!(!preview.to_string().contains("Ray?"));
            }
            let result = call(&mut db, APPLY, req.clone());
            let p = &result["project"];
            assert_eq!(p["revision"], 2);
            assert_eq!(p["characters"][0]["profile"]["aliases"], "S");
            assert_eq!(p["characters"][0]["profile"]["actor"], "Local actor");
            assert_eq!(p["relationships"][0]["to"], result["characterIds"][0]);
            assert_eq!(result["characterIds"][1], "a");
            if to_paged {
                assert_eq!(call(&mut db, APPLY, req.clone()), result);
                let mut other = req.clone();
                other["characters"][0]["name"] = json!("Another pilot");
                assert_eq!(db.call(APPLY, other).unwrap_err().code(), "conflict");
                let doc = call(&mut db, "compactScript", json!({"id":"local","revision":2}));
                assert_eq!(doc["characters"], p["characters"]);
                assert_eq!(db.call(APPLY, req).unwrap_err().code(), "conflict");
            }
            assert_eq!(head(&mut db, "local")["scenes"], target()["scenes"]);
            assert_eq!(
                call(&mut db, SOURCE, json!({"id":"foreign","revision":1})),
                brief
            );
        }
    }
}
