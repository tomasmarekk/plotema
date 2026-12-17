use super::*;

// Fountain hashes and Final Draft outline elements both encode rank.
// Keep only actual ancestors on the stack, including at a jump from # to ###.
#[derive(Default)]
pub(super) struct Sections {
    roots: Vec<OutlineItem>,
    stack: Vec<Open>,
    groups: usize,
    attached: usize,
}

struct Open {
    rank: usize,
    title: String,
    summary: String,
    children: Vec<OutlineItem>,
}

impl Sections {
    fn push(&mut self, item: OutlineItem) {
        if let Some(parent) = self.stack.last_mut() {
            parent.children.push(item);
        } else {
            self.roots.push(item);
        }
    }

    fn close_to(&mut self, rank: usize) {
        while self.stack.last().is_some_and(|group| group.rank >= rank) {
            let group = self.stack.pop().unwrap();
            self.push(OutlineItem::Group {
                id: id(),
                title: group.title,
                kind: GroupKind::Folder,
                summary: group.summary,
                children: group.children,
            });
        }
    }

    // Consume each scene once, including any prologue before the first
    // section. The flat label mirrors the editor's innermost group for CSV.
    fn attach(&mut self, scenes: &mut [Scene]) {
        for scene in &mut scenes[self.attached..] {
            scene.section = self.stack.last().map(|g| g.title.clone());
            self.push(OutlineItem::Scene {
                id: scene.id.clone(),
            });
        }
        self.attached = scenes.len();
    }

    pub(super) fn open(&mut self, rank: usize, title: &str, scenes: &mut [Scene]) -> Result<()> {
        check_name(title)?;
        self.attach(scenes);
        self.close_to(rank);
        if self.stack.len() >= MAX_GROUP_DEPTH {
            return Err(Invalid("Outline exceeds 12 nested groups"));
        }
        if self.groups >= MAX_GROUPS {
            return Err(Invalid("Outline exceeds 10,000 groups"));
        }
        self.groups += 1;
        self.stack.push(Open {
            rank,
            title: title.into(),
            summary: String::new(),
            children: Vec::new(),
        });
        Ok(())
    }

    pub(super) fn summarize(&mut self, line: &str) {
        if let Some(group) = self.stack.last_mut() {
            if !group.summary.is_empty() {
                group.summary.push('\n');
            }
            group.summary.push_str(line.trim());
        }
    }

    pub(super) fn finish(mut self, script: &mut Script) -> Result<()> {
        if self.groups == 0 {
            return Ok(());
        }
        // A plan can arrive before the first page of script. Give the writer
        // one editable scene in the last group and retain all empty groups.
        script.scene()?;
        self.attach(&mut script.project.scenes);
        self.close_to(0);
        script.project.outline = Some(self.roots);
        Ok(())
    }
}

// Neither format has a closing section marker. A scene following its own
// subgroup would silently move inside that subgroup on a subsequent import.
pub(super) struct Heading<'a> {
    before: usize,
    pub depth: usize,
    pub title: &'a str,
    pub summary: &'a str,
}

pub(super) struct Headings<'a>(std::collections::VecDeque<Heading<'a>>);

impl<'a> Headings<'a> {
    pub fn new(project: &'a Project, options: &ScreenplayOptions) -> Result<Self> {
        let mut list = Self(Default::default());
        if options.sections {
            if let Some(items) = &project.outline {
                list.visit(items, 0, &mut 0)?;
            } else {
                let mut previous = None;
                for (before, scene) in project.scenes.iter().enumerate() {
                    let title = scene
                        .section
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty());
                    if title != previous {
                        let title = title.ok_or(UNSUPPORTED)?;
                        check_name(title)?;
                        list.0.push_back(Heading {
                            before,
                            depth: 1,
                            title,
                            summary: "",
                        });
                    }
                    previous = title;
                }
            }
        }
        Ok(list)
    }

    fn visit(&mut self, items: &'a [OutlineItem], depth: usize, scene: &mut usize) -> Result<()> {
        for item in items {
            match item {
                OutlineItem::Scene { .. } => {
                    if self.0.back().is_some_and(|h| h.depth > depth) {
                        return Err(UNSUPPORTED);
                    }
                    *scene += 1;
                }
                OutlineItem::Group {
                    title,
                    summary,
                    children,
                    ..
                } => {
                    self.0.push_back(Heading {
                        before: *scene,
                        depth: depth + 1,
                        title,
                        summary,
                    });
                    self.visit(children, depth + 1, scene)?;
                }
            }
        }
        Ok(())
    }

    pub fn before(&mut self, index: usize) -> impl Iterator<Item = Heading<'a>> {
        std::iter::from_fn(move || self.0.pop_front_if(|h| h.before == index))
    }
}

const UNSUPPORTED: crate::Error = Invalid(
    "Cannot close an outline group before a scene. Export without sections or use Plotema JSON",
);
