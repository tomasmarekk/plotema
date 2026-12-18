use super::*;
use crate::{
    office_package::Archive,
    office_reader::{PACKAGE, XML},
};

fn table(text: &str, format: Format) -> Result<Value> {
    read(Source {
        data: STANDARD.encode(text),
        format,
        sheet: None,
    })
}

#[test]
fn quoted_fields_keep_line_breaks_and_record_numbers() {
    let grid = table(
        "\u{feff}scene,text,\r\n\r\nHall,\"Stay,\r\n\"\"please\"\".\",\nRoom,  No  ,\r",
        Format::Auto,
    )
    .unwrap();
    assert_eq!(grid["format"], "comma");
    assert_eq!(
        grid["rows"],
        json!([
            {"n":1,"cells":["scene","text",""]},
            {"n":3,"cells":["Hall","Stay,\r\n\"please\".",""]},
            {"n":4,"cells":["Room","  No  ",""]}
        ])
    );
}
#[test]
fn paste_and_regional_exports_preserve_data_and_quotes() {
    for (d, name) in [('\t', "tab"), (';', "semicolon")] {
        let text = format!("Actor{d}Text\nLee{d}\"A, B and C\"\nRen{d}你好");
        let grid = table(&text, Format::Auto).unwrap();
        assert_eq!(grid["format"], name);
        assert_eq!(grid["rows"][2]["cells"][1], "你好");
    }
    assert_eq!(
        table("one,two;end", Format::Semicolon).unwrap()["rows"][0]["cells"][0],
        "one,two"
    );
}
#[test]
fn malformed_or_oversized_tables_fail_without_prefix_results() {
    for bad in [
        "say,\"open",
        "say,\"close\"x",
        "say,mid\"",
        "a\0b",
        &",".repeat(WIDTH),
    ] {
        assert!(table(bad, Format::Comma).is_err());
    }
    assert!(table(&"x\n".repeat(MAX_LINES + 2), Format::Auto).is_err());
    assert!(
        read(Source {
            data: STANDARD.encode([255, 254, 0]),
            format: Format::Tab,
            sheet: None
        })
        .is_err()
    );
}

const S: &str = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const R: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
fn book(body: &str, choice: Option<&str>) -> Result<Value> {
    let mut zip = Archive::new(PACKAGE, XML, "Bad fixture");
    for (file, data) in [
        (
            "xl/workbook.xml",
            format!(
                r#"<workbook xmlns="{S}" xmlns:r="{R}"><sheets>
        <sheet name="Confidential" state="veryHidden" r:id="r1"/>
        <sheet name="Index" r:id="r7"/>
        <sheet name="Lines" r:id="r5"/>
        <sheet name="Linked" r:id="r8"/></sheets></workbook>"#
            ),
        ),
        (
            "xl/_rels/workbook.xml.rels",
            format!(
                r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="r5" Type="{R}/worksheet" Target="/xl/worksheets/other.xml"/>
        <Relationship Id="r7" Type="{R}/worksheet" Target="worksheets/first.xml"/>
        <Relationship Id="r8" Type="{R}/worksheet" TargetMode="External" Target="https://example.org/private"/>
        <Relationship Id="r9" Type="{R}/sharedStrings" Target="sharedStrings.xml"/></Relationships>"#
            ),
        ),
        (
            "xl/sharedStrings.xml",
            format!(
                r#"<sst xmlns="{S}"><si><r><t>Act</t></r><r><t>or</t></r><rPh><t>secret</t></rPh></si><si><t>Unused</t></si></sst>"#
            ),
        ),
        (
            "xl/worksheets/first.xml",
            format!(r#"<worksheet xmlns="{S}"><sheetData/></worksheet>"#),
        ),
        (
            "xl/worksheets/other.xml",
            format!(r#"<worksheet xmlns="{S}">{body}</worksheet>"#),
        ),
    ] {
        zip.part(file, |p| p.write(&data)).unwrap()
    }
    read(Source {
        format: Format::Xlsx,
        sheet: choice.map(String::from),
        data: STANDARD.encode(zip.finish().unwrap()),
    })
}
#[test]
fn resolves_named_sheets_skips_hidden_content_and_never_uses_cached_results() {
    let body = r#"<cols><col min="2" max="2" hidden="1"/></cols><sheetData>
    <row r="2"><c r="A2" t="s"><v>0</v></c><c r="B2" t="inlineStr"><is><t>secret</t></is></c><c r="C2" t="inlineStr"><is><t>Text</t></is></c></row>
    <row r="3" hidden="1"><c r="A3" t="inlineStr"><is><t>secret</t></is></c></row>
    <row r="5"><c r="A5" t="inlineStr"><is><t> Kit_x000D_&amp;_x005F_x0041_ </t></is></c>
    <c r="C5"><f>secret</f><v>999</v></c><c r="D5"><v>2026</v></c><c r="E5" t="e"><v>#REF!</v></c></row>
    </sheetData>"#;
    let grid = book(body, Some("Lines")).unwrap();
    assert_eq!(grid["sheet"], "Lines");
    assert_eq!(grid["sheets"], json!(["Index", "Lines"]));
    assert_eq!(grid["hiddenSheets"], 1);
    assert_eq!(grid["hiddenRows"], 1);
    assert_eq!(grid["hiddenColumns"], json!([1]));
    assert_eq!(grid["numeric"], 1);
    assert_eq!(
        grid["rows"],
        json!([
            {"n":2,"cells":["Actor","","Text"]},
            {"n":5,"cells":[" Kit\r&_x0041_ ","",null,"2026",null]}
        ])
    );
    assert!(!grid.to_string().contains("secret"));
    assert_eq!(book(body, None).unwrap()["sheet"], "Index");
    for name in ["Confidential", "Linked", "Missing"] {
        assert!(book(body, Some(name)).is_err())
    }
}
#[test]
fn rejects_aliases_misplaced_rows_bogus_indexes_and_huge_sparse_columns() {
    for row in [
        r#"<c r="B1"/><c r="A1"/>"#,
        r#"<c r="A1"/><c r="A1"/>"#,
        r#"<c r="A2"/>"#,
        r#"<c t="s"><v>22</v></c>"#,
        r#"<c r="XFD1"><v>3</v></c>"#,
    ] {
        assert!(
            book(
                &format!("<sheetData><row>{row}</row></sheetData>"),
                Some("Lines")
            )
            .is_err()
        );
    }
}

#[test]
fn articy_joins_distinct_key_tables_and_rejects_conflicts_and_formulas() {
    let book = |id: &str, cell: &str| {
        let mut zip = Archive::new(PACKAGE, XML, "Bad fixture");
        for (file, data) in [
            (
                "xl/workbook.xml",
                format!(
                    r#"<workbook xmlns="{S}" xmlns:r="{R}"><sheets><sheet name="ArticyStrings" r:id="r1"/></sheets></workbook>"#
                ),
            ),
            (
                "xl/_rels/workbook.xml.rels",
                format!(
                    r#"<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="{R}/worksheet" Target="worksheets/a.xml"/></Relationships>"#
                ),
            ),
            (
                "xl/worksheets/a.xml",
                format!(
                    r#"<worksheet xmlns="{S}"><sheetData>
                <row r="1"><c r="A1" t="inlineStr"><is><t>LocaID</t></is></c><c r="B1" t="inlineStr"><is><t>Value</t></is></c></row>
                <row r="2"><c r="A2" t="inlineStr"><is><t>{id}</t></is></c><c r="B2" {cell}</c></row>
            </sheetData></worksheet>"#
                ),
            ),
        ] {
            zip.part(file, |p| p.write(&data)).unwrap();
        }
        STANDARD.encode(zip.finish().unwrap())
    };
    let a = book("a.Text", r#"t="inlineStr"><is><t>Ferry</t></is>"#);
    let b = book("b.Text", r#"t="inlineStr"><is><t>Harbour</t></is>"#);
    let texts = articy_strings(vec![a.clone(), b]).unwrap();
    assert_eq!(texts["a.Text"], "Ferry");
    assert_eq!(texts["b.Text"], "Harbour");
    let other = book("a.Text", r#"t="inlineStr"><is><t>Boat</t></is>"#);
    assert!(articy_strings(vec![a, other]).is_err());
    assert!(articy_strings(vec![book("a.Text", r#"t="str"><f>1+1</f><v>2</v>"#)]).is_err());
}
