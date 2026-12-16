import type { Translate } from "./i18n"
import type { Project } from "./model"
import { headerHeight, nodeWidth, rowHeight, type Point } from "./layout.ts"

export const sample = `:: StoryTitle
Last ferry

:: Start [Harbor] {"position":"260,0"}
Rain drums on the awning.
Marin: Where did you find this?
[[Show the ticket->Ticket]]
[[Walk away->Pier]]

:: Ticket [Harbor] {"position":"80,160"}
Ash: It was in the lining of your coat.
[[Board together->Ferry]]
[[Wait here->Pier]]

:: Pier [Home] {"position":"430,160"}
A light flickers in the upstairs window.
[[Go back->Start]]

:: Ferry [Home] {"position":"80,320"}
Marin: You kept it all these years.
`

export type Source = {
  text: string
  format: "twee" | "html"
  story?: number
  edits?: { passage: number; body: string }[]
}
export type Passage = {
  name: string
  tags: string[]
  position: [number, number] | null
  body: string
  lines: { text: string; cue?: string }[]
  links: { label: string; target: string; to: number | null }[]
  review: boolean
  inline: boolean
}
export type Story = {
  title: string
  format: string
  entry: number | null
  missingStart: boolean
  badMetadata: boolean
  scripts: number
  styles: number
  excluded: string[]
  passages: Passage[]
  tags: Record<string, number>
  cues: Record<string, number>
}
export type Preview = { titles: string[]; story: Story | null }
export type Decisions = {
  title: string
  entry: number | null
  cast: Map<string, string>
  threads: Map<string, string>
  fixes: Map<string, number | null>
  position: boolean
}

export function analyze(story: Story, entry: number | null, fixes: Decisions["fixes"]) {
  const incoming = story.passages.map(() => new Set<number>())
  const missing = new Map<string, number>()
  const pending = new Set<number>()
  const notes: number[] = []
  let choices = 0
  story.passages.forEach((p, i) => {
    if (p.review) notes.push(i)
    for (const link of p.links) {
      choices++
      const dest = link.to ?? fixes.get(link.target)
      if (dest != null) incoming[dest].add(i)
      if (link.to === null) {
        missing.set(link.target, (missing.get(link.target) ?? 0) + 1)
        if (dest === undefined) pending.add(i)
      }
    }
  })
  const reached = new Set<number>()
  const stack = entry === null ? [] : [entry]
  while (stack.length) {
    const index = stack.pop()!
    if (reached.has(index)) continue
    reached.add(index)
    for (const link of story.passages[index].links) {
      const dest = link.to ?? fixes.get(link.target)
      if (dest != null && !reached.has(dest)) stack.push(dest)
    }
  }
  const detached = new Set<number>()
  if (entry !== null)
    story.passages.forEach((_, i) => {
      if (!reached.has(i)) detached.add(i)
    })
  const unresolved = [...missing.keys()].filter((name) => !fixes.has(name))
  const blanks = [...fixes.values()].filter((x) => x === null).length
  const confirm = !!(notes.length || story.scripts || story.styles || story.excluded.length)
  return { incoming, missing, notes, detached, unresolved, blanks, choices, pending, confirm }
}

export function updateSource(source: Source, passage: number, body?: string) {
  const edits = source.edits?.filter((e) => e.passage !== passage) ?? []
  if (body !== undefined) edits.push({ passage, body })
  return { ...source, edits }
}

export function reconcile(draft: Decisions, story: Story): Decisions {
  const available = new Set<string>()
  for (const p of story.passages) for (const link of p.links) if (link.to === null) available.add(link.target)
  return {
    ...draft,
    fixes: new Map([...draft.fixes].filter(([s]) => available.has(s))),
    cast: new Map([...draft.cast].filter(([s]) => Object.hasOwn(story.cues, s))),
  }
}

export const mappings = (map: Map<string, string>) =>
  [...map].map(([name, asName]) => ({ name, asName: asName.trim() }))
export const countNames = (map: Map<string, string>) =>
  new Set([...map.values()].map((s) => s.trim().toLowerCase())).size
export const validName = (s: string) =>
  !!s.trim() && !/\p{Cc}/u.test(s.trim()) && new TextEncoder().encode(s.trim()).length <= 1024

// Twine tiles can be much smaller than script nodes. Retain the row and
// column order and reserve enough room for every choice, even at a shared origin.
export function positions(story: Story, project: Pick<Project, "scenes">) {
  const columns = new Set<number>()
  const groups = new Map<number, Map<number, number[]>>()
  const extra: number[] = []
  project.scenes.forEach((_, i) => {
    const pos = story.passages[i]?.position
    if (!pos) {
      extra.push(i)
      return
    }
    const [x, y] = pos
    columns.add(x)
    if (!groups.has(y)) groups.set(y, new Map())
    const row = groups.get(y)!
    if (!row.has(x)) row.set(x, [])
    row.get(x)!.push(i)
  })
  const order = (a: number, b: number) => a - b
  const xs = new Map([...columns].sort(order).map((x, i) => [x, i * (nodeWidth + 80)]))
  const result = new Map<string, Point>()
  let top = 0
  const place = (x: number, y: number, i: number) => {
    const scene = project.scenes[i]
    result.set(scene.id, { x, y })
    return y + headerHeight + scene.choices.reduce((h, c) => h + rowHeight(c), 0) + 72
  }
  for (const key of [...groups.keys()].sort(order)) {
    let end = top
    for (const [x, indices] of groups.get(key)!) {
      let y = top
      for (const i of indices) y = place(xs.get(x)!, y, i)
      end = Math.max(end, y)
    }
    top = end
  }
  for (const i of extra) top = place(0, top, i)
  return result
}

export function explain(t: Translate, error: unknown) {
  const message = (error as { message?: string })?.message
  switch (message) {
    case "Invalid Twine source":
      return t("twInvalid")
    case "No playable Twine passages":
      return t("twEmpty")
    case "Duplicate Twine passage name":
      return t("twDuplicate")
    case "Twine import limit reached":
      return t("twLimit")
    case "Resolve missing Twine links":
      return t("twMissing")
    case "Names and titles must be nonempty, single-line and at most 1024 bytes":
      return t("siBadName")
    default:
      return ""
  }
}
