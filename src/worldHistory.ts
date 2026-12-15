import type { Key, Translate } from "./i18n"
import type { Project, WorldEntry, WorldField, WorldTemplate, WorldTrack } from "./model"
import { worldKindKeys, worldTargets, worldValue } from "./worldModel.ts"

type Summary = { key: Key; name: string }
type Named = { id: string; name: string }
const types: Record<WorldField["kind"], Key> = {
  text: "text",
  paragraph: "wtParagraph",
  number: "varNumber",
  switch: "varSwitch",
  list: "varEnum",
}
const beforeAfter = (a: string, b: string) => (a === b ? b : a + " → " + b)
const shorten = (s: string) => (s.length > 86 ? s.slice(0, 84).replace(/[\uD800-\uDBFF]$/, "") + "…" : s)
const brief = (items: string[]) =>
  items.slice(0, 6).join(", ") + (items.length > 6 ? " … +" + (items.length - 6) : "")

// Track ordered collections by identity. Renaming a list item or moving a
// field should not appear as a deletion and re-creation.
function ordered<T extends Named>(
  before: T[],
  after: T[],
  compare: (a: T, b: T) => string | undefined,
  describe: (row: T) => string = (row) => row.name,
) {
  const old = new Map(before.map((item, index) => [item.id, { item, index }]))
  const changes: string[] = []
  const reordered = before.length === after.length && after.every((item) => old.has(item.id))
  for (const [index, item] of after.entries()) {
    const prior = old.get(item.id)
    if (!prior) changes.push("+ " + describe(item))
    else {
      const description = compare(prior.item, item)
      const moved = reordered && prior.index !== index
      if (description || moved)
        changes.push(
          (description || item.name) + (moved ? " (" + (prior.index + 1) + " → " + (index + 1) + ")" : ""),
        )
    }
    old.delete(item.id)
  }
  for (const { item } of old.values()) changes.push("− " + describe(item))
  return changes
}

function fieldDefinition(field: WorldField, t: Translate) {
  return field.name + " (" + t(types[field.kind]) + ")"
}

function templateDetails(old: WorldTemplate, current: WorldTemplate, t: Translate) {
  const details: string[] = []
  if (old.color !== current.color) details.push(t("color") + " " + beforeAfter(old.color, current.color))
  const fields = ordered(
    old.fields,
    current.fields,
    (a, b) => {
      const edits: string[] = []
      if (a.kind !== b.kind) edits.push(beforeAfter(t(types[a.kind]), t(types[b.kind])))
      const options = ordered(a.options ?? [], b.options ?? [], (x, y) =>
        x.name !== y.name ? beforeAfter(x.name, y.name) : undefined,
      )
      if (options.length) edits.push(brief(options))
      if (a.name === b.name && !edits.length) return
      return [beforeAfter(a.name, b.name), ...edits].join(" · ")
    },
    (field) => fieldDefinition(field, t),
  )
  if (fields.length) details.push(t("wtFields") + " · " + brief(fields))
  return details
}

function index(project: Project) {
  const templates = new Map(project.world?.templates.map((t) => [t.id, t]))
  const fields = new Map(project.world?.templates.map((t) => [t.id, new Map(t.fields.map((f) => [f.id, f]))]))
  const targets = worldTargets(project)
  const assets = new Map(project.assets?.map((a) => [a.id, a.name]))
  return {
    owner: (track: WorldTrack) => targets.get("entry:" + track.entryId)?.name ?? track.entryId,
    template: (e: WorldEntry) => templates.get(e.templateId)?.name ?? e.templateId,
    field: (e: WorldEntry, id: string) => fields.get(e.templateId)?.get(id),
    asset: (id: string) => assets.get(id) ?? id,
    links: (e: WorldEntry, t: Translate) =>
      e.links.map((link) => {
        const id = link.kind + ":" + link.target
        const title = targets.get(id)?.name ?? link.target
        return {
          id,
          label: link.label,
          name: [link.label, t(worldKindKeys[link.kind]) + " · " + title].filter(Boolean).join(" → "),
        }
      }),
  }
}

// Keep long notes and paragraph text out of revision summaries. Order changes
// matter even when the states and actions themselves are unchanged.
function trackChanges(a: WorldTrack, b: WorldTrack, t: Translate) {
  const edits: string[] = []
  if (a.notes !== b.notes) edits.push(t("notes"))
  if (a.initial !== b.initial) {
    const label = (track: WorldTrack) =>
      track.states.find((s) => s.id === track.initial)?.label ?? t("wtUnset")
    edits.push(t("wctInitial") + " " + beforeAfter(label(a), label(b)))
  }
  const states = (track: WorldTrack) => track.states.map((state) => ({ ...state, name: state.label }))
  const changed = ordered(states(a), states(b), (x, y) => {
    const fields = []
    if (x.assetId !== y.assetId) fields.push(t("image"))
    if (x.link?.target !== y.link?.target || x.link?.kind !== y.link?.kind) fields.push(t("worldLinks"))
    if (x.label !== y.label || fields.length) return [beforeAfter(x.label, y.label), ...fields].join(" · ")
  })
  if (changed.length) edits.push(t("wctStates") + " · " + brief(changed))
  if (
    a.events.length !== b.events.length ||
    a.events.some((event, i) => {
      const current = b.events[i]
      return (
        event.id !== current.id ||
        event.blockId !== current.blockId ||
        event.expected !== current.expected ||
        event.next !== current.next ||
        event.note !== current.note
      )
    })
  )
    edits.push(t("wctEvents") + " " + beforeAfter(String(a.events.length), String(b.events.length)))
  return edits
}

export function worldHistory(a: Project, b: Project, t: Translate): Summary[] {
  if (!a.world && !b.world) return []
  const rows: Summary[] = []
  const before = index(a),
    after = index(b)
  const add = (key: Key, type: "worldTemplates" | "worldEntries", details: string[]) => {
    rows.push({ key, name: [t("world"), t(type), ...details].join(" · ") })
  }
  const templates = new Map(a.world?.templates.map((item) => [item.id, item]))
  for (const template of b.world?.templates ?? []) {
    const old = templates.get(template.id)
    templates.delete(template.id)
    if (!old) {
      add(
        "added",
        "worldTemplates",
        [
          template.name,
          t("wtFields") + " " + template.fields.length,
          brief(template.fields.map((f) => fieldDefinition(f, t))),
        ].filter(Boolean),
      )
      continue
    }
    const edits = templateDetails(old, template, t)
    if (old.name !== template.name || edits.length)
      add("edited", "worldTemplates", [beforeAfter(old.name, template.name), ...edits])
  }
  for (const old of templates.values())
    add("removed", "worldTemplates", [old.name, t("wtFields") + " " + old.fields.length])

  const entries = new Map(a.world?.entries.map((item) => [item.id, item]))
  for (const entry of b.world?.entries ?? []) {
    const old = entries.get(entry.id)
    entries.delete(entry.id)
    if (!old) {
      add("added", "worldEntries", [
        after.template(entry),
        entry.name,
        t(entry.status),
        t("wtFields") + " " + Object.keys(entry.values).length,
        t("worldLinks") + " " + entry.links.length,
        t("assets") + " " + entry.assetIds.length,
      ])
      continue
    }
    const edits: string[] = []
    if (old.status !== entry.status) edits.push(beforeAfter(t(old.status), t(entry.status)))
    if (old.description !== entry.description) edits.push(t("description"))
    if (old.aliases !== entry.aliases) edits.push(t("castAliases"))
    if (old.tags !== entry.tags) edits.push(t("tags"))
    // Rust may serialize object keys in a different order than an editor.
    const ids = new Set([...Object.keys(old.values), ...Object.keys(entry.values)])
    const values: string[] = []
    for (const id of ids) {
      const was = Object.hasOwn(old.values, id),
        now = Object.hasOwn(entry.values, id)
      if (was === now && old.values[id] === entry.values[id]) continue
      const from = before.field(old, id),
        to = after.field(entry, id)
      const left = was && from ? shorten(worldValue(old, from, t)) : t("wtUnset")
      const right = now && to ? shorten(worldValue(entry, to, t)) : t("wtUnset")
      values.push((to?.name ?? from?.name ?? id) + " · " + beforeAfter(left, right))
    }
    if (values.length) edits.push(brief(values))
    const links = ordered(before.links(old, t), after.links(entry, t), (x, y) =>
      x.label !== y.label ? beforeAfter(x.name, y.name) : undefined,
    )
    if (links.length) edits.push(t("worldLinks") + " · " + brief(links))
    const assets = ordered(
      old.assetIds.map((id) => ({ id, name: before.asset(id) })),
      entry.assetIds.map((id) => ({ id, name: after.asset(id) })),
      () => undefined,
    )
    if (assets.length) edits.push(t("assets") + " · " + brief(assets))
    if (old.cover !== entry.cover)
      edits.push(
        t("image") +
          " · " +
          beforeAfter(
            old.cover ? before.asset(old.cover) : t("wtUnset"),
            entry.cover ? after.asset(entry.cover) : t("wtUnset"),
          ),
      )
    if (edits.length || old.name !== entry.name || old.templateId !== entry.templateId) {
      const template =
        old.templateId === entry.templateId
          ? after.template(entry)
          : beforeAfter(before.template(old), after.template(entry))
      add("edited", "worldEntries", [template, beforeAfter(old.name, entry.name), ...edits])
    }
  }
  for (const old of entries.values()) add("removed", "worldEntries", [before.template(old), old.name])
  const tracks = new Map(a.worldTracks?.map((track) => [track.id, track]))
  const describe = (track: WorldTrack) =>
    [
      track.title,
      t("wctStates") + " " + track.states.length,
      t("wctEvents") + " " + track.events.length,
    ].join(" · ")
  for (const track of b.worldTracks ?? []) {
    const old = tracks.get(track.id)
    tracks.delete(track.id)
    if (!old) {
      rows.push({ key: "added", name: [t("wctTitle"), after.owner(track), describe(track)].join(" · ") })
      continue
    }
    const edits = trackChanges(old, track, t)
    if (old.title !== track.title || old.entryId !== track.entryId || edits.length) {
      const owner =
        old.entryId === track.entryId
          ? after.owner(track)
          : beforeAfter(before.owner(old), after.owner(track))
      rows.push({
        key: "edited",
        name: [t("wctTitle"), owner, beforeAfter(old.title, track.title), ...edits].join(" · "),
      })
    }
  }
  for (const old of tracks.values())
    rows.push({ key: "removed", name: [t("wctTitle"), before.owner(old), describe(old)].join(" · ") })
  return rows
}
