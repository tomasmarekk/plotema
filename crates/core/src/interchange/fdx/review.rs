//! Observe the same XML tree and scene cursor as the importer. No second parse,
//! no draft mutations and no source XML or binary payloads in the project.
use super::{Node, Script, enabled};
use serde::Serialize;
use std::collections::BTreeMap;

const EXAMPLES: usize = 100;
const EXCERPT: usize = 320;

#[derive(Default)]
pub(in crate::interchange) struct Review(BTreeMap<&'static str, Group>);

#[derive(Default, Serialize)]
pub(in crate::interchange) struct Group {
    count: usize,
    items: Vec<Item>,
}

#[derive(Serialize)]
struct Item {
    line: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    scene: Option<usize>,
    detail: String,
    text: String,
    truncated: bool,
}

#[derive(Clone, Copy)]
struct Place {
    scene: Option<usize>,
    omitted: bool,
}

impl Place {
    fn current(script: &Script, planning: bool) -> Self {
        Self {
            scene: if planning {
                None
            } else {
                script.project.scenes.len().checked_sub(1)
            },
            omitted: !planning && script.omitted(),
        }
    }
}

fn populated(node: Node) -> bool {
    node.children()
        .any(|n| n.is_element() || (n.is_text() && !n.text().unwrap_or_default().trim().is_empty()))
}

fn visible(node: Node) -> bool {
    node.children()
        .any(|n| n.is_text() && !n.text().unwrap_or_default().trim().is_empty())
}

fn excerpt(node: Node) -> (String, bool) {
    let mut chars = node
        .children()
        .filter(|n| n.is_text())
        .filter_map(|n| n.text())
        .flat_map(str::chars);
    let text = chars.by_ref().take(EXCERPT).collect();
    (text, chars.next().is_some())
}

fn detail<'a>(node: Node<'a, '_>) -> &'a str {
    node.attribute("Type")
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| node.tag_name().name())
}

fn marked(value: Option<&str>) -> bool {
    value.is_some_and(|v| !matches!(v.trim(), "" | "0" | "-1"))
}

impl Review {
    fn record(&mut self, kind: &'static str, node: Node, scene: Option<usize>, detail: &str) {
        let group = self.0.entry(kind).or_default();
        group.count += 1;
        if group.items.len() >= EXAMPLES {
            return;
        }
        let (text, truncated) = if node.has_tag_name("Text") {
            excerpt(node)
        } else if node.has_tag_name("Paragraph") {
            let mut runs = node.children().filter(|n| n.has_tag_name("Text"));
            let mut chars = runs
                .by_ref()
                .flat_map(|n| n.children())
                .filter(|n| n.is_text())
                .filter_map(|n| n.text())
                .flat_map(str::chars);
            (
                chars.by_ref().take(EXCERPT).collect(),
                chars.next().is_some(),
            )
        } else {
            (String::new(), false)
        };
        group.items.push(Item {
            line: node.range().start,
            scene,
            detail: detail.chars().take(80).collect(),
            text,
            truncated,
        });
    }

    // Offsets are bounded by the input. Convert the retained examples in a
    // single pass instead of rescanning a long file once per finding.
    pub(in crate::interchange) fn finish(mut self, input: &str) -> BTreeMap<&'static str, Group> {
        let mut retained: Vec<_> = self.0.values_mut().flat_map(|g| &mut g.items).collect();
        retained.sort_unstable_by_key(|item| item.line);
        let mut line = 1;
        let mut offset = 0;
        for item in retained {
            let next = item.line;
            for (idx, byte) in input.as_bytes()[offset..next].iter().enumerate() {
                if *byte == b'\n'
                    || (*byte == b'\r' && input.as_bytes().get(offset + idx + 1) != Some(&b'\n'))
                {
                    line += 1;
                }
            }
            offset = next;
            item.line = line;
        }
        self.0
    }

    pub(super) fn document(&mut self, root: Node, content: Node) {
        for node in root.children().filter(|n| n.is_element() && *n != content) {
            let name = node.tag_name().name();
            match name {
                "LockedPages" if populated(node) => self.record("production", node, None, name),
                "Revisions" if enabled(node.attribute("RevisionMode")) => {
                    self.record("revision", node, None, name)
                }
                "AltCollection" | "UnanchoredScriptNotes" if populated(node) => {
                    let kind = if name == "AltCollection" {
                        "alternates"
                    } else {
                        "notes"
                    };
                    let mut runs = node
                        .descendants()
                        .filter(|n| n.has_tag_name("Text") && visible(*n))
                        .peekable();
                    if runs.peek().is_none() {
                        self.record(kind, node, None, name);
                    }
                    for run in runs {
                        self.record(kind, run, None, name);
                    }
                }
                "DisplayBoards" => {
                    for board in node
                        .children()
                        .filter(|n| n.has_tag_name("DisplayBoard") && populated(*n))
                    {
                        self.record("production", board, None, detail(board));
                    }
                }
                "TitlePage" => {
                    if let Some(page) = node.children().find(|n| n.has_tag_name("Content")) {
                        for run in page
                            .descendants()
                            .filter(|n| n.has_tag_name("Text") && visible(*n))
                        {
                            let direct = run.parent().is_some_and(|p| {
                                p.has_tag_name("Paragraph") && p.parent() == Some(page)
                            });
                            if !direct {
                                self.record("skipped", run, None, name);
                            } else {
                                self.marks(run, None, false);
                            }
                        }
                    }
                }
                "Content" => self.unknown(
                    node,
                    Place {
                        scene: None,
                        omitted: false,
                    },
                ),
                _ => {}
            }
        }
    }

    fn marks(&mut self, run: Node, scene: Option<usize>, emphasis: bool) {
        if marked(run.attribute("RevisionID")) {
            self.record("revision", run, scene, run.attribute("RevisionID").unwrap());
        }
        if marked(run.attribute("TagNumber")) {
            self.record("production", run, scene, "TagNumber");
        }
        if let Some(style) = run.attribute("Style") {
            let unsupported: Vec<_> = style
                .split(|c: char| c == '+' || c == ',' || c.is_whitespace())
                .filter(|s| {
                    !s.is_empty()
                        && !s.eq_ignore_ascii_case("normal")
                        && !(emphasis
                            && ["Bold", "Italic", "Underline"]
                                .iter()
                                .any(|ok| s.eq_ignore_ascii_case(ok)))
                })
                .take(8)
                .map(|s| s.chars().take(40).collect::<String>())
                .collect();
            if !unsupported.is_empty() {
                self.record("style", run, scene, &unsupported.join("+"));
            }
        }
    }

    pub(super) fn extension(&mut self, node: Node, script: &Script, planning: bool) {
        self.unknown(node, Place::current(script, planning));
    }

    fn unknown(&mut self, node: Node, place: Place) {
        for child in node.descendants().filter(Node::is_element) {
            if child.has_tag_name("Text") && visible(child) {
                self.record(
                    if place.omitted { "omitted" } else { "skipped" },
                    child,
                    place.scene,
                    detail(node),
                );
            } else if child.has_tag_name("Image") {
                self.record("production", child, place.scene, "Image");
            }
        }
    }

    pub(super) fn paragraph(
        &mut self,
        p: Node,
        dual: Option<Node>,
        script: &Script,
        planning: bool,
    ) {
        let place = Place::current(script, planning);
        let kind = p.attribute("Type").unwrap_or_default();
        let heading = matches!(kind, "Scene Heading" | "Omitted Scene");
        let placeholder =
            place.omitted && heading && super::text(p).trim().eq_ignore_ascii_case("OMITTED");
        let properties = heading
            .then(|| p.children().find(|n| n.has_tag_name("SceneProperties")))
            .flatten();
        let summary = properties.and_then(|n| n.children().find(|c| c.has_tag_name("Summary")));
        let block = matches!(
            kind,
            "Action" | "General" | "Dialogue" | "Parenthetical" | "Transition" | ""
        );
        let custom = !heading
            && !block
            && dual.is_none()
            && !matches!(
                kind,
                "Character" | "Summary" | "Note" | "Outline 1" | "Outline 2" | "Outline 3"
            );
        if custom && !place.omitted && p.children().any(|n| n.has_tag_name("Text") && visible(n)) {
            self.record("action", p, place.scene, kind);
        }
        let side = |n: Node| {
            dual.is_some()
                && n.parent() == dual
                && n.has_tag_name("Paragraph")
                && matches!(
                    n.attribute("Type"),
                    Some(
                        "Character"
                            | "Parenthetical"
                            | "Dialogue"
                            | "Action"
                            | "General"
                            | "Transition"
                    )
                )
        };
        for node in p.descendants().filter(Node::is_element) {
            if matches!(node.tag_name().name(), "Image" | "DynamicLabel" | "Tabstop") {
                self.record("production", node, place.scene, node.tag_name().name());
            }
            if !node.has_tag_name("Text") || !visible(node) {
                continue;
            }
            let parent = node.parent().unwrap();
            let container = parent.parent();
            let in_notes = parent.has_tag_name("Paragraph")
                && container.is_some_and(|n| {
                    n.has_tag_name("ScriptNote")
                        && n.parent().is_some_and(|host| host == p || side(host))
                });
            let in_summary =
                parent.has_tag_name("Paragraph") && summary.is_some() && container == summary;
            let direct = parent == p && dual.is_none();
            let paired = side(parent);
            if place.omitted {
                if !direct || !placeholder {
                    self.record("omitted", node, place.scene, detail(parent));
                }
            } else if direct || paired || in_notes || in_summary {
                let styled = direct && (block || custom)
                    || paired && parent.attribute("Type") != Some("Character");
                self.marks(node, place.scene, styled);
            } else {
                self.record("skipped", node, place.scene, detail(parent));
            }
        }
    }
}
