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
