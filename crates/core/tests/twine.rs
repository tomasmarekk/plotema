use plotema_core::{Account, Role, Store};
use serde_json::{Value, json};

const TEXT: &str = r#":: StoryTitle
The crossing

:: StoryData
{"start":"Dock","format":"Harlowe","tag-colors":{"tide":"blue"}}

:: Landing [tide fog] {"position":"300, 0","size":"100,100"}
We reach the [[last light->Gate]] together.
[[Dock<-Try again]]

:: Dock [tide] {"position":"-150,50"}
Lee: It's late.
LEE: We can still cross.
Note: Check the ticket.
[[Row|Landing]] [[Landing]]
[[Stay->Dock]]

:: Gate
The end.
"#;

fn source(text: &str) -> Value {
    json!({"format":"twee","text":text})
}

fn plan(text: &str) -> Value {
    json!({"source":source(text),"title":"Imported project","entry":0})
}

fn store() -> Store {
    Store::open(":memory:").unwrap()
}

#[test]
fn preserves_link_direction_repeated_targets_self_loops_and_entry_without_fallthrough() {
    let mut db = store();
    let input = source(&format!("\u{feff}{}", TEXT.replace('\n', "\r\n")));
    let report = db.call("twineRead", input.clone()).unwrap();
    let story = &report["story"];
    assert_eq!(story["entry"], 1);
    assert_eq!(story["title"], "The crossing");
    assert_eq!(story["cues"], json!({"LEE":1,"Lee":1,"Note":1}));
    assert_eq!(story["tags"], json!({"tide":2,"fog":1}));
    assert_eq!(story["passages"][1]["position"], json!([-150.0, 50.0]));
    assert_eq!(story["passages"][0]["inline"], true);
    let data = db
        .call(
            "twineBuild",
            json!({
                "source":input,"entry":1,"title":"Night crossing",
                "cast":[{"name":"Lee","asName":"Rae"},{"name":"LEE","asName":"Rae"}],
                "threads":[{"name":"tide","asName":"Race against time"}]
            }),
        )
        .unwrap();
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
    let scenes = &data["scenes"];
    assert_eq!(data["startSceneId"], scenes[1]["id"]);
    assert_eq!(
        scenes[0]["blocks"][0]["text"],
        "We reach the last light together."
    );
    assert_eq!(scenes[0]["notes"], "Twine tags · fog");
    assert_eq!(data["storylines"][0]["color"], "#60a5fa");
    assert_eq!(scenes[0]["storylineIds"][0], data["storylines"][0]["id"]);
    assert_eq!(scenes[1]["storylineIds"], scenes[0]["storylineIds"]);
    assert_eq!(data["characters"].as_array().unwrap().len(), 1);
    assert_eq!(data["characters"][0]["name"], "Rae");
    let blocks = &scenes[1]["blocks"];
    assert_eq!(blocks.as_array().unwrap().len(), 3);
    assert_eq!(blocks[0]["kind"], "dialogue");
    assert_eq!(blocks[1]["speaker"], data["characters"][0]["id"]);
    assert_eq!(blocks[1]["text"], "We can still cross.");
    assert_eq!(blocks[2]["kind"], "action");
    assert_eq!(blocks[2]["text"], "Note: Check the ticket.");
    let choices = &scenes[1]["choices"];
    assert_eq!(choices[0]["label"], "Row");
    assert_eq!(choices[0]["target"], scenes[0]["id"]);
    assert_eq!(choices[1]["target"], scenes[0]["id"]);
    assert_ne!(choices[0]["id"], choices[1]["id"]);
    assert_eq!(choices[2]["target"], scenes[1]["id"]);
    assert_eq!(scenes[0]["choices"][1]["label"], "Try again");
    assert_eq!(scenes[0]["choices"][1]["target"], scenes[1]["id"]);
    assert_eq!(scenes[2]["choices"], json!([]));
    let saved = db.call("save", json!({"project":data})).unwrap();
    assert_eq!(saved["scenes"], *scenes);
}

#[test]
fn explicit_story_selection_for_archives_ignores_host_code_and_decodes_entities_once() {
    let html = r#"<!doctype html><html><head>
    <script>const x = '<tw-storydata name="ghost"></tw-storydata>';</script>
    <style>/* <tw-storydata> */</style>
    </head><body>
    <tw-storydata name="A" startnode="1"><tw-passagedata name="First" pid="1">A draft</tw-passagedata></tw-storydata>
    <tw-storydata name='B &amp; Co' format="SugarCube" startnode="9" hidden>
    <script type="text/twine-javascript">do_not_expose()</script>
    <style>skip-this</style><tw-tag name="fog" color="gray"></tw-tag>
    <tw-passagedata pid='2' name='Hall &amp; door'>A &amp; B &#x26; &amp;lt;</tw-passagedata>
    <tw-passagedata name='Start' pid='9' tags='fog' position='-10,0'>[[Go-&gt;Hall &amp; door]]</tw-passagedata>
    </tw-storydata></body></html>"#;
    let mut db = store();
    let mut file = json!({"format":"html","text":html});
    let read = db.call("twineRead", file.clone()).unwrap();
    assert_eq!(read, json!({"titles":["A","B & Co"],"story":null}));
    let mut request = plan("");
    request["source"] = file.clone();
    assert!(db.call("twineBuild", request.clone()).is_err());
    file["story"] = json!(1);
    let picked = db.call("twineRead", file.clone()).unwrap();
    assert_eq!(picked["story"]["entry"], 1);
    assert_eq!(picked["story"]["scripts"], 1);
    assert_eq!(picked["story"]["styles"], 1);
    assert_eq!(picked["story"]["colors"]["fog"], "gray");
    assert!(!picked.to_string().contains("do_not_expose"));
    request["source"] = file;
    request["entry"] = json!(1);
    assert!(db.call("twineBuild", request.clone()).is_err());
    request["reviewed"] = json!(true);
    let output = db.call("twineBuild", request).unwrap();
    let scenes = &output["scenes"];
    assert_eq!(scenes[0]["blocks"][0]["text"], "A & B & &lt;");
    assert_eq!(scenes[1]["choices"][0]["target"], scenes[0]["id"]);
    for hidden in ["A draft", "do_not_expose", "skip-this", "ghost"] {
        assert!(!output.to_string().contains(hidden))
    }
}

#[test]
fn preserves_unsupported_passages_as_notes_until_the_writer_revises_them() {
    let mut db = store();
    for text in [
        "(if: $open)[[Wait]]",
        "<<if true>>[[Begin->Wait]]<</if>>",
        "[[Wait][$open = 1]]",
        "[if open]\n[[Wait]]",
        "|conditional>[\n[[Wait]]\n]",
        "[[Bad target",
        "[[Title->https://example.org]]",
        "[if ready]\n{link: 'Wait'}",
        "<b>Wait</b> [[Wait]]",
        "[[One|Two|Three]]",
        "/* [[Wait]] */",
    ] {
        let mut req = plan(&format!(":: Start\n{text}\n:: Wait\nHold still."));
        assert!(db.call("twineBuild", req.clone()).is_err());
        req["reviewed"] = json!(true);
        let output = db.call("twineBuild", req.clone()).unwrap();
        let first = &output["scenes"][0];
        assert_eq!(first["notes"], text);
        assert_eq!(first["blocks"], json!([]));
        assert_eq!(first["choices"], json!([]));
        req["source"]["edits"] = json!([{"passage":0,"body":"I stop.\n[[Keep waiting->Wait]]"}]);
        req["reviewed"] = json!(false);
        let updated = db.call("twineBuild", req).unwrap();
        assert_eq!(updated["scenes"][0]["choices"][0]["label"], "Keep waiting");
        assert_eq!(updated["scenes"][0]["notes"], "");
    }
}

#[test]
fn repair_is_per_destination_and_missing_data_never_creates_a_partial_project() {
    let mut db = store();
    let mut req = plan(":: Start\n[[Lost]]\n[[Again->Lost]]\n:: Dock\n[[Lost]]");
    for fixes in [
        json!([]),
        json!([{"name":"Lost","to":2}]),
        json!([{"name":"Lost"},{"name":"Lost"}]),
        json!([{"name":"Lost"},{"name":"Dock"}]),
    ] {
        req["fixes"] = fixes;
        assert!(db.call("twineBuild", req.clone()).is_err());
    }
    req["fixes"] = json!([{"name":"Lost","to":1}]);
    let fixed = db.call("twineBuild", req.clone()).unwrap();
    assert_eq!(
        fixed["scenes"][0]["choices"][1]["target"],
        fixed["scenes"][1]["id"]
    );
    req["fixes"] = json!([{"name":"Lost","to":null}]);
    let stub = db.call("twineBuild", req.clone()).unwrap();
    assert_eq!(stub["scenes"].as_array().unwrap().len(), 3);
    assert_eq!(stub["scenes"][2]["title"], "Lost");
    assert_eq!(
        stub["scenes"][1]["choices"][0]["target"],
        stub["scenes"][2]["id"]
    );
    assert_eq!(
        stub["scenes"][0]["choices"][0]["target"],
        stub["scenes"][2]["id"]
    );
    for invalid in [
        json!({"entry":3}),
        json!({"cast":[{"name":"Missing","asName":"X"}]}),
        json!({"threads":[{"name":"Hidden","asName":"X"}]}),
    ] {
        let mut bad = req.clone();
        bad.as_object_mut()
            .unwrap()
            .extend(invalid.as_object().unwrap().clone());
        assert!(db.call("twineBuild", bad).is_err());
    }
    assert_eq!(db.call("list", json!({})).unwrap(), json!([]));
}

#[test]
fn special_passages_escaped_headers_and_bad_metadata_are_visible() {
    let mut db = store();
    let text = r#":: StoryData
{"start":"Missing"}
:: Code [script]
hidden_script()
:: Styles [stylesheet]
hidden_style
:: StoryInit
hidden_init
:: Archive [Twine.private]
hidden_personal
:: A \[draft\] \\ path [one two] {not JSON}
Hello."#;
    let out = db.call("twineRead", source(text)).unwrap();
    let story = &out["story"];
    assert_eq!(story["missingStart"], true);
    assert_eq!(story["badMetadata"], true);
    assert_eq!(story["excluded"], json!(["StoryInit", "Archive"]));
    assert_eq!(story["passages"][0]["name"], r"A [draft] \ path");
    assert!(!out.to_string().contains("hidden_"));
}

#[test]
fn refuses_ambiguous_or_truncated_sources_and_enforces_limits_and_access() {
    let mut db = store();
    for text in [
        "plain text",
        ":: title [unclosed",
        ":: A\n:: A",
        ":: StoryTitle\nNothing",
        ":: A\n:: B [tag] trailing",
        ":: \nText",
        ":: Test\n\0",
    ] {
        assert!(db.call("twineRead", source(text)).is_err());
    }
    for html in [
        "<html></html>",
        "<tw-storydata><tw-passagedata pid='1' name='Test'>",
        "<tw-storydata><tw-passagedata name='A' pid='2'>X</tw-passagedata><tw-passagedata name='B' pid='2'>Y</tw-passagedata></tw-storydata>",
    ] {
        assert!(
            db.call("twineRead", json!({"format":"html","text":html}))
                .is_err()
        );
    }
    assert!(
        db.call(
            "twineRead",
            source(&format!(":: Large\n{}", "a".repeat(6 * 1024 * 1024)))
        )
        .is_err()
    );
    assert!(
        db.call(
            "twineRead",
            source(&format!(":: Start\n{}", "[[Start]]".repeat(100001)))
        )
        .is_err()
    );
    let users = [Role::Editor, Role::Reviewer, Role::Admin].map(|role| Account {
        username: format!("{role:?}"),
        display_name: "Reader".into(),
        role,
    });
    db.enable_project_access().unwrap();
    for (action, req) in [("twineRead", source(TEXT)), ("twineBuild", plan(TEXT))] {
        assert_eq!(
            db.managed_call(&users[1], &users, action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.managed_call(&users[0], &users, action, req).unwrap();
    }
}
