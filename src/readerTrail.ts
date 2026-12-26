import { appendVisit, visitKey, type Trail, type Visit } from "./navigation.ts"
import type { Status } from "./model.ts"
import type { LineFilter } from "./ScriptLineFilters"
import type { ScriptPlace } from "./scriptPlace.ts"

// A result queue needs its own cursor. Unfiltered scenes are always located by
// ID, even when reordering scenes has changed their page and row numbers.
export type QueuePosition = {
  query: string
  text?: boolean
  status?: Status
  lineFilter?: LineFilter
  offset: number
  index?: number
}
export type Place = QueuePosition & {
  locate?: string
  focus?: string
  choice?: string
  writingPlace?: ScriptPlace
  fallbackToStart?: boolean
  expected?: { sceneId: string; lineId?: string; keepQueue?: boolean }
}
export type Steps = Pick<Trail, "past" | "future">
export const emptySteps: Steps = { past: [], future: [] }

export function readerVisit(
  sceneId: string,
  queue: QueuePosition,
  writing?: ScriptPlace,
  block?: string,
  choice?: string,
): Visit {
  const blockId = writing ? writing.blockId : block
  const { query, text, lineFilter, status, offset, index } = queue
  return {
    page: "script",
    sceneId,
    target: blockId ? { kind: "block", targetId: blockId } : { kind: "scene", targetId: sceneId },
    caret: writing && [writing.start, writing.end],
    direction: writing?.direction,
    reader: { query, text, lineFilter, status, offset, index, choice },
  }
}

export function asPlace(visit: Visit): Place | undefined {
  const { sceneId, page, target, caret, direction, reader } = visit
  if (!sceneId || page !== "script" || (target?.kind !== "scene" && target?.kind !== "block")) return
  const blockId = target.kind === "block" ? target.targetId : ""
  const writingPlace: ScriptPlace | undefined = caret || blockId
    ? { sceneId, blockId, start: caret?.[0] ?? 0, end: caret?.[1] ?? 0, direction: direction ?? "none" }
    : undefined
  if (reader && (reader.query || reader.status || reader.lineFilter)) return { ...reader, writingPlace }
  return {
    query: "", offset: 0, locate: sceneId, writingPlace,
    text: reader?.text, choice: reader?.choice, fallbackToStart: true,
  }
}

export function leave(steps: Steps, current?: Visit): Steps {
  return { past: current ? appendVisit(steps.past, current, readerKey) : steps.past, future: [] }
}

function readerKey(visit: Visit) {
  const { reader } = visit
  return JSON.stringify([visitKey(visit), reader?.query || "", !!reader?.text, reader?.status, reader?.lineFilter, reader?.choice])
}

// A scene search can retain a writing cursor even though the results are
// scenes. Only a text search with a query or paragraph filters ranks lines.
export function matchTarget(place: Place) {
  const { expected, query, lineFilter } = place
  if (!expected || place.locate || (!query.trim() && !lineFilter && !place.status)) return
  const { sceneId, lineId } = expected
  if (place.text && (query.trim() || lineFilter)) return lineId ? { sceneId, lineId } : undefined
  return { sceneId }
}

// A writer may have changed the very words used to find the paragraph.
// Keep the result list only if it can still select the same passage.
export function reopenReader(visit: Visit, writing?: ScriptPlace): Place | undefined {
  const prior = asPlace(visit)
  if (!prior || !visit.sceneId) return
  const writingPlace = writing ?? prior.writingPlace
  if (prior.locate) return { ...prior, writingPlace }
  return {
    ...prior,
    writingPlace,
    expected: { sceneId: visit.sceneId, lineId: prior.choice || writingPlace?.blockId || undefined },
  }
}

// Keep non-script records in sequence when stepping past them. They become
// navigable again in the full workspace. Nothing here loads a project.
export function readerStep(steps: Steps, current: Visit | undefined, forward: boolean) {
  const from = forward ? steps.future : steps.past
  for (let i = from.length - 1; i >= 0; i--) {
    const place = asPlace(from[i])
    if (!place || (current && readerKey(current) === readerKey(from[i]))) continue
    // Back and Forward retain the queue even if the selected result has
    // disappeared. The old ordinal is a fallback when its ID no longer matches.
    const sceneId = from[i].sceneId
    if (!place.locate && sceneId) {
      place.expected = {
        sceneId,
        lineId: place.choice || place.writingPlace?.blockId || undefined,
        keepQueue: true,
      }
    }
    const to = forward ? steps.past : steps.future
    let across = current ? appendVisit(to, current, readerKey) : to
    for (let j = from.length - 1; j > i; j--) across = appendVisit(across, from[j], readerKey)
    const rest = from.slice(0, i)
    return { place, steps: forward ? { past: across, future: rest } : { past: rest, future: across } }
  }
}
