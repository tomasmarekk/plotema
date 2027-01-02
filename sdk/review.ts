import type { Project } from "../src/project.js"
import type { ScenePage, SceneQuery, SceneRef, SceneResult, SceneRow } from "./types.js"
import { invalid, PlotemaError } from "./transport.js"
import { missing } from "./author.js"

// A Full reviewer may read only the server's redacted current snapshot.
// scriptPage and scriptScene are authorized for reviewers on Paged only.
export function reviewScene(project: Project, { sceneId, position }: SceneRef): SceneResult {
  const index = position ?? project.scenes.findIndex((s) => s.id === sceneId)
  const scene = project.scenes[index]
  if (!scene || scene.id !== sceneId) missing("Unknown scene")
  const actors = new Set(scene.blocks.map((b) => b.speaker))
  const speakers = Object.fromEntries(project.characters.filter((c) => actors.has(c.id)).map((c) => [c.id, c.name]))
  const { id, revision, updatedAt } = project
  return { id, revision, updatedAt, scene, position: index, speakers }
}

export function reviewPage(project: Project, query: SceneQuery): ScenePage {
  const { id, revision, title, scenes } = project
  const pageSize = 40
  const needle = (query.query ?? "").toLowerCase()
  let offset = query.offset ?? 0
  if (query.lineFilter)
    throw new PlotemaError("forbidden", "Full reviewers can search headings or text without line filters", 403)
  if (offset < 0 || offset % pageSize !== 0 || Array.from(needle).length > 160) invalid("Invalid script page or filter")
  if (query.locate !== undefined) {
    if (offset || needle || query.status || query.text) invalid("Cannot locate a scene inside a filtered page")
    const { position } = reviewScene(project, { id, revision, sceneId: query.locate })
    offset = Math.floor(position / pageSize) * pageSize
  }
  let matches = 0
  const rows: SceneRow[] = []
  for (const [position, scene] of scenes.entries()) {
    if (query.status && query.status !== scene.status) continue
    const { id, title, heading, productionNumber: number, status, omitted = false, blocks, choices } = scene
    const add = (line?: SceneRow["line"]) => {
      if (matches++ >= offset && rows.length < pageSize)
        rows.push({
          id,
          title,
          heading,
          number: number ?? null,
          status,
          omitted,
          position,
          blocks: blocks.length,
          choices: choices.length,
          line,
        })
    }
    if (!query.text) {
      if (
        [title, heading, id, number ?? ""].some((s) => s.toLowerCase().includes(needle)) ||
        needle === String(position + 1)
      )
        add()
      continue
    }
    for (const [index, block] of blocks.entries()) {
      const start = block.text.toLowerCase().indexOf(needle)
      if (start < 0) continue
      const end = start + needle.length
      add({
        index,
        id: block.id,
        excerpt: {
          before: block.text.slice(Math.max(0, start - 60), start),
          match: block.text.slice(start, end),
          after: block.text.slice(end, end + 60),
          left: start > 60,
          right: block.text.length > end + 60,
        },
      })
    }
  }
  return { id, title, revision, offset, pageSize, total: scenes.length, matches, rows }
}
