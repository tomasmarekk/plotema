import type { Block, Project } from "./model"
import { delta } from "./scriptAtlasModel.ts"

type Records = Pick<Project, "facts" | "worldTracks">
type Saved = Project & { continuityBase?: Records }
export type Paragraph = { scene: string; block: Block & { lineIndex: number } }
export type Cursor = [number, number]
export type Matches = {
  id: string
  revision: number
  rows: Paragraph[]
  next?: Cursor
}

export function lineIndex(block: Block & { lineIndex?: number }, fallback: number) {
  return block.lineIndex ?? fallback
}

// The shared editors only need previously placed lines and a newly chosen
// paragraph. Preserve manuscript order without filling the gaps with placeholders.
export function withParagraph(project: Project, row?: Paragraph) {
  if (!project.paged || !row) return project
  const i = project.scenes.findIndex((s) => s.id === row.scene)
  if (i < 0) throw { code: "conflict" }
  const scene = project.scenes[i]
  if (scene.blocks.some((b) => b.id === row.block.id)) return project
  const blocks = [...scene.blocks, row.block].sort((a, b) => lineIndex(a, 0) - lineIndex(b, 0))
  const scenes = project.scenes.slice()
  scenes[i] = { ...scene, blocks }
  return { ...project, scenes }
}

export function savedContinuity(project: Project): Saved {
  return { ...project, continuityBase: { facts: project.facts, worldTracks: project.worldTracks } }
}

export function continuityPatch(base: Records, next: Records) {
  const facts = delta(base.facts, next.facts)
  const tracks = delta(base.worldTracks, next.worldTracks)
  return {
    facts: facts.changed,
    tracks: tracks.changed,
    removeFacts: facts.removed,
    removeTracks: tracks.removed,
  }
}

export function continuityCall(action: string, request: object & { project?: Saved }) {
  const p = request.project
  if (!p?.continuityBase) return { action, request }
  return {
    action: "scriptContinuityCheck",
    request: {
      id: p.id,
      revision: p.revision,
      kind: action,
      query: { ...request, project: continuityPatch(p.continuityBase, p) },
    },
  }
}

export async function paragraphPage(
  project: Pick<Project, "id" | "revision">,
  read: (cursor?: Cursor) => Promise<Matches>,
  start?: Cursor,
) {
  let cursor = start
  do {
    const page = await read(cursor)
    const { id, revision, rows, next } = page
    if (id !== project.id || revision !== project.revision) throw { code: "conflict" }
    if (next && (next.length !== 2 || next.some((n) => !Number.isSafeInteger(n) || n < 0) ||
        next[0] < (cursor?.[0] ?? 0) ||
        (next[0] === (cursor?.[0] ?? 0) && next[1] <= (cursor?.[1] ?? 0)))) throw { code: "invalid" }
    if (rows.length || !next) return page
    cursor = next
  } while (true)
}
