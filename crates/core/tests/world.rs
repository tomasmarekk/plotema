use plotema_core::Store;
use serde_json::{Value, json};

const PIXEL: &str =
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

fn legacy() -> Value {
    json!({
        "id":"p","title":"The ferry","revision":0,"updatedAt":0,
        "characters":[{"id":"ref","name":"Lee","description":"","color":"#faddac"}],
        "locations":[{"id":"ref","name":"The beach","description":""}],
        "storylines":[{"id":"ref","title":"Home","color":"#123456","summary":"","status":"draft","beats":[]}],
        "variables":[{"id":"ref","name":"Trust","description":"","initial":0,"kind":"switch"}],
        "scenes":[{"id":"ref","title":"Dock","heading":"","synopsis":"","notes":"","status":"draft",
            "blocks":[],"choices":[]}]
    })
}

fn entry(id: &str, template: &str) -> Value {
    json!({"id":id,"templateId":template,"name":id,"description":"","aliases":"","tags":"",
        "status":"draft","values":{},"links":[],"assetIds":[]})
}

fn project() -> Value {
    let mut doc = legacy();
    doc["world"] = json!({
        "templates":[
            {"id":"object","name":"Object","color":"#c0ffee","fields":[
                {"id":"code","name":"Code","kind":"text"},
                {"id":"story","name":"History","kind":"paragraph"},
                {"id":"age","name":"Age","kind":"number"},
                {"id":"found","name":"Found","kind":"switch"},
                {"id":"source","name":"Source","kind":"list","options":[
                    {"id":"u","name":"Unknown"},{"id":"s","name":"Sea"}
                ]}
            ]},
            {"id":"event","name":"Event","color":"#696969","fields":[
                {"id":"code","name":"Code","kind":"text"}
            ]}
        ],
        "entries":[
            {"id":"ref","templateId":"object","name":"Compass","description":"An old keepsake",
                "aliases":"North","tags":"found, sea","status":"final",
                "values":{"code":"C1","story":"A wreck.\nA rescue.","age":0,"found":false,"source":"s"},
                "links":[
                    {"kind":"scene","target":"ref","label":"appears in"},
                    {"kind":"entry","target":"night","label":"survived"},
                    {"kind":"character","target":"ref","label":"belongs to"},
                    {"kind":"location","target":"ref","label":"found at"},
                    {"kind":"storyline","target":"ref","label":"related to"},
                    {"kind":"variable","target":"ref","label":""}
                ],"assetIds":[]},
            {"id":"night","templateId":"event","name":"Storm","description":"","aliases":"","tags":"",
                "status":"review","values":{"code":"E1"},
                "links":[{"kind":"entry","target":"ref","label":"left behind"}],"assetIds":[]},
            entry("other","object")
        ]
    });
    doc
}

fn csv(store: &mut Store, project: &Value, ids: Option<&[&str]>) -> String {
    let mut request = json!({"project":project});
    if let Some(ids) = ids {
        request["ids"] = json!(ids);
    }
    store
        .call("worldCsv", request)
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

fn invalid(store: &mut Store, project: Value) {
    let mut payload = json!({});
    payload["project"] = project;
    assert_eq!(
        store.call("validate", payload).unwrap_err().code(),
        "invalid"
    );
}

#[test]
fn legacy_and_partial_entries_round_trip_through_history_storage_and_json() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("db");
    let mut store = Store::open(&file).unwrap();
    let first = store.call("save", json!({"project":legacy()})).unwrap();
    assert!(first.get("world").is_none());
    assert_eq!(store.call("save", json!({"project":first})).unwrap(), first);
    let mut doc = project();
    doc["revision"] = json!(1);
    let second = store.call("save", json!({"project":doc})).unwrap();
    assert_eq!(second["world"], doc["world"]);
    assert_eq!(second["revision"], 2);
    let mut edited = second.clone();
    edited["world"]["templates"][0]["fields"][4]["options"][1]["name"] = json!("Open water");
    edited["world"]["templates"][0]["fields"][4]["options"]
        .as_array_mut()
        .unwrap()
        .reverse();
    edited["world"]["templates"][0]["fields"][4]["name"] = json!("Origin");
    edited["world"]["entries"][0]["name"] = json!("Watch");
    edited["world"]["entries"][1]["name"] = json!("Watch");
    let third = store.call("save", json!({"project":edited})).unwrap();
    assert_eq!(third["revision"], 3);
    assert_eq!(third["world"]["entries"][0]["values"]["source"], "s");
    let table = csv(&mut store, &third, None);
    assert!(table.contains("Object / Origin"));
    assert!(table.contains("\"Open water\""));
    assert!(table.contains("Entry · Watch [ref]"));
    let text = store
        .call("export", json!({"project":third,"format":"json"}))
        .unwrap();
    let imported = store
        .call("import", json!({"format":"json","text":text}))
        .unwrap();
    assert_ne!(third["id"], imported["id"]);
    assert_eq!(imported["world"], third["world"]);
    assert_eq!(imported["revision"], 0);
    drop(store);
    let mut store = Store::open(&file).unwrap();
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), third);
    let restored = store
        .call("restore", json!({"id":"p","revision":3,"fromRevision":2}))
        .unwrap();
    assert_eq!(restored["world"], doc["world"]);
    assert_eq!(
        store.call("get", json!({"id":"p","revision":1})).unwrap(),
        first
    );
    assert_eq!(
        store.call("get", json!({"id":"p","revision":3})).unwrap(),
        third
    );
}

#[test]
fn rejects_unknown_fields_wrong_types_and_invalid_declarations_before_mutation() {
    let mut store = Store::open(":memory:").unwrap();
    let saved = store.call("save", json!({"project":project()})).unwrap();
    for (path, bad) in [
        ("/templates/0/id", json!("bad id")),
        ("/templates/0/name", json!("")),
        ("/templates/0/name", json!(" eVent ")),
        ("/templates/1/id", json!("object")),
        ("/templates/0/color", json!("#fff")),
        ("/templates/0/fields/0/id", json!("source")),
        ("/templates/0/fields/0/name", json!("AGE ")),
        ("/templates/0/fields/1/name", json!("line\nbreak")),
        ("/templates/0/fields/0/kind", json!("custom")),
        ("/templates/0/fields/4/options", json!([])),
        (
            "/templates/0/fields/4/options",
            json!([{"id":"s","name":"Sea"}]),
        ),
        ("/templates/0/fields/4/options/0/id", json!("s")),
        ("/templates/0/fields/4/options/0/name", json!(" sea ")),
        ("/templates/0/fields/4/options/0/id", json!("")),
        ("/templates/0/fields/4/options/0/name", json!(" ")),
        ("/entries/0/name", json!("OTHER ")),
        ("/entries/0/name", json!("x".repeat(1025))),
        ("/entries/0/templateId", json!("deleted")),
        ("/entries/0/id", json!("night")),
        ("/entries/0/aliases", json!("x".repeat(1025))),
        ("/entries/0/tags", json!("a".repeat(4097))),
        ("/entries/0/links/0/label", json!("x".repeat(1025))),
        ("/entries/0/aliases", json!("a\tb")),
        ("/entries/0/status", json!("published")),
        ("/entries/0/values/code", json!(true)),
        ("/entries/0/values/story", json!(3)),
        ("/entries/0/values/age", json!("12")),
        ("/entries/0/values/age", json!(1.25)),
        ("/entries/0/values/age", json!(-1_000_000_001)),
        ("/entries/0/values/age", json!(1_000_000_001)),
        ("/entries/0/values/found", json!(0)),
        ("/entries/0/values/found", Value::Null),
        ("/entries/0/values/source", json!("Sea")),
        ("/entries/0/values/source", json!(1)),
        ("/entries/0/values/source", json!("")),
        ("/entries/1/values", json!({"age":7})),
        ("/entries/0/values", json!({"ghost":"text"})),
        ("/entries/0/links/1/target", json!("ref")),
        ("/entries/0/links/0/kind", json!("asset")),
        ("/entries/0/assetIds", json!(["missing"])),
    ] {
        let mut bad_doc = saved.clone();
        *bad_doc["world"].pointer_mut(path).unwrap() = bad;
        assert_eq!(
            store
                .call("save", json!({"project":bad_doc}))
                .unwrap_err()
                .code(),
            "invalid",
            "{path}"
        );
        assert_eq!(
            store
                .call(
                    "import",
                    json!({"format":"json","text":bad_doc.to_string()})
                )
                .unwrap_err()
                .code(),
            "invalid",
            "{path}"
        );
    }
    let mut extraneous = saved.clone();
    extraneous["world"]["templates"][0]["fields"][0]["options"] = json!([]);
    invalid(&mut store, extraneous);
    let mut undeclared = saved.clone();
    undeclared["world"]["entries"][1]["mystery"] = json!(true);
    invalid(&mut store, undeclared);
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), saved);
    assert_eq!(
        store
            .call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
}

#[test]
fn links_are_directed_validated_per_namespace_and_unique_regardless_of_label() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["world"]["entries"][1]["links"] = json!([]);
    assert!(store.call("validate", json!({"project":doc})).is_ok());
    for index in 0..6 {
        let mut broken = doc.clone();
        broken["world"]["entries"][0]["links"][index]["target"] = json!("missing");
        invalid(&mut store, broken);
        let mut duplicate = doc.clone();
        let links = duplicate["world"]["entries"][0]["links"]
            .as_array_mut()
            .unwrap();
        let mut repeated = links[index].clone();
        repeated["label"] = json!("alternative");
        links.push(repeated);
        invalid(&mut store, duplicate);
    }
    for path in ["/characters", "/variables", "/storylines", "/locations"] {
        let mut stale = doc.clone();
        *stale.pointer_mut(path).unwrap() = json!([]);
        invalid(&mut store, stale);
    }
    let mut stale = doc.clone();
    stale["world"]["entries"].as_array_mut().unwrap().remove(1);
    invalid(&mut store, stale);
    doc["scenes"][0]["id"] = json!("elsewhere");
    invalid(&mut store, doc);
}

#[test]
fn covers_must_be_attached_images_and_history_keeps_their_bytes() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    let mut image = store
        .call("putAsset", json!({"mime":"image/png","base64":PIXEL}))
        .unwrap();
    image["id"] = json!("a");
    image["name"] = json!("Map");
    image["description"] = json!("");
    doc["assets"] = json!([image]);
    doc["world"]["entries"][0]["cover"] = json!("a");
    invalid(&mut store, doc.clone());
    doc["world"]["entries"][0]["assetIds"] = json!(["a", "a"]);
    invalid(&mut store, doc.clone());
    doc["world"]["entries"][0]["assetIds"] = json!(["a"]);
    let mut wrong = doc.clone();
    wrong["assets"][0]["mime"] = json!("audio/wav");
    invalid(&mut store, wrong);
    let saved = store.call("save", json!({"project":doc})).unwrap();
    let table = csv(&mut store, &saved, Some(&["ref"]));
    assert!(table.contains("\"a\",\"Map\",\"a\",\"Map\""));
    let mut edited = saved.clone();
    edited.as_object_mut().unwrap().remove("world");
    edited.as_object_mut().unwrap().remove("assets");
    store.call("save", json!({"project":edited})).unwrap();
    let restored = store
        .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
        .unwrap();
    assert_eq!(restored["world"], saved["world"]);
    assert_eq!(
        store
            .call("getAsset", json!({"hash":image["hash"]}))
            .unwrap()["base64"],
        PIXEL
    );
    let mut empty = Store::open(":memory:").unwrap();
    assert_eq!(
        empty
            .call("save", json!({"project":doc}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    assert_eq!(empty.call("list", json!({})).unwrap(), json!([]));
    empty
        .call("putAsset", json!({"mime":"image/png","base64":PIXEL}))
        .unwrap();
    assert_eq!(
        empty.call("save", json!({"project":doc})).unwrap()["world"],
        doc["world"]
    );
}

#[test]
fn csv_selects_ordered_records_resolves_all_targets_and_separates_template_fields() {
    let mut store = Store::open(":memory:").unwrap();
    let doc = project();
    let table = csv(&mut store, &doc, Some(&["night", "ref", "other"]));
    let rows: Vec<_> = table.split_terminator("\r\n").collect();
    assert_eq!(rows.len(), 4);
    assert!(rows[0].starts_with("\u{feff}entry_id,template_id,template,name,status,aliases,tags,description,links,asset_ids,assets,cover_id,cover,"));
    assert!(rows[0].ends_with("\"Object / Code\",\"Object / History\",\"Object / Age\",\"Object / Found\",\"Object / Source\",\"Event / Code\""));
    assert!(rows[1].starts_with("\"night\",\"event\",\"Event\",\"Storm\",\"review\""));
    assert!(rows[1].ends_with("\"\",\"\",\"\",\"\",\"\",\"E1\""));
    assert!(rows[2].starts_with(
        "\"ref\",\"object\",\"Object\",\"Compass\",\"final\",\"North\",\"found, sea\""
    ));
    assert!(rows[2].ends_with("\"C1\",\"A wreck.\nA rescue.\",\"0\",\"false\",\"Sea\",\"\""));
    assert!(rows[3].starts_with("\"other\",\"object\""));
    assert!(rows[3].ends_with("\"\",\"\",\"\",\"\",\"\",\"\""));
    for link in [
        "Scene · Dock [ref] — appears in",
        "Entry · Storm [night] — survived",
        "Character · Lee [ref] — belongs to",
        "Location · The beach [ref] — found at",
        "Storyline · Home [ref] — related to",
        "Variable · Trust [ref]",
    ] {
        assert!(rows[2].contains(link), "{link}");
    }
    let single = csv(&mut store, &doc, Some(&["night"]));
    assert!(!single.contains("Object / Code"));
    assert!(single.contains("Entry · Compass [ref]"));
    assert!(single.ends_with("\"E1\"\r\n"));
    let empty = csv(&mut store, &doc, Some(&[]));
    assert_eq!(empty.lines().count(), 1);
    assert_eq!(empty, csv(&mut store, &legacy(), None));
    assert!(
        csv(&mut store, &doc, None)
            .split("\r\n")
            .nth(1)
            .unwrap()
            .starts_with("\"ref\"")
    );
    for ids in [json!(["ref", "ref"]), json!(["absent"]), json!([1])] {
        assert_eq!(
            store
                .call("worldCsv", json!({"project":doc,"ids":ids}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    assert!(
        store
            .call("worldCsv", json!({"project":legacy(),"ids":["ref"]}))
            .is_err()
    );
}

#[test]
fn csv_quotes_multiline_text_and_guards_formula_like_headings_and_values() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = project();
    doc["world"]["templates"][0]["name"] = json!("=Object");
    doc["world"]["entries"][0]["name"] = json!("@Compass");
    doc["world"]["entries"][0]["values"]["code"] = json!("  +text");
    doc["world"]["entries"][0]["description"] = json!("A \"line\", then\r\nanother.");
    doc["world"]["entries"][0]["links"][0]["label"] = json!("\"clue\"");
    doc["world"]["templates"][0]["fields"][4]["options"][1]["name"] = json!("－Sea");
    let table = csv(&mut store, &doc, Some(&["ref"]));
    assert!(table.contains("\"\t=Object / Code\""));
    assert!(table.contains("\"\t=Object\",\"\t@Compass\""));
    assert!(table.contains("\"\t  +text\""));
    assert!(table.contains("\"A \"\"line\"\", then\r\nanother.\""));
    assert!(table.contains("Dock [ref] — \"\"clue\"\""));
    assert!(table.contains("\"\t－Sea\""));
}

#[test]
fn exact_template_field_and_option_limits_are_inclusive() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = legacy();
    let template = |i: usize| json!({"id":format!("t{i}"),"name":format!("Group {i}"),"color":"#000000","fields":[]});
    let field = |i: usize| json!({"id":format!("f{i}"),"name":format!("Label {i}"),"kind":"text"});
    let option = |i: usize| json!({"id":format!("o{i}"),"name":format!("Option {i}")});
    doc["world"] =
        json!({"templates":(0..256).map(template).collect::<Vec<_>>(),"entries":[entry("a","t0")]});
    let fields = &mut doc["world"]["templates"][0]["fields"];
    *fields = Value::Array((0..64).map(field).collect());
    fields[0]["kind"] = json!("list");
    fields[0]["options"] = Value::Array((0..64).map(option).collect());
    fields[1]["kind"] = json!("number");
    fields[2]["kind"] = json!("number");
    let row = &mut doc["world"]["entries"][0];
    row["aliases"] = json!("é".repeat(512));
    row["tags"] = json!("t".repeat(4096));
    row["links"] = json!([{"kind":"scene","target":"ref","label":"x".repeat(1024)}]);
    row["values"] = json!({"f0":"o63","f1":-1_000_000_000,"f2":1_000_000_000});
    assert!(store.call("validate", json!({"project":doc})).is_ok());
    for (path, extra) in [
        ("/world/templates", template(256)),
        ("/world/templates/0/fields", field(64)),
        ("/world/templates/0/fields/0/options", option(64)),
    ] {
        let mut too_many = doc.clone();
        too_many
            .pointer_mut(path)
            .unwrap()
            .as_array_mut()
            .unwrap()
            .push(extra);
        invalid(&mut store, too_many);
    }
    doc["world"]["entries"][0]["aliases"] = json!("é".repeat(513));
    invalid(&mut store, doc);
}

#[test]
fn sparse_world_export_fails_early_but_a_narrow_selection_still_works() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = legacy();
    let fields = (0..64)
        .map(|i| json!({"id":format!("f{i}"),"name":format!("Label {i}"),"kind":"text"}))
        .collect::<Vec<_>>();
    // At 2,304 columns even 10,000 rows of empty custom values exceed 64 MiB.
    let templates=(0..36).map(|i|json!({"id":format!("t{i}"),"name":format!("Group {i}"),"color":"#000000","fields":fields})).collect::<Vec<_>>();
    let entries = (0..10_000)
        .map(|i| entry(&format!("e{i}"), &format!("t{}", i % 36)))
        .collect::<Vec<_>>();
    doc["world"] = json!({"templates":templates,"entries":entries});
    let csv_error = store.call("worldCsv", json!({"project":doc})).unwrap_err();
    assert_eq!(
        csv_error.to_string(),
        "World CSV is too wide for the selected rows"
    );
    let single = csv(&mut store, &doc, Some(&["e9999"]));
    assert_eq!(single.lines().count(), 2);
    assert_eq!(single.lines().next().unwrap().split(',').count(), 13 + 64);
    doc["world"]["entries"]
        .as_array_mut()
        .unwrap()
        .push(entry("extra", "t0"));
    invalid(&mut store, doc);
}

#[test]
fn link_limit_counts_references_across_entries() {
    let mut store = Store::open(":memory:").unwrap();
    let mut doc = legacy();
    let template = json!({"id":"t","name":"Objects","color":"#abc123","fields":[]});
    let mut entries: Vec<_> = (0..1000).map(|i| entry(&format!("e{i}"), "t")).collect();
    for (i, dst) in entries.iter_mut().enumerate() {
        dst["links"] = Value::Array(
            (1..=100)
                .map(|j| json!({"kind":"entry","target":format!("e{}",(i+j)%1000),"label":""}))
                .collect(),
        );
    }
    doc["world"] = json!({"templates":[template],"entries":[]});
    doc["world"]["entries"] = Value::Array(entries);
    let mut payload = json!({});
    payload["project"] = doc;
    let mut over = payload["project"]["world"]["entries"][0]["links"]
        .as_array()
        .unwrap()
        .clone();
    over.push(json!({"kind":"scene","target":"ref","label":""}));
    let text = payload["project"].to_string();
    assert!(store.call("validate", payload).is_ok());
    let mut restored: Value = serde_json::from_str(&text).unwrap();
    restored["world"]["entries"][0]["links"] = Value::Array(over);
    invalid(&mut store, restored);
}

fn branching_world() -> Value {
    let mut p = project();
    p["variables"].as_array_mut().unwrap().extend([
        json!({"id":"waves","name":"Waves","description":"","kind":"number","initial":1,"min":0,"max":7}),
        json!({"id":"sky","name":"Sky","description":"","kind":"enum","initial":0,"options":["Blue","Grey"]}),
    ]);
    p["scenes"][0]["notes"] = json!("Private call sheet");
    p["scenes"][0]["blocks"] =
        json!([{"id":"line","kind":"action","text":"Recording notes","speaker":""}]);
    p["scenes"][0]["choices"] = json!([
        {"id":"go","label":"Try again","target":"ref","condition":"","effect":"",
            "logic":{"mode":"all","tests":[{"variable":"ref","op":"eq","value":1}],"effects":[]},
            "translations":{"fr":{"text":"Réessayer","status":"final"}}},
        {"id":"exit","label":"Turn back","target":"ref","condition":"","effect":""}
    ]);
    p["responses"] = json!([{"id":"water","key":"Tide","description":"Private response brief","policy":"ordered","cooldownMs":0,
        "variants":[{"id":"high","lineIds":["line"],"priority":0,"once":false,"cooldownMs":0,
            "logic":{"mode":"all","tests":[{"variable":"waves","op":"ge","value":4}],"effects":[]}}]}]);
    p
}

fn variable_edit() -> Value {
    json!({"id":"p","revision":1,"entries":[],"removeEntries":[],"templates":[],"removeTemplates":[],"assets":[],
        "variables":{"changed":[],"removed":[],"entries":[]}})
}

#[test]
fn paged_variables_preserve_unrelated_world_links_and_full_dialogue_on_return() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = branching_world();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let q = json!({"id":"p","revision":1,"variables":true});
    let view = db.call("scriptWorld", q.clone()).unwrap();
    let state = &view["catalog"]["state"];
    assert_eq!(state["variables"], p["variables"]);
    assert_eq!(
        state["responses"][0]["variants"],
        p["responses"][0]["variants"]
    );
    assert_eq!(view["rows"][0]["choices"].as_array().unwrap().len(), 1);
    assert_eq!(
        view["rows"][0]["choices"][0]["logic"],
        p["scenes"][0]["choices"][0]["logic"]
    );
    let links = &view["catalog"]["world"]["entries"][0]["links"];
    assert_eq!(
        *links,
        json!([{"kind":"variable","target":"ref","label":""}])
    );
    for excluded in [
        "Private",
        "Recording notes",
        "An old keepsake",
        "Réessayer",
        "left behind",
    ] {
        assert!(!view.to_string().contains(excluded));
    }
    let mut change = variable_edit();
    change["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    p["variables"][0]["name"] = json!("Mutual trust");
    p["variables"][0]["initial"] = json!(1);
    p["variables"].as_array_mut().unwrap().pop();
    change["variables"]["changed"] = json!([p["variables"][0]]);
    change["variables"]["removed"] = json!(["sky"]);
    p["world"]["entries"][0]["links"][5]["label"] = json!("Held belief");
    change["variables"]["entries"] =
        json!([{"id":"ref","links":[p["world"]["entries"][0]["links"][5]]}]);
    let saved = db.call("saveScriptWorld", change.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(db.call("saveScriptWorld", change).unwrap(), saved);
    assert_eq!(db.call("scriptWorld", q).unwrap_err().code(), "conflict");
    assert_eq!(
        db.call("saveScriptWorld", variable_edit())
            .unwrap_err()
            .code(),
        "conflict"
    );
    let full = db
        .call("compactScript", json!({"id":"p","revision":2}))
        .unwrap();
    for field in ["variables", "world", "scenes", "responses"] {
        assert_eq!(full[field], p[field], "{field}");
    }
}

#[test]
fn paged_variables_validate_all_choice_and_response_rules_before_publication() {
    let mut db = Store::open(":memory:").unwrap();
    let p = branching_world();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let switch_to_number = json!({"id":"ref","name":"Trust","description":"","initial":0,"kind":"number","min":0,"max":1});
    let mut narrower = p["variables"][1].clone();
    narrower["max"] = json!(3);
    for (field, invalid) in [
        ("changed", json!([switch_to_number])),
        ("changed", json!([narrower])),
        ("changed", json!([p["variables"][2], p["variables"][2]])),
        ("removed", json!(["ref"])),
        ("removed", json!(["waves"])),
        ("removed", json!(["unknown"])),
        (
            "entries",
            json!([{"id":"ref","links":[{"kind":"scene","target":"ref","label":""}]}]),
        ),
        (
            "entries",
            json!([{"id":"ref","links":[{"kind":"variable","target":"unknown","label":""}]}]),
        ),
        (
            "entries",
            json!([{"id":"ref","links":[]},{"id":"ref","links":[]}]),
        ),
        (
            "entries",
            json!([{"id":"other","description":"","links":[]}]),
        ),
    ] {
        let mut edit = variable_edit();
        edit["variables"][field] = invalid;
        assert!(db.call("saveScriptWorld", edit).is_err());
    }
    let mut mixed = variable_edit();
    mixed["entries"] = json!([p["world"]["entries"][1]]);
    assert!(db.call("saveScriptWorld", mixed).is_err());
    let mut read = json!({"id":"p","revision":1,"variables":true});
    read["chronology"] = json!(true);
    assert!(db.call("scriptWorld", read).is_err());
    let full = db
        .call("compactScript", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(full["variables"], p["variables"]);
    assert_eq!(full["world"], p["world"]);
}

#[test]
fn paged_variables_check_permissions_even_when_the_branch_index_is_warm() {
    use plotema_core::{Account, Role};
    let users = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut call =
        |who: usize, action: &str, body: Value| db.managed_call(&users[who], &users, action, body);
    call(0, "createPagedScript", json!({"project":branching_world()})).unwrap();
    let grant = |version, access: &str| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    let read = json!({"id":"p","revision":1,"variables":true});
    call(1, "scriptWorld", read.clone()).unwrap();
    let edit = variable_edit();
    assert_eq!(
        call(1, "saveScriptWorld", edit.clone()).unwrap()["revision"],
        1
    );
    call(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, payload) in [("scriptWorld", read), ("saveScriptWorld", edit)] {
        assert_eq!(call(1, action, payload).unwrap_err().code(), "forbidden");
    }
}
