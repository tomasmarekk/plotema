import type { MergeConflict } from "./mergeModel.ts"

export type Wording = { base: string; local: string; latest: string }
export type WordingSide = keyof Wording
export type WordingComparison = { coarse: boolean; parts: (string | Wording)[] }

function raw(value: unknown) {
  if (typeof value === "string") return value
  if (value && typeof value === "object" && "text" in value && typeof value.text === "string")
    return value.text
}

// Display labels may stand in for empty or missing fields. None of those
// labels may end up in a saved script, regardless of the current language.
export function wordingInput(item: MergeConflict): Wording | undefined {
  if (item.kind !== "value" || !item.editable) return
  const base = item.base == null ? "" : raw(item.base)
  const local = raw(item.local)
  const latest = raw(item.latest)
  if (base === undefined || local === undefined || latest === undefined) return
  if (local === latest || local === base || latest === base) return
  return { base, local, latest }
}

export function alternatives(change: Wording): WordingSide[] {
  const sides: WordingSide[] = []
  if (change.local !== change.base) sides.push("local")
  if (change.latest !== change.base && change.latest !== change.local) sides.push("latest")
  return [...sides, "base"]
}

function suggestion({ base, local, latest }: Wording): WordingSide | undefined {
  if (local === latest || latest === base) return "local"
  if (local === base) return "latest"
}

export function combineWording(comparison: WordingComparison, choices: Map<number, WordingSide>) {
  const open: number[] = []
  const changes: { index: number; change: Wording; side?: WordingSide; text: string }[] = []
  const parts = comparison.parts.map((change) => {
    if (typeof change === "string") return change
    const index = changes.length
    const side = choices.get(index) ?? suggestion(change)
    if (!side) open.push(index)
    const part = { index, change, side, text: change[side ?? "base"] }
    changes.push(part)
    return part
  })
  const result = open.length ? undefined : parts.map((p) => (typeof p === "string" ? p : p.text)).join("")
  return { parts, open, changes, result }
}
