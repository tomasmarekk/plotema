//! Browser-independent print handoffs. No links, web fonts, external images or
//! script. A card has a minimum trim size and can grow to fit longer copy.
use super::Card;
use crate::{Error::Invalid, Result, interchange::MAX_EXPORT};
use std::fmt::{self, Write};

const STYLE: &str = r#"
@page{size:auto;margin:13mm}
*{box-sizing:border-box}
body{margin:0;color:#18272e;background:#e6eceb;font:11pt/1.48 Arial,Helvetica,sans-serif;overflow-wrap:anywhere;-webkit-print-color-adjust:exact;print-color-adjust:exact}
main{max-width:210mm;margin:9mm auto;background:white;box-shadow:0 2mm 7mm #1b323715;padding:15mm 17mm}
header{margin-bottom:8mm;border-top:3pt solid #195959;border-bottom:1pt solid #7d9696;padding:4mm 0 6mm;break-inside:avoid;break-after:avoid}
h1,h2,p,dl,dd{margin:0}
h1,h2,.synopsis{font-family:Georgia,"Times New Roman",serif}
h1{font-size:30pt;line-height:1.07;letter-spacing:-.02em;margin-top:3mm}
h2{font-size:17pt;line-height:1.16;letter-spacing:-.01em;margin:1.5mm 0 2.5mm}
.rail,.data,dt,.number{font:700 8pt/1.4 Arial,Helvetica,sans-serif;letter-spacing:.08em;text-transform:uppercase}
.rail,.data{display:flex;flex-wrap:wrap;align-items:baseline;gap:1mm 3mm;color:#365558;font-variant-numeric:tabular-nums}
.rail>span:last-child,.length{margin-left:auto}
.rail>span:first-child{color:#145857}
article{border-bottom:.6pt solid #c7d3d4;padding:0 0 5mm;margin:0 0 6mm}
.lead{break-inside:avoid;break-after:avoid}
.data{letter-spacing:.045em}
.data bdi{font-weight:500;letter-spacing:normal;text-transform:none}
.number{color:#164f54;border-left:3pt solid #1b6866;padding-left:2mm}
.omitted{color:#883b23}
.heading{font:700 9pt/1.35 "Courier New",monospace;color:#395254;white-space:pre-wrap;margin:0 0 2mm}
.synopsis{font-size:12pt;line-height:1.5;white-space:pre-wrap;orphans:3;widows:3}
dl{margin-top:3.5mm;color:#304449;font-size:9pt}
dt{color:#366263;margin-top:1.5mm;break-after:avoid}
dd{white-space:pre-wrap}
dd bdi{font-weight:700}
.treatment article{break-inside:avoid;padding-bottom:4mm;margin-bottom:4mm}
.treatment dl{margin-top:2mm;break-inside:avoid}
.treatment dt{float:left;clear:left;width:15mm;margin:0}
.treatment dd{margin-left:17mm}
.cards main{padding:0;background:transparent;box-shadow:none}
.cards header,.cards article{width:5in;max-width:100%;margin:0 auto 4mm}
.cards header{border:0;padding:0}
.cards h1{font-size:22pt}
.cards article{min-height:3in;background:white;border:.7pt dashed #73898d;padding:4mm 5mm;break-inside:avoid;box-decoration-break:clone;-webkit-box-decoration-break:clone}
.cards .rail{font-size:7.8pt;border-bottom:1pt solid #286266;padding-bottom:2mm;margin-bottom:3mm}
.cards .rail bdi{font-weight:600;text-transform:none;letter-spacing:.01em}
.cards .data,.cards .number{font-size:7.5pt}
.cards h2{font-size:15pt}
.cards .heading{font-size:8.5pt}
.cards .synopsis{font-size:11pt;line-height:1.4}
.cards dl{margin-top:3mm;padding-top:1mm;border-top:.5pt solid #c7d3d4}
.cards dt{font-size:7.5pt}
@media screen and (max-width:700px){main{margin:0 auto;padding:6mm}.cards main{padding:4mm}}
@media print{body{background:white}main{max-width:none;padding:0;margin:0;box-shadow:none}.cards header{display:none}.cards article:last-child{margin-bottom:0}}
"#;

// Stop even during expansion of a single escaped field or repeated group name.
struct Document(String);
impl Write for Document {
    fn write_str(&mut self, value: &str) -> fmt::Result {
        if value.len() > MAX_EXPORT - self.0.len() {
            return Err(fmt::Error);
        }
        self.0.push_str(value);
        Ok(())
    }
}

struct Text<'a>(&'a str);
impl fmt::Display for Text<'_> {
    fn fmt(&self, out: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut start = 0;
        for (i, c) in self.0.char_indices() {
            let entity = match c {
                '&' => "&amp;",
                '<' => "&lt;",
                '>' => "&gt;",
                '"' => "&quot;",
                '\'' => "&#39;",
                _ => continue,
            };
            out.write_str(&self.0[start..i])?;
            out.write_str(entity)?;
            start = i + 1;
        }
        out.write_str(&self.0[start..])
    }
}

pub(super) fn html(title: &str, revision: i64, rows: &[Card<'_>], cards: bool) -> Result<String> {
    let mut out = Document(String::new());
    out.render(Text(title), revision, rows, cards)
        .map_err(|_| Invalid("Export exceeds 64 MiB"))?;
    Ok(out.0)
}

impl Document {
    fn render(
        &mut self,
        title: Text<'_>,
        revision: i64,
        rows: &[Card<'_>],
        cards: bool,
    ) -> fmt::Result {
        let (style, name) = if cards {
            ("cards", "Scene cards")
        } else {
            ("treatment", "Scene treatment")
        };
        let count = rows.len();
        let noun = if count == 1 { "scene" } else { "scenes" };
        write!(
            self,
            r#"<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} — {name}</title><style>{STYLE}</style></head>
<body class="{style}"><main><header><div class="rail"><span>{name}</span><span>{count} {noun} · Revision {revision}</span></div>
<h1 dir="auto">{title}</h1></header>"#
        )?;
        for row in rows {
            self.write_str("<article><div class=\"lead\">")?;
            if cards {
                write!(
                    self,
                    r#"<div class="rail"><bdi>{title}</bdi><span>Rev {revision}</span></div>"#
                )?;
            }
            write!(
                self,
                r#"<div class="data"><span class="number">Scene {:02}"#,
                row.order
            )?;
            if !row.number.is_empty() {
                write!(self, " · #{}", Text(row.number))?;
            }
            self.write_str("</span>")?;
            if !row.group.is_empty() {
                write!(self, "<bdi>{}</bdi>", Text(row.group))?;
            }
            if row.omitted {
                self.write_str(r#"<span class="omitted">Omitted</span>"#)?;
            }
            let seconds = row.stats.duration_ms / 1000;
            let fraction = format!(".{:03}", row.stats.duration_ms % 1000);
            let fraction = fraction.trim_end_matches('0').trim_end_matches('.');
            let estimate = if row.stats.estimated { "Est. " } else { "" };
            write!(
                self,
                r#"<span class="length">{} · {estimate}{}:{:02}{fraction}</span></div><h2 dir="auto">{}</h2>"#,
                row.status,
                seconds / 60,
                seconds % 60,
                Text(row.title)
            )?;
            if let Some(heading) = row.heading.filter(|h| !h.is_empty()) {
                write!(
                    self,
                    r#"<p class="heading" dir="auto">{}</p>"#,
                    Text(heading)
                )?;
            }
            write!(
                self,
                r#"</div><p class="synopsis" dir="auto">{}</p>"#,
                Text(row.synopsis)
            )?;
            self.details(row)?;
            self.write_str("</article>\n")?;
        }
        self.write_str("</main></body></html>")
    }

    fn details(&mut self, row: &Card<'_>) -> fmt::Result {
        if row.cast.is_empty() && row.beats.is_empty() {
            return Ok(());
        }
        self.write_str("<dl>")?;
        if !row.cast.is_empty() {
            self.write_str("<dt>Cast</dt><dd>")?;
            for (i, name) in row.cast.iter().enumerate() {
                if i > 0 {
                    self.write_str(" · ")?;
                }
                write!(self, "<bdi>{}</bdi>", Text(name))?;
            }
            self.write_str("</dd>")?;
        }
        if !row.beats.is_empty() {
            self.write_str("<dt>Beats</dt>")?;
            for (story, beat) in &row.beats {
                write!(
                    self,
                    r#"<dd dir="auto"><bdi>{}</bdi> / {}</dd>"#,
                    Text(story),
                    Text(beat)
                )?;
            }
        }
        self.write_str("</dl>")
    }
}
