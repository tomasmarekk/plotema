use plotema_core::{Account, Role, Store, build_runtime};
use serde_json::{Value, json};

fn project() -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"The gate",
    "characters":[{"id":"a","name":"Una","description":"","color":"#010203"}],
    "scenes":[{"id":"s","title":"A visitor","heading":"INT. BOOTH","synopsis":"",
        "notes":"","status":"draft","choices":[],"blocks":[
            {"id":"b","speaker":"a","kind":"dialogue","text":"Hello."}
        ]}]})
}

fn terms() -> Value {
    json!([
        {"id":"one","kind":"phrase","text":"Keep  still","shortcut":"ks","hidden":false},
        {"id":"two","kind":"phrase","text":"Keep still","shortcut":"ks"},
        {"id":"three","kind":"phrase","text":"keep still","hidden":true},
        {"id":"four","kind":"heading","text":"Keep still"},
        {"id":"five","kind":"intro","text":"INT."},
        {"id":"six","kind":"place","text":"Room 101"},
        {"id":"seven","kind":"time","text":"EARLY EVENING"},
        {"id":"eight","kind":"transition","text":"DISSOLVE TO:"},
        {"id":"nine","kind":"parenthetical","text":"(quietly)"}
    ])
}

fn with_terms(terms: Value) -> Value {
    let mut p = project();
    p["writingTerms"] = terms;
    p
}

fn save(store: &mut Store, project: &Value) -> Value {
    store.call("save", json!({"project":project})).unwrap()
}

#[test]
fn legacy_new_and_imported_projects_preserve_the_optional_dictionary() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = save(&mut store, &project());
    assert!(p.get("writingTerms").is_none());
    let script = store
        .call(
            "import",
            json!({
                "title":"Test","format":"fountain","text":"INT. LAB - DAY\n\nWind."
            }),
        )
        .unwrap();
    assert!(script.get("writingTerms").is_none());
    p["writingTerms"] = terms();
    let p = save(&mut store, &p);
    assert_eq!(p["writingTerms"], terms());
    assert_eq!(store.call("get", json!({"id":"p"})).unwrap(), p);
    let text = store
        .call("export", json!({"project":p,"format":"json"}))
        .unwrap();
    let imported = store
        .call(
            "import",
            json!({"title":"Test","format":"json","text":text}),
        )
        .unwrap();
    assert_ne!(imported["id"], "p");
    assert_eq!(imported["revision"], 0);
    assert_eq!(imported["writingTerms"], terms());
    let old = store
        .call("restore", json!({"id":"p","revision":2,"fromRevision":1}))
        .unwrap();
    assert!(old.get("writingTerms").is_none());
    let restored = store
        .call("restore", json!({"id":"p","revision":3,"fromRevision":2}))
        .unwrap();
    assert_eq!(restored["writingTerms"], terms());
}

#[test]
fn invalid_shapes_repeated_spellings_and_hidden_shortcuts_never_persist() {
    let mut store = Store::open(":memory:").unwrap();
    let row = json!({"id":"w","kind":"phrase","text":"word"});
    let mut cases = vec![
        Value::Null,
        json!({}),
        json!([null]),
        json!([["w", "phrase", "word", null, false]]),
        json!([{"id":"w","kind":"phrase"}]),
        json!([row,{"id":"w","kind":"heading","text":"other"}]),
        json!([row,{"id":"x","kind":"phrase","text":"word","hidden":true}]),
        json!([row,{"id":"x","kind":"phrase","text":"word","shortcut":"other"}]),
        json!([{"id":"w","kind":"phrase","text":"word","hidden":true,"shortcut":"w"}]),
    ];
    for (field, value) in [
        ("hidden", json!("false")),
        ("hidden", Value::Null),
        ("shortcut", Value::Null),
        ("extra", json!("value")),
        ("kind", json!("action")),
        ("kind", json!("Phrase")),
        ("kind", json!({"phrase":null})),
        ("id", json!("bad/id")),
        ("id", json!("")),
        ("id", json!("x".repeat(129))),
    ] {
        let mut bad = row.clone();
        bad[field] = value;
        cases.push(json!([bad]));
    }
    for field in ["text", "shortcut"] {
        for value in [
            "",
            " ",
            " word",
            "word ",
            "a\tb",
            "a\rb",
            "a\nb",
            "a\0b",
            "a\u{7f}b",
            "a\u{2028}b",
            "a\u{2029}b",
            "\u{feff}word",
            "word\u{feff}",
        ] {
            let mut bad = row.clone();
            bad[field] = json!(value);
            cases.push(json!([bad]));
        }
    }
    for invalid in cases {
        let p = with_terms(invalid);
        assert_eq!(
            store.call("save", json!({"project":p})).unwrap_err().code(),
            "invalid",
            "{p}"
        );
        assert_eq!(
            store
                .call(
                    "import",
                    json!({"title":"Test","format":"json","text":p.to_string()})
                )
                .unwrap_err()
                .code(),
            "invalid",
            "{p}"
        );
    }
    assert_eq!(store.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn bounds_are_inclusive_utf8_bytes_and_all_rows_count() {
    let mut store = Store::open(":memory:").unwrap();
    let mut rows: Vec<_> = (0..2000)
        .map(|id| {
            json!({
                "id":format!("w-{id}"),"kind":"phrase","text":id.to_string(),"hidden":true
            })
        })
        .collect();
    rows[0] = json!({"id":"x".repeat(128),"kind":"phrase",
        "text":"\u{1f3a5}".repeat(128),"shortcut":"\u{e9}".repeat(24)});
    let mut validate =
        |rows: &[Value]| store.call("validate", json!({"project":with_terms(json!(rows))}));
    validate(&rows).unwrap();
    for field in ["text", "shortcut"] {
        let max = rows[0][field].take();
        rows[0][field] = json!(format!("{}a", max.as_str().unwrap()));
        assert_eq!(validate(&rows).unwrap_err().code(), "invalid");
        rows[0][field] = max;
    }
    rows.push(json!({"id":"last","kind":"time","text":"Late"}));
    assert_eq!(validate(&rows).unwrap_err().code(), "invalid");
}

#[test]
fn merge_preserves_disjoint_changes_and_conflicts_on_same_field_or_suppression() {
    let mut store = Store::open(":memory:").unwrap();
    let base = save(&mut store, &with_terms(terms()));
    let mut latest = base.clone();
    latest["writingTerms"][0]["shortcut"] = json!("kst");
    latest["writingTerms"][2]["text"] = json!("stay still");
    let latest = save(&mut store, &latest);
    let mut local = base;
    local["writingTerms"][0]["text"] = json!("Stand still");
    local["writingTerms"].as_array_mut().unwrap().push(json!({
        "id":"new","kind":"place","text":"Cellar"
    }));
    let merged = store
        .call("mergeApply", json!({"project":local,"latestRevision":2}))
        .unwrap();
    assert_eq!(merged["writingTerms"][0]["text"], "Stand still");
    assert_eq!(merged["writingTerms"][0]["shortcut"], "kst");
    assert_eq!(merged["writingTerms"][2], latest["writingTerms"][2]);
    assert_eq!(merged["writingTerms"][9], local["writingTerms"][9]);
    let mut conflict = latest;
    conflict["writingTerms"][0]["text"] = json!("Stay");
    let preview = store
        .call("mergePreview", json!({"project":conflict}))
        .unwrap();
    assert_eq!(
        preview["conflicts"][0]["path"],
        json!(["writingTerms", "one", "text"])
    );
    assert_eq!(preview["conflicts"][0]["editable"], true);

    let mut local = merged.clone();
    local["writingTerms"][5]["hidden"] = json!(true);
    let mut latest = merged;
    latest["writingTerms"][5]["shortcut"] = json!("101");
    save(&mut store, &latest);
    let preview = store
        .call("mergePreview", json!({"project":local}))
        .unwrap();
    let choice = &preview["conflicts"][0];
    assert_eq!(choice["path"], json!(["writingTerms", "six"]));
    assert!(!preview["result"].is_null());
    let resolved = store
        .call(
            "mergeApply",
            json!({"project":local,"latestRevision":4,
        "resolutions":[{"id":choice["id"],"side":"local"}]}),
        )
        .unwrap();
    assert_eq!(resolved["writingTerms"][5], local["writingTerms"][5]);
}

#[test]
fn reviewers_never_receive_terms_even_if_their_workspace_role_is_editor() {
    let mut store = Store::open(":memory:").unwrap();
    let p = save(&mut store, &with_terms(terms()));
    let accounts = [
        ("Admin", Role::Admin),
        ("Writer", Role::Editor),
        ("Reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut redacted = p.clone();
    redacted.as_object_mut().unwrap().remove("writingTerms");
    for (user, expected) in [(&accounts[1], &p), (&accounts[2], &redacted)] {
        assert_eq!(
            &store
                .workspace_call(Some(user), "get", json!({"id":"p"}))
                .unwrap(),
            expected
        );
    }
    store.enable_project_access().unwrap();
    store
        .managed_call(
            &accounts[0],
            &accounts,
            "updateProjectAccess",
            json!({
            "id":"p","version":0,"owner":null,"members":[
                {"username":"Writer","access":"reviewer"},{"username":"Reader","access":"reviewer"}
            ]}),
        )
        .unwrap();
    for user in &accounts {
        let expected = if user.role == Role::Admin {
            &p
        } else {
            &redacted
        };
        for command in ["get", "openProject"] {
            let result = store
                .managed_call(user, &accounts, command, json!({"id":"p"}))
                .unwrap();
            assert_eq!(result.get("project").unwrap_or(&result), expected);
        }
    }
}

#[test]
fn performer_screenplay_and_runtime_deliveries_are_dictionary_independent() {
    fn outputs(p: Value) -> Vec<Value> {
        let mut store = Store::open(":memory:").unwrap();
        let p = save(&mut store, &p);
        let mut results = vec![
            build_runtime(json!({"emit":true,"project":p,"options":{
                "startSceneId":"","reachableOnly":true,"directions":true,"audio":false,
                "locales":[],"requireFinal":true,"allowFallback":true
            }}))
            .unwrap(),
        ];
        assert!(results[0]["content"].is_string());
        for format in ["fdx", "fountain", "csv"] {
            results.push(
                store
                    .call("export", json!({"project":p,"format":format}))
                    .unwrap(),
            );
        }
        let sides = json!({"id":"p","revision":1,"plan":{
            "characterId":"a","title":"Audition","role":"Guest","recipient":"",
            "paper":"a4","includeHeadings":false,"revealCast":false,"highlight":true,
            "excerpts":[{"sceneId":"s","firstId":"b","lastId":"b","direction":""}]
        }});
        for command in ["sidesPreview", "sidesText", "sidesPdf"] {
            results.push(store.call(command, sides.clone()).unwrap());
        }
        results.push(store.call("recordingPreview",json!({"id":"p","revision":1,"plan":{
            "alias":"Booth","role":"Guest","brief":"","locale":"","fps":24,"picture":"",
            "reads":[{"readId":"d4d8e439-01cd-4a95-b3b2-ff17b046da30","lineId":"b","cueId":"",
                "direction":"","listener":"","variant":"","sync":"free","inTime":"","outTime":""}]
        }})).unwrap());
        results
    }
    let clean = outputs(project());
    let enriched = outputs(with_terms(terms()));
    for (index, (a, b)) in clean.iter().zip(&enriched).enumerate() {
        assert!(a == b, "Delivery {index} unexpectedly changed");
    }
}
