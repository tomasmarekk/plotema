use super::*;

// Fountain encodes relative nesting with the number of leading hashes.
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

    pub(super) fn open(&mut self, line: &str, scenes: &mut [Scene]) -> Result<()> {
        let rest = line.trim_start_matches('#');
        let rank = line.len() - rest.len();
        let title = rest.trim();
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

    pub(super) fn finish(mut self, project: &mut Project) {
        if self.groups == 0 {
            return;
        }
        self.attach(&mut project.scenes);
        self.close_to(0);
        project.outline = Some(self.roots);
    }
}
