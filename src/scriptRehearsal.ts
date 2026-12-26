import type { Asset, Character, Scene } from "./model"
import type { SavedVisit } from "./reading"
import type { CueMark, Performance, SavedPlan } from "./tableRead"

export type CuePage = {
  id: string
  revision: number
  offset: number
  next: number
  rows: { position: number; sceneId: string; cues: CueMark[]; ms: number; missing: number }[]
  languages: string[]
  assets: Asset[]
  characters: Character[]
}

export async function collectRehearsal(
  id: string,
  revision: number,
  start: number,
  order: Scene[],
  read: (offset: number) => Promise<CuePage>,
): Promise<SavedPlan> {
  const end = start + order.length
  const assets = new Map<string, Asset>()
  const people = new Map<string, Character>()
  const languages = new Map<string, string>()
  const pages: SavedPlan["pages"] = []
  const visits: SavedPlan["visits"] = []
  let offset = start,
    total = 0,
    durationMs = 0,
    missing = 0
  while (offset < end) {
    const page = await read(offset)
    if (
      page.id !== id ||
      page.revision !== revision ||
      page.offset !== offset ||
      !Number.isInteger(page.next) ||
      page.next <= offset ||
      page.next > end ||
      page.next - offset > 128
    )
      throw { code: "conflict" }
    for (const person of page.characters) people.set(person.id, person)
    for (const asset of page.assets) assets.set(asset.id, asset)
    for (const name of page.languages) {
      const key = name.toLowerCase()
      if (!languages.has(key)) languages.set(key, name)
    }
    let previous = offset - 1
    for (const row of page.rows) {
      const index = row.position - start
      if (
        row.position <= previous ||
        row.position >= page.next ||
        order[index]?.id !== row.sceneId ||
        order[index].omitted ||
        !row.cues.length
      )
        throw { code: "conflict" }
      previous = row.position
      visits.push({ index, first: total, page: pages.length })
      pages.push({ cues: row.cues, ms: row.ms, missing: row.missing })
      total += row.cues.length
      durationMs += row.ms
      missing += row.missing
    }
    offset = page.next
  }
  return {
    visits,
    pages,
    total,
    durationMs,
    missing,
    characters: [...people.values()],
    assets: [...assets.values()],
    languages: [...languages.values()].sort((a, b) => a.localeCompare(b)),
  }
}

// A loop can revisit a long scene thousands of times. Fetch one cue page
// per distinct scene, then share it across the original visit indices.
export async function collectPathRehearsal(
  id: string,
  revision: number,
  order: Scene[],
  path: SavedVisit[],
  read: (offset: number, batch: SavedVisit[]) => Promise<CuePage>,
): Promise<SavedPlan> {
  if (!path.length || path.length !== order.length) throw { code: "conflict" }
  const unique = new Map<string, SavedVisit>()
  const scenes: Scene[] = []
  for (const [i, visit] of path.entries()) {
    const prior = unique.get(visit.sceneId)
    if (visit.sceneId !== order[i].id || (prior && prior.position !== visit.position)) throw { code: "conflict" }
    if (!prior) {
      unique.set(visit.sceneId, visit)
      scenes.push(order[i])
    }
  }
  const entries = [...unique.values()]
  const plan = await collectRehearsal(id, revision, 0, scenes, (offset) =>
    read(offset, entries.slice(offset, offset + 128)),
  )
  const pages = new Map(plan.visits.map(({ index, page }) => [entries[index].sceneId, page]))
  const visits: SavedPlan["visits"] = []
  let total = 0, durationMs = 0, missing = 0
  for (const [index, { sceneId }] of path.entries()) {
    const page = pages.get(sceneId)
    if (page === undefined) continue
    const row = plan.pages[page]
    visits.push({ index, page, first: total })
    total += row.cues.length
    durationMs += row.ms
    missing += row.missing
  }
  return { ...plan, visits, total, durationMs, missing }
}

export function checkPerformance(
  value: Performance,
  id: string,
  revision: number,
  sceneId: string,
  marks: CueMark[],
  translated: boolean,
) {
  if (
    value.id !== id ||
    value.revision !== revision ||
    value.sceneId !== sceneId ||
    value.cues.length !== marks.length
  )
    throw { code: "conflict" }
  const assets = new Set(value.assets.map((a) => a.id))
  value.cues.forEach((cue, i) => {
    const mark = marks[i]
    const role = cue.line?.kind === "dialogue" ? cue.line.speaker : ""
    const clip = cue.line?.timing?.audioId
    const dub = cue.dubAudioId
    if (
      cue.block !== mark.block ||
      (cue.block !== null) !== !!cue.line ||
      role !== (mark.role ?? "") ||
      !!clip !== (!!mark.recorded && !translated) ||
      (clip && !assets.has(clip)) ||
      !!dub !== (translated && !!mark.dubbed) ||
      (dub && (cue.missing || cue.line?.kind !== "dialogue" || !assets.has(dub)))
    )
      throw { code: "conflict" }
  })
  return value
}
