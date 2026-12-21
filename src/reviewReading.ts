import { call } from "./api"
import type { Reading, Queue, ReviewScene, Head } from "./sceneReview"

type Page = {
  id: string
  revision: number
  decisions: number
  after: number
  next: number | null
  rows: (ReviewScene & { position: number; head?: Head })[]
}

// Publish a single coherent queue even if a submission did not change status.
// Keep stable script positions, including any gaps left by omitted scenes.
export async function readQueue(id: string, revision: number, signal: AbortSignal): Promise<Queue> {
  const scenes: ReviewScene[] = []
  const entries: Record<string, Head> = Object.create(null)
  const seen = new Set<string>()
  let after = 0,
    decisions: number | undefined
  for (;;) {
    const part: Page = await call<Page>("sceneReviewQueue", { id, revision, after, decisions }, signal)
    signal.throwIfAborted()
    if (
      part.id !== id ||
      part.revision !== revision ||
      part.after !== after ||
      !Number.isSafeInteger(part.decisions) ||
      (decisions !== undefined && decisions !== part.decisions) ||
      !Array.isArray(part.rows) ||
      part.rows.length > 512
    )
      throw { code: "conflict" }
    decisions = part.decisions
    for (const { head, ...scene } of part.rows) {
      if (!Number.isSafeInteger(scene.position) || scene.position <= after || seen.has(scene.id))
        throw { code: "invalid" }
      seen.add(scene.id)
      after = scene.position
      scenes.push(scene)
      if (head) entries[scene.id] = head
    }
    if (part.next === null) return { revision, scenes, entries }
    if (!part.rows.length || part.next !== after) throw { code: "invalid" }
  }
}

export async function reviewReading(
  id: string,
  revision: number,
  sceneId: string,
  sourceRevision: number,
  signal?: AbortSignal,
) {
  const page = await call<Reading>(
    "scriptRevisionScene",
    { id, revision, sourceRevision, sceneId, review: true },
    signal,
  )
  signal?.throwIfAborted()
  if (
    page.id !== id ||
    page.revision !== sourceRevision ||
    page.scenes.length !== 1 ||
    page.scenes[0].id !== sceneId ||
    (revision === sourceRevision && page.scenes[0].omitted)
  )
    throw { code: "conflict" }
  return page
}
