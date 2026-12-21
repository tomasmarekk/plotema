import { writerKey } from "./assignments.ts"
import type { Translate } from "./i18n"
import type { Emphasis, Project, Scene } from "./model"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel.ts"

export const phases = {
  pending: "sroPending",
  returned: "sroReturned",
  changed: "sroChanged",
  approved: "rtApproved",
  new: "sroNew",
} as const
export const actions = { submit: "sroSent", approve: "rtApproved", return: "sroReturned" } as const
export type Decision = keyof typeof actions
export type Phase = keyof typeof phases
export type Event = {
  version: number
  revision: number
  action: Decision
  reviewer: string
  author: string
  username: string | null
  createdAt: number
}
export type Head = Event & { current: boolean }
export type ReviewScene = Pick<Scene, "id" | "status" | "heading" | "title" | "omitted"> & {
  position?: number
}
export type Queue = { revision: number; entries: Record<string, Head>; scenes?: ReviewScene[] }
export type Reading = Pick<Project, "id" | "revision" | "scenes" | "variables"> & {
  characters: { id: string; name: string }[]
  targets?: Record<string, string>
  priorSources?: Scene[]
}
export type HistoryPage = { items: (Event & { note: string })[]; before: number | null }
export type ApplyReview = (
  revision: number,
  edit: { sceneId: string; version: number; action: Decision; note: string; reviewer?: string },
) => Promise<Project>

export function phase(e?: Head): Phase {
  if (!e) return "new"
  if (e.action === "return") return "returned"
  if (!e.current) return "changed"
  return e.action === "approve" ? "approved" : "pending"
}

export function queueRows(project: { scenes: ReviewScene[] }, queue: Queue, query: string, user?: string) {
  const term = writerKey(query)
  const counts = { all: 0, pending: 0, returned: 0, changed: 0, approved: 0, new: 0 }
  const rows: { scene: ReviewScene; position: number; phase: Phase; head?: Head }[] = []
  const account = user && writerKey("@" + user)
  for (const [i, scene] of project.scenes.entries()) {
    if (scene.omitted) continue
    const head = Object.hasOwn(queue.entries, scene.id) ? queue.entries[scene.id] : undefined
    if (account && (phase(head) !== "pending" || writerKey(head?.reviewer ?? "") !== account)) continue
    const position = scene.position ?? i + 1
    if (
      term &&
      ![
        scene.title,
        scene.heading,
        scene.id,
        "#" + position,
        head?.reviewer,
        head?.author,
        head?.username,
      ].some((s) => s && writerKey(s).includes(term))
    )
      continue
    const state = phase(head)
    counts.all++
    counts[state]++
    rows.push({ scene, position, phase: state, head })
  }
  return { counts, rows }
}

export type Piece = {
  id: string
  text: string
  label: string
  extra?: string[]
  emphasis?: Emphasis[]
  position?: number
  reference?: string
  signature?: string
}
export type Pair = { id: string; earlier?: Piece; now?: Piece; changed: boolean; moved: boolean }

// Build one scene at a time and resolve the speaker and route in that revision.
export function reading(project: Reading, scene: Scene, t: Translate): Piece[] {
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  const rows: Piece[] = [{ id: "title", label: t("siScene"), text: scene.title }]
  if (scene.heading) rows.push({ id: "heading", label: t("heading"), text: scene.heading })
  if (scene.synopsis) rows.push({ id: "synopsis", label: t("synopsis"), text: scene.synopsis })
  scene.blocks.forEach((b, i) => {
    const name = b.speaker && cast.get(b.speaker)
    rows.push({
      id: "b:" + b.id,
      text: b.text,
      label: [t(b.kind), name, b.cueExtension, b.dualWith && "∥"].filter(Boolean).join(" · "),
      position: i + 1,
      emphasis: b.emphasis,
      reference: [b.speaker, b.dualWith].filter(Boolean).join(" · "),
      signature: JSON.stringify([b.kind, b.speaker, b.cueExtension, b.dualWith, b.emphasis ?? []]),
    })
  })
  if (!scene.choices.length) return rows
  const targets = project.targets
    ? new Map(Object.entries(project.targets))
    : new Map(project.scenes.filter((s) => !s.omitted).map((s) => [s.id, s.title]))
  const names = scene.choices.some((c) => c.prior)
    ? choiceNames({ scenes: project.priorSources ?? project.scenes }, t)
    : undefined
  const variables = variableIndex(project.variables)
  scene.choices.forEach((c, i) => {
    const { condition, effect } = choiceLabels(c, variables, t, names)
    const destination = targets.get(c.target)
    const extra = [condition, effect].filter((s): s is string => !!s)
    rows.push({
      id: "c:" + c.id,
      text: c.label,
      label: t("choices") + " → " + (destination ?? c.target),
      position: i + 1,
      extra,
      reference: c.target,
      signature: JSON.stringify([
        c.target,
        destination,
        c.once ?? false,
        c.condition,
        c.effect,
        c.logic,
        c.prior,
      ]),
    })
  })
  return rows
}

// Rank only surviving siblings so an insertion does not mark every following line as moved.
// Removed lines stay adjacent to the next surviving line in the script.
export function align(earlier: Piece[] | undefined, now: Piece[]): Pair[] {
  const a = new Map(earlier?.map((p) => [p.id, p]))
  const b = new Map(now.map((p) => [p.id, p]))
  const ranks = (pieces: Piece[], peers: Map<string, Piece>) => {
    const rank = new Map<string, number>(),
      counts = new Map<string, number>()
    for (const item of pieces) {
      if (!peers.has(item.id) || !item.position) continue
      const group = item.id[0]
      const n = (counts.get(group) ?? 0) + 1
      rank.set(item.id, n)
      counts.set(group, n)
    }
    return rank
  }
  const left = ranks(earlier ?? [], b),
    right = ranks(now, a)
  const before = new Map<string, Piece[]>()
  let removed: Piece[] = []
  for (const item of earlier ?? []) {
    if (!b.has(item.id)) removed.push(item)
    else if (removed.length) {
      before.set(item.id, removed)
      removed = []
    }
  }
  const result: Pair[] = []
  const cut = (p: Piece) => result.push({ id: p.id, earlier: p, changed: true, moved: false })
  for (const row of now) {
    before.get(row.id)?.forEach(cut)
    const old = a.get(row.id)
    const moved = !!old && left.get(row.id) !== right.get(row.id)
    const changed =
      !!earlier &&
      (!old || moved || old.label !== row.label || old.text !== row.text || old.signature !== row.signature)
    result.push({ id: row.id, earlier: old, now: row, changed, moved })
  }
  removed.forEach(cut)
  return result
}
