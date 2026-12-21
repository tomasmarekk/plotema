import type { Key } from "./i18n"
import type { Project, Scene, TitlePage } from "./model"

export type SetupScene = Pick<
  Scene,
  "id" | "title" | "heading" | "section" | "productionNumber" | "omitted" | "pageBreakBefore"
>
export type SetupBook = Pick<Project, "id" | "revision" | "title" | "titlePage"> & {
  scenes: SetupScene[]
  hasContact?: boolean
}

export const titleKeys: Record<keyof TitlePage, Key> = {
  credit: "spCredit",
  authors: "spAuthors",
  source: "spSource",
  draftDate: "spDraftDate",
  contact: "spContact",
  notes: "spNotes",
}
export const titleFields = Object.keys(titleKeys) as (keyof TitlePage)[]
export type ProductionRow = { id: string; number: string; omitted: boolean; pageBreak: boolean }
export function setupRows(scenes: SetupScene[]): ProductionRow[] {
  return scenes.map((s) => ({
    id: s.id,
    number: s.productionNumber ?? "",
    omitted: !!s.omitted,
    pageBreak: !!s.pageBreakBefore,
  }))
}

export function validTitleDetail(value: string) {
  return (
    value.length <= 1024 &&
    [...value].length <= 512 &&
    !/[\p{Cc}\p{Cs}]/u.test(value.replace(/[\n\r\t]/g, ""))
  )
}
export function validSceneNumber(value: string) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,15}$/.test(value)
}

export function numberIssues(rows: ProductionRow[]) {
  const issues = new Map<string, Key>(),
    assigned = new Map<string, string>()
  for (const row of rows) {
    if (!row.number) {
      if (row.omitted) issues.set(row.id, "spMissing")
      continue
    }
    if (!validSceneNumber(row.number)) {
      issues.set(row.id, "spFormat")
      continue
    }
    const key = row.number.toLowerCase(),
      prev = assigned.get(key)
    if (prev !== undefined) {
      issues.set(prev, "spUnique")
      issues.set(row.id, "spUnique")
    } else assigned.set(key, row.id)
  }
  return issues
}

export function matchingScenes(scenes: SetupScene[], rows: ProductionRow[], query: string) {
  const q = query.toLowerCase().trim()
  const indices: number[] = []
  scenes.forEach((s, i) => {
    if (
      !q ||
      [s.title, s.heading, s.section, rows[i].number].some((value) => value?.toLowerCase().includes(q))
    )
      indices.push(i)
  })
  return indices
}

const ordinal = (letters: string) => {
  let n = 0n
  for (const ch of letters.toUpperCase()) n = n * 26n + BigInt(ch.charCodeAt(0) - 64)
  return n
}
function suffix(n: bigint) {
  let out = ""
  while (n > 0n) {
    n--
    out = String.fromCharCode(65 + Number(n % 26n)) + out
    n /= 26n
  }
  return out
}

export function validSequence(start: string, width: string) {
  return /^\d{1,16}$/.test(start) && /^(?:[1-9]|1[0-6])$/.test(width)
}

export type NumberAction = "fill" | "replace" | "clear"
type Plan = { rows: ProductionRow[]; error?: Key }
// Reserve every issued number before considering a gap. Use consecutive
// integers where they fit, then alphabetic insertions (10A ... 10Z, 10AA).
// For a leading gap before scene 1 use A1, B1 ... instead of moving 1.
export function planNumbers(rows: ProductionRow[], action: NumberAction, start = "1", width = "1"): Plan {
  if (action === "clear")
    return { rows: rows.map((r) => (r.omitted || !r.number ? r : { ...r, number: "" })) }
  if (!validSequence(start, width)) return { rows, error: "spRange" }
  if (action === "fill") {
    for (const issue of numberIssues(rows).values()) if (issue !== "spMissing") return { rows, error: issue }
  }
  const first = BigInt(start),
    pad = Math.max(Number(width), start.startsWith("0") ? start.length : 1)
  const reserved = new Set(rows.filter((r) => r.number).map((r) => r.number.toLowerCase()))
  const next = rows.slice()
  const overflow: Plan = { rows, error: "spOverflow" }
  let at = 0
  while (at < rows.length) {
    if (action === "fill" && rows[at].number) {
      at++
      continue
    }
    const from = at
    while (at < rows.length && (action === "replace" || !rows[at].number)) at++
    const before = next[from - 1]?.number ?? "",
      after = rows[at]?.number ?? ""
    const left = /^(\d+)([a-zA-Z]*)$/.exec(before),
      right = /^(\d+)([a-zA-Z]*)$/.exec(after)
    const hint = left?.[1] ?? right?.[1]
    const digits = Math.max(pad, hint?.startsWith("0") ? hint.length : 0)
    const ceiling = right ? BigInt(right[1]) : undefined
    let integer = left ? BigInt(left[1]) + 1n : first
    let numeric = !before || (!!left && !left[2])
    let base = before
    let letter = 0n
    // Inside an existing insert series, prefer 10B between 10A and 10C.
    // If those spaces run out, subdivide the last insert (10BA).
    let stop = left && right && left[1] === right[1] && right[2] ? ordinal(right[2]) : undefined
    if (left?.[2]) {
      base = left[1]
      letter = ordinal(left[2])
    }
    for (let i = from; i < at; i++) {
      let candidate = ""
      do {
        if (ceiling !== undefined && integer >= ceiling) numeric = false
        if (numeric) {
          candidate = String(integer++).padStart(digits, "0")
        } else {
          if (stop !== undefined && letter + 1n >= stop) {
            base = next[i - 1].number
            if (base === right?.[1]) base = after
            stop = undefined
            letter = 0n
          }
          const part = suffix(++letter)
          candidate = base ? base + part : part + after
        }
        if (candidate.length > 16) return overflow
      } while (action === "fill" && reserved.has(candidate.toLowerCase()))
      if (numeric) base = candidate
      reserved.add(candidate.toLowerCase())
      if (candidate !== rows[i].number) next[i] = { ...rows[i], number: candidate }
    }
  }
  return { rows: next }
}

export function numberChange(scene: SetupScene, row: ProductionRow) {
  return (
    row.number !== (scene.productionNumber ?? "") ||
    row.omitted !== !!scene.omitted ||
    row.pageBreak !== !!scene.pageBreakBefore
  )
}
export function setupStale(base: SetupBook, current: SetupBook) {
  return (
    base.id !== current.id ||
    base.title !== current.title ||
    base.titlePage !== current.titlePage ||
    base.scenes !== current.scenes
  )
}
export function saveSetup<T extends SetupBook>(base: T, current: T, rows: ProductionRow[], page: TitlePage): T {
  if (
    setupStale(base, current) ||
    rows.length !== current.scenes.length ||
    rows.some((r, i) => r.id !== current.scenes[i].id) ||
    numberIssues(rows).size ||
    titleFields.some((k) => !validTitleDetail(page[k] ?? ""))
  )
    return current
  const draft = { ...current }
  if (rows.some((r, i) => numberChange(current.scenes[i], r))) {
    draft.scenes = current.scenes.map((scene, i) => {
      const row = rows[i]
      if (!numberChange(scene, row)) return scene
      const next = { ...scene }
      if (row.number) next.productionNumber = row.number
      else delete next.productionNumber
      if (row.omitted) next.omitted = true
      else if (scene.omitted) delete next.omitted
      if (row.pageBreak) next.pageBreakBefore = true
      else if (scene.pageBreakBefore) delete next.pageBreakBefore
      return next
    })
  }
  if (titleFields.some((k) => (page[k] ?? "") !== (current.titlePage?.[k] ?? ""))) {
    const details: TitlePage = {}
    for (const k of titleFields) if (page[k]) details[k] = page[k]
    if (Object.keys(details).length) draft.titlePage = details
    else delete draft.titlePage
  }
  return draft.titlePage === current.titlePage && draft.scenes === current.scenes ? current : draft
}
