import type { Block, Choice, Scene, Variable } from "./model.ts"
import {
  bits, boundary, editSpan, narrowedStyle, recoverWording, reword, sameEmphasis, type TextEdit,
} from "./emphasis.ts"

export const sceneFields = ["title", "heading", "synopsis", "notes"] as const
export type SceneField = (typeof sceneFields)[number]

export type ParagraphSource = { revision: number; position: number; textEdits?: TextEdit[] }
export type ParagraphSources = ReadonlyMap<string, ParagraphSource>

// Only a genuinely new paragraph needs its author formatting on the wire.
// Existing and restored lines inherit the server's production record.
export function insertedFormat({ emphasis, cueExtension }: Pick<Block, "emphasis" | "cueExtension">) {
  return {
    ...(emphasis?.length ? { emphasis } : {}),
    ...(cueExtension ? { cueExtension } : {}),
  }
}

export type ChoiceLabel = Pick<Choice, "id" | "label">

// Writing changes wording, never branch topology. Only send edits and keep
// the authoritative targets, rules and translation records on the server.
export function changedLabels(base: Scene, draft: Scene) {
  if (base.choices === draft.choices) return
  const edits: ChoiceLabel[] = []
  for (const [i, choice] of draft.choices.entries()) {
    if (choice.label !== base.choices[i].label) edits.push({ id: choice.id, label: choice.label })
  }
  return edits.length ? edits : undefined
}

// In an editor the current base owns the latest approval state. Older
// undo frames can still carry approvals from before the last wording save.
export function choiceReviews(choice: Choice, original?: Choice) {
  const prior = original?.id === choice.id ? original : choice
  return Object.values(prior.translations ?? {}).filter(
    (entry) => entry.status === "review" || (entry.status === "final" && prior.label !== choice.label),
  ).length
}

// Include the plain text between marks. At a boundary between two
// different styles, typed text inherits only their common flags.
function runs(block: Block, boundaries = false) {
  const result: { start: number; end: number; style: number }[] = []
  let at = 0, left = 0
  for (const mark of block.emphasis ?? []) {
    const right = bits(mark)
    const common = left & right
    if (at < mark.start) result.push({ start: at, end: mark.start, style: 0 })
    else if (boundaries && (!at || (common !== left && common !== right)))
      result.push({ start: at, end: at, style: common })
    result.push({ start: mark.start, end: mark.end, style: right })
    at = mark.end
    left = right
  }
  if (at < block.text.length || boundaries) result.push({ start: at, end: block.text.length, style: 0 })
  return result
}

// Replacing text across several touching marks may inherit a style
// that no single run had. Try one change per continuous styled passage
// and per plain gap. Only use the offsets if they reproduce the draft.
function overlappingEdits(before: Block, after: Block) {
  function boundaries(block: Block) {
    const points = [0]
    for (const mark of block.emphasis ?? []) {
      if (points.length > 1 && points.at(-1) === mark.start) points.pop()
      else points.push(mark.start)
      points.push(mark.end)
    }
    return [...points, block.text.length]
  }
  const old = boundaries(before)
  const next = boundaries(after)
  if (old.length !== next.length) return
  const edits: TextEdit[] = []
  for (let i = 1; i < old.length; i++) {
    const source = before.text.slice(old[i - 1], old[i])
    const value = after.text.slice(next[i - 1], next[i])
    if (source === value) continue
    const { start, end, length } = editSpan(source, value)
    edits.push([old[i - 1] + start, old[i - 1] + end, length])
  }
  if (sameEmphasis(recoverWording(before, after.text, edits).emphasis, after.emphasis)) return edits
}

// A single prefix/suffix comparison can turn separate changes into one
// replacement and swallow a styled word between them. Match runs in
// order. Prefer ordinary offsets and only use neighboring characters
// to narrow the inherited style when the original runs no longer match.
export function separateEdits(before: Block, after: Block) {
  if (!before.emphasis?.length || !Object.hasOwn(after, "emphasis") || before.text === after.text) return
  if (sameEmphasis(reword(before, after.text).emphasis, after.emphasis)) return

  return alignedEdits(before, after) ?? overlappingEdits(before, after) ?? alignedEdits(before, after, true)
}

function alignedEdits(before: Block, after: Block, allowNeighbors = false) {
  const prior = runs(before, true)
  const edits: TextEdit[] = []
  let from = 0, index = 0
  for (const run of runs(after)) {
    const value = after.text.slice(run.start, run.end)
    let neighbor: TextEdit[3]
    while (index < prior.length && prior[index].style !== run.style) {
      const { start, end, style } = prior[index]
      if (allowNeighbors && run.style && (style & run.style) === run.style && start < end) {
        neighbor = (["left", "right", "both"] as const).find(
          (side) => narrowedStyle(before, start, end, side) === run.style,
        )
        if (neighbor) break
      }
      index++
    }
    if (index === prior.length) return
    const old = prior[index++]
    // A replacement may spell the same letters as the middle run.
    // Include one adjoining character instead of sending a no-op.
    // Leave the rest of the next run available for further changes.
    if (neighbor && before.text.slice(old.start, old.end) === value) {
      if (old.start > from && neighbor !== "right") {
        old.start -= boundary(before.text, old.start - 1) ? 1 : 2
        neighbor = neighbor === "both" ? "right" : undefined
      } else if (old.end < before.text.length && neighbor !== "left") {
        old.end += boundary(before.text, old.end + 1) ? 1 : 2
        while (index < prior.length && prior[index].end <= old.end) index++
        if (index < prior.length) prior[index].start = old.end
        neighbor = neighbor === "both" ? "left" : undefined
      } else return
    }
    if (old.start > from) edits.push([from, old.start, 0])
    from = old.end
    const source = before.text.slice(old.start, old.end)
    if (source === value) continue
    if (neighbor) edits.push([old.start, old.end, value.length, neighbor])
    else if (run.style) edits.push([old.start, old.end, value.length])
    else {
      const span = editSpan(source, value)
      edits.push([old.start + span.start, old.start + span.end, span.length])
    }
  }
  if (from < before.text.length) edits.push([from, before.text.length, 0])
  if (!allowNeighbors || sameEmphasis(recoverWording(before, after.text, edits).emphasis, after.emphasis)) return edits
}

export function scenePayload(
  id: string, position: number, revision: number, base: Scene, draft: Scene, sources?: ParagraphSources,
) {
  const original = new Map(base.blocks.map((b) => [b.id, b]))
  const blocks = draft.blocks.map((block) => {
    const { id, text, kind, speaker } = block
    const prior = original.get(id)
    original.delete(id)
    return {
      id, text, kind, speaker,
      ...(prior
        ? { insert: undefined, textEdits: separateEdits(prior, block) }
        : { insert: true, ...(sources?.has(id) ? { restore: sources.get(id) } : insertedFormat(block)) }),
    }
  })
  const { title, heading, synopsis, notes } = draft
  return {
    id,
    sceneId: base.id,
    position,
    revision,
    reconcile: true,
    title,
    heading,
    synopsis,
    notes,
    blocks,
    removed: [...original.keys()],
    choiceLabels: changedLabels(base, draft),
  }
}

// Keep an export callback while the editor is open. Only compute a diff if
// access is lost, without retaining a second copy on every keystroke.
type LocalExport = (() => string) & { writing?: () => import("./interruptedWriting.ts").Interrupted }
export type UnsentEdits = { current: LocalExport | undefined }

export type ChoiceFields = Omit<Choice, "id" | "translations">

// Editing a rule may remove its last reference to a new variable. Keep
// it available in the draft, but publish only the variables still in use.
export function choiceDeclarations(added: Variable[], logic?: Choice["logic"]) {
  return added.map((item) => {
    const tests = logic?.tests.filter((r) => r.variable === item.id) ?? []
    const effects = logic?.effects.filter((r) => r.variable === item.id) ?? []
    return { item, refs: tests.length || effects.length ? [{ tests, effects }] : [] }
  })
}

// A revoked editor can keep their own edits. Do not export unchanged text,
// rules or production data from the original choice.
export function choiceEdits(base: Choice | undefined, draft: ChoiceFields, at: number, index: number) {
  const changes: Record<string, unknown> = {}
  for (const key of ["label", "target", "condition", "effect", "once", "logic", "prior"] as const) {
    const old = key === "once" ? base?.once || undefined : base?.[key]
    if (JSON.stringify(old) !== JSON.stringify(draft[key])) {
      changes[key] = draft[key] ?? (key === "once" ? false : null)
    }
  }
  return {
    kind: base ? "update" : "add",
    id: base?.id,
    index: !base || index !== at ? index : undefined,
    fields: changes,
  }
}

export function sceneEdits(
  id: string, position: number, revision: number, base: Scene, draft: Scene, recovery = false,
) {
  const original = new Map(base.blocks.map((block) => [block.id, block]))
  const fields = Object.fromEntries(
    sceneFields.filter((key) => base[key] !== draft[key]).map((key) => [key, draft[key]]),
  )
  const changes = draft.blocks.flatMap(({ id, kind, speaker, text }, index) => {
    const prior = original.get(id)
    original.delete(id)
    if (prior && prior.kind === kind && prior.speaker === speaker && prior.text === text) return []
    return [
      {
        id,
        line: index + 1,
        insert: prior ? undefined : true,
        ...(!prior ? insertedFormat(draft.blocks[index]) : {}),
        ...(prior && recovery ? { textEdits: separateEdits(prior, draft.blocks[index]) } : {}),
        kind: prior?.kind === kind ? undefined : kind,
        speaker: prior?.speaker === speaker ? undefined : speaker,
        text: prior?.text === text ? undefined : text,
      },
    ]
  })
  return {
    id,
    sceneId: base.id,
    position,
    revision,
    fields,
    changes,
    order: sameOrder(base, draft) ? undefined : draft.blocks.map((b) => b.id),
    removed: [...original.keys()],
    choiceLabels: changedLabels(base, draft),
  }
}

function equal(a: Block, b: Block) {
  return a.text === b.text && a.kind === b.kind && a.speaker === b.speaker
}

export function sameOrder(a: Scene, b: Scene) {
  return a.blocks.length === b.blocks.length && a.blocks.every((block, i) => block.id === b.blocks[i].id)
}

export function sameDraft(a: Scene, b: Scene) {
  return (
    a === b ||
    (sceneFields.every((key) => a[key] === b[key]) &&
      (a.choices === b.choices || (a.choices.length === b.choices.length &&
        a.choices.every((c, i) => c.id === b.choices[i].id && c.label === b.choices[i].label))) &&
      sameOrder(a, b) &&
      a.blocks.every((block, i) => equal(block, b.blocks[i])))
  )
}

export type Difference =
  | { key: SceneField; before: string; mine: string; latest: string }
  | { key: "line"; index: number; before: Block; mine: Block; latest: Block }
  | { key: "choiceLabel"; id: string; index: number; before: string; mine: string; latest: string }

// Start from the saved revision. Never copy approval, timing or other
// production fields out of an older draft, even when a writer keeps a line.
export function compareDraft(base: Scene, mine: Scene, latest: Scene, keep = new Set<number>()) {
  if (latest.omitted || base.id !== latest.id || mine.id !== base.id) return
  const localOrder = !sameOrder(base, mine)
  if (localOrder && !sameOrder(base, latest)) return
  const merged = { ...latest }
  const conflicts: Difference[] = []
  function theirs(diff: Difference) {
    conflicts.push(diff)
    return !keep.has(conflicts.length - 1)
  }
  for (const key of sceneFields) {
    if (mine[key] === base[key] || mine[key] === latest[key]) continue
    if (latest[key] !== base[key] && theirs({ key, before: base[key], mine: mine[key], latest: latest[key] }))
      continue
    merged[key] = mine[key]
  }
  const original = new Map(base.blocks.map((b) => [b.id, b]))
  const local = new Map(mine.blocks.map((b) => [b.id, b]))
  const remote = new Map(latest.blocks.map((b) => [b.id, b]))
  // A delete colliding with another person's edit is never a wording choice.
  for (const [id, prior] of original) {
    const left = local.get(id),
      right = remote.get(id)
    if (left && !right && !equal(left, prior)) return
    if (!left && right && JSON.stringify(right) !== JSON.stringify(prior)) return
  }
  merged.blocks = (localOrder ? mine : latest).blocks.map((row, index) => {
    const prior = original.get(row.id)
    if (!prior) return row
    const draft = local.get(row.id)!,
      saved = remote.get(row.id)!
    if (equal(draft, prior) || equal(draft, saved)) return saved
    if (!equal(saved, prior) && theirs({ key: "line", index, before: prior, mine: draft, latest: saved }))
      return saved
    // Keep individual local edits if the other writer only changed
    // metadata or wording around the same formatted passages.
    const intact = prior.emphasis?.length && prior.emphasis.length === saved.emphasis?.length &&
      prior.emphasis.every((run, i) => {
        const current = saved.emphasis![i]
        return bits(run) === bits(current) &&
          prior.text.slice(run.start, run.end) === saved.text.slice(current.start, current.end)
      })
    const wording = intact
      ? { text: draft.text, emphasis: draft.emphasis }
      : reword(saved, draft.text)
    return { ...saved, kind: draft.kind, speaker: draft.speaker, ...wording }
  })
  // A colleague can reorder, insert or remove choices. Never transfer text
  // by ordinal or recreate a missing route from a stale draft.
  if (mine.choices !== base.choices) {
    if (mine.choices.length !== base.choices.length ||
      mine.choices.some((c, i) => c.id !== base.choices[i].id)) return
    const edits = changedLabels(base, mine)
    if (edits) {
      const current = new Map(latest.choices.map((c, i) => [c.id, i]))
      const original = new Map(base.choices.map((c) => [c.id, c.label]))
      merged.choices = latest.choices.slice()
      for (const { id, label } of edits) {
        const index = current.get(id)
        if (index === undefined) return
        const saved = latest.choices[index]
        if (saved.label === label) continue
        const before = original.get(id)!
        if (saved.label !== before &&
          theirs({ key: "choiceLabel", id, index, before, mine: label, latest: saved.label })) continue
        merged.choices[index] = { ...saved, label }
      }
    }
  }
  return { merged, conflicts }
}

export type Frame = { scene: Scene; active: string }
export type History = { past: Frame[]; next: Frame[]; frame: Frame; group?: string; time?: number }

export function begin(scene: Scene, active?: string): History {
  return { past: [], next: [], frame: { scene, active: active ?? scene.blocks[0]?.id ?? "" } }
}

export function change(history: History, frame: Frame, group?: string, time = Date.now()): History {
  const typing = group && group === history.group && time - (history.time ?? 0) < 900
  return {
    past: typing ? history.past : [...history.past.slice(-79), history.frame],
    frame,
    group,
    time,
    next: [],
  }
}

export function travel(history: History, redo: boolean): History {
  const { past, next, frame } = history
  if (redo && next.length)
    return { past: [...past, frame], frame: next[next.length - 1], next: next.slice(0, -1) }
  if (!redo && past.length)
    return { past: past.slice(0, -1), frame: past[past.length - 1], next: [...next, frame] }
  return history
}

// An incoming save must not become a local undo step. Rebase the full undo
// and redo stacks or leave all of them alone. Even a currently clean line
// can have a pending redo that would silently undo someone else's work.
export function followDraft(
  base: Scene,
  history: History,
  latest: Scene,
  focused?: string,
): History | undefined {
  if (base.id !== latest.id || latest.omitted || !sameOrder(base, latest)) return
  // Routing, cast, production or location changes need the writer's attention.
  const context = (s: Scene) =>
    JSON.stringify({
      ...s,
      blocks: undefined,
      title: undefined,
      heading: undefined,
      synopsis: undefined,
      notes: undefined,
    })
  if (context(base) !== context(latest)) return
  const fields = sceneFields.filter((key) => base[key] !== latest[key])
  if (focused === "fields" && fields.length) return
  const changed = new Map<string, { before: Block; after: Block }>()
  for (const [i, before] of base.blocks.entries()) {
    const after = latest.blocks[i]
    if (before.kind !== after.kind || before.speaker !== after.speaker || before.dualWith !== after.dualWith)
      return
    if (JSON.stringify(before) === JSON.stringify(after)) continue
    if (focused === "scene-write-" + before.id) return
    changed.set(before.id, { before, after })
  }
  const frames: Frame[] = []
  for (const frame of [history.frame, ...history.past, ...history.next]) {
    const draft = frame.scene
    if (draft.id !== base.id || fields.some((key) => draft[key] !== base[key])) return
    const scene = { ...latest }
    for (const key of sceneFields) if (!fields.includes(key)) scene[key] = draft[key]
    let count = 0
    const blocks = []
    for (const block of draft.blocks) {
      const update = changed.get(block.id)
      if (update && !equal(block, update.before)) return
      if (update) count++
      blocks.push(update?.after ?? block)
    }
    if (count !== changed.size) return
    scene.blocks = blocks
    // A changed branch was held for review by the context check above.
    // Preserve each frame's own edits when only a paragraph changed.
    scene.choices = draft.choices
    frames.push({ scene, active: frame.active })
  }
  return {
    ...history,
    frame: frames[0],
    past: frames.slice(1, history.past.length + 1),
    next: frames.slice(history.past.length + 1),
  }
}

export type IncomingChange = {
  key: SceneField | "line" | "choices"
  before?: string
  after?: string
  from?: number
  to?: number
  id?: string
}

export function incomingChanges(
  base: Scene,
  latest: Scene,
  describe: (block: Block, before: boolean) => string,
): IncomingChange[] {
  const changes: IncomingChange[] = []
  for (const key of sceneFields) {
    if (base[key] !== latest[key]) changes.push({ key, before: base[key], after: latest[key] })
  }
  appendDifferences(changes, "line", base.blocks, latest.blocks, equal, describe)
  appendDifferences(
    changes,
    "choices",
    base.choices,
    latest.choices,
    (a, b) => JSON.stringify(a) === JSON.stringify(b),
    (choice) => choice.label + " → " + choice.target,
  )
  return changes
}

function appendDifferences<T extends { id: string }>(
  changes: IncomingChange[],
  key: "line" | "choices",
  original: T[],
  revised: T[],
  unchanged: (a: T, b: T) => boolean,
  describe: (item: T, before: boolean) => string,
) {
  const prior = new Map(original.map((line, index) => [line.id, { line, index }]))
  // Inserting one line should not flag every following paragraph as moved.
  const current = new Set(revised.map((line) => line.id))
  const kept = original.filter((line) => current.has(line.id))
  let cursor = 0
  for (const [index, line] of revised.entries()) {
    const old = prior.get(line.id)
    const before = old && describe(old.line, true)
    const after = describe(line, false)
    if (old && kept[cursor++].id === line.id && unchanged(old.line, line) && before === after) continue
    changes.push({
      key,
      id: line.id,
      before,
      after,
      from: old && old.index + 1,
      to: index + 1,
    })
  }
  for (const [index, line] of original.entries()) {
    if (!current.has(line.id)) changes.push({ key, before: describe(line, true), from: index + 1 })
  }
}

// Preview the same immediate parenthetical and approval rules as the Rust
// writer. The committed receipt remains authoritative after a save.
export function draftImpact(base: Scene, blocks: Block[], choices = base.choices) {
  const direction = (b?: Block) => (b?.kind === "parenthetical" ? b.text.trim() : "")
  const original = new Map(base.blocks.map((b, i) => [b.id, i]))
  const speakers = new Map<string, string[]>()
  let pickups = 0,
    approvals = 0,
    translations = 0,
    added = 0,
    edited = 0
  for (const [index, line] of blocks.entries()) {
    if (line.kind === "dialogue" && line.speaker) {
      let rows = speakers.get(line.speaker)
      if (!rows) speakers.set(line.speaker, (rows = []))
      rows.push(line.id)
    }
    const i = original.get(line.id)
    if (i === undefined) {
      added++
      continue
    }
    const prior = base.blocks[i]
    if (
      equal(prior, line) &&
      (line.kind !== "dialogue" || direction(blocks[index - 1]) === direction(base.blocks[i - 1]))
    )
      continue
    edited++
    if ((prior.meta?.status ?? base.status) === "final") approvals++
    if (prior.meta?.voice === "recorded") pickups++
    translations += Object.values(prior.meta?.translations ?? {}).filter((v) => v.status === "final").length
  }
  if (choices !== base.choices) {
    for (const [i, choice] of choices.entries()) {
      const prior = base.choices[i]
      if (choice.label === prior.label) continue
      edited++
      translations += Object.values(prior.translations ?? {}).filter((v) => v.status === "final").length
    }
  }
  return { speakers, added, edited, pickups, approvals, translations }
}
