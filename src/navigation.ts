import type { HitKind } from "./findModel"
import type { Page, Project } from "./model"
import type { Translate } from "./i18n"
import { groupIndex } from "./outline.ts"

export type TargetKind = HitKind
export type Target = { kind: TargetKind; targetId: string }
export type Destination = Target & {
  title: string
  detail: string
  page: Page
  parentId?: string
  sceneId?: string
  ordinal?: number
  productionNumber?: string
  aliases?: string
}
export type Bookmark = Target & { id: string; folderId: string; label: string; note: string }
export type BookmarkFolder = { id: string; name: string }
export type BookmarksData = {
  revision: number
  version: number
  folders: BookmarkFolder[]
  items: Bookmark[]
}

export const sectionNames = ["navWrite", "navDevelop", "navBranch", "navProduce"] as const
export const sections = {
  navWrite: ["script", "structure", "cards", "storylines"],
  navDevelop: ["chronology", "world", "characters", "knowledge", "locations", "assets"],
  navBranch: ["map", "conversations", "variables", "objectives", "storyTests"],
  navProduce: ["dialogue", "breakdown", "storyboard", "timing", "recordings", "localization", "delivery"],
} as const satisfies Record<(typeof sectionNames)[number], readonly Page[]>
export const pages: Page[] = sectionNames.flatMap((k) => [...sections[k]])
export function isPage(key: string): key is Page {
  return pages.some((page) => page === key)
}
export const address = (t: Target) => t.kind + "/" + t.targetId
const join = (...items: (string | undefined)[]) => items.filter(Boolean).join(" · ")
const excerpt = (s: string) => (s.length <= 100 ? s : s.slice(0, 100).trimEnd() + "…")

// Only build while a picker is open or a saved location is being resolved.
// Keep one pointer per record and never duplicate large dialogue or note bodies.
export function destinations(project: Project, t: Translate) {
  const entries = new Map<string, Destination>()
  function add(
    kind: TargetKind,
    targetId: string,
    page: Page,
    title: string,
    detail = "",
    other?: Partial<Destination>,
  ) {
    const value = {
      kind,
      targetId,
      page,
      title: excerpt(title.trim() || targetId),
      detail: excerpt(detail),
      ...other,
    }
    entries.set(address(value), value)
  }
  const names = new Map(project.characters.map((c) => [c.id, c.name]))
  for (const [index, s] of project.scenes.entries()) {
    const ordinal = index + 1
    const n = s.productionNumber ? "#" + s.productionNumber : String(ordinal).padStart(2, "0")
    add("scene", s.id, "script", s.title, join(n, s.heading), {
      sceneId: s.id,
      ordinal,
      productionNumber: s.productionNumber,
    })
  }
  for (const c of project.characters)
    add("character", c.id, "characters", c.name, c.profile?.role, { aliases: c.profile?.aliases })
  for (const l of project.locations ?? []) add("location", l.id, "locations", l.name)
  for (const { group, path } of groupIndex(project.outline ?? []))
    add("group", group.id, "structure", group.title, path.slice(0, -1).join(" / "))
  for (const story of project.storylines ?? []) {
    add("storyline", story.id, "storylines", story.title)
    for (const beat of story.beats)
      add("beat", beat.id, "storylines", beat.title, story.title, { parentId: story.id })
  }
  const templates = new Map(project.world?.templates.map((t) => [t.id, t.name]))
  for (const e of project.world?.entries ?? [])
    add("entry", e.id, "world", e.name, templates.get(e.templateId), { aliases: e.aliases })
  for (const e of project.events ?? []) add("event", e.id, "chronology", e.title, e.branch)
  for (const e of project.elements ?? [])
    add("element", e.id, "breakdown", e.name, join(t("beElement"), e.owner))
  for (const f of project.facts ?? []) add("fact", f.id, "knowledge", f.title, t("knFact"))
  for (const v of project.variables ?? []) add("variable", v.id, "variables", v.name)
  for (const a of project.assets ?? []) add("asset", a.id, "assets", a.name, a.mime)
  for (const o of project.objectives ?? []) {
    add("objective", o.id, "objectives", o.title)
    for (const s of o.stages) add("stage", s.id, "objectives", s.title, o.title, { parentId: o.id })
  }
  for (const r of project.relationships ?? []) {
    const pair = [names.get(r.from), names.get(r.to)].filter(Boolean).join(" → ")
    add("relationship", r.id, "characters", r.label, pair)
    for (const turn of r.turns ?? [])
      add("turn", turn.id, "characters", turn.label, join(r.label, pair), { parentId: r.id })
  }
  for (const s of project.scenes) {
    for (const c of s.choices)
      add("choice", c.id, "script", c.label, join(t("choices"), s.title), { sceneId: s.id })
    for (const [index, b] of s.blocks.entries()) {
      const detail = join(s.title, String(index + 1), names.get(b.speaker) || t(b.kind))
      add("block", b.id, "script", excerpt(b.text.trim()) || t(b.kind), detail, { sceneId: s.id })
    }
  }
  return {
    entries,
    resolve: (target: Target) => entries.get(address(target)),
  }
}

export function fold(value: string) {
  return value
    .toLowerCase()
    .normalize("NFD")
    .replace(/([a-z])\p{M}+/gu, "$1")
    .normalize("NFC")
    .trim()
}

export type Visit = {
  page: Page
  target?: Target
  sceneId?: string
  scope?: string
  caret?: [number, number]
  direction?: HTMLTextAreaElement["selectionDirection"]
  reader?: import("./readerTrail").QueuePosition & { choice?: string }
}
export type Trail = { past: Visit[]; current: Visit; future: Visit[] }
export function visitKey(v: Visit) {
  return JSON.stringify([v.page, v.target ? address(v.target) : "", v.scope])
}
export const emptyTrail = (current: Visit): Trail => ({ current, past: [], future: [] })
export function appendVisit(visits: Visit[], next: Visit, key = visitKey): Visit[] {
  if (visits.length && key(visits.at(-1)!) === key(next)) return [...visits.slice(0, -1), next]
  return [...visits.slice(-99), next]
}
export function record(trail: Trail, current: Visit, explicit = false): Trail {
  const prev = trail.current
  if (visitKey(prev) === visitKey(current)) return trail
  // Ordinary typing, changing paragraphs or scrubbing a sheet stays one visit.
  if (
    !explicit &&
    current.page === prev.page &&
    ((current.page === "script" && prev.sceneId === current.sceneId) ||
      ["dialogue", "timing", "storyboard", "cards", "map", "conversations", "localization"].includes(
        current.page,
      ) ||
      (!prev.target && !!current.target))
  ) {
    return { ...trail, current }
  }
  return { past: appendVisit(trail.past, prev), current, future: [] }
}
export function follow(
  trail: Trail,
  forward: boolean,
  resolve: (v: Visit) => Visit | undefined,
): Trail | undefined {
  const from = (forward ? trail.future : trail.past).slice()
  while (from.length) {
    const current = resolve(from.pop()!)
    if (!current || visitKey(current) === visitKey(trail.current)) continue
    return forward
      ? { past: appendVisit(trail.past, trail.current), current, future: from }
      : { past: from, current, future: appendVisit(trail.future, trail.current) }
  }
}
export function recent(trail: Trail) {
  const seen = new Set([visitKey(trail.current)])
  const result: Visit[] = []
  for (const item of [...trail.past].reverse().concat([...trail.future].reverse())) {
    const k = visitKey(item)
    if (seen.has(k)) continue
    seen.add(k)
    result.push(item)
  }
  return result
}
export function liveVisit(v: Visit, resolve: (target: Target) => Destination | undefined): Visit | undefined {
  if (!v.target) return v
  const d = resolve(v.target)
  if (!d) return
  return { ...v, sceneId: d.sceneId }
}

export type Candidate = {
  id: string
  title: string
  detail: string
  keywords?: string
  page?: Page
  command?: string
  destination?: Destination
  visit?: Visit
  marked?: boolean
}
export function navMatches(options: Candidate[], input: string, limit = 60) {
  const byScene = input.startsWith("#")
  const query = fold(byScene ? input.slice(1) : input)
  const tokens = query.split(/\s+/)
  const buckets: Candidate[][] = [[], [], [], [], [], []]
  let total = 0
  for (const c of options) {
    const d = c.destination
    if (byScene && d?.kind !== "scene") continue
    const ordinal = byScene ? String(d?.ordinal) : ""
    const number = byScene ? fold(d?.productionNumber ?? "") : ""
    const exactNumber =
      byScene && query && (number === query || (/^\d+$/.test(query) && ordinal === String(Number(query))))
    let rank = 0
    if (query && !exactNumber) {
      const title = fold(c.title)
      const id = d?.targetId.toLowerCase() ?? ""
      if (id === query || title === query || (d && c.marked && fold(d.title) === query)) rank = 0
      else if (title.startsWith(query)) rank = 1
      else if (title.includes(query)) rank = 2
      else if (tokens.every((token) => title.includes(token))) rank = 3
      else {
        const haystack =
          title +
          " " +
          id +
          " " +
          ordinal +
          " " +
          number +
          " " +
          fold(c.keywords ?? "") +
          " " +
          fold(c.detail)
        if (!tokens.every((token) => haystack.includes(token))) continue
        rank = c.marked ? 3 : id?.startsWith(query) ? 4 : 5
      }
    }
    total++
    const group = buckets[rank]
    if (group.length < limit) group.push(c)
  }
  return { rows: buckets.flat().slice(0, limit), total }
}
