import type { Block, Character, Project, Scene } from "./model"
import type { Scope } from "./presenceModel"
import { hasText } from "./presenceModel.ts"
import { fold } from "./navigation.ts"

export type PassRequest = { characterId: string; edits: { lineId: string; text: string }[] }
export type ApplyPass = (revision: number, request: PassRequest) => Promise<Project>
export type PassLine = {
  scene: Scene
  position: number
  visits: number
  index: number
  block: Block
  speaker: Character
}
export type RangePair = [number, number]
export type Phrase = { phrase: string; count: number; otherCount: number; lines: number; otherLines: number }
type Stats = { lines: number; words: number }
export type Report = {
  main: Stats
  other: Stats
  total: number
  rows: Phrase[]
  hits: { lineId: string; ranges: RangePair[] }[]
}
export const modes = { phrase: "vpPhrase", start: "vpStart", end: "vpEnd", line: "vpLine" } as const
export const sorts = { repeat: "vpRepeats", shared: "vpShared", unique: "vpUnique" } as const
export type Pattern = {
  mode: keyof typeof modes
  width: number
  sort: keyof typeof sorts
  offset: number
  query: string
  phrase?: string
}
export const initialPattern: Pattern = { mode: "phrase", width: 1, sort: "repeat", offset: 0, query: "" }

export type Drafts = Map<string, { line: PassLine; text: string }>
export function editLine(drafts: Drafts, line: PassLine, text: string) {
  const next = new Map(drafts)
  if (line.block.text === text) next.delete(line.block.id)
  else next.set(line.block.id, { line, text })
  return next
}
export function editIssue(drafts: Drafts) {
  if (drafts.size > 1000) return "vpLimit"
  for (const { text } of drafts.values())
    if (!hasText(text) || /[^\P{Cc}\r\n\t]/u.test(text)) return "vpInvalid"
}
export function passRequest(characterId: string, drafts: Drafts): PassRequest {
  return { characterId, edits: Array.from(drafts, ([lineId, { text }]) => ({ lineId, text })) }
}
export function passText(project: Project, drafts: Drafts) {
  const sections = [project.title + " · #" + project.revision]
  for (const [id, { line, text }] of drafts) {
    sections.push(
      [line.scene.title + " · " + line.speaker.name + " · " + id, "- " + line.block.text, "+ " + text].join(
        "\n",
      ),
    )
  }
  return sections.join("\n\n") + "\n"
}

// A return visit increases exposure, not the number of source paragraphs.
// Keep the first visit order and avoid expanding a loop into duplicate editors.
export function passLines(
  scope: Pick<Scope, "distinct">,
  cast: Map<string, Character>,
  speaker: string,
  compare: string,
  listener: string,
) {
  const all: PassLine[] = []
  const mine: PassLine[] = []
  for (const { scene, index: position, count: visits } of scope.distinct) {
    for (let i = 0; i < scene.blocks.length; i++) {
      const block = scene.blocks[i]
      if (
        block.kind !== "dialogue" ||
        !hasText(block.text) ||
        (listener && block.meta?.listener !== listener)
      )
        continue
      if (block.speaker !== speaker && compare && block.speaker !== compare) continue
      const role = cast.get(block.speaker)
      if (!role) continue
      const line = { scene, position, visits, index: i, block, speaker: role }
      all.push(line)
      if (speaker === role.id) mine.push(line)
    }
  }
  return { all, mine }
}

export function visibleLines(
  lines: ReturnType<typeof passLines>,
  query: string,
  hits?: Map<string, RangePair[]>,
) {
  const q = fold(query.trim())
  const rows = hits ? lines.all.filter((x) => hits.has(x.block.id)) : lines.mine
  if (!q) return rows
  const sceneMatches = new Map<Scene, boolean>()
  const people = new Map<Character, boolean>()
  return rows.filter(({ block, scene, speaker }) => {
    if (!sceneMatches.has(scene)) sceneMatches.set(scene, fold(scene.title).includes(q))
    if (!people.has(speaker)) people.set(speaker, fold(speaker.name).includes(q))
    return (
      sceneMatches.get(scene) ||
      people.get(speaker) ||
      fold(block.text).includes(q) ||
      fold(block.id).includes(q)
    )
  })
}

// Show the union of overlapping matches while the counts still include each hit.
export function segments(text: string, ranges: RangePair[]) {
  const groups: { text: string; mark: boolean }[] = []
  let cursor = 0
  for (const [start, end] of ranges) {
    if (end <= cursor) continue
    if (start > cursor) groups.push({ text: text.slice(cursor, start), mark: false })
    const part = text.slice(Math.max(start, cursor), end)
    if (start <= cursor && groups.at(-1)?.mark) groups[groups.length - 1].text += part
    else groups.push({ text: part, mark: true })
    cursor = end
  }
  if (cursor < text.length) groups.push({ text: text.slice(cursor), mark: false })
  return groups
}

export function excerpt(text: string, ranges: RangePair[], max = 270) {
  const first = ranges[0]?.[0] ?? 0
  let start = Math.max(0, first - Math.floor(max / 3))
  let end = Math.min(text.length, start + max)
  if (start > 0 && /[\uDC00-\uDFFF]/u.test(text[start])) start--
  if (end < text.length && /[\uDC00-\uDFFF]/u.test(text[end])) end++
  const marks: RangePair[] = []
  for (const [left, right] of ranges) {
    if (left >= end) break
    marks.push([left - start, Math.min(end, right) - start])
  }
  return { leading: start > 0, trailing: end < text.length, parts: segments(text.slice(start, end), marks) }
}
