use plotema_core::Store;
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"film", "title":"Sky", "revision":0, "updatedAt":0,
        "characters":[
            {"id":"a","name":"June","description":"","color":"#adaacc"},
            {"id":"b","name":"Rae","description":"","color":"#ddaa44"}
        ],
        "scenes":[{
            "id":"s","title":"Bridge","status":"draft","heading":"","synopsis":"","notes":"",
            "blocks":[
                {"id":"cue","kind":"parenthetical","speaker":"","text":"  quietly "},
                {"id":"line1","kind":"dialogue","speaker":"a","text":"Hello.",
                    "meta":{"direction":"soft","listener":"b"}},
                {"id":"line2","kind":"dialogue","speaker":"b","text":"Hello.",
                    "meta":{"translations":{"pt-br":{"text":"Oi","status":"final"}}}}
            ],
            "choices":[{"id":"c","label":"Stay","condition":"","effect":"","target":"s"}]
        }]
    })
}

fn export(store: &mut Store, project: &Value) -> String {
    store
        .call(
            "export",
            json!({"project":project,"format":"csv","locale":"pt-BR"}),
        )
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

fn preview(store: &mut Store, project: &Value, text: &str) -> Value {
    store
        .call("translations", json!({"project":project,"text":text}))
        .unwrap()
}

#[test]
fn validate_checks_the_combined_project_without_creating_a_revision() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    assert_eq!(
        store.call("validate", json!({"project":p})).unwrap(),
        Value::Null
    );
    p["scenes"][0]["blocks"][2]["meta"]["translations"]["pt-BR"] =
        json!({"text":"duplicate","status":"draft"});
    assert_eq!(
        store
            .call("validate", json!({"project":p}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    let mut large = project();
    large["scenes"][0]["notes"] = json!("x".repeat(8 * 1024 * 1024));
    assert_eq!(
        store
            .call("validate", json!({"project":large}))
            .unwrap_err()
            .code(),
        "invalid"
    );
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn returned_csv_is_an_ordered_read_only_preview_not_an_approval() {
    let mut store = Store::open(":memory:").unwrap();
    let p = store.call("save", json!({"project":project()})).unwrap();
    let csv = export(&mut store, &p);
    let result = preview(&mut store, &p, &csv);
    assert_eq!(
        result,
        json!({"locale":"pt-BR","rows":[
            {"id":"line1","before":"","after":"","status":"empty"},
            {"id":"line2","before":"Oi","after":"Oi","status":"unchanged"},
            {"id":"c","before":"","after":"","status":"unknown"}
        ]})
    );
    let edited = csv
        .replacen(
            "\"\",\"missing\"",
            "\"Olá, \"\"June\"\"!\r\nEstá aí?\",\"final\"",
            1,
        )
        .replace("\"Oi\",\"final\"", "\"Opa\",\"final\"");
    let result = preview(&mut store, &p, &edited);
    assert_eq!(
        result["rows"][0],
        json!({
            "id":"line1","before":"","after":"Olá, \"June\"!\r\nEstá aí?","status":"ready"
        })
    );
    assert_eq!(
        result["rows"][1],
        json!({
            "id":"line2","before":"Oi","after":"Opa","status":"conflict"
        })
    );
    let blank = csv.replace("\"Oi\",\"final\"", "\"  \",\"final\"");
    assert_eq!(
        preview(&mut store, &p, &blank)["rows"][1]["status"],
        "empty"
    );
    assert_eq!(store.call("get", json!({"id":"film"})).unwrap(), p);
}

#[test]
fn changed_context_never_becomes_a_ready_translation_even_if_words_match() {
    let mut store = Store::open(":memory:").unwrap();
    let p = project();
    let csv = export(&mut store, &p).replacen("\"\",\"missing\"", "\"Olá\",\"draft\"", 1);
    for (from, to) in [
        ("\"s\"", "\"new_scene\""),
        ("\"Bridge\"", "\"Port\""),
        ("\"a\"", "\"b\""),
        ("\"June\"", "\"Changed\""),
        ("\"Hello.\"", "\"Again.\""),
        ("\"b\"", "\"a\""),
        ("\"Rae\"", "\"Renamed\""),
        ("quietly · soft", "quietly · loud"),
    ] {
        let changed = csv.replacen(from, to, 1);
        assert_eq!(
            preview(&mut store, &p, &changed)["rows"][0]["status"],
            "stale",
            "{from}"
        );
    }
    let mut updated = p;
    updated["scenes"][0]["blocks"][0]["text"] = json!("Shout");
    assert_eq!(
        preview(&mut store, &updated, &csv)["rows"][0]["status"],
        "stale"
    );
    updated["scenes"][0]["blocks"][2]["text"] = json!("New source");
    let conflict = csv.replace("\"Oi\"", "\"Olá\"");
    assert_eq!(
        preview(&mut store, &updated, &conflict)["rows"][1]["status"],
        "stale"
    );
}

#[test]
fn csv_guards_and_embedded_newlines_round_trip_without_whitespace_loss() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["blocks"][2]["id"] = json!("-42");
    for text in [
        "=test,\r\n\"quote\"",
        " +1",
        "＠name",
        "\tindent",
        "\nintro",
        "\t=1",
        "  space  ",
    ] {
        p["scenes"][0]["blocks"][2]["text"] = json!(text);
        p["scenes"][0]["blocks"][2]["meta"]["translations"]["pt-br"]["text"] = json!(text);
        let csv = export(&mut store, &p);
        let row = &preview(&mut store, &p, &csv)["rows"][1];
        assert_eq!(
            *row,
            json!({"id":"-42","status":"unchanged","before":text,"after":text})
        );
    }
}

const HEADER: &str = "locale,line_id,translation,text,scene_id,type,speaker_id\n";
const LINE: &str = "pt-BR,line1,Olá,Hello.,s,dialogue,a";

#[test]
fn matches_only_stable_dialogue_ids_and_respects_reordered_columns_and_rows() {
    let mut store = Store::open(":memory:").unwrap();
    let csv = format!(
        "{HEADER}pt-br,line2,Oi,Hello.,s,dialogue,b\n{LINE}\n\
        pt-BR,,Empty ID,Hello.,s,dialogue,a\npt-BR,cue,Wrong kind,Hello.,s,dialogue,a\n\
        pt-BR,missing,Gone,Hello.,s,dialogue,b"
    );
    let result = preview(&mut store, &project(), &csv);
    assert_eq!(result["locale"], "pt-br");
    assert_eq!(result["rows"][0]["status"], "unchanged");
    assert_eq!(result["rows"][1]["status"], "ready");
    assert_eq!(result["rows"][1]["id"], "line1");
    for row in &result["rows"].as_array().unwrap()[2..] {
        assert_eq!(row["status"], "unknown");
    }
}

fn invalid(store: &mut Store, csv: &str) {
    let error = store
        .call("translations", json!({"project":project(),"text":csv}))
        .unwrap_err();
    assert_eq!(error.code(), "invalid");
}

#[test]
fn rejects_malformed_ambiguous_or_mixed_csv_as_a_whole() {
    let mut store = Store::open(":memory:").unwrap();
    for data in [
        "",
        "pt-BR,line2",
        "pt-BR,line1,Olá,Hello.,s,dialogue,a,extra",
        "pt-BR,line1,\"truncated,Hello.,s,dialogue,a",
        "pt-BR,line1,mis\"placed,Hello.,s,dialogue,a",
        "pt-BR,line1,\"trailing\"junk,Hello.,s,dialogue,a",
        "pt-BR,line1,x\0y,Hello.,s,dialogue,a",
        "pt-BR,line1,x,Hello.,s,other,a",
        "pt-BR,bad id,x,Hello.,s,dialogue,a",
        "pt--BR,line1,x,Hello.,s,dialogue,a",
    ] {
        invalid(&mut store, &format!("{HEADER}{data}"));
    }
    for key in ["unknown", "speaker_id", ""] {
        invalid(
            &mut store,
            &format!("{}{LINE}", HEADER.replace("translation", key)),
        );
    }
    invalid(&mut store, &format!("{HEADER}{LINE}\n{LINE}"));
    invalid(
        &mut store,
        &format!("{HEADER}{LINE}\nde,line2,Hallo,Hello.,s,dialogue,b"),
    );
    invalid(
        &mut store,
        "line_id,scene_id,type,speaker_id,text,translation\nline1,s,dialogue,a,Hello.,Olá",
    );
}

#[test]
fn bounds_files_columns_rows_and_utf8_translation_bytes() {
    let mut store = Store::open(":memory:").unwrap();
    invalid(
        &mut store,
        &format!("{HEADER}{LINE}{}", "\n".repeat(8 * 1024 * 1024)),
    );
    invalid(&mut store, &format!("{HEADER}{}", ",".repeat(200_000)));
    invalid(
        &mut store,
        &format!("{HEADER}{}", "de,,x,,s,dialogue,a\n".repeat(100_001)),
    );
    let limit = format!("{HEADER}{}", LINE.replace("Olá", &"á".repeat(32_768)));
    assert_eq!(
        preview(&mut store, &project(), &limit)["rows"][0]["status"],
        "ready"
    );
    invalid(&mut store, &limit.replace("á,", "áx,"));
}

fn incoming(text: &str) -> Value {
    json!({"id":"film","revision":2,"text":text})
}

fn returned_batch(text: &str) -> Value {
    json!({
        "id":"film","revision":2,"locale":"pt-BR","text":text,
        "requestId":uuid::Uuid::new_v4().to_string(),
        "selected":[{"kind":"block","id":"line1"},{"kind":"block","id":"line2"}],
        "overrides":[{"kind":"block","id":"line2"}]
    })
}

#[test]
fn paged_csv_checks_each_row_like_full_and_revalidates_the_actual_file_on_apply() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["blocks"][1]["meta"]["translations"] =
        json!({"ja":{"text":"今日は","status":"review"}});
    let csv = export(&mut store, &p)
        .replacen(
            "\"\",\"missing\"",
            "\"Olá, \"\"June\"\"!\r\nEstá aí?\",\"final\"",
            1,
        )
        .replace("\"Oi\",\"final\"", "\"Opa\",\"final\"");
    store.call("save", json!({"project":p})).unwrap();
    store
        .call("expandScript", json!({"id":"film","revision":1}))
        .unwrap();
    for file in [
        csv.clone(),
        csv.replace("Bridge", "Another bridge"),
        csv.replace("June", "JUNE"),
        csv.replace("quietly", "loudly"),
        csv.replace("Hello.", "Changed."),
        csv.replace("\"line2\"", "\"lost\""),
        csv.replace("Opa", "Oi"),
        csv.replace("Opa", "  "),
        csv.replace("\"Rae\"", "\"Other\""),
    ] {
        let expected = preview(&mut store, &p, &file);
        let mut value = store
            .call("scriptTranslationCsvPreview", incoming(&file))
            .unwrap();
        assert_eq!(
            value["rows"][0]["context"],
            json!({"source":"Hello.","scene":"Bridge","speaker":"June"})
        );
        for row in value["rows"].as_array_mut().unwrap() {
            row.as_object_mut().unwrap().remove("context");
        }
        assert_eq!(value, expected);
    }
    let apply = "applyScriptTranslationCsv";
    for (field, value) in [
        ("overrides", json!([])),
        ("overrides", json!([{"kind":"block","id":"line1"}])),
        (
            "selected",
            json!([{"kind":"choice","id":"c"},{"kind":"block","id":"line2"}]),
        ),
        (
            "selected",
            json!([{"kind":"block","id":"line1"},{"kind":"block","id":"line1"}]),
        ),
        ("locale", json!("fr")),
        ("text", json!(csv.replace("quietly", "loudly"))),
        ("text", json!(csv.replace("\"line2\"", "\"line1\""))),
        ("text", json!(csv.replace("Opa", "Oi"))),
        ("text", json!(csv.replace("Opa", ""))),
        ("text", json!(csv.replace("\"line1\"", "\"missing\""))),
    ] {
        let mut q = returned_batch(&csv);
        q[field] = value;
        assert_eq!(store.call(apply, q).unwrap_err().code(), "invalid");
    }
    let q = returned_batch(&csv);
    let response = store.call(apply, q.clone()).unwrap();
    assert_eq!(response["revision"], 3);
    assert_eq!(store.call(apply, q).unwrap(), response);
    assert_eq!(
        store.call(apply, returned_batch(&csv)).unwrap_err().code(),
        "conflict"
    );
    let result = store
        .call("compactScript", json!({"id":"film","revision":3}))
        .unwrap();
    let mut expected = p;
    expected["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-BR"] =
        json!({"text":"Olá, \"June\"!\r\nEstá aí?","status":"draft"});
    expected["scenes"][0]["blocks"][2]["meta"]["translations"]["pt-br"] =
        json!({"text":"Opa","status":"draft"});
    assert_eq!(result["scenes"], expected["scenes"]);
}

#[test]
fn paged_csv_prevents_partial_imports_and_enforces_editor_access_on_both_paths() {
    use plotema_core::{Account, Role};
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    let line = p["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .pop()
        .unwrap();
    p["scenes"].as_array_mut().unwrap().push(json!({
        "id":"t","title":"Sunset","status":"draft","heading":"","synopsis":"","notes":"",
        "blocks":[line],"choices":[]
    }));
    let csv = export(&mut store, &p)
        .replacen("\"\",\"missing\"", "\"Uma\",\"draft\"", 1)
        .replace("\"Oi\",\"final\"", "\"Outra\",\"final\"");
    store.call("save", json!({"project":p})).unwrap();
    store
        .call("expandScript", json!({"id":"film","revision":1}))
        .unwrap();
    store.enable_project_access().unwrap();
    let accounts = [
        ("Owner", Role::Admin),
        ("Author", Role::Editor),
        ("Reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut call = |actor: usize, action: &str, payload: Value| {
        store.managed_call(&accounts[actor], &accounts, action, payload)
    };
    call(
        0,
        "updateProjectAccess",
        json!({"id":"film","owner":null,"version":0,"members":[
        {"username":"Author","access":"editor"},{"username":"Reader","access":"reviewer"}]}),
    )
    .unwrap();
    let check = "scriptTranslationCsvPreview";
    let save = "applyScriptTranslationCsv";
    assert_eq!(
        call(2, check, incoming(&csv)).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(
        call(2, save, returned_batch(&csv)).unwrap_err().code(),
        "forbidden"
    );
    let before = call(1, check, incoming(&csv)).unwrap();
    call(
        1,
        "updateSceneReservation",
        json!({"id":"film","sceneId":"t","edit":{"kind":"reserve","revision":2}}),
    )
    .unwrap();
    assert_eq!(
        call(0, save, returned_batch(&csv)).unwrap_err().code(),
        "sceneReserved"
    );
    assert_eq!(call(0, check, incoming(&csv)).unwrap(), before);
    assert_eq!(call(1, save, returned_batch(&csv)).unwrap()["revision"], 3);
    assert_eq!(
        call(1, check, incoming(&csv)).unwrap_err().code(),
        "conflict"
    );
}

const REVIEW: &str = "previewScriptApproval";
const APPROVE: &str = "applyScriptApproval";

fn approval_project() -> Value {
    let mut p = project();
    let scene = &mut p["scenes"][0];
    scene["notes"] = json!("Private scene notes");
    scene["blocks"][0]["meta"] =
        json!({"translations":{"pt-BR":{"status":"draft","text":"Baixo"}}});
    scene["blocks"][1]["text"] = json!("Hello, {name}");
    scene["blocks"][1]["meta"]["translations"] = json!({
        "pt-br":{"status":"review","text":"Olá, {name}"},
        "ja":{"status":"draft","text":"Private other language"}
    });
    scene["choices"][0]["target"] = json!("t");
    scene["choices"][0]["translations"] = json!({"pt-BR":{"status":"draft","text":"Fique"}});
    p["scenes"].as_array_mut().unwrap().extend([
        json!({"id":"t","title":"Lantern","status":"draft","heading":"","synopsis":"","notes":"",
            "blocks":[
                {"id":"empty","kind":"action","speaker":"","text":"  "},
                {"id":"missing","kind":"action","speaker":"","text":"Dawn.",
                    "meta":{"translations":{"pt-BR":{"status":"review","text":" \t"}}}},
                {"id":"mismatch","kind":"dialogue","speaker":"b","text":"Take {n}.",
                    "meta":{"translations":{"pt-BR":{"status":"draft","text":"Leve."}}}}
            ],
            "choices":[{"id":"back","label":"Return","target":"s","condition":"","effect":"",
                "translations":{"pt-BR":{"status":"review","text":"Voltar"}}}]}),
        json!({"id":"u","title":"Unused","status":"draft","heading":"","synopsis":"","notes":"",
            "omitted":true,"productionNumber":"7","choices":[],"blocks":[{"id":"cut","kind":"action","speaker":"","text":"Depart.",
                "meta":{"translations":{"pt-BR":{"status":"draft","text":"Partir."}}}}]}),
    ]);
    p
}

fn approval(kind: &str, status: &str, query: &str) -> Value {
    json!({"id":"film","revision":1,"locale":"pt-BR","offset":0,
        "filter":{"kind":kind,"status":status,"query":query}})
}

fn confirm(mut preview: Value, expected: usize) -> Value {
    preview.as_object_mut().unwrap().remove("offset");
    preview["expected"] = json!(expected);
    preview["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    preview
}

#[test]
fn paged_approval_filters_visible_sources_and_reports_exceptions_without_private_notes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = approval_project();
    // Both the mismatch and the words used for searching are beyond the preview.
    let long = &mut p["scenes"][1]["blocks"][2];
    long["text"] = json!("Ž".repeat(4096) + "Take {n}.");
    long["meta"]["translations"]["pt-BR"]["text"] = json!("語".repeat(4096) + "Leve.");
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut report = db.call(REVIEW, approval("", "", "")).unwrap();
    let rows = report.as_object_mut().unwrap().remove("rows").unwrap();
    assert_eq!(
        report,
        json!({"revision":1,"offset":0,"total":8,"eligible":4,"changed":4,
        "scenes":2,"missing":1,"placeholders":1,"omitted":1,"final":1,"limited":false})
    );
    assert!(!rows.to_string().contains("Private"));
    assert_eq!(rows[1]["source"], "Hello, {name}");
    assert_eq!(rows[1]["text"], "Olá, {name}");
    assert_eq!(rows[1]["speaker"], "June");
    assert_eq!(rows[5]["source"], "Ž".repeat(4096) + "…");
    assert_eq!(rows[5]["text"], "語".repeat(4096) + "…");
    assert_eq!(rows[6]["sceneId"], "t");
    assert_eq!(rows[6]["kind"], "choice");
    let compact: Vec<_> = rows
        .as_array()
        .unwrap()
        .iter()
        .map(|r| json!([r["id"], r["reason"]]))
        .collect();
    assert_eq!(
        Value::Array(compact),
        json!([
            ["cue", null],
            ["line1", null],
            ["line2", "final"],
            ["c", null],
            ["missing", "missing"],
            ["mismatch", "placeholders"],
            ["back", null],
            ["cut", "omitted"]
        ])
    );
    for (kind, status, query, expected) in [
        ("choice", "draft", " LANTERN ", json!(["c"])),
        ("dialogue", "review", "june", json!(["line1"])),
        ("dialogue", "review", "Rae", json!(["line1"])),
        ("directions", "", "", json!(["cue", "missing", "cut"])),
        (
            "",
            "pending",
            "",
            json!(["cue", "line1", "c", "mismatch", "back", "cut"]),
        ),
        ("", "missing", "", json!(["missing"])),
        ("", "", "Take {n}", json!(["mismatch"])),
        ("", "", "Leve.", json!(["mismatch"])),
        ("", "", "voltar", json!(["back"])),
        ("", "", "private", json!([])),
    ] {
        let report = db.call(REVIEW, approval(kind, status, query)).unwrap();
        let ids: Vec<_> = report["rows"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| &r["id"])
            .collect();
        assert_eq!(json!(ids), expected, "{kind} {status} {query}");
    }
    let mut foreign = approval("", "", "");
    foreign["locale"] = json!("fr");
    let report = db.call(REVIEW, foreign).unwrap();
    assert_eq!(report["missing"], 7);
    assert_eq!(report["changed"], 0);
}

#[test]
fn paged_approval_rechecks_selection_and_preserves_every_other_field_on_retry_and_undo() {
    let temp = tempfile::tempdir().unwrap();
    let file = temp.path().join("workspace.db");
    let mut db = Store::open(&file).unwrap();
    let original = approval_project();
    db.call("createPagedScript", json!({"project":original}))
        .unwrap();
    let mut other = Store::open(&file).unwrap();
    let all = approval("", "", "");
    let mut q = all.clone();
    q["selected"] = json!(["line1", "back"]);
    let report = db.call(REVIEW, q.clone()).unwrap();
    assert_eq!(report["eligible"], 4);
    assert_eq!(report["changed"], 2);
    assert_eq!(report["scenes"], 2);
    for (field, value) in [
        ("selected", Value::Null),
        ("selected", json!([])),
        ("selected", json!(["line1", "line1"])),
        ("selected", json!(["line1", "missing"])),
        ("selected", json!(["line1", "mismatch"])),
        ("selected", json!(["line1", "cut"])),
        ("selected", json!(["back", "line2"])),
        ("selected", json!(["line1", "elsewhere"])),
        ("locale", json!("pt_BR")),
        ("locale", json!("fr")),
        ("filter", approval("choice", "", "")["filter"].clone()),
        ("rows", report["rows"].clone()),
    ] {
        let mut bad = q.clone();
        bad[field] = value;
        assert_eq!(
            db.call(REVIEW, bad.clone()).unwrap_err().code(),
            "invalid",
            "{bad}"
        );
        assert_eq!(
            db.call(APPROVE, confirm(bad, 2)).unwrap_err().code(),
            "invalid"
        );
    }
    assert_eq!(
        db.call(APPROVE, confirm(q.clone(), 4)).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(db.call(REVIEW, q.clone()).unwrap(), report);
    let competing = confirm(all.clone(), 4);
    assert_eq!(other.call(REVIEW, all.clone()).unwrap()["changed"], 4);
    let request = confirm(q, 2);
    let saved = db.call(APPROVE, request.clone()).unwrap();
    assert_eq!(saved["revision"], 2);
    assert!(!saved.to_string().contains("Private"));
    drop(db);
    assert_eq!(other.call(APPROVE, request.clone()).unwrap(), saved);
    assert_eq!(
        other.call(APPROVE, competing).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(other.call(REVIEW, all).unwrap_err().code(), "conflict");
    let check = |db: &mut Store, revision, expected: &Value| {
        for (position, scene) in expected["scenes"].as_array().unwrap().iter().enumerate() {
            let row = db
                .call(
                    "scriptScene",
                    json!({"id":"film","revision":revision,
                "position":position,"sceneId":scene["id"]}),
                )
                .unwrap();
            assert_eq!(row["scene"], *scene);
        }
    };
    let mut updated = original.clone();
    updated["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-br"]["status"] = json!("final");
    updated["scenes"][1]["choices"][0]["translations"]["pt-BR"]["status"] = json!("final");
    check(&mut other, 2, &updated);
    other
        .call(
            "restoreScriptRevision",
            json!({"id":"film","revision":2,"fromRevision":1}),
        )
        .unwrap();
    assert_eq!(other.call(APPROVE, request).unwrap_err().code(), "conflict");
    check(&mut other, 3, &original);
}

#[test]
fn paged_approval_pages_large_scripts_and_confirms_the_entire_filtered_result() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = db.call("save", json!({"project":project()})).unwrap();
    for i in 0..41 {
        p["scenes"].as_array_mut().unwrap().push(json!({
            "id":format!("s{i}"),"title":format!("Deck {i}"),"status":"draft",
            "heading":"","synopsis":"","notes":"Private".repeat(30_000),
            "blocks":[{"id":format!("d{i}"),"kind":"dialogue","speaker":"a","text":"Go",
                "meta":{"translations":{"pt-BR":{"status":"draft","text":"Vamos"}}}}],"choices":[]
        }));
    }
    assert!(p.to_string().len() > 8 * 1024 * 1024);
    db.call(
        "expandScript",
        json!({"id":"film","revision":1,"project":p}),
    )
    .unwrap();
    let mut q = approval("dialogue", "pending", "deck");
    q["revision"] = json!(2);
    let first = db.call(REVIEW, q.clone()).unwrap();
    assert_eq!(first["total"], 41);
    assert_eq!(first["changed"], 41);
    assert_eq!(first["scenes"], 41);
    assert_eq!(first["rows"].as_array().unwrap().len(), 40);
    assert_eq!(first["rows"][39]["id"], "d39");
    assert!(!first.to_string().contains("Private"));
    q["offset"] = json!(40);
    let last = db.call(REVIEW, q.clone()).unwrap();
    assert_eq!(last["rows"].as_array().unwrap().len(), 1);
    assert_eq!(last["rows"][0]["id"], "d40");
    assert_eq!(last["eligible"], 41);
    let mut selection = q.clone();
    selection["selected"] = json!(["d40", "d0"]);
    assert_eq!(db.call(REVIEW, selection).unwrap()["changed"], 2);
    assert_eq!(
        db.call(APPROVE, confirm(q.clone(), 41)).unwrap()["revision"],
        3
    );
    q["revision"] = json!(3);
    q["filter"]["status"] = json!("final");
    let after = db.call(REVIEW, q).unwrap();
    assert_eq!(after["final"], 41);
    assert_eq!(after["rows"][0]["id"], "d40");
    assert_eq!(after["changed"], 0);
}

#[test]
fn paged_approval_rolls_back_reserved_batches_and_rechecks_access_before_replaying() {
    use plotema_core::{Account, Role};
    let accounts = [("Owner", Role::Admin), ("Author", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut call = |actor: usize, action: &str, payload| {
        db.managed_call(&accounts[actor], &accounts, action, payload)
    };
    call(
        0,
        "createPagedScript",
        json!({"project":approval_project()}),
    )
    .unwrap();
    let access = |version, role| {
        json!({"id":"film","owner":"Owner","version":version,
        "members":[{"username":"Author","access":role}]})
    };
    call(0, "updateProjectAccess", access(1, "editor")).unwrap();
    let q = approval("", "", "");
    let before = call(0, REVIEW, q.clone()).unwrap();
    call(
        1,
        "updateSceneReservation",
        json!({"id":"film","sceneId":"t","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    assert_eq!(
        call(0, APPROVE, confirm(q.clone(), 4)).unwrap_err().code(),
        "sceneReserved"
    );
    assert_eq!(call(0, REVIEW, q.clone()).unwrap(), before);
    let request = confirm(q.clone(), 4);
    assert_eq!(call(1, APPROVE, request.clone()).unwrap()["revision"], 2);
    call(0, "updateProjectAccess", access(2, "reviewer")).unwrap();
    let mut current = q;
    current["revision"] = json!(2);
    assert_eq!(call(1, REVIEW, current).unwrap_err().code(), "forbidden");
    assert_eq!(call(1, APPROVE, request).unwrap_err().code(), "forbidden");
}

const CHECK: &str = "scriptTranslationCheck";
const MEMORY: &str = "scriptTranslationMemory";

fn translation_line(id: &str) -> Value {
    json!({"id":"film","revision":1,"position":0,"sceneId":"s","lineId":id,"locale":"pt-BR"})
}

#[test]
fn paged_translation_checks_the_working_text_like_full_without_changing_the_saved_line() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = approval_project();
    p["glossary"] = json!([
        {"id":"greet","source":"hello","target":"Olá","locale":"pt-br",
            "alternatives":["Oi"],"notes":"Informal","caseSensitive":false},
        {"id":"other","source":"Hello","target":"Bonjour","locale":"fr",
            "alternatives":[],"notes":"Private other language","caseSensitive":false},
        {"id":"short","source":"Hell","target":"Inferno","locale":"pt-BR",
            "alternatives":[],"notes":"Private unrelated term","caseSensitive":true}
    ]);
    p["scenes"][0]["blocks"][1]["text"] = json!("Hello, {name} %s %d");
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let saved = p["scenes"][0].clone();
    let mut q = translation_line("line1");
    for (text, codes) in [
        (
            "Adeus, {x} %s %d",
            vec!["term", "missingPlaceholder", "extraPlaceholder"],
        ),
        ("OI, {name} %d %s", vec!["placeholderOrder"]),
        ("Olá, {name} %s %d", vec![]),
        ("", vec![]),
    ] {
        q["text"] = json!(text);
        p["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-br"]["text"] = json!(text);
        let full = db
            .call(
                "localizationCheck",
                json!({"project":p,"locale":"pt-BR",
            "units":[{"kind":"block","id":"line1"}]}),
            )
            .unwrap();
        let report = db.call(CHECK, q.clone()).unwrap();
        assert_eq!(
            report,
            json!({"revision":1,"terms":[p["glossary"][0]],
            "issues":full["issues"],"truncated":false})
        );
        let actual: Vec<_> = report["issues"]
            .as_array()
            .unwrap()
            .iter()
            .map(|issue| issue["code"].as_str().unwrap())
            .collect();
        assert_eq!(actual, codes);
    }
    q["text"] = json!("á".repeat(32_769));
    assert_eq!(db.call(CHECK, q).unwrap_err().code(), "invalid");
    let scene = db
        .call(
            "scriptScene",
            json!({"id":"film","revision":1,"position":0,"sceneId":"s"}),
        )
        .unwrap();
    assert_eq!(scene["scene"], saved);
}

#[test]
fn paged_translation_memory_selects_one_revision_across_full_and_paged_history() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["notes"] = json!("Private scene notes");
    p["scenes"][0]["blocks"][1]["meta"]["translations"] = json!({
        "pt-br":{"status":"final","text":"Olá"},"ja":{"status":"final","text":"Private other language"}
    });
    let mut p = db.call("save", json!({"project":p})).unwrap();
    p["scenes"][0]["title"] = json!("New bridge");
    p["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-br"]["text"] = json!("Manual");
    // The earlier "Oi" has a different speaker. Its later occurrence matches
    // even the parenthetical and must supply the displayed source instead.
    for i in 1..=41 {
        let text = if i == 41 { "Oi" } else { "Bom dia" };
        p["scenes"].as_array_mut().unwrap().push(json!({
            "id":format!("s{i}"),"title":format!("Deck {i}"),"status":"draft",
            "heading":"","synopsis":"","notes":"Private".repeat(30_000),"choices":[],
            "blocks":[
                {"id":format!("cue{i}"),"kind":"parenthetical","speaker":"","text":"quietly"},
                {"id":format!("d{i}"),"kind":"dialogue","speaker":"a","text":"Hello.",
                    "meta":{"direction":"soft","listener":"b",
                        "translations":{"PT-br":{"status":"final","text":text}}}}
            ]
        }));
    }
    assert!(p.to_string().len() > 8 * 1024 * 1024);
    db.call(
        "expandScript",
        json!({"id":"film","revision":1,"project":p}),
    )
    .unwrap();
    let mut q = translation_line("line1");
    q["revision"] = json!(2);
    q["sourceRevision"] = json!(1);
    assert_eq!(
        db.call(MEMORY, q.clone()).unwrap(),
        json!({
            "revision":2,"sourceRevision":1,"matches":[
                {"sceneId":"s","title":"Bridge","lineId":"line1","text":"Olá","sameContext":true},
                {"sceneId":"s","title":"Bridge","lineId":"line2","text":"Oi","sameContext":false}
            ]
        })
    );
    q["sourceRevision"] = json!(2);
    let matches = json!([
        {"sceneId":"s1","title":"Deck 1","lineId":"d1","text":"Bom dia","sameContext":true},
        {"sceneId":"s41","title":"Deck 41","lineId":"d41","text":"Oi","sameContext":true}
    ]);
    assert_eq!(
        db.call(MEMORY, q.clone()).unwrap(),
        json!({"revision":2,"sourceRevision":2,"matches":matches})
    );
    db.call(
        "saveScriptTranslations",
        json!({"id":"film","revision":2,"position":41,
        "sceneId":"s41","locale":"pt-BR","reconcile":true,
        "changes":[{"lineId":"d41","source":"Hello.","text":"Agora","status":"draft"}]}),
    )
    .unwrap();
    assert_eq!(db.call(MEMORY, q.clone()).unwrap_err().code(), "conflict");
    q["revision"] = json!(3);
    let past = db.call(MEMORY, q.clone()).unwrap();
    assert_eq!(
        past,
        json!({"revision":3,"sourceRevision":2,"matches":[
            {"sceneId":"s","title":"New bridge","lineId":"line1","text":"Manual","sameContext":true},
            matches[0], matches[1]
        ]})
    );
    q["sourceRevision"] = json!(3);
    assert_eq!(
        db.call(MEMORY, q).unwrap()["matches"],
        json!([
            matches[0],
            {"sceneId":"s","title":"New bridge","lineId":"line2","text":"Oi","sameContext":false}
        ])
    );
}

#[test]
fn paged_translation_memory_ranks_choices_before_limiting_distinct_exact_matches() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project();
    let scene = &mut p["scenes"][0];
    for i in 0..12 {
        let source = if i == 0 { "Stay " } else { "Stay" };
        scene["blocks"].as_array_mut().unwrap().push(json!({
            "id":format!("b{i}"),"kind":"action","speaker":"","text":source,
            "meta":{"translations":{"pt-BR":{"status":"final","text":format!("Fique {i}")}}}
        }));
    }
    scene["choices"].as_array_mut().unwrap().push(json!({
        "id":"stay","label":"Stay","condition":"","effect":"","target":"s",
        "translations":{"pt-BR":{"status":"final","text":"Fique 2"}}
    }));
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut q = translation_line("c");
    q["sourceRevision"] = json!(1);
    let result = db.call(MEMORY, q).unwrap();
    let rows = result["matches"].as_array().unwrap();
    assert_eq!(
        rows[0],
        json!({"sceneId":"s","title":"Bridge","lineId":"stay",
        "text":"Fique 2","sameContext":true})
    );
    assert!(rows[1..].iter().all(|row| row["sameContext"] == false));
    let ids: Vec<_> = rows.iter().map(|row| &row["lineId"]).collect();
    assert_eq!(
        json!(ids),
        json!(["stay", "b1", "b3", "b4", "b5", "b6", "b7", "b8"])
    );
}

#[test]
fn paged_translation_reads_recheck_editor_access_and_the_exact_line_at_the_head() {
    use plotema_core::{Account, Role};
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let accounts = [("Owner", Role::Admin), ("Author", Role::Editor)].map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut call = |actor: usize, action: &str, payload| {
        db.managed_call(&accounts[actor], &accounts, action, payload)
    };
    call(
        0,
        "createPagedScript",
        json!({"project":approval_project()}),
    )
    .unwrap();
    let access = |version, role| {
        json!({"id":"film","owner":"Owner","version":version,
        "members":[{"username":"Author","access":role}]})
    };
    call(0, "updateProjectAccess", access(1, "editor")).unwrap();
    let mut check = translation_line("line1");
    check["text"] = json!("Oi");
    let mut memory = translation_line("line1");
    for source in [0, 2] {
        memory["sourceRevision"] = json!(source);
        assert_eq!(
            call(1, MEMORY, memory.clone()).unwrap_err().code(),
            "invalid"
        );
    }
    memory["sourceRevision"] = json!(1);
    let reads = [(CHECK, check), (MEMORY, memory)];
    for (action, q) in &reads {
        call(1, action, q.clone()).unwrap();
        for (field, value, code) in [
            ("sceneId", json!("t"), "not_found"),
            ("position", json!(1), "not_found"),
            ("lineId", json!("mismatch"), "not_found"),
            ("lineId", json!("bad id"), "invalid"),
            ("locale", json!("pt_BR"), "invalid"),
            ("revision", json!(2), "conflict"),
        ] {
            let mut bad = q.clone();
            bad[field] = value;
            assert_eq!(
                call(1, action, bad).unwrap_err().code(),
                code,
                "{action} {field}"
            );
        }
    }
    call(0, "updateProjectAccess", access(2, "reviewer")).unwrap();
    for (action, q) in reads {
        assert_eq!(call(1, action, q).unwrap_err().code(), "forbidden");
    }
}
