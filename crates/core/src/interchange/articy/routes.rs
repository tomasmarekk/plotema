use super::*;

// A container is a boundary, not a shortcut from every entry to every exit.
// Its input pins lead to children. A child can return to a specific output.
pub(super) struct Graph<'a> {
    pub pages: Vec<Page<'a>>,
    by_pin: HashMap<Id, (usize, &'a Pin)>,
    by_object: HashMap<Id, usize>,
}
pub(super) struct Page<'a> {
    pub id: Id,
    pub object: &'a Object,
    port: Option<(&'a Pin, usize, bool)>,
}
impl Page<'_> {
    pub fn title(&self) -> String {
        let mut title = self.object.title();
        if let Some((_, n, exit)) = self.port
            && (exit || n > 0)
        {
            title.push_str(&format!(" · {} {}", if exit { "OUT" } else { "IN" }, n + 1));
        }
        title
    }
}
impl<'a> Graph<'a> {
    pub fn new(objects: &'a [Object]) -> Result<Self> {
        let mut pages = vec![];
        let mut by_pin = HashMap::new();
        let mut by_object = HashMap::new();
        let parents: HashSet<_> = objects.iter().map(|o| o.fields.parent).collect();
        for object in objects.iter().filter(|o| o.kind != "Entity") {
            let f = &object.fields;
            let start = pages.len();
            by_object.insert(f.id, start);
            let split = object.container()
                && (parents.contains(&f.id)
                    || f.input_pins.iter().any(|p| !p.connections.is_empty()));
            if split {
                for (exit, pins) in [(false, &f.input_pins), (true, &f.output_pins)] {
                    if !exit && pins.is_empty() {
                        pages.push(Page {
                            id: f.id,
                            object,
                            port: None,
                        });
                    }
                    for (n, pin) in pins.iter().enumerate() {
                        by_pin.insert(pin.id, (pages.len(), pin));
                        pages.push(Page {
                            id: if exit || n > 0 { pin.id } else { f.id },
                            object,
                            port: Some((pin, n, exit)),
                        });
                    }
                }
            } else {
                for pin in &f.input_pins {
                    by_pin.insert(pin.id, (start, pin));
                }
                pages.push(Page {
                    id: f.id,
                    object,
                    port: None,
                });
            }
            if pages.len() > MAX_SCENES {
                return Err(Invalid(LIMIT));
            }
        }
        Ok(Self {
            pages,
            by_pin,
            by_object,
        })
    }

    fn destination(&self, link: &Link) -> Option<(&Page<'_>, Option<&Pin>)> {
        if link.target_pin.0 != 0 {
            let (index, pin) = self.by_pin.get(&link.target_pin)?;
            let page = &self.pages[*index];
            if link.target.0 != 0 && page.object.fields.id != link.target {
                return None;
            }
            Some((page, Some(pin)))
        } else {
            let page = &self.pages[*self.by_object.get(&link.target)?];
            let pins = &page.object.fields.input_pins;
            (pins.len() <= 1).then(|| (page, pins.first()))
        }
    }

    pub fn routes(
        &self,
        page: &Page<'_>,
        scope: &str,
        issues: &mut Vec<Issue>,
        budget: &mut Budget,
        rules: &rules::Rules,
    ) -> Result<(Vec<Choice>, usize, bool)> {
        let o = page.object;
        let f = &o.fields;
        let mut outgoing = vec![];
        let mut blocked = 0;
        let unparsed = o.scripted() && !rules.parsed(f.id);
        if unparsed {
            budget.charge(f.expression.len())?;
            issues.push(Issue {
                destination: None,
                kind: "script",
                detail: f.expression.clone(),
            });
        }
        let pins = if let Some((pin, _, _)) = page.port {
            std::slice::from_ref(pin)
        } else {
            for pin in &f.input_pins {
                if !pin.text.is_empty() && !rules.parsed(pin.id) {
                    issues.push(Issue {
                        destination: None,
                        kind: "script",
                        detail: format!("{} · {}", pin.id.hex(), pin.text),
                    });
                }
                for link in &pin.connections {
                    issues.push(Issue {
                        destination: None,
                        kind: "route",
                        detail: link.description(),
                    });
                    blocked += 1;
                }
            }
            if o.container()
                && f.input_pins.is_empty()
                && f.output_pins
                    .iter()
                    .any(|p| self.by_pin.contains_key(&p.id))
            {
                &[][..]
            } else {
                &f.output_pins[..]
            }
        };
        let mut finishes = false;
        let mut choices = vec![];
        let end = Link::default();
        for (slot, pin) in pins.iter().enumerate() {
            let unparsed_pin = !pin.text.is_empty() && !rules.parsed(pin.id);
            if unparsed_pin {
                issues.push(Issue {
                    destination: None,
                    kind: "script",
                    detail: format!("{} · {}", pin.id.hex(), pin.text),
                });
            }
            for link in &pin.connections {
                outgoing.push((pin.id, slot, unparsed_pin, Some(link)));
            }
            if pin.connections.is_empty()
                && !unparsed
                && !unparsed_pin
                && (o.kind == "Instruction"
                    || (!pin.text.is_empty() && page.port.is_none_or(|(_, _, exit)| exit)))
            {
                outgoing.push((pin.id, slot, false, None));
            }
        }
        if o.kind == "Jump" {
            outgoing.push((f.id, 0, false, Some(&f.jump)));
        }
        if o.kind == "Instruction" && pins.is_empty() && !unparsed {
            outgoing.push((f.id, 0, false, None));
        }
        let mut occurrences = HashMap::new();
        for (origin, slot, scripted, route) in outgoing {
            let link = route.unwrap_or(&end);
            let to = route.and_then(|l| self.destination(l));
            let guard = to.and_then(|(page, pin)| {
                if page.port.is_some_and(|(_, _, exit)| exit) {
                    None
                } else {
                    pin.filter(|p| !p.text.is_empty()).map(|p| p.id)
                }
            });
            let resolved = route.is_none() || to.is_some();
            let supported = !scripted && !unparsed && guard.is_none_or(|id| rules.parsed(id));
            if resolved
                && supported
                && let Some(logic) =
                    rules.route(f.id, origin, guard, o.kind == "Condition" && slot == 1)
            {
                let target = to.map_or(page, |(target, _)| target);
                let menu = &target.object.fields.menu_text;
                let label = if route.is_some() && link.label.trim().is_empty() {
                    menu
                } else {
                    &link.label
                };
                budget
                    .charge(label.len() + 160 + 128 * (logic.tests.len() + logic.effects.len()))?;
                let n = occurrences
                    .entry((origin, target.id, link.target_pin))
                    .or_insert(0);
                *n += 1;
                let target_id = target.id.key(scope);
                let destination = if route.is_none() {
                    finishes = true;
                    format!("end-{target_id}")
                } else {
                    target_id
                };
                choices.push(Choice {
                    id: format!(
                        "link-{}-{:x}-{:x}-{n}",
                        origin.key(scope),
                        target.id.0,
                        link.target_pin.0
                    ),
                    label: label.clone(),
                    target: destination,
                    condition: String::new(),
                    effect: String::new(),
                    once: false,
                    prior: None,
                    logic: (!logic.tests.is_empty() || !logic.effects.is_empty()).then_some(logic),
                    translations: None,
                });
            } else {
                budget.charge(link.label.len() + 80)?;
                issues.push(Issue {
                    destination: to.map(|(target, _)| target.id.key(scope)),
                    kind: if !resolved {
                        "route"
                    } else if !supported {
                        "blocked"
                    } else {
                        "composition"
                    },
                    detail: link.description(),
                });
                blocked += 1;
            }
        }
        Ok((choices, blocked, finishes))
    }
}
impl Link {
    fn description(&self) -> String {
        format!(
            "{} → {} · {}",
            self.label,
            self.target.hex(),
            self.target_pin.hex()
        )
    }
}
