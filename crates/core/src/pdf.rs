//! The reader and the file use one pagination pass each, both from the same
//! immutable settings. Accept script content, never client-supplied PDF objects,
//! paths, font programs or coordinates. Page selection precedes font mapping.
use crate::{
    Error::{Invalid, PdfGlyphs, PdfSize},
    Result,
    emphasis::{self, Emphasis},
    pagination::{self, Layout, Page},
};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use miniz_oxide::deflate::compress_to_vec_zlib;
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fmt::Write as _;
use std::sync::OnceLock;
use ttf_parser::Face;
use unicode_width::UnicodeWidthChar;

const LIMIT: usize = 32 * 1024 * 1024;
static PROGRAMS: [OnceLock<Vec<u8>>; 3] = [const { OnceLock::new() }; 3];
const TYPEFACES: [(&str, &[u8]); 3] = [
    (
        "CourierPrime-Regular",
        include_bytes!("../../../public/fonts/CourierPrime-Regular.ttf"),
    ),
    (
        "CourierPrime-Bold",
        include_bytes!("../../../public/fonts/CourierPrime-Bold.ttf"),
    ),
    (
        "DroidSansFallback",
        include_bytes!("../../../public/fonts/DroidSansFallback.ttf"),
    ),
];

// Object numbers are internal unsigned integers. All text derived from the
// screenplay is either a hexadecimal CID string or a UTF-16BE hex string.
struct Document {
    bytes: Vec<u8>,
    offsets: Vec<usize>,
}

impl Document {
    fn new() -> Self {
        Self {
            bytes: b"%PDF-1.7\n%\xE2\xE3\xCF\xD3\n".to_vec(),
            offsets: vec![0],
        }
    }

    fn reserve(&mut self) -> usize {
        self.offsets.push(0);
        self.offsets.len() - 1
    }

    fn write(&mut self, id: usize, value: &str, data: Option<&[u8]>) {
        self.offsets[id] = self.bytes.len();
        self.bytes
            .extend_from_slice(format!("{id} 0 obj\n{value}").as_bytes());
        if let Some(data) = data {
            self.bytes.extend_from_slice(b"\nstream\n");
            self.bytes.extend_from_slice(data);
            self.bytes.extend_from_slice(b"\nendstream");
        }
        self.bytes.extend_from_slice(b"\nendobj\n");
    }

    fn object(&mut self, value: &str) -> usize {
        let id = self.reserve();
        self.write(id, value, None);
        id
    }

    fn stream(&mut self, data: &[u8], extra: &str) -> usize {
        let id = self.reserve();
        let dict = format!("<< /Length {} /Filter /FlateDecode {extra} >>", data.len());
        self.write(id, &dict, Some(data));
        id
    }

    fn compressed(&mut self, bytes: &[u8]) -> usize {
        self.stream(&compress_to_vec_zlib(bytes, 4), "")
    }

    fn finish(mut self, catalog: usize) -> Result<Vec<u8>> {
        let start = self.bytes.len();
        let count = self.offsets.len();
        let mut table = format!("xref\n0 {count}\n0000000000 65535 f \n");
        for offset in &self.offsets[1..] {
            debug_assert_ne!(*offset, 0);
            writeln!(table, "{offset:010} 00000 n ").unwrap();
        }
        write!(
            table,
            "trailer\n<< /Size {count} /Root {catalog} 0 R >>\nstartxref\n{start}\n%%EOF\n"
        )
        .unwrap();
        self.bytes.extend_from_slice(table.as_bytes());
        if self.bytes.len() > LIMIT {
            return Err(PdfSize);
        }
        Ok(self.bytes)
    }
}

fn utf16(value: &str) -> String {
    let mut result = String::new();
    for unit in value.encode_utf16() {
        write!(result, "{unit:04X}").unwrap();
    }
    result
}

struct Font {
    face: Face<'static>,
    ids: BTreeMap<char, u16>,
    chars: Vec<(char, u16, u16)>,
}

impl Font {
    fn new(data: &'static [u8]) -> Result<Self> {
        Ok(Self {
            face: Face::parse(data, 0).map_err(|_| Invalid("Invalid bundled font"))?,
            ids: BTreeMap::new(),
            chars: vec![],
        })
    }

    fn code(&mut self, c: char) -> Option<(u16, u16)> {
        if let Some(&id) = self.ids.get(&c) {
            return Some((id, self.chars[usize::from(id) - 1].2));
        }
        let glyph = self.face.glyph_index(c)?.0;
        if glyph == 0 {
            return None;
        }
        let width = match c.width()? {
            1 => 600,
            2 => 1200,
            _ => return None,
        };
        let id = u16::try_from(self.chars.len() + 1).ok()?;
        self.ids.insert(c, id);
        self.chars.push((c, glyph, width));
        Some((id, width))
    }

    fn embed(&self, doc: &mut Document, index: usize) -> usize {
        let (name, bytes) = TYPEFACES[index];
        let program = PROGRAMS[index].get_or_init(|| compress_to_vec_zlib(bytes, 6));
        let file = doc.stream(program, &format!("/Length1 {}", bytes.len()));
        let scale = |v: i16| i32::from(v) * 1000 / i32::from(self.face.units_per_em());
        let bounds = self.face.global_bounding_box();
        let ascent = scale(self.face.ascender());
        let descent = scale(self.face.descender());
        let cap = self.face.capital_height().map(scale).unwrap_or(ascent);
        let descriptor=doc.object(&format!(
            "<< /Type /FontDescriptor /FontName /{name} /Flags 5 /ItalicAngle 0 /Ascent {ascent} /Descent {descent} /CapHeight {cap} /StemV {} /FontBBox [{} {} {} {}] /FontFile2 {file} 0 R >>",
            if index==1 {120} else {80},scale(bounds.x_min),scale(bounds.y_min),scale(bounds.x_max),scale(bounds.y_max)
        ));
        let mut glyphs = vec![0, 0];
        let mut widths = String::new();
        let mut cmap = String::from(
            "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /PlotemaUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
        );
        let mut id = 0;
        for cells in self.chars.chunks(100) {
            writeln!(cmap, "{} beginbfchar", cells.len()).unwrap();
            for &(ch, glyph, width) in cells {
                id += 1;
                glyphs.extend_from_slice(&glyph.to_be_bytes());
                write!(widths, "{width} ").unwrap();
                writeln!(cmap, "<{id:04X}> <{}>", utf16(&ch.to_string())).unwrap();
            }
            cmap.push_str("endbfchar\n");
        }
        cmap.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
        let mapping = doc.compressed(&glyphs);
        let unicode = doc.compressed(cmap.as_bytes());
        let cid=doc.object(&format!("<< /Type /Font /Subtype /CIDFontType2 /BaseFont /{name} /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor {descriptor} 0 R /DW 600 /W [1 [{widths}]] /CIDToGIDMap {mapping} 0 R >>"));
        doc.object(&format!("<< /Type /Font /Subtype /Type0 /BaseFont /{name} /Encoding /Identity-H /DescendantFonts [{cid} 0 R] /ToUnicode {unicode} 0 R >>"))
    }
}

// A small printed swatch is paired with an explicit color name and issue
// date, so the revision is still identifiable on a monochrome printer.
fn swatch(value: &str) -> (u8, u8, u8) {
    match value.split_whitespace().next().unwrap_or_default() {
        "BLUE" => (217, 234, 254),
        "PINK" => (251, 220, 231),
        "YELLOW" => (255, 244, 184),
        "GREEN" => (215, 242, 223),
        "GOLDENROD" => (255, 221, 145),
        "BUFF" => (245, 228, 198),
        "SALMON" => (255, 190, 171),
        "CHERRY" => (255, 155, 160),
        "TAN" => (227, 197, 164),
        _ => (255, 255, 255),
    }
}

// A type change never advances the baseline. Keep the text as searchable
// CID strings, shearing it about that baseline for italic and drawing the
// underline separately. The CJK fallback has only a regular face, so inline
// bold there uses a light stroke on the same glyph (no duplicate text).
fn span(
    commands: &mut String,
    fonts: &mut [Font; 3],
    text: &str,
    style: Emphasis,
    line_bold: bool,
    start: f64,
    y: f64,
) -> Result<f64> {
    let primary = usize::from(line_bold || style.bold);
    let mut x = start;
    let mut run = None;
    for c in text.chars() {
        let (face, (cid, width)) = if let Some(code) = fonts[primary].code(c) {
            (primary, code)
        } else if style.bold
            && let Some(code) = fonts[0].code(c)
        {
            (0, code)
        } else {
            (2, fonts[2].code(c).ok_or(PdfGlyphs)?)
        };
        let stroke = style.bold && face != 1;
        if run != Some(face) {
            if let Some(old) = run {
                finish_span(commands, style.bold && old != 1);
            }
            if stroke {
                commands.push_str("q 0.32 w 1 j BT 2 Tr ");
            } else {
                commands.push_str("BT ");
            }
            write!(commands, "/F{face} 12 Tf ").unwrap();
            if style.italic {
                write!(commands, "1 0 0.20 1 {x:.2} {y:.2} Tm <").unwrap();
            } else {
                write!(commands, "{x:.2} {y:.2} Td <").unwrap();
            }
            run = Some(face);
        }
        write!(commands, "{cid:04X}").unwrap();
        x += f64::from(width) * 0.012;
        if commands.len() > LIMIT {
            return Err(PdfSize);
        }
    }
    if let Some(face) = run {
        finish_span(commands, style.bold && face != 1);
    }
    if style.underline && x > start {
        let bottom = y - 2.1;
        writeln!(
            commands,
            "q 0.55 w {start:.2} {bottom:.2} m {x:.2} {bottom:.2} l S Q"
        )
        .unwrap();
    }
    Ok(x)
}

fn finish_span(commands: &mut String, stroke: bool) {
    commands.push_str(if stroke { "> Tj ET Q\n" } else { "> Tj ET\n" });
}

fn draw(page: &Page, width: f64, height: f64, fonts: &mut [Font; 3]) -> Result<String> {
    let mut commands = String::new();
    // Paint the background first so a highlight cannot obscure the descenders
    // or underlines of a preceding row. Keep the text black and searchable.
    for line in page.lines.iter().filter(|l| l.highlight) {
        let w = line.width.unwrap_or_default().min(width - line.x);
        if w > 0.0 {
            writeln!(
                commands,
                "q 1 0.8784 0.5098 rg {:.2} {:.2} {w:.2} 12 re f Q",
                line.x,
                height - line.y - 3.0
            )
            .unwrap();
        }
    }
    for line in &page.lines {
        if line.kind == "revision" && line.y == 36.0 {
            let (r, g, b) = swatch(&line.text);
            let unit = |v: u8| f64::from(v) / 255.0;
            writeln!(
                commands,
                "q {:.4} {:.4} {:.4} rg 0.4 G 0.5 w 90 {:.2} 10 10 re B Q",
                unit(r),
                unit(g),
                unit(b),
                height - 36.0
            )
            .unwrap();
        }
        let mut x = line.x;
        let y = height - line.y;
        if line.emphasis.is_empty() {
            span(
                &mut commands,
                fonts,
                &line.text,
                Emphasis::default(),
                line.bold,
                x,
                y,
            )?;
        } else {
            for (text, style) in emphasis::runs(&line.text, &line.emphasis) {
                x = span(&mut commands, fonts, text, style, line.bold, x, y)?;
            }
        }
    }
    Ok(commands)
}

struct Bookmark {
    text: String,
    page: usize,
    top: f64,
}

fn bookmarks(doc: &mut Document, items: &[Bookmark]) -> String {
    if items.is_empty() {
        return String::new();
    }
    let root = doc.reserve();
    let ids: Vec<_> = items.iter().map(|_| doc.reserve()).collect();
    for (i, b) in items.iter().enumerate() {
        let mut node = format!(
            "<< /Title <FEFF{}> /Parent {root} 0 R /Dest [{} 0 R /XYZ null {:.2} null]",
            utf16(&b.text),
            b.page,
            b.top
        );
        if i > 0 {
            write!(node, " /Prev {} 0 R", ids[i - 1]).unwrap()
        }
        if i + 1 < ids.len() {
            write!(node, " /Next {} 0 R", ids[i + 1]).unwrap()
        }
        node.push_str(" >>");
        doc.write(ids[i], &node, None);
    }
    doc.write(
        root,
        &format!(
            "<< /Type /Outlines /First {} 0 R /Last {} 0 R /Count {} >>",
            ids[0],
            ids.last().unwrap(),
            items.len()
        ),
        None,
    );
    format!(" /Outlines {root} 0 R")
}

fn encode(layout: Layout) -> Result<Vec<u8>> {
    let mut doc = Document::new();
    let mut fonts = [
        Font::new(TYPEFACES[0].1)?,
        Font::new(TYPEFACES[1].1)?,
        Font::new(TYPEFACES[2].1)?,
    ];
    let parent = doc.reserve();
    let mut children = String::new();
    let mut labels = String::new();
    let mut outline = Vec::new();
    for (i, page) in layout.pages.iter().enumerate() {
        let text = draw(page, layout.width, layout.height, &mut fonts)?;
        let stream = doc.compressed(text.as_bytes());
        let child = doc.object(&format!(
            "<< /Type /Page /Parent {parent} 0 R /Contents {stream} 0 R >>"
        ));
        write!(children, "{child} 0 R ").unwrap();
        if page.number == 0 {
            write!(labels, "{i} << /P (Title) >> ").unwrap();
        } else if let Some(label) = &page.label {
            if let Ok(value) = label.parse::<usize>()
                && value > 0
                && value.to_string() == *label
            {
                write!(labels, "{i} << /S /D /St {value} >> ").unwrap();
            } else {
                write!(labels, "{i} << /P <FEFF{}> >> ", utf16(label)).unwrap();
            }
        } else {
            write!(labels, "{i} << /S /D /St {} >> ", page.number).unwrap();
        }
        for line in &page.lines {
            if let Some(title) = &line.bookmark {
                outline.push(Bookmark {
                    text: title.clone(),
                    page: child,
                    top: layout.height - line.y + 24.0,
                });
            }
        }
        if doc.bytes.len() > LIMIT {
            return Err(PdfSize);
        }
    }
    let mut resources = String::new();
    for (i, font) in fonts.iter().enumerate() {
        if !font.chars.is_empty() {
            let id = font.embed(&mut doc, i);
            write!(resources, "/F{i} {id} 0 R ").unwrap();
        }
    }
    doc.write(parent,&format!("<< /Type /Pages /Count {} /Kids [{children}] /MediaBox [0 0 {:.2} {:.2}] /Resources << /Font << {resources} >> >> >>",layout.pages.len(),layout.width,layout.height),None);
    let links = bookmarks(&mut doc, &outline);
    let root = doc.object(&format!(
        "<< /Type /Catalog /Pages {parent} 0 R /PageLabels << /Nums [{labels}] >>{links} >>"
    ));
    doc.finish(root)
}

pub(super) fn export(mut payload: Value) -> Result<String> {
    let subset = payload.as_object_mut().and_then(|o| o.remove("pages"));
    let layout = pagination::paginate(crate::parse(payload)?)?;
    selected(layout, subset.map(crate::parse).transpose()?)
}

pub(crate) fn sides(layout: Layout) -> Result<String> {
    selected(layout, None)
}

pub(crate) fn edition(
    mut layout: Layout,
    pages: Option<Vec<usize>>,
    project: &crate::model::Project,
) -> Result<String> {
    // Only the visual plan is serialized. Recover the complete heading from
    // the exact saved revision, never from the current working document.
    let mut seen = HashSet::new();
    for page in &mut layout.pages {
        for line in &mut page.lines {
            if line.kind == "heading"
                && let Some(index) = line.scene
                && seen.insert(index)
            {
                let scene = project.scenes.get(index).ok_or(crate::Error::Corrupt)?;
                line.bookmark = Some(crate::screenplay::heading(scene, true).to_uppercase());
            }
        }
    }
    selected(layout, pages)
}

pub(crate) fn selected(mut layout: Layout, subset: Option<Vec<usize>>) -> Result<String> {
    if let Some(pages) = subset {
        if pages.is_empty()
            || pages.windows(2).any(|w| w[0] >= w[1])
            || pages.len() > layout.pages.len()
        {
            return Err(Invalid("Select distinct pages in ascending order"));
        }
        layout
            .pages
            .retain(|p| pages.binary_search(&p.number).is_ok());
        if layout.pages.len() != pages.len() {
            return Err(Invalid("Page is outside the screenplay"));
        }
    }
    Ok(STANDARD.encode(encode(layout)?))
}
