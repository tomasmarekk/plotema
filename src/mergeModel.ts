import type { Project } from "./model"

export type MergeConflict = {
  id: string
  kind: "value" | "order" | "delete" | "add" | "dependency"
  path: string[]
  base: unknown
  local: unknown
  latest: unknown
  editable: boolean
}
export type MergeDecision =
  { id: string; side: "local" | "latest" } | { id: string; side: "custom"; text: string }
export type MergeNotice = { lineId: string; status: boolean; pickup: boolean; locales: string[] }
export type MergePreview = {
  revision: number
  conflicts: MergeConflict[]
  notices: MergeNotice[]
  problem?: string | null
  result: Project | null
}
export type MergeReview = { base: Project; local: Project; latest: Project; preview: MergePreview }
export type Decisions = Map<string, MergeDecision>

// Conflict IDs belong to one comparison. After another save, a familiar ID
// could point at a completely different line. Carry only the same decision
// about the same three values. Preserve custom text separately for recovery.
export function carryDecisions(old: MergeConflict[], next: MergeConflict[], picked: Decisions) {
  const identity = (c: MergeConflict) =>
    JSON.stringify([c.path, c.kind, c.editable, c.base, c.local, c.latest])
  const saved = new Map<string, MergeDecision>()
  for (const row of old) {
    const decision = picked.get(row.id)
    // Structural decisions can affect dependencies outside the displayed
    // values. Recheck those explicitly when the head moves.
    if (decision && row.kind === "value" && row.editable) saved.set(identity(row), decision)
  }
  const retained: Decisions = new Map()
  for (const row of next) {
    const decision = saved.get(identity(row))
    if (decision) retained.set(row.id, { ...decision, id: row.id })
  }
  return retained
}

export function sameComparison(a: MergePreview, b: MergePreview) {
  return a.revision === b.revision && JSON.stringify(a.conflicts) === JSON.stringify(b.conflicts)
}

export function nextUnresolved(rows: MergeConflict[], picked: Decisions, current?: string) {
  const index = rows.findIndex((c) => c.id === current)
  for (let step = 1; step <= rows.length; ++step) {
    const row = rows[(index + step) % rows.length]
    if (!picked.has(row.id)) return row.id
  }
}

type RecordValue = Record<string, unknown>
const isObject = (value: unknown): value is RecordValue =>
  !!value && typeof value === "object" && !Array.isArray(value)
const keyed = (items: unknown[]): items is { id: string }[] =>
  items.every((item) => isObject(item) && typeof item.id === "string")

// Show both perspectives: what will change in the saved project, and what
// will be different from the writer's unsent draft. Inputs share the same
// paths as the Rust comparison so the inspector can label every change.
export function resultChanges(before: Project, after: Project): MergeConflict[] {
  const items: MergeConflict[] = []
  function byScene(project: Project) {
    const owners = { blocks: new Map<string, string>(), choices: new Map<string, string>() }
    for (const scene of project.scenes) {
      for (const key of ["blocks", "choices"] as const)
        for (const row of scene[key]) owners[key].set(row.id, scene.id)
    }
    return owners
  }
  const owners = byScene(after)
  const previous = {
    blocks: new Map<string, { scene: string; item: unknown }>(),
    choices: new Map<string, { scene: string; item: unknown }>(),
  }
  for (const scene of before.scenes) {
    for (const key of ["blocks", "choices"] as const)
      for (const item of scene[key]) previous[key].set(item.id, { scene: scene.id, item })
  }
  function add(path: string[], local: unknown, latest: unknown, kind: MergeConflict["kind"]) {
    items.push({ id: String(items.length), path, kind, base: local, local, latest, editable: false })
  }
  function compare(a: unknown, b: unknown, path: string[]) {
    if (a === b) return
    if (Array.isArray(a) || Array.isArray(b)) {
      const left = Array.isArray(a) ? a : []
      const right = Array.isArray(b) ? b : []
      if (keyed(left) && keyed(right)) {
        const collection = path.at(-1)
        const line = collection === "blocks" || collection === "choices" ? collection : undefined
        const byId = new Map(left.map((row) => [row.id, row]))
        const keep = new Set(right.map((row) => row.id))
        const prior = left.filter((row) => keep.has(row.id))
        const shared = right.filter((row) => byId.has(row.id))
        if (prior.some((row, i) => row.id !== shared[i]?.id))
          add(
            [...path, "$order"],
            left.map((row) => row.id),
            right.map((row) => row.id),
            "order",
          )
        for (const row of right) {
          const prev = byId.get(row.id)
          const moved = line && !prev && previous[line].get(row.id)
          if (prev) compare(prev, row, [...path, row.id])
          else if (moved) {
            add([...path, row.id, "$scene"], moved.scene, path[1], "value")
            compare(moved.item, row, [...path, row.id])
          } else if (collection === "scenes") {
            const { blocks, choices, ...scene } = row as RecordValue
            add([...path, row.id], null, scene, "add")
            compare([], blocks, [...path, row.id, "blocks"])
            compare([], choices, [...path, row.id, "choices"])
          } else add([...path, row.id], null, row, "add")
        }
        for (const row of left) {
          if (keep.has(row.id) || (line && owners[line].has(row.id))) continue
          if (collection === "scenes") {
            const { blocks, choices, ...scene } = row as RecordValue
            add([...path, row.id], scene, null, "delete")
            compare(blocks, [], [...path, row.id, "blocks"])
            compare(choices, [], [...path, row.id, "choices"])
          } else add([...path, row.id], row, null, "delete")
        }
        return
      }
      if (JSON.stringify(left) !== JSON.stringify(right)) add(path, a ?? null, b ?? null, "value")
      return
    }
    if (isObject(a) || isObject(b)) {
      const left = isObject(a) ? a : {}
      const right = isObject(b) ? b : {}
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (!path.length && (key === "revision" || key === "updatedAt")) continue
        compare(
          Object.hasOwn(left, key) ? left[key] : undefined,
          Object.hasOwn(right, key) ? right[key] : undefined,
          [...path, key],
        )
      }
      return
    }
    add(path, a ?? null, b ?? null, "value")
  }
  compare(before, after, [])
  return items
}

// LCS over words including punctuation and whitespace. Bound the matrix so a
// long synopsis or paste cannot freeze the editor. Always retain exact text.
export function wordChanges(before: string, after: string) {
  const chunks: { text: string; changed: boolean }[] = []
  const append = (text: string, changed: boolean) => {
    if (!text) return
    const last = chunks.at(-1)
    if (last?.changed === changed) last.text += text
    else chunks.push({ text, changed })
  }
  if (before === after || !before || before.length + after.length > 32000) {
    append(after, before !== after)
    return chunks
  }
  const tokens = (s: string) =>
    s.match(/\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[\p{L}\p{M}\p{N}]+|./gu) ?? []
  const a = tokens(before),
    b = tokens(after)
  const width = b.length + 1
  if ((a.length + 1) * width > 200000) {
    append(after, true)
    return chunks
  }
  const common = new Uint16Array((a.length + 1) * width)
  for (let i = a.length - 1; i >= 0; --i) {
    for (let j = b.length - 1; j >= 0; --j) {
      const at = i * width + j
      common[at] = a[i] === b[j] ? 1 + common[at + width + 1] : Math.max(common[at + width], common[at + 1])
    }
  }
  let i = 0,
    j = 0
  while (j < b.length) {
    const at = i * width + j
    if (i < a.length && a[i] === b[j]) {
      append(b[j++], false)
      ++i
    } else if (i < a.length && common[at + width] > common[at + 1]) ++i
    else append(b[j++], true)
  }
  // Keep contiguous replacements readable instead of painting a separate
  // rectangle around every word whose surrounding spaces survived the edit.
  for (let k = 1; k + 1 < chunks.length; k++) {
    if (!chunks[k].changed && /^[ \t]+$/.test(chunks[k].text)) chunks[k].changed = true
  }
  const grouped: typeof chunks = []
  for (const chunk of chunks) {
    const last = grouped.at(-1)
    if (last && last.changed === chunk.changed) last.text += chunk.text
    else grouped.push(chunk)
  }
  return grouped
}
