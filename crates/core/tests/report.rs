use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Report test",
        "characters":[
            {"id":"a","name":"Ari","description":"","color":"#fefefe"},
            {"id":"b","name":"Bo, B.","description":"","color":"#efab33"}
        ],
        "lineFields":[
            {"id":"code","name":"=Slate","kind":"text"},
            {"id":"seconds","name":"Budget","kind":"number"},
            {"id":"public","name":"Public","kind":"switch"},
            {"id":"studio","name":"Recording room","kind":"list","options":[
                {"id":"r","name":"Red room"},{"id":"g","name":"Green room"}
            ]}
        ],
        "scenes":[
            {"id":"dock","title":"The dock","heading":"","synopsis":"","notes":"Private",
             "status":"draft","blocks":[
                {"id":"note","kind":"parenthetical","speaker":"","text":"Private acting note"},
                {"id":"one","kind":"dialogue","speaker":"a","text":"I said, \"Go!\"\nNow.",
                 "meta":{"listener":"b","status":"final","voice":"recorded","direction":"Very softly.",
                         "tags":"night, departure","assignee":"@Terry",
                         "translations":{"pt-br":{"text":"Agora.","status":"review"}},
                         "values":{"studio":"r","seconds":-12,"public":false,"code":"  =A1"}}}
             ],"choices":[{"id":"go","label":"Stay","target":"boat","condition":"","effect":""}]},
            {"id":"boat","title":"The boat","heading":"","synopsis":"","notes":"",
             "status":"review","blocks":[{"id":"two","kind":"dialogue","text":"Stop.","speaker":"b",
                 "meta":{"values":{"studio":"g","seconds":0,"public":true}}}],"choices":[]}
        ]
    })
}

fn request() -> Value {
    json!({"project":project(),"lineIds":["two","one"],"columns":["text","id","speaker","scene"]})
}

fn report(payload: Value) -> String {
    Store::open(":memory:")
        .unwrap()
        .call("lineReport", payload)
        .unwrap()
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn requested_order_and_only_selected_fields_including_readable_production_values() {
    let csv = report(request());
    assert_eq!(
        csv,
        concat!(
            "\u{feff}\"text\",\"id\",\"speaker\",\"scene\"\r\n",
            "\"Stop.\",\"two\",\"Bo, B.\",\"The boat\"\r\n",
            "\"I said, \"\"Go!\"\"\nNow.\",\"one\",\"Ari\",\"The dock\"\r\n"
        )
    );
    let mut payload = request();
    payload["columns"] = json!([
        "field/studio",
        "field/public",
        "field/seconds",
        "field/code",
        "assignee",
        "tags",
        "status",
        "voice",
        "listener",
        "direction"
    ]);
    assert_eq!(
        report(payload),
        concat!(
            "\u{feff}\"Recording room\",\"Public\",\"Budget\",\"\t=Slate\",\"assignee\",\"tags\",\"status\",\"voice\",\"listener\",\"direction\"\r\n",
            "\"Green room\",\"true\",\"0\",\"\",\"\",\"\",\"review\",\"pending\",\"\",\"\"\r\n",
            "\"Red room\",\"false\",\"\t-12\",\"\t  =A1\",\"\t@Terry\",\"night, departure\",\"final\",\"recorded\",\"Bo, B.\",\"Very softly.\"\r\n"
        )
    );
}

#[test]
fn language_selects_target_status_and_never_substitutes_source_or_private_context() {
    let mut payload = request();
    payload["locale"] = json!("pt-BR");
    payload["columns"] = json!(["translation", "status"]);
    assert_eq!(
        report(payload.clone()),
        "\u{feff}\"translation\",\"status\"\r\n\"\",\"missing\"\r\n\"Agora.\",\"review\"\r\n"
    );
    payload["project"]["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-br"]["text"] =
        json!("  ");
    payload["lineIds"] = json!(["one"]);
    assert_eq!(
        report(payload),
        "\u{feff}\"translation\",\"status\"\r\n\"\",\"missing\"\r\n"
    );
}

#[test]
fn field_rename_option_rename_and_formula_protection_apply_to_report_only() {
    let mut payload = request();
    payload["project"]["lineFields"][3]["name"] = json!("Room, \"studio\"");
    payload["project"]["lineFields"][3]["options"][0]["name"] = json!("＋formula");
    payload["lineIds"] = json!(["one"]);
    payload["columns"] = json!(["field/studio"]);
    assert_eq!(
        report(payload.clone()),
        "\u{feff}\"Room, \"\"studio\"\"\"\r\n\"\t＋formula\"\r\n"
    );
    let exchange = Store::open(":memory:")
        .unwrap()
        .call(
            "export",
            json!({"project":payload["project"],"lineIds":["one"],"format":"csv"}),
        )
        .unwrap();
    let exchange = exchange.as_str().unwrap();
    assert!(exchange.starts_with("\u{feff}line_id,scene_id,scene,"));
    assert!(!exchange.contains("formula"));
    assert!(exchange.contains("Private acting note"));
}

#[test]
fn invalid_projections_are_rejected_instead_of_truncated_or_deduplicated() {
    let mut db = Store::open(":memory:").unwrap();
    for (field, input) in [
        ("columns", json!([])),
        ("columns", json!(["id", "id"])),
        ("columns", json!(["speaker_id"])),
        ("columns", json!(["translation"])),
        ("columns", json!(["field/deleted"])),
        ("columns", json!(["field/code", "field/code"])),
        ("lineIds", json!([])),
        ("lineIds", json!(["one", "one"])),
        ("lineIds", json!(["two", "missing"])),
        ("lineIds", json!(["note"])),
        ("lineIds", json!(["go"])),
        ("locale", json!("X_")),
        ("author", json!("forged")),
    ] {
        let mut payload = request();
        payload[field] = input;
        assert_eq!(
            db.call("lineReport", payload).unwrap_err().code(),
            "invalid",
            "{field}"
        );
    }
    let mut clash = request();
    clash["project"]["lineFields"][0]["name"] = json!(" tEXt ");
    clash["columns"] = json!(["text", "field/code"]);
    assert_eq!(db.call("lineReport", clash).unwrap_err().code(), "invalid");
}

#[test]
fn managed_reports_authorize_the_same_project_as_the_supplied_draft() {
    let mut db = Store::open(":memory:").unwrap();
    let accounts = [
        ("Producer", Role::Admin),
        ("Writer", Role::Editor),
        ("Another", Role::Editor),
        ("Reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        role,
        username: name.into(),
        display_name: name.into(),
    });
    db.enable_project_access().unwrap();
    let mut draft = request();
    draft["project"] = db
        .managed_call(
            &accounts[1],
            &accounts,
            "save",
            json!({"project":project()}),
        )
        .unwrap();
    for command in ["lineReport", "viewList", "viewSave", "viewDelete"] {
        for actor in &accounts[2..] {
            let payload = if command == "lineReport" {
                draft.clone()
            } else {
                json!({"id":"p"})
            };
            assert_eq!(
                db.managed_call(actor, &accounts, command, payload)
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    let csv = db
        .managed_call(&accounts[1], &accounts, "lineReport", draft.clone())
        .unwrap();
    assert_eq!(csv, report(request()));
    draft["project"]["id"] = json!("absent");
    draft["project"]["revision"] = json!(0);
    assert_eq!(
        db.managed_call(&accounts[1], &accounts, "lineReport", draft)
            .unwrap_err()
            .code(),
        "forbidden"
    );
}
