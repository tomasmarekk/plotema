import { call } from "./api"
import type { LeadReport } from "./leadInModel"
import type { Block, Project } from "./model"

export type LeadSource = Pick<Project, "id" | "revision">
type Reading = { id: string; position: number; blocks: Block[] }

export async function scriptLeadIns(source: LeadSource, sceneId: string, signal: AbortSignal) {
  const { id, revision } = source
  const { project, report } = await call<{ project: Project; report: LeadReport }>(
    "scriptLeadIns", { id, revision, sceneId }, signal,
  )
  if (!project.paged || project.id !== id || project.revision !== revision) throw { code: "conflict" }

  // The portion before the last speech is expandable as decisions only.
  // Read each departure and silent transition at most once, even in a loop.
  const owners = new Map<string, number>()
  const wanted = new Set<number>()
  project.scenes.forEach((scene, i) => {
    if (scene.id === sceneId) wanted.add(i)
    for (const choice of scene.choices) owners.set(choice.id, i)
  })
  if (!wanted.size) throw { code: "conflict" }
  const seen = new Set<number>()
  for (const { witness, departure } of report.examples) {
    let slot = witness
    while (slot && !seen.has(slot)) {
      seen.add(slot)
      const step = report.routes[slot]
      const position = step && owners.get(step.choice)
      if (!step || position == null) throw { code: "conflict" }
      wanted.add(position)
      if (slot === departure) break
      slot = step.parent
    }
  }
  const ordered = Array.from(wanted).sort((a, b) => a - b)
  for (let offset = 0; offset < ordered.length;) {
    const positions = ordered.slice(offset, offset + 128)
    const rows = await call<Reading[]>("scriptLeadCues", { id, revision, positions }, signal)
    if (!rows.length || rows.length > positions.length) throw { code: "conflict" }
    for (const row of rows) {
      const scene = project.scenes[row.position]
      if (row.position !== ordered[offset++] || scene?.id !== row.id) throw { code: "conflict" }
      scene.blocks = row.blocks
    }
  }
  return { project, report }
}
