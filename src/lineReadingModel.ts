import type { Snapshot } from "./knowledgeTrace"
import type { ReadingRow } from "./worldReading"
import type { TestRoute } from "./storyTests"
import type { ScriptPath } from "./scriptPathModel"
import { throughVisit } from "./scriptPathModel.ts"

export type ReadingMode = "path" | "outline" | "compare"

// The script can still display visits beyond a broken decision. A replay
// ending in the right scene is insufficient if an earlier stop has moved.
export function routeToLine(
  path: ScriptPath,
  sceneId: string,
  at: number,
  through: number,
): TestRoute | undefined {
  if (
    !Number.isInteger(at) ||
    at < 0 ||
    at > through ||
    at > path.route.path.length ||
    path.scenes[at] !== sceneId
  )
    return
  return throughVisit(path, at).route
}

export function neighboringVisits(path: ScriptPath, at: number) {
  const id = path.scenes[at]
  const previous = at > 0 ? path.scenes.lastIndexOf(id, at - 1) : -1
  const next = path.scenes.indexOf(id, at + 1)
  return { previous, next }
}

// The same source line can have different step numbers in the two
// readings. Compare event identity, not its position in the route.
export function differs(a?: Snapshot | ReadingRow, b?: Snapshot | ReadingRow) {
  if (!a || !b) return false
  function same(x: string | string[], y: string | string[]) {
    if (typeof x === "string" || typeof y === "string") return x === y
    // The Rust engine returns holder IDs in stable sorted order.
    return x.length === y.length && x.every((id, i) => id === y[i])
  }
  return (
    !same(a.before, b.before) ||
    !same(a.after, b.after) ||
    a.origin?.eventId !== b.origin?.eventId ||
    a.events.length !== b.events.length ||
    a.events.some((event, i) => {
      const other = b.events[i]
      return (
        event.eventId !== other.eventId ||
        event.passed !== other.passed ||
        ("before" in event &&
          "before" in other &&
          "after" in event &&
          "after" in other &&
          (event.before !== other.before || event.after !== other.after))
      )
    })
  )
}
