use plotema_core::Store;
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;

const LIMIT: usize = 2 * 1024 * 1024;

fn call(store: &mut Store, action: &str, data: Value) -> Value {
    store
        .call(action, data)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn basic() -> Value {
    json!({
        "format":"plotema-template-1","name":"Blank","description":"",
        "outline":[{"type":"scene","title":"Scene 1"}],"start":0,
        "links":[],"storylines":[],"lineFields":[],"worldTemplates":[]
    })
}

fn sample() -> Value {
    json!({
        "format":"plotema-template-1","name":"Mystery","description":"Two paths.\r\nA return.",
        "outline":[
            {"type":"group","title":"Main act","kind":"act","children":[
                {"type":"scene","title":"Opening"},
                {"type":"group","title":"Interview","kind":"conversation","children":[
                    {"type":"scene","title":"Crossroads"},{"type":"scene","title":"Detour"}]}
            ]},
            {"type":"group","kind":"folder","title":"Reserved","children":[]},
            {"type":"scene","title":"Closing"}],
        "start":1,
        "links":[{"from":0,"to":1,"label":"Investigate"},
            {"from":1,"to":1,"label":"Ask again"},{"from":1,"to":2,"label":"Left"},
            {"from":1,"to":2,"label":"Right"},{"from":2,"to":0,"label":"Return"},
            {"from":2,"to":3,"label":""}],
        "storylines":[{"title":"Case","color":"#fFdDAA","scenes":[0,1,2]},
            {"title":"Witness","color":"#448800","scenes":[1,3]}],
        "lineFields":[{"name":"Stage","kind":"list","options":["Dress","Final"]},
            {"name":"Rating","kind":"number"},{"name":"Checked","kind":"switch"}],
        "worldTemplates":[{"name":"Props","color":"#122344","fields":[
            {"name":"Backstory","kind":"paragraph"},{"name":"Mark","kind":"text"},
            {"name":"Source","kind":"list","options":["Local","Remote"]}]}]
    })
}

fn build(store: &mut Store, template: Value) -> Value {
    call(
        store,
        "templateBuild",
        json!({"template":template,"title":"New project"}),
    )
}

fn options(project: &Value) -> Value {
    json!({"id":project["id"],"revision":project["revision"],"name":"Mystery","description":"Two paths.\r\nA return.",
        "outline":true,"names":true,"links":true,"labels":true,"storylines":true,"lineFields":true,"worldTemplates":true,
        "sceneLabel":"Chapter scene","groupLabel":"Part","choiceLabel":"Option"})
}

fn reject(store: &mut Store, value: &Value) {
    for (action, data) in [
        ("templateImport", json!({"text":value.to_string()})),
        ("templateBuild", json!({"template":value,"title":"New"})),
        ("templateSave", json!({"template":value})),
    ] {
        let error = store.call(action, data).unwrap_err();
        assert_eq!(
            error.code(),
            "invalid",
            "{action} should reject malformed input"
        );
    }
}

#[test]
fn blank_is_the_same_shape_as_an_unsaved_editor_project() {
    let mut store = Store::open(":memory:").unwrap();
    let p = build(&mut store, basic());
    let scene = &p["scenes"][0];
    assert_eq!(
        p,
        json!({"title":"New project","characters":[],"revision":0,"updatedAt":0,"id":p["id"],
        "scenes":[{"id":scene["id"],"title":"Scene 1","heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":[{"id":scene["blocks"][0]["id"],"kind":"action","speaker":"","text":""}],"choices":[]}]})
    );
    assert_eq!(call(&mut store, "list", json!({})), json!([]));
    assert_eq!(call(&mut store, "templateList", json!({})), json!([]));
    assert_eq!(
        store.call("get", json!({"id":p["id"]})).unwrap_err().code(),
        "not_found"
    );
    assert_eq!(
        store
            .call("templateBuild", json!({"template":basic(),"title":"  "}))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

fn uuid(ids: &mut HashSet<Uuid>, value: &Value) {
    let id = Uuid::parse_str(value["id"].as_str().unwrap()).unwrap();
    assert_eq!(id.get_version_num(), 4);
    assert!(ids.insert(id), "Repeated record ID");
}

#[test]
fn nested_graph_uses_script_order_and_regenerates_every_identity() {
    let mut store = Store::open(":memory:").unwrap();
    let blueprint = sample();
    let imported = call(
        &mut store,
        "templateImport",
        json!({"text":format!("\u{feff}{}",serde_json::to_string_pretty(&blueprint).unwrap())}),
    );
    assert_eq!(imported, blueprint);
    let mut ids = HashSet::new();
    for _ in 0..2 {
        let p = build(&mut store, imported.clone());
        uuid(&mut ids, &p);
        let scenes = p["scenes"].as_array().unwrap();
        let tree = &p["outline"];
        let nested = &tree[0]["children"][1];
        assert_eq!(scenes.len(), 4);
        assert_eq!(tree[0]["children"][0]["id"], scenes[0]["id"]);
        assert_eq!(nested["children"][0]["id"], scenes[1]["id"]);
        assert_eq!(nested["children"][1]["id"], scenes[2]["id"]);
        assert_eq!(tree[1]["children"], json!([]));
        assert_eq!(tree[2]["id"], scenes[3]["id"]);
        assert_eq!(p["startSceneId"], scenes[1]["id"]);
        assert_eq!(scenes[2]["section"], "Interview");
        assert!(scenes[3].get("section").is_none());
        for group in [&tree[0], nested, &tree[1]] {
            uuid(&mut ids, group);
            assert_eq!(group["summary"], "");
        }
        let mut ordinal = 0;
        for (i, s) in scenes.iter().enumerate() {
            uuid(&mut ids, s);
            uuid(&mut ids, &s["blocks"][0]);
            assert_eq!(s["blocks"].as_array().unwrap().len(), 1);
            for c in s["choices"].as_array().unwrap() {
                uuid(&mut ids, c);
                let link = &blueprint["links"][ordinal];
                assert_eq!(link["from"], i);
                assert_eq!(c["label"], link["label"]);
                assert_eq!(
                    c["target"],
                    scenes[link["to"].as_u64().unwrap() as usize]["id"]
                );
                assert_eq!(c["condition"], "");
                assert_eq!(c["effect"], "");
                ordinal += 1;
            }
        }
        assert_eq!(ordinal, 6);
        for story in p["storylines"].as_array().unwrap() {
            uuid(&mut ids, story);
            assert_eq!(story["status"], "draft");
            assert_eq!(story["beats"], json!([]));
        }
        assert_eq!(
            scenes[1]["storylineIds"],
            json!([p["storylines"][0]["id"], p["storylines"][1]["id"]])
        );
        let schema = &p["world"]["templates"][0];
        uuid(&mut ids, schema);
        assert_eq!(p["world"]["entries"], json!([]));
        for fields in [&p["lineFields"], &schema["fields"]] {
            for field in fields.as_array().unwrap() {
                uuid(&mut ids, field);
                for option in field["options"].as_array().into_iter().flatten() {
                    uuid(&mut ids, option);
                }
            }
        }
        let saved = call(&mut store, "save", json!({"project":p}));
        assert_eq!(saved["revision"], 1);
        assert_eq!(
            call(&mut store, "templateExtract", options(&saved)),
            blueprint
        );
        assert_eq!(call(&mut store, "get", json!({"id":p["id"]})), saved);
    }
    assert_eq!(ids.len(), 62);
}

#[test]
fn multiline_choice_alternates_round_trip_at_the_utf8_limit() {
    let mut store = Store::open(":memory:").unwrap();
    let project = build(&mut store, sample());
    let saved = call(&mut store, "save", json!({"project":project}));
    let mut label = String::from("Café\r\nWait\tor\ngo\r");
    label.push_str(&"A".repeat(65_536 - label.len()));
    let alt = call(
        &mut store,
        "alternateSave",
        json!({"id":saved["id"],"revision":saved["revision"],
            "lineId":saved["scenes"][0]["choices"][0]["id"],
            "text":label,"note":"","shared":false}),
    );
    let edited = call(
        &mut store,
        "alternateApply",
        json!({"id":saved["id"],"revision":saved["revision"],
            "picks":[{"altId":alt["altId"],"version":alt["version"]}]}),
    );
    let template = call(&mut store, "templateExtract", options(&edited));
    assert_eq!(template["links"][0]["label"], label);
    let paged = call(
        &mut store,
        "expandScript",
        json!({"id":edited["id"],"revision":edited["revision"]}),
    );
    assert_eq!(
        call(&mut store, "templateExtract", options(&paged)),
        template
    );
    let imported = call(
        &mut store,
        "templateImport",
        json!({"text":template.to_string()}),
    );
    assert_eq!(imported, template);
    let rebuilt = build(&mut store, imported);
    assert_eq!(rebuilt["scenes"][0]["choices"][0]["label"], label);

    let mut oversized = template;
    label.push('a');
    oversized["links"][0]["label"] = json!(label);
    reject(&mut store, &oversized);
}

#[test]
fn extraction_is_an_allow_list_even_when_every_option_is_selected() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = build(&mut store, sample());
    p["title"] = json!("Private working title");
    p["titlePage"] = json!({"contact":"Private address"});
    p["outline"][0]["summary"] = json!("Private notes");
    p["scenes"][0]["heading"] = json!("Private slug");
    p["scenes"][0]["synopsis"] = json!("Private synopsis");
    p["scenes"][0]["notes"] = json!("Private scene notes");
    p["scenes"][0]["productionNumber"] = json!("37");
    p["scenes"][0]["omitted"] = json!(true);
    p["scenes"][0]["blocks"][0]["text"] = json!("Private script");
    p["scenes"][0]["choices"][0]["effect"] = json!("PrivateFlag");
    p["scenes"][0]["choices"][0]["once"] = json!(true);
    p["scenes"][0]["choices"][0]["translations"] =
        json!({"de":{"text":"Private translation","status":"final"}});
    p["storylines"][0]["status"] = json!("final");
    p["storylines"][0]["summary"] = json!("Private storyline");
    p["storylines"][0]["beats"] = json!([{"id":"secret","title":"Private beat","description":"Private intent","sceneId":p["scenes"][3]["id"],"status":"final"}]);
    p["characters"] = json!([{"id":"actor","name":"Private role","description":"Private role notes","color":"#ff1111"}]);
    p["world"]["entries"] = json!([{"name":"Private prop","id":"secret","templateId":p["world"]["templates"][0]["id"],"description":"Private description","aliases":"","tags":"","status":"review","links":[],"assetIds":[],"values":{}}]);
    let saved = call(&mut store, "save", json!({"project":p}));
    let mut request = options(&saved);
    assert_eq!(
        call(&mut store, "templateExtract", request.clone()),
        sample()
    );
    request["names"] = json!(false);
    request["labels"] = json!(false);
    request["lineFields"] = json!(false);
    request["worldTemplates"] = json!(false);
    request["storylines"] = json!(false);
    let clean = call(&mut store, "templateExtract", request.clone());
    assert_eq!(clean["outline"][0]["title"], "Part 1");
    assert_eq!(
        clean["outline"][0]["children"][0]["title"],
        "Chapter scene 1"
    );
    assert_eq!(clean["outline"][0]["children"][1]["title"], "Part 2");
    assert_eq!(clean["outline"][1]["title"], "Part 3");
    assert_eq!(clean["outline"][2]["title"], "Chapter scene 4");
    assert_eq!(
        clean["links"][4],
        json!({"from":2,"to":0,"label":"Option 1"})
    );
    assert_eq!(clean["links"][3]["label"], "Option 3");
    for key in ["lineFields", "worldTemplates", "storylines"] {
        assert_eq!(clean[key], json!([]));
    }
    for seed in [
        "Private",
        "Opening",
        "Interview",
        "Case",
        "Props",
        "Stage",
        "Investigate",
        p["id"].as_str().unwrap(),
    ] {
        assert!(!clean.to_string().contains(seed));
    }
    request["labels"] = json!(true);
    request["links"] = json!(false);
    assert_eq!(
        call(&mut store, "templateExtract", request)["links"],
        json!([])
    );
    let mut structure = options(&saved);
    structure["outline"] = json!(false);
    let single = call(&mut store, "templateExtract", structure);
    assert_eq!(
        single["outline"],
        json!([{"type":"scene","title":"Chapter scene 1"}])
    );
    assert_eq!(single["links"], json!([]));
    assert_eq!(single["start"], 0);
    for story in single["storylines"].as_array().unwrap() {
        assert_eq!(story["scenes"], json!([]));
    }
    let fresh = build(&mut store, single);
    assert!(fresh["scenes"][0].get("storylineIds").is_none());
    assert_eq!(call(&mut store, "get", json!({"id":saved["id"]})), saved);
    let paged = call(
        &mut store,
        "expandScript",
        json!({"id":saved["id"],"revision":1}),
    );
    assert_eq!(
        call(&mut store, "templateExtract", options(&paged)),
        sample()
    );
}

#[test]
fn paged_templates_match_full_across_pages_and_after_reopening_a_large_source() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("workspace.db");
    let mut store = Store::open(&file).unwrap();
    let mut plan = sample();
    for i in 4..=40 {
        plan["outline"].as_array_mut().unwrap().push(json!({
            "type":"scene","title":format!("Scene {i}")
        }));
    }
    plan["start"] = json!(40);
    plan["storylines"][1]["scenes"] = json!([1, 3, 40]);
    plan["links"].as_array_mut().unwrap().push(json!({
        "from":40,"to":0,"label":"Back to the beginning. ".repeat(20)
    }));
    let draft = build(&mut store, plan.clone());
    let mut saved = call(&mut store, "save", json!({"project":draft}));
    let original = options(&saved);
    assert_eq!(call(&mut store, "templateExtract", original.clone()), plan);
    for scene in &mut saved["scenes"].as_array_mut().unwrap()[..3] {
        scene["notes"] = json!("Private".repeat(420_000));
    }
    assert!(saved.to_string().len() > 8 * 1024 * 1024);
    let head = call(
        &mut store,
        "expandScript",
        json!({"id":saved["id"],"revision":1,"project":saved}),
    );
    drop(store);
    let mut store = Store::open(&file).unwrap();
    assert_eq!(
        store.call("templateExtract", original).unwrap_err().code(),
        "conflict"
    );
    let mut query = options(&head);
    assert_eq!(call(&mut store, "templateExtract", query.clone()), plan);
    query["labels"] = json!(false);
    let hidden = call(&mut store, "templateExtract", query.clone());
    assert_eq!(
        hidden["links"][6],
        json!({"from":40,"to":0,"label":"Option 1"})
    );
    query["links"] = json!(false);
    plan["links"] = json!([]);
    assert_eq!(call(&mut store, "templateExtract", query), plan);
    assert_eq!(call(&mut store, "list", json!({})), json!([head]));
    assert_eq!(call(&mut store, "templateList", json!({})), json!([]));
}

#[test]
fn paged_templates_recheck_access_and_do_not_inherit_the_source_members_or_history() {
    use plotema_core::{Account, Role};
    let users = [
        ("admin", Role::Admin),
        ("owner", Role::Editor),
        ("writer", Role::Editor),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [_, owner, writer] = &users;
    let mut store = Store::open(":memory:").unwrap();
    let project = build(&mut store, sample());
    store.enable_project_access().unwrap();
    let mut call =
        |actor: &Account, action, payload| store.managed_call(actor, &users, action, payload);
    let saved = call(owner, "createPagedScript", json!({"project":project})).unwrap();
    let source = &saved["id"];
    let grant = |version, access| {
        json!({"id":source,"owner":"owner","version":version,
        "members":[{"username":"writer","access":access}]})
    };
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    let template = call(writer, "templateExtract", options(&saved)).unwrap();
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    assert_eq!(
        call(writer, "templateExtract", options(&saved))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    let archived = call(owner, "archive", json!({"id":source,"revision":1})).unwrap();
    assert_eq!(
        call(owner, "templateExtract", options(&archived))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    let draft = call(
        writer,
        "templateBuild",
        json!({"title":"Pilot","template":template}),
    )
    .unwrap();
    assert_ne!(draft["id"], *source);
    assert_ne!(draft["scenes"][0]["id"], project["scenes"][0]["id"]);
    let copy = call(writer, "createPagedScript", json!({"project":draft})).unwrap();
    assert_eq!(copy["revision"], 1);
    let acl = call(writer, "projectAccess", json!({"id":copy["id"]})).unwrap();
    assert_eq!(acl["owner"], "writer");
    assert_eq!(acl["members"], json!([]));
    assert_eq!(
        call(writer, "templateExtract", options(&copy)).unwrap(),
        sample()
    );
}

#[test]
fn paged_templates_reject_oversized_outlines_but_can_still_take_definitions() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = build(&mut store, sample());
    p.as_object_mut().unwrap().remove("outline");
    let mut scene = p["scenes"][3].clone();
    p["scenes"] = json!([]);
    p.as_object_mut().unwrap().remove("startSceneId");
    let mut data = json!({"format":"plotema-script/1","sceneCount":10_001,"project":p}).to_string();
    for i in 0..10_001 {
        scene["id"] = json!(format!("s{i}"));
        scene["blocks"][0]["id"] = json!(format!("b{i}"));
        data.push('\n');
        data.push_str(&scene.to_string());
    }
    let id = store.import_paged(data.as_bytes()).unwrap();
    let mut query = options(&json!({"id":id,"revision":1}));
    let error = store.call("templateExtract", query.clone()).unwrap_err();
    assert!(
        error.to_string().contains("Too many template scenes"),
        "{error}"
    );
    query["outline"] = json!(false);
    let template = call(&mut store, "templateExtract", query);
    assert_eq!(template["start"], 0);
    assert_eq!(
        template["outline"],
        json!([{"type":"scene","title":"Chapter scene 1"}])
    );
    assert_eq!(template["links"], json!([]));
    assert_eq!(template["storylines"][1]["scenes"], json!([]));
    assert_eq!(template["lineFields"], sample()["lineFields"]);
    assert_eq!(template["worldTemplates"], sample()["worldTemplates"]);
}

#[test]
fn old_sections_rebuild_consecutive_chapters_and_require_an_exact_head() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = build(&mut store, sample());
    p.as_object_mut().unwrap().remove("outline");
    p["scenes"][0]["section"] = json!("Dock");
    p["scenes"][1]["section"] = json!("Dock");
    p["scenes"][2]["section"] = json!("");
    p["scenes"][3]["section"] = json!("Dock");
    let saved = call(&mut store, "save", json!({"project":p}));
    let req = options(&saved);
    let t = call(&mut store, "templateExtract", req.clone());
    assert_eq!(
        t["outline"],
        json!([
        {"type":"group","title":"Dock","kind":"chapter","children":[{"type":"scene","title":"Opening"},{"type":"scene","title":"Crossroads"}]},
        {"type":"scene","title":"Detour"},
        {"type":"group","title":"Dock","kind":"chapter","children":[{"type":"scene","title":"Closing"}]}])
    );
    let mut p2 = saved;
    p2["title"] = json!("A later draft");
    call(&mut store, "save", json!({"project":p2}));
    assert_eq!(
        store.call("templateExtract", req).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn rejects_projects_positional_rows_unknown_fields_and_hidden_payloads() {
    let mut store = Store::open(":memory:").unwrap();
    for (key, bad) in [
        ("format", json!("plotema-template-2")),
        ("name", json!("   ")),
        ("name", json!(" Hidden")),
        ("name", json!("Two\nlines")),
        ("name", json!("é".repeat(61))),
        ("description", json!("a".repeat(4097))),
        ("description", json!("tab\tbut\u{0}")),
        ("id", json!("workspace")),
        ("outline", json!([])),
        (
            "outline",
            json!([{"type":"scene","id":"source","title":"Do not link"}]),
        ),
        (
            "outline",
            json!([{"type":"group","title":"draft","kind":"chapter","children":[]}]),
        ),
        ("outline", json!([{"type":"scene","title":"A","blocks":[]}])),
        (
            "outline",
            json!([{"type":"scene","title":"B".repeat(1025)}]),
        ),
        ("start", json!(-1)),
        ("start", json!(0.5)),
        ("start", json!(1)),
        ("links", json!([{"from":0,"to":1,"label":"Outside"}])),
        ("links", json!([{"from":1,"to":0,"label":"Outside"}])),
        (
            "links",
            json!([{"from":0,"to":0,"label":"Link","effect":"mark"}]),
        ),
        ("links", json!([[0, 0, "Tuple"]])),
        (
            "links",
            json!([{"from":0,"to":0,"label":"Link\u{b}comment"}]),
        ),
        (
            "storylines",
            json!([{"title":"Case","color":"#012345","scenes":[1]}]),
        ),
        (
            "storylines",
            json!([{"title":"Case","color":"#012345","scenes":[0,0]}]),
        ),
        (
            "storylines",
            json!([{"title":"Case","color":"#012345;private","scenes":[]} ]),
        ),
        ("lineFields", json!([{"kind":"paragraph","name":"Copied"}])),
        (
            "lineFields",
            json!([{"kind":"switch","name":"Custom","options":null}]),
        ),
        (
            "lineFields",
            json!([{"kind":{"number":null},"name":"Value"}]),
        ),
        (
            "lineFields",
            json!([{"kind":"list","name":"Pick","options":["A","a"]}]),
        ),
        ("lineFields", json!([{"kind":"text","name":"a".repeat(65)}])),
        (
            "worldTemplates",
            json!([{"name":"Props","color":"#GG0000","fields":[]}]),
        ),
        (
            "worldTemplates",
            json!([{"name":"Props","color":"#001122","fields":[],"entries":[]}]),
        ),
        (
            "worldTemplates",
            json!([{"name":"Props","color":"#001122","fields":[{"kind":"list","name":"Size","options":["Tall"]}]}]),
        ),
    ] {
        let mut t = basic();
        t[key] = bad;
        reject(&mut store, &t);
    }
    let raw = basic()
        .to_string()
        .replace("\"name\":\"Blank\"", r#""name":"first","name":"Blank""#);
    assert_eq!(
        store
            .call("templateImport", json!({"text":raw}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    assert_eq!(call(&mut store, "templateList", json!({})), json!([]));
}

#[test]
fn import_honors_raw_utf8_limit_and_the_compact_template_budget() {
    let mut store = Store::open(":memory:").unwrap();
    let mut t = basic();
    t["name"] = json!("é".repeat(60));
    t["description"] = json!("ü".repeat(2048));
    let mut raw = t.to_string();
    raw.push_str(&" ".repeat(LIMIT - raw.len()));
    assert_eq!(call(&mut store, "templateImport", json!({"text":raw})), t);
    raw.push(' ');
    assert_eq!(
        store
            .call("templateImport", json!({"text":raw}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    t["outline"] = json!(vec![json!({"type":"scene","title":"s".repeat(1024)}); 2000]);
    assert!(t.to_string().len() > LIMIT);
    reject(&mut store, &t);
}

#[test]
fn enforces_outline_depth_and_expanded_project_size() {
    let mut store = Store::open(":memory:").unwrap();
    let mut t = basic();
    for _ in 0..12 {
        t["outline"] =
            json!([{"type":"group","title":"Nested","kind":"quest","children":t["outline"]}]);
    }
    assert_eq!(
        build(&mut store, t.clone())["scenes"][0]["section"],
        "Nested"
    );
    t["outline"] =
        json!([{"type":"group","title":"Beyond","kind":"quest","children":t["outline"]}]);
    reject(&mut store, &t);
    // Expanding a section copies its name into each scene for legacy readers.
    let mut large = basic();
    large["outline"] = json!([{"type":"group","kind":"act","title":"A".repeat(1024),
        "children":vec![json!({"type":"scene","title":"Short"});8000]}]);
    assert!(large.to_string().len() < LIMIT);
    assert_eq!(
        store
            .call("templateBuild", json!({"template":large,"title":"Project"}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    assert_eq!(call(&mut store, "list", json!({})), json!([]));
}

#[test]
fn compact_data_still_obeys_collection_and_membership_limits() {
    let mut store = Store::open(":memory:").unwrap();
    let scene = json!({"type":"scene","title":"Scene"});
    let story = json!({"title":"Throughline","color":"#010203","scenes":[]});
    let mut assignments = story.clone();
    assignments["scenes"] = json!((0..1000).collect::<Vec<_>>());
    for (field, values) in [
        ("outline", vec![scene.clone(); 10_001]),
        (
            "links",
            vec![json!({"from":0,"to":0,"label":"Replay"}); 20_001],
        ),
        ("storylines", vec![story; 2_001]),
        ("storylines", vec![assignments; 51]),
        (
            "lineFields",
            (0..33)
                .map(|i| json!({"kind":"text","name":format!("Cue {i}")}))
                .collect(),
        ),
        (
            "worldTemplates",
            (0..257)
                .map(|i| json!({"name":format!("Prop {i}"),"color":"#00ff00","fields":[]}))
                .collect(),
        ),
    ] {
        let mut template = basic();
        template["outline"] = Value::Array(vec![scene.clone(); 1000]);
        template[field] = Value::Array(values);
        assert!(template.to_string().len() < LIMIT);
        let result = store.call(
            "templateBuild",
            json!({"template":template,"title":"Project"}),
        );
        assert_eq!(result.unwrap_err().code(), "invalid", "{field}");
    }
}
