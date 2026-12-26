use plotema_core::Store;
use serde_json::{Value, json};

fn project() -> Value {
    json!({
        "id":"film", "title":"Night service", "revision":0, "updatedAt":0,
        "characters":[
            {"id":"a","name":"Lee","description":"","color":"#999999"},
            {"id":"b","name":"Kit","description":"","color":"#aaaaaa"}
        ],
        "scenes":[{
            "id":"s","title":"Platform","status":"draft","heading":"","synopsis":"","notes":"",
            "blocks":[
                {"id":"cue","kind":"parenthetical","speaker":"","text":"  quietly "},
                {"id":"reply","kind":"dialogue","speaker":"a","text":"Stay.",
                    "meta":{"direction":"Pause","listener":"b","status":"draft","voice":"pending",
                        "translations":{
                            "pt-br":{"text":"Fique.","status":"draft"},
                            "fr":{"text":"Reste.","status":"review"}
                        }}},
                {"id":"next","kind":"dialogue","speaker":"b","text":"Why?"}
            ],"choices":[]
        }]
    })
}

fn reply(project: &mut Value) -> &mut Value {
    &mut project["scenes"][0]["blocks"][1]
}

fn approve(project: &mut Value) {
    let meta = &mut reply(project)["meta"];
    meta["status"] = json!("final");
    meta["voice"] = json!("recorded");
    meta["translations"]["pt-br"]["status"] = json!("final");
}

fn workspace(base: Value, mut local: Value, mut latest: Value) -> (Store, Value) {
    let mut store = Store::open(":memory:").unwrap();
    let base = store.call("save", json!({"project":base})).unwrap();
    for draft in [&mut local, &mut latest] {
        draft["revision"] = base["revision"].clone();
        draft["updatedAt"] = base["updatedAt"].clone();
    }
    let saved = store.call("save", json!({"project":latest})).unwrap();
    (
        store,
        json!({"project":local,"latestRevision":saved["revision"]}),
    )
}

fn preview_and_apply(base: Value, local: Value, latest: Value) -> (Value, Value) {
    let (mut store, payload) = workspace(base, local, latest);
    let preview = store.call("mergePreview", payload.clone()).unwrap();
    assert_eq!(preview["conflicts"], json!([]));
    assert!(preview["problem"].is_null(), "{preview}");
    let result = store.call("mergeApply", payload).unwrap();
    assert_eq!(result["scenes"], preview["result"]["scenes"]);
    (result, preview["notices"].clone())
}

#[test]
fn language_tracks_are_reviewed_independently_on_save_and_after_a_stale_merge() {
    let mut base = project();
    approve(&mut base);
    let meta = &mut reply(&mut base)["meta"];
    meta["translations"]["fr"]["status"] = json!("final");
    meta["voiceTracks"] = json!({"fr":{"voice":"recorded"},"pt-br":{"voice":"recorded"}});
    let changed = |meta: &Value, context: &str| {
        assert_eq!(meta["voice"], "recorded");
        assert_eq!(meta["voiceTracks"]["pt-br"]["voice"], "pickup", "{context}");
        assert_eq!(meta["voiceTracks"]["fr"]["voice"], "recorded");
    };
    for paged in [false, true] {
        let mut store = Store::open(":memory:").unwrap();
        let first = store
            .call(
                if paged { "createPagedScript" } else { "save" },
                json!({"project":base}),
            )
            .unwrap();
        let saved = if paged {
            store.call("saveScriptTranslations",json!({
                "id":"film","revision":1,"position":0,"sceneId":"s","locale":"pt-BR",
                "changes":[{"lineId":"reply","source":"Stay.","text":"Fique aqui.","status":"final"}]
            })).unwrap()["scene"].clone()
        } else {
            let mut draft = first;
            reply(&mut draft)["meta"]["translations"]["pt-br"]["text"] = json!("Fique aqui.");
            store.call("save", json!({"project":draft})).unwrap()["scenes"][0].clone()
        };
        changed(
            &saved["blocks"][1]["meta"],
            if paged { "paged" } else { "full" },
        );
    }
    let mut local = base.clone();
    reply(&mut local)["meta"]["translations"]["pt-br"]["text"] = json!("Fique aqui.");
    let mut latest = base.clone();
    latest["title"] = json!("Overnight");
    let (mut merged, notices) = preview_and_apply(base.clone(), local, latest);
    changed(&reply(&mut merged)["meta"], "merge");
    assert_eq!(notices[0]["pickup"], true);

    let mut store = Store::open(":memory:").unwrap();
    let mut current = store.call("save", json!({"project":base})).unwrap();
    current["scenes"][0]["blocks"][0]["text"] = json!("Shout");
    let mut after = store.call("save", json!({"project":current})).unwrap();
    for tag in ["pt-br", "fr"] {
        assert_eq!(
            reply(&mut after)["meta"]["voiceTracks"][tag]["voice"],
            "pickup"
        );
    }
}

#[test]
fn custom_wording_requires_review_even_when_both_rewrites_were_approved() {
    let base = project();
    let mut local = base.clone();
    reply(&mut local)["text"] = json!("Wait.");
    approve(&mut local);
    let mut latest = local.clone();
    reply(&mut latest)["text"] = json!("Stay here.");
    let (mut store, mut payload) = workspace(base, local, latest);
    let preview = store.call("mergePreview", payload.clone()).unwrap();
    let conflicts = preview["conflicts"].as_array().unwrap();
    assert_eq!(conflicts.len(), 1);
    assert_eq!(conflicts[0]["editable"], true);
    payload["resolutions"] = json!([{
        "id":conflicts[0]["id"],"side":"custom","text":"Wait here."
    }]);
    let preview = store.call("mergePreview", payload.clone()).unwrap();
    assert_eq!(
        preview["notices"],
        json!([{
            "lineId":"reply","status":true,"pickup":true,"locales":["pt-br"]
        }])
    );
    let mut result = store.call("mergeApply", payload).unwrap();
    assert_eq!(result["scenes"], preview["result"]["scenes"]);
    assert_eq!(reply(&mut result)["text"], "Wait here.");
    assert_eq!(reply(&mut result)["meta"]["voice"], "pickup");
}

#[test]
fn approvals_on_old_material_do_not_follow_the_other_writers_edits() {
    let base = project();
    let mut approved = base.clone();
    approve(&mut approved);
    for edit in ["text", "speaker", "listener", "direction", "cue", "kind"] {
        let mut rewrite = base.clone();
        match edit {
            "text" => reply(&mut rewrite)["text"] = json!("Wait."),
            "speaker" => reply(&mut rewrite)["speaker"] = json!("b"),
            "listener" => reply(&mut rewrite)["meta"]["listener"] = json!("a"),
            "direction" => reply(&mut rewrite)["meta"]["direction"] = json!("Interrupt"),
            "cue" => rewrite["scenes"][0]["blocks"][0]["text"] = json!("shouting"),
            _ => reply(&mut rewrite)["kind"] = json!("action"),
        }
        for (local, latest) in [(&approved, &rewrite), (&rewrite, &approved)] {
            let (mut result, notices) =
                preview_and_apply(base.clone(), local.clone(), latest.clone());
            assert_eq!(
                notices,
                json!([{
                    "lineId":"reply","status":true,"pickup":true,"locales":["pt-br"]
                }]),
                "{edit}"
            );
            let meta = &reply(&mut result)["meta"];
            assert_eq!(meta["status"], "review");
            assert_eq!(meta["voice"], "pickup");
            assert_eq!(
                meta["translations"]["pt-br"],
                json!({"text":"Fique.","status":"review"})
            );
            assert_eq!(meta["translations"]["fr"]["status"], "review");
        }
    }
}

#[test]
fn approvals_of_exact_new_material_survive_unrelated_edits_and_locale_case_changes() {
    let base = project();
    let mut approved = base.clone();
    reply(&mut approved)["text"] = json!("Wait.");
    approve(&mut approved);
    let targets = reply(&mut approved)["meta"]["translations"]
        .as_object_mut()
        .unwrap();
    targets.remove("pt-br");
    targets.insert("pt-BR".into(), json!({"text":"Espere.","status":"final"}));
    let mut other = base.clone();
    other["scenes"][0]["blocks"][0]["text"] = json!("quietly");
    other["characters"][0]["name"] = json!("Lee Hall");
    reply(&mut other)["meta"]["assignee"] = json!("Lee");
    for (local, latest) in [(&approved, &other), (&other, &approved)] {
        let (mut result, notices) = preview_and_apply(base.clone(), local.clone(), latest.clone());
        assert_eq!(notices, json!([]));
        let line = reply(&mut result);
        assert_eq!(line["text"], "Wait.");
        let meta = &line["meta"];
        assert_eq!(meta["voice"], "recorded");
        assert_eq!(meta["status"], "final");
        assert_eq!(meta["assignee"], "Lee");
        assert_eq!(
            meta["translations"]["pt-br"],
            json!({"text":"Espere.","status":"final"})
        );
    }
}

#[test]
fn a_translation_approval_does_not_transfer_to_different_words_in_the_same_locale() {
    let base = project();
    let mut approved = base.clone();
    approve(&mut approved);
    let mut rewrite = base.clone();
    reply(&mut rewrite)["meta"]["translations"]["pt-br"]["text"] = json!("Pode ficar.");
    for (local, latest) in [(&approved, &rewrite), (&rewrite, &approved)] {
        let (mut result, notices) = preview_and_apply(base.clone(), local.clone(), latest.clone());
        assert_eq!(
            notices,
            json!([{
                "lineId":"reply","status":false,"pickup":false,"locales":["pt-br"]
            }])
        );
        let meta = &reply(&mut result)["meta"];
        assert_eq!(meta["status"], "final");
        assert_eq!(meta["voice"], "recorded");
        assert_eq!(
            meta["translations"]["pt-br"],
            json!({"text":"Pode ficar.","status":"review"})
        );
    }
}

#[test]
fn inherited_scene_approval_is_reopened_only_for_the_changed_line() {
    let mut base = project();
    approve(&mut base);
    base["scenes"][0]["status"] = json!("final");
    reply(&mut base)["meta"]
        .as_object_mut()
        .unwrap()
        .remove("status");
    let mut local = base.clone();
    reply(&mut local)["text"] = json!("Wait.");
    // This translation was explicitly supplied for the new wording. The old
    // Portuguese approval was merely carried over from the original draft.
    reply(&mut local)["meta"]["translations"]["fr"] = json!({"text":"Attends.","status":"final"});
    let mut latest = base.clone();
    latest["title"] = json!("Late train");
    let (mut result, notices) = preview_and_apply(base, local, latest);
    assert_eq!(
        notices,
        json!([{
            "lineId":"reply","status":true,"pickup":true,"locales":["pt-br"]
        }])
    );
    assert_eq!(result["scenes"][0]["status"], "final");
    assert!(result["scenes"][0]["blocks"][2].get("meta").is_none());
    let meta = &reply(&mut result)["meta"];
    assert_eq!(meta["status"], "review");
    assert_eq!(meta["voice"], "pickup");
    assert_eq!(meta["translations"]["fr"]["status"], "final");
}

#[test]
fn scene_wide_signoff_cannot_approve_a_concurrent_rewrite() {
    let base = project();
    let mut approved = base.clone();
    approved["scenes"][0]["status"] = json!("final");
    let mut rewritten = base.clone();
    rewritten["scenes"][0]["blocks"][2]["text"] = json!("Who said that?");
    let (result, notices) = preview_and_apply(base, approved, rewritten);
    assert_eq!(
        notices,
        json!([{"lineId":"next","status":true,"pickup":false,"locales":[]}])
    );
    let scene = &result["scenes"][0];
    assert_eq!(scene["status"], "final");
    assert_eq!(scene["blocks"][1]["meta"]["status"], "draft");
    assert_eq!(scene["blocks"][2]["meta"], json!({"status":"review"}));
}

#[test]
fn scene_split_keeps_ids_and_rechecks_the_parenthetical_at_the_new_boundary() {
    let base = project();
    let mut latest = base.clone();
    approve(&mut latest);
    for keep_cue in [false, true] {
        let mut local = base.clone();
        let mut scene = local["scenes"][0].clone();
        scene["id"] = json!("tail");
        let blocks = local["scenes"][0]["blocks"].as_array_mut().unwrap();
        scene["blocks"] = json!(blocks.split_off(usize::from(!keep_cue)));
        blocks.insert(
            0,
            json!({"id":"act","kind":"action","speaker":"","text":"A bell rings."}),
        );
        local["scenes"].as_array_mut().unwrap().push(scene);
        let (result, notices) = preview_and_apply(base.clone(), local, latest.clone());
        let moved = &result["scenes"][1]["blocks"][usize::from(keep_cue)];
        assert_eq!(moved["id"], "reply");
        if keep_cue {
            assert_eq!(notices, json!([]));
            assert_eq!(moved["meta"]["voice"], "recorded");
        } else {
            assert_eq!(
                notices,
                json!([{
                    "lineId":"reply","status":true,"pickup":true,"locales":["pt-br"]
                }])
            );
            assert_eq!(moved["meta"]["voice"], "pickup");
        }
    }
}
