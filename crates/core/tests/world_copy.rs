use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Account, Error, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::fmt::Write;
use uuid::Uuid;

const SOURCE: &str = "worldCopySource";
const PREVIEW: &str = "worldCopyPreview";
const APPLY: &str = "worldCopyApply";

fn call(db: &mut Store, action: &str, data: Value) -> Value {
    db.call(action, data)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn save(db: &mut Store, project: Value) -> Value {
    call(db, "save", json!({"project":project}))
}

fn head(db: &mut Store, id: &str) -> Value {
    call(db, "get", json!({"id":id}))
}

fn pair(source: Value, destination: Value) -> Store {
    let mut db = Store::open(":memory:").unwrap();
    save(&mut db, source);
    save(&mut db, destination);
    db
}

fn rejected(db: &mut Store, plan: Value, code: &str) {
    for action in [PREVIEW, APPLY] {
        assert_eq!(
            db.call(action, plan.clone()).unwrap_err().code(),
            code,
            "{action}"
        );
    }
}

fn base(id: &str) -> Value {
    json!({
        "id":id,"title":id,"revision":0,"updatedAt":0,
        "characters":[{"id":id,"name":"Lee","description":"Confidential casting note","color":"#007799"}],
        "storylines":[{"id":id,"title":"Rescue","color":"#007799","summary":"","status":"draft","beats":[]}],
        "variables":[{"id":id,"name":"Trust","description":"","initial":0,"kind":"switch"}],
        "scenes":[{"id":id,"title":"Dock","heading":"INT. DOCK - NIGHT","synopsis":"",
            "notes":"Director only","status":"final","choices":[],
            "blocks":[{"id":"line","kind":"dialogue","speaker":id,"text":"Watch the current.",
                "meta":{"voice":"recorded","status":"final","translations":{"de":{"text":"Achtung.","status":"final"}}}}]}]
    })
}

fn entry(id: &str, template: &str, name: &str) -> Value {
    json!({"id":id,"templateId":template,"name":name,"description":"","aliases":"",
        "tags":"","status":"final","values":{},"links":[],"assetIds":[]})
}

fn source() -> Value {
    let mut p = base("source");
    p["locations"] = json!([{"id":"bank","name":"Landing","description":"Below the lock"}]);
    p["world"] = json!({
        "templates":[{"id":"props","name":"Objects","color":"#345678","fields":[
            {"id":"tag","name":"Number","kind":"text"},
            {"id":"story","name":"History","kind":"paragraph"},
            {"id":"price","name":"Price","kind":"number"},
            {"id":"wet","name":"Wet","kind":"switch"},
            {"id":"where","name":"Origin","kind":"list","options":[
                {"id":"red","name":"Café"},{"id":"green","name":"Canal"}]},
            {"id":"secret","name":"Internal","kind":"text"}]}],
        "entries":[entry("a","props","Lantern"),entry("b","props","Key")]
    });
    let items = &mut p["world"]["entries"];
    items[0]["description"] = json!("Handmade brass lamp");
    items[0]["aliases"] = json!("Lamp");
    items[0]["tags"] = json!("nautical, night");
    items[0]["values"] = json!({"tag":"L-41","story":"At low tide.\nFound by Lee.","price":0,
        "wet":false,"where":"red","secret":"Do not transfer"});
    items[0]["links"] = json!([
        {"kind":"entry","target":"b","label":"Opened with"},
        {"kind":"location","target":"bank","label":"Kept at"},
        {"kind":"character","target":"source","label":"Held by"},
        {"kind":"scene","target":"source","label":"Appears in"},
        {"kind":"storyline","target":"source","label":"Important to"},
        {"kind":"variable","target":"source","label":"Depends on"}
    ]);
    items[1]["links"] = json!([{"kind":"entry","target":"a","label":"Opens"}]);
    p
}

fn destination() -> Value {
    let mut p = base("local");
    p["locations"] = json!([{"id":"bank","name":"Shipyard","description":"Local location"}]);
    p["scenes"][0]["locationId"] = json!("bank");
    p["world"] = json!({
        "templates":[{"id":"existing","name":"Equipment","color":"#004499","fields":[
            {"id":"label","name":"Mark","kind":"paragraph"},
            {"id":"text","name":"Story","kind":"text"},
            {"id":"cost","name":"Cost","kind":"number"},
            {"id":"damp","name":"Damp","kind":"switch"},
            {"id":"place","name":"Origin","kind":"list","options":[
                {"id":"red","name":"Canal"},{"id":"blue","name":" CAFE\u{301} "}]},
            {"id":"secret","name":"Locked","kind":"text"}]}],
        "entries":[entry("a","existing","Beacon"),entry("b","existing","Spare")]
    });
    let first = &mut p["world"]["entries"][0];
    first["aliases"] = json!("Preserved");
    first["values"] = json!({"cost":9,"damp":true,"place":"red","secret":"Keep this"});
    first["links"] = json!([{"kind":"scene","target":"local","label":"Local scene"}]);
    p
}

fn record(id: &str, to: &str, name: &str) -> Value {
    json!({"id":id,"targetId":to,"name":name,"properties":[],"fields":[],"assetIds":[],"links":[]})
}

fn location(id: &str, to: &str, name: &str) -> Value {
    json!({"id":id,"targetId":to,"name":name,"description":false,"map":false,"assetIds":[]})
}

fn plan() -> Value {
    json!({"id":"local","revision":1,"sourceId":"source","sourceRevision":1,
        "templates":[],"entries":[],"locations":[]})
}

fn fresh() -> Value {
    let mut p = plan();
    p["templates"] = json!([{"id":"props","targetId":"","name":"  Props  ","fields":[]}]);
    p["entries"] = json!([record("b", "", "Spare"), record("a", "", " Signal ")]);
    p["locations"] = json!([location("bank", "", " Jetty ")]);
    p["locations"][0]["description"] = json!(true);
    let lamp = &mut p["entries"][1];
    lamp["properties"] = json!(["description", "aliases", "tags"]);
    lamp["fields"] = json!(["tag", "story", "price", "wet", "where"]);
    lamp["links"] = json!([
        {"index":0,"targetId":""},{"index":1,"targetId":""},
        {"index":2,"targetId":"local"},{"index":3,"targetId":"local"},
        {"index":4,"targetId":"local"},{"index":5,"targetId":"local"}
    ]);
    p["entries"][0]["links"] = json!([{"index":0,"targetId":""}]);
    p
}

fn update() -> Value {
    let mut req = plan();
    req["templates"] = json!([{"id":"props","targetId":"existing","name":"","fields":[
        {"id":"tag","targetId":"label"},{"id":"story","targetId":"text"},
        {"id":"price","targetId":"cost"},{"id":"wet","targetId":"damp"},
        {"id":"where","targetId":"place"},{"id":"secret","targetId":"secret"}]}]);
    req["entries"] = json!([record("a", "a", ""), record("b", "b", "")]);
    let row = &mut req["entries"][0];
    row["properties"] = json!(["description", "tags"]);
    row["fields"] = json!(["tag", "story", "price", "wet", "where"]);
    row["links"] = json!([{"index":0,"targetId":""},{"index":1,"targetId":""}]);
    req["locations"] = json!([location("bank", "bank", "")]);
    req
}

fn by_id<'a>(rows: &'a Value, id: &Value) -> &'a Value {
    rows.as_array()
        .unwrap()
        .iter()
        .find(|r| r["id"] == *id)
        .unwrap()
}

#[test]
fn scoped_summary_can_read_history_without_transferring_from_a_stale_head() {
    let mut origin = source();
    origin["characters"].as_array_mut().unwrap().push(json!({
        "id":"other","name":"Unrelated","color":"#000000","description":"No links"
    }));
    let mut db = pair(origin, base("local"));
    let old = call(&mut db, SOURCE, json!({"id":"source","revision":1}));
    assert_eq!(old["world"], source()["world"]);
    assert_eq!(old["locations"], source()["locations"]);
    let targets = old["targets"].as_array().unwrap();
    assert_eq!(targets.len(), 4);
    for (kind, name) in [
        ("character", "Lee"),
        ("scene", "Dock"),
        ("variable", "Trust"),
        ("storyline", "Rescue"),
    ] {
        assert!(targets.contains(&json!({"kind":kind,"target":"source","name":name})));
    }
    for value in [
        "Director only",
        "Unrelated",
        "Confidential casting note",
        "Watch the current.",
    ] {
        assert!(!old.to_string().contains(value));
    }
    let empty = call(&mut db, SOURCE, json!({"id":"local","revision":1}));
    assert_eq!(
        empty,
        json!({"id":"local","title":"local","revision":1,"world":{"entries":[],"templates":[]},"locations":[],"targets":[],"assets":[]})
    );
    let mut edited = head(&mut db, "source");
    edited["characters"][0]["name"] = json!("Lou");
    edited["world"]["entries"][0]["name"] = json!("Revised prop");
    edited["locations"][0]["description"] = json!("Moved");
    save(&mut db, edited);
    let req = json!({"id":"source","revision":2});
    let now = call(&mut db, SOURCE, req.clone());
    assert_eq!(now["revision"], 2);
    assert_eq!(now["world"]["entries"][0]["name"], "Revised prop");
    assert!(
        now["targets"]
            .as_array()
            .unwrap()
            .contains(&json!({"kind":"character","target":"source","name":"Lou"}))
    );
    let past = call(
        &mut db,
        SOURCE,
        json!({"id":"source","revision":2,"atRevision":1}),
    );
    assert_eq!(past, old);
    for value in [json!(-1), json!(0), json!(3), json!(null), json!("1")] {
        let mut bad = req.clone();
        bad["atRevision"] = value;
        assert_eq!(db.call(SOURCE, bad).unwrap_err().code(), "invalid");
    }
    assert_eq!(
        db.call(SOURCE, json!({"id":"source","revision":1,"atRevision":1}))
            .unwrap_err()
            .code(),
        "conflict"
    );
    rejected(&mut db, fresh(), "conflict");
}

#[test]
fn fresh_ids_rewire_cycles_and_external_links_without_changing_script_or_source() {
    let mut db = pair(source(), destination());
    let original = head(&mut db, "source");
    let before = head(&mut db, "local");
    let preview = call(&mut db, PREVIEW, fresh());
    assert_eq!(head(&mut db, "local"), before);
    assert_eq!(preview["project"]["revision"], 1);
    let saved = call(&mut db, APPLY, fresh());
    assert_eq!(head(&mut db, "source"), original);
    assert_eq!(head(&mut db, "local"), saved["project"]);
    assert_eq!(saved["project"]["revision"], 2);
    for result in [preview, saved] {
        let p = &result["project"];
        assert_eq!(p["scenes"], before["scenes"]);
        assert_eq!(p["characters"], before["characters"]);
        assert_eq!(p["world"]["entries"][0], before["world"]["entries"][0]);
        assert_eq!(p["locations"][0], before["locations"][0]);
        assert!(!p.to_string().contains("Do not transfer"));
        let id = &result["templateIds"][0];
        let key = &result["entryIds"][0];
        let lamp = &result["entryIds"][1];
        let place = &result["locationIds"][0];
        for v in [id, key, lamp, place] {
            Uuid::parse_str(v.as_str().unwrap()).unwrap();
        }
        let world = &p["world"];
        let schema = by_id(&world["templates"], id);
        assert_eq!(schema["name"], "Props");
        assert_eq!(schema["color"], "#345678");
        let fields = schema["fields"].as_array().unwrap();
        assert_eq!(fields.len(), 6);
        let mut expected = json!({});
        for (i, f) in fields.iter().enumerate() {
            let src = &original["world"]["templates"][0]["fields"][i];
            let field_id = f["id"].as_str().unwrap();
            Uuid::parse_str(field_id).unwrap();
            assert_eq!(f["name"], src["name"]);
            assert_eq!(f["kind"], src["kind"]);
            if f["kind"] == "list" {
                assert_eq!(f["options"].as_array().unwrap().len(), 2);
                for (j, option) in f["options"].as_array().unwrap().iter().enumerate() {
                    Uuid::parse_str(option["id"].as_str().unwrap()).unwrap();
                    assert_eq!(option["name"], src["options"][j]["name"]);
                }
                expected[field_id] = f["options"][0]["id"].clone();
            } else if src["id"] != "secret" {
                expected[field_id] =
                    original["world"]["entries"][0]["values"][src["id"].as_str().unwrap()].clone();
            }
        }
        let a = by_id(&world["entries"], lamp);
        let b = by_id(&world["entries"], key);
        assert_eq!(a["name"], "Signal");
        assert_eq!(b["name"], "Spare");
        assert_eq!(a["templateId"], *id);
        assert_eq!(b["templateId"], *id);
        assert_eq!(a["status"], "draft");
        assert_eq!(b["status"], "draft");
        assert_eq!(a["values"], expected);
        assert_eq!(a["aliases"], "Lamp");
        assert_eq!(a["tags"], "nautical, night");
        assert_eq!(a["description"], "Handmade brass lamp");
        assert_eq!(
            a["links"],
            json!([
                {"kind":"entry","target":key,"label":"Opened with"},
                {"kind":"location","target":place,"label":"Kept at"},
                {"kind":"character","target":"local","label":"Held by"},
                {"kind":"scene","target":"local","label":"Appears in"},
                {"kind":"storyline","target":"local","label":"Important to"},
                {"kind":"variable","target":"local","label":"Depends on"}
            ])
        );
        assert_eq!(
            b["links"],
            json!([{"kind":"entry","target":lamp,"label":"Opens"}])
        );
        let jetty = by_id(&p["locations"], place);
        assert_eq!(jetty["name"], "Jetty");
        assert_eq!(jetty["description"], "Below the lock");
    }
    rejected(&mut db, fresh(), "conflict");
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"local","revision":2,"fromRevision":1}),
    );
    assert_eq!(restored["world"], before["world"]);
    assert_eq!(restored["locations"], before["locations"]);
    assert_eq!(restored["scenes"], before["scenes"]);
}

#[test]
fn existing_schema_uses_explicit_mappings_and_option_labels_and_demotes_only_changed_records() {
    let mut db = pair(source(), destination());
    let old = head(&mut db, "local");
    let mut expected = old["world"].clone();
    let a = &mut expected["entries"][0];
    a["description"] = json!("Handmade brass lamp");
    a["tags"] = json!("nautical, night");
    a["values"] = json!({"cost":0,"damp":false,"label":"L-41","text":"At low tide.\nFound by Lee.",
        "place":"blue","secret":"Keep this"});
    a["status"] = json!("review");
    a["links"].as_array_mut().unwrap().extend([
        json!({"kind":"entry","target":"b","label":"Opened with"}),
        json!({"kind":"location","target":"bank","label":"Kept at"}),
    ]);
    for action in [PREVIEW, APPLY] {
        let result = call(&mut db, action, update());
        assert_eq!(result["templateIds"], json!(["existing"]));
        assert_eq!(result["entryIds"], json!(["a", "b"]));
        assert_eq!(result["locationIds"], json!(["bank"]));
        let p = &result["project"];
        assert_eq!(p["world"], expected);
        assert_eq!(p["locations"], old["locations"]);
        assert_eq!(p["scenes"], old["scenes"]);
    }
    let mut repeat = update();
    repeat["revision"] = json!(2);
    rejected(&mut db, repeat.clone(), "invalid"); // Already linked.
    repeat["entries"][0]["links"] = json!([]);
    rejected(&mut db, repeat.clone(), "invalid"); // No changes.
    let mut approved = head(&mut db, "local");
    approved["world"]["entries"][0]["status"] = json!("final");
    save(&mut db, approved);
    repeat["revision"] = json!(3);
    repeat["locations"][0]["description"] = json!(true);
    let result = call(&mut db, APPLY, repeat);
    let p = &result["project"];
    assert_eq!(p["locations"][0]["name"], "Shipyard");
    assert_eq!(p["locations"][0]["description"], "Below the lock");
    assert_eq!(p["world"]["entries"][0]["status"], "final");
}

#[test]
fn isolated_template_and_location_copies_do_not_pull_in_other_records() {
    let mut db = pair(source(), base("local"));
    let mut only = plan();
    only["locations"] = fresh()["locations"].clone();
    let first = call(&mut db, APPLY, only);
    assert!(first["project"].get("world").is_none());
    assert_eq!(first["project"]["locations"][0]["name"], "Jetty");
    let mut schema = plan();
    schema["revision"] = json!(2);
    schema["templates"] = fresh()["templates"].clone();
    let saved = call(&mut db, APPLY, schema);
    assert_eq!(saved["project"]["world"]["entries"], json!([]));
    assert_eq!(
        saved["project"]["world"]["templates"][0]["fields"]
            .as_array()
            .unwrap()
            .len(),
        6
    );
    assert_eq!(saved["project"]["locations"], first["project"]["locations"]);
}

#[test]
fn rejects_partial_invalid_ambiguous_and_forged_requests_without_changing_either_revision() {
    let mut db = pair(source(), destination());
    let original = head(&mut db, "source");
    let before = head(&mut db, "local");
    rejected(&mut db, plan(), "invalid");
    rejected(
        &mut db,
        json!(["local", 1, "source", 1, [], [], []]),
        "invalid",
    );
    for bad in [
        json!(["source", 1]),
        json!({"id":"source","revision":1,"project":source()}),
    ] {
        assert_eq!(db.call(SOURCE, bad).unwrap_err().code(), "invalid");
    }
    for path in ["templates", "locations", "entries"] {
        let mut req = update();
        let dup = req[path][0].clone();
        req[path].as_array_mut().unwrap().push(dup);
        rejected(&mut db, req, "invalid");
    }
    for (path, bad) in [
        ("/sourceId", json!("local")),
        ("/templates", json!([])),
        ("/templates/0", json!(["props", "existing", "", []])),
        ("/templates/0/fields/0", json!(["tag", "label"])),
        ("/templates/0/name", json!("Rename a local schema")),
        ("/templates/0/fields/2/targetId", json!("damp")),
        ("/templates/0/fields/2/id", json!("missing")),
        ("/templates/0/fields/0/targetId", json!("text")),
        ("/templates/0/fields/0/id", json!("story")),
        ("/templates/0/fields", json!([])),
        ("/entries/0", json!(["a", "a", "", [], [], [], []])),
        ("/entries/0/name", json!("Rename a local record")),
        ("/entries/0/fields", json!(["wet", "wet"])),
        ("/entries/0/fields", json!(["missing"])),
        ("/entries/0/properties", json!(["status"])),
        ("/entries/0/properties", json!(["cover"])),
        ("/entries/0/properties", json!(["tags", "tags"])),
        ("/entries/0/assetIds", json!(["fictional"])),
        ("/entries/0/links/0", json!([0, ""])),
        ("/entries/0/links/0/index", json!(9)),
        ("/entries/0/links/1/index", json!(0)),
        ("/entries/0/links/0/targetId", json!("b")),
        ("/entries/0/links/1/targetId", json!("bank")),
        ("/entries/1/targetId", json!("a")),
        ("/entries/1/properties", json!(["description"])),
        ("/entries/1/fields", json!(["wet"])),
        (
            "/locations/0",
            json!(["bank", "bank", "", false, false, []]),
        ),
        ("/locations/0/map", json!(true)),
        ("/locations/0/name", json!("Rename a local location")),
        ("/locations/0/assetIds", json!(["missing"])),
        ("/locations/0/targetId", json!("missing")),
    ] {
        let mut req = update();
        *req.pointer_mut(path).unwrap() = bad;
        for action in [PREVIEW, APPLY] {
            assert_eq!(
                db.call(action, req.clone()).unwrap_err().code(),
                "invalid",
                "{action} {path}"
            );
        }
    }
    for (path, bad) in [
        ("/templates/0/name", json!(" EQUIPMENT ")),
        (
            "/templates/0/fields",
            json!([{"id":"wet","targetId":"damp"}]),
        ),
        ("/entries/0/name", json!("SIGNAL")),
        ("/locations/0/name", json!(" ShipYard ")),
        ("/entries/1/links/2/targetId", json!("")),
        ("/entries/1/links/3/targetId", json!("bank")),
        ("/entries/1/links/4/targetId", json!("source")),
        ("/locations", json!([])),
    ] {
        let mut req = fresh();
        *req.pointer_mut(path).unwrap() = bad;
        rejected(&mut db, req, "invalid");
    }
    for path in [
        "",
        "/templates/0",
        "/templates/0/fields/0",
        "/entries/0",
        "/entries/0/links/0",
        "/locations/0",
    ] {
        let mut req = update();
        req.pointer_mut(path).unwrap()["project"] = source();
        rejected(&mut db, req, "invalid");
    }
    let mut req = update();
    req["entries"].as_array_mut().unwrap().pop();
    rejected(&mut db, req, "invalid");
    let mut req = update();
    req["entries"][0]["links"] = json!([{"index":3,"targetId":"local"}]);
    rejected(&mut db, req, "invalid");
    assert_eq!(head(&mut db, "local"), before);
    assert_eq!(head(&mut db, "source"), original);
}

#[test]
fn missing_or_ambiguous_list_labels_only_block_selected_values() {
    for ambiguous in [false, true] {
        let mut local = destination();
        let field = &mut local["world"]["templates"][0]["fields"][4];
        if ambiguous {
            // Different encodings pass the legacy template validator but
            // resolve to the same spelling under transfer normalization.
            field["options"][0]["name"] = json!("Café");
        } else {
            field["options"][1]["name"] = json!("Railway");
        }
        let mut db = pair(source(), local);
        rejected(&mut db, update(), "invalid");
        let mut req = update();
        req["entries"][0]["fields"] = json!(["tag", "wet"]);
        let saved = call(&mut db, APPLY, req);
        let values = &saved["project"]["world"]["entries"][0]["values"];
        assert_eq!(values["place"], "red");
        assert_eq!(values["damp"], false);
    }
}

#[test]
fn either_head_changing_after_preview_blocks_apply_even_for_an_unrelated_change() {
    for id in ["local", "source"] {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("projects.db");
        let mut db = Store::open(&file).unwrap();
        save(&mut db, source());
        save(&mut db, destination());
        let mut other = Store::open(file).unwrap();
        call(&mut db, PREVIEW, update());
        let mut newer = head(&mut other, id);
        newer["scenes"][0]["notes"] = json!("Independent edit");
        save(&mut other, newer);
        let expected = head(&mut other, "local");
        rejected(&mut db, update(), "conflict");
        assert_eq!(head(&mut db, "local"), expected);
        call(&mut other, "archive", json!({"id":id,"revision":2}));
        let mut req = update();
        req[if id == "local" {
            "revision"
        } else {
            "sourceRevision"
        }] = json!(3);
        rejected(&mut db, req, "not_found");
        assert_eq!(
            db.call(SOURCE, json!({"id":id,"revision":3,"atRevision":1}))
                .unwrap_err()
                .code(),
            "not_found"
        );
    }
}

// One-pixel PNGs with distinct text chunks and identical dimensions.
fn image(index: u8) -> Value {
    let mut data=STANDARD.decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=").unwrap();
    let chunk = format!("tEXtTake\0{index}");
    let size = (chunk.len() as u32 - 4).to_be_bytes();
    let crc = crc32fast::hash(chunk.as_bytes()).to_be_bytes();
    data.splice(33..33, [&size[..], chunk.as_bytes(), &crc[..]].concat());
    json!({"mime":"image/png","base64":STANDARD.encode(data)})
}

fn file(blob: &Value, id: &str, description: &str) -> Value {
    let mut asset = blob.clone();
    asset["id"] = json!(id);
    asset["name"] = json!("Dock.png");
    asset["description"] = json!(description);
    asset
}

fn illustrated(map: &Value, detail: &Value, excluded: &Value) -> Value {
    let mut p = source();
    p["assets"] = json!([
        file(map, "cover", "Aerial"),
        file(map, "map", "Aerial"),
        file(map, "caption", "Annotations"),
        file(detail, "detail", "Lock"),
        file(excluded, "secret", "Unrelated file")
    ]);
    let first = &mut p["world"]["entries"][0];
    first["assetIds"] = json!(["cover", "detail", "caption"]);
    first["cover"] = json!("cover");
    p["locations"][0]["mapId"] = json!("map");
    p["locations"][0]["assetIds"] = json!(["detail", "caption"]);
    p
}

fn media_request() -> Value {
    let mut req = update();
    req["entries"][0]["properties"] = json!(["cover"]);
    req["entries"][0]["assetIds"] = json!(["detail", "caption"]);
    req["locations"][0]["map"] = json!(true);
    req["locations"][0]["assetIds"] = json!(["detail"]);
    req
}

#[test]
fn cover_and_map_use_local_asset_identity_and_round_trip_with_exact_original_bytes() {
    let mut db = Store::open(":memory:").unwrap();
    let map = call(&mut db, "putAsset", image(1));
    let detail = call(&mut db, "putAsset", image(2));
    let excluded = call(&mut db, "putAsset", image(3));
    let src = illustrated(&map, &detail, &excluded);
    save(&mut db, src);
    let mut local = destination();
    local["assets"] = json!([
        file(&map, "reuse", "Aerial"),
        file(&detail, "map", "Local caption")
    ]);
    local["locations"][0]["mapId"] = json!("map");
    local["world"]["entries"][0]["assetIds"] = json!(["map"]);
    local["world"]["entries"][0]["cover"] = json!("map");
    save(&mut db, local.clone());

    let brief = call(&mut db, SOURCE, json!({"id":"source","revision":1}));
    assert_eq!(brief["assets"].as_array().unwrap().len(), 4);
    assert!(!brief.to_string().contains("Unrelated file"));
    for (path, bad) in [
        ("/entries/0/assetIds", json!(["map"])),
        ("/entries/0/assetIds", json!(["detail", "detail"])),
        ("/locations/0/assetIds", json!(["cover"])),
        ("/locations/0/assetIds", json!(["secret"])),
        ("/locations/0/assetIds", json!(["caption", "caption"])),
    ] {
        let mut bad_req = media_request();
        *bad_req.pointer_mut(path).unwrap() = bad;
        rejected(&mut db, bad_req, "invalid");
    }
    for action in [PREVIEW, APPLY] {
        let result = call(&mut db, action, media_request());
        let p = &result["project"];
        assert_eq!(p["assets"].as_array().unwrap().len(), 4);
        assert_eq!(p["assets"][0], local["assets"][0]);
        assert_eq!(p["assets"][1], local["assets"][1]);
        let first = &p["world"]["entries"][0];
        let place = &p["locations"][0];
        assert_eq!(first["cover"], "reuse");
        assert_eq!(place["mapId"], "reuse");
        let ids = first["assetIds"].as_array().unwrap();
        assert_eq!(ids.len(), 4);
        assert!(ids.contains(&json!("reuse")));
        assert!(ids.contains(&json!("map")));
        let only = &place["assetIds"][0];
        assert_eq!(place["assetIds"].as_array().unwrap().len(), 1);
        assert!(ids.contains(only));
        let transferred = by_id(&p["assets"], only);
        assert_eq!(transferred["description"], "Lock");
        assert_eq!(transferred["hash"], detail["hash"]);
        let caption = p["assets"]
            .as_array()
            .unwrap()
            .iter()
            .find(|f| f["description"] == "Annotations")
            .unwrap();
        assert_eq!(caption["hash"], map["hash"]);
        assert!(ids.contains(&caption["id"]));
        for file in [transferred, caption] {
            Uuid::parse_str(file["id"].as_str().unwrap()).unwrap();
        }
    }
    let saved = head(&mut db, "local");
    call(&mut db, "archive", json!({"id":"source","revision":1}));
    let text = call(&mut db, "export", json!({"format":"json","project":saved}));
    let mut portable = Store::open(":memory:").unwrap();
    let imported = call(
        &mut portable,
        "import",
        json!({"format":"json","text":text}),
    );
    assert_ne!(imported["id"], "local");
    for asset in saved["assets"].as_array().unwrap() {
        let bytes = call(&mut db, "getAsset", json!({"hash":asset["hash"]}));
        let data = STANDARD.decode(bytes["base64"].as_str().unwrap()).unwrap();
        let mut digest = String::new();
        for byte in Sha256::digest(data) {
            write!(&mut digest, "{byte:02x}").unwrap();
        }
        assert_eq!(digest, asset["hash"]);
        let stored = call(&mut portable, "putAsset", bytes);
        assert_eq!(stored["hash"], asset["hash"]);
    }
    let restored = save(&mut portable, imported);
    for key in ["assets", "world", "locations", "scenes"] {
        assert_eq!(restored[key], saved[key]);
    }
}

#[test]
fn same_length_media_change_between_preview_and_apply_is_not_accepted() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("projects.db");
    let mut db = Store::open(&path).unwrap();
    let map = call(&mut db, "putAsset", image(1));
    let detail = call(&mut db, "putAsset", image(2));
    let other = call(&mut db, "putAsset", image(3));
    save(&mut db, illustrated(&map, &detail, &other));
    let before = save(&mut db, destination());
    call(&mut db, PREVIEW, media_request());
    let conn = Connection::open(path).unwrap();
    conn.execute(
        "UPDATE media SET data=(SELECT data FROM media WHERE hash=?1) WHERE hash=?2",
        [
            other["hash"].as_str().unwrap(),
            detail["hash"].as_str().unwrap(),
        ],
    )
    .unwrap();
    rejected(&mut db, media_request(), "storage");
    assert_eq!(head(&mut db, "local"), before);
}

fn directory() -> Vec<Account> {
    ["Source", "Local", "Writer", "Reader", "Admin"]
        .into_iter()
        .map(|name| Account {
            username: name.into(),
            display_name: name.into(),
            role: match name {
                "Admin" => Role::Admin,
                "Reader" => Role::Reviewer,
                _ => Role::Editor,
            },
        })
        .collect()
}

fn managed(db: &mut Store, actor: &str, action: &str, payload: Value) -> Result<Value, Error> {
    let accounts = directory();
    let principal = accounts.iter().find(|a| a.username == actor).unwrap();
    db.managed_call(principal, &accounts, action, payload)
}

fn grant(db: &mut Store, owner: &str, writer: Option<&str>) {
    let id = owner.to_lowercase();
    let acl = managed(db, owner, "projectAccess", json!({"id":id})).unwrap();
    let mut members = vec![json!({"username":"Reader","access":"reviewer"})];
    if let Some(access) = writer {
        members.push(json!({"username":"Writer","access":access}));
    }
    managed(
        db,
        owner,
        "updateProjectAccess",
        json!({"id":id,"version":acl["version"],
        "owner":owner,"members":members}),
    )
    .unwrap();
}

fn forbidden(db: &mut Store, actor: &str, action: &str, payload: Value) {
    assert_eq!(
        managed(db, actor, action, payload).unwrap_err().code(),
        "forbidden",
        "{actor} {action}"
    );
}

#[test]
fn workspace_reviewers_cannot_request_current_or_historical_sources_or_transfer_records() {
    let mut db = pair(source(), destination());
    let accounts = directory();
    let reviewer = accounts.iter().find(|a| a.role == Role::Reviewer).unwrap();
    for (action, req) in [
        (SOURCE, json!({"id":"source","revision":1})),
        (SOURCE, json!({"id":"source","revision":1,"atRevision":1})),
        (PREVIEW, update()),
        (APPLY, update()),
    ] {
        assert_eq!(
            db.workspace_call(Some(reviewer), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.workspace_call(None, action, req).unwrap();
    }
    assert_eq!(head(&mut db, "local")["revision"], 2);
}

#[test]
fn live_grants_on_both_projects_guard_history_and_commit_with_atomic_media_grants() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("projects.db");
    let mut db = Store::open(&path).unwrap();
    db.enable_project_access().unwrap();
    let mut other = Store::open(&path).unwrap();
    let mut upload = |n| managed(&mut db, "Source", "putAsset", image(n)).unwrap();
    let map = upload(1);
    let detail = upload(2);
    let private = upload(3);
    let selected = json!({"hash":map["hash"]});
    let hidden = json!({"hash":private["hash"]});
    let mut origin = illustrated(&map, &detail, &private);
    origin["world"]["entries"][1]["assetIds"] = json!(["secret"]);
    managed(&mut db, "Source", "save", json!({"project":origin})).unwrap();
    let before = managed(&mut db, "Local", "save", json!({"project":destination()})).unwrap();
    let read = json!({"id":"source","revision":1,"atRevision":1});
    grant(&mut other, "Local", Some("editor"));
    grant(&mut other, "Source", Some("reviewer"));
    for actor in ["Local", "Writer", "Reader"] {
        forbidden(&mut db, actor, SOURCE, read.clone());
        forbidden(&mut db, actor, PREVIEW, media_request());
        forbidden(&mut db, actor, APPLY, media_request());
    }
    forbidden(&mut db, "Source", APPLY, media_request());
    grant(&mut other, "Source", Some("editor"));
    managed(&mut db, "Writer", SOURCE, read.clone()).unwrap();
    managed(&mut db, "Writer", PREVIEW, media_request()).unwrap();
    let deny_media = |db: &mut Store, actor: &str, key: &Value| {
        assert_eq!(
            managed(db, actor, "getAsset", key.clone())
                .unwrap_err()
                .code(),
            "not_found"
        );
    };
    deny_media(&mut db, "Local", &selected);
    grant(&mut other, "Source", None);
    forbidden(&mut db, "Writer", APPLY, media_request());
    forbidden(&mut db, "Writer", SOURCE, read.clone());
    deny_media(&mut db, "Writer", &selected);
    grant(&mut other, "Source", Some("editor"));
    managed(&mut db, "Writer", PREVIEW, media_request()).unwrap();
    grant(&mut other, "Local", Some("reviewer"));
    forbidden(&mut db, "Writer", PREVIEW, media_request());
    forbidden(&mut db, "Writer", APPLY, media_request());
    grant(&mut other, "Local", Some("editor"));

    // Force failure late enough that the new project revision already exists
    // inside the write transaction. No author row or file grant may escape.
    let conn = Connection::open(&path).unwrap();
    conn.execute_batch(
        "CREATE TRIGGER reject_transfer BEFORE INSERT ON project_media
        WHEN NEW.project_id='local' BEGIN SELECT RAISE(ABORT,'test'); END;",
    )
    .unwrap();
    assert_eq!(
        managed(&mut db, "Writer", APPLY, media_request())
            .unwrap_err()
            .code(),
        "storage"
    );
    conn.execute_batch("DROP TRIGGER reject_transfer").unwrap();
    assert_eq!(
        managed(&mut db, "Local", "get", json!({"id":"local"})).unwrap(),
        before
    );
    let history = |db: &mut Store| managed(db, "Local", "history", json!({"id":"local"})).unwrap();
    assert_eq!(history(&mut db).as_array().unwrap().len(), 1);
    deny_media(&mut db, "Local", &selected);

    let result = managed(&mut db, "Writer", APPLY, media_request()).unwrap();
    assert_eq!(result["project"]["revision"], 2);
    let log = history(&mut db);
    assert_eq!(log.as_array().unwrap().len(), 2);
    assert_eq!(
        log[0]["author"],
        json!({"username":"Writer","displayName":"Writer","kind":"account"})
    );
    assert_eq!(log[0]["operation"], "save");
    grant(&mut other, "Source", None);
    assert_eq!(
        managed(&mut db, "Local", "getAsset", selected.clone()).unwrap(),
        image(1)
    );
    assert_eq!(
        managed(&mut db, "Writer", "getAsset", selected.clone()).unwrap(),
        image(1)
    );
    deny_media(&mut db, "Local", &hidden);
    deny_media(&mut db, "Writer", &hidden);
    grant(&mut other, "Local", None);
    deny_media(&mut db, "Writer", &selected);
    assert_eq!(
        conn.query_row(
            "SELECT COUNT(*) FROM media_uploads WHERE username <> 'Source'",
            [],
            |r| r.get::<_, i64>(0)
        )
        .unwrap(),
        0
    );
}

#[test]
fn managed_archive_rejects_even_admins_on_both_sides_of_an_open_preview() {
    for id in ["source", "local"] {
        let mut db = Store::open(":memory:").unwrap();
        db.enable_project_access().unwrap();
        for project in [source(), destination()] {
            managed(&mut db, "Admin", "save", json!({"project":project})).unwrap();
        }
        managed(&mut db, "Admin", PREVIEW, update()).unwrap();
        managed(&mut db, "Admin", "archive", json!({"id":id,"revision":1})).unwrap();
        forbidden(
            &mut db,
            "Admin",
            SOURCE,
            json!({"id":id,"revision":2,"atRevision":1}),
        );
        for action in [PREVIEW, APPLY] {
            forbidden(&mut db, "Admin", action, update());
        }
    }
}

#[test]
fn external_links_need_explicit_local_targets_even_when_ids_match_across_kinds() {
    let mut origin = source();
    origin["locations"][0]["id"] = json!("b");
    origin["world"]["entries"][0]["links"][1]["target"] = json!("b");
    let mut dest = destination();
    dest["locations"][0]["id"] = json!("b");
    dest["scenes"][0]["locationId"] = json!("b");
    for status in ["draft", "review", "final"] {
        dest["world"]["entries"][0]["status"] = json!(status);
        let mut db = pair(origin.clone(), dest.clone());
        let mut req = update();
        req["locations"] = json!([]);
        req["templates"][0]["fields"] = json!([]);
        let mut link_only = record("a", "a", "");
        link_only["links"] = json!([{"index":0,"targetId":""},{"index":1,"targetId":"b"}]);
        req["entries"] = json!([link_only]);
        rejected(&mut db, req.clone(), "invalid");
        req["entries"][0]["links"][0]["targetId"] = json!("a"); // Self-link.
        rejected(&mut db, req.clone(), "invalid");
        req["entries"][0]["links"][0]["targetId"] = json!("b");
        let p = call(&mut db, APPLY, req);
        let mut expected = dest["world"].clone();
        let a = &mut expected["entries"][0];
        if status == "final" {
            a["status"] = json!("review");
        }
        a["links"].as_array_mut().unwrap().extend([
            json!({"kind":"entry","target":"b","label":"Opened with"}),
            json!({"kind":"location","target":"b","label":"Kept at"}),
        ]);
        assert_eq!(p["project"]["world"], expected);
        assert_eq!(p["project"]["locations"], dest["locations"]);
    }
}

#[test]
fn maximum_selection_preserves_every_link_and_excess_rows_fail_without_a_partial_copy() {
    let mut src = source();
    let mut req = plan();
    req["templates"] = fresh()["templates"].clone();
    let mut places = Vec::new();
    let mut records = Vec::new();
    let mut places_to_copy = Vec::new();
    let mut records_to_copy = Vec::new();
    for i in 0..=500 {
        let id = format!("prop-{i}");
        places.push(json!({"id":id,"name":id,"description":""}));
        places_to_copy.push(location(&id, "", &id));
        let mut e = entry(&id, "props", &id);
        let mut row = record(&id, "", &id);
        for j in 0..11 {
            e["links"].as_array_mut().unwrap().push(json!({
                "kind":"location","target":format!("prop-{j}"),"label":"Stored at"
            }));
            if i < 500 && j < 10 {
                row["links"]
                    .as_array_mut()
                    .unwrap()
                    .push(json!({"index":j,"targetId":""}));
            }
        }
        records.push(e);
        records_to_copy.push(row);
    }
    src["world"]["entries"] = json!(records);
    src["locations"] = json!(places);
    let mut db = pair(src, base("local"));
    req["entries"] = json!(&records_to_copy[..500]);
    req["locations"] = json!(&places_to_copy[..500]);
    for (path, extra) in [
        ("/entries", &records_to_copy[500]),
        ("/locations", &places_to_copy[500]),
        ("/entries/499/links", &json!({"index":10,"targetId":""})),
    ] {
        let mut oversized = req.clone();
        oversized
            .pointer_mut(path)
            .unwrap()
            .as_array_mut()
            .unwrap()
            .push(extra.clone());
        rejected(&mut db, oversized, "invalid");
    }
    assert_eq!(head(&mut db, "local")["revision"], 1);
    let result = call(&mut db, APPLY, req);
    let p = &result["project"];
    assert_eq!(p["revision"], 2);
    assert_eq!(p["locations"].as_array().unwrap().len(), 500);
    let entries = p["world"]["entries"].as_array().unwrap();
    assert_eq!(entries.len(), 500);
    for e in entries {
        let links = e["links"].as_array().unwrap();
        assert_eq!(links.len(), 10);
        for (i, link) in links.iter().enumerate() {
            assert_eq!(link["target"], result["locationIds"][i]);
        }
    }
}

#[test]
fn maps_and_covers_share_one_media_budget_with_record_attachments() {
    // Metadata only. Below the cap the first absent blob produces not_found.
    // One byte over the cap the plan must fail before reading any original.
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("projects.db");
    let mut db = Store::open(&path).unwrap();
    let mut src = save(&mut db, source());
    let before = save(&mut db, destination());
    let mut files = Vec::new();
    let mut ids = Vec::new();
    for n in 0..34 {
        let id = format!("art-{n}");
        let bytes = if n == 33 { 1 } else { 4 * 1024 * 1024 };
        let hash = format!("{:064x}", if n == 32 { 0 } else { n });
        files.push(json!({"id":id,"name":id,"description":"","mime":"image/png","hash":hash,"bytes":bytes}));
        ids.push(id);
    }
    src["assets"] = json!(files);
    src["world"]["entries"][0]["assetIds"] = json!(&ids[..32]);
    src["world"]["entries"][0]["cover"] = json!(ids[31]);
    src["locations"][0]["mapId"] = json!(ids[32]);
    src["locations"][0]["assetIds"] = json!([ids[33]]);
    let encoded = miniz_oxide::deflate::compress_to_vec_zlib(src.to_string().as_bytes(), 3);
    Connection::open(path)
        .unwrap()
        .execute(
            "UPDATE revisions SET document=?1 WHERE id='source'",
            [encoded],
        )
        .unwrap();
    let mut req = media_request();
    req["entries"][0]["assetIds"] = json!(&ids[..31]);
    req["locations"][0]["assetIds"] = json!([ids[33]]);
    rejected(&mut db, req.clone(), "invalid");
    req["locations"][0]["assetIds"] = json!([]);
    rejected(&mut db, req, "not_found");
    assert_eq!(head(&mut db, "local"), before);
}

#[test]
fn world_library_transfers_across_storage_modes_preserve_mappings_and_local_marks() {
    for from_paged in [false, true] {
        for to_paged in [false, true] {
            let mut local = destination();
            local["scenes"][0]["pin"] = json!({"x":0.2,"y":0.4});
            local["mapMarks"] = json!([{"id":"exit","locationId":"bank","label":"Exit","notes":"Local note",
                "kind":"spot","points":[{"x":0,"y":0.25}],"color":"#f2de88","link":{"kind":"scene","target":"local"}}]);
            let mut db = Store::open(":memory:").unwrap();
            for (project, paged) in [(source(), from_paged), (local.clone(), to_paged)] {
                call(
                    &mut db,
                    if paged { "createPagedScript" } else { "save" },
                    json!({"project":project}),
                );
            }
            let brief = call(&mut db, SOURCE, json!({"id":"source","revision":1}));
            assert!(
                brief["targets"]
                    .as_array()
                    .unwrap()
                    .iter()
                    .any(|t| t["kind"] == "scene" && t["name"] == "Dock")
            );
            assert!(!brief.to_string().contains("Director only"));
            let mut req = fresh();
            req["paged"] = json!(to_paged);
            let mut forged = req.clone();
            forged["entries"][1]["links"][3]["targetId"] = json!("source");
            rejected(&mut db, forged, "invalid");
            let preview = call(&mut db, PREVIEW, req.clone());
            assert_eq!(preview["project"]["revision"], 1);
            if to_paged {
                let usage = call(
                    &mut db,
                    "scriptCopyTarget",
                    json!({"id":"local","revision":1,"kind":"world"}),
                );
                assert_eq!(
                    usage["mapUsage"],
                    json!({"pins":{"bank":1},"marks":{"bank":1}})
                );
                assert!(!usage.to_string().contains("Local note"));
                assert_eq!(preview["project"]["scenes"], json!([]));
                assert!(!preview.to_string().contains("Confidential casting note"));
                req["requestId"] = json!(Uuid::new_v4().to_string());
            }
            let receipt = call(&mut db, APPLY, req.clone());
            let p = &receipt["project"];
            assert_eq!(p["revision"], 2);
            let lamp = by_id(&p["world"]["entries"], &receipt["entryIds"][1]);
            assert_eq!(lamp["links"][0]["target"], receipt["entryIds"][0]);
            assert_eq!(lamp["links"][1]["target"], receipt["locationIds"][0]);
            assert_eq!(lamp["links"][3]["target"], "local");
            if to_paged {
                assert_eq!(call(&mut db, APPLY, req), receipt);
                let doc = call(&mut db, "compactScript", json!({"id":"local","revision":2}));
                assert_eq!(doc["world"], p["world"]);
            }
            let saved = head(&mut db, "local");
            assert_eq!(saved["scenes"], local["scenes"]);
            assert_eq!(saved["mapMarks"], local["mapMarks"]);
            assert_eq!(
                call(&mut db, SOURCE, json!({"id":"source","revision":1})),
                brief
            );
        }
    }
}

#[test]
fn paged_library_rechecks_access_and_media_on_apply_and_after_retry() {
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut upload = |n| managed(&mut db, "Source", "putAsset", image(n)).unwrap();
    let map = upload(1);
    let detail = upload(2);
    let private = upload(3);
    let selected = json!({"hash":map["hash"]});
    let hidden = json!({"hash":private["hash"]});
    let src = illustrated(&map, &detail, &private);
    managed(
        &mut db,
        "Source",
        "createPagedScript",
        json!({"project":src}),
    )
    .unwrap();
    managed(
        &mut db,
        "Local",
        "createPagedScript",
        json!({"project":destination()}),
    )
    .unwrap();
    grant(&mut db, "Source", Some("editor"));
    grant(&mut db, "Local", Some("editor"));
    let mut input = media_request();
    input["paged"] = json!(true);
    let read = json!({"id":"local","revision":1,"kind":"world"});
    forbidden(&mut db, "Reader", "scriptCopyTarget", read.clone());
    managed(&mut db, "Writer", PREVIEW, input.clone()).unwrap();
    input["requestId"] = json!(Uuid::new_v4().to_string());
    grant(&mut db, "Source", Some("reviewer"));
    forbidden(&mut db, "Writer", APPLY, input.clone());
    grant(&mut db, "Source", Some("editor"));
    grant(&mut db, "Local", Some("reviewer"));
    forbidden(&mut db, "Writer", APPLY, input.clone());
    grant(&mut db, "Local", Some("editor"));
    managed(&mut db, "Writer", "scriptCopyTarget", read).unwrap();
    assert!(managed(&mut db, "Local", "getAsset", selected.clone()).is_err());
    let receipt = managed(&mut db, "Writer", APPLY, input.clone()).unwrap();
    assert_eq!(receipt["project"]["revision"], 2);
    assert_eq!(
        receipt["project"]["world"]["entries"][0]["cover"],
        receipt["project"]["locations"][0]["mapId"]
    );
    assert_eq!(receipt["project"]["assets"].as_array().unwrap().len(), 3);
    assert_eq!(
        managed(&mut db, "Writer", APPLY, input.clone()).unwrap(),
        receipt
    );
    grant(&mut db, "Source", None);
    forbidden(&mut db, "Writer", APPLY, input);
    managed(&mut db, "Local", "getAsset", selected).unwrap();
    assert!(managed(&mut db, "Local", "getAsset", hidden).is_err());
    assert_eq!(
        managed(&mut db, "Local", "history", json!({"id":"local"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
#[ignore = "above-limit source and destination with historical library references"]
fn transfer_between_large_scripts_resolves_historical_scene_names_without_compaction() {
    let mut db = Store::open(":memory:").unwrap();
    let n = 10_037;
    for project in [source(), destination()] {
        let mut p = save(&mut db, project);
        for i in 1..n {
            let mut scene = p["scenes"][0].clone();
            scene["id"] = json!(format!("quay{i}"));
            scene["title"] = json!(format!("Landing {i}"));
            scene["blocks"][0]["id"] = json!(format!("line{i}"));
            scene["blocks"][0]["text"] = json!(format!(
                "Signal {i} / {:x} — {}",
                i * 7919,
                "岸辺, escale, محطة. ".repeat(i % 31)
            ));
            p["scenes"].as_array_mut().unwrap().push(scene);
        }
        if p["id"] == "source" {
            p["world"]["entries"][0]["links"][3]["target"] = json!("quay10036");
        }
        call(
            &mut db,
            "expandScript",
            json!({"id":p["id"], "revision":1, "project":p}),
        );
    }
    let mut input = fresh();
    input["paged"] = json!(true);
    input["revision"] = json!(2);
    input["sourceRevision"] = json!(2);
    input["entries"][1]["links"][3]["targetId"] = json!("quay10035");
    call(&mut db, PREVIEW, input.clone());
    call(
        &mut db,
        "applyScriptCast",
        json!({"id":"source","revision":2,"cells":[{"id":"source","column":"role","value":"Pilot"}]}),
    );
    rejected(&mut db, input.clone(), "conflict");
    let brief = call(
        &mut db,
        SOURCE,
        json!({"id":"source","revision":3,"atRevision":2}),
    );
    assert!(
        brief["targets"]
            .as_array()
            .unwrap()
            .iter()
            .any(|t| t["kind"] == "scene" && t["name"] == "Landing 10036")
    );
    assert!(brief.to_string().len() < 4096);
    input["sourceRevision"] = json!(3);
    let receipt = call(&mut db, APPLY, input);
    assert!(receipt.to_string().len() < 8192);
    let lamp = by_id(
        &receipt["project"]["world"]["entries"],
        &receipt["entryIds"][1],
    );
    assert_eq!(lamp["links"][3]["target"], "quay10035");
    let scene = call(
        &mut db,
        "scriptScene",
        json!({"id":"local","revision":3,"position":10035,"sceneId":"quay10035"}),
    );
    assert!(
        scene["scene"]["blocks"][0]["text"]
            .as_str()
            .unwrap()
            .starts_with("Signal 10035")
    );
    call(
        &mut db,
        "restoreScriptRevision",
        json!({"id":"local","revision":3,"fromRevision":2}),
    );
    let restored = call(
        &mut db,
        "scriptWorld",
        json!({"id":"local","revision":4,"offset":0}),
    );
    assert_eq!(restored["catalog"]["world"], destination()["world"]);
}

#[test]
#[ignore = "above-limit mixed-language script and team handoff"]
fn world_links_and_transferred_media_survive_growth_mentions_and_return_with_the_same_team() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.db");
    let mut db = Store::open(&path).unwrap();
    db.enable_project_access().unwrap();
    let mut upload = |n| managed(&mut db, "Source", "putAsset", image(n)).unwrap();
    let (map, detail, hidden) = (upload(1), upload(2), upload(3));
    managed(
        &mut db,
        "Source",
        "save",
        json!({"project":illustrated(&map,&detail,&hidden)}),
    )
    .unwrap();
    managed(&mut db, "Local", "save", json!({"project":destination()})).unwrap();
    grant(&mut db, "Source", Some("editor"));
    grant(&mut db, "Local", Some("editor"));
    let id = json!({"id":"local"});
    let rights = managed(&mut db, "Local", "projectAccess", id.clone()).unwrap();
    let mut p = managed(&mut db, "Writer", APPLY, media_request()).unwrap()["project"].clone();
    assert_eq!(p["revision"], 2);
    assert_eq!(
        p["locations"][0]["mapId"],
        p["world"]["entries"][0]["cover"]
    );
    let parent = p["world"]["entries"][0].clone();
    let thread = json!({"id":"local","author":"Reader","priority":"normal","body":"Confirm the final prop.",
        "requestId":Uuid::new_v4().to_string(),
        "anchor":{"revision":2,"sceneId":"local","kind":"block","targetId":"line","start":0,"end":5}});
    managed(&mut db, "Reader", "reviewCreate", thread).unwrap();
    let discussion =
        managed(&mut db, "Reader", "reviewList", id.clone()).unwrap()["threads"].clone();
    managed(
        &mut db,
        "Local",
        "assignScenes",
        json!({"id":"local","revision":2,"edit":{
        "scenes":[{"id":"local","version":0}],"writer":"@Writer","brief":"Check the harbor"}}),
    )
    .unwrap();
    let brief = |revision| json!({"id":"local","revision":revision,"sceneId":"local"});
    let job = managed(&mut db, "Writer", "sceneBrief", brief(2)).unwrap();

    // Realistic variability in length, punctuation, direction and compressibility.
    let mut seed = 0x31a7_4e03u32;
    let mut passage = |count: usize| {
        let phrases = [
            "harbor",
            "岸辺",
            "الميناء",
            "ferry",
            "버스",
            "escalier",
            "ñandú",
            "桟橋",
            "barque",
            "Maré",
            "Θύρα",
        ];
        let mut text = String::new();
        for _ in 0..count {
            seed = seed.wrapping_mul(1664525).wrapping_add(1013904223);
            write!(
                text,
                "{}-{:08x} ",
                phrases[seed as usize % phrases.len()],
                seed
            )
            .unwrap();
        }
        text
    };
    for i in 1..=2600 {
        let mut text = passage(28 + (i * 71) % 116);
        if matches!(i, 512 | 1023 | 2600) {
            text.push_str(" A signal from the copper bell.");
        }
        p["scenes"].as_array_mut().unwrap().push(json!({
            "id":format!("wharf{i}"),"title":format!("Departure {i}"),"status":"draft","synopsis":"",
            "heading":"","notes":"Copper bell in production notes only","choices":[],
            "blocks":[{"kind":"dialogue","id":format!("cue{i}"),"speaker":"local","text":text}]
        }));
    }
    let scenes = p["scenes"].clone();
    p["worldTracks"] = json!([{"id":"stage","title":"Custody","entryId":"a","initial":"lost","notes":"",
        "states":[{"id":"lost","label":"Lost"},{"id":"found","label":"Found","link":{"kind":"entry","target":"temp"}}],"events":[]}]);
    p["mapMarks"] = json!([{"id":"spot","locationId":"bank","label":"Dock","notes":"Exit","kind":"spot",
        "points":[{"x":0.2,"y":0.25}],"color":"#f2de88","link":{"kind":"entry","target":"temp"}}]);
    p["elements"] = json!([{"id":"bell","name":"Bell","category":"Props","owner":"","notes":"","status":"planned","entryId":"temp"}]);
    let mut temp = entry("temp", "research", "Research excerpts");
    p["world"]["templates"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"research","name":"Research","color":"#404040","fields":[]}));
    let baseline = serde_json::to_vec(&p).unwrap().len();
    assert!(baseline < 7 * 1024 * 1024);
    temp["description"] = json!(passage((9 * 1024 * 1024 - baseline) / 16));
    p["world"]["entries"].as_array_mut().unwrap().push(temp);
    assert!(serde_json::to_vec(&p).unwrap().len() > 8 * 1024 * 1024);
    let expand = json!({"id":"local","revision":2,"project":p});
    managed(&mut db, "Writer", "expandScript", expand).unwrap();
    let version = json!({"id":"local","revision":3});
    assert_eq!(
        managed(&mut db, "Writer", "compactScript", version.clone())
            .unwrap_err()
            .code(),
        "invalid"
    );
    let catalog = managed(&mut db, "Writer", "scriptWorld", version.clone()).unwrap();
    assert_eq!(
        catalog["catalog"]["references"]["temp"],
        json!({"states":1,"marks":1,"elements":1})
    );
    assert_eq!(catalog["catalog"]["protected"], json!(["a"]));
    let mut scan =
        json!({"id":"local","revision":3,"offset":0,"name":"Beacon","aliases":"Copper bell"});
    forbidden(&mut db, "Reader", "scriptWorldMentions", scan.clone());
    let mut hits = vec![];
    let mut pages = 0;
    loop {
        let result = managed(&mut db, "Writer", "scriptWorldMentions", scan.clone()).unwrap();
        assert_eq!(result["offset"], scan["offset"]);
        assert_eq!(result["total"], 2601);
        let count = result["scanned"].as_u64().unwrap();
        assert!((1..=512).contains(&count));
        hits.extend(
            result["rows"]
                .as_array()
                .unwrap()
                .iter()
                .map(|r| r["block"].clone()),
        );
        pages += 1;
        scan["offset"] = json!(result["offset"].as_u64().unwrap() + count);
        if scan["offset"] == result["total"] {
            break;
        }
    }
    assert!(pages >= 6);
    assert_eq!(hits, [json!("cue512"), json!("cue1023"), json!("cue2600")]);
    let mut draft = parent.clone();
    draft["aliases"] = json!("Copper bell");
    draft["links"].as_array_mut().unwrap().extend([
        json!({"kind":"character","target":"local","label":"Witness"}),
        json!({"kind":"scene","target":"wharf2600","label":"Signal"}),
    ]);
    draft["tags"] = json!("dawn");
    let mut copy = draft.clone();
    copy["id"] = json!("duplicate");
    copy["name"] = json!("Backup beacon");
    let edit = json!({"id":"local","revision":3,"assets":[],"templates":[],"entries":[draft,copy],
        "removeEntries":["temp"],"removeTemplates":["research"],"requestId":Uuid::new_v4().to_string()});
    let receipt = managed(&mut db, "Writer", "saveScriptWorld", edit.clone()).unwrap();
    assert_eq!(receipt["revision"], 4);
    assert_eq!(
        managed(&mut db, "Writer", "saveScriptWorld", edit).unwrap(),
        receipt
    );
    scan["offset"] = json!(512);
    assert_eq!(
        managed(&mut db, "Writer", "scriptWorldMentions", scan)
            .unwrap_err()
            .code(),
        "conflict"
    );
    drop(db);
    let mut db = Store::open(&path).unwrap();
    db.enable_project_access().unwrap();
    let full = managed(
        &mut db,
        "Writer",
        "compactScript",
        json!({"id":"local","revision":4}),
    )
    .unwrap();
    assert_eq!(full["revision"], 5);
    assert_eq!(full["id"], "local");
    assert_eq!(full["scenes"], scenes);
    assert_eq!(full["world"]["entries"][0], draft);
    assert_eq!(full["world"]["entries"][2], copy);
    assert_eq!(full["world"]["templates"].as_array().unwrap().len(), 1);
    assert_eq!(full["assets"], p["assets"]);
    assert_eq!(full["locations"], p["locations"]);
    assert!(full["mapMarks"][0].get("link").is_none());
    assert!(full["worldTracks"][0]["states"][1].get("link").is_none());
    assert!(full["elements"][0].get("entryId").is_none());
    assert_eq!(
        managed(&mut db, "Local", "projectAccess", id.clone()).unwrap(),
        rights
    );
    assert_eq!(
        managed(&mut db, "Writer", "sceneBrief", brief(5)).unwrap(),
        job
    );
    assert_eq!(
        managed(&mut db, "Reader", "reviewList", id.clone()).unwrap()["threads"],
        discussion
    );
    assert_eq!(
        managed(&mut db, "Writer", "history", id)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        5
    );
    assert_eq!(
        managed(&mut db, "Writer", "get", json!({"id":"local","revision":2})).unwrap()["world"]["entries"]
            [0],
        parent
    );
    for (n, asset) in [(1, map), (2, detail)] {
        assert_eq!(
            managed(&mut db, "Local", "getAsset", json!({"hash":asset["hash"]})).unwrap(),
            image(n)
        );
    }
    assert!(managed(&mut db, "Local", "getAsset", json!({"hash":hidden["hash"]})).is_err());
}
