use plotema_core::Store;
use serde_json::{Value, json};

fn scene(id: &str) -> Value {
    json!({"id":id,"title":id,"heading":"","notes":"","synopsis":"","status":"draft","blocks":[],"choices":[]})
}

fn stage(id: &str) -> Value {
    json!({"id":id,"title":format!("Internal {id}"),"notes":"","text":format!("Stage {id}"),
        "mode":"all","requires":[],"outcome":"active"})
}

fn project() -> Value {
    let mut first = scene("first");
    first["choices"] =
        json!([{"id":"go","label":"Forward","target":"last","condition":"","effect":""}]);
    let mut p = json!({"id":"p","title":"Bridges","revision":0,"updatedAt":0,
        "characters":[{"id":"a","name":"Oak","description":"","color":"#000000"}],
        "locations":[{"id":"place","name":"Square","description":""}],
        "storylines":[{"id":"arc","title":"Story","summary":"","status":"draft","color":"#112233","beats":[]}],
        "scenes":[first,scene("last"),scene("outside")],
        "objectives":[{"id":"goal","title":"Source","notes":"Private note","characterId":"a","locationId":"place",
        "storylineId":"arc","published":false,"translations":{"pt-BR":{"text":"Title","status":"final"}},
        "stages":[stage("one"),stage("two"),stage("three")]}]});
    let stages = &mut p["objectives"][0]["stages"];
    stages[0]["trigger"] = json!({"kind":"scene","target":"first"});
    stages[0]["translations"] = json!({"de":{"text":"Start","status":"final"}});
    stages[1]["trigger"] = json!({"kind":"choice","target":"go"});
    stages[1]["requires"] = json!(["one"]);
    stages[1]["outcome"] = json!("completed");
    stages[2]["requires"] = json!(["one", "two"]);
    stages[2]["mode"] = json!("any");
    stages[2]["outcome"] = json!("failed");
    p
}

fn call(db: &mut Store, action: &str, payload: Value) -> Value {
    db.call(action, payload)
        .unwrap_or_else(|e| panic!("{action}: {e}"))
}

fn validate(p: Value, valid: bool) {
    let mut db = Store::open(":memory:").unwrap();
    let result = db.call("validate", json!({"project":p}));
    if valid {
        result.unwrap();
    } else {
        assert_eq!(result.unwrap_err().code(), "invalid");
    }
}

fn setup(base: &Value, mut local: Value, mut latest: Value) -> (Store, Value, Value) {
    let mut db = Store::open(":memory:").unwrap();
    call(&mut db, "save", json!({"project":base}));
    local["revision"] = json!(1);
    latest["revision"] = json!(1);
    call(&mut db, "save", json!({"project":latest}));
    let request = json!({"project":local,"latestRevision":2});
    let preview = call(&mut db, "mergePreview", request.clone());
    (db, request, preview)
}

fn choose(db: &mut Store, request: &Value, preview: &Value, side: &str) -> Value {
    let mut selected = request.clone();
    selected["resolutions"] = Value::Array(
        preview["conflicts"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| json!({"id":c["id"],"side":side}))
            .collect(),
    );
    let result = call(db, "mergePreview", selected.clone());
    assert!(result["problem"].is_null(), "{result}");
    let saved = call(db, "mergeApply", selected);
    assert_eq!(saved["objectives"], result["result"]["objectives"]);
    saved
}

#[test]
fn legacy_drafts_roundtrip_archive_and_restore_without_screenplay_disclosure() {
    let mut db = Store::open(":memory:").unwrap();
    let mut legacy = project();
    legacy.as_object_mut().unwrap().remove("objectives");
    let head = call(&mut db, "save", json!({"project":legacy}));
    assert!(head.get("objectives").is_none());
    let mut p = project();
    p["revision"] = json!(1);
    p["objectives"][0]["stages"][2]["text"] = json!("");
    let saved = call(&mut db, "save", json!({"project":p}));
    assert_eq!(saved["objectives"], p["objectives"]);
    assert_eq!(call(&mut db, "get", json!({"id":"p"})), saved);
    let text = call(&mut db, "export", json!({"project":p,"format":"json"}));
    let imported = call(&mut db, "import", json!({"text":text,"format":"json"}));
    assert_eq!(imported["objectives"], p["objectives"]);
    for format in ["fdx", "fountain", "csv"] {
        let output = call(&mut db, "export", json!({"project":p,"format":format}));
        for secret in ["Private note", "Internal one", "Stage one"] {
            assert!(!output.as_str().unwrap().contains(secret));
        }
    }
    call(&mut db, "archive", json!({"id":"p","revision":2}));
    let active = call(&mut db, "unarchive", json!({"id":"p","revision":3}));
    assert_eq!(active["objectives"], p["objectives"]);
    let old = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":4,"fromRevision":1}),
    );
    assert!(old.get("objectives").is_none());
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":5,"fromRevision":2}),
    );
    assert_eq!(restored["objectives"], p["objectives"]);
}

#[test]
fn references_stage_order_translation_tags_and_limits_are_validated() {
    let p = project();
    validate(p.clone(), true);
    for (field, invalid) in [
        ("id", json!("one")),
        ("title", json!(" ")),
        ("title", json!("é".repeat(513))),
        ("characterId", json!("place")),
        ("locationId", json!("arc")),
        ("storylineId", json!("a")),
        ("translations/pt-BR/status", json!("ok")),
        ("stages/0/id", json!("bad/id")),
        ("stages/1/id", json!("one")),
        ("stages/0/title", json!("\n")),
        ("stages/0/text", json!("é".repeat(32769))),
        ("stages/0/translations/de/text", json!("a".repeat(65537))),
        ("stages/1/mode", json!("none")),
        ("stages/0/outcome", json!("draft")),
        ("stages/0/trigger/kind", json!("choice")),
        ("stages/1/trigger/kind", json!("scene")),
        ("stages/1/trigger/target", json!("")),
        ("stages/1/trigger", json!({"kind":"line","target":"go"})),
        ("stages/2/requires", json!(["one", "one"])),
        ("stages/0/requires", json!(["one"])),
        ("stages/0/requires", json!(["two"])),
        ("stages/2/requires", json!(["goal"])),
        (
            "translations",
            json!({"pt":{"text":"x","status":"final"},"PT":{"text":"x","status":"review"}}),
        ),
    ] {
        let mut candidate = p.clone();
        *candidate
            .pointer_mut(&format!("/objectives/0/{field}"))
            .unwrap() = invalid;
        validate(candidate, false);
    }
    let mut other = p.clone();
    let extra =
        json!({"id":"other","title":"Other","notes":"","published":true,"stages":[stage("four")]});
    other["objectives"].as_array_mut().unwrap().push(extra);
    validate(other.clone(), true);
    other["objectives"][1]["stages"][0]["requires"] = json!(["one"]);
    validate(other.clone(), false);
    other["objectives"][1]["stages"][0] = stage("one");
    validate(other, false);
}

#[test]
fn project_wide_limits_allow_exact_boundaries() {
    let mut p = project();
    p["objectives"] = Value::Array(
        (0..1000)
            .map(|i| {
                json!({
                    "id":format!("g{i}"),"title":"Draft","notes":"","published":false,"stages":[]
                })
            })
            .collect(),
    );
    let rows = p["objectives"].as_array_mut().unwrap();
    let mut extra = rows[0].clone();
    extra["id"] = json!("extra");
    rows.push(extra);
    validate(p.clone(), false);
    p["objectives"].as_array_mut().unwrap().pop();
    p["objectives"][0]["stages"] =
        Value::Array((0..10000).map(|i| stage(&format!("s{i}"))).collect());
    p["objectives"][0]["stages"][65]["requires"] =
        json!((0..64).map(|i| format!("s{i}")).collect::<Vec<_>>());
    validate(p.clone(), true);
    p["objectives"][0]["stages"][65]["requires"]
        .as_array_mut()
        .unwrap()
        .push(json!("s64"));
    validate(p.clone(), false);
    p["objectives"][0]["stages"][65]["requires"] = json!([]);
    p["objectives"][999]["stages"] = json!([stage("extra")]);
    validate(p, false);
}

#[test]
fn save_resets_inherited_approvals_only_for_changed_public_copy() {
    let mut db = Store::open(":memory:").unwrap();
    let mut head = call(&mut db, "save", json!({"project":project()}));
    let objective = &mut head["objectives"][0];
    objective["title"] = json!("Rewrite");
    objective["translations"] = json!({"PT-br":{"text":"Title","status":"final"}});
    objective["stages"][0]["title"] = json!("Internal revision");
    let mut head = call(&mut db, "save", json!({"project":head}));
    assert_eq!(
        head["objectives"][0]["translations"]["PT-br"]["status"],
        "review"
    );
    assert_eq!(
        head["objectives"][0]["stages"][0]["translations"]["de"]["status"],
        "final"
    );
    head["objectives"][0]["stages"][0]["text"] = json!("Public revision");
    let result = call(&mut db, "save", json!({"project":head}));
    assert_eq!(
        result["objectives"][0]["stages"][0]["translations"]["de"]["status"],
        "review"
    );
    let restored = call(
        &mut db,
        "restore",
        json!({"id":"p","revision":3,"fromRevision":1}),
    );
    assert_eq!(restored["objectives"], project()["objectives"]);
}

#[test]
fn merges_independent_fields_and_marks_old_source_approvals() {
    let mut base = project();
    base["objectives"][0]["stages"][0]["translations"]["de"]["status"] = json!("review");
    let mut local = base.clone();
    let mut latest = base.clone();
    let mine = &mut local["objectives"][0];
    mine["title"] = json!("Goal rewrite");
    mine["stages"][0]["text"] = json!("New wording");
    mine["stages"][1]["outcome"] = json!("active");
    let theirs = &mut latest["objectives"][0];
    theirs["notes"] = json!("Update");
    theirs["stages"][0]["translations"] = json!({"DE":{"text":"Start","status":"final"}});
    theirs["stages"][1]["notes"] = json!("Internal");
    let (mut db, request, preview) = setup(&base, local, latest);
    assert_eq!(preview["conflicts"], json!([]));
    let notices = preview["notices"].as_array().unwrap();
    assert_eq!(notices.len(), 2, "{preview}");
    for (id, locale) in [("goal", "pt-br"), ("one", "de")] {
        let note = notices.iter().find(|n| n["lineId"] == id).unwrap();
        assert_eq!(note["objectiveId"], "goal");
        assert!(
            note["locales"][0]
                .as_str()
                .unwrap()
                .eq_ignore_ascii_case(locale)
        );
    }
    let saved = choose(&mut db, &request, &preview, "local");
    let merged = &saved["objectives"][0];
    assert_eq!(merged["title"], "Goal rewrite");
    assert_eq!(merged["notes"], "Update");
    assert_eq!(merged["stages"][0]["text"], "New wording");
    assert_eq!(merged["stages"][1]["notes"], "Internal");
    assert_eq!(merged["stages"][1]["outcome"], "active");
    assert_eq!(
        merged["stages"][0]["translations"]
            .as_object()
            .unwrap()
            .values()
            .next()
            .unwrap()["status"],
        "review"
    );
}

#[test]
fn publishing_concurrent_private_copy_needs_an_explicit_decision() {
    let base = project();
    let mut local = base.clone();
    local["objectives"][0]["published"] = json!(true);
    let mut latest = base.clone();
    latest["objectives"][0]["notes"] = json!("Planning only");
    let (_, _, preview) = setup(&base, local.clone(), latest.clone());
    assert_eq!(preview["conflicts"], json!([]));
    latest["objectives"][0]["stages"][1]["text"] = json!("Original draft");
    for side in ["local", "latest"] {
        let (mut db, request, preview) = setup(&base, local.clone(), latest.clone());
        assert_eq!(
            preview["conflicts"][0]["path"],
            json!(["objectives", "goal", "$published"])
        );
        assert!(db.call("mergeApply", request.clone()).is_err());
        let saved = choose(&mut db, &request, &preview, side);
        assert_eq!(saved["objectives"][0]["published"], side == "local");
        assert_eq!(
            saved["objectives"][0]["stages"][1]["text"],
            "Original draft"
        );
    }
}

#[test]
fn withdrawing_a_published_objective_keeps_new_words_private_across_merges() {
    let mut base = project();
    base["objectives"][0]["published"] = json!(true);
    let mut withdrawn = base.clone();
    let mut edited = base.clone();
    withdrawn["objectives"][0]["published"] = json!(false);
    withdrawn["objectives"][0]["title"] = json!("PRIVATE title");
    withdrawn["objectives"][0]["stages"][0]["text"] = json!("PRIVATE text");
    withdrawn["objectives"][0]["stages"]
        .as_array_mut()
        .unwrap()
        .push(stage("private"));
    edited["objectives"][0]["stages"][1]["notes"] = json!("Keep");
    for (local, latest) in [(withdrawn.clone(), edited.clone()), (edited, withdrawn)] {
        let (mut db, request, preview) = setup(&base, local, latest);
        assert_eq!(preview["conflicts"], json!([]));
        let saved = choose(&mut db, &request, &preview, "latest");
        let objective = &saved["objectives"][0];
        assert_eq!(objective["published"], false);
        assert_eq!(objective["title"], "PRIVATE title");
        assert_eq!(objective["stages"][0]["text"], "PRIVATE text");
        assert_eq!(objective["stages"][1]["notes"], "Keep");
        assert_eq!(objective["stages"][3]["id"], "private");
    }
}

#[test]
fn publishing_a_destination_does_not_silently_expose_a_concurrent_private_transfer() {
    let mut base = project();
    base["objectives"][0]["stages"] = json!([stage("private")]);
    base["objectives"].as_array_mut().unwrap().push(json!({
        "id":"other","title":"Other","notes":"","published":false,"stages":[]
    }));
    let mut moved = base.clone();
    let mut published = base.clone();
    moved["objectives"][1]["stages"] = moved["objectives"][0]["stages"].take();
    moved["objectives"][0]["stages"] = json!([]);
    published["objectives"][1]["published"] = json!(true);
    for (local, latest, keep_private) in [
        (moved.clone(), published.clone(), "local"),
        (published, moved, "latest"),
    ] {
        let (mut db, request, preview) = setup(&base, local, latest);
        assert_eq!(
            preview["conflicts"][0]["path"],
            json!(["objectives", "other", "$published"])
        );
        assert!(db.call("mergeApply", request.clone()).is_err());
        let saved = choose(&mut db, &request, &preview, keep_private);
        assert_eq!(saved["objectives"][1]["published"], false);
        assert_eq!(
            saved["objectives"][1]["stages"],
            base["objectives"][0]["stages"]
        );
    }
}

#[test]
fn moved_stage_with_private_changes_does_not_silently_become_public() {
    let mut base = project();
    base["objectives"][0]["stages"] = json!([stage("first-stage")]);
    base["objectives"].as_array_mut().unwrap().push(json!({
        "id":"other","title":"Other","notes":"","published":true,"stages":[]
    }));
    let mut local = base.clone();
    let mut latest = base.clone();
    local["objectives"][1]["stages"] = local["objectives"][0]["stages"].take();
    local["objectives"][0]["stages"] = json!([]);
    latest["objectives"][0]["stages"][0]["text"] = json!("Private draft");
    for (side, index) in [("local", 1), ("latest", 0)] {
        let (mut db, request, preview) = setup(&base, local.clone(), latest.clone());
        assert_eq!(
            preview["conflicts"][0]["path"],
            json!(["objectives", "goal", "stages", "first-stage", "$objective"])
        );
        let saved = choose(&mut db, &request, &preview, side);
        assert_eq!(
            saved["objectives"][index]["stages"][0]["text"],
            "Private draft"
        );
        assert_eq!(saved["objectives"][1 - index]["stages"], json!([]));
    }
}

#[test]
fn triggers_and_requirement_mode_are_atomic_but_wording_is_editable() {
    let mut base = project();
    base["scenes"][1]["choices"] =
        json!([{"id":"first","label":"Visit","condition":"","effect":"","target":"first"}]);
    let mut local = base.clone();
    let mut latest = base.clone();
    let mine = &mut local["objectives"][0]["stages"];
    mine[0]["trigger"]["target"] = json!("last");
    mine[1]["text"] = json!("Local");
    mine[2]["mode"] = json!("all");
    let theirs = &mut latest["objectives"][0]["stages"];
    theirs[0]["trigger"]["kind"] = json!("choice");
    theirs[1]["text"] = json!("Latest");
    theirs[2]["requires"] = json!(["one"]);
    let (mut db, mut request, preview) = setup(&base, local, latest);
    let conflicts = preview["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 3, "{preview}");
    let mut resolutions = Vec::new();
    for (id, field, side) in [
        ("one", "trigger", "latest"),
        ("two", "text", "custom"),
        ("three", "$requires", "local"),
    ] {
        let c = conflicts
            .iter()
            .find(|c| c["path"] == json!(["objectives", "goal", "stages", id, field]))
            .unwrap();
        let mut decision = json!({"id":c["id"],"side":side});
        if side == "custom" {
            assert_eq!(c["editable"], true);
            decision["text"] = json!("Decision");
        }
        resolutions.push(decision);
    }
    request["resolutions"] = json!(resolutions);
    let saved = call(&mut db, "mergeApply", request);
    let stages = &saved["objectives"][0]["stages"];
    assert_eq!(
        stages[0]["trigger"],
        json!({"kind":"choice","target":"first"})
    );
    assert_eq!(stages[1]["text"], "Decision");
    assert_eq!(stages[2]["mode"], "all");
    assert_eq!(stages[2]["requires"], json!(["one", "two"]));
}

#[test]
fn deleting_a_trigger_or_link_preserves_independent_edits_and_new_drafts() {
    let base = project();
    let mut local = base.clone();
    local["scenes"][0]["choices"] = json!([]);
    local["scenes"].as_array_mut().unwrap().pop();
    local["characters"] = json!([]);
    local["locations"] = json!([]);
    local["storylines"] = json!([]);
    let mine = &mut local["objectives"][0];
    for key in ["characterId", "locationId", "storylineId"] {
        mine.as_object_mut().unwrap().remove(key);
    }
    mine["stages"][1].as_object_mut().unwrap().remove("trigger");
    let mut latest = base.clone();
    let theirs = &mut latest["objectives"][0];
    theirs["title"] = json!("Renamed");
    theirs["stages"][1]["text"] = json!("Updated");
    let mut new = stage("added");
    new["trigger"] = json!({"kind":"scene","target":"outside"});
    theirs["stages"].as_array_mut().unwrap().push(new);
    for side in ["latest", "local"] {
        let (mut db, request, preview) = setup(&base, local.clone(), latest.clone());
        let conflicts = preview["conflicts"].as_array().unwrap();
        assert_eq!(conflicts.len(), 5, "{preview}");
        assert!(
            conflicts
                .iter()
                .all(|c| c["path"].as_array().unwrap().last().unwrap() == "$references")
        );
        let saved = choose(&mut db, &request, &preview, side);
        let objective = &saved["objectives"][0];
        assert_eq!(objective["title"], "Renamed");
        for key in ["characterId", "locationId", "storylineId"] {
            assert_eq!(objective.get(key).is_some(), side == "latest");
        }
        let stages = &objective["stages"];
        assert_eq!(stages[1]["text"], "Updated");
        assert_eq!(stages[3]["id"], "added");
        for i in [1, 3] {
            assert_eq!(stages[i].get("trigger").is_some(), side == "latest");
        }
    }
}

#[test]
fn deletion_keeps_parent_and_prerequisite_edits_consistent() {
    let base = project();
    let mut local = base.clone();
    local["objectives"][0]["stages"]
        .as_array_mut()
        .unwrap()
        .remove(1);
    local["objectives"][0]["stages"][1]["requires"] = json!(["one"]);
    let mut latest = base.clone();
    latest["objectives"][0]["stages"][2]["notes"] = json!("Keep these notes");
    for side in ["local", "latest"] {
        let (mut db, request, preview) = setup(&base, local.clone(), latest.clone());
        assert_eq!(
            preview["conflicts"][0]["path"],
            json!(["objectives", "goal", "stages", "two", "$references"])
        );
        let saved = choose(&mut db, &request, &preview, side);
        let stages = saved["objectives"][0]["stages"].as_array().unwrap();
        assert_eq!(stages.last().unwrap()["notes"], "Keep these notes");
        assert_eq!(stages.len(), if side == "latest" { 3 } else { 2 });
        assert_eq!(
            stages.last().unwrap()["requires"].as_array().unwrap().len(),
            stages.len() - 1
        );
    }
    local["objectives"] = json!([]);
    for side in ["local", "latest"] {
        let (mut db, request, preview) = setup(&base, local.clone(), latest.clone());
        assert_eq!(preview["conflicts"].as_array().unwrap().len(), 1);
        let saved = choose(&mut db, &request, &preview, side);
        if side == "latest" {
            assert_eq!(saved["objectives"], latest["objectives"]);
        } else {
            assert!(saved["objectives"].as_array().is_none_or(Vec::is_empty));
        }
    }
}

#[test]
fn independently_valid_edits_cannot_commit_forward_requirements() {
    let mut base = project();
    base["objectives"][0]["stages"][1]["requires"] = json!([]);
    let mut local = base.clone();
    local["objectives"][0]["stages"]
        .as_array_mut()
        .unwrap()
        .swap(0, 1);
    let mut latest = base.clone();
    latest["objectives"][0]["stages"][1]["requires"] = json!(["one"]);
    let (mut db, request, preview) = setup(&base, local, latest);
    assert!(preview["problem"].is_string());
    assert!(preview["result"].is_null());
    assert!(db.call("mergeApply", request).is_err());
    assert_eq!(call(&mut db, "get", json!({"id":"p"}))["revision"], 2);
}
