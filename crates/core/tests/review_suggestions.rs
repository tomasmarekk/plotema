use plotema_core::{Account, Role, Store};
use rusqlite::Connection;
use serde_json::{Value, json};
use std::sync::{Arc, Barrier};
use uuid::Uuid;

fn script() -> Value {
    json!({
        "id":"p","revision":0,"updatedAt":0,"title":"Night crossing",
        "characters":[
            {"id":"a","name":"Ari","color":"#3198de","description":""},
            {"id":"b","name":"Bo","color":"#8fea59","description":""}
        ],
        "scenes":[
            {"id":"dock","title":"The dock","notes":"","heading":"","synopsis":"","status":"final",
             "blocks":[
                {"id":"cue","kind":"parenthetical","speaker":"","text":"(quietly)"},
                {"id":"line","kind":"dialogue","speaker":"a","text":"A 🌙 bright sky.",
                 "emphasis":[{"start":0,"end":1,"italic":true},{"start":2,"end":5,"bold":true,"italic":true},
                   {"start":5,"end":11,"bold":true,"underline":true},{"start":12,"end":15,"italic":true}],
                 "meta":{"translations":{"fr":{"text":"Le ciel","status":"final"},"es":{"text":"El cielo","status":"draft"}},
                    "voice":"recorded","assignee":"Stage","direction":"With wonder"}},
                {"id":"other","kind":"dialogue","speaker":"b","text":"You think?","meta":{"voice":"recorded"}}
             ],
             "choices":[{"id":"go","label":"Stay","target":"boat","condition":"safe","effect":"wait","once":true,
                "translations":{"de":{"text":"Bleiben","status":"final"},"fr":{"text":"Rester","status":"draft"}}}]},
            {"id":"boat","title":"The boat","notes":"","heading":"","synopsis":"","status":"draft","blocks":[],"choices":[]}
        ]
    })
}

fn save(store: &mut Store, project: Value) -> Value {
    store.call("save", json!({"project":project})).unwrap()
}

fn setup() -> Store {
    let mut store = Store::open(":memory:").unwrap();
    save(&mut store, script());
    store
}

fn read(store: &mut Store, action: &str) -> Value {
    store.call(action, json!({"id":"p"})).unwrap()
}

fn anchor(kind: &str, target: &str) -> Value {
    json!({"kind":kind,"targetId":target,"sceneId":"dock","revision":1})
}

fn quote() -> Value {
    json!({"kind":"block","targetId":"line","sceneId":"dock","revision":1,"start":2,"end":11})
}

fn suggest(at: Value, text: &str) -> Value {
    json!({"id":"p","requestId":Uuid::new_v4().to_string(),"author":"Reader",
           "anchor":at,"body":"","priority":"normal","suggestion":text})
}

fn update(action: &str, version: u64) -> Value {
    json!({"id":"p","requestId":Uuid::new_v4().to_string(),"author":"Editor",
        "action":action,"threadId":1,"version":version})
}

fn accept(version: u64, revision: u64) -> Value {
    let mut request = update("accept", version);
    request["revision"] = json!(revision);
    request
}

fn reject(store: &mut Store, action: &str, request: Value, code: &str) {
    assert_eq!(
        store.call(action, request).unwrap_err().code(),
        code,
        "{action}"
    );
}

#[test]
fn only_suggestions_capture_server_derived_block_and_choice_identities() {
    let mut store = setup();
    for (at, identities) in [
        (quote(), json!({"speakerId":"a","blockKind":"dialogue"})),
        (
            anchor("block", "cue"),
            json!({"speakerId":"","blockKind":"parenthetical"}),
        ),
        (anchor("choice", "go"), json!({"destination":"boat"})),
    ] {
        let proposal = suggest(at, "Different words");
        let mut comment = proposal.clone();
        comment.as_object_mut().unwrap().remove("suggestion");
        comment["requestId"] = json!(Uuid::new_v4().to_string());
        comment["body"] = json!("What does this mean?");
        store.call("reviewCreate", comment).unwrap();
        let mut expected = read(&mut store, "reviewList")["threads"][0]["anchor"].clone();
        for key in ["speakerId", "blockKind", "destination"] {
            assert!(expected.get(key).is_none());
            let mut forged = proposal.clone();
            forged["anchor"][key] = json!("spoof");
            reject(&mut store, "reviewCreate", forged, "invalid");
        }
        expected
            .as_object_mut()
            .unwrap()
            .extend(identities.as_object().unwrap().clone());
        store.call("reviewCreate", proposal).unwrap();
        assert_eq!(
            read(&mut store, "reviewList")["threads"][0]["anchor"],
            expected
        );
    }
}

#[test]
fn accepting_a_legacy_suggestion_still_validates_the_original_speaker() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("workspace.sqlite3");
    let mut store = Store::open(&path).unwrap();
    let mut project = save(&mut store, script());
    store
        .call("reviewCreate", suggest(quote(), "clear"))
        .unwrap();
    drop(store);
    // Simulate the stored header from before suggestion identity fields.
    Connection::open(&path).unwrap().execute(
        "UPDATE review_threads SET header = json_remove(header, '$.anchor.speakerId', '$.anchor.blockKind')",
        [],
    ).unwrap();
    let mut store = Store::open(&path).unwrap();
    let original = read(&mut store, "reviewList");
    assert!(original["threads"][0]["anchor"].get("speakerId").is_none());
    project["scenes"][0]["blocks"][1]["speaker"] = json!("b");
    let mut current = save(&mut store, project);
    reject(&mut store, "reviewUpdate", accept(1, 2), "conflict");
    current["scenes"][0]["blocks"][1]["speaker"] = json!("a");
    save(&mut store, current);
    store.call("reviewUpdate", accept(1, 3)).unwrap();
    let list = read(&mut store, "reviewList");
    assert_eq!(
        list["threads"][0]["anchor"],
        original["threads"][0]["anchor"]
    );
    assert_eq!(list["threads"][0]["suggestion"]["status"], "accepted");
}

#[test]
fn accepting_a_utf16_selection_preserves_spaces_and_only_the_common_emphasis() {
    let mut store = setup();
    let mut expected = read(&mut store, "get");
    let text = "  🪐  ";
    let request = suggest(quote(), text);
    let id = store.call("reviewCreate", request.clone()).unwrap();
    assert_eq!(store.call("reviewCreate", request).unwrap(), id);
    let before = read(&mut store, "reviewList");
    let original = &before["threads"][0];
    assert_eq!(
        original["suggestion"],
        json!({"text":text,"status":"pending"})
    );
    assert_eq!(original["events"][0]["body"], "");
    assert_eq!(before["revision"], 1);
    let result = store.call("reviewUpdate", accept(1, 1)).unwrap();
    expected["revision"] = json!(2);
    expected["updatedAt"] = result["project"]["updatedAt"].clone();
    let line = &mut expected["scenes"][0]["blocks"][1];
    line["text"] = json!("A   🪐   sky.");
    line["emphasis"] = json!([{"start":0,"end":1,"italic":true},{"start":2,"end":8,"bold":true},
        {"start":9,"end":12,"italic":true}]);
    line["meta"]["status"] = json!("review");
    line["meta"]["voice"] = json!("pickup");
    line["meta"]["translations"]["fr"]["status"] = json!("review");
    assert_eq!(result, json!({"threadId":1,"project":expected}));
    assert_eq!(read(&mut store, "get"), expected);
    let list = read(&mut store, "reviewList");
    let thread = &list["threads"][0];
    assert_eq!(list["version"], 2);
    assert_eq!(list["revision"], 2);
    assert_eq!(thread["version"], 2);
    assert_eq!(thread["resolved"], true);
    assert_eq!(thread["anchor"], original["anchor"]);
    assert_eq!(
        thread["suggestion"],
        json!({"text":text,"status":"accepted","revision":2})
    );
    assert_eq!(thread["events"][1]["action"], "accept");
    let history = read(&mut store, "history");
    assert_eq!(history[0]["operation"], "suggestion");
    assert_eq!(history[0]["sourceRevision"], 1);
    assert_eq!(history[0]["author"], json!({"kind":"desktop"}));
    let line_history = store
        .call(
            "lineHistory",
            json!({"id":"p","lineId":"line","revision":2}),
        )
        .unwrap();
    assert_eq!(line_history["entries"][0]["line"]["text"], "A   🪐   sky.");
}

#[test]
fn removing_just_a_quote_moves_later_styles_and_keeps_adjacent_text_exact() {
    let mut store = setup();
    store.call("reviewCreate", suggest(quote(), "")).unwrap();
    let result = store.call("reviewUpdate", accept(1, 1)).unwrap();
    let line = &result["project"]["scenes"][0]["blocks"][1];
    assert_eq!(line["text"], "A  sky.");
    assert_eq!(
        line["emphasis"],
        json!([{"start":0,"end":1,"italic":true},{"start":3,"end":6,"italic":true}])
    );
}

#[test]
fn whole_paragraph_corrections_keep_formatting_on_the_unchanged_words() {
    let mut store = setup();
    store
        .call(
            "reviewCreate",
            suggest(anchor("block", "line"), "A 🌙 clear sky."),
        )
        .unwrap();
    let result = store.call("reviewUpdate", accept(1, 1)).unwrap();
    let line = &result["project"]["scenes"][0]["blocks"][1];
    assert_eq!(
        line["emphasis"],
        json!([
            {"start":0,"end":1,"italic":true},
            {"start":2,"end":5,"bold":true,"italic":true},
            {"start":5,"end":10,"bold":true,"underline":true},
            {"start":11,"end":14,"italic":true}
        ])
    );
}

#[test]
fn whole_line_cue_and_choice_changes_recheck_only_the_affected_approvals() {
    let mut store = setup();
    let mut request = suggest(anchor("block", "cue"), "(shouting)");
    request["body"] = json!("The boat is far away.");
    store.call("reviewCreate", request).unwrap();
    let changed = store.call("reviewUpdate", accept(1, 1)).unwrap();
    let blocks = &changed["project"]["scenes"][0]["blocks"];
    assert_eq!(blocks[0]["text"], "(shouting)");
    assert_eq!(blocks[1]["meta"]["voice"], "pickup");
    assert_eq!(blocks[1]["meta"]["status"], "review");
    assert_eq!(blocks[1]["meta"]["translations"]["fr"]["status"], "review");
    assert_eq!(blocks[2], script()["scenes"][0]["blocks"][2]);

    let mut store = setup();
    store
        .call(
            "reviewCreate",
            suggest(anchor("block", "line"), "Look!\nOver there."),
        )
        .unwrap();
    let changed = store.call("reviewUpdate", accept(1, 1)).unwrap();
    let line = &changed["project"]["scenes"][0]["blocks"][1];
    assert_eq!(line["text"], "Look!\nOver there.");
    assert!(line.get("emphasis").is_none());
    assert_eq!(line["meta"]["voice"], "pickup");

    let mut store = setup();
    store
        .call(
            "reviewCreate",
            suggest(anchor("choice", "go"), "Keep watch"),
        )
        .unwrap();
    let mut expected = read(&mut store, "get");
    expected["scenes"][0]["choices"][0]["condition"] = json!("!late");
    expected = save(&mut store, expected);
    let changed = store.call("reviewUpdate", accept(1, 2)).unwrap();
    let choice = &mut expected["scenes"][0]["choices"][0];
    choice["label"] = json!("Keep watch");
    choice["translations"]["de"]["status"] = json!("review");
    assert_eq!(changed["project"]["scenes"], expected["scenes"]);
}

#[test]
fn invalid_suggestions_never_create_a_thread_or_a_receipt() {
    let mut store = setup();
    let mut over_surrogate = quote();
    over_surrogate["start"] = json!(3);
    let mut full_range = quote();
    full_range["start"] = json!(0);
    full_range["end"] = json!(16);
    for bad in [
        suggest(anchor("scene", "dock"), "Another scene"),
        suggest(anchor("choice", "go"), ""),
        suggest(anchor("choice", "go"), "Stay"),
        suggest(anchor("block", "line"), "  \r\n"),
        suggest(anchor("block", "line"), ""),
        suggest(full_range, ""),
        suggest(over_surrogate, "New"),
        suggest(quote(), "🌙 bright"),
        suggest(quote(), "No\u{0}way"),
        suggest(quote(), &"λ".repeat(32_769)),
    ] {
        reject(&mut store, "reviewCreate", bad, "invalid");
    }
    let mut forged = suggest(quote(), "Light");
    forged["suggestion"] = json!({"text":"Light","status":"accepted","revision":2});
    reject(&mut store, "reviewCreate", forged, "invalid");
    assert_eq!(
        read(&mut store, "reviewList"),
        json!({"revision":1,"version":0,"threads":[]})
    );
    let mut text = suggest(quote(), "🌙 bright");
    reject(&mut store, "reviewCreate", text.clone(), "invalid");
    text["suggestion"] = json!("λ".repeat(32_768));
    store.call("reviewCreate", text).unwrap();
}

#[test]
fn resulting_paragraph_limit_counts_utf8_bytes_while_ranges_count_utf16_units() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = script();
    project["scenes"][0]["blocks"][1]["text"] = json!("λ".repeat(131_072));
    save(&mut store, project);
    let mut at = quote();
    at["end"] = json!(3);
    // Replacing one two-byte character with a three-byte one crosses 256 KiB.
    reject(
        &mut store,
        "reviewCreate",
        suggest(at.clone(), "界"),
        "invalid",
    );
    store.call("reviewCreate", suggest(at, "é")).unwrap();
    let accepted = store.call("reviewUpdate", accept(1, 1)).unwrap();
    let text = accepted["project"]["scenes"][0]["blocks"][1]["text"]
        .as_str()
        .unwrap();
    assert!(text.starts_with("λλéλ"));
    assert_eq!(text.len(), 256 * 1024);
}

#[test]
fn moved_lines_keep_their_identity_but_stale_versions_do_not_apply() {
    let mut store = setup();
    store
        .call("reviewCreate", suggest(quote(), "clear"))
        .unwrap();
    let mut p = read(&mut store, "get");
    let line = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(1);
    p["scenes"][1]["blocks"] = json!([line]);
    p["characters"][0]["name"] = json!("Ariana");
    save(&mut store, p);
    store.call("reviewReply",json!({"id":"p","threadId":1,"author":"Writer","requestId":Uuid::new_v4().to_string(),"body":"Let's use this."})).unwrap();
    let pending = read(&mut store, "reviewList");
    reject(&mut store, "reviewUpdate", accept(2, 1), "conflict");
    reject(&mut store, "reviewUpdate", accept(1, 2), "conflict");
    assert_eq!(read(&mut store, "reviewList"), pending);
    let accepted = store.call("reviewUpdate", accept(2, 2)).unwrap();
    assert_eq!(
        accepted["project"]["scenes"][1]["blocks"][0]["text"],
        "A clear sky."
    );
    assert_eq!(accepted["project"]["revision"], 3);
    assert_eq!(read(&mut store, "history")[0]["sourceRevision"], 1);
}

#[test]
fn same_id_is_not_permission_to_rewrite_a_different_line_or_destination() {
    for changed in [
        "speaker",
        "kind",
        "outside quote",
        "removed",
        "label",
        "destination",
    ] {
        let mut store = setup();
        let at = if matches!(changed, "label" | "destination") {
            anchor("choice", "go")
        } else {
            quote()
        };
        store.call("reviewCreate", suggest(at, "Look")).unwrap();
        let mut p = read(&mut store, "get");
        let s = &mut p["scenes"][0];
        match changed {
            "speaker" => {
                s["blocks"][1]["speaker"] = json!("b");
                // The old display name now belongs to a different character.
                p["characters"][0]["name"] = json!("Bo");
                p["characters"][1]["name"] = json!("Ari");
            }
            "kind" => s["blocks"][1]["kind"] = json!("action"),
            "outside quote" => s["blocks"][1]["text"] = json!("A 🌙 bright sky?"),
            "removed" => s["blocks"] = json!([]),
            "label" => s["choices"][0]["label"] = json!("Stay awhile"),
            "destination" => s["choices"][0]["target"] = json!("dock"),
            _ => unreachable!(),
        }
        let current = save(&mut store, p);
        let pending = read(&mut store, "reviewList");
        reject(&mut store, "reviewUpdate", accept(1, 2), "conflict");
        assert_eq!(read(&mut store, "reviewList"), pending, "{changed}");
        assert_eq!(read(&mut store, "get"), current);
        store.call("reviewUpdate", update("decline", 1)).unwrap();
        assert_eq!(read(&mut store, "get"), current);
    }
}

#[test]
fn pending_suggestions_allow_triage_but_require_a_terminal_decision() {
    let mut store = setup();
    store
        .call("reviewCreate", suggest(quote(), "dark"))
        .unwrap();
    let mut reattach = update("reattach", 1);
    reattach["anchor"] = anchor("block", "other");
    for action in [reattach, update("resolve", 1), update("reopen", 1)] {
        reject(&mut store, "reviewUpdate", action, "conflict");
    }
    reject(&mut store, "reviewUpdate", update("accept", 1), "invalid");
    let mut assign = update("assign", 1);
    assign["assignee"] = json!("Copy desk");
    store.call("reviewUpdate", assign).unwrap();
    let mut priority = update("prioritize", 2);
    priority["priority"] = json!("high");
    store.call("reviewUpdate", priority).unwrap();
    let decline = update("decline", 3);
    for _ in 0..2 {
        assert_eq!(
            store.call("reviewUpdate", decline.clone()).unwrap(),
            json!({"threadId":1})
        );
    }
    let list = read(&mut store, "reviewList");
    let t = &list["threads"][0];
    assert_eq!(t["version"], 4);
    assert_eq!(t["assignee"], "Copy desk");
    assert_eq!(t["priority"], "high");
    assert_eq!(t["resolved"], true);
    assert_eq!(t["suggestion"], json!({"text":"dark","status":"declined"}));
    assert_eq!(t["events"][3]["action"], "decline");
    assert_eq!(list["revision"], 1);
    for request in [update("reopen", 4), update("decline", 4), accept(4, 1)] {
        reject(&mut store, "reviewUpdate", request, "conflict");
    }
    assert_eq!(read(&mut store, "reviewList"), list);
}

#[test]
fn legacy_comment_threads_remain_ordinary_comments_and_cannot_turn_into_suggestions() {
    let mut store = setup();
    let mut ordinary = suggest(quote(), "");
    ordinary.as_object_mut().unwrap().remove("suggestion");
    reject(&mut store, "reviewCreate", ordinary.clone(), "invalid");
    ordinary["body"] = json!("Check this.");
    store.call("reviewCreate", ordinary).unwrap();
    assert!(
        read(&mut store, "reviewList")["threads"][0]
            .get("suggestion")
            .is_none()
    );
    reject(&mut store, "reviewUpdate", accept(1, 1), "conflict");
    reject(&mut store, "reviewUpdate", update("decline", 1), "conflict");
    let mut edited = update("resolve", 1);
    edited["suggestion"] = json!("No");
    reject(&mut store, "reviewUpdate", edited, "invalid");
    store.call("reviewUpdate", update("resolve", 1)).unwrap();
    store.call("reviewUpdate", update("reopen", 2)).unwrap();
    assert_eq!(read(&mut store, "reviewList")["threads"][0]["version"], 3);
}

#[test]
fn failed_review_writes_roll_back_the_script_and_retries_replay_the_exact_snapshot() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("workspace.sqlite3");
    let mut store = Store::open(&path).unwrap();
    let original = save(&mut store, script());
    let request = suggest(quote(), "clear");
    store.call("reviewCreate", request).unwrap();
    let thread = read(&mut store, "reviewList");
    let decision = accept(1, 1);
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_review BEFORE INSERT ON review_events
                      BEGIN SELECT RAISE(ABORT, 'Test event failure'); END;",
    )
    .unwrap();
    reject(&mut store, "reviewUpdate", decision.clone(), "storage");
    assert_eq!(read(&mut store, "get"), original);
    assert_eq!(read(&mut store, "history").as_array().unwrap().len(), 1);
    assert_eq!(read(&mut store, "reviewList"), thread);
    db.execute_batch("DROP TRIGGER reject_review").unwrap();
    drop(db);
    let receipt = store.call("reviewUpdate", decision.clone()).unwrap();
    let mut next = receipt["project"].clone();
    next["title"] = json!("Another night");
    let latest = save(&mut store, next);
    drop(store);
    let mut store = Store::open(&path).unwrap();
    assert_eq!(
        store.call("reviewUpdate", decision.clone()).unwrap(),
        receipt
    );
    let mut forged = decision;
    forged["revision"] = json!(3);
    reject(&mut store, "reviewUpdate", forged, "conflict");
    assert_eq!(read(&mut store, "get"), latest);
    assert_eq!(read(&mut store, "reviewList")["version"], 2);
    assert_eq!(read(&mut store, "history").as_array().unwrap().len(), 3);
    reject(&mut store, "reviewUpdate", update("reopen", 2), "conflict");
}

#[test]
fn concurrent_acceptance_commits_one_event_and_one_revision() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("studio.db");
    let mut store = Store::open(&path).unwrap();
    save(&mut store, script());
    store
        .call("reviewCreate", suggest(quote(), "clear"))
        .unwrap();
    let go = Arc::new(Barrier::new(2));
    let handles = [accept(1, 1), accept(1, 1)].map(|req| {
        let mut connection = Store::open(&path).unwrap();
        let barrier = go.clone();
        std::thread::spawn(move || {
            barrier.wait();
            connection.call("reviewUpdate", req)
        })
    });
    let results = handles.map(|thread| thread.join().unwrap());
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results.into_iter().find_map(Result::err).unwrap().code(),
        "conflict"
    );
    assert_eq!(read(&mut store, "reviewList")["version"], 2);
    assert_eq!(read(&mut store, "get")["revision"], 2);
}

fn account(username: &str, role: Role) -> Account {
    Account {
        username: username.into(),
        display_name: format!("Studio {username}"),
        role,
    }
}

#[test]
fn project_reviewers_can_propose_but_only_current_editors_can_accept_and_obtain_receipts() {
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let users = [
        account("Admin", Role::Admin),
        account("Writer", Role::Editor),
        account("Reviewer", Role::Reviewer),
        account("Guest", Role::Editor),
    ];
    let mut call = |actor: usize, action: &str, payload: Value| {
        store.managed_call(&users[actor], &users, action, payload)
    };
    call(0, "save", json!({"project":script()})).unwrap();
    let mut access = json!({"id":"p","version":1,"owner":"Admin","members":[
        {"username":"Writer","access":"editor"},{"username":"Reviewer","access":"reviewer"}]});
    call(0, "updateProjectAccess", access.clone()).unwrap();
    let mut proposal = suggest(quote(), "unmistakable");
    proposal["authorId"] = json!("Admin");
    proposal["body"] = json!("Private editorial note");
    call(2, "reviewCreate", proposal.clone()).unwrap();
    let id = json!({"id":"p"});
    let pending = call(2, "reviewList", id.clone()).unwrap();
    assert_eq!(pending["threads"][0]["events"][0]["authorId"], "Reviewer");
    assert_eq!(
        pending["threads"][0]["events"][0]["author"],
        "Studio Reviewer"
    );
    assert!(
        !pending
            .to_string()
            .contains(proposal["requestId"].as_str().unwrap())
    );
    assert_eq!(
        call(3, "reviewList", id.clone()).unwrap_err().code(),
        "forbidden"
    );
    let p = call(1, "get", id.clone()).unwrap();
    for format in ["json", "fountain", "fdx", "csv"] {
        let export = call(1, "export", json!({"project":p,"format":format})).unwrap();
        assert!(!export.to_string().contains("unmistakable"));
        assert!(!export.to_string().contains("Private editorial note"));
    }
    let mut decision = accept(1, 1);
    decision["authorId"] = json!("Admin");
    let request = batch(1, &[1]);
    call(1, "reviewBatchPreview", request.clone()).unwrap();
    for actor in [2, 3] {
        assert_eq!(
            call(actor, "reviewBatchPreview", request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        assert_eq!(
            call(actor, "reviewUpdate", decide_batch(request.clone()))
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    // A reviewer can post replies but cannot smuggle an acceptance into one.
    assert_eq!(
        call(2, "reviewReply", decision.clone()).unwrap_err().code(),
        "invalid"
    );
    for actor in [2, 3] {
        for request in [decision.clone(), update("decline", 1)] {
            assert_eq!(
                call(actor, "reviewUpdate", request).unwrap_err().code(),
                "forbidden"
            );
        }
    }
    let receipt = call(1, "reviewUpdate", decision.clone()).unwrap();
    assert!(!receipt.to_string().contains("Private editorial note"));
    let history = call(1, "history", id.clone()).unwrap();
    assert_eq!(
        history[0]["author"],
        json!({"kind":"account","username":"Writer","displayName":"Studio Writer"})
    );
    let list = call(2, "reviewList", id.clone()).unwrap();
    assert_eq!(list["threads"][0]["events"][1]["authorId"], "Writer");
    assert_eq!(list["threads"][0]["events"][1]["author"], "Studio Writer");
    access["version"] = json!(2);
    access["members"][0]["access"] = json!("reviewer");
    call(0, "updateProjectAccess", access).unwrap();
    assert_eq!(
        call(1, "reviewUpdate", decision).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(call(1, "reviewList", id).unwrap()["access"], "reviewer");
}

#[test]
fn workspace_reviewers_cannot_decide_and_shared_credentials_never_stamp_named_approval() {
    let mut store = setup();
    let reader = account("reader", Role::Reviewer);
    let mut request = suggest(quote(), "cloudless");
    request["authorId"] = json!("spoof");
    store
        .workspace_call(Some(&reader), "reviewCreate", request)
        .unwrap();
    let mut decision = accept(1, 1);
    decision["authorId"] = json!("spoof");
    assert_eq!(
        store
            .workspace_call(Some(&reader), "reviewUpdate", decision.clone())
            .unwrap_err()
            .code(),
        "forbidden"
    );
    store
        .workspace_call(None, "reviewUpdate", decision)
        .unwrap();
    let list = read(&mut store, "reviewList");
    let events = &list["threads"][0]["events"];
    assert_eq!(events[0]["authorId"], "reader");
    assert!(events[1].get("authorId").is_none());
    assert_eq!(
        read(&mut store, "history")[0]["author"],
        json!({"kind":"shared"})
    );
}
fn batch(revision: i64, ids: &[i64]) -> Value {
    let items = ids
        .iter()
        .map(|id| json!({"threadId": id, "version":1}))
        .collect::<Vec<_>>();
    json!({"id":"p","revision":revision,"items":items})
}

fn decide_batch(mut request: Value) -> Value {
    request["action"] = json!("acceptBatch");
    request["author"] = json!("Editor");
    request["requestId"] = json!(Uuid::new_v4().to_string());
    request
}

fn segment(start: usize, end: usize) -> Value {
    let mut at = quote();
    at["start"] = json!(start);
    at["end"] = json!(end);
    at
}

#[test]
fn paged_edited_filter_compares_against_accepted_batches_including_utf16_ranges() {
    let mut store = setup();
    store
        .call("reviewCreate", suggest(segment(2, 4), "blue"))
        .unwrap();
    store
        .call("reviewCreate", suggest(segment(5, 11), "evening"))
        .unwrap();
    store
        .call("reviewCreate", suggest(anchor("choice", "go"), "Stay here"))
        .unwrap();
    store
        .call("reviewUpdate", decide_batch(batch(1, &[1, 2, 3])))
        .unwrap();
    store
        .call("expandScript", json!({"id":"p","revision":2}))
        .unwrap();
    let edited = || json!({"id":"p","overview":{"status":"all","scope":"edited"}});
    assert_eq!(
        store.call("reviewList", edited()).unwrap()["overview"]["matches"],
        0
    );
    store.call("saveParagraph",json!({"id":"p","sceneId":"dock","position":0,"lineId":"line","revision":3,"text":"Clouds."})).unwrap();
    let page = store.call("reviewList", edited()).unwrap();
    assert_eq!(page["overview"]["matches"], 2);
    for row in page["overview"]["rows"].as_array().unwrap() {
        assert_ne!(row["threadId"], 3);
    }
}

#[test]
fn preview_and_accept_disjoint_edits_on_a_moved_line_in_one_revision() {
    let mut store = setup();
    store
        .call("reviewCreate", suggest(segment(2, 4), "blue"))
        .unwrap();
    store
        .call("reviewCreate", suggest(anchor("choice", "go"), "Wait here"))
        .unwrap();
    let mut p = read(&mut store, "get");
    let line = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(1);
    p["scenes"][1]["blocks"] = json!([line]);
    let saved = save(&mut store, p);
    let mut second = segment(5, 11);
    second["sceneId"] = json!("boat");
    second["revision"] = json!(2);
    store.call("reviewCreate", suggest(second, "🌟")).unwrap();
    let pending = read(&mut store, "reviewList");
    let request = batch(2, &[3, 1, 2]);
    let preview = store.call("reviewBatchPreview", request.clone()).unwrap();
    assert_eq!(
        preview,
        json!({"revision":2,"lines":[
            {"sceneId":"dock","kind":"choice","targetId":"go","text":"Wait here"},
            {"sceneId":"boat","kind":"block","targetId":"line","text":"A blue 🌟 sky."}
        ]})
    );
    assert_eq!(read(&mut store, "get"), saved);
    assert_eq!(read(&mut store, "reviewList"), pending);
    let command = decide_batch(request);
    let applied = store.call("reviewUpdate", command.clone()).unwrap();
    assert_eq!(applied["threadId"], 3);
    assert_eq!(applied["project"]["revision"], 3);
    let line = &applied["project"]["scenes"][1]["blocks"][0];
    assert_eq!(line["text"], preview["lines"][1]["text"]);
    assert_eq!(
        line["emphasis"],
        json!([
            {"start":0,"end":1,"italic":true},{"start":2,"end":7,"bold":true,"italic":true},
            {"start":7,"end":9,"bold":true,"underline":true},{"start":10,"end":13,"italic":true}
        ])
    );
    assert_eq!(line["meta"]["voice"], "pickup");
    assert_eq!(line["meta"]["translations"]["fr"]["status"], "review");
    let choice = &applied["project"]["scenes"][0]["choices"][0];
    assert_eq!(choice["label"], preview["lines"][0]["text"]);
    assert_eq!(choice["translations"]["de"]["status"], "review");
    let after = read(&mut store, "reviewList");
    assert_eq!(after["version"], 6);
    for thread in after["threads"].as_array().unwrap() {
        assert_eq!(thread["version"], 2);
        assert_eq!(thread["suggestion"]["revision"], 3);
        assert_eq!(thread["resolved"], true);
        assert_eq!(thread["events"][1]["action"], "accept");
        assert_eq!(thread["events"][1]["author"], "Editor");
    }
    let mut later = applied["project"].clone();
    later["title"] = json!("Tomorrow");
    let latest = save(&mut store, later);
    assert_eq!(
        store.call("reviewUpdate", command.clone()).unwrap(),
        applied
    );
    let mut tampered = command;
    tampered["items"].as_array_mut().unwrap().pop();
    reject(&mut store, "reviewUpdate", tampered, "conflict");
    assert_eq!(read(&mut store, "get"), latest);
    assert_eq!(read(&mut store, "reviewList")["version"], 6);
}

#[test]
fn reject_ambiguous_stale_or_invalid_batches_before_any_decision() {
    let mut store = setup();
    for at in [
        segment(0, 1),
        segment(2, 4),
        quote(),
        anchor("block", "line"),
        anchor("choice", "go"),
        anchor("choice", "go"),
    ] {
        store.call("reviewCreate", suggest(at, "The")).unwrap();
    }
    let p = read(&mut store, "get");
    let pending = read(&mut store, "reviewList");
    for (items, code) in [
        (batch(1, &[]), "invalid"),
        (batch(1, &[1; 129]), "invalid"),
        (batch(1, &[1, 1]), "invalid"),
        (batch(1, &[2, 3]), "conflict"),
        (batch(1, &[4, 1]), "conflict"),
        (batch(1, &[1, 5, 6]), "conflict"),
        (batch(2, &[1, 2]), "conflict"),
        (
            json!({"id":"p","revision":1,"items":[{"threadId":1,"version":1,"text":"Injected"}]}),
            "invalid",
        ),
    ] {
        reject(&mut store, "reviewBatchPreview", items.clone(), code);
        reject(&mut store, "reviewUpdate", decide_batch(items), code);
    }
    assert_eq!(read(&mut store, "get"), p);
    assert_eq!(read(&mut store, "reviewList"), pending);
    let request = batch(1, &[1, 2]);
    store.call("reviewBatchPreview", request.clone()).unwrap();
    store.call("reviewReply",json!({"id":"p","threadId":2,"author":"Writer","requestId":Uuid::new_v4().to_string(),"body":"Please wait."})).unwrap();
    reject(
        &mut store,
        "reviewUpdate",
        decide_batch(request),
        "conflict",
    );
    let mut changed = p;
    changed["scenes"][0]["blocks"][1]["speaker"] = json!("b");
    let latest = save(&mut store, changed);
    for id in [1, 3, 4] {
        reject(
            &mut store,
            "reviewUpdate",
            decide_batch(batch(2, &[5, id])),
            "conflict",
        );
    }
    assert_eq!(read(&mut store, "get"), latest);
    assert_eq!(read(&mut store, "reviewList")["version"], 7);
}

#[test]
fn adjacent_changes_cannot_erase_the_entire_paragraph_or_cancel_out() {
    for words in [["", ""], ["You ", "think?"]] {
        let mut store = setup();
        for (i, (a, b)) in [(0, 3), (3, 10)].into_iter().enumerate() {
            let mut at = segment(a, b);
            at["targetId"] = json!("other");
            store.call("reviewCreate", suggest(at, words[i])).unwrap();
        }
        reject(
            &mut store,
            "reviewUpdate",
            decide_batch(batch(1, &[2, 1])),
            "invalid",
        );
        assert_eq!(read(&mut store, "reviewList")["version"], 2);
    }
}

#[test]
fn failing_the_second_event_rolls_back_the_batch_including_the_first_receipt() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("workspace.sqlite3");
    let mut store = Store::open(&path).unwrap();
    let original = save(&mut store, script());
    for (at, text) in [(segment(0, 1), "The"), (segment(1, 4), " night")] {
        store.call("reviewCreate", suggest(at, text)).unwrap();
    }
    let before = read(&mut store, "reviewList");
    let request = decide_batch(batch(1, &[1, 2]));
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_second BEFORE INSERT ON review_events WHEN NEW.version=4
        BEGIN SELECT RAISE(ABORT, 'Second event failure'); END;",
    )
    .unwrap();
    reject(&mut store, "reviewUpdate", request.clone(), "storage");
    assert_eq!(read(&mut store, "get"), original);
    assert_eq!(read(&mut store, "reviewList"), before);
    assert_eq!(read(&mut store, "history").as_array().unwrap().len(), 1);
    db.execute_batch("DROP TRIGGER reject_second;").unwrap();
    let accepted = store.call("reviewUpdate", request).unwrap();
    assert_eq!(
        accepted["project"]["scenes"][0]["blocks"][1]["text"],
        "The night bright sky."
    );
    assert_eq!(read(&mut store, "reviewList")["version"], 4);
}

fn paged(mut at: Value, revision: i64) -> Value {
    at["position"] = json!(0);
    at["revision"] = json!(revision);
    at
}

#[test]
fn proposals_follow_moved_lines_across_growth_and_original_receipts_survive_compaction() {
    let mut store = setup();
    store
        .call("reviewCreate", suggest(segment(2, 4), "blue"))
        .unwrap();
    let mut project = read(&mut store, "get");
    let line = project["scenes"][0]["blocks"]
        .as_array_mut()
        .unwrap()
        .remove(1);
    project["scenes"][1]["blocks"] = json!([line]);
    store
        .call(
            "expandScript",
            json!({"id":"p","revision":1,"project":project}),
        )
        .unwrap();
    let mut second = paged(segment(5, 11), 2);
    second["sceneId"] = json!("boat");
    second["position"] = json!(1);
    store
        .call("reviewCreate", suggest(second, "evening"))
        .unwrap();
    store
        .call(
            "reviewCreate",
            suggest(paged(anchor("choice", "go"), 2), "Wait here"),
        )
        .unwrap();
    let request = batch(2, &[3, 1, 2]);
    let preview = store.call("reviewBatchPreview", request.clone()).unwrap();
    assert_eq!(
        preview,
        json!({"revision":2,"lines":[
            {"sceneId":"dock","kind":"choice","targetId":"go","text":"Wait here"},
            {"sceneId":"boat","kind":"block","targetId":"line","text":"A blue evening sky."}
        ]})
    );
    let command = decide_batch(request);
    let result = store.call("reviewUpdate", command.clone()).unwrap();
    assert_eq!(result["threadId"], 3);
    assert_eq!(result["paged"]["revision"], 3);
    assert!(result.get("project").is_none());
    let after = read(&mut store, "reviewList");
    assert_eq!(after["version"], 6);
    let edited = store
        .call(
            "reviewList",
            json!({"id":"p","overview":{"status":"all","scope":"edited"}}),
        )
        .unwrap();
    assert_eq!(edited["overview"]["matches"], 0);
    let full = store
        .call("compactScript", json!({"id":"p","revision":3}))
        .unwrap();
    assert_eq!(
        full["scenes"][1]["blocks"][0]["text"],
        "A blue evening sky."
    );
    assert_eq!(full["scenes"][1]["blocks"][0]["meta"]["voice"], "pickup");
    assert_eq!(
        full["scenes"][0]["choices"][0]["translations"]["de"]["status"],
        "review"
    );
    assert_eq!(store.call("reviewUpdate", command).unwrap(), result);
    assert_eq!(read(&mut store, "reviewList")["version"], 6);
    let history = read(&mut store, "history");
    assert_eq!(history[1]["operation"], "suggestion");
    assert_eq!(history[1]["sourceRevision"], 2);
}

#[test]
fn paged_anchor_survives_a_move_and_a_return_to_full_but_not_speaker_or_target_changes() {
    for case in ["speaker", "destination", "move", "compact"] {
        let mut store = Store::open(":memory:").unwrap();
        let data = script();
        store
            .call("createPagedScript", json!({"project":data}))
            .unwrap();
        let at = if case == "destination" {
            anchor("choice", "go")
        } else {
            quote()
        };
        store
            .call("reviewCreate", suggest(paged(at, 1), "clear"))
            .unwrap();
        if case == "compact" {
            store
                .call("compactScript", json!({"id":"p","revision":1}))
                .unwrap();
            let saved = store.call("reviewUpdate", accept(1, 2)).unwrap();
            assert_eq!(
                saved["project"]["scenes"][0]["blocks"][1]["text"],
                "A clear sky."
            );
            continue;
        }
        if case == "move" {
            store.call("placeScriptScene",json!({"id":"p","revision":1,"anchorId":"boat","before":false,"change":{"move":"dock"}})).unwrap();
            let cmd = accept(1, 2);
            let accepted = store.call("reviewUpdate", cmd.clone()).unwrap();
            assert_eq!(store.call("reviewUpdate", cmd).unwrap(), accepted);
            let dock = store
                .call(
                    "scriptScene",
                    json!({"id":"p","revision":3,"sceneId":"dock","position":1}),
                )
                .unwrap();
            assert_eq!(dock["scene"]["blocks"][1]["text"], "A clear sky.");
            assert_eq!(read(&mut store, "history")[0]["sourceRevision"], 1);
        } else {
            let mut scene = data["scenes"][0].clone();
            if case == "speaker" {
                scene["blocks"][1]["speaker"] = json!("b");
            } else {
                scene["choices"][0]["target"] = json!("dock");
            }
            store
                .call(
                    "saveScenes",
                    json!({"id":"p","revision":1,"scenes":[scene]}),
                )
                .unwrap();
            reject(&mut store, "reviewBatchPreview", batch(2, &[1]), "conflict");
            reject(&mut store, "reviewUpdate", accept(1, 2), "conflict");
            assert_eq!(read(&mut store, "reviewList")["version"], 1);
            store.call("reviewUpdate", update("decline", 1)).unwrap();
            assert_eq!(read(&mut store, "reviewList")["revision"], 2);
        }
    }
}

#[test]
fn paged_batches_roll_back_script_decisions_and_receipts_on_late_failure() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("workspace.sqlite3");
    let mut store = Store::open(&path).unwrap();
    store
        .call("createPagedScript", json!({"project":script()}))
        .unwrap();
    for (at, text) in [
        (segment(0, 1), "The"),
        (segment(1, 4), " night"),
        (segment(2, 4), "sun"),
    ] {
        store
            .call("reviewCreate", suggest(paged(at, 1), text))
            .unwrap();
    }
    let before = read(&mut store, "reviewList");
    reject(
        &mut store,
        "reviewUpdate",
        decide_batch(batch(1, &[2, 3])),
        "conflict",
    );
    let cmd = decide_batch(batch(1, &[1, 2]));
    let db = Connection::open(&path).unwrap();
    db.execute_batch(
        "CREATE TRIGGER reject_second BEFORE INSERT ON review_events WHEN NEW.version=5
        BEGIN SELECT RAISE(ABORT,'Second event failure'); END;",
    )
    .unwrap();
    reject(&mut store, "reviewUpdate", cmd.clone(), "storage");
    assert_eq!(read(&mut store, "reviewList"), before);
    assert_eq!(read(&mut store, "history").as_array().unwrap().len(), 1);
    db.execute_batch("DROP TRIGGER reject_second;").unwrap();
    let applied = store.call("reviewUpdate", cmd.clone()).unwrap();
    assert_eq!(applied["paged"]["revision"], 2);
    assert_eq!(store.call("reviewUpdate", cmd).unwrap(), applied);
    assert_eq!(read(&mut store, "reviewList")["version"], 5);
}

#[test]
fn paged_reviewers_propose_but_only_authorized_writers_can_publish_or_replay() {
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let users = [
        account("Owner", Role::Editor),
        account("Writer", Role::Editor),
        account("Sam", Role::Reviewer),
        account("Admin", Role::Admin),
    ];
    let mut call = |actor: usize, action: &str, payload: Value| {
        store.managed_call(&users[actor], &users, action, payload)
    };
    call(0, "createPagedScript", json!({"project":script()})).unwrap();
    let grant = |version, access: &str| json!({"id":"p","version":version,"owner":"Owner","members":[{"username":"Writer","access":access},{"username":"Sam","access":"reviewer"}]});
    call(0, "updateProjectAccess", grant(1, "editor")).unwrap();
    call(2, "reviewCreate", suggest(paged(quote(), 1), "clear")).unwrap();
    let cmd = accept(1, 1);
    assert_eq!(
        call(2, "reviewUpdate", cmd.clone()).unwrap_err().code(),
        "forbidden"
    );
    assert_eq!(
        call(2, "reviewBatchPreview", batch(1, &[1]))
            .unwrap_err()
            .code(),
        "forbidden"
    );
    call(
        1,
        "updateSceneReservation",
        json!({"id":"p","sceneId":"dock","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    assert_eq!(
        call(0, "reviewUpdate", cmd.clone()).unwrap_err().code(),
        "sceneReserved"
    );
    let saved = call(1, "reviewUpdate", cmd.clone()).unwrap();
    assert_eq!(saved["paged"]["revision"], 2);
    assert_eq!(
        call(0, "reviewUpdate", cmd.clone()).unwrap_err().code(),
        "conflict"
    );
    call(0, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    assert_eq!(
        call(1, "reviewUpdate", cmd).unwrap_err().code(),
        "forbidden"
    );
}

#[test]
fn filtered_proposals_keep_passage_order_and_approval_context_without_other_script_data() {
    let mut store = setup();
    let mut project = read(&mut store, "get");
    project["scenes"][0]["notes"] = json!("Invisible notes");
    store
        .call(
            "expandScript",
            json!({"id":"p","revision":1,"project":project}),
        )
        .unwrap();
    let mut first = suggest(paged(anchor("block", "cue"), 2), "(softly)");
    first["priority"] = json!("high");
    store.call("reviewCreate", first).unwrap();
    store
        .call(
            "reviewCreate",
            suggest(paged(anchor("choice", "go"), 2), "Head inside"),
        )
        .unwrap();
    let mut comment = suggest(paged(anchor("block", "other"), 2), "Ordinary");
    comment.as_object_mut().unwrap().remove("suggestion");
    comment["body"] = json!("Ordinary comment");
    store.call("reviewCreate", comment).unwrap();
    store.call("reviewReply",json!({"id":"p","threadId":1,"author":"Sam","body":"Lower voice","requestId":Uuid::new_v4().to_string()})).unwrap();
    let overview = store
        .call("reviewList", json!({"id":"p","overview":{}}))
        .unwrap();
    assert_eq!(overview["overview"]["pending"], 2);
    assert_eq!(overview["overview"]["matches"], 3);
    assert!(overview.get("context").is_none());
    let pending = store
        .call(
            "reviewList",
            json!({"id":"p","proposals":{"status":"high","query":"voice","offset":40}}),
        )
        .unwrap();
    let threads = pending["threads"].as_array().unwrap();
    assert_eq!(threads.len(), 1);
    assert_eq!(threads[0]["events"][1]["body"], "Lower voice");
    let context = &pending["context"];
    assert_eq!(context["scenes"].as_array().unwrap().len(), 1);
    assert_eq!(context["characters"], json!([{"id":"a","name":"Ari"}]));
    let scene = &context["scenes"][0];
    assert_eq!(scene["choices"], json!([]));
    let blocks = scene["blocks"].as_array().unwrap();
    assert_eq!(blocks.len(), 2);
    assert_eq!(blocks[0]["text"], "(quietly)");
    assert_eq!(blocks[1]["text"], "");
    assert_eq!(blocks[1]["meta"]["voice"], "recorded");
    assert_eq!(
        blocks[1]["meta"]["translations"],
        json!({"fr":{"status":"final"}})
    );
    let encoded = pending.to_string();
    for secret in [
        "You think?",
        "Ordinary comment",
        "Invisible notes",
        "With wonder",
        "Le ciel",
        "bright sky",
        "Head inside",
        "Bleiben",
    ] {
        assert!(!encoded.contains(secret), "{secret}");
    }
    let unchanged = store
        .call(
            "reviewList",
            json!({"id":"p","proposals":{},"since":pending["version"]}),
        )
        .unwrap();
    assert_eq!(unchanged, json!({"version":4,"revision":2}));
    for extra in [
        json!({"sceneId":"dock"}),
        json!({"overview":{}}),
        json!({"includeThread":1}),
    ] {
        let mut req = extra;
        req["id"] = json!("p");
        req["proposals"] = json!({});
        reject(&mut store, "reviewList", req, "invalid");
    }
}

#[test]
fn proposal_scope_follows_moved_paragraphs_and_excludes_decided_threads() {
    let mut store = setup();
    store
        .call("reviewCreate", suggest(quote(), "blue"))
        .unwrap();
    store
        .call("reviewCreate", suggest(anchor("choice", "go"), "Leave"))
        .unwrap();
    store
        .call("reviewCreate", suggest(anchor("block", "other"), "Do you?"))
        .unwrap();
    let mut p = read(&mut store, "get");
    let line = p["scenes"][0]["blocks"].as_array_mut().unwrap().remove(1);
    p["scenes"][1]["blocks"] = json!([line]);
    p["scenes"][0]["blocks"].as_array_mut().unwrap().pop();
    store
        .call("expandScript", json!({"id":"p","revision":1,"project":p}))
        .unwrap();
    let q = json!({"id":"p","proposals":{"scope":"suggestions"}});
    let all = store.call("reviewList", q.clone()).unwrap();
    assert_eq!(all["threads"].as_array().unwrap().len(), 3);
    let scenes = all["context"]["scenes"].as_array().unwrap();
    assert_eq!(scenes.len(), 2);
    assert_eq!(
        scenes[0]["choices"][0]["translations"],
        json!({"de":{"status":"final"}})
    );
    assert_eq!(scenes[1]["id"], "boat");
    assert_eq!(scenes[1]["blocks"][0]["id"], "line");
    assert_eq!(
        scenes[1]["blocks"][0]["emphasis"].as_array().unwrap().len(),
        4
    );
    let moved = store
        .call(
            "reviewList",
            json!({"id":"p","proposals":{"scope":"moved"}}),
        )
        .unwrap();
    assert_eq!(moved["threads"].as_array().unwrap().len(), 1);
    assert_eq!(moved["threads"][0]["id"], 1);
    assert_eq!(moved["context"]["scenes"][0]["id"], "boat");
    store
        .call("reviewUpdate", decide_batch(batch(2, &[1, 2])))
        .unwrap();
    let left = store.call("reviewList", q).unwrap();
    assert_eq!(left["threads"].as_array().unwrap().len(), 1);
    assert_eq!(left["threads"][0]["id"], 3);
    assert_eq!(left["context"]["scenes"], json!([]));
}
