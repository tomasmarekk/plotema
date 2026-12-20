use super::review_tests::{returned, setup};
use crate::{Account, Role, Store, office_package::unpack_xml};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};

fn request() -> Value {
    json!({"id":"p","revision":2,"ids":["kit","jo"],"columns":["actor","field:Unit","pronunciation"]})
}
fn issue() -> (Store, Value, String) {
    let (mut db, mut p) = setup();
    p["characters"][0]["profile"] = json!({"actor":"Beth","notes":"private notes","fields":[{"name":"Unit","value":"East"},{"name":"Internal","value":"secret"}]});
    p["characters"][1]["profile"] = json!({"actor":"=Ola & _x0041_","pronunciation":"Ka"});
    let p = db.call("save", json!({"project":p})).unwrap();
    let data = db.call("castSheetExport", request()).unwrap();
    (db, p, data.as_str().unwrap().into())
}
fn book(data: &str) -> Value {
    json!({"kind":"workbook","data":data})
}
fn preview(db: &mut Store, revision: usize, source: &Value) -> Value {
    db.call(
        "castSheetPreview",
        json!({"id":"p","revision":revision,"source":source}),
    )
    .unwrap()
}
fn update(
    db: &mut Store,
    revision: usize,
    source: &Value,
    picks: &[usize],
    overrides: &[usize],
) -> crate::Result<Value> {
    db.call(
        "castSheetApply",
        json!({"id":"p","revision":revision,"source":source,"picks":picks,"overrides":overrides}),
    )
}
fn states(r: &Value) -> Vec<&str> {
    r["edits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["state"].as_str().unwrap())
        .collect()
}
#[test]
fn export_is_literal_scoped_and_an_unchanged_return_cannot_revert_newer_edits() {
    let (mut db, mut p, data) = issue();
    let parts = unpack_xml(&STANDARD.decode(&data).unwrap());
    let xml = &parts["xl/worksheets/sheet1.xml"];
    assert!(xml.contains("=Ola &amp; _x005F_x0041_"));
    for s in ["secret", "private", "Stop here.", "<f>"] {
        assert!(!xml.contains(s))
    }
    assert!(states(&preview(&mut db, 2, &book(&data))).is_empty());
    p["characters"][0]["profile"]["actor"] = json!("Elise");
    db.call("save", json!({"project":p})).unwrap();
    assert!(states(&preview(&mut db, 3, &book(&data))).is_empty());
}
#[test]
fn compare_original_current_and_returned_by_id_and_confirm_only_specific_fields() {
    let (mut db, mut p, data) = issue();
    let edits = book(&returned(&data, |s| {
        s.replace(">Beth<", ">Laura<")
            .replace(">East<", ">West<")
            .replace(">Ka<", "><")
    }));
    p["characters"][0]["profile"]["actor"] = json!("Elise");
    p["characters"].as_array_mut().unwrap().reverse();
    let saved = db.call("save", json!({"project":p})).unwrap();
    let r = preview(&mut db, 3, &edits);
    assert_eq!(states(&r), ["clear", "conflict", "ready"]);
    assert_eq!(r["edits"][1]["current"], "Elise");
    assert_eq!(r["edits"][1]["before"], "Beth");
    assert_eq!(r["edits"][1]["proposed"], "Laura");
    for (picks, accept) in [
        (&[0, 1, 2][..], &[1][..]),
        (&[2, 1], &[]),
        (&[2], &[1]),
        (&[2, 2], &[]),
        (&[2, 44], &[]),
    ] {
        assert!(update(&mut db, 3, &edits, picks, accept).is_err());
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), saved);
    let next = update(&mut db, 3, &edits, &[0, 2], &[0]).unwrap();
    assert_eq!(next["revision"], 4);
    assert_eq!(next["characters"][0]["profile"]["pronunciation"], "");
    assert_eq!(next["characters"][1]["profile"]["actor"], "Elise");
    assert_eq!(
        next["characters"][1]["profile"]["fields"][0]["value"],
        "West"
    );
    assert_eq!(
        next["characters"][1]["profile"]["fields"][1]["value"],
        "secret"
    );
    assert_eq!(next["scenes"], saved["scenes"]);
    assert_eq!(
        update(&mut db, 3, &edits, &[1], &[1]).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(states(&preview(&mut db, 4, &edits)), ["conflict"]);
}
#[test]
fn invalid_headers_keys_and_ids_reject_the_batch_and_formula_cells_are_never_applied() {
    let (mut db, p, data) = issue();
    for (old, new) in [
        (">jo<", ">kit<"),
        (">Jo<", ">Jane<"),
        ("CAST1.2.", "CAST1.1."),
        (">Voice actor<", ">Role<"),
        ("min=\"1\"", "hidden=\"1\" min=\"1\""),
    ] {
        let d = returned(&data, |s| s.replace(old, new));
        assert!(
            db.call(
                "castSheetPreview",
                json!({"id":"p","revision":2,"source":book(&d)})
            )
            .is_err()
        );
    }
    let edited = book(&returned(&data, |xml| {
        xml.replace("<row r=\"2\"", "<row hidden=\"1\" r=\"2\"")
            .replace(
                "<c r=\"C3\" s=\"10\" t=\"inlineStr\">",
                "<c r=\"C3\"><f>1</f>",
            )
            .replace(">East<", ">West<")
    }));
    let r = preview(&mut db, 2, &edited);
    assert_eq!(r["hidden"], 1);
    assert_eq!(states(&r), ["invalid", "ready"]);
    assert!(update(&mut db, 2, &edited, &[1, 0], &[0]).is_err());
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}
#[test]
fn blank_only_fill_new_fields_and_rectangular_paste_use_the_exact_visible_order() {
    let (mut db, _) = setup();
    let paste = json!({"kind":"paste","columns":["voice","actor","role"],"ids":["kit","jo"],"text":"\"low\r\nand soft\"\tAmy\r\nQuick\t\r\n"});
    let r = preview(&mut db, 1, &paste);
    assert_eq!(states(&r), ["ready", "ready", "ready"]);
    let p = update(&mut db, 1, &paste, &[0, 1, 2], &[]).unwrap();
    assert_eq!(p["characters"][1]["profile"]["voice"], "low\nand soft");
    assert_eq!(p["characters"][0]["profile"]["voice"], "Quick");
    let mut fill =
        json!({"kind":"fill","column":"actor","value":"Joan","blanks":true,"ids":["jo","kit"]});
    let next = update(&mut db, 2, &fill, &[0], &[]).unwrap();
    assert_eq!(next["characters"][1]["profile"]["actor"], "Amy");
    assert_eq!(next["characters"][0]["profile"]["actor"], "Joan");
    fill["column"] = json!("field:Unit");
    let next = update(&mut db, 3, &fill, &[0, 1], &[]).unwrap();
    assert_eq!(
        next["characters"][0]["profile"]["fields"],
        json!([{"name":"Unit","value":"Joan"}])
    );
}
#[test]
fn paste_cannot_spill_into_another_character_or_change_identity_or_media() {
    let (mut db, p) = setup();
    for (ids, cols, text) in [
        (vec!["jo"], vec!["role"], "a\nb"),
        (vec!["kit", "jo"], vec!["actor", "role"], "a\nb\tc"),
        (vec!["jo", "jo"], vec!["role"], "Hi"),
        (vec!["kit"], vec!["actor", "actor"], "x\ty"),
        (vec!["jo"], vec!["role"], "x\ty"),
        (vec!["jo"], vec!["name"], "new"),
        (vec!["jo"], vec!["portrait"], "new"),
    ] {
        let src = json!({"kind":"paste","ids":ids,"columns":cols,"text":text});
        assert!(update(&mut db, 1, &src, &[0], &[]).is_err());
    }
    assert_eq!(db.call("get", json!({"id":"p"})).unwrap(), p);
}
#[test]
fn renamed_and_ambiguous_destinations_require_attention() {
    let (mut db, mut p, data) = issue();
    p["characters"][0]["name"] = json!("New");
    p["characters"][0]["profile"]["fields"][1]["name"] = json!("Unit");
    db.call("save", json!({"project":p})).unwrap();
    let source = book(&returned(&data, |s| {
        s.replace(">Beth<", ">Emma<").replace(">East<", ">West<")
    }));
    assert_eq!(
        states(&preview(&mut db, 3, &source)),
        ["renamed", "ambiguous"]
    );
    assert!(update(&mut db, 3, &source, &[1], &[1]).is_err());
    assert!(update(&mut db, 3, &source, &[0], &[]).is_err());
    let next = update(&mut db, 3, &source, &[0], &[0]).unwrap();
    assert_eq!(next["characters"][0]["name"], "New");
}
#[test]
fn cast_sheet_actions_require_editor_access() {
    let (mut db, _, data) = issue();
    let users = [
        ("admin", Role::Admin),
        ("writer", Role::Editor),
        ("reader", Role::Reviewer),
    ]
    .map(|(name, role)| Account {
        username: name.into(),
        display_name: name.into(),
        role,
    });
    let src = book(&returned(&data, |s| s.replace(">Beth<", ">Emma<")));
    for (action, req) in [
        ("castSheetExport", request()),
        (
            "castSheetPreview",
            json!({"id":"p","revision":2,"source":src}),
        ),
        (
            "castSheetApply",
            json!({"id":"p","revision":2,"source":src,"picks":[0]}),
        ),
    ] {
        assert_eq!(
            db.workspace_call(Some(&users[2]), action, req.clone())
                .unwrap_err()
                .code(),
            "forbidden"
        );
        db.workspace_call(Some(&users[1]), action, req).unwrap();
    }
}

#[test]
fn workbook_across_storage_transitions_keeps_conflicts_and_unrelated_records() {
    let (mut db, mut p, original) = issue();
    p["characters"][0]["profile"]["actor"] = json!("Elise");
    db.call("expandScript", json!({"id":"p","revision":2,"project":p}))
        .unwrap();
    let source = book(&returned(&original, |s| {
        s.replace(">Beth<", ">Laura<").replace(">East<", ">West<")
    }));
    let report = preview(&mut db, 3, &source);
    assert_eq!(states(&report), ["conflict", "ready"]);
    assert_eq!(report["edits"][0]["current"], "Elise");
    let mut args = request();
    args["revision"] = json!(3);
    let data = db.call("castSheetExport", args).unwrap();
    let returned = book(&returned(data.as_str().unwrap(), |s| {
        s.replace(">Elise<", ">Sam<")
    }));
    let mut req = json!({"id":"p","revision":3,"source":source,"picks":[0,1],
        "requestId":uuid::Uuid::new_v4().to_string()});
    assert!(db.call("applyScriptCast", req.clone()).is_err());
    req["picks"] = json!([1]);
    let saved = db.call("applyScriptCast", req.clone()).unwrap();
    assert_eq!(saved["revision"], 4);
    assert_eq!(db.call("applyScriptCast", req.clone()).unwrap(), saved);
    assert!(saved.get("characters").is_none());
    assert_eq!(states(&preview(&mut db, 4, &returned)), ["ready"]);
    let mut stale = req.clone();
    stale["requestId"] = json!(uuid::Uuid::new_v4().to_string());
    assert_eq!(
        db.call("applyScriptCast", stale).unwrap_err().code(),
        "conflict"
    );
    let full = db
        .call("compactScript", json!({"id":"p","revision":4}))
        .unwrap();
    assert_eq!(
        db.call("applyScriptCast", req).unwrap_err().code(),
        "conflict"
    );
    assert_eq!(full["id"], "p");
    assert_eq!(full["scenes"], p["scenes"]);
    p["characters"][0]["profile"]["fields"][0]["value"] = json!("West");
    assert_eq!(full["characters"], p["characters"]);
    let updated = update(&mut db, 5, &returned, &[0], &[]).unwrap();
    assert_eq!(updated["characters"][0]["profile"]["actor"], "Sam");
    assert_eq!(updated["scenes"], p["scenes"]);
}

#[test]
fn paged_inline_edits_are_atomic_sparse_and_restricted_to_profile_text() {
    let (mut db, mut p, _) = issue();
    p["characters"][1]["profile"]["fields"] =
        json!([{"name":"Unit","value":"1"},{"name":"Unit","value":"2"}]);
    db.call("expandScript", json!({"id":"p","revision":2,"project":p}))
        .unwrap();
    let edit = json!({"id":"jo","column":"role","value":"Conductor"});
    let args = json!({"id":"p","revision":3,"offset":0});
    for (id, column) in [
        ("jo", "role"),
        ("kit", "field:Unit"),
        ("gone", "actor"),
        ("jo", "id"),
        ("kit", "portrait"),
        ("jo", "assetIds"),
    ] {
        assert!(db.call("applyScriptCast", json!({"id":"p","revision":3,"cells":[edit,{"id":id,"column":column,"value":"bad"}]})).is_err());
    }
    let before = db.call("scriptCastTable", args.clone()).unwrap();
    assert_eq!(before["rows"], p["characters"]);
    assert!(!before.to_string().contains("Stop here."));
    let change = json!({"id":"p","revision":3,"cells":[edit,{"id":"jo","column":"field:Unit","value":"North"}]});
    let reviewer = Account {
        username: "reviewer".into(),
        display_name: "Reviewer".into(),
        role: Role::Reviewer,
    };
    for (action, body) in [
        ("applyScriptCast", change.clone()),
        ("scriptCastTable", args.clone()),
        (
            "scriptCastCounts",
            json!({"id":"p","revision":3,"story":""}),
        ),
    ] {
        assert_eq!(
            db.workspace_call(Some(&reviewer), action, body)
                .unwrap_err()
                .code(),
            "forbidden"
        );
    }
    db.call("applyScriptCast", change).unwrap();
    assert_eq!(
        db.call("scriptCastTable", args).unwrap_err().code(),
        "conflict"
    );
    let after = db
        .call("scriptCastTable", json!({"id":"p","revision":4,"offset":0}))
        .unwrap();
    p["characters"][0]["profile"]["role"] = json!("Conductor");
    p["characters"][0]["profile"]["fields"][0]["value"] = json!("North");
    assert_eq!(after["rows"], p["characters"]);
}

#[test]
fn paged_counts_include_listeners_and_silent_roles_once_and_skip_omissions() {
    let (mut db, mut p, _) = issue();
    p["characters"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"extra","name":"Passenger","color":"#546677","description":""}));
    p["scenes"][0]["castIds"] = json!(["extra", "jo"]);
    p["scenes"][0]["blocks"][2]["speaker"] = json!("jo");
    p["scenes"][0]["blocks"][3]["speaker"] = json!("jo");
    p["scenes"][0]["blocks"][3]["meta"] = json!({"voice":"pickup"});
    p["storylines"] = json!([{"id":"thread","title":"Rail","color":"#aabbcc","summary":"Private information","status":"draft",
        "beats":[{"id":"beat","sceneId":"hall","title":"Station","description":"","status":"draft"}]}]);
    db.call("expandScript", json!({"id":"p","revision":2,"project":p}))
        .unwrap();
    let read = |db: &mut Store, story: &str| {
        db.call(
            "scriptCastCounts",
            json!({"id":"p","revision":3,"story":story}),
        )
    };
    let all = read(&mut db, "").unwrap();
    assert_eq!(read(&mut db, "thread").unwrap(), all);
    assert!(read(&mut db, "missing").is_err());
    assert_eq!(all["jo"]["scenes"], 1);
    assert_eq!(all["jo"]["lines"], 3);
    for status in ["pending", "recorded", "pickup"] {
        assert_eq!(all["jo"][status], 1);
    }
    assert!(all["jo"]["words"].as_u64().unwrap() >= 3);
    for id in ["kit", "extra"] {
        assert_eq!(all[id]["scenes"], 1);
        assert_eq!(all[id]["lines"], 0);
    }
}

#[test]
#[ignore = "large paged cast and workbook regression"]
fn cast_workbook_beyond_full_limits() {
    let (mut db, mut p, _) = issue();
    let n = crate::model::MAX_SCENES + 37;
    let cast = 2049;
    let mut scene = p["scenes"][0].clone();
    let mut cue = scene["blocks"][1].clone();
    let phrases = [
        "Station",
        "Дорога",
        "出発",
        "رحلة",
        "L’arrivée",
        "Last call",
    ];
    for i in 2..cast {
        p["characters"].as_array_mut().unwrap().push(json!({
            "id":format!("role{i}"),"name":format!("Traveller {i}"),"color":"#546677","description":format!("Carriage {} / {}",i/29,i%29)
        }));
    }
    let scenes = p["scenes"].as_array_mut().unwrap();
    let mut state = 0x61b94327u32;
    for i in 2..n {
        scene["id"] = json!(format!("stop{i}"));
        cue["id"] = json!(format!("line{i}"));
        cue["speaker"] = json!(format!("role{}", 2 + i % (cast - 2)));
        let mut text = String::new();
        for j in 0..(1 + i % 45) {
            state = state.wrapping_mul(1664525).wrapping_add(1013904223);
            text.push_str(&format!("{} {state:x} ", phrases[(i + j) % phrases.len()]));
        }
        cue["text"] = json!(text);
        scene["blocks"] = json!([cue]);
        scenes.push(scene.clone());
    }
    db.call("expandScript", json!({"id":"p","revision":2,"project":p}))
        .unwrap();
    let mut args = request();
    args["revision"] = json!(3);
    let data = db.call("castSheetExport", args).unwrap();
    let src = book(&returned(data.as_str().unwrap(), |s| {
        s.replace(">East<", ">West<")
    }));
    let last = db
        .call(
            "scriptCastTable",
            json!({"id":"p","revision":3,"offset":2048}),
        )
        .unwrap();
    assert_eq!(last["rows"][0]["id"], "role2048");
    db.call(
        "applyScriptCast",
        json!({"id":"p","revision":3,"cells":[{"id":"role2048","column":"actor","value":"Will"}]}),
    )
    .unwrap();
    assert_eq!(states(&preview(&mut db, 4, &src)), ["ready"]);
    db.call(
        "applyScriptCast",
        json!({"id":"p","revision":4,"source":src,"picks":[0]}),
    )
    .unwrap();
    let totals = db
        .call(
            "scriptCastCounts",
            json!({"id":"p","revision":5,"story":""}),
        )
        .unwrap();
    assert_eq!(totals["kit"]["scenes"], n - 1);
    let end = db
        .call(
            "scriptScene",
            json!({"id":"p","revision":5,"position":n-1,"sceneId":scene["id"]}),
        )
        .unwrap();
    assert_eq!(end["scene"], scene);
    let last = db
        .call(
            "scriptCastTable",
            json!({"id":"p","revision":5,"offset":2048}),
        )
        .unwrap();
    assert_eq!(last["rows"][0]["profile"]["actor"], "Will");
}
