use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn sample() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"The Harbour","characters":[],
        "scenes":[
            {"id":"port","title":"Landing","heading":"INT. BOAT","synopsis":"","notes":"Hidden scene note","status":"draft",
                "blocks":[{"id":"rope","kind":"action","speaker":"","text":"🌊 A rope and a ROPE."}],"choices":[]},
            {"id":"cabin","title":"Return","heading":"INT. CABIN","synopsis":"","notes":"","status":"draft",
                "blocks":[{"id":"lamp","kind":"action","speaker":"","text":"A lamp. A Knot. A ropeway."}],"choices":[]}
        ],
        "world":{"templates":[{"id":"props","name":"Properties","fields":[],"color":"#000000"}],
            "entries":[{"id":"line","templateId":"props","name":"Hawser","description":"Private lore","aliases":"knot,cat line;LANE、灯，瀬","tags":"","status":"draft","values":{},"links":[],"assetIds":[]}]},
        "elements":[
            {"id":"cord","name":"Rope","category":"Props","owner":"Crew A","notes":"Production note","status":"active","entryId":"line"},
            {"id":"light","name":"Key light","category":"Lighting","owner":"","notes":"","status":"ready"}
        ],
        "breakdown":[
            {"id":"t1","elementId":"cord","quantity":2,"notes":"Hand knot","anchor":{"sceneId":"port","blockId":"rope","start":5,"quote":"rope"}},
            {"id":"t2","elementId":"light","quantity":1,"notes":"","anchor":{"sceneId":"cabin"}}
        ]
    })
}

fn check(p: &Value) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call("breakdownCheck", json!({"project":p}))
        .unwrap()["rows"]
        .clone()
}

fn tag(id: &str, block: &str, start: usize, quote: &str) -> Value {
    json!({"id":id,"elementId":"cord","quantity":1,"notes":"","anchor":{"sceneId":"port","blockId":block,"start":start,"quote":quote}})
}

#[test]
fn utf16_positions_and_current_scene_follow_the_block_across_splits() {
    let mut p = sample();
    let mut formatted = p.clone();
    formatted["scenes"][0]["blocks"][0]["emphasis"] =
        json!([{"start":0,"end":2,"bold":true},{"start":6,"end":8,"italic":true}]);
    assert_eq!(check(&formatted), check(&p));
    assert_eq!(
        check(&p),
        json!([
            {"id":"t1","sceneId":"port","state":"exact","start":5,"omitted":false},
            {"id":"t2","sceneId":"cabin","state":"scene","omitted":false}
        ])
    );
    let mut line = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
    line["text"] = json!("🌐🌐 🌊 A rope and a ROPE.");
    p["scenes"][1]["blocks"].as_array_mut().unwrap().push(line);
    p["scenes"][1]["productionNumber"] = json!("012A");
    p["scenes"][1]["omitted"] = json!(true);
    assert_eq!(
        check(&p),
        json!([
            {"id":"t1","sceneId":"cabin","state":"shifted","start":10,"omitted":true},
            {"id":"t2","sceneId":"cabin","state":"scene","omitted":true}
        ])
    );
    p["scenes"][1]["blocks"][1]["text"] = json!("🌊rope");
    p["breakdown"][0]["anchor"]["start"] = json!(1);
    let status = check(&p);
    assert_eq!(status[0]["state"], "shifted");
    assert_eq!(status[0]["start"], 2);
    p["scenes"][1]["blocks"][1]["text"] = json!("Unexpected line");
    assert_eq!(check(&p)[0]["state"], "changed");
    p["scenes"][1]["blocks"].as_array_mut().unwrap().pop();
    p["scenes"][0]["blocks"] =
        json!([{"id":"another","kind":"action","speaker":"","text":"🌊 A rope and a ROPE."}]);
    assert_eq!(
        check(&p)[0],
        json!({"id":"t1","sceneId":"port","state":"missing","omitted":false})
    );
    p["scenes"].as_array_mut().unwrap().remove(0);
    assert_eq!(
        check(&p)[0],
        json!({"id":"t1","state":"missing","omitted":false})
    );
}

#[test]
fn repeated_anchors_require_a_unique_exact_quote_when_shifted() {
    let mut p = sample();
    p["scenes"][0]["blocks"][0]["text"] = json!("ababa");
    p["breakdown"] = json!([
        tag("left", "rope", 0, "aba"),
        tag("right", "rope", 2, "aba"),
        tag("old", "rope", 6, "aba")
    ]);
    let rows = check(&p);
    assert_eq!(rows[0]["start"], 0);
    assert_eq!(rows[1]["start"], 2);
    assert_eq!(
        rows[2],
        json!({"id":"old","sceneId":"port","omitted":false,"state":"ambiguous"})
    );
}

#[test]
fn rescan_budget_never_fabricates_absence_and_exact_matches_remain_available() {
    let mut p = sample();
    p["scenes"][0]["blocks"][0]["text"] = json!("x".repeat(1024 * 1024));
    let mut tags = (0..103)
        .map(|i| tag(&format!("t{i}"), "rope", i, &format!("absent{i}")))
        .collect::<Vec<_>>();
    tags.push(tag("present", "rope", 201, "xxxx"));
    p["breakdown"] = json!(tags);
    let rows = check(&p);
    assert_eq!(rows[0]["state"], "changed");
    assert_eq!(rows[102]["state"], "unchecked");
    assert_eq!(rows[103]["state"], "exact");
}

#[test]
fn suggestions_scan_linked_aliases_preserve_case_and_avoid_existing_hits() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["scenes"][1]["blocks"][0]["text"] = json!("🦊 Knot. CAT LINE! hawser, Lane. 北灯台 ropeway");
    let r = db
        .call("breakdownSuggest", json!({"project":p,"elementId":"cord"}))
        .unwrap();
    let rows = r["matches"].as_array().unwrap();
    assert_eq!(r["truncated"], false);
    assert_eq!(
        rows[0],
        json!({"sceneId":"port","blockId":"rope","start":16,"quote":"ROPE"})
    );
    assert_eq!(rows[1]["start"], 3);
    assert_eq!(
        rows.iter()
            .map(|r| r["quote"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["ROPE", "Knot", "CAT LINE", "hawser", "Lane", "灯"]
    );
    p["scenes"][0]["blocks"][0]["text"] = json!("moved rope + (a.*b)");
    let r = db
        .call(
            "breakdownSuggest",
            json!({"project":p,"elementId":"cord","sceneIds":["port"]}),
        )
        .unwrap();
    assert_eq!(r["matches"], json!([]));
    let r = db
        .call(
            "breakdownSuggest",
            json!({"project":p,"elementId":"cord","phrase":"(A.*B)"}),
        )
        .unwrap();
    assert_eq!(
        r["matches"],
        json!([{"sceneId":"port","blockId":"rope","start":13,"quote":"(a.*b)"}])
    );
    let r = db
        .call(
            "breakdownSuggest",
            json!({"project":p,"elementId":"light","phrase":"rope"}),
        )
        .unwrap();
    assert_eq!(r["matches"].as_array().unwrap().len(), 1);
}

#[test]
fn suggestions_are_capped_only_when_there_are_additional_matches() {
    let mut p = sample();
    let mut db = Store::open(":memory:").unwrap();
    for n in [1000, 1001] {
        p["scenes"][0]["blocks"][0]["text"] = json!("unlit ".repeat(n));
        let r = db
            .call(
                "breakdownSuggest",
                json!({"project":p,"elementId":"light","phrase":"unlit"}),
            )
            .unwrap();
        assert_eq!(r["matches"].as_array().unwrap().len(), 1000);
        assert_eq!(r["truncated"], n > 1000);
    }
    for mut request in [
        json!({"elementId":"missing"}),
        json!({"elementId":"cord","phrase":" "}),
        json!({"elementId":"cord","sceneIds":[]}),
        json!({"elementId":"cord","sceneIds":["port","port"]}),
        json!({"elementId":"cord","sceneIds":["unknown"]}),
    ] {
        request["project"] = p.clone();
        assert_eq!(
            db.call("breakdownSuggest", request).unwrap_err().code(),
            "invalid"
        );
    }
}

#[test]
fn rejects_partial_anchors_invalid_references_quantities_and_duplicates() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    for (field, val) in [
        ("/elements/0/id", json!("light")),
        ("/elements/0/entryId", json!("bad")),
        ("/elements/0/name", json!("  ")),
        ("/elements/0/category", json!("custom\nname")),
        ("/elements/0/owner", json!("x".repeat(1025))),
        ("/elements/1/owner", json!("test\tname")),
        ("/elements/1/notes", json!("a\u{0}b")),
        ("/elements/0/status", json!("draft")),
        ("/breakdown/0/elementId", json!("other")),
        ("/breakdown/1/id", json!("t1")),
        ("/breakdown/0/quantity", json!(0)),
        ("/breakdown/1/quantity", json!(10000)),
        ("/breakdown/1/quantity", json!(2.5)),
        ("/breakdown/0/notes", json!("é".repeat(32769))),
        ("/breakdown/0/anchor/sceneId", json!("bad/id")),
        ("/breakdown/0/anchor/blockId", json!("")),
        ("/breakdown/0/anchor/start", json!(-1)),
        ("/breakdown/0/anchor/start", json!(8388609)),
        ("/breakdown/0/anchor/quote", json!(" ")),
        ("/breakdown/0/anchor/quote", json!("é".repeat(2049))),
        ("/breakdown/0/anchor", json!({"sceneId":"port","start":0})),
        (
            "/breakdown/0/anchor",
            json!({"sceneId":"port","quote":"x","blockId":"rope"}),
        ),
        (
            "/breakdown/0/anchor",
            json!({"sceneId":"port","quote":"x","blockId":"rope","start":0,"end":1}),
        ),
    ] {
        let mut bad = p.clone();
        *bad.pointer_mut(field).unwrap() = val;
        assert_eq!(
            db.call("save", json!({"project":bad})).unwrap_err().code(),
            "invalid",
            "{field}"
        );
    }
    p["elements"][1]["name"] = json!(" ROPE ");
    db.call("validate", json!({"project":p})).unwrap();
    p["elements"][1]["category"] = json!(" props ");
    assert_eq!(
        db.call("save", json!({"project":p})).unwrap_err().code(),
        "invalid"
    );
    for i in [0, 1] {
        let mut bad = sample();
        let mut duplicate = bad["breakdown"][i].clone();
        duplicate["id"] = json!("new");
        if i == 0 {
            duplicate["anchor"]["sceneId"] = json!("cabin");
        }
        bad["breakdown"].as_array_mut().unwrap().push(duplicate);
        assert_eq!(
            db.call("save", json!({"project":bad})).unwrap_err().code(),
            "invalid"
        );
    }
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
}

fn report(p: &Value, format: &str, ids: Value, notes: bool, quotes: bool) -> Value {
    Store::open(":memory:")
        .unwrap()
        .call(
            "breakdownReport",
            json!({
                "project":p,"format":format,"ids":ids,"notes":notes,"quotes":quotes
            }),
        )
        .unwrap()
}

#[test]
fn csv_is_scoped_in_script_order_and_guards_all_untrusted_cells() {
    let mut p = sample();
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["productionNumber"] = json!("012B");
    p["elements"][0]["owner"] = json!("  @Formula");
    p["elements"][0]["name"] = json!("=X,\"Shape\"");
    p["breakdown"][0]["notes"] = json!("＝note\nmore");
    p["breakdown"][0]["anchor"]["quote"] = json!("+Original");
    let r = report(&p, "csv", json!(["t2", "t1"]), true, true);
    let csv = r["content"].as_str().unwrap();
    assert_eq!(r["count"], 2);
    assert!(csv.starts_with("\u{feff}scene_id,order,production_number,"));
    assert!(csv.ends_with("\r\n"));
    assert!(csv.find("\"port\"").unwrap() < csv.find("\"cabin\"").unwrap());
    for cell in [
        "\"\t  @Formula\"",
        "\"\t=X,\"\"Shape\"\"\"",
        "\"\t＝note\nmore\"",
        "\"\t+Original\"",
        "\"changed\"",
        "\"012B\"",
        "\"true\"",
    ] {
        assert!(csv.contains(cell), "{cell} in {csv}");
    }
    let report = report(&p, "csv", json!(["t1"]), false, false);
    let csv = report["content"].as_str().unwrap();
    for hidden in [
        "+Original",
        "element_notes",
        "original_quote",
        "Production note",
        "Private lore",
        "cabin",
        "lamp",
        "Hidden scene note",
    ] {
        assert!(!csv.contains(hidden), "{hidden}");
    }
}

#[test]
fn sheets_escape_group_by_category_and_label_stale_or_omitted_anchors() {
    let mut p = sample();
    p["scenes"][0]["title"] = json!("Dock <&>");
    p["scenes"][0]["omitted"] = json!(true);
    p["scenes"][0]["productionNumber"] = json!("001A");
    p["elements"][0]["notes"] = json!("</script><img src=x>");
    p["breakdown"][1]["anchor"]["sceneId"] = json!("port");
    p["breakdown"].as_array_mut().unwrap().extend([
        tag("t3", "rope", 16, "ROPE"),
        json!({"id":"t4","elementId":"cord","quantity":31,"notes":"","anchor":{"sceneId":"gone"}}),
    ]);
    let r = report(&p, "sheets", json!(["t4", "t3", "t2", "t1"]), true, true);
    let html = r["content"].as_str().unwrap();
    assert_eq!(r["count"], 4);
    assert_eq!(html.matches("<article>").count(), 2);
    assert_eq!(html.matches(">Props</h2>").count(), 2);
    for text in [
        "&lt;/script&gt;&lt;img src=x&gt;",
        "Dock &lt;&amp;&gt;",
        "Missing scene",
        "Check anchor · missing",
        "OMITTED",
        "001A",
        "Qty 31",
        "ROPE",
        "Hand knot",
        "default-src 'none'",
    ] {
        assert!(html.contains(text), "{text}");
    }
    for leak in [
        "<img",
        "</script>",
        "Hidden scene note",
        "Private lore",
        "A rope and a ROPE.",
    ] {
        assert!(!html.contains(leak), "{leak}");
    }
    let r = report(&p, "sheets", json!(["t3"]), false, false);
    let html = r["content"].as_str().unwrap();
    assert!(!html.contains("ROPE") && !html.contains("img src") && !html.contains("gone"));
    let mut db = Store::open(":memory:").unwrap();
    for ids in [json!([]), json!(["t1", "t1"]), json!(["gone"])] {
        assert_eq!(
            db.call(
                "breakdownReport",
                json!({"project":p,"format":"csv","ids":ids,"notes":false,"quotes":false})
            )
            .unwrap_err()
            .code(),
            "invalid"
        );
    }
}

#[test]
fn legacy_projects_remain_valid_and_only_lossless_exports_contain_the_breakdown() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p.as_object_mut().unwrap().remove("elements");
    p.as_object_mut().unwrap().remove("breakdown");
    assert_eq!(check(&p), json!([]));
    let mut p = db.call("save", json!({"project":p})).unwrap();
    assert!(p.get("breakdown").is_none() && p.get("elements").is_none());
    p["elements"] = sample()["elements"].clone();
    p["breakdown"] = sample()["breakdown"].clone();
    let saved = db.call("save", json!({"project":p})).unwrap();
    let lossless = db
        .call("export", json!({"project":saved,"format":"json"}))
        .unwrap();
    let imported = db
        .call("import", json!({"text":lossless,"format":"json"}))
        .unwrap();
    for field in ["elements", "breakdown"] {
        assert_eq!(saved[field], imported[field]);
    }
    for format in ["fdx", "fountain", "csv"] {
        let r = db
            .call("export", json!({"project":saved,"format":format}))
            .unwrap();
        assert!(!r.as_str().unwrap().contains("Production note"));
    }
    let package = db
        .call(
            "runtimeBuild",
            json!({"project":saved,"options":{
        "startSceneId":"","reachableOnly":false,"directions":true,"audio":true,
        "locales":[],"requireFinal":true,"allowFallback":true},"emit":true}),
        )
        .unwrap();
    let text = package["content"].as_str().unwrap();
    for private in [
        "Production note",
        "Key light",
        "Hand knot",
        "breakdown",
        "elements",
    ] {
        assert!(!text.contains(private));
    }
    let old = db
        .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
        .unwrap();
    assert!(old.get("elements").is_none());
    let restored = db
        .call("restore", json!({"id":"p","revision":3,"fromRevision":2}))
        .unwrap();
    for field in ["elements", "breakdown"] {
        assert_eq!(restored[field], saved[field]);
    }
}

#[test]
fn bookmarks_search_and_references_resolve_elements_in_the_requested_revision() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":sample()})).unwrap();
    let pin =
        json!({"id":"saved","kind":"element","targetId":"cord","folderId":"","label":"","note":""});
    db.call(
        "bookmarkSave",
        json!({"id":"p","revision":1,"version":0,"folders":[],"items":[pin]}),
    )
    .unwrap();
    for (needle, field) in [
        ("cord", "id"),
        ("Crew A", "owner"),
        ("Production note", "notes"),
        ("Rope", "name"),
    ] {
        let mut query =
            json!({"id":"p","revision":1,"query":{"text":needle,"areas":["breakdown"]}});
        let hits = db.call("projectSearch", query.clone()).unwrap();
        assert_eq!(hits["areas"]["breakdown"], 1);
        assert_eq!(hits["hits"][0]["kind"], "element");
        assert_eq!(hits["hits"][0]["field"], field);
        assert_eq!(hits["hits"][0]["editable"], field != "id");
        if field != "id" {
            query["selection"] = json!({"all":true,"ordinals":[]});
            query["query"]["replacement"] = json!("Replaced");
            let r = db.call("projectReplace", query).unwrap();
            assert_eq!(r["project"]["elements"][0][field], "Replaced");
            assert_eq!(r["project"]["breakdown"], sample()["breakdown"]);
        }
    }
    let moved = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
    p["scenes"][1]["blocks"].as_array_mut().unwrap().push(moved);
    db.call("save", json!({"project":p})).unwrap();
    let mut read = |kind: &str, id: &str, revision: i64| {
        db.call(
            "referenceRead",
            json!({"id":"p","kind":kind,"targetId":id,"revision":revision}),
        )
        .unwrap()
    };
    let linked = |r: &Value, kind: &str, id: &str| {
        r["context"]["labels"]
            .as_array()
            .unwrap()
            .iter()
            .any(|label| label["kind"] == kind && label["targetId"] == id)
    };
    let r = read("element", "cord", 1);
    assert_eq!(r["record"], p["elements"][0]);
    assert_eq!(r["context"]["tags"], json!([p["breakdown"][0]]));
    assert!(
        linked(&r, "entry", "line") && linked(&r, "scene", "port") && linked(&r, "block", "rope")
    );
    assert!(linked(&read("element", "cord", 2), "scene", "cabin"));
    assert!(!linked(&read("scene", "port", 2), "element", "cord"));
    for (kind, id) in [("scene", "cabin"), ("block", "rope"), ("entry", "line")] {
        assert!(linked(&read(kind, id, 2), "element", "cord"));
    }
    assert_eq!(
        db.call("bookmarkList", json!({"id":"p"})).unwrap()["items"],
        json!([pin])
    );
}

#[test]
fn actions_require_editor_access_on_an_active_project() {
    let mut db = Store::open(":memory:").unwrap();
    let directory = [
        ("owner", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    let [owner, writer, reader] = &directory;
    let requests = [
        (
            "breakdownChanges",
            json!({"id":"p","fromRevision":1,"toRevision":2}),
        ),
        (
            "breakdownChanges",
            json!({"id":"p","fromRevision":1,"toRevision":2,"export":{"format":"csv","rows":[0]}}),
        ),
        ("breakdownCheck", json!({"project":sample()})),
        (
            "breakdownSuggest",
            json!({"project":sample(),"elementId":"cord"}),
        ),
        (
            "breakdownReport",
            json!({"project":sample(),"ids":["t1"],"format":"csv","notes":false,"quotes":false}),
        ),
    ];
    for (action, body) in &requests {
        assert_eq!(
            db.workspace_call(Some(reader), action, body.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        db.managed_call(actor, &directory, action, payload)
    };
    for (action, body) in &requests {
        assert_eq!(
            call(writer, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    let mut saved = call(owner, "save", json!({"project":sample()})).unwrap();
    saved["breakdown"][0]["quantity"] = json!(3);
    call(owner, "save", json!({"project":saved})).unwrap();
    let grant = |version, access| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    for (action, body) in &requests {
        call(writer, action, body.clone()).unwrap();
    }
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, body) in &requests {
        assert_eq!(
            call(writer, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
    call(owner, "archive", json!({"id":"p","revision":2})).unwrap();
    for (action, body) in &requests {
        assert_eq!(
            call(owner, action, body.clone()).unwrap_err().code(),
            "forbidden"
        );
    }
}

fn merge(
    local: fn(&mut Value),
    latest: fn(&mut Value),
    reverse: bool,
    choose_local: Option<bool>,
) -> (Value, Value) {
    let mut db = Store::open(":memory:").unwrap();
    let mut left = db.call("save", json!({"project":sample()})).unwrap();
    let mut right = left.clone();
    local(&mut left);
    latest(&mut right);
    if reverse {
        std::mem::swap(&mut left, &mut right);
    }
    db.call("save", json!({"project":right})).unwrap();
    let mut request = json!({"project":left,"latestRevision":2});
    let review = db.call("mergePreview", request.clone()).unwrap();
    let conflicts = review["conflicts"].as_array().unwrap();
    assert_eq!(
        conflicts.len(),
        usize::from(choose_local.is_some()),
        "{review}"
    );
    if let Some(choose) = choose_local {
        assert_eq!(
            db.call("mergeApply", request.clone()).unwrap_err().code(),
            "invalid"
        );
        let side = if choose != reverse { "local" } else { "latest" };
        request["resolutions"] = json!([{"id":conflicts[0]["id"],"side":side}]);
    }
    let preview = db.call("mergePreview", request.clone()).unwrap();
    assert!(preview["problem"].is_null(), "{preview}");
    let result = db.call("mergeApply", request).unwrap();
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), result);
    for key in ["elements", "breakdown"] {
        assert_eq!(preview["result"][key], result[key]);
    }
    (review["conflicts"][0]["path"].clone(), result)
}

#[test]
fn concurrent_tags_merge_independently_and_reanchors_are_atomic() {
    let (_, p) = merge(
        |p| {
            p["elements"][0]["owner"] = json!("Alex");
            p["breakdown"][0]["quantity"] = json!(4);
            p["scenes"][0]["blocks"] = json!([]);
        },
        |p| {
            p["elements"][0]["status"] = json!("ready");
            p["breakdown"][0]["notes"] = json!("Braided");
            p["breakdown"]
                .as_array_mut()
                .unwrap()
                .push(tag("new", "rope", 16, "ROPE"));
        },
        false,
        None,
    );
    assert_eq!(p["elements"][0]["owner"], "Alex");
    assert_eq!(p["elements"][0]["status"], "ready");
    assert_eq!(p["breakdown"][0]["quantity"], 4);
    assert_eq!(p["breakdown"][0]["notes"], "Braided");
    assert_eq!(check(&p)[2]["state"], "missing");

    for choose in [false, true] {
        let (path, p) = merge(
            |p| p["breakdown"][0]["anchor"]["start"] = json!(2),
            |p| p["breakdown"][0]["anchor"]["quote"] = json!("rope and"),
            false,
            Some(choose),
        );
        assert_eq!(path, json!(["breakdown", "t1", "anchor"]));
        let a = &p["breakdown"][0]["anchor"];
        assert_eq!(a["start"], if choose { 2 } else { 5 });
        assert_eq!(a["quote"], if choose { "rope" } else { "rope and" });
    }
}

#[test]
fn concurrent_element_and_entry_deletions_protect_all_dependents() {
    for reverse in [false, true] {
        for delete in [false, true] {
            let (path, p) = merge(
                |p| {
                    p["elements"].as_array_mut().unwrap().remove(0);
                    p["breakdown"].as_array_mut().unwrap().remove(0);
                },
                |p| {
                    p["breakdown"]
                        .as_array_mut()
                        .unwrap()
                        .push(tag("new", "rope", 16, "ROPE"));
                    p["elements"][1]["owner"] = json!("Sam");
                },
                reverse,
                Some(delete),
            );
            assert_eq!(path, json!(["elements", "cord", "$references"]));
            assert_eq!(
                p["breakdown"].as_array().unwrap().len(),
                if delete { 1 } else { 3 }
            );
            assert_eq!(
                p["elements"].as_array().unwrap().last().unwrap()["owner"],
                "Sam"
            );
            let (path, p) = merge(
                |p| {
                    p["world"]["entries"] = json!([]);
                    p["elements"][0].as_object_mut().unwrap().remove("entryId");
                },
                |p| {
                    p["elements"][1]["entryId"] = json!("line");
                    p["elements"][0]["notes"] = json!("Retain this note");
                },
                reverse,
                Some(delete),
            );
            assert_eq!(path, json!(["world", "entries", "line", "$references"]));
            assert_eq!(p["elements"][0]["notes"], "Retain this note");
            for i in [0, 1] {
                assert_eq!(p["elements"][i]["entryId"].is_null(), delete);
            }
        }
    }
}

#[test]
fn large_tag_set_resolves_in_one_pass_and_reference_tags_are_bounded() {
    let mut p = sample();
    p["scenes"][0]["blocks"][0]["text"] = json!("a".repeat(30_001));
    p["breakdown"] = Value::Array(
        (0..30_000)
            .rev()
            .map(|i| tag(&format!("t{i}"), "rope", i, "a"))
            .collect(),
    );
    let mut db = Store::open(":memory:").unwrap();
    let saved = db.call("save", json!({"project":p})).unwrap();
    let r = db
        .call(
            "referenceRead",
            json!({"id":"p","kind":"element","targetId":"cord"}),
        )
        .unwrap();
    assert_eq!(r["context"]["tags"].as_array().unwrap().len(), 256);
    assert_eq!(r["context"]["truncated"], true);
    let rows = check(&saved);
    assert_eq!(rows[0]["start"], 29_999);
    assert_eq!(rows[29_999]["start"], 0);
    assert!(
        rows.as_array()
            .unwrap()
            .iter()
            .all(|r| r["state"] == "exact")
    );
    p["breakdown"]
        .as_array_mut()
        .unwrap()
        .push(tag("extra", "rope", 30_000, "a"));
    assert_eq!(
        db.call("validate", json!({"project":p}))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

fn compare(db: &mut Store, from: i64, to: i64) -> Value {
    db.call(
        "breakdownChanges",
        json!({"id":"p","fromRevision":from,"toRevision":to}),
    )
    .unwrap()
}

fn save(db: &mut Store, p: &Value) -> Value {
    db.call("save", json!({"project":p})).unwrap()
}

#[test]
fn production_changes_track_the_actual_scene_across_reorders_moves_omissions_and_deletions() {
    let mut db = Store::open(":memory:").unwrap();
    let mut first = sample();
    first["scenes"][1]["productionNumber"] = json!("2A");
    let mut p = save(&mut db, &first);
    p["scenes"].as_array_mut().unwrap().reverse();
    p["scenes"][0]["notes"] = json!("Other scene notes");
    p["breakdown"].as_array_mut().unwrap().reverse();
    p = save(&mut db, &p);
    assert_eq!(compare(&mut db, 1, 2)["rows"], json!([]));
    let line = p["scenes"][1]["blocks"].as_array_mut().unwrap().remove(0);
    p["scenes"][0]["blocks"].as_array_mut().unwrap().push(line);
    p = save(&mut db, &p);
    let moved = compare(&mut db, 1, 3);
    let rows = moved["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[0]["sceneId"], "cabin");
    assert_eq!(rows[0]["kind"], "added");
    assert_eq!(rows[0]["after"]["tags"][0]["paragraph"], 2);
    assert_eq!(rows[1]["sceneId"], "port");
    assert_eq!(rows[1]["kind"], "removed");
    p["scenes"][0]["omitted"] = json!(true);
    p = save(&mut db, &p);
    let omitted = compare(&mut db, 3, 4);
    for r in omitted["rows"].as_array().unwrap() {
        assert_eq!(r["kind"], "removed");
        assert_eq!(r["fields"], json!(["omitted"]));
        assert!(r["after"].is_null());
    }
    p["scenes"][0]["omitted"] = json!(false);
    p = save(&mut db, &p);
    assert_eq!(
        compare(&mut db, 4, 5)["rows"][0]["fields"],
        json!(["resumed"])
    );
    assert_eq!(compare(&mut db, 3, 5)["rows"], json!([]));
    p["scenes"].as_array_mut().unwrap().remove(0);
    save(&mut db, &p);
    let deleted = compare(&mut db, 1, 6);
    assert_eq!(deleted["rows"][0]["after"]["review"], 1);
    assert_eq!(deleted["rows"][0]["after"]["tags"][0]["state"], "missing");
    assert_eq!(deleted["rows"][1]["fields"], json!(["deletedScene"]));
}

#[test]
fn production_changes_preserve_a_lower_quantity_and_report_assignment_and_passage_details() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["breakdown"].as_array_mut().unwrap().push(
        json!({"id":"room","elementId":"cord","quantity":5,"notes":"","anchor":{"sceneId":"port"}}),
    );
    p = save(&mut db, &p);
    p["breakdown"][0]["quantity"] = json!(4);
    p = save(&mut db, &p);
    let delta = compare(&mut db, 1, 2);
    let row = &delta["rows"][0];
    assert_eq!(row["fields"], json!(["quantity"]));
    assert_eq!(row["before"]["peak"], 5);
    assert_eq!(row["after"]["peak"], 5);
    assert_eq!(row["after"]["tags"][1]["quantity"], 4);
    p["world"]["entries"][0]["name"] = json!("Mooring");
    p["elements"][0]["owner"] = json!("Props crew");
    p["elements"][0]["status"] = json!("ready");
    p["elements"][0]["category"] = json!("Deck");
    p["elements"][0]["name"] = json!("Green rope");
    p["scenes"][0]["productionNumber"] = json!("12A");
    p["scenes"][0]["heading"] = json!("EXT. DOCK");
    p["scenes"][0]["blocks"][0]["text"] = json!("New words");
    p["breakdown"][0]["notes"] = json!("Changed tag note");
    p = save(&mut db, &p);
    let result = compare(&mut db, 2, 3);
    assert_eq!(result["rows"].as_array().unwrap().len(), 1);
    assert_eq!(
        result["rows"][0]["fields"],
        json!([
            "number", "scene", "name", "category", "owner", "status", "entry", "passage", "notes"
        ])
    );
    assert_eq!(result["rows"][0]["after"]["review"], 1);
    assert_eq!(result["before"]["elements"]["cord"]["owner"], "Crew A");
    assert_eq!(result["after"]["elements"]["cord"]["entry"], "Mooring");
    assert_eq!(result["after"]["scenes"]["port"]["productionNumber"], "12A");
    assert!(!result.to_string().contains("New words"));
    assert!(!result.to_string().contains("Changed tag note"));
    assert!(!result.to_string().contains("Key light"));
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}

#[test]
fn production_reports_use_only_ordered_rows_from_a_valid_pair_and_exclude_private_fields() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, &sample());
    p["elements"][0]["owner"] = json!("=PrivateFormula");
    p["elements"][0]["name"] = json!("<i>Rope</i>");
    p["scenes"][0]["blocks"][0]["text"] = json!("Other words");
    p["breakdown"][1]["quantity"] = json!(6);
    save(&mut db, &p);
    let request = json!({"id":"p","fromRevision":1,"toRevision":2});
    for format in ["csv", "sheets"] {
        let mut input = request.clone();
        input["export"] = json!({"format":format,"rows":[0]});
        let r = db.call("breakdownChanges", input).unwrap();
        assert_eq!(r["count"], 1);
        let content = r["content"].as_str().unwrap();
        for private in [
            "Hidden scene note",
            "Production note",
            "Hand knot",
            "Other words",
            "a ROPE",
            "Private lore",
            "Key light",
            "CABIN",
        ] {
            assert!(!content.contains(private), "{private}");
        }
        if format == "csv" {
            assert!(content.contains("\t=PrivateFormula"));
            assert!(content.contains("t1:1:2:changed"));
            assert_eq!(content.lines().count(), 2);
        } else {
            assert!(content.contains("&lt;i&gt;Rope&lt;/i&gt;"));
            assert!(!content.contains("<i>"));
            assert!(content.contains("Tags to check · 1"));
        }
    }
    for rows in [
        json!([]),
        json!([1, 0]),
        json!([0, 0]),
        json!([2]),
        json!([-1]),
    ] {
        let mut input = request.clone();
        input["export"] = json!({"format":"csv","rows":rows});
        assert!(db.call("breakdownChanges", input).is_err());
    }
    for (from, to) in [(0, 2), (1, 1), (2, 1), (1, 3)] {
        assert!(
            db.call(
                "breakdownChanges",
                json!({"id":"p","fromRevision":from,"toRevision":to})
            )
            .is_err()
        );
    }
    let mut extra = request;
    extra["project"] = p;
    assert!(db.call("breakdownChanges", extra).is_err());
}

fn draft() -> Value {
    json!({"elements":[],"removeElements":[],"tags":[],"removeTags":[]})
}
fn preview(revision: i64, draft: &Value, query: Value) -> Value {
    json!({"id":"p","revision":revision,"draft":draft,"query":query})
}
fn edit(revision: i64, draft: &Value) -> Value {
    json!({"id":"p","revision":revision,"entries":[],"removeEntries":[],"templates":[],"removeTemplates":[],"assets":[],"breakdown":draft})
}

#[test]
fn paged_drafts_share_selected_reports_mentions_and_offsets_with_full_breakdowns() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = sample();
    p["scenes"][1]["section"] = json!("Second act");
    let mut line = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(0);
    line["text"] = json!("🌐🌐 🌊 A rope and a ROPE.");
    p["scenes"][1]["blocks"].as_array_mut().unwrap().push(line);
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let q = json!({"id":"p","revision":1,"breakdown":true});
    let view = db.call("scriptWorld", q).unwrap();
    assert_eq!(view["catalog"]["production"]["elements"], p["elements"]);
    assert_eq!(view["catalog"]["production"]["breakdown"], p["breakdown"]);
    assert_eq!(view["rows"][1]["section"], "Second act");
    assert_eq!(view["rows"][1]["blocks"], json!([]));
    for secret in [
        "Hidden scene note",
        "Private lore",
        "A lamp.",
        "rope and a ROPE",
    ] {
        assert!(!view.to_string().contains(secret));
    }
    let mut patch = draft();
    p["revision"] = json!(1);
    p["elements"][0]["owner"] = json!("Crew B");
    p["breakdown"][0]["quantity"] = json!(7);
    patch["elements"] = json!([p["elements"][0]]);
    patch["tags"] = json!([p["breakdown"][0]]);
    let mut rows = db
        .call(
            "scriptBreakdown",
            preview(1, &patch, json!({"kind":"breakdownCheck"})),
        )
        .unwrap()["rows"]
        .take();
    assert_eq!(rows[0]["line"], 2);
    rows[0].as_object_mut().unwrap().remove("line");
    assert_eq!(rows, check(&p));
    assert_eq!(rows[0]["state"], "shifted");
    for format in ["csv", "sheets"] {
        let q = json!({"kind":"breakdownReport","ids":["t1"],"format":format,"notes":true,"quotes":true});
        let paged = db.call("scriptBreakdown", preview(1, &patch, q)).unwrap();
        assert_eq!(paged, report(&p, format, json!(["t1"]), true, true));
        assert!(!paged.to_string().contains("Key light"));
    }
    let full = db
        .call(
            "breakdownSuggest",
            json!({"project":p,"elementId":"cord","sceneIds":["cabin"]}),
        )
        .unwrap();
    let q = json!({"kind":"breakdownSuggest","elementId":"cord","sceneIds":["cabin"]});
    let paged = db.call("scriptBreakdown", preview(1, &patch, q)).unwrap();
    assert_eq!(paged["matches"], full["matches"]);
    assert_eq!(paged["matches"].as_array().unwrap().len(), 2);
    assert_eq!(
        paged["contexts"][0],
        json!({"before":"A lamp. A ","after":". A ropeway.","line":1})
    );
    assert_eq!(paged["contexts"][1]["line"], 2);
    let unchanged = db
        .call(
            "scriptWorld",
            json!({"id":"p","revision":1,"breakdown":true}),
        )
        .unwrap();
    assert_eq!(unchanged, view);
    let mut receipt = edit(1, &patch);
    receipt["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    let committed = db.call("saveScriptWorld", receipt.clone()).unwrap();
    assert_eq!(committed["revision"], 2);
    assert_eq!(
        db.call("saveScriptWorld", receipt.clone()).unwrap(),
        committed
    );
    let mut repair = draft();
    p["breakdown"][0]["anchor"]["sceneId"] = json!("cabin");
    p["breakdown"][0]["anchor"]["start"] = json!(10);
    repair["tags"] = json!([p["breakdown"][0]]);
    db.call("saveScriptWorld", edit(2, &repair)).unwrap();
    assert_eq!(
        db.call("saveScriptWorld", receipt).unwrap_err().code(),
        "conflict"
    );
    let full = db
        .call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    for field in ["scenes", "elements", "breakdown", "world"] {
        assert_eq!(full[field], p[field], "{field}");
    }
}

#[test]
fn paged_tags_reject_wrong_passages_cross_scene_attachment_and_partial_deletions_atomically() {
    let mut db = Store::open(":memory:").unwrap();
    let p = sample();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    for anchor in [
        json!({"sceneId":"cabin","blockId":"rope","start":5,"quote":"rope"}),
        json!({"sceneId":"port","blockId":"rope","start":4,"quote":"rope"}),
        json!({"sceneId":"port","blockId":"rope","start":5,"quote":"ROPE"}),
        json!({"sceneId":"port","blockId":"unknown","start":5,"quote":"rope"}),
        json!({"sceneId":"unknown"}),
    ] {
        let mut delta = draft();
        let mut changed = p["breakdown"][0].clone();
        changed["anchor"] = anchor;
        delta["tags"] = json!([changed]);
        delta["removeTags"] = json!(["t2"]);
        assert_eq!(
            db.call("saveScriptWorld", edit(1, &delta))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let mut delta = draft();
    delta["removeElements"] = json!(["cord"]);
    assert_eq!(
        db.call("saveScriptWorld", edit(1, &delta))
            .unwrap_err()
            .code(),
        "invalid"
    );
    let mut linked = p["elements"][0].clone();
    linked["entryId"] = json!("absent");
    let mut invalid = draft();
    invalid["elements"] = json!([linked]);
    assert_eq!(
        db.call("saveScriptWorld", edit(1, &invalid))
            .unwrap_err()
            .code(),
        "invalid"
    );
    let mut mixed = edit(1, &draft());
    mixed["objectives"] = json!({"changed":[],"removed":[]});
    assert_eq!(
        db.call("saveScriptWorld", mixed).unwrap_err().code(),
        "invalid"
    );
    let before = db
        .call(
            "scriptWorld",
            json!({"id":"p","revision":1,"breakdown":true}),
        )
        .unwrap();
    assert_eq!(before["catalog"]["production"]["breakdown"], p["breakdown"]);
    delta["removeTags"] = json!(["t1"]);
    db.call("saveScriptWorld", edit(1, &delta)).unwrap();
    let full = db
        .call("compactScript", json!({"id":"p","revision":2}))
        .unwrap();
    assert_eq!(full["elements"], json!([p["elements"][1]]));
    assert_eq!(full["breakdown"], json!([p["breakdown"][1]]));
    assert_eq!(full["scenes"], p["scenes"]);
}

#[test]
fn oversized_requirements_follow_the_live_paragraph_across_storage_boundaries() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = save(&mut db, &sample());
    let mut expected = p.clone();
    let mut line = expected["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .remove(0);
    line["text"] = json!("🎬 🌊 A rope and a ROPE.");
    expected["scenes"][1]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(line);
    p["scenes"] = expected["scenes"].clone();
    let mut notes = Vec::new();
    let mut seed = 739u64;
    for i in 2..528 {
        let id = format!("place-{i}");
        let mut text = String::new();
        for _ in 0..1500 {
            use std::fmt::Write;
            seed = (seed * 48271) % 2147483647;
            write!(text, "{seed:08x} 港").unwrap();
        }
        let mut scene = json!({"id":id,"title":id,"heading":"","notes":text,"synopsis":"","status":"draft","blocks":[],"choices":[]});
        if i == 527 {
            scene["blocks"] = json!([{"id":"far","kind":"action","speaker":"","text":"🌊 Hawser"}]);
        }
        p["scenes"].as_array_mut().unwrap().push(scene);
        notes.push(json!({"id":id,"before":text,"after":""}));
    }
    assert!(p.to_string().len() > 8 * 1024 * 1024);
    db.call("expandScript", json!({"id":"p","revision":1,"project":p}))
        .unwrap();
    let page = db
        .call(
            "scriptWorld",
            json!({"id":"p","revision":2,"breakdown":true,"offset":512}),
        )
        .unwrap();
    assert_eq!(page["rows"].as_array().unwrap().len(), 16);
    assert!(page.get("catalog").is_none());
    let q = json!({"kind":"breakdownSuggest","elementId":"cord","sceneIds":["place-527"]});
    let matches = db.call("scriptBreakdown", preview(2, &draft(), q)).unwrap();
    let anchor = &matches["matches"][0];
    assert_eq!(
        anchor,
        &json!({"sceneId":"place-527","blockId":"far","start":3,"quote":"Hawser"})
    );
    let mut delta = draft();
    delta["tags"] = json!([{"id":"added","elementId":"cord","quantity":11,"notes":"Hidden supplier","anchor":anchor}]);
    db.call("saveScriptWorld", edit(2, &delta)).unwrap();
    let mut other = Store::open(":memory:").unwrap();
    save(&mut other, &sample());
    save(&mut other, &expected);
    assert_eq!(compare(&mut db, 1, 2), compare(&mut other, 1, 2));
    let report = compare(&mut db, 2, 3);
    assert_eq!(report["rows"].as_array().unwrap().len(), 1);
    assert_eq!(report["rows"][0]["after"]["peak"], 11);
    assert_eq!(report["rows"][0]["after"]["tags"][0]["paragraph"], 1);
    let output = db
        .call(
            "breakdownChanges",
            json!({"id":"p","fromRevision":2,"toRevision":3,"export":{"format":"csv","rows":[0]}}),
        )
        .unwrap();
    assert!(!output.to_string().contains("Hidden supplier"));
    db.call(
        "saveScriptCards",
        json!({"id":"p","revision":3,"notes":notes}),
    )
    .unwrap();
    let full = db
        .call("compactScript", json!({"id":"p","revision":4}))
        .unwrap();
    assert_eq!(
        compare(&mut db, 2, full["revision"].as_i64().unwrap()),
        report
    );
    assert_eq!(compare(&mut db, 2, 3), report);
}

#[test]
fn paged_breakdown_checks_and_saves_recheck_revision_and_access() {
    let users = [("owner", Role::Admin), ("writer", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut call =
        |who: usize, action: &str, body: Value| db.managed_call(&users[who], &users, action, body);
    call(0, "createPagedScript", json!({"project":sample()})).unwrap();
    let grant = |version, access: &str| json!({"id":"p","version":version,"owner":"owner","members":[{"username":"writer","access":access}]});
    call(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    let q = json!({"kind":"breakdownCheck"});
    call(1, "scriptBreakdown", preview(1, &draft(), q.clone())).unwrap();
    let mut delta = draft();
    delta["removeTags"] = json!(["t2"]);
    call(0, "saveScriptWorld", edit(1, &delta)).unwrap();
    assert_eq!(
        call(1, "scriptBreakdown", preview(1, &draft(), q.clone()))
            .unwrap_err()
            .code(),
        "conflict"
    );
    assert_eq!(
        call(1, "saveScriptWorld", edit(1, &delta))
            .unwrap_err()
            .code(),
        "conflict"
    );
    call(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for (action, body) in [
        (
            "scriptWorld",
            json!({"id":"p","revision":2,"breakdown":true}),
        ),
        ("scriptBreakdown", preview(2, &draft(), q)),
        ("saveScriptWorld", edit(2, &draft())),
        (
            "breakdownChanges",
            json!({"id":"p","fromRevision":1,"toRevision":2}),
        ),
    ] {
        assert_eq!(call(1, action, body).unwrap_err().code(), "forbidden");
    }
}
