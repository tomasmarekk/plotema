import type { Choice, ChoiceLogic, Emphasis, MapMark, Panel, Project, Scene, Shot } from "./model"
import { sameEmphasis } from "./emphasis.ts"
import { samePrior } from "./priorChoices.ts"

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
export type MergeNotice = {
  lineId: string
  objectiveId?: string
  status: boolean
  pickup: boolean
  locales: string[]
}
export type MergePreview = {
  revision: number
  conflicts: MergeConflict[]
  notices: MergeNotice[]
  problem?: string | null
  result: Project | null
}
export type MergeReview = { base: Project; local: Project; latest: Project; preview: MergePreview }
export type Decisions = Map<string, MergeDecision>

// Journal IDs live in a separate namespace and can match screenplay IDs.
export function approvalChanges(project: Project, notices: MergeNotice[]) {
  const pending = new Map(notices.map((note) => [(note.objectiveId ?? "") + ":" + note.lineId, note]))
  const rows: { key: string; note: MergeNotice; title: string; text: string }[] = []
  function collect(key: string, title: string, text: string) {
    const note = pending.get(key)
    if (note) rows.push({ key, note, title, text })
  }
  project.scenes.forEach((scene, i) => {
    const title = String(i + 1) + " · " + scene.title
    for (const line of scene.blocks) collect(":" + line.id, title, line.text)
    for (const choice of scene.choices) collect(":" + choice.id, title, choice.label)
  })
  for (const goal of project.objectives ?? []) {
    collect(goal.id + ":" + goal.id, goal.title, "")
    for (const stage of goal.stages)
      collect(goal.id + ":" + stage.id, goal.title + " · " + stage.title, stage.text)
  }
  return rows
}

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

// Keep coordinates together with the map they describe. Normalize missing
// floor IDs and key order so persisted and in-memory placements compare alike.
function placement(item: Scene | MapMark) {
  const place = { locationId: item.locationId || undefined, floorId: item.floorId || undefined }
  if ("points" in item)
    return { ...place, kind: item.kind, points: item.points.map(({ x, y }) => ({ x, y })) }
  return { ...place, pin: item.pin && { x: item.pin.x, y: item.pin.y } }
}

function sameLogic(a?: ChoiceLogic, b?: ChoiceLogic) {
  if (!a || !b) return a === b
  return (
    a.mode === b.mode &&
    (["tests", "effects"] as const).every(
      (group) =>
        a[group].length === b[group].length &&
        a[group].every((rule, i) => {
          const next = b[group][i]
          return rule.variable === next.variable && rule.op === next.op && rule.value === next.value
        }),
    )
  )
}

// Server snapshots and the panel editor may serialize properties in a
// different order. Only changes in the edit itself should affect the review.
export function samePanel(a: Panel, b?: Panel) {
  return (
    !!b &&
    a.id === b.id &&
    a.action === b.action &&
    a.durationMs === b.durationMs &&
    a.imageId === b.imageId &&
    a.lineId === b.lineId
  )
}
export function sameShotDetails(a: Shot, b?: Shot) {
  return (
    !!b &&
    a.id === b.id &&
    a.title === b.title &&
    a.framing === b.framing &&
    a.movement === b.movement &&
    a.lens === b.lens &&
    a.setup === b.setup &&
    a.minutes === b.minutes &&
    a.notes === b.notes &&
    a.castIds.length === b.castIds.length &&
    a.castIds.every((id, i) => id === b.castIds[i])
  )
}

// Show both perspectives: what will change in the saved project, and what
// will be different from the writer's unsent draft. Inputs share the same
// paths as the Rust comparison so the inspector can label every change.
export function resultChanges(before: Project, after: Project): MergeConflict[] {
  const items: MergeConflict[] = []
  function byParent(project: Project) {
    const owners = {
      blocks: new Map<string, string>(),
      choices: new Map<string, string>(),
      stages: new Map<string, string>(),
      knowledge: new Map<string, string>(),
      trackEvents: new Map<string, string>(),
      trackStates: new Map<string, string>(),
      variants: new Map<string, string>(),
    }
    for (const scene of project.scenes) {
      for (const key of ["blocks", "choices"] as const)
        for (const row of scene[key]) owners[key].set(row.id, scene.id)
    }
    for (const goal of project.objectives ?? [])
      for (const row of goal.stages) owners.stages.set(row.id, goal.id)
    for (const fact of project.facts ?? [])
      for (const row of fact.events) owners.knowledge.set(row.id, fact.id)
    for (const track of project.worldTracks ?? []) {
      for (const row of track.events) owners.trackEvents.set(row.id, track.id)
      for (const row of track.states) owners.trackStates.set(row.id, track.id)
    }
    for (const event of project.responses ?? [])
      for (const row of event.variants) owners.variants.set(row.id, event.id)
    return owners
  }
  const owners = byParent(after)
  const previous = {
    blocks: new Map<string, { parent: string; item: unknown }>(),
    choices: new Map<string, { parent: string; item: unknown }>(),
    stages: new Map<string, { parent: string; item: unknown }>(),
    knowledge: new Map<string, { parent: string; item: unknown }>(),
    trackEvents: new Map<string, { parent: string; item: unknown }>(),
    trackStates: new Map<string, { parent: string; item: unknown }>(),
    variants: new Map<string, { parent: string; item: unknown }>(),
  }
  for (const scene of before.scenes) {
    for (const key of ["blocks", "choices"] as const)
      for (const item of scene[key]) previous[key].set(item.id, { parent: scene.id, item })
  }
  for (const goal of before.objectives ?? [])
    for (const item of goal.stages) previous.stages.set(item.id, { parent: goal.id, item })
  for (const fact of before.facts ?? [])
    for (const item of fact.events) previous.knowledge.set(item.id, { parent: fact.id, item })
  for (const track of before.worldTracks ?? []) {
    for (const item of track.events) previous.trackEvents.set(item.id, { parent: track.id, item })
    for (const item of track.states) previous.trackStates.set(item.id, { parent: track.id, item })
  }
  for (const event of before.responses ?? [])
    for (const item of event.variants) previous.variants.set(item.id, { parent: event.id, item })
  function add(path: string[], local: unknown, latest: unknown, kind: MergeConflict["kind"]) {
    items.push({ id: String(items.length), path, kind, base: local, local, latest, editable: false })
  }
  function compare(a: unknown, b: unknown, path: string[]) {
    if (a === b) return
    if (path.length === 3 && path[0] === "mapMarks" && path[2] === "link") {
      if (isObject(a) && isObject(b) && a.kind === b.kind && a.target === b.target) return
      add(path, a ?? null, b ?? null, "value")
      return
    }
    if (path[0] === "responses" && path[2] === "variants" && path[4] === "logic") {
      if (!sameLogic(a as ChoiceLogic | undefined, b as ChoiceLogic | undefined))
        add(path, a ?? null, b ?? null, "value")
      return
    }
    // Keep the entire prior-choice gate together, just as in conflict resolution.
    if (path.length === 5 && path[0] === "scenes" && path[2] === "choices") {
      if (path[4] === "once" && !a && !b) return
      if (path[4] === "prior") {
        if (!samePrior(a as Choice["prior"], b as Choice["prior"])) add(path, a ?? null, b ?? null, "value")
        return
      }
    }
    // Rust merges the whole scene cut as one decision. Shot and panel IDs
    // can recur in other scenes and never indicate a move across scenes.
    if (path.length === 3 && path[0] === "scenes" && path[2] === "shots") {
      const left = (a ?? []) as Shot[]
      const right = (b ?? []) as Shot[]
      if (
        left.length !== right.length ||
        left.some(
          (shot, i) =>
            !sameShotDetails(shot, right[i]) ||
            shot.panels.length !== right[i].panels.length ||
            shot.panels.some((panel, j) => !samePanel(panel, right[i].panels[j])),
        )
      )
        add(path, left.length ? left : null, right.length ? right : null, "value")
      return
    }
    // A passage and its coordinates form a single choice in the Rust merge.
    if (path.length === 3 && path[0] === "breakdown" && path[2] === "anchor") {
      if (
        isObject(a) &&
        isObject(b) &&
        a.sceneId === b.sceneId &&
        a.blockId === b.blockId &&
        a.start === b.start &&
        a.quote === b.quote
      )
        return
      add(path, a ?? null, b ?? null, "value")
      return
    }
    // Keep an expectation and its resulting state together. The anchor and
    // note can still be merged independently, as can a state's image.
    if (path[0] === "worldTracks") {
      if (path.length === 4 && path[2] === "events" && isObject(a) && isObject(b)) {
        const { id: _left, blockId: from, note: leftNote, ...left } = a
        const { id: _right, blockId: to, note: rightNote, ...right } = b
        if (left.expected !== right.expected || left.next !== right.next)
          add([...path, "$action"], left, right, "value")
        if (from !== to) add([...path, "blockId"], from, to, "value")
        if (leftNote !== rightNote) add([...path, "note"], leftNote, rightNote, "value")
        return
      }
      if (path[2] === "states" && path[4] === "link") {
        if (isObject(a) && isObject(b) && a.kind === b.kind && a.target === b.target) return
        add(path, a ?? null, b ?? null, "value")
        return
      }
    }
    // Rust treats the assertion and both participants as one decision. Only
    // the anchor can be changed independently of that decision.
    if (path.length === 4 && path[0] === "facts" && path[2] === "events" && isObject(a) && isObject(b)) {
      const { id: _left, blockId: from, ...left } = a
      const { id: _right, blockId: to, ...right } = b
      if (
        left.kind !== right.kind ||
        left.characterId !== right.characterId ||
        (left.recipientId || "") !== (right.recipientId || "")
      )
        add([...path, "$action"], left, right, "value")
      if ((from || "") !== (to || "")) add([...path, "blockId"], from, to, "value")
      return
    }
    if (path[0] === "storylines" && path[2] === "beats" && path[4] === "payoff") {
      if (
        isObject(a) &&
        isObject(b) &&
        a.mode === b.mode &&
        a.required === b.required &&
        JSON.stringify(a.setups) === JSON.stringify(b.setups) &&
        JSON.stringify(Object.entries(a.origins ?? {}).sort()) ===
          JSON.stringify(Object.entries(b.origins ?? {}).sort())
      )
        return
      add(path, a ?? null, b ?? null, "value")
      return
    }
    if (path[0] === "objectives" && path[2] === "stages" && path[4] === "trigger") {
      if (isObject(a) && isObject(b) && a.kind === b.kind && a.target === b.target) return
      add(path, a ?? null, b ?? null, "value")
      return
    }
    if (Array.isArray(a) || Array.isArray(b)) {
      const left = Array.isArray(a) ? a : []
      const right = Array.isArray(b) ? b : []
      if (keyed(left) && keyed(right)) {
        const collection = path.at(-1)
        let line: keyof typeof owners | undefined
        if (path[0] === "facts" && collection === "events") line = "knowledge"
        else if (path[0] === "worldTracks" && collection === "events") line = "trackEvents"
        else if (path[0] === "worldTracks" && collection === "states") line = "trackStates"
        else if (
          collection === "blocks" ||
          collection === "choices" ||
          collection === "stages" ||
          collection === "variants"
        )
          line = collection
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
            add(
              [
                ...path,
                row.id,
                line === "stages"
                  ? "$objective"
                  : line === "knowledge"
                    ? "$fact"
                    : line === "variants"
                      ? "$response"
                      : line === "trackEvents" || line === "trackStates"
                        ? "$track"
                        : "$scene",
              ],
              moved.parent,
              path[1],
              "value",
            )
            compare(moved.item, row, [...path, row.id])
          } else if (collection === "scenes") {
            const { blocks, choices, ...scene } = row as RecordValue
            add([...path, row.id], null, scene, "add")
            compare([], blocks, [...path, row.id, "blocks"])
            compare([], choices, [...path, row.id, "choices"])
          } else if (collection === "objectives") {
            const { stages, ...goal } = row as RecordValue
            add([...path, row.id], null, goal, "add")
            compare([], stages, [...path, row.id, "stages"])
          } else if (collection === "facts") {
            const { events, ...fact } = row as RecordValue
            add([...path, row.id], null, fact, "add")
            compare([], events, [...path, row.id, "events"])
          } else if (collection === "worldTracks") {
            const { events, states, ...track } = row as RecordValue
            add([...path, row.id], null, track, "add")
            compare([], states, [...path, row.id, "states"])
            compare([], events, [...path, row.id, "events"])
          } else if (collection === "responses") {
            const { variants, ...event } = row as RecordValue
            add([...path, row.id], null, event, "add")
            compare([], variants, [...path, row.id, "variants"])
          } else add([...path, row.id], null, row, "add")
        }
        for (const row of left) {
          if (keep.has(row.id) || (line && owners[line].has(row.id))) continue
          if (collection === "scenes") {
            const { blocks, choices, ...scene } = row as RecordValue
            add([...path, row.id], scene, null, "delete")
            compare(blocks, [], [...path, row.id, "blocks"])
            compare(choices, [], [...path, row.id, "choices"])
          } else if (collection === "objectives") {
            const { stages, ...goal } = row as RecordValue
            add([...path, row.id], goal, null, "delete")
            compare(stages, [], [...path, row.id, "stages"])
          } else if (collection === "facts") {
            const { events, ...fact } = row as RecordValue
            add([...path, row.id], fact, null, "delete")
            compare(events, [], [...path, row.id, "events"])
          } else if (collection === "worldTracks") {
            const { events, states, ...track } = row as RecordValue
            add([...path, row.id], track, null, "delete")
            compare(states, [], [...path, row.id, "states"])
            compare(events, [], [...path, row.id, "events"])
          } else if (collection === "responses") {
            const { variants, ...event } = row as RecordValue
            add([...path, row.id], event, null, "delete")
            compare(variants, [], [...path, row.id, "variants"])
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
      const anchored =
        path.length === 4 && path[0] === "storylines" && path[2] === "beats" && (left.anchor || right.anchor)
      if (anchored) {
        const position = (row: Record<string, unknown>) => ({ sceneId: row.sceneId, anchor: row.anchor })
        const a = position(left),
          b = position(right)
        if (JSON.stringify(a) !== JSON.stringify(b)) add([...path, "$placement"], a, b, "value")
      }
      const placed = path.length === 2 && (path[0] === "scenes" || path[0] === "mapMarks")
      if (placed) {
        const from = placement(a as Scene | MapMark)
        const to = placement(b as Scene | MapMark)
        if (JSON.stringify(from) !== JSON.stringify(to)) add([...path, "$placement"], from, to, "value")
      }
      // Formatted paragraphs resolve as a single unit. An absent list of
      // spans and an explicitly empty one both represent plain text.
      const block = path.length === 4 && path[0] === "scenes" && path[2] === "blocks"
      const from = block ? (left.emphasis as Emphasis[] | undefined) : undefined
      const to = block ? (right.emphasis as Emphasis[] | undefined) : undefined
      const styled = from?.length || to?.length
      if (styled && (left.text !== right.text || !sameEmphasis(from, to))) {
        add(
          [...path, "text"],
          from?.length ? { text: left.text, emphasis: from } : { text: left.text },
          to?.length ? { text: right.text, emphasis: to } : { text: right.text },
          "value",
        )
      }
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        if (!path.length && (key === "revision" || key === "updatedAt")) continue
        if (anchored && (key === "sceneId" || key === "anchor")) continue
        if (placed && ["locationId", "floorId", "pin", "kind", "points"].includes(key)) continue
        if ((block && key === "emphasis") || (styled && key === "text")) continue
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
