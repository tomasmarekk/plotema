use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn project(text: &str) -> Value {
    json!({"id":"p","revision":0,"updatedAt":0,"title":"Harbor","characters":[
        {"id":"pilot","name":"Oak","description":"An expert navigator.","color":"#3f4e5a"}
    ],"scenes":[
        {"id":"dock","title":"The dock","heading":"","synopsis":"","notes":"Oak","status":"final",
        "blocks":[{"id":"cue","kind":"parenthetical","text":"quietly","speaker":""},
            {"id":"reply","kind":"dialogue","text":text,"speaker":"pilot","meta":{"voice":"recorded",
              "translations":{"pt-BR":{"text":"Oak","status":"final"}}}}],
        "choices":[{"id":"go","label":"Oak","condition":"","effect":"","target":"end"}]},
        {"id":"end","title":"Destination","heading":"","synopsis":"","notes":"","status":"draft",
        "blocks":[{"id":"after","kind":"action","speaker":"","text":"Oak"}],"choices":[]}
    ]})
}

fn setup(text: &str) -> (Store, Value) {
    let mut store = Store::open(":memory:").unwrap();
    let saved = store
        .call("save", json!({"project":project(text)}))
        .unwrap();
    (store, saved)
}

fn request(query: Value) -> Value {
    json!({"id":"p","revision":1,"query":query})
}
fn search(db: &mut Store, query: Value) -> Value {
    db.call("projectSearch", request(query)).unwrap()
}
fn selection(all: bool, ordinals: &[usize]) -> Value {
    json!({"all":all,"ordinals":ordinals})
}
fn replacement(query: Value, all: bool, ordinals: &[usize]) -> Value {
    let mut r = request(query);
    r["selection"] = selection(all, ordinals);
    r
}

#[test]
fn selected_replacements_move_surviving_utf16_runs_and_only_inherit_shared_styles() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("😀 Oak Oak Oak.");
    p["scenes"][0]["blocks"][1]["emphasis"] = json!([
        {"start":3,"end":6,"bold":true},
        {"start":7,"end":10,"italic":true},
        {"start":11,"end":12,"underline":true},
        {"start":12,"end":14,"italic":true},
        {"start":14,"end":15,"bold":true}
    ]);
    let original = db.call("save", json!({"project":p})).unwrap();
    let query = json!({"text":"Oak","areas":["script"],"replacement":"🤍ch"});
    let proposal = db
        .call("projectReplace", replacement(query, false, &[0, 2]))
        .unwrap();
    let line = &proposal["project"]["scenes"][0]["blocks"][1];
    assert_eq!(line["text"], "😀 🤍ch Oak 🤍ch.");
    assert_eq!(
        line["emphasis"],
        json!([
            {"start":3,"end":7,"bold":true},
            {"start":8,"end":11,"italic":true},
            {"start":16,"end":17,"bold":true}
        ])
    );
    assert_eq!(line["meta"]["voice"], "pickup");
    let query = json!({"text":"Oak","areas":["script"],"replacement":""});
    let proposal = db
        .call("projectReplace", replacement(query, false, &[0, 2]))
        .unwrap();
    let line = &proposal["project"]["scenes"][0]["blocks"][1];
    assert_eq!(line["text"], "😀  Oak .");
    assert_eq!(
        line["emphasis"],
        json!([
            {"start":4,"end":7,"italic":true},
            {"start":8,"end":9,"bold":true}
        ])
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
}

#[test]
fn literals_keep_exact_unicode_and_full_utf16_offsets() {
    let (mut db, _) = setup("🎞️ Écho e\u{301}cho ÉCHO");
    let mut query = json!({"text":"écho","areas":["script"]});
    let result = search(&mut db, query.clone());
    assert_eq!(result["total"], 2);
    let hits = &result["hits"];
    assert_eq!(hits[0]["match"], "Écho");
    assert_eq!(hits[0]["start"], 4);
    assert_eq!(hits[0]["end"], 8);
    assert_eq!(hits[0]["before"], "🎞️ ");
    assert_eq!(hits[1]["match"], "ÉCHO");
    assert_eq!(hits[1]["start"], 15);
    assert_eq!(hits[1]["end"], 19);
    assert_eq!(hits[1]["after"], "");
    query["sensitive"] = json!(true);
    assert_eq!(search(&mut db, query.clone())["total"], 0);
    query["text"] = json!("e\u{301}cho");
    assert_eq!(search(&mut db, query)["total"], 1);
}

#[test]
fn unicode_word_boundaries_respect_joined_words_and_overlapping_phrases() {
    let (mut db, _) = setup("I can't. CAN, can-do; can2 canapé. xa a a. 👩‍💻");
    let query = json!({"text":"can","words":true,"areas":["script"]});
    assert_eq!(search(&mut db, query)["total"], 2);
    let phrase = search(
        &mut db,
        json!({"text":"a a","words":true,"areas":["script"]}),
    );
    assert_eq!(phrase["total"], 1);
    assert!(
        phrase["hits"][0]["before"]
            .as_str()
            .unwrap()
            .ends_with("xa ")
    );
    assert_eq!(
        search(&mut db, json!({"text":"👩","words":true}))["total"],
        0
    );
    assert_eq!(
        search(&mut db, json!({"text":"👩‍💻","words":true}))["total"],
        1
    );
}

#[test]
fn queries_count_other_areas_and_intersect_scenes_speakers_kinds_and_locales() {
    let (mut db, _) = setup("Oak OAK");
    let mut q = json!({"text":"oak","areas":["script"],"sceneIds":[],"kinds":[]});
    let result = search(&mut db, q.clone());
    assert_eq!(result["total"], 3);
    assert_eq!(result["areas"]["script"], 3);
    for area in [
        "scenes",
        "characters",
        "translations",
        "production",
        "choices",
    ] {
        assert_eq!(result["areas"][area], 1, "{area}");
    }
    let first = &result["hits"][0];
    assert_eq!(first["id"], "reply");
    assert_eq!(first["sceneId"], "dock");
    assert_eq!(first["title"], "The dock");
    assert_eq!(first["blockKind"], "dialogue");
    assert_eq!(first["detail"], "Oak");
    assert_eq!(first["editable"], true);
    q["speakerId"] = json!("pilot");
    q["kinds"] = json!(["dialogue"]);
    assert_eq!(search(&mut db, q.clone())["total"], 2);
    q["sceneIds"] = json!(["end"]);
    assert_eq!(search(&mut db, q.clone())["total"], 0);
    q["sceneIds"] = json!(["dock"]);
    q["areas"] = json!([]);
    q["locale"] = json!("pt-br");
    let only = search(&mut db, q.clone());
    assert_eq!(only["total"], 1);
    assert_eq!(only["hits"][0]["locale"], "pt-BR");
    q["locale"] = json!("");
    q["replacement"] = json!("");
    let writable = search(&mut db, q);
    assert_eq!(writable["total"], 3);
    assert!(writable["areas"].get("production").is_none());
}

#[test]
fn pages_and_filtered_preview_keep_ordinals_and_apply_to_the_same_occurrences() {
    let (mut db, original) = setup("Oak Oak Oak Oak");
    let q = json!({"text":"oak","areas":["script"],"replacement":"oak!"});
    let mut page = request(q.clone());
    page["offset"] = json!(2);
    page["limit"] = json!(2);
    let window = db.call("projectSearch", page.clone()).unwrap();
    assert_eq!(window["total"], 5);
    assert_eq!(window["hits"][0]["ordinal"], 2);
    assert_eq!(window["hits"][1]["ordinal"], 3);
    page["selection"] = selection(false, &[4, 0, 3]);
    let selected = db.call("projectSearch", page).unwrap();
    assert_eq!(selected["total"], 3);
    assert_eq!(selected["areas"], json!({"script":3}));
    assert_eq!(selected["hits"][0]["ordinal"], 4);
    assert_eq!(selected["hits"][0]["id"], "after");
    let include = db
        .call("projectReplace", replacement(q.clone(), false, &[4, 0, 3]))
        .unwrap();
    let exclude = db
        .call("projectReplace", replacement(q, true, &[2, 1]))
        .unwrap();
    assert_eq!(include, exclude);
    assert_eq!(include["changed"], 3);
    assert_eq!(include["fields"], 2);
    let draft = &include["project"];
    assert_eq!(draft["revision"], 1);
    assert_eq!(draft["scenes"][0]["blocks"][1]["text"], "oak! Oak Oak oak!");
    assert_eq!(draft["scenes"][1]["blocks"][0]["text"], "oak!");
    let meta = &draft["scenes"][0]["blocks"][1]["meta"];
    assert_eq!(meta["status"], "review");
    assert_eq!(meta["voice"], "pickup");
    assert_eq!(meta["translations"]["pt-BR"]["status"], "review");
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
    assert_eq!(
        db.call("history", json!({"id":"p"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let saved = db.call("save", json!({"project":draft})).unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(saved["scenes"], draft["scenes"]);
}

#[test]
fn regex_replacements_are_literal_and_deleting_a_cue_invalidates_the_next_recording() {
    let (mut db, original) = setup("Gate 12 and Gate 8");
    let q = json!({"text":r"Gate (\d+)","regex":true,"replacement":r"$1\x"});
    let result = db
        .call("projectReplace", replacement(q, true, &[]))
        .unwrap();
    assert_eq!(result["changed"], 2);
    assert_eq!(result["fields"], 1);
    assert_eq!(
        result["project"]["scenes"][0]["blocks"][1]["text"],
        r"$1\x and $1\x"
    );
    let same = json!({"text":"quietly","replacement":"quietly"});
    let unchanged = db
        .call("projectReplace", replacement(same, true, &[]))
        .unwrap();
    assert_eq!(
        unchanged,
        json!({"project":original,"changed":0,"fields":0})
    );
    let clear = json!({"text":"quietly","replacement":"","kinds":["parenthetical"]});
    let cleared = db
        .call("projectReplace", replacement(clear, true, &[]))
        .unwrap();
    let lines = &cleared["project"]["scenes"][0]["blocks"];
    assert_eq!(lines[0]["text"], "");
    assert_eq!(lines[1]["meta"]["voice"], "pickup");
    assert_eq!(lines[1]["text"], "Gate 12 and Gate 8");
}

#[test]
fn draft_uses_authenticated_head_while_stale_invalid_and_archived_requests_fail() {
    let (mut db, mut draft) = setup("Stored");
    draft["scenes"][0]["blocks"][1]["text"] = json!("Unsent");
    let mut request = replacement(json!({"text":"Unsent","replacement":"New"}), true, &[]);
    request["project"] = draft.clone();
    assert_eq!(
        db.call("projectSearch", request.clone()).unwrap()["total"],
        1
    );
    let changed = db.call("projectReplace", request.clone()).unwrap();
    assert_eq!(changed["project"]["scenes"][0]["blocks"][1]["text"], "New");
    for pointer in ["/project/id", "/project/revision", "/project/scenes/0/id"] {
        let mut bad = request.clone();
        *bad.pointer_mut(pointer).unwrap() = if pointer.ends_with("revision") {
            json!(2)
        } else {
            json!("end")
        };
        assert_eq!(
            db.call("projectReplace", bad).unwrap_err().code(),
            "invalid"
        );
    }
    db.call("save", json!({"project":draft})).unwrap();
    for action in ["projectSearch", "projectReplace"] {
        assert_eq!(
            db.call(action, request.clone()).unwrap_err().code(),
            "conflict"
        );
    }
    request.as_object_mut().unwrap().remove("project");
    assert_eq!(
        db.call("projectSearch", request.clone())
            .unwrap_err()
            .code(),
        "conflict"
    );
    db.call("archive", json!({"id":"p","revision":2})).unwrap();
    request["revision"] = json!(3);
    assert_eq!(
        db.call("projectReplace", request).unwrap_err().code(),
        "not_found"
    );
}

#[test]
fn malformed_patterns_oversized_queries_and_invalid_selections_cannot_apply() {
    let (mut db, original) = setup("Find me");
    for pattern in [
        "[",
        "(?=x)",
        "^",
        "a*",
        "a?",
        "(?:go|)",
        r"\b",
        "^$",
        "a{99999999}",
    ] {
        assert_eq!(
            search(&mut db, json!({"text":pattern,"regex":true})),
            json!({"error":"pattern"}),
            "{pattern}"
        );
    }
    for (q, error) in [
        (json!({"text":""}), "empty"),
        (json!({"text":"é".repeat(513)}), "limit"),
        (json!({"text":"x","replacement":"z".repeat(8193)}), "limit"),
        (json!({"text":"x","areas":["archive"]}), "invalid"),
        (json!({"text":"x","kinds":["script"]}), "invalid"),
        (json!({"text":"x","locale":"fr_FR"}), "invalid"),
    ] {
        assert_eq!(search(&mut db, q), json!({"error":error}));
    }
    let q = json!({"text":"Find","replacement":"X"});
    for (all, picks) in [
        (true, vec![0]),
        (false, vec![]),
        (false, vec![1]),
        (true, vec![0, 0]),
        (false, vec![100000]),
    ] {
        assert_eq!(
            db.call("projectReplace", replacement(q.clone(), all, &picks))
                .unwrap(),
            json!({"error":"selection"})
        );
    }
    let too_many = replacement(q.clone(), false, &(0..10001).collect::<Vec<_>>());
    assert_eq!(
        db.call("projectReplace", too_many).unwrap(),
        json!({"error":"limit"})
    );
    assert_eq!(
        db.call("projectReplace", request(q.clone())).unwrap(),
        json!({"error":"selection"})
    );
    for limit in [0, 101] {
        let mut r = request(q.clone());
        r["limit"] = json!(limit);
        assert_eq!(
            db.call("projectSearch", r).unwrap(),
            json!({"error":"limit"})
        );
    }
    let mut invalid = request(q);
    invalid["projectId"] = json!("another");
    assert_eq!(
        db.call("projectSearch", invalid).unwrap_err().code(),
        "invalid"
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
}

#[test]
fn wide_excerpts_and_late_offsets_do_not_shorten_the_actual_replacement() {
    let original = format!(
        "{}{}{}",
        "🪶".repeat(120),
        "界".repeat(450),
        "⛵".repeat(120)
    );
    let (mut db, _) = setup(&original);
    let q = json!({"text":"界+","regex":true,"replacement":"north"});
    let result = search(&mut db, q.clone());
    let hit = &result["hits"][0];
    assert_eq!(hit["start"], 240);
    assert_eq!(hit["end"], 690);
    assert_eq!(hit["before"], "🪶".repeat(90));
    assert_eq!(hit["after"], "⛵".repeat(90));
    assert_eq!(hit["match"], format!("{}…", "界".repeat(320)));
    let updated = db
        .call("projectReplace", replacement(q, true, &[]))
        .unwrap();
    assert_eq!(
        updated["project"]["scenes"][0]["blocks"][1]["text"],
        original.replace(&"界".repeat(450), "north")
    );
}

#[test]
fn selected_preview_rewrites_neighbors_across_pages_but_stays_in_the_field() {
    let (mut db, original) = setup("🎬 Oak Oak Oak Oak Oak 風");
    let q = json!({"text":"oak","areas":["script"],"replacement":"🏠$1"});
    let ordinary = search(&mut db, q.clone());
    assert!(ordinary["hits"][0].get("rewrittenBefore").is_none());
    assert!(ordinary["hits"][0].get("rewrittenAfter").is_none());
    for mut payload in [
        replacement(q.clone(), false, &[5, 0, 4, 2]),
        replacement(q.clone(), true, &[1, 3]),
    ] {
        let draft = db.call("projectReplace", payload.clone()).unwrap();
        payload["offset"] = json!(1);
        payload["limit"] = json!(1);
        let page = db.call("projectSearch", payload.clone()).unwrap();
        assert_eq!(page["total"], 4);
        assert_eq!(page["areas"], json!({"script":4}));
        assert_eq!(page["hits"].as_array().unwrap().len(), 1);
        let hit = &page["hits"][0];
        assert_eq!(hit["ordinal"], 2);
        assert_eq!(hit["start"], 11);
        assert_eq!(hit["end"], 14);
        assert_eq!(hit["before"], "🎬 Oak Oak ");
        assert_eq!(hit["after"], " Oak Oak 風");
        assert_eq!(hit["rewrittenBefore"], "🎬 🏠$1 Oak ");
        assert_eq!(hit["rewrittenAfter"], " Oak 🏠$1 風");
        let rendered = format!(
            "{}🏠$1{}",
            hit["rewrittenBefore"].as_str().unwrap(),
            hit["rewrittenAfter"].as_str().unwrap()
        );
        assert_eq!(draft["project"]["scenes"][0]["blocks"][1]["text"], rendered);
        payload["offset"] = json!(2);
        payload["limit"] = json!(2);
        let page = db.call("projectSearch", payload).unwrap();
        assert_eq!(page["hits"][0]["rewrittenAfter"], " 風");
        assert_eq!(page["hits"][1]["id"], "after");
        assert_eq!(page["hits"][1]["rewrittenBefore"], "");
        assert_eq!(page["hits"][1]["rewrittenAfter"], "");
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), original);
}

#[test]
fn selected_preview_crosses_adjacent_deletions_and_clips_long_insertions() {
    let (mut db, _) = setup(&format!("🌸{}界", "x".repeat(100_000)));
    let q = json!({"text":"x","areas":["script"],"replacement":""});
    let mut payload = replacement(q, true, &[1, 99_998]);
    payload["offset"] = json!(50_000);
    let page = db.call("projectSearch", payload.clone()).unwrap();
    assert_eq!(page["truncated"], false);
    assert_eq!(page["total"], 99_998);
    for hit in page["hits"].as_array().unwrap() {
        assert_eq!(hit["rewrittenBefore"], "🌸x");
        assert_eq!(hit["rewrittenAfter"], "x界");
    }
    // The full rewritten field would be 819 MB. A preview renders just the
    // requested excerpts, even when the subsequent replacement must fail.
    payload["query"]["replacement"] = json!("🌐".repeat(2048));
    let page = db.call("projectSearch", payload).unwrap();
    assert_eq!(page["total"], 99_998);
    assert_eq!(page["hits"][0]["rewrittenBefore"], "🌐".repeat(90));
    assert_eq!(page["hits"][0]["rewrittenAfter"], "🌐".repeat(90));
}

#[test]
fn truncation_prevents_silent_partial_replace_all_but_explicit_ordinals_still_work() {
    let (mut db, saved) = setup(&"x".repeat(100001));
    let q = json!({"text":"x","areas":["script"],"replacement":"y","sensitive":true});
    let mut page = request(q.clone());
    page["offset"] = json!(99998);
    let result = db.call("projectSearch", page).unwrap();
    assert_eq!(result["truncated"], true);
    assert_eq!(result["total"], 100000);
    assert_eq!(result["hits"].as_array().unwrap().len(), 2);
    assert_eq!(result["hits"][1]["ordinal"], 99999);
    assert_eq!(result["hits"][1]["start"], 99999);
    assert_eq!(
        db.call("projectReplace", replacement(q.clone(), true, &[0]))
            .unwrap(),
        json!({"error":"limit"})
    );
    let updated = db
        .call("projectReplace", replacement(q, false, &[99999]))
        .unwrap();
    assert_eq!(updated["changed"], 1);
    assert_eq!(updated["fields"], 1);
    let text = updated["project"]["scenes"][0]["blocks"][1]["text"]
        .as_str()
        .unwrap();
    assert!(text.ends_with("xyx"));
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
}

#[test]
fn replacement_validates_fields_and_project_size_and_rejects_excess_regex_work() {
    let (mut db, saved) = setup(&"a".repeat(24000));
    let q = json!({"text":"a.*z|a","areas":["script"],"regex":true});
    assert_eq!(search(&mut db, q), json!({"error":"limit"}));
    let q = json!({"text":"a","areas":["script"],"replacement":"x".repeat(8192)});
    assert_eq!(
        db.call("projectReplace", replacement(q, true, &[]))
            .unwrap(),
        json!({"error":"limit"})
    );
    // The raw replacement fits the write budget, but escaping line breaks
    // increases its encoded size above the project limit.
    let q = json!({"text":"a","areas":["script"],"replacement":"\n".repeat(202)});
    assert_eq!(
        db.call("projectReplace", replacement(q, true, &[]))
            .unwrap(),
        json!({"error":"invalid"})
    );
    let q = json!({"text":"Oak","locale":"pt-BR","replacement":"x".repeat(8192)});
    let mut payload = replacement(q, true, &[]);
    let mut draft = saved.clone();
    draft["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-BR"]["text"] =
        json!("Oak".repeat(9));
    payload["project"] = draft;
    assert_eq!(
        db.call("projectReplace", payload).unwrap(),
        json!({"error":"invalid"})
    );
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
}

#[test]
fn only_editors_of_the_active_project_can_search_or_prepare_replacements() {
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("limited", Role::Editor),
        ("reader", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let (mut db, saved) = setup("Private");
    let request = replacement(json!({"text":"Private","replacement":"Draft"}), true, &[]);
    for action in ["projectSearch", "projectReplace"] {
        assert_eq!(
            db.workspace_call(Some(&users[3]), action, request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        assert!(db.workspace_call(None, action, request.clone()).is_ok());
    }
    db.enable_project_access().unwrap();
    db.managed_call(&users[0],&users,"updateProjectAccess",json!({"id":"p","version":0,"owner":"admin","members":[
        {"username":"writer","access":"editor"},{"username":"limited","access":"reviewer"},{"username":"reader","access":"reviewer"}
    ]})).unwrap();
    for action in ["projectSearch", "projectReplace"] {
        assert_eq!(
            db.call(action, request.clone()).unwrap_err().code(),
            "forbidden"
        );
        for user in &users[2..] {
            assert_eq!(
                db.managed_call(user, &users, action, request.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
        let mut spoof = request.clone();
        spoof["project"] = saved.clone();
        spoof["project"]["id"] = json!("secret");
        assert_eq!(
            db.managed_call(&users[1], &users, action, spoof.clone())
                .unwrap_err()
                .code(),
            "invalid"
        );
        spoof["id"] = json!("secret");
        assert_eq!(
            db.managed_call(&users[1], &users, action, spoof)
                .unwrap_err()
                .code(),
            "forbidden"
        );
        assert!(
            db.managed_call(&users[1], &users, action, request.clone())
                .is_ok()
        );
    }
    assert_eq!(
        db.managed_call(&users[0], &users, "get", json!({"id":"p"}))
            .unwrap(),
        saved
    );
    db.managed_call(&users[0], &users, "archive", json!({"id":"p","revision":1}))
        .unwrap();
    for action in ["projectSearch", "projectReplace"] {
        assert_eq!(
            db.managed_call(&users[0], &users, action, request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
}

#[test]
fn adjacent_replacements_with_identical_net_wording_do_not_create_pickups() {
    let (mut db, original) = setup("aaaa");
    let q = json!({"text":"^a|aaa","regex":true,"replacement":"aa","areas":["script"],"kinds":["dialogue"]});
    let result = db
        .call("projectReplace", replacement(q, true, &[]))
        .unwrap();
    assert_eq!(result, json!({"project":original,"changed":0,"fields":0}));
}

#[test]
fn paged_wording_matches_the_draft_selection_and_replays_only_the_same_head() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("😀 Oak Oak!");
    p["scenes"][0]["blocks"][1]["emphasis"] = json!([{"start":3,"end":6,"bold":true}]);
    db.call("save", json!({"project":p})).unwrap();
    let query = json!({"text":"O[a-z]+","words":true,"regex":true,"areas":["script","choices"],"replacement":"Elm tree"});
    let mut change = replacement(query.clone(), true, &[1]);
    let expected = db.call("projectReplace", change.clone()).unwrap();
    let mut review = change.clone();
    review["offset"] = json!(1);
    review["limit"] = json!(2);
    let excerpt = db.call("projectSearch", review.clone()).unwrap();
    assert_eq!(excerpt["total"], 3);
    assert_eq!(excerpt["hits"][0]["ordinal"], 2);
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    review["revision"] = json!(2);
    change["revision"] = json!(2);
    assert_eq!(db.call("scriptFind", review).unwrap(), excerpt);
    let mut initial = change.clone();
    initial["limit"] = json!(2);
    let first = db.call("previewScriptReplace", initial.clone()).unwrap();
    assert_eq!(first["firstPage"], db.call("scriptFind", initial).unwrap());
    assert_eq!(first["firstPage"]["hits"][0]["start"], 3);
    assert_eq!(first["firstPage"]["hits"][0]["ordinal"], 0);
    assert_eq!(
        db.call("previewScriptReplace", change.clone()).unwrap(),
        json!({"changed":3,"fields":3,"scenes":2,"pickups":1,"approvals":2})
    );
    change["requestId"] = json!("9b498c12-e265-42fb-9466-13432c0aabe1");
    let stamp = db.call("applyScriptReplace", change.clone()).unwrap();
    assert_eq!(stamp["revision"], 3);
    assert_eq!(
        db.call("applyScriptReplace", change.clone()).unwrap(),
        stamp
    );
    let mut different = change.clone();
    different["query"]["replacement"] = json!("New wording");
    assert_eq!(
        db.call("applyScriptReplace", different).unwrap_err().code(),
        "conflict"
    );
    let actual = db
        .call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    assert_eq!(actual["scenes"], expected["project"]["scenes"]);
    assert_eq!(actual["scenes"][0]["blocks"][1]["text"], "😀 Elm tree Oak!");
    assert_eq!(actual["scenes"][0]["blocks"][1]["emphasis"][0]["end"], 11);
    assert_eq!(
        db.call("applyScriptReplace", change).unwrap_err().code(),
        "conflict"
    );
}

#[test]
fn replacement_preview_counts_each_affected_language_and_preserves_unrelated_takes() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("Oak");
    let meta = &mut p["scenes"][0]["blocks"][1]["meta"];
    meta["translations"]["fr"] = json!({"status":"final","text":"Chêne"});
    meta["voiceTracks"] = json!({"pt-br":{"voice":"recorded"},"fr":{"voice":"recorded"}});
    db.call("save", json!({"project":p})).unwrap();
    let mut change = replacement(
        json!({"text":"Oak","locale":"pt-BR","speakerId":"pilot","replacement":"Mar"}),
        true,
        &[],
    );
    let full = db.call("projectReplace", change.clone()).unwrap();
    let line = &full["project"]["scenes"][0]["blocks"][1]["meta"];
    assert_eq!(line["voice"], "recorded");
    assert_eq!(line["voiceTracks"]["pt-br"]["voice"], "pickup");
    assert_eq!(line["voiceTracks"]["fr"]["voice"], "recorded");
    db.call("expandScript", json!({"id":"p","revision":1}))
        .unwrap();
    let mut cue = replacement(
        json!({"text":"quietly","replacement":"loudly","kinds":["parenthetical"]}),
        true,
        &[],
    );
    cue["revision"] = json!(2);
    assert_eq!(db.call("previewScriptReplace", cue).unwrap()["pickups"], 3);
    change["revision"] = json!(2);
    assert_eq!(
        db.call("previewScriptReplace", change.clone()).unwrap()["pickups"],
        1
    );
    db.call("applyScriptReplace", change).unwrap();
    let actual = db
        .call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    assert_eq!(actual["scenes"], full["project"]["scenes"]);
}

#[test]
fn paged_replacement_rejects_spoofed_drafts_and_invalid_selections_without_saving() {
    let mut db = Store::open(":memory:").unwrap();
    db.call("createPagedScript", json!({"project":project("Oak")}))
        .unwrap();
    let q = json!({"text":"Oak","replacement":"Elm","areas":["script"]});
    let change = replacement(q.clone(), true, &[]);
    for (field, value) in [
        ("project", project("Other")),
        ("offset", json!(0)),
        ("limit", json!(2)),
        ("revision", json!(2)),
        (
            "query",
            json!({"text":"Oak","replacement":"Elm","areas":["characters"]}),
        ),
        ("query", json!({"text":"Oak"})),
        ("query", json!({"text":"Oak","replacement":"Oak"})),
        ("selection", selection(false, &[0, 0])),
        ("selection", selection(true, &[2])),
    ] {
        let mut bad = change.clone();
        bad[field] = value;
        assert!(db.call("applyScriptReplace", bad).is_err(), "{field}");
    }
    let restricted = replacement(
        json!({"text":"Oak","locale":"pt-BR","speakerId":"pilot","replacement":"Mar"}),
        true,
        &[],
    );
    assert_eq!(
        db.call("previewScriptReplace", restricted).unwrap(),
        json!({"changed":1,"fields":1,"scenes":1,"pickups":0,"approvals":1})
    );
    let cue = replacement(
        json!({"text":"quietly","replacement":"loudly","kinds":["parenthetical"]}),
        true,
        &[],
    );
    assert_eq!(db.call("previewScriptReplace", cue).unwrap()["pickups"], 1);
    assert_eq!(db.call("scriptFind", request(q)).unwrap()["total"], 2);
}

#[test]
fn paged_replacement_enforces_project_rights_and_reservations_across_the_whole_selection() {
    let accounts = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("limited", Role::Editor),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let mut db = Store::open(":memory:").unwrap();
    db.enable_project_access().unwrap();
    let mut run =
        |i, action: &str, payload| db.managed_call(&accounts[i], &accounts, action, payload);
    run(0, "createPagedScript", json!({"project":project("Oak")})).unwrap();
    let access = run(0, "projectAccess", json!({"id":"p"})).unwrap();
    run(
        0,
        "updateProjectAccess",
        json!({"id":"p","owner":"admin","version":access["version"],"members":[
            {"username":"writer","access":"editor"},{"username":"limited","access":"reviewer"}
        ]}),
    )
    .unwrap();
    let q = json!({"text":"Oak","areas":["script"],"replacement":"Elm"});
    let change = replacement(q.clone(), true, &[]);
    for who in [2, 3] {
        for action in ["scriptFind", "previewScriptReplace", "applyScriptReplace"] {
            assert_eq!(
                run(who, action, change.clone()).unwrap_err().code(),
                "forbidden"
            );
        }
    }
    assert_eq!(
        run(0, "previewScriptReplace", change.clone()).unwrap()["scenes"],
        2
    );
    run(
        1,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"end","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    assert_eq!(
        run(0, "applyScriptReplace", change.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    assert_eq!(run(1, "scriptFind", request(q)).unwrap()["total"], 2);
    assert_eq!(run(1, "applyScriptReplace", change).unwrap()["revision"], 2);
}

#[test]
fn paged_review_refuses_an_oversized_translation_before_confirmation() {
    let mut db = Store::open(":memory:").unwrap();
    let mut p = project("Oak");
    p["scenes"][0]["blocks"][1]["meta"]["translations"]["pt-BR"]["text"] = json!("a".repeat(12));
    db.call("createPagedScript", json!({"project":p})).unwrap();
    let change = replacement(
        json!({"text":"a","areas":["translations"],"replacement":"x".repeat(8192)}),
        true,
        &[],
    );
    assert_eq!(
        db.call("previewScriptReplace", change.clone()).unwrap()["error"],
        "invalid"
    );
    assert!(db.call("applyScriptReplace", change).is_err());
    assert_eq!(
        db.call(
            "scriptFind",
            request(json!({"text":"a","areas":["translations"],"replacement":""}))
        )
        .unwrap()["total"],
        12
    );
}

#[test]
fn paged_find_returns_read_only_fields_and_exact_positions_without_replacement() {
    let (mut full, _) = setup("🎞️ Oak Oak");
    let mut paged = Store::open(":memory:").unwrap();
    paged
        .call(
            "createPagedScript",
            json!({"project":project("🎞️ Oak Oak")}),
        )
        .unwrap();
    for q in [
        json!({"text":"Oak","areas":["script","scenes","choices","production","translations"]}),
        json!({"text":"Destination","areas":["scenes"]}),
        json!({"text":"Oak","areas":["production"],"speakerId":"pilot"}),
        json!({"text":"Oak","locale":"pt-BR"}),
    ] {
        let expected = search(&mut full, q.clone());
        assert_ne!(expected["total"], 0);
        let found = paged.call("scriptFind", request(q)).unwrap();
        assert_eq!(found["hits"], expected["hits"]);
        assert_eq!(found["total"], expected["total"]);
    }
    let mut read = request(json!({"text":"Oak","areas":["script"]}));
    read["offset"] = json!(1);
    read["limit"] = json!(1);
    let result = paged.call("scriptFind", read).unwrap();
    let hit = &result["hits"][0];
    assert_eq!(hit["sceneId"], "dock");
    assert_eq!(hit["id"], "reply");
    assert_eq!(hit["start"], 8);
    assert_eq!(hit["end"], 11);

    let query = json!({"text":"Destination","areas":["scenes"]});
    let result = paged.call("scriptFind", request(query.clone())).unwrap();
    assert_eq!(result["hits"][0]["editable"], false);
    let invalid = replacement(query, true, &[]);
    for action in ["scriptFind", "previewScriptReplace", "applyScriptReplace"] {
        assert!(paged.call(action, invalid.clone()).is_err());
    }
    assert_eq!(
        paged
            .call(
                "scriptFind",
                request(json!({"text":"Destination","replacement":""}))
            )
            .unwrap()["total"],
        0
    );
}
