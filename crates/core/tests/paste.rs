use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

fn sample() -> Value {
    json!({
        "id":"film","title":"Cloud Fleet","titlePage":{"authors":"Writer"},"revision":0,"updatedAt":0,
        "characters":[
            {"id":"a","name":"Maëlle","description":"","color":"#999999","profile":{"aliases":"Watcher; North, Maëlle"}},
            {"id":"b","name":"Sky","description":"","color":"#fcfcfc","profile":{"aliases":"Pilot, WATCHER"}}],
        "startSceneId":"two",
        "scenes":[
            {"id":"one","title":"At home","productionNumber":"01A","section":"Town","heading":"INT. HOUSE","synopsis":"Quiet","notes":"Keep","status":"final",
             "blocks":[
                {"id":"action","kind":"action","text":"Haze.","speaker":""},
                {"id":"cue","kind":"parenthetical","text":"(quietly)","speaker":"b"},
                {"id":"words","kind":"dialogue","text":"Where?","speaker":"b","timing":{"durationMs":1800},
                 "meta":{"direction":"Close","voice":"recorded","translations":{"de":{"text":"Wo?","status":"final"},"es":{"text":"¿Dónde?","status":"draft"}}}}],
             "choices":[{"id":"go","label":"Stay","target":"two","condition":"home","effect":"!gone"}]},
            {"id":"two","title":"Window","heading":"","synopsis":"","notes":"","status":"draft",
             "blocks":[{"id":"far","kind":"action","text":"Dawn.","speaker":""}],"choices":[]}
        ],
        "outline":[{"type":"group","id":"act","kind":"act","title":"First act","summary":"","children":[
          {"type":"group","id":"room","kind":"folder","title":"Room","summary":"Arrival","children":[{"type":"scene","id":"one"}]},
          {"type":"scene","id":"two"}]}]
    })
}

fn setup(project: Value) -> Store {
    let mut store = Store::open(":memory:").unwrap();
    store.call("save", json!({"project":project})).unwrap();
    store
}

fn input(format: &str, text: &str) -> Value {
    json!({"id":"film","revision":1,"sceneId":"one","position":"append","format":format,"text":text})
}

fn issues(preview: &Value, code: &str) -> bool {
    preview["issues"]
        .as_array()
        .unwrap()
        .iter()
        .any(|issue| issue["code"] == code)
}

fn preview(store: &mut Store, request: &Value) -> Value {
    store.call("pastePreview", request.clone()).unwrap()
}

fn head(store: &mut Store) -> Value {
    store.call("get", json!({"id":"film"})).unwrap()
}

fn invalid(store: &mut Store, request: &Value) {
    assert_eq!(
        store
            .call("pasteApply", request.clone())
            .unwrap_err()
            .code(),
        "invalid"
    );
}

#[test]
fn plain_cues_match_canonically_and_alias_collisions_require_an_explicit_choice() {
    let mut store = setup(sample());
    let mut request = input(
        "plain",
        "\u{feff}MAE\u{308}LLE (V.O.): (softly) Stay.\r\nWatcher: Not now.\rNew Voice: The bell.\n new   voice: We wait.\nNorth: Good.\nCUT TO:\n12:30\nhttps://example.org\n  [unknown]  ",
    );
    let p = preview(&mut store, &request);
    assert_eq!(p, preview(&mut store, &request));
    assert_eq!(p["head"], 1);
    assert_eq!(p["mode"], "blocks");
    assert_eq!(p["canApply"], false);
    assert_eq!(p["issues"], json!([{"code":"ambiguous","cue":1}]));
    assert_eq!(p["cast"][0]["count"], 3);
    assert_eq!(
        p["cast"][0]["selected"],
        json!({"mode":"existing","characterId":"a"})
    );
    assert_eq!(p["cast"][0]["candidates"], json!(["a"]));
    assert_eq!(p["cast"][1]["candidates"], json!(["a", "b"]));
    assert!(p["cast"][1].get("selected").is_none());
    assert_eq!(p["cast"][2]["count"], 2);
    assert_eq!(
        p["cast"][2]["selected"],
        json!({"mode":"new","name":"New Voice"})
    );
    assert_eq!(p["cast"][3]["selected"]["characterId"], "a");
    let blocks = &p["scenes"][0]["blocks"];
    assert_eq!(
        blocks[0],
        json!({"kind":"parenthetical","text":"(V.O.)","pageBreakBefore":false,"cue":0})
    );
    assert_eq!(blocks[1]["text"], "(softly)");
    assert_eq!(blocks[2]["text"], "Stay.");
    assert_eq!(blocks[7]["kind"], "transition");
    for (i, text) in ["12:30", "https://example.org", "  [unknown]  "]
        .iter()
        .enumerate()
    {
        assert_eq!(blocks[8 + i]["kind"], "action");
        assert_eq!(blocks[8 + i]["text"], *text);
    }
    invalid(&mut store, &request);
    request["mode"] = json!("blocks");
    request["cast"] = json!([{"cue":1,"mode":"none"}]);
    let p = preview(&mut store, &request);
    assert_eq!(p["canApply"], true);
    assert!(issues(&p, "unassigned"));
    invalid(&mut store, &request);
    assert_eq!(head(&mut store)["revision"], 1);
    request["cast"] = json!([{"cue":1,"mode":"none"},{"cue":3,"mode":"existing","characterId":"a"},
        {"cue":0,"mode":"existing","characterId":"a"},{"cue":2,"mode":"new","name":"Visitor"}]);
    let old = head(&mut store);
    let next = store.call("pasteApply", request).unwrap();
    assert_eq!(next["revision"], 2);
    assert_eq!(next["characters"].as_array().unwrap().len(), 3);
    assert_eq!(next["characters"][2]["name"], "Visitor");
    let b = &next["scenes"][0]["blocks"];
    assert_eq!(b[3]["speaker"], "a");
    assert_eq!(b[6]["speaker"], "");
    assert_eq!(b[7]["speaker"], next["characters"][2]["id"]);
    assert_eq!(b[8]["speaker"], b[7]["speaker"]);
    assert_eq!(b[7]["meta"]["status"], "draft");
    assert_eq!(next["scenes"][0]["choices"], old["scenes"][0]["choices"]);
    assert_eq!(
        next["scenes"][0]["blocks"][2],
        old["scenes"][0]["blocks"][2]
    );
    assert_eq!(
        store
            .call("get", json!({"id":"film","revision":1}))
            .unwrap(),
        old
    );
    assert_eq!(
        store
            .call("history", json!({"id":"film"}))
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        2
    );
}

#[test]
fn merged_context_deapproves_only_the_impacted_dialogue_and_preserves_delivery_data() {
    for (position, block) in [("before", "words"), ("after", "cue")] {
        let mut store = setup(sample());
        let mut request = input("plain", "He looks out.");
        request["mode"] = json!("blocks");
        request["position"] = json!(position);
        request["blockId"] = json!(block);
        let p = preview(&mut store, &request);
        assert!(issues(&p, "approvals"));
        assert_eq!(p["affectedIds"], json!(["words"]));
        let next = store.call("pasteApply", request).unwrap();
        let scene = &next["scenes"][0];
        assert_eq!(scene["status"], "final");
        assert_eq!(scene["blocks"][2]["text"], "He looks out.");
        let line = &scene["blocks"][3];
        assert_eq!(line["id"], "words");
        assert_eq!(line["timing"]["durationMs"], 1800);
        assert_eq!(line["meta"]["status"], "review");
        assert_eq!(line["meta"]["voice"], "pickup");
        assert_eq!(line["meta"]["direction"], "Close");
        assert_eq!(line["meta"]["translations"]["de"]["status"], "review");
        assert_eq!(line["meta"]["translations"]["es"]["status"], "draft");
    }
    let mut store = setup(sample());
    let mut request = input("plain", "(quietly)");
    request["position"] = json!("before");
    request["blockId"] = json!("words");
    request["mode"] = json!("blocks");
    assert_eq!(preview(&mut store, &request)["affectedIds"], json!([]));
    let old = head(&mut store);
    let next = store.call("pasteApply", request).unwrap();
    assert_eq!(
        next["scenes"][0]["blocks"][3],
        old["scenes"][0]["blocks"][2]
    );
}

#[test]
fn fountain_uses_sibling_insertion_preserving_all_old_ids_branches_and_issued_numbers() {
    let mut store = setup(sample());
    let mut request = input(
        "fountain",
        "Title: Outside\nContact: keep private\n\n===\n\nINT. ROOM #01a#\n\n= The arrival\n\n[[Camera note]]\n\n@Pilot (O.S.)\nStay.\n\nEXT. YARD #06#\n\n!Wind.",
    );
    let p = preview(&mut store, &request);
    assert_eq!(p["mode"], "scenes");
    assert!(issues(&p, "titlePage") && issues(&p, "number") && issues(&p, "detached"));
    assert!(!p.to_string().contains("keep private"));
    assert_eq!(p["scenes"][0]["pageBreakBefore"], true);
    assert_eq!(p["scenes"][0]["notes"], "Camera note");
    assert_eq!(p["scenes"][0]["synopsis"], "The arrival");
    assert_eq!(p["scenes"][0]["choices"], 1);
    assert_eq!(p["scenes"][1]["choices"], 0);
    assert_eq!(p["scenes"][0]["blocks"][0]["text"], "(O.S.)");
    assert_eq!(p["cast"][0]["selected"]["characterId"], "b");
    request["mode"] = json!("blocks");
    request["cast"] = json!([{"cue":0,"mode":"existing","characterId":"b"}]);
    let blocked = preview(&mut store, &request);
    assert!(issues(&blocked, "headed") && !blocked["canApply"].as_bool().unwrap());
    invalid(&mut store, &request);
    request["mode"] = json!("scenes");
    invalid(&mut store, &request);
    request["stripNumbers"] = json!(true);
    let p = preview(&mut store, &request);
    assert_eq!(p["canApply"], true);
    assert!(issues(&p, "stripped"));
    assert!(p["scenes"][0].get("productionNumber").is_none());
    let before = head(&mut store);
    let next = store.call("pasteApply", request).unwrap();
    assert_eq!(next["scenes"][0], before["scenes"][0]);
    assert_eq!(next["scenes"][3], before["scenes"][1]);
    assert_eq!(
        next["scenes"][1]["choices"][0]["target"],
        next["scenes"][2]["id"]
    );
    assert_eq!(next["scenes"][2]["choices"], json!([]));
    assert_eq!(next["scenes"][1]["blocks"][1]["speaker"], "b");
    assert!(next["scenes"][1].get("productionNumber").is_none());
    assert_eq!(next["scenes"][0]["productionNumber"], "01A");
    assert_eq!(next["startSceneId"], "two");
    assert_eq!(next["titlePage"], before["titlePage"]);
    let siblings = &next["outline"][0]["children"][0]["children"];
    for i in 0..3 {
        assert_eq!(siblings[i]["id"], next["scenes"][i]["id"]);
    }
    assert_eq!(next["outline"][0]["children"][1]["id"], "two");
    let restored = store
        .call(
            "restore",
            json!({"id":"film","revision":2,"fromRevision":1}),
        )
        .unwrap();
    assert_eq!(restored["scenes"], before["scenes"]);
    assert_eq!(restored["outline"], before["outline"]);
}

#[test]
fn fdx_preserves_headings_notes_and_page_breaks_without_title_or_hidden_content() {
    let mut store = setup(sample());
    let mut request = input(
        "fdx",
        r#"<FinalDraft><TitlePage><Content><Paragraph Type="Title"><Text>Private cover</Text></Paragraph></Content></TitlePage><Content>
       <Paragraph Type="Scene Heading" Number="03"><Text>INT. SHIP</Text><SceneProperties Title="Sea"><Summary><Paragraph><Text>Fog.</Text></Paragraph></Summary></SceneProperties></Paragraph>
       <Paragraph Type="Character" StartsNewPage="Yes"><Text>Sky</Text></Paragraph>
       <Paragraph Type="Dialogue"><Text>Late </Text><Text>again.</Text><ScriptNote><Paragraph><Text>Wait.</Text></Paragraph></ScriptNote></Paragraph>
       <Paragraph Type="Omitted Scene" Number="04"><Text>Private heading</Text></Paragraph>
       <Paragraph Type="Dialogue"><Text>Private speech</Text></Paragraph>
       </Content></FinalDraft>"#,
    );
    let p = preview(&mut store, &request);
    assert_eq!(p["mode"], "scenes");
    assert!(issues(&p, "titlePage"));
    assert!(!p.to_string().contains("Private"));
    assert_eq!(p["scenes"][0]["title"], "Sea");
    assert_eq!(p["scenes"][0]["notes"], "Wait.");
    assert_eq!(p["scenes"][0]["synopsis"], "Fog.");
    assert_eq!(p["scenes"][0]["blocks"][0]["pageBreakBefore"], true);
    assert_eq!(p["scenes"][0]["blocks"][0]["text"], "Late again.");
    request["stripNumbers"] = json!(true);
    request["mode"] = json!("scenes");
    request["cast"] = json!([{"cue":0,"mode":"existing","characterId":"b"}]);
    let next = store.call("pasteApply", request).unwrap();
    assert_eq!(next["scenes"][2]["omitted"], true);
    assert_eq!(next["scenes"][2]["productionNumber"], "04");
    assert_eq!(next["scenes"][2]["blocks"], json!([]));
}

#[test]
fn corrections_are_per_fragment_and_leave_inactive_cue_indexes_stable() {
    let mut store = setup(sample());
    let mut request = input("plain", "Watcher: Wrong.\nFog.\nErin: Hello.\nOne.\nTwo.");
    request["edits"] = json!([
        {"scene":0,"block":0,"kind":"transition","text":"FADE OUT."},
        {"scene":0,"block":1,"kind":"dialogue","text":"Mist.","characterId":"b"},
        {"scene":0,"block":3,"kind":"parenthetical","text":"(softly)","cue":1},
        {"scene":0,"block":4,"kind":"dialogue","text":"Who?"}
    ]);
    let p = preview(&mut store, &request);
    assert!(issues(&p, "unassigned"));
    assert_eq!(p["canApply"], true);
    assert_eq!(p["cast"].as_array().unwrap().len(), 1);
    assert_eq!(p["cast"][0]["cue"], 1);
    assert_eq!(p["cast"][0]["count"], 2);
    let lines = &p["scenes"][0]["blocks"];
    assert_eq!(lines[1]["characterId"], "b");
    assert!(lines[1].get("cue").is_none());
    assert_eq!(lines[3]["cue"], 1);
    request["mode"] = json!("blocks");
    request["cast"] = json!([{"cue":0,"mode":"new"},{"cue":1,"mode":"new","name":"Echo"}]);
    let next = store.call("pasteApply", request).unwrap();
    assert_eq!(next["characters"].as_array().unwrap().len(), 3);
    let blocks = &next["scenes"][0]["blocks"];
    assert_eq!(blocks[3]["kind"], "transition");
    assert_eq!(blocks[3]["speaker"], "");
    assert_eq!(blocks[4]["speaker"], "b");
    assert_eq!(blocks[5]["speaker"], next["characters"][2]["id"]);
    assert_eq!(blocks[6]["speaker"], blocks[5]["speaker"]);
    assert_eq!(blocks[7]["speaker"], "");
}

#[test]
fn legacy_sections_survive_heading_free_new_scenes_and_multiscene_plain_scripts() {
    let mut project = sample();
    project.as_object_mut().unwrap().remove("outline");
    let mut store = setup(project);
    let mut request = input("plain", "He sits.");
    request["mode"] = json!("scenes");
    let p = preview(&mut store, &request);
    assert_eq!(p["scenes"][0]["title"], "Scene 1");
    let after = store.call("pasteApply", request).unwrap();
    assert!(after.get("outline").is_none());
    assert_eq!(after["scenes"][1]["section"], "Town");
    let mut request = input(
        "plain",
        "INT. TAXI #007#\nSky: Wait.\n===\nEXT. SHOP\n(beat)\n北：Now.",
    );
    request["revision"] = json!(2);
    let p = preview(&mut store, &request);
    assert_eq!(p["mode"], "scenes");
    assert_eq!(p["scenes"][0]["productionNumber"], "007");
    assert_eq!(p["scenes"][1]["pageBreakBefore"], true);
    assert_eq!(p["scenes"][1]["blocks"][1]["text"], "Now.");
    assert_eq!(p["cast"][1]["name"], "北");
}

#[test]
fn preview_flags_empty_metadata_omissions_and_duplicate_numbers_in_one_fragment() {
    let mut project = sample();
    project["scenes"][0]["omitted"] = json!(true);
    let mut store = setup(project);
    let p = preview(&mut store, &input("plain", " "));
    assert!(issues(&p, "empty"));
    let mut request = input("fountain", "!Word.\n\n[[Note]]");
    let p = preview(&mut store, &request);
    assert!(issues(&p, "metadata"));
    assert!(issues(&p, "omittedTarget"));
    request["mode"] = json!("blocks");
    invalid(&mut store, &request);
    let mut request = input("plain", "INT. SHIP #04a#\nEXT. PIER #04A#");
    let p = preview(&mut store, &request);
    assert!(issues(&p, "number"));
    assert_eq!(p["canApply"], false);
    request["mode"] = json!("scenes");
    invalid(&mut store, &request);
    request["text"] = json!("OMITTED #01A#");
    request["stripNumbers"] = json!(true);
    let p = preview(&mut store, &request);
    assert!(issues(&p, "number"));
    invalid(&mut store, &request);
    assert_eq!(head(&mut store)["revision"], 1);
}

#[test]
fn malformed_or_spoofed_assignments_never_write_a_partial_revision() {
    let mut store = setup(sample());
    let mut request = input("plain", "Pilot: Stay.");
    request["mode"] = json!("blocks");
    request["cast"] = json!([{"cue":0,"mode":"new","name":"Rain"}]);
    let edit = json!({"scene":0,"block":0,"kind":"dialogue","text":"Clouds."});
    for patch in [
        json!({"revision":1,"sceneId":"unknown"}),
        json!({"position":"before"}),
        json!({"position":"after","blockId":"far"}),
        json!({"title":"Hacked"}),
        json!({"project":sample()}),
        json!({"format":"json"}),
        json!({"text":"No\u{0}way."}),
        json!({"format":"fdx","text":"<!DOCTYPE FinalDraft><FinalDraft><Content></Content></FinalDraft>"}),
        json!({"format":"fountain","text":"/* open"}),
        json!({"cast":[{"cue":1,"mode":"new"}]}),
        json!({"cast":[{"cue":0,"mode":"new","name":"  "}]}),
        json!({"cast":[{"cue":0,"mode":"none"},{"cue":0,"mode":"new"}]}),
        json!({"cast":[{"cue":0,"mode":"existing","characterId":"unknown"}]}),
        json!({"cast":[{"cue":0,"mode":"new","characterId":"b"}]}),
        json!({"cast":[{"cue":0,"mode":"none","name":"Ignore"}]}),
        json!({"edits":[edit,edit]}),
        json!({"edits":[{"scene":1,"block":0,"kind":"dialogue","text":"Oops."}]}),
        json!({"edits":[{"scene":0,"block":1,"kind":"dialogue","text":"Oops."}]}),
        json!({"edits":[{"scene":0,"block":0,"kind":"dialogue","text":"Oops.","cue":3}]}),
        json!({"edits":[{"scene":0,"block":0,"kind":"dialogue","text":"Oops.","cue":0,"characterId":"b"}]}),
        json!({"edits":[{"scene":0,"block":0,"kind":"dialogue","text":"Oops.","characterId":"unknown"}]}),
        json!({"edits":[{"scene":0,"block":0,"kind":"parenthetical","text":"Oops.","characterId":"a"}]}),
        json!({"edits":[{"scene":0,"block":0,"kind":"action","text":"Oops.","cue":0}]}),
        json!({"edits":[{"scene":0,"block":0,"kind":"action","text":"x".repeat(65_537)}]}),
    ] {
        let mut candidate = request.clone();
        candidate
            .as_object_mut()
            .unwrap()
            .extend(patch.as_object().unwrap().clone());
        invalid(&mut store, &candidate);
    }
    assert_eq!(head(&mut store)["revision"], 1);
    assert_eq!(head(&mut store)["characters"], sample()["characters"]);
}

#[test]
fn input_and_result_limits_are_distinct_and_large_fragments_keep_order() {
    let mut store = setup(sample());
    let maximum = input("plain", &"Line.\n".repeat(10_000));
    let p = preview(&mut store, &maximum);
    assert_eq!(p["canApply"], true);
    assert_eq!(p["scenes"][0]["blocks"].as_array().unwrap().len(), 10_000);
    for too_large in [
        "Line.\n".repeat(10_001),
        "INT. STATION\n".repeat(1_001),
        "x".repeat(1_048_577),
        (0..501).map(|i| format!("Actor {i}: Line.\n")).collect(),
    ] {
        assert_eq!(
            store
                .call("pastePreview", input("plain", &too_large))
                .unwrap_err()
                .code(),
            "invalid"
        );
    }
    let mut project = sample();
    project["scenes"][1]["notes"] = json!("x".repeat(7_500_000));
    let mut store = setup(project);
    let mut request = input("plain", &"x".repeat(900_000));
    request["mode"] = json!("blocks");
    let p = preview(&mut store, &request);
    assert_eq!(p["canApply"], false);
    assert!(issues(&p, "limit"));
    invalid(&mut store, &request);
    assert_eq!(head(&mut store)["revision"], 1);
}

#[test]
fn concurrent_edits_and_archive_make_both_commands_refuse_stale_data() {
    let tmp = tempfile::tempdir().unwrap();
    let file = tmp.path().join("studio.sqlite");
    let mut writer = Store::open(&file).unwrap();
    let mut editor = Store::open(&file).unwrap();
    writer.call("save", json!({"project":sample()})).unwrap();
    let mut request = input("plain", "Downpour.");
    request["mode"] = json!("blocks");
    assert_eq!(preview(&mut editor, &request)["canApply"], true);
    writer.call("pasteApply", request.clone()).unwrap();
    for action in ["pastePreview", "pasteApply"] {
        assert_eq!(
            editor.call(action, request.clone()).unwrap_err().code(),
            "conflict"
        );
    }
    writer
        .call("archive", json!({"id":"film","revision":2}))
        .unwrap();
    for action in ["pastePreview", "pasteApply"] {
        assert_eq!(
            editor.call(action, request.clone()).unwrap_err().code(),
            "not_found"
        );
    }
}

#[test]
fn shared_and_named_workspaces_recheck_memberships_including_downgrade() {
    let users = [
        ("admin", Role::Admin),
        ("owner", Role::Editor),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [_, owner, writer, reader] = &users;
    let mut store = setup(sample());
    let mut request = input("plain", "Rain.");
    request["mode"] = json!("blocks");
    for action in ["pastePreview", "pasteApply"] {
        assert_eq!(
            store
                .workspace_call(Some(reader), action, request.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        store.workspace_call(None, action, request.clone()).unwrap();
    }
    let mut store = Store::open(":memory:").unwrap();
    store.enable_project_access().unwrap();
    let mut call = |actor: &Account, action: &str, payload: Value| {
        store.managed_call(actor, &users, action, payload)
    };
    call(owner, "save", json!({"project":sample()})).unwrap();
    let grant = |version, access| {
        json!({"id":"film","owner":"owner","version":version,"members":[
            {"username":"writer","access":access},{"username":"reader","access":"reviewer"}
        ]})
    };
    call(owner, "updateProjectAccess", grant(1, "editor")).unwrap();
    call(writer, "pastePreview", request.clone()).unwrap();
    call(owner, "updateProjectAccess", grant(2, "reviewer")).unwrap();
    for actor in [writer, reader] {
        for action in ["pastePreview", "pasteApply"] {
            assert_eq!(
                call(actor, action, request.clone()).unwrap_err().code(),
                "forbidden"
            );
        }
    }
    call(owner, "updateProjectAccess", grant(3, "editor")).unwrap();
    call(writer, "pasteApply", request).unwrap();
    let history = call(writer, "history", json!({"id":"film"})).unwrap();
    assert_eq!(history[0]["author"]["username"], "writer");
}

fn paged() -> Store {
    let mut store = Store::open(":memory:").unwrap();
    store
        .call("createPagedScript", json!({"project":sample()}))
        .unwrap();
    store
}

#[test]
fn speaker_matching_pages_leave_private_profile_text_out_of_the_response() {
    let mut store = Store::open(":memory:").unwrap();
    let mut project = sample();
    project["characters"][0]["description"] = json!("Background");
    project["characters"][0]["profile"]["actor"] = json!("Actor");
    store
        .call("createPagedScript", json!({"project":project}))
        .unwrap();
    let mut request = json!({"id":"film","revision":1,"offset":0,"matching":true});
    let page = store.call("scriptCastTable", request.clone()).unwrap();
    assert_eq!(page["total"], 2);
    assert_eq!(
        page["rows"][0],
        json!({"id":"a","name":"Maëlle","description":"","color":"#999999",
        "profile":{"aliases":"Watcher; North, Maëlle","portrait":""}})
    );
    assert!(page.get("storylines").is_none());
    request["breakdown"] = json!(true);
    assert!(store.call("scriptCastTable", request).is_err());
}

#[test]
fn saved_fragment_preview_matches_full_and_splices_only_reviewed_paragraphs() {
    for position in ["before", "after", "append"] {
        let mut full = setup(sample());
        let mut db = paged();
        let mut request = input("plain", "Watcher: Again.\nNoise.\nGuest: Here.");
        request["position"] = json!(position);
        request["blockId"] = json!(if position == "before" { "words" } else { "cue" });
        let first = db.call("scriptInsertPreview", request.clone()).unwrap();
        assert_eq!(first, preview(&mut full, &request));
        assert!(issues(&first, "ambiguous"));
        assert!(!first.to_string().contains("Wo?"));
        request["mode"] = json!("blocks");
        request["cast"] = json!([{"cue":0,"mode":"existing","characterId":"a"},
            {"cue":1,"mode":"new","name":"Visitor"}]);
        request["edits"] = json!([{"scene":0,"block":1,"kind":"action","text":"Hush."}]);
        let checked = db.call("scriptInsertPreview", request.clone()).unwrap();
        assert_eq!(checked, preview(&mut full, &request));
        assert_eq!(issues(&checked, "approvals"), position != "append");
        assert_eq!(checked["canApply"], true);
        let expected = full.call("pasteApply", request.clone()).unwrap();
        request["requestId"] = json!("5315b81c-90b4-40b5-9265-0716a70bd5e7");
        let saved = db.call("applyScriptInsert", request.clone()).unwrap();
        assert_eq!(saved["sceneId"], "one");
        assert_eq!(saved["revision"], 2);
        assert!(saved.get("scenes").is_none());
        assert_eq!(
            db.call("applyScriptInsert", request.clone()).unwrap(),
            saved
        );
        let mut changed = request.clone();
        changed["text"] = json!("Another insertion");
        assert_eq!(
            db.call("applyScriptInsert", changed).unwrap_err().code(),
            "conflict"
        );
        let restored = db
            .call("compactScript", json!({"id":"film","revision":2}))
            .unwrap();
        assert_eq!(restored["characters"][2]["name"], "Visitor");
        assert_eq!(restored["scenes"][1], expected["scenes"][1]);
        let actual = &restored["scenes"][0]["blocks"];
        let at = if position == "append" { 3 } else { 2 };
        assert_eq!(actual[at]["id"], saved["blockId"]);
        assert_eq!(actual[at]["speaker"], "a");
        assert_eq!(actual[at + 1]["text"], "Hush.");
        assert_eq!(actual[at + 2]["speaker"], restored["characters"][2]["id"]);
        let previous = if position == "append" { 2 } else { 5 };
        assert_eq!(actual[previous], expected["scenes"][0]["blocks"][previous]);
        assert_eq!(
            actual[previous]["meta"]["translations"]["de"]["text"],
            "Wo?"
        );
        assert_eq!(
            db.call("applyScriptInsert", request).unwrap_err().code(),
            "conflict"
        );
    }
}

#[test]
fn paged_insert_checks_numbers_and_preserves_groups_entry_and_translations_through_undo() {
    for (format, text) in [
        (
            "fountain",
            "INT. DOCK - NIGHT #01A#\n\n!Waves.\n\nEXT. PIER - DAY\n\n!Waiting.",
        ),
        (
            "fdx",
            r#"<FinalDraft><Content><Paragraph Type="Scene Heading" Number="01A"><Text>INT. DOCK - NIGHT</Text></Paragraph><Paragraph Type="Action"><Text>Waves.</Text></Paragraph><Paragraph Type="Scene Heading"><Text>EXT. PIER - DAY</Text></Paragraph><Paragraph Type="Action"><Text>Waiting.</Text></Paragraph></Content></FinalDraft>"#,
        ),
    ] {
        let mut full = setup(sample());
        let mut db = paged();
        let mut request = input(format, text);
        request["mode"] = json!("scenes");
        let mut elsewhere = request.clone();
        elsewhere["sceneId"] = json!("two");
        let duplicate = db.call("scriptInsertPreview", elsewhere.clone()).unwrap();
        assert_eq!(duplicate, preview(&mut full, &elsewhere));
        assert!(issues(&duplicate, "number"));
        let blocked = db.call("scriptInsertPreview", request.clone()).unwrap();
        assert_eq!(blocked, preview(&mut full, &request));
        assert!(issues(&blocked, "number"));
        assert!(db.call("applyScriptInsert", request.clone()).is_err());
        request["stripNumbers"] = json!(true);
        let checked = db.call("scriptInsertPreview", request.clone()).unwrap();
        assert_eq!(checked, preview(&mut full, &request));
        assert!(issues(&checked, "stripped"));
        let old = head(&mut full);
        request["requestId"] = json!("9c2ed521-2487-453d-8207-0c54ae1f6b51");
        let saved = db.call("applyScriptInsert", request.clone()).unwrap();
        assert_eq!(
            db.call("applyScriptInsert", request.clone()).unwrap(),
            saved
        );
        for rev in [2, 3] {
            db.call(
                "restoreScriptRevision",
                json!({"id":"film","revision":rev,"fromRevision":rev-1}),
            )
            .unwrap();
            let page = db.call("scriptPage", json!({"id":"film"})).unwrap();
            assert_eq!(
                page["rows"].as_array().unwrap().len(),
                if rev == 2 { 2 } else { 4 }
            );
        }
        assert_eq!(
            db.call("applyScriptInsert", request).unwrap_err().code(),
            "conflict"
        );
        let result = db
            .call("compactScript", json!({"id":"film","revision":4}))
            .unwrap();
        assert_eq!(result["startSceneId"], "two");
        assert_eq!(result["scenes"][0], old["scenes"][0]);
        assert_eq!(result["scenes"][3], old["scenes"][1]);
        let leaves = &result["outline"][0]["children"][0]["children"];
        assert_eq!(leaves.as_array().unwrap().len(), 3);
        assert_eq!(leaves[1]["id"], saved["sceneId"]);
        assert_eq!(result["scenes"][1]["blocks"][0]["id"], saved["blockId"]);
        assert_eq!(result["scenes"][1]["blocks"][0]["text"], "Waves.");
        assert_eq!(result["scenes"][2]["blocks"][0]["text"], "Waiting.");
        assert_eq!(result["scenes"][2]["section"], "Town");
    }
}

#[test]
fn paged_insertion_checks_editor_access_and_only_the_changed_scene_reservation() {
    let mut db = paged();
    db.enable_project_access().unwrap();
    let people = [
        ("admin", Role::Admin),
        ("owner", Role::Editor),
        ("writer", Role::Editor),
        ("review", Role::Reviewer),
        ("other", Role::Editor),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let [admin, owner, writer, review, other] = &people;
    db.managed_call(admin,&people,"updateProjectAccess",json!({"id":"film","version":0,"owner":"owner",
        "members":[{"username":"writer","access":"editor"},{"username":"review","access":"reviewer"}]})).unwrap();
    let mut request = input("plain", "There is a knock.");
    request["mode"] = json!("blocks");
    for action in ["scriptInsertPreview", "applyScriptInsert"] {
        for user in [review, other] {
            assert_eq!(
                db.managed_call(user, &people, action, request.clone())
                    .unwrap_err()
                    .code(),
                "forbidden"
            );
        }
    }
    db.managed_call(writer, &people, "scriptInsertPreview", request.clone())
        .unwrap();
    db.managed_call(
        owner,
        &people,
        "updateSceneReservation",
        json!({"id":"film","sceneId":"one","edit":{"kind":"reserve","revision":1}}),
    )
    .unwrap();
    assert_eq!(
        db.managed_call(writer, &people, "applyScriptInsert", request.clone())
            .unwrap_err()
            .code(),
        "sceneReserved"
    );
    request["sceneId"] = json!("two");
    let saved = db
        .managed_call(writer, &people, "applyScriptInsert", request.clone())
        .unwrap();
    assert_eq!(saved["revision"], 2);
    assert_eq!(
        db.managed_call(writer, &people, "scriptInsertPreview", request)
            .unwrap_err()
            .code(),
        "conflict"
    );
}
