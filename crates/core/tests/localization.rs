use plotema_core::{Account, Role, Store, build_runtime};
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Signals",
        "characters":[
            {"id":"a","name":"Ali","color":"#999999","description":""},
            {"id":"b","name":"Bea","color":"#999999","description":""}
        ],
        "scenes":[
            {"id":"s","title":"Bridge","status":"draft","heading":"","synopsis":"","notes":"",
             "blocks":[],"choices":[]},
            {"id":"end","title":"End","status":"draft","heading":"","synopsis":"","notes":"",
             "blocks":[],"choices":[]}
        ]
    })
}

fn unit(id: &str, text: &str, translation: &str) -> Value {
    json!({"id":id,"kind":"dialogue","text":text,"speaker":"a",
        "meta":{"translations":{"Pt-BR":{"text":translation,"status":"final"}}}})
}

fn choice(id: &str, text: &str, translation: &str) -> Value {
    json!({"id":id,"label":text,"target":"end","condition":"","effect":"",
        "translations":{"Pt-BR":{"text":translation,"status":"final"}}})
}

fn term(id: &str, from: &str, to: &str) -> Value {
    json!({"id":id,"locale":"pt-br","source":from,"target":to,
        "alternatives":[],"notes":"PRIVATE glossary note","caseSensitive":false})
}

fn check(p: &Value, mut options: Value) -> Value {
    options["locale"] = json!("pt-BR");
    options["project"] = p.clone();
    Store::open(":memory:")
        .unwrap()
        .call("localizationCheck", options)
        .unwrap()
}

fn save(db: &mut Store, project: Value) -> Value {
    db.call("save", json!({"project":project})).unwrap()
}

fn issues(rows: &Value, id: &str) -> Vec<Value> {
    rows["issues"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|x| x["id"] == id)
        .cloned()
        .collect()
}

fn argument_project() -> Value {
    let mut p = project();
    p["scenes"][0]["blocks"] = json!([
        unit(
            "data",
            "{name} / {name} / {name} / {0} / %s / %1$d / {{name}} / ${key} / $1 / %USER% / %02d / %%",
            "{{name}} / {0} / {name} / ${key} / $1 / %1$d / %s / %USER% / %02d / {x} / {x}"
        ),
        unit(
            "positional",
            "%1$s %2$d {name} %3$02d",
            "%3$02d {name} %2$d %1$s"
        ),
        unit("order", "%s %d", "%d %s"),
        unit("empty", "%s", "  \n "),
        unit("literal", "%%s %%d 50% / 10%", "50% / 10%"),
        unit(
            "numbers",
            "$1 ${amount} {{name}} {2} %s%d",
            "%s%d {{name}} {2} ${amount} $1"
        )
    ]);
    p
}

#[test]
fn argument_identity_multiplicity_and_sequential_format_order() {
    let result = check(&argument_project(), json!({}));
    assert_eq!(result["checked"], 6);
    assert_eq!(result["truncated"], false);
    assert_eq!(
        result["issues"],
        json!([
            {"kind":"block","id":"data","code":"missingPlaceholder","token":"{name}","count":2},
            {"kind":"block","id":"data","code":"extraPlaceholder","token":"{x}","count":2},
            {"kind":"block","id":"order","code":"placeholderOrder"}
        ])
    );
}

fn limits_project() -> Value {
    let mut p = project();
    let text = "a\u{301}👩‍🚀日本";
    let mut timed = unit("timed", "abc", text);
    timed["timing"] = json!({"durationMs":1200});
    let mut action = unit("act", "Hit", text);
    action["kind"] = json!("action");
    action["timing"] = json!({"durationMs":100});
    p["scenes"][0]["blocks"] = json!([timed, action, unit("untimed", "spoken", text)]);
    p["scenes"][0]["choices"] = json!([choice("choice", "Run", text), choice("empty", " ", text)]);
    p
}

#[test]
fn limits_count_graphemes_and_only_use_authored_spoken_durations() {
    let p = limits_project();
    let result = check(
        &p,
        json!({"maxDialogue":3,"maxChoice":2,"maxReadingSpeed":3}),
    );
    assert_eq!(result["checked"], 4);
    assert_eq!(
        result["issues"],
        json!([
            {"kind":"block","id":"timed","code":"length","actual":4,"limit":3},
            {"kind":"block","id":"timed","code":"speed","actual":3.34,"limit":3},
            {"kind":"block","id":"untimed","code":"length","actual":4,"limit":3},
            {"kind":"choice","id":"choice","code":"length","actual":4,"limit":2}
        ])
    );
    assert_eq!(
        check(
            &p,
            json!({"maxDialogue":4,"maxChoice":4,"maxReadingSpeed":4})
        )["issues"],
        json!([])
    );
}

#[test]
fn glossary_matches_overlaps_once_each_and_checks_approved_forms_in_context() {
    let mut p = project();
    let mut north = term("a", "North Point", "Ponta Norte");
    north["alternatives"] = json!(["Ponto Norte"]);
    let mut point = term("b", "Point", "Ponto");
    point["caseSensitive"] = json!(true);
    let mut other = term("other", "North", "Nord");
    other["locale"] = json!("fr");
    p["glossary"] = json!([
        north,
        point,
        term("c", "鍵", "chave"),
        term("d", "Été", "verão"),
        other
    ]);
    p["scenes"][0]["blocks"] = json!([
        unit("ok", "NORTH Point, North Point", "Ponto NORTE!"),
        unit("partial", "North Pointed or pointer", "none"),
        unit(
            "wrong",
            "north point. 鍵を探す ÉTÉ",
            "Pontos Norte ou Chaveiro. VERÃO!"
        ),
        unit("missing", "North Point and 鍵", ""),
        unit("used", "この鍵です", "CHAVE.")
    ]);
    let result = check(&p, json!({}));
    assert_eq!(
        result["issues"],
        json!([
            {"kind":"block","id":"wrong","code":"term","termId":"a"},
            {"kind":"block","id":"wrong","code":"term","termId":"c"}
        ])
    );
    assert_eq!(
        result["matches"],
        json!([
            {"kind":"block","id":"ok","termId":"a"},
            {"kind":"block","id":"ok","termId":"b"},
            {"kind":"block","id":"wrong","termId":"a"},
            {"kind":"block","id":"wrong","termId":"c"},
            {"kind":"block","id":"wrong","termId":"d"},
            {"kind":"block","id":"missing","termId":"a"},
            {"kind":"block","id":"missing","termId":"b"},
            {"kind":"block","id":"missing","termId":"c"},
            {"kind":"block","id":"used","termId":"c"}
        ])
    );
    let raw = result.to_string();
    assert!(!raw.contains("PRIVATE") && !raw.contains("North Point"));
}

fn inconsistent_project() -> Value {
    let mut p = project();
    let mut draft = unit("draft", "Again", "Ainda");
    draft["meta"]["translations"]["Pt-BR"]["status"] = json!("draft");
    let mut other = unit("other", "Again", "Ainda");
    other["speaker"] = json!("b");
    let mut directed = unit("directed", "Again", "Ainda");
    directed["meta"]["direction"] = json!("softly");
    let mut turn = choice("turn", "Again", "Mais");
    turn["target"] = json!("s");
    p["scenes"][0]["blocks"] = json!([
        unit("one","Again","Mais"), draft, other, directed,
        {"id":"cue","kind":"parenthetical","text":"(quiet)","speaker":""},
        unit("quiet","Again","Ainda")
    ]);
    p["scenes"][1]["blocks"] = json!([
        unit("two", "Again", "Outra vez"),
        unit("three", "Again", "Mais")
    ]);
    p["scenes"][0]["choices"] = json!([turn, choice("go", "Again", "De novo")]);
    p
}

#[test]
fn only_distinct_finals_in_the_same_context_conflict_even_when_scoped() {
    let p = inconsistent_project();
    let result = check(&p, json!({}));
    assert_eq!(result["issues"].as_array().unwrap().len(), 3);
    let detail = issues(&result, "two");
    assert_eq!(
        detail[0],
        json!({"kind":"block","id":"two","code":"inconsistent",
        "other":{"kind":"block","id":"one"}})
    );
    let scoped = check(&p, json!({"units":[{"kind":"block","id":"two"}]}));
    assert_eq!(scoped["checked"], 1);
    assert_eq!(scoped["issues"], json!(detail));
}

#[test]
fn plural_namespaces_and_private_journal_are_checked_without_exporting_terminology() {
    let mut p = project();
    p["scenes"][0]["blocks"] = json!([unit("a", "Ink", "Tinta")]);
    p["scenes"][0]["choices"] = json!([choice("b", "Ink", "Tinta")]);
    p["glossary"] = json!([term("a", "Ink", "PRIVATE term")]);
    p["objectives"] = json!([{"id":"a","title":"Ink","notes":"PRIVATE notes","published":false,
        "translations":{"PT-br":{"text":"Tinta","status":"review"}},"stages":[
        {"id":"b","title":"PRIVATE stage","text":"Ink","notes":"","mode":"all","requires":[],
        "outcome":"active","translations":{"pt-br":{"text":"Tinta","status":"draft"}}}
    ]}]);
    let result = check(&p, json!({}));
    assert_eq!(result["checked"], 4);
    assert_eq!(result["matches"].as_array().unwrap().len(), 4);
    let result = check(
        &p,
        json!({"units":[{"kind":"stage","id":"b"},{"kind":"objective","id":"a"}]}),
    );
    assert_eq!(
        result["issues"],
        json!([
            {"kind":"objective","id":"a","code":"term","termId":"a"},
            {"kind":"stage","id":"b","code":"term","termId":"a"}
        ])
    );
    let runtime = build_runtime(json!({"project":p,"emit":true,"options":{
        "startSceneId":"","audio":false,"directions":true,"reachableOnly":false,
        "allowFallback":false,"requireFinal":true,"locales":["pt-BR"]
    }}))
    .unwrap();
    assert!(runtime["content"].as_str().unwrap().contains("Tinta"));
    assert!(!runtime["content"].as_str().unwrap().contains("PRIVATE"));
    let exchange = Store::open(":memory:")
        .unwrap()
        .call(
            "xliffExport",
            json!({
                "project":p,"source":"en","locale":"pt-BR","includePrivate":false,"context":true
            }),
        )
        .unwrap();
    assert!(!exchange.as_str().unwrap().contains("PRIVATE"));
}

#[test]
fn malformed_terms_and_invalid_requests_are_rejected() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    let valid = term("a", "Station", "Parada");
    let invalid = |store: &mut Store, glossary: Value| {
        let mut bad = project();
        bad["glossary"] = glossary;
        assert_eq!(
            store
                .call("validate", json!({"project":bad}))
                .unwrap_err()
                .code(),
            "invalid"
        );
    };
    for (field, value) in [
        ("id", json!("bad/id")),
        ("locale", json!("pt_br")),
        ("source", json!("")),
        ("target", json!(" \t")),
        ("target", json!("two\nrows")),
        ("source", json!("é".repeat(129))),
        ("alternatives", json!(["A", "a"])),
        ("alternatives", json!([" parada "])),
        ("alternatives", json!(vec!["x"; 13])),
        ("alternatives", json!([""])),
        ("notes", json!("x".repeat(2049))),
        ("notes", json!("n\0t")),
    ] {
        let mut bad = valid.clone();
        bad[field] = value;
        invalid(&mut store, json!([bad]));
    }
    for field in ["notes", "caseSensitive", "alternatives"] {
        let mut bad = valid.clone();
        bad.as_object_mut().unwrap().remove(field);
        invalid(&mut store, json!([bad]));
    }
    invalid(&mut store, json!([valid, term("a", "stop", "Parada")]));
    let mut duplicate = term("b", " station ", "Estação");
    duplicate["locale"] = json!("pT-Br");
    duplicate["caseSensitive"] = json!(true);
    for glossary in [json!([valid, duplicate]), json!([duplicate, valid])] {
        invalid(&mut store, glossary);
    }
    let mut first = valid;
    first["caseSensitive"] = json!(true);
    p["glossary"] = json!([first, duplicate]);
    store.call("validate", json!({"project":p})).unwrap();
    let mut terms: Vec<_> = (0..2000)
        .map(|id| term(&id.to_string(), &id.to_string(), "Translation"))
        .collect();
    terms[0]["notes"] = json!("é".repeat(1024));
    terms[0]["target"] = json!("é".repeat(128));
    p["glossary"] = json!(terms);
    store.call("validate", json!({"project":p})).unwrap();
    terms.push(term("more", "new", "new"));
    invalid(&mut store, json!(terms));
    let mut p = project();
    p["scenes"][0]["blocks"] = json!([unit("line", "Ink", "Tinta"), unit("blank", "\n", "Tinta")]);
    for mut request in [
        json!({"units":[{"kind":"block","id":"line"},{"kind":"block","id":"line"}]}),
        json!({"units":[]}),
        json!({"units":[{"kind":"block","id":"blank"}]}),
        json!({"units":[{"kind":"choice","id":"line"}]}),
        json!({"maxDialogue":0}),
        json!({"maxChoice":65537}),
        json!({"maxChoice":1.5}),
        json!({"maxReadingSpeed":101}),
        json!({"maxReadingSpeed":0}),
        json!({"unknown":true}),
    ] {
        request["project"] = p.clone();
        request["locale"] = json!("pt");
        assert_eq!(
            store.call("localizationCheck", request).unwrap_err().code(),
            "invalid"
        );
    }
    assert_eq!(
        store
            .call("localizationCheck", json!({"project":p,"locale":"pt_br"}))
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn glossary_round_trip_versioning_and_disjoint_merges_preserve_order_and_fields() {
    let mut store = Store::open(":memory:").unwrap();
    let old = save(&mut store, project());
    assert!(old.get("glossary").is_none());
    let mut p = old;
    p["glossary"] = json!([term("one", "Train", "Trem"), term("two", "Car", "Carro")]);
    let base = save(&mut store, p);
    let text = store
        .call("export", json!({"project":base,"format":"json"}))
        .unwrap();
    let imported = store
        .call(
            "import",
            json!({"title":"Import","format":"json","text":text}),
        )
        .unwrap();
    assert_eq!(imported["glossary"], base["glossary"]);
    assert_ne!(imported["id"], base["id"]);
    let mut latest = base.clone();
    latest["glossary"][0]["notes"] = json!("Only in Brazil.");
    latest["glossary"][1]["target"] = json!("Automóvel");
    let latest = save(&mut store, latest);
    let mut local = base.clone();
    local["glossary"][0]["target"] = json!("Comboio");
    local["glossary"]
        .as_array_mut()
        .unwrap()
        .push(term("three", "Road", "Rua"));
    let merged = store
        .call(
            "mergeApply",
            json!({"project":local,"latestRevision":latest["revision"]}),
        )
        .unwrap();
    assert_eq!(merged["glossary"][0]["target"], "Comboio");
    assert_eq!(merged["glossary"][0]["notes"], "Only in Brazil.");
    assert_eq!(merged["glossary"][1], latest["glossary"][1]);
    assert_eq!(merged["glossary"][2], local["glossary"][2]);
    let mut conflict = latest;
    conflict["glossary"][0]["target"] = json!("Rail");
    let preview = store
        .call("mergePreview", json!({"project":conflict}))
        .unwrap();
    assert_eq!(
        preview["conflicts"][0]["path"],
        json!(["glossary", "one", "target"])
    );
    assert_eq!(preview["conflicts"][0]["editable"], true);
    let restored = store
        .call("restore", json!({"id":"p","revision":4,"fromRevision":2}))
        .unwrap();
    assert_eq!(restored["glossary"], base["glossary"]);
    assert_eq!(
        store.call("get", json!({"id":"p","revision":4})).unwrap(),
        merged
    );
}

const GLOSSARY: &str = "scriptGlossary";
const EDIT_TERM: &str = "saveScriptTerm";

fn glossary_request(revision: u32) -> Value {
    json!({"id":"p","revision":revision,"locale":"pt-BR"})
}

fn edit_term(revision: u32, change: Value) -> Value {
    let mut request = glossary_request(revision);
    request["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    request
        .as_object_mut()
        .unwrap()
        .extend(change.as_object().unwrap().clone());
    request
}

fn glossary_project() -> Value {
    let mut p = project();
    p["scenes"][0]["notes"] = json!("PRIVATE scene notes");
    p["scenes"][0]["blocks"] = json!([unit("line", "Ink", "Tinta")]);
    let mut other = term("french", "Ink", "Encre");
    other["locale"] = json!("fr");
    other["notes"] = json!("PRIVATE foreign glossary");
    let mut last = term("port", "Port", "Porto");
    last["locale"] = json!("PT-br");
    p["glossary"] = json!([term("ink", "Ink", "Nanquim"), other, last]);
    p
}

fn glossary_accounts() -> [Account; 3] {
    [
        ("owner", Role::Admin),
        ("author", Role::Editor),
        ("viewer", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    })
}

fn grants(version: u32, role: &str) -> Value {
    json!({"id":"p","version":version,"owner":"owner","members":[
        {"username":"author","access":role},{"username":"viewer","access":"reviewer"}
    ]})
}

fn term_page(id: &str) -> Value {
    json!({"id":"p","revision":1,"text":true,"lineFilter":{"locale":"Pt-Br","termId":id}})
}

#[test]
fn paged_term_matches_full_source_boundaries_case_and_unicode_for_lines_and_choices() {
    let mut p = project();
    let mut exact = term("port", "Port", "Porto");
    exact["caseSensitive"] = json!(true);
    p["glossary"] = json!([
        term("summer", "Été", "Verão"),
        exact,
        term("key", "鍵", "Chave")
    ]);
    p["scenes"][0]["blocks"] = json!([
        unit("repeat", "İ: Étés, ÉTÉ! été.", "Verão"),
        unit("partial", "étés at the port", "Porto"),
        unit("target", "Snow", "Été Port 鍵"),
        unit("sign", "Port: この鍵です", "Chave")
    ]);
    p["scenes"][0]["choices"] = json!([choice("leave", "Été au port", "Embarcar")]);
    let full = check(&p, json!({}));
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    for (id, highlight) in [("summer", "ÉTÉ"), ("port", "Port"), ("key", "鍵")] {
        let page = db.call("scriptPage", term_page(id)).unwrap();
        let expected: Vec<_> = full["matches"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|m| m["termId"] == id)
            .map(|m| &m["id"])
            .collect();
        let rows = page["rows"].as_array().unwrap();
        assert_eq!(page["matches"], expected.len());
        assert_eq!(
            rows.iter().map(|r| &r["line"]["id"]).collect::<Vec<_>>(),
            expected
        );
        assert_eq!(rows[0]["line"]["excerpt"]["match"], highlight);
        assert!(!page.to_string().contains("PRIVATE"));
    }
    let mut search = term_page("summer");
    let page = db.call("scriptPage", search.clone()).unwrap();
    assert_eq!(page["termSource"], "Été");
    assert_eq!(page["matches"], 2);
    assert_eq!(page["rows"][0]["line"]["excerpt"]["before"], "İ: Étés, ");
    search["lineFilter"]["choicesOnly"] = json!(true);
    assert_eq!(db.call("scriptPage", search.clone()).unwrap()["matches"], 1);
    search["lineFilter"]["translation"] = json!("final");
    search["query"] = json!("EMBARCAR");
    let choices = db.call("scriptPage", search.clone()).unwrap();
    assert_eq!(choices["matches"], 1);
    let line = &choices["rows"][0]["line"];
    assert_eq!(line["id"], "leave");
    assert_eq!(line["choice"], true);
    assert_eq!(line["translation"]["excerpt"]["match"], "Embarcar");
    search["lineFilter"]["translation"] = json!("unfinished");
    assert_eq!(db.call("scriptPage", search).unwrap()["matches"], 0);
}

#[test]
fn paged_term_preserves_literal_sources_while_queries_normalize_the_same_index() {
    let mut p = project();
    let raw = "E\u{301}te\u{301}";
    p["glossary"] = json!([term("summer", raw, "Verão")]);
    p["scenes"][0]["blocks"] = json!([unit("line", "Été", "Verão")]);
    p["scenes"][0]["choices"] = json!([choice("leave", raw, "Verão")]);
    let full = check(&p, json!({}));
    assert_eq!(full["matches"].as_array().unwrap().len(), 1);
    assert_eq!(full["matches"][0]["id"], "leave");
    let query = json!({"id":"p","text":true,"lineFilter":{"locale":"pt-br"},"query":"Été"});
    for action in ["save", "createPagedScript"] {
        let mut db = Store::open(":memory:").unwrap();
        db.call(action, json!({"project":p})).unwrap();
        for _ in 0..2 {
            let page = db.call("scriptPage", query.clone()).unwrap();
            assert_eq!(page["matches"], 2);
            assert!(page.get("termSource").is_none());
            assert_eq!(page["rows"][1]["line"]["excerpt"]["match"], "Été");
            let page = db.call("scriptPage", term_page("summer")).unwrap();
            assert_eq!(page["matches"], 1);
            let line = &page["rows"][0]["line"];
            assert_eq!(line["id"], "leave");
            assert_eq!(line["excerpt"]["match"], raw);
        }
    }
}

#[test]
fn paged_term_pages_skip_omitted_scenes_and_refresh_after_a_glossary_only_edit() {
    let mut p = glossary_project();
    p["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .push(unit("paper", "Paper", "Ink"));
    let scenes = p["scenes"].as_array_mut().unwrap();
    scenes[1]["omitted"] = json!(true);
    scenes[1]["productionNumber"] = json!("2");
    scenes[1]["blocks"] = json!([unit("omitted", "Ink", "Tinta")]);
    let mut expected = vec![json!("line")];
    for i in 1..=44 {
        let mut scene = scenes[0].clone();
        let id = format!("line-{i}");
        scene["id"] = json!(format!("s-{i}"));
        scene["blocks"] = json!([unit(&id, "Ink", "Tinta")]);
        scenes.push(scene);
        expected.push(json!(id));
    }
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = term_page("ink");
    let first = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(first["matches"], expected.len());
    assert_eq!(first["termSource"], "Ink");
    request["offset"] = first["pageSize"].clone();
    let second = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(second["termSource"], "Ink");
    assert!(!second["rows"].as_array().unwrap().is_empty());
    let ids: Vec<_> = [&first, &second]
        .into_iter()
        .flat_map(|page| page["rows"].as_array().unwrap())
        .map(|row| row["line"]["id"].clone())
        .collect();
    assert_eq!(ids, expected);

    let change = edit_term(1, json!({"term":term("ink", "Paper", "Papel")}));
    db.call(EDIT_TERM, change).unwrap();
    assert_eq!(
        db.call("scriptPage", request).unwrap_err().code(),
        "conflict"
    );
    let mut fresh = term_page("ink");
    fresh["revision"] = json!(2);
    let page = db.call("scriptPage", fresh).unwrap();
    assert_eq!(page["termSource"], "Paper");
    assert_eq!(page["matches"], 1);
    assert_eq!(page["rows"][0]["line"]["id"], "paper");
    assert_eq!(page["rows"][0]["line"]["excerpt"]["match"], "Paper");
}

fn term_issues_page(id: &str) -> Value {
    let mut request = term_page(id);
    request["lineFilter"]["termIssueOnly"] = json!(true);
    request
}

#[test]
fn paged_term_issues_match_full_for_approved_forms_boundaries_and_literal_unicode() {
    let mut p = project();
    let mut summer = term("summer", "Summer", "Verão");
    summer["alternatives"] = json!(["São São", "鍵", "ΟΣ"]);
    let mut port = term("port", "Port", "Porto");
    port["caseSensitive"] = json!(true);
    port["alternatives"] = json!(["Cais"]);
    p["glossary"] = json!([summer, port]);
    p["scenes"][0]["blocks"] = json!([
        unit("preferred", "SUMMER Port", "VERÃO! Porto"),
        // The first occurrence is inside a word, the overlapping second one is valid.
        unit("overlap", "Summer Port", "xSão São SÃO Cais"),
        unit("partial", "Summer Summer Port", "Verãos porto cais"),
        unit("continuous", "Summer", "この鍵です"),
        unit("sigma", "Summer", "ΟΣ!"),
        unit("blank", "Summer", "  "),
        {"id":"absent","kind":"action","text":"Summer","speaker":""},
        unit("unrelated", "Summertime", "Summer")
    ]);
    let mut draft = choice("literal", "Summer", "Vera\u{303}o");
    draft["translations"]["Pt-BR"]["status"] = json!("draft");
    p["scenes"][0]["choices"] = json!([draft]);
    let full = check(&p, json!({}));
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    for (id, expected) in [
        ("summer", json!(["partial", "literal"])),
        ("port", json!(["partial"])),
    ] {
        let issues: Vec<_> = full["issues"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|i| i["code"] == "term" && i["termId"] == id)
            .map(|i| &i["id"])
            .collect();
        assert_eq!(json!(issues), expected);
        let page = db.call("scriptPage", term_issues_page(id)).unwrap();
        assert_eq!(page["matches"], issues.len());
        let rows = page["rows"].as_array().unwrap();
        assert_eq!(
            rows.iter().map(|r| &r["line"]["id"]).collect::<Vec<_>>(),
            issues
        );
    }

    // Literal glossary checks preserve combining marks even when the query uses NFC.
    let mut search = term_issues_page("summer");
    search["query"] = json!("Verão");
    search["lineFilter"]["translation"] = json!("draft");
    let page = db.call("scriptPage", search).unwrap();
    assert_eq!(page["matches"], 1);
    let line = &page["rows"][0]["line"];
    assert_eq!(line["id"], "literal");
    assert_eq!(line["translation"]["excerpt"]["match"], "Verão");
    let mut missing = term_page("summer");
    missing["lineFilter"]["translation"] = json!("missing");
    assert_eq!(
        db.call("scriptPage", missing.clone()).unwrap()["matches"],
        2
    );
    missing["lineFilter"]["termIssueOnly"] = json!(true);
    assert_eq!(db.call("scriptPage", missing).unwrap()["matches"], 0);
    let bad = json!({"id":"p","text":true,"lineFilter":{"locale":"pt-BR","termIssueOnly":true}});
    assert_eq!(db.call("scriptPage", bad).unwrap_err().code(), "invalid");
}

#[test]
fn paged_term_issues_page_after_filtering_and_recheck_after_alternative_edit() {
    let mut p = glossary_project();
    let blocks = p["scenes"][0]["blocks"].as_array_mut().unwrap();
    for i in 1..=42 {
        blocks.push(unit(&format!("ok-{i}"), "Ink", "Nanquim"));
        blocks.push(unit(&format!("bad-{i}"), "Ink", "Tinta"));
    }
    blocks.push(unit("last", "Ink", "Tintas"));
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = term_issues_page("ink");
    let first = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(first["matches"], 44);
    assert_eq!(first["pageSize"], first["rows"].as_array().unwrap().len());
    request["offset"] = first["pageSize"].clone();
    let second = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(second["matches"], 44);
    let ids: Vec<_> = second["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| &r["line"]["id"])
        .collect();
    assert_eq!(json!(ids), json!(["bad-40", "bad-41", "bad-42", "last"]));

    let mut changed = p["glossary"][0].clone();
    changed["alternatives"] = json!(["Tinta"]);
    db.call(EDIT_TERM, edit_term(1, json!({"term":changed})))
        .unwrap();
    assert_eq!(
        db.call("scriptPage", request).unwrap_err().code(),
        "conflict"
    );
    let mut fresh = term_issues_page("ink");
    fresh["revision"] = json!(2);
    let page = db.call("scriptPage", fresh.clone()).unwrap();
    assert_eq!(page["matches"], 1);
    assert_eq!(page["rows"][0]["line"]["id"], "last");
    fresh["lineFilter"]["termIssueOnly"] = json!(false);
    assert_eq!(db.call("scriptPage", fresh).unwrap()["matches"], 86);
}

#[test]
fn paged_term_requires_a_matching_language_and_current_editor_access() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":glossary_project()}))
        .unwrap();
    for filter in [
        json!({"termId":"ink"}),
        json!({"termId":"ink","locale":"pt_BR"}),
        json!({"termId":"ink","locale":"pt"}),
        json!({"termId":"INK","locale":"pt-BR"}),
        json!({"termId":"french","locale":"pt-BR"}),
    ] {
        let mut bad = term_page("ink");
        bad["lineFilter"] = filter;
        assert_eq!(db.call("scriptPage", bad).unwrap_err().code(), "invalid");
    }
    let users = glossary_accounts();
    let ordinary = json!({"id":"p","text":true,"query":"Ink"});
    let reader = Some(&users[2]);
    assert_eq!(
        db.workspace_call(reader, "scriptPage", ordinary.clone())
            .unwrap()["matches"],
        1
    );
    assert_eq!(
        db.workspace_call(reader, "scriptPage", term_page("ink"))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let mut call = |actor: usize, action: &str, payload| {
        db.managed_call(&users[actor], &users, action, payload)
    };
    call(0, "updateProjectAccess", grants(0, "editor")).unwrap();
    assert_eq!(
        call(1, "scriptPage", term_page("ink")).unwrap()["termSource"],
        "Ink"
    );
    call(0, "updateProjectAccess", grants(1, "reviewer")).unwrap();
    for actor in [1, 2] {
        assert_eq!(
            call(actor, "scriptPage", ordinary.clone()).unwrap()["matches"],
            1
        );
        assert_eq!(
            call(actor, "scriptPage", term_page("ink"))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

fn glossary_issues_page() -> Value {
    json!({"id":"p","revision":1,"text":true,"lineFilter":{"locale":"Pt-Br","glossaryIssues":true}})
}

#[test]
fn paged_glossary_issues_group_full_warnings_in_glossary_order_for_one_language() {
    let mut p = project();
    let mut north = term("north", "North Point", "Ponta Norte");
    north["alternatives"] = json!(["Ponto Norte"]);
    let mut point = term("point", "Point", "Ponto");
    point["caseSensitive"] = json!(true);
    let mut french = term("french", "Été", "Été");
    french["locale"] = json!("fr");
    p["glossary"] = json!([north, point, term("summer", "Été", "Verão"), french]);
    let mut wrong = unit("wrong", "ÉTÉ Point, North Point", "Pontos Norte ou verão");
    wrong["meta"]["translations"]["fr"] = json!({"text":"Hiver","status":"draft"});
    p["scenes"][0]["blocks"] = json!([
        wrong,
        unit("ok", "North Point", "Ponto NORTE!"),
        unit("partial", "North Pointed", "None"),
        unit("blank", "North Point", "  "),
        {"id":"absent","kind":"action","text":"Été","speaker":""}
    ]);
    p["scenes"][0]["choices"] = json!([choice("leave", "Été", "Vera\u{303}o")]);
    let full = check(&p, json!({}));
    assert_eq!(
        full["issues"],
        json!([
            {"kind":"block","id":"wrong","code":"term","termId":"north"},
            {"kind":"block","id":"wrong","code":"term","termId":"point"},
            {"kind":"choice","id":"leave","code":"term","termId":"summer"}
        ])
    );
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["blocks"] = json!([unit("omitted", "Été", "None")]);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let page = db.call("scriptPage", glossary_issues_page()).unwrap();
    assert_eq!(
        page["glossaryCheck"],
        json!({"terms":3,"checked":4,"truncated":false})
    );
    assert_eq!(page["matches"], 2);
    assert!(page.get("termSource").is_none());
    assert!(!page.to_string().contains("PRIVATE"));
    let rows = page["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 2);
    let first = &rows[0]["line"];
    assert_eq!(first["id"], "wrong");
    assert_eq!(
        first["termIssue"],
        json!({"source":"North Point","target":"Ponta Norte","count":2})
    );
    let second = &rows[1]["line"];
    assert_eq!(second["id"], "leave");
    assert_eq!(second["choice"], true);
    assert_eq!(
        second["termIssue"],
        json!({"source":"Été","target":"Verão","count":1})
    );

    let mut request = glossary_issues_page();
    request["lineFilter"]["locale"] = json!("FR");
    let fr = db.call("scriptPage", request).unwrap();
    assert_eq!(
        fr["glossaryCheck"],
        json!({"terms":1,"checked":1,"truncated":false})
    );
    assert_eq!(
        fr["rows"][0]["line"]["termIssue"],
        json!({"source":"Été","target":"Été","count":1})
    );
    let mut choices = glossary_issues_page();
    choices["query"] = json!("verão");
    choices["lineFilter"]["choicesOnly"] = json!(true);
    let page = db.call("scriptPage", choices).unwrap();
    assert_eq!(page["glossaryCheck"]["checked"], 1);
    assert_eq!(page["rows"][0]["line"]["id"], "leave");
    let page = db.call("scriptPage", term_issues_page("north")).unwrap();
    assert!(page.get("glossaryCheck").is_none());
    assert!(page["rows"][0]["line"].get("termIssue").is_none());
}

#[test]
fn paged_glossary_issues_paginate_beyond_full_report_cap_and_recheck_after_edits() {
    let mut p = glossary_project();
    let blocks = p["scenes"][0]["blocks"].as_array_mut().unwrap();
    blocks.push(unit("ok", "Ink", "Nanquim"));
    blocks.extend((1..=5000).map(|i| unit(&format!("ink-{i}"), "Ink", "Tinta")));
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = glossary_issues_page();
    request["offset"] = json!(5000);
    let last = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(
        last["glossaryCheck"],
        json!({"terms":2,"checked":5002,"truncated":false})
    );
    assert_eq!(last["matches"], 5001);
    assert_eq!(last["rows"].as_array().unwrap().len(), 1);
    assert_eq!(last["rows"][0]["line"]["id"], "ink-5000");
    db.call(
        EDIT_TERM,
        edit_term(1, json!({"term":term("ink", "Ink", "Tinta")})),
    )
    .unwrap();
    assert_eq!(
        db.call("scriptPage", request).unwrap_err().code(),
        "conflict"
    );
    let mut fresh = glossary_issues_page();
    fresh["revision"] = json!(2);
    let page = db.call("scriptPage", fresh).unwrap();
    assert_eq!(page["matches"], 1);
    assert_eq!(page["rows"][0]["line"]["id"], "ok");
    assert_eq!(page["rows"][0]["line"]["termIssue"]["target"], "Tinta");
}

#[test]
fn paged_glossary_issues_stop_before_incomplete_units_and_allow_a_narrower_retry() {
    // Each unit alone fits. Together they exhaust either the million overlapping
    // source candidates or the 96 MiB of target scans (128 terms × 8 forms × 64 KiB).
    for (count, repetitions, bytes) in [(16, 32_000, 1), (128, 128, 65_536)] {
        let mut p = project();
        p["glossary"] = (1..=count)
            .map(|i| {
                let mut item = term(&format!("term-{i}"), &"!".repeat(i), "missing");
                item["alternatives"] = json!(["a", "b", "c", "d", "e", "f", "g"]);
                item
            })
            .collect();
        let source = "!".repeat(repetitions);
        let target = "x".repeat(bytes);
        p["scenes"][0]["blocks"] = json!([
            unit("first", &source, &target),
            unit("second", &format!("Retry {source}"), &target),
            unit("tail", "!", "wrong")
        ]);
        let mut db = Store::open(":memory:").unwrap();
        db.call("createPagedScript", json!({"project":p})).unwrap();
        let mut request = glossary_issues_page();
        let page = db.call("scriptPage", request.clone()).unwrap();
        assert_eq!(
            page["glossaryCheck"],
            json!({"terms":count,"checked":1,"truncated":true})
        );
        assert_eq!(page["matches"], 1);
        assert_eq!(page["rows"].as_array().unwrap().len(), 1);
        assert_eq!(page["rows"][0]["line"]["id"], "first");
        request["query"] = json!("Retry");
        let retry = db.call("scriptPage", request).unwrap();
        assert_eq!(
            retry["glossaryCheck"],
            json!({"terms":count,"checked":1,"truncated":false})
        );
        assert_eq!(retry["rows"][0]["line"]["id"], "second");
        assert_eq!(retry["rows"][0]["line"]["termIssue"]["count"], count);
    }
}

fn assert_editor_issue_access(mut db: Store, request: Value) {
    let dialogue =
        json!({"id":"p","revision":1,"omitted":false,"lineFilter":request["lineFilter"]});
    assert_eq!(
        db.call("scriptDialogue", dialogue).unwrap_err().code(),
        "invalid"
    );
    let users = glossary_accounts();
    assert_eq!(
        db.workspace_call(Some(&users[2]), "scriptPage", request.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let mut call = |actor: usize, action: &str, payload| {
        db.managed_call(&users[actor], &users, action, payload)
    };
    call(0, "updateProjectAccess", grants(0, "editor")).unwrap();
    assert_eq!(
        call(1, "scriptPage", request.clone()).unwrap()["matches"],
        1
    );
    call(0, "updateProjectAccess", grants(1, "reviewer")).unwrap();
    for actor in [1, 2] {
        assert_eq!(
            call(actor, "scriptPage", request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn paged_glossary_issues_require_a_language_and_current_editor_access_outside_dialogue() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":glossary_project()}))
        .unwrap();
    let request = glossary_issues_page();
    for filter in [
        json!({"glossaryIssues":true}),
        json!({"locale":"pt-BR","glossaryIssues":true,"termId":"ink"}),
        json!({"locale":"pt-BR","glossaryIssues":true,"termIssueOnly":true}),
    ] {
        let mut bad = request.clone();
        bad["lineFilter"] = filter;
        assert_eq!(db.call("scriptPage", bad).unwrap_err().code(), "invalid");
    }
    assert_editor_issue_access(db, request);
}

fn placeholder_issues_page() -> Value {
    json!({"id":"p","revision":1,"text":true,"lineFilter":{"locale":"Pt-Br","placeholderIssues":true}})
}

#[test]
fn paged_placeholder_issues_group_full_diagnostics_in_order_and_preserve_literal_tokens() {
    let mut p = argument_project();
    let extra = "{E\u{301}té}";
    p["scenes"][0]["choices"] = json!([choice(
        "leave",
        "{Été} {z}",
        &format!("Abrir {extra} {extra}")
    )]);
    let full = check(&p, json!({}));
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["blocks"] = json!([unit("omitted", "%d", "None")]);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = placeholder_issues_page();
    let page = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(
        page["placeholderCheck"],
        json!({"checked":6,"truncated":false})
    );
    assert!(page.get("glossaryCheck").is_none());
    assert_eq!(page["matches"], 3);
    let rows = page["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    for (row, id) in rows.iter().zip(["data", "order", "leave"]) {
        let line = &row["line"];
        assert_eq!(line["id"], id);
        let warnings = issues(&full, id);
        let mut first = warnings[0].clone();
        let details = first.as_object_mut().unwrap();
        details.remove("kind");
        details.remove("id");
        first["others"] = json!(warnings.len() - 1);
        assert_eq!(line["placeholderIssue"], first);
    }
    assert_eq!(
        rows[2]["line"]["placeholderIssue"],
        json!({
            "code":"extraPlaceholder","token":extra,"count":2,"others":2
        })
    );
    request["lineFilter"]["choicesOnly"] = json!(true);
    let choice = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(choice["placeholderCheck"]["checked"], 1);
    assert_eq!(choice["rows"][0]["line"]["id"], "leave");
    request["lineFilter"]["placeholderIssues"] = json!(false);
    let ordinary = db.call("scriptPage", request).unwrap();
    assert!(ordinary.get("placeholderCheck").is_none());
    assert!(
        ordinary["rows"][0]["line"]
            .get("placeholderIssue")
            .is_none()
    );
}

#[test]
fn paged_placeholder_issues_stop_at_the_shared_full_budget_and_retry_by_query() {
    let mut p = project();
    // Escaped percents count toward the budget without producing diagnostics.
    // Four pairs of 31,250 tokens exactly fill it on the fourth translation.
    let literal = "%%".repeat(31_250);
    p["scenes"][0]["blocks"] = json!([
        unit("first", &format!("{}%s", "%%".repeat(31_249)), &literal),
        unit("second", &literal, &literal),
        unit("third", &literal, &literal),
        unit("fourth", &literal, &literal),
        unit("retry", "Retry", "$1"),
        unit("tail", "{name}", "None")
    ]);
    let full = check(&p, json!({}));
    assert_eq!(full["checked"], 4);
    assert_eq!(full["truncated"], true);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = placeholder_issues_page();
    let page = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(
        page["placeholderCheck"],
        json!({"checked":4,"truncated":true})
    );
    assert_eq!(page["matches"], 1);
    assert_eq!(page["rows"][0]["line"]["id"], "first");
    request["query"] = json!("Retry");
    let retry = db.call("scriptPage", request).unwrap();
    assert_eq!(
        retry["placeholderCheck"],
        json!({"checked":1,"truncated":false})
    );
    assert_eq!(retry["rows"][0]["line"]["id"], "retry");
    assert_eq!(
        retry["rows"][0]["line"]["placeholderIssue"],
        json!({
            "code":"extraPlaceholder","token":"$1","count":1,"others":0
        })
    );
}

#[test]
fn paged_placeholder_issues_require_editor_access_and_exclude_glossary_filters() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = glossary_project();
    p["scenes"][0]["blocks"][0]["text"] = json!("Ink %d");
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let request = placeholder_issues_page();
    for filter in [
        json!({"placeholderIssues":true}),
        json!({"locale":"pt-BR","placeholderIssues":true,"termId":"ink"}),
        json!({"locale":"pt-BR","placeholderIssues":true,"termIssueOnly":true}),
        json!({"locale":"pt-BR","placeholderIssues":true,"glossaryIssues":true}),
    ] {
        let mut bad = request.clone();
        bad["lineFilter"] = filter;
        assert_eq!(db.call("scriptPage", bad).unwrap_err().code(), "invalid");
    }
    assert_editor_issue_access(db, request);
}

fn translation_limits_page(limits: Value) -> Value {
    json!({"id":"p","revision":1,"text":true,"lineFilter":{"locale":"Pt-Br","translationLimits":limits}})
}

#[test]
fn paged_translation_limits_match_full_graphemes_rounding_and_issue_order() {
    let mut p = limits_project();
    let limits = json!({"maxDialogue":3,"maxChoice":2,"maxReadingSpeed":3});
    let full = check(&p, limits.clone());
    let mut blank = unit("blank", "Skip", "     ");
    blank["timing"] = json!({"durationMs":100});
    p["scenes"][0]["blocks"].as_array_mut().unwrap().push(blank);
    p["scenes"][1]["productionNumber"] = json!("2");
    p["scenes"][1]["omitted"] = json!(true);
    p["scenes"][1]["blocks"] = json!([unit("omitted", "Run", "Too long")]);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = translation_limits_page(limits);
    let page = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(page["limitCheck"], json!({"checked":3}));
    assert_eq!(page["matches"], 3);
    let rows = page["rows"].as_array().unwrap();
    assert_eq!(rows.len(), 3);
    for (row, id) in rows.iter().zip(["timed", "untimed", "choice"]) {
        let line = &row["line"];
        assert_eq!(line["id"], id);
        let mut expected = issues(&full, id);
        for issue in &mut expected {
            let fields = issue.as_object_mut().unwrap();
            fields.remove("kind");
            fields.remove("id");
        }
        assert_eq!(line["limitIssues"], json!(expected));
    }
    assert_eq!(rows[2]["line"]["choice"], true);
    request["query"] = json!("Run");
    let filtered = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(filtered["limitCheck"]["checked"], 1);
    assert_eq!(filtered["rows"][0]["line"]["id"], "choice");
    request["lineFilter"]["translation"] = json!("unfinished");
    assert_eq!(
        db.call("scriptPage", request).unwrap()["limitCheck"]["checked"],
        0
    );

    let threshold = translation_limits_page(json!({"maxDialogue":4,"maxChoice":4}));
    let page = db.call("scriptPage", threshold).unwrap();
    assert_eq!(page["limitCheck"]["checked"], 3);
    assert_eq!(page["matches"], 0);
}

#[test]
fn paged_translation_limits_speed_only_refreshes_after_a_timing_edit() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":limits_project()}))
        .unwrap();
    let mut request = translation_limits_page(json!({"maxReadingSpeed":2}));
    let first = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(first["limitCheck"]["checked"], 1);
    assert_eq!(first["matches"], 1);
    assert_eq!(
        first["rows"][0]["line"]["limitIssues"],
        json!([
            {"code":"speed","actual":3.34,"limit":2}
        ])
    );
    let edit = json!({"id":"p","revision":1,"position":0,"sceneId":"s",
        "changes":[{"lineId":"timed","timing":{"durationMs":2000}}]});
    let saved = db.call("saveScriptTiming", edit).unwrap();
    assert_eq!(
        db.call("scriptPage", request.clone()).unwrap_err().code(),
        "conflict"
    );
    request["revision"] = saved["revision"].clone();
    let equal = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(equal["limitCheck"]["checked"], 1);
    assert_eq!(equal["matches"], 0);
    for (revision, from, expected) in [(2, 1, &first), (3, 2, &equal)] {
        let restored = db
            .call(
                "restoreScriptRevision",
                json!({"id":"p","revision":revision,"fromRevision":from}),
            )
            .unwrap();
        request["revision"] = restored["revision"].clone();
        let refreshed = db.call("scriptPage", request.clone()).unwrap();
        assert_eq!(refreshed["rows"], expected["rows"]);
        assert_eq!(refreshed["limitCheck"], expected["limitCheck"]);
    }
    request["lineFilter"] = json!({"locale":"pt-BR"});
    let ordinary = db.call("scriptPage", request).unwrap();
    assert!(ordinary.get("limitCheck").is_none());
    assert!(ordinary["rows"][0]["line"].get("limitIssues").is_none());
}

#[test]
fn paged_translation_limits_validate_ranges_combinations_and_editor_access() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":glossary_project()}))
        .unwrap();
    for limits in [
        Value::Null,
        json!([1, 2, 3]),
        json!({}),
        json!({"maxDialogue":1,"extra":2}),
        json!({"maxDialogue":0}),
        json!({"maxDialogue":65537}),
        json!({"maxChoice":0}),
        json!({"maxChoice":65537}),
        json!({"maxChoice":1.5}),
        json!({"maxReadingSpeed":0}),
        json!({"maxReadingSpeed":101}),
    ] {
        assert_eq!(
            db.call("scriptPage", translation_limits_page(limits))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let request =
        translation_limits_page(json!({"maxDialogue":1,"maxChoice":65536,"maxReadingSpeed":100}));
    for filter in [
        json!({}),
        json!({"locale":"pt-BR","termId":"ink"}),
        json!({"locale":"pt-BR","termId":"ink","termIssueOnly":true}),
        json!({"locale":"pt-BR","glossaryIssues":true}),
        json!({"locale":"pt-BR","placeholderIssues":true}),
    ] {
        let mut bad = request.clone();
        bad["lineFilter"] = filter;
        bad["lineFilter"]["translationLimits"] = request["lineFilter"]["translationLimits"].clone();
        assert_eq!(db.call("scriptPage", bad).unwrap_err().code(), "invalid");
    }
    assert_editor_issue_access(db, request);
}

fn inconsistent_page() -> Value {
    json!({"id":"p","revision":1,"text":true,"lineFilter":{"locale":"Pt-Br","inconsistentFinals":true}})
}

#[test]
fn paged_inconsistent_finals_match_full_context_and_compare_outside_the_visible_scope() {
    let mut p = inconsistent_project();
    let mut heard = unit("heard", "Again", "Ainda");
    heard["meta"]["listener"] = json!("b");
    let mut off = unit("off", "Again", "Ainda");
    off["cueExtension"] = json!("(V.O.)");
    let mut review = unit("review", "Again", "Ainda");
    review["meta"]["translations"]["Pt-BR"]["status"] = json!("review");
    p["scenes"][0]["blocks"].as_array_mut().unwrap().extend([
        heard,
        off,
        review,
        unit("blank", "Again", "   "),
        unit("nfc", "Été", "Verão"),
        unit("nfd", "E\u{301}té", "Calor"),
        unit("left", "Heat", "Verão"),
        unit("right", "Heat", "Vera\u{303}o"),
    ]);
    p["scenes"][1]["status"] = json!("review");
    p["scenes"][1]["blocks"][0]["meta"]["voice"] = json!("pickup");
    p["scenes"][1]["choices"] = json!([choice("return", "Again", "Outra")]);
    let full = check(&p, json!({}));
    let mut omitted = project()["scenes"][0].clone();
    omitted["id"] = json!("cut");
    omitted["productionNumber"] = json!("3");
    omitted["omitted"] = json!(true);
    omitted["blocks"] = json!([unit("cut-line", "Été", "PRIVATE")]);
    p["scenes"].as_array_mut().unwrap().push(omitted);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let page = db.call("scriptPage", inconsistent_page()).unwrap();
    assert_eq!(page["consistencyCheck"], json!({"checked":15}));
    assert_eq!(page["matches"], 7);
    let rows = page["rows"].as_array().unwrap();
    let expected = full["issues"].as_array().unwrap();
    assert_eq!(rows.len(), expected.len());
    for (row, issue) in rows.iter().zip(expected) {
        assert_eq!(issue["code"], "inconsistent");
        assert_eq!(row["line"]["id"], issue["id"]);
        assert_eq!(
            row["line"]["inconsistentWith"]["lineId"],
            issue["other"]["id"]
        );
    }
    assert!(!page.to_string().contains("PRIVATE"));
    let mut scoped = inconsistent_page();
    scoped["status"] = json!("review");
    scoped["lineFilter"]["translation"] = json!("final");
    scoped["lineFilter"]["voice"] = json!("pickup");
    scoped["query"] = json!("Outra vez");
    let page = db.call("scriptPage", scoped).unwrap();
    assert_eq!(page["consistencyCheck"], json!({"checked":1}));
    assert_eq!(page["matches"], 1);
    let line = &page["rows"][0]["line"];
    assert_eq!(line["id"], "two");
    assert_eq!(
        line["inconsistentWith"],
        json!({
            "sceneId":"s","lineId":"one","position":0,
            "excerpt":{"before":"","match":"","after":"Mais","left":false,"right":false}
        })
    );
}

#[test]
fn paged_inconsistent_finals_rank_only_conflicts_and_refresh_both_sides_after_a_save() {
    let mut p = project();
    let mut blocks = vec![unit("solo", "One", "Um")];
    blocks.extend((1..=41).map(|i| unit(&format!("ink-{i}"), "Ink", "Tinta")));
    p["scenes"][0]["blocks"] = json!(blocks);
    let long = format!("{}PRIVATE", "界".repeat(80));
    p["scenes"][1]["blocks"] = json!([unit("other", "Ink", &long)]);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = inconsistent_page();
    request["matchTarget"] = json!({"sceneId":"end","lineId":"other"});
    let page = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(page["matches"], 42);
    assert_eq!(page["matchIndex"], 41);
    assert_eq!(page["rows"].as_array().unwrap().len(), 40);
    let other = &page["rows"][0]["line"]["inconsistentWith"];
    assert_eq!(other["position"], 1);
    assert_eq!(other["sceneId"], "end");
    assert_eq!(other["excerpt"]["after"], "界".repeat(76));
    assert_eq!(other["excerpt"]["right"], true);
    assert!(!page.to_string().contains("PRIVATE"));
    request["offset"] = json!(40);
    let last = db.call("scriptPage", request.clone()).unwrap();
    assert_eq!(last["consistencyCheck"], json!({"checked":43}));
    assert_eq!(last["rows"][0]["line"]["id"], "ink-41");
    assert_eq!(last["rows"][1]["line"]["id"], "other");
    assert_eq!(
        last["rows"][1]["line"]["inconsistentWith"]["lineId"],
        "ink-1"
    );

    db.call(
        "saveScriptTranslations",
        json!({"id":"p","revision":1,"position":1,
        "sceneId":"end","locale":"pt-br","changes":[
            {"lineId":"other","source":"Ink","text":"Tinta","status":"final"}
        ]}),
    )
    .unwrap();
    assert_eq!(
        db.call("scriptPage", request.clone()).unwrap_err().code(),
        "conflict"
    );
    request["offset"] = json!(0);
    request["revision"] = json!(2);
    let fixed = db.call("scriptPage", request).unwrap();
    assert_eq!(fixed["consistencyCheck"], json!({"checked":43}));
    assert_eq!(fixed["matches"], 0);
    assert!(fixed.get("matchIndex").is_none());
}

#[test]
fn comparing_a_second_scene_rechecks_editor_access_without_restricting_readers() {
    let mut db = Store::open(":memory:").unwrap();
    db.call(
        "createPagedScript",
        json!({"project":inconsistent_project()}),
    )
    .unwrap();
    let scene = json!({"id":"p","revision":1,"sceneId":"s","position":0});
    let mut compare = scene.clone();
    compare["editorOnly"] = json!("true");
    assert_eq!(
        db.call("scriptScene", compare.clone()).unwrap_err().code(),
        "invalid"
    );
    compare["editorOnly"] = json!(true);
    let users = glossary_accounts();
    assert_eq!(
        db.workspace_call(Some(&users[2]), "scriptScene", compare.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    db.enable_project_access().unwrap();
    let mut call = |actor: usize, action: &str, payload| {
        db.managed_call(&users[actor], &users, action, payload)
    };
    call(0, "updateProjectAccess", grants(0, "editor")).unwrap();
    assert_eq!(
        call(1, "scriptScene", compare.clone()).unwrap()["scene"]["id"],
        "s"
    );
    call(0, "updateProjectAccess", grants(1, "reviewer")).unwrap();
    assert_eq!(
        call(1, "scriptScene", compare).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(call(1, "scriptScene", scene).unwrap()["scene"]["id"], "s");
}

#[test]
fn paged_inconsistent_finals_require_editor_access_and_exclude_other_checks() {
    let mut p = glossary_project();
    p["scenes"][1]["blocks"] = json!([unit("other", "Ink", "Nanquim")]);
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut request = inconsistent_page();
    request["query"] = json!("Tinta");
    for filter in [
        json!({}),
        json!({"locale":"pt-BR","termId":"ink"}),
        json!({"locale":"pt-BR","termId":"ink","termIssueOnly":true}),
        json!({"locale":"pt-BR","glossaryIssues":true}),
        json!({"locale":"pt-BR","placeholderIssues":true}),
        json!({"locale":"pt-BR","translationLimits":{"maxDialogue":2}}),
        json!({"locale":"pt-BR","translation":"draft"}),
        json!({"locale":"pt-BR","translation":"review"}),
        json!({"locale":"pt-BR","translation":"missing"}),
        json!({"locale":"pt-BR","translation":"unfinished"}),
    ] {
        let mut bad = request.clone();
        bad["lineFilter"] = filter;
        bad["lineFilter"]["inconsistentFinals"] = json!(true);
        assert_eq!(db.call("scriptPage", bad).unwrap_err().code(), "invalid");
    }
    assert_editor_issue_access(db, request);
}

#[test]
fn paged_glossary_edits_recheck_the_line_and_survive_reopen_and_compaction() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("workspace.sqlite3");
    let mut db = Store::open(&path).unwrap();
    let saved = save(&mut db, glossary_project());
    let terms = &saved["glossary"];
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(
        db.call(GLOSSARY, glossary_request(2)).unwrap(),
        json!({"revision":2,"total":3,"terms":[terms[0],terms[2]]})
    );
    let check_line = |db: &mut Store, revision: u32| {
        db.call(
            "scriptTranslationCheck",
            json!({"id":"p","revision":revision,"locale":"pt-BR","position":0,
                   "sceneId":"s","lineId":"line","text":"Tinta"}),
        )
        .unwrap()
    };
    assert_eq!(
        check_line(&mut db, 2)["issues"],
        json!([{"id":"line","kind":"block","code":"term","termId":"ink"}])
    );
    let added = term("bottle", "Bottle", "Garrafa");
    let add = edit_term(2, json!({"term":added}));
    let receipt = db.call(EDIT_TERM, add.clone()).unwrap();
    assert_eq!(
        receipt,
        json!({"id":"p","revision":3,"updatedAt":receipt["updatedAt"]})
    );
    assert!(receipt["updatedAt"].is_i64());
    drop(db);

    let mut db = Store::open(&path).unwrap();
    assert_eq!(db.call(EDIT_TERM, add.clone()).unwrap(), receipt);
    let mut different = add.clone();
    different["term"]["target"] = json!("Frasco");
    assert_eq!(
        db.call(EDIT_TERM, different).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(
        db.call(GLOSSARY, glossary_request(3)).unwrap(),
        json!({"revision":3,"total":4,"terms":[terms[0],terms[2],added]})
    );
    let mut revised = terms[0].clone();
    revised["alternatives"] = json!(["Tinta", "Tinta preta"]);
    revised["caseSensitive"] = json!(true);
    revised["notes"] = json!("For the manuscript.\nUse the short form in captions.");
    let update = edit_term(3, json!({"term":revised}));
    assert_eq!(db.call(EDIT_TERM, update).unwrap()["revision"], 4);
    assert_eq!(db.call(EDIT_TERM, add).unwrap_err().code(), "conflict");
    let check = check_line(&mut db, 4);
    assert_eq!(check["terms"], json!([revised]));
    assert_eq!(check["issues"], json!([]));
    assert_eq!(
        db.call(GLOSSARY, glossary_request(3)).unwrap_err().code(),
        "conflict"
    );
    let stale = edit_term(3, json!({"removeId":"port"}));
    assert_eq!(db.call(EDIT_TERM, stale).unwrap_err().code(), "conflict");
    let remove = edit_term(4, json!({"removeId":"port"}));
    let deleted = db.call(EDIT_TERM, remove.clone()).unwrap();
    assert_eq!(deleted["revision"], 5);
    assert_eq!(db.call(EDIT_TERM, remove).unwrap(), deleted);
    assert_eq!(
        db.call(GLOSSARY, glossary_request(5)).unwrap(),
        json!({"revision":5,"total":3,"terms":[revised,added]})
    );
    let full = db
        .call("compactScript", json!({"id":"p","revision":5}))
        .unwrap();
    assert_eq!(full["revision"], 6);
    assert_eq!(full["glossary"], json!([revised, terms[1], added]));
    assert_eq!(full["scenes"], saved["scenes"]);
    let history = db.call("history", json!({"id":"p"})).unwrap();
    assert_eq!(history.as_array().unwrap().len(), 6);
}

#[test]
fn paged_glossary_rejects_ambiguous_edits_duplicates_and_cross_locale_ids_atomically() {
    let mut db = Store::open(":memory:").unwrap();
    let p = glossary_project();
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let mut bad = term("new", "Paper", "Papel");
    bad["alternatives"] = json!([" PAPEL "]);
    let mut foreign = p["glossary"][1].clone();
    foreign["id"] = json!("new");
    let mut missing_id = glossary_request(1);
    missing_id["removeId"] = json!("ink");
    assert_eq!(
        db.call(EDIT_TERM, missing_id).unwrap_err().code(),
        "invalid"
    );
    for change in [
        json!({}),
        json!({"term":term("new","Paper","Papel"),"removeId":"ink"}),
        json!({"term":term("new"," INK ","Tinta")}),
        json!({"term":bad}),
        json!({"term":foreign}),
        json!({"term":term("french","Paper","Papel")}),
        json!({"removeId":"french"}),
        json!({"removeId":"missing"}),
        json!({"removeId":"ink","locale":"pt_BR"}),
    ] {
        let error = db
            .call(EDIT_TERM, edit_term(1, change.clone()))
            .unwrap_err();
        assert_eq!(error.code(), "invalid", "{change}");
    }
    let mut read = glossary_request(1);
    read["locale"] = json!("pt_BR");
    assert_eq!(db.call(GLOSSARY, read).unwrap_err().code(), "invalid");
    let full = db
        .call("compactScript", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(full["glossary"], p["glossary"]);
}

#[test]
fn paged_glossary_requires_current_edit_access_even_for_a_receipt_retry() {
    let users = glossary_accounts();
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut call = |actor: usize, action: &str, payload| {
        db.managed_call(&users[actor], &users, action, payload)
    };
    call(
        0,
        "createPagedScript",
        json!({"project":glossary_project()}),
    )
    .unwrap();
    call(0, "updateProjectAccess", grants(1, "editor")).unwrap();
    let remove = edit_term(1, json!({"removeId":"ink"}));
    assert_eq!(
        call(2, GLOSSARY, glossary_request(1)).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(
        call(2, EDIT_TERM, remove.clone()).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(call(1, GLOSSARY, glossary_request(1)).unwrap()["total"], 3);
    assert_eq!(call(1, EDIT_TERM, remove.clone()).unwrap()["revision"], 2);
    assert_eq!(
        call(0, EDIT_TERM, remove.clone()).unwrap_err().code(),
        "conflict"
    );
    call(0, "updateProjectAccess", grants(2, "reviewer")).unwrap();
    assert_eq!(
        call(1, GLOSSARY, glossary_request(2)).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(call(1, EDIT_TERM, remove).unwrap_err().code(), "forbidden");
    assert_eq!(call(0, GLOSSARY, glossary_request(2)).unwrap()["total"], 2);
}

#[test]
fn ordinary_saves_demote_only_inherited_approvals_on_actual_context_changes() {
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    let mut line = unit("line", "Board now.", "Entre.");
    line["meta"]["translations"]["ja"] = json!({"text":"乗る","status":"final"});
    line["meta"]["translations"]["de"] = json!({"text":"Einsteigen","status":"draft"});
    line["meta"]["status"] = json!("final");
    line["meta"]["voice"] = json!("recorded");
    p["scenes"][0]["blocks"] = json!([
        {"id":"cue","kind":"parenthetical","text":" quiet ","speaker":""},line,
        unit("other","Please.","Por favor.")
    ]);
    p["scenes"][0]["choices"] = json!([
        choice("go", "Leave", "Partir"),
        choice("wait", "Wait", "Espere")
    ]);
    let original = save(&mut store, p);
    let mut next = original.clone();
    next["scenes"][1]["blocks"] = next["scenes"][0]["blocks"].take();
    next["scenes"][0]["blocks"] = json!([]);
    next["scenes"][1]["blocks"][0]["text"] = json!("quiet");
    next["scenes"][0]["choices"][1]["once"] = json!(true);
    let mut moved = save(&mut store, next);
    assert_eq!(
        moved["scenes"][1]["blocks"][1],
        original["scenes"][0]["blocks"][1]
    );
    moved["scenes"][1]["blocks"][0]["text"] = json!("loud");
    let targets = &mut moved["scenes"][1]["blocks"][1]["meta"]["translations"];
    targets["pT-br"] = targets.as_object_mut().unwrap().remove("Pt-BR").unwrap();
    targets["ja"]["text"] = json!("乗って");
    moved["scenes"][0]["choices"][0]["target"] = json!("s");
    let saved = save(&mut store, moved);
    let meta = &saved["scenes"][1]["blocks"][1]["meta"];
    assert_eq!(meta["status"], "final");
    assert_eq!(meta["voice"], "recorded");
    assert_eq!(
        meta["translations"]["pT-br"],
        json!({"text":"Entre.","status":"review"})
    );
    assert_eq!(meta["translations"]["ja"]["status"], "final");
    assert_eq!(meta["translations"]["de"]["status"], "draft");
    assert_eq!(
        saved["scenes"][1]["blocks"][2],
        original["scenes"][0]["blocks"][2]
    );
    assert_eq!(
        saved["scenes"][0]["choices"][0]["translations"]["Pt-BR"]["status"],
        "review"
    );
    assert_eq!(
        saved["scenes"][0]["choices"][1]["translations"]["Pt-BR"]["status"],
        "final"
    );
    let history = store
        .call("lineHistory", json!({"id":"p","revision":3,"lineId":"go"}))
        .unwrap();
    assert_eq!(
        history["entries"][0]["changes"],
        json!(["translations", "rules"])
    );
    let restored = store
        .call("restore", json!({"id":"p","revision":3,"fromRevision":1}))
        .unwrap();
    assert_eq!(restored["scenes"], original["scenes"]);
}

#[test]
fn checks_are_read_only_scoped_to_active_projects_and_editor_grants() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Editor),
        ("review", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut store = Store::open(":memory:").unwrap();
    let mut p = project();
    p["scenes"][0]["blocks"] = json!([unit("a", "Ink", "Tinta")]);
    assert_eq!(
        store
            .workspace_call(
                Some(&users[3]),
                "localizationCheck",
                json!({"project":p,"locale":"pt"})
            )
            .unwrap_err()
            .code(),
        "forbidden"
    );
    store.enable_project_access().unwrap();
    let saved = store
        .managed_call(&users[1], &users, "save", json!({"project":p}))
        .unwrap();
    store.managed_call(&users[1],&users,"updateProjectAccess",json!({
        "id":"p","version":1,"owner":"writer","members":[{"username":"reader","access":"reviewer"}]
    })).unwrap();
    let check = json!({"project":saved,"locale":"pt-BR"});
    for account in &users[2..] {
        assert_eq!(
            store
                .managed_call(account, &users, "localizationCheck", check.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    assert_eq!(
        store
            .managed_call(&users[1], &users, "localizationCheck", check.clone())
            .unwrap()["checked"],
        1
    );
    assert_eq!(
        store
            .managed_call(&users[1], &users, "get", json!({"id":"p"}))
            .unwrap(),
        saved
    );
    store
        .managed_call(&users[1], &users, "archive", json!({"id":"p","revision":1}))
        .unwrap();
    assert_eq!(
        store
            .managed_call(&users[1], &users, "localizationCheck", check)
            .unwrap_err()
            .code(),
        "forbidden"
    );
}

#[test]
fn bounded_results_retry_by_unit_without_missing_omitted_suffix() {
    let mut p = project();
    p["glossary"] = json!([term("t", "Tower", "Torre")]);
    p["scenes"][0]["blocks"] = (0..5001)
        .map(|n| unit(&n.to_string(), "Tower", "Beacon"))
        .collect();
    let all = check(&p, json!({}));
    assert_eq!(all["checked"], 5001);
    assert_eq!(all["truncated"], true);
    assert_eq!(all["issues"].as_array().unwrap().len(), 5000);
    assert_eq!(all["matches"].as_array().unwrap().len(), 5000);
    let last = check(&p, json!({"units":[{"kind":"block","id":"5000"}]}));
    assert_eq!(last["checked"], 1);
    assert_eq!(last["truncated"], false);
    assert_eq!(last["issues"][0]["id"], "5000");
    assert_eq!(last["matches"][0]["termId"], "t");
}
