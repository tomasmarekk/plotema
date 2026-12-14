use base64::{Engine as _, engine::general_purpose::STANDARD};
use plotema_core::{Error, Store};
use serde_json::{Value, json};

fn script() -> Value {
    json!({
      "paper":"a4","includeTitle":true,"showNumbers":true,
      "project":{"id":"test","title":"Dispatch","revision":0,"updatedAt":0,
        "titlePage":{"authors":"L. Mason"},
        "characters":[],"scenes":[
            {"id":"a","title":"One","heading":"INT. CABIN","status":"draft","notes":"","synopsis":"","choices":[],
             "blocks":[{"id":"l1","kind":"action","speaker":"","text":"Été (a) / 東京"}]},
            {"id":"b","title":"Two","heading":"EXT. DECK","status":"draft","notes":"","synopsis":"","choices":[],"pageBreakBefore":true,
             "blocks":[{"id":"l2","kind":"action","speaker":"","text":"An empty boat."}]}
        ]}
    })
}

fn render(payload: Value) -> Result<Vec<u8>, Error> {
    let value = Store::open(":memory:")?.call("screenplayPdf", payload)?;
    Ok(STANDARD.decode(value.as_str().unwrap()).unwrap())
}

#[test]
fn emits_cross_references_bookmarks_and_searchable_font_maps() {
    let bytes = render(script()).unwrap();
    assert!(bytes.starts_with(b"%PDF-1.7"));
    let file = String::from_utf8_lossy(&bytes);
    assert!(file.contains("/Count 3 /Kids"));
    assert!(file.contains("/MediaBox [0 0 595.28 841.89]"));
    assert!(file.contains(
        "/PageLabels << /Nums [0 << /P (Title) >> 1 << /S /D /St 1 >> 2 << /S /D /St 2 >>"
    ));
    assert_eq!(file.matches("/ToUnicode ").count(), 3);
    assert_eq!(file.matches("/FontFile2 ").count(), 3);
    assert_eq!(file.matches("/CIDToGIDMap ").count(), 3);
    assert_eq!(file.matches("/Dest [").count(), 2);
    assert!(file.contains("/Title <FEFF0049004E0054002E00200043004100420049004E>"));
    let start = file
        .rsplit_once("startxref\n")
        .unwrap()
        .1
        .strip_suffix("\n%%EOF\n")
        .unwrap()
        .parse::<usize>()
        .unwrap();
    let mut table = std::str::from_utf8(&bytes[start..]).unwrap().lines();
    assert_eq!(table.next(), Some("xref"));
    let count = table
        .next()
        .unwrap()
        .strip_prefix("0 ")
        .unwrap()
        .parse::<usize>()
        .unwrap();
    assert_eq!(table.next(), Some("0000000000 65535 f "));
    for id in 1..count {
        let offset = table.next().unwrap()[..10].parse::<usize>().unwrap();
        assert!(bytes[offset..].starts_with(format!("{id} 0 obj\n").as_bytes()));
    }
    assert_eq!(table.next(), Some("trailer"));
}

#[test]
fn selected_pages_do_not_contain_other_text_fonts_or_bookmarks() {
    let mut req = script();
    req["pages"] = json!([2]);
    let bytes = render(req.clone()).unwrap();
    let file = String::from_utf8_lossy(&bytes);
    assert!(file.contains("/Count 1 /Kids"));
    assert_eq!(file.matches("/Dest [").count(), 1);
    assert!(file.contains("/Nums [0 << /S /D /St 2 >>"));
    assert_eq!(file.matches("/ToUnicode ").count(), 2);
    req["project"]["titlePage"]["contact"] = json!("Studio");
    let other = &mut req["project"]["scenes"][0];
    other["heading"] = json!("🚀");
    other["blocks"][0]["text"] = json!("New text");
    assert_eq!(render(req.clone()).unwrap(), bytes);
    req["pages"] = json!([1]);
    assert!(matches!(render(req.clone()), Err(Error::PdfGlyphs)));
    req["pages"] = json!([0]);
    assert!(!String::from_utf8_lossy(&render(req).unwrap()).contains("/Outlines"));
}

#[test]
fn reject_invalid_ranges_and_untrusted_layout_data() {
    for pages in [
        json!([]),
        json!([2, 1]),
        json!([1, 1]),
        json!([3]),
        json!([-1]),
        json!([null]),
        json!(null),
    ] {
        let mut req = script();
        req["pages"] = pages;
        assert!(render(req).is_err());
    }
    let mut req = script();
    req["includeTitle"] = json!(false);
    req["pages"] = json!([0]);
    assert!(render(req.clone()).is_err());
    req["pages"] = json!([1]);
    req["lines"] = json!([]);
    assert!(render(req).is_err());
}
#[test]
fn outline_uses_the_whole_heading_across_wrapped_lines() {
    let title = "EXT. LIGHTHOUSE - SIGNAL OFFICE - AFTER THE WINTER STORM AT DAYBREAK";
    let mut req = script();
    req["project"]["scenes"][0]["heading"] = json!(title);
    let bytes = render(req).unwrap();
    let utf16 = title
        .encode_utf16()
        .map(|u| format!("{u:04X}"))
        .collect::<String>();
    assert!(String::from_utf8_lossy(&bytes).contains(&format!("/Title <FEFF{utf16}>")));
}
