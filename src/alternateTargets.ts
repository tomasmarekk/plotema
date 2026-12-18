import type { SceneContent } from "./draftJournal"
import type { LineSource } from "./historyModel"
import type { Translate } from "./i18n"
import { lineIndex, type AlternateIndex, type Line, type LineRow } from "./alternateModel.ts"

type Target = Omit<LineRow, "cue" | "summary"> & { speaker?: string }
type Read = <T>(action: string, payload: unknown) => Promise<T>
type Page<T> = { head: number; version: number; items: T[] }

// Both snapshots matter. A private edit changes the author's library cursor
// without writing a script revision, and moving a paragraph does the inverse.
async function* pages<T>(
  read: Read,
  id: string,
  { head, version }: AlternateIndex,
  lineIds: string[],
  options: { full?: boolean; query?: string },
  active: () => boolean,
) {
  for (let i = 0; i < lineIds.length && active(); i += 256) {
    const page = await read<Page<T>>("alternateTargets", {
      id,
      revision: head,
      version,
      lineIds: lineIds.slice(i, i + 256),
      ...options,
    })
    if (!active()) return
    if (page.head !== head) throw { code: "conflict" }
    if (page.version !== version) throw { code: "alternateConflict" }
    yield page.items
  }
}

export async function targets(
  read: Read,
  id: string,
  index: AlternateIndex,
  active: () => boolean,
  rows?: LineRow[],
) {
  const full = !!rows
  const keys = rows
    ? rows.filter((l) => l.scene && l.summary).map((l) => l.id)
    : [...new Set(index.lines.map((l) => l.lineId))]
  const targets = new Map<string, Target>()
  let bytes = 0
  for await (const batch of pages<Target>(read, id, index, keys, { full }, active)) {
    if (full) {
      bytes += new TextEncoder().encode(JSON.stringify(batch)).length
      if (bytes > 12 * 1024 * 1024) throw { code: "alternateLimit" }
    }
    for (const item of batch) targets.set(item.id, item)
  }
  if (full && keys.length !== targets.size) throw { code: "alternateConflict" }
  return targets
}

export async function matchTargets(
  read: Read,
  id: string,
  index: AlternateIndex,
  rows: ReadonlyMap<string, LineRow>,
  query: string,
  active: () => boolean,
  matches: Set<string>,
) {
  const ids = [...rows.values()].filter((r) => r.truncated && !matches.has(r.id)).map((r) => r.id)
  for await (const batch of pages<string>(read, id, index, ids, { query }, active))
    for (const key of batch) matches.add(key)
}

export function projectLines(
  summaries: ReadonlyMap<string, Line>,
  locations: ReadonlyMap<string, Target>,
  t: Translate,
  extra?: LineRow,
) {
  const result = new Map<string, LineRow>(summaries)
  for (const [id, row] of locations) {
    result.set(id, { ...row, cue: row.speaker || t(row.kind), summary: summaries.get(id)?.summary })
  }
  if (extra && !result.has(extra.id)) result.set(extra.id, { ...extra, summary: undefined })
  const ordered = [...result.values()].sort(
    (a, b) =>
      Number(!a.scene) - Number(!b.scene) ||
      a.sceneIndex - b.sceneIndex ||
      Number(a.kind === "choices") - Number(b.kind === "choices") ||
      a.position - b.position,
  )
  return new Map(ordered.map((r) => [r.id, r]))
}

export async function sourceAt(
  read: Read,
  project: LineSource,
  position: number,
  sceneId: string,
): Promise<LineSource> {
  const { id, revision } = project
  const base = await read<SceneContent>("scriptScene", { id, revision, position, sceneId })
  if (base.revision !== revision || base.scene.id !== sceneId) throw { code: "conflict" }
  return {
    ...project,
    scenes: [base.scene],
    characters: Object.entries(base.speakers).map(([id, name]) => ({ id, name })),
  }
}

// Assemble just the selected scenes for the final comparison. It must include
// the following dialogue for a cue, translation approvals and recording state.
export async function reviewLines(
  read: Read,
  project: LineSource,
  rows: ReadonlyMap<string, LineRow>,
  picked: ReadonlyMap<string, unknown>,
  t: Translate,
) {
  const scenes = new Map<number, string>()
  for (const row of rows.values()) {
    if (picked.has(row.id) && row.scene) scenes.set(row.sceneIndex, row.scene.id)
  }
  const lines = new Map<string, Line>()
  const source: LineSource = { ...project, scenes: [], characters: [] }
  const names = new Map<string, string>()
  let bytes = 0
  for (const [position, scene] of scenes) {
    const page = await sourceAt(read, project, position, scene)
    bytes += new TextEncoder().encode(JSON.stringify(page.scenes[0])).length
    if (bytes > 32 * 1024 * 1024) throw { code: "alternateLimit" }
    source.scenes.push(page.scenes[0])
    for (const c of page.characters) names.set(c.id, c.name)
    for (const [id, line] of lineIndex(page, [], t, position)) {
      if (picked.has(id) && rows.get(id)?.scene?.id === scene) lines.set(id, line)
    }
  }
  if (lines.size !== picked.size) throw { code: "conflict" }
  source.characters = [...names].map(([id, name]) => ({ id, name }))
  return { source, lines }
}
