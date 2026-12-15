import type { Project } from "./model"
import type { TargetKind } from "./navigation"

export type ReferenceLabel = { kind: TargetKind; targetId: string; title: string }
export type Wording = "heading" | "synopsis" | "notes" | { kind: "block" | "choice"; targetId: string }

// Historical labels are scoped to one saved scene. An ID may exist in several
// namespaces or refer to a renamed or deleted record in the current draft.
export function referenceSceneNames(source: Project | ReferenceLabel[]) {
  const cast = new Map<string, { name: string; color?: string }>()
  const scenes = new Map<string, string>()
  const locations = new Map<string, string>()
  if (Array.isArray(source)) {
    for (const { kind, targetId, title } of source) {
      if (kind === "character") cast.set(targetId, { name: title })
      if (kind === "scene") scenes.set(targetId, title)
      if (kind === "location") locations.set(targetId, title)
    }
  } else {
    for (const c of source.characters) cast.set(c.id, c)
    for (const s of source.scenes) scenes.set(s.id, s.title)
    for (const l of source.locations ?? []) locations.set(l.id, l.name)
  }
  return { cast, scenes, locations }
}

// Resolve against the live render rather than spreading an old scene preview.
// The workspace applies the same approval transitions and undo as the manuscript.
export function editReference(project: Project, sceneId: string, field: Wording, text: string) {
  const index = project.scenes.findIndex((s) => s.id === sceneId)
  if (index < 0) return
  const scenes = project.scenes.slice()
  const scene = scenes[index]
  const prefix = "reference/scene/" + sceneId + "/"
  if (typeof field === "string") {
    if (field === "heading") text = text.replace(/[\r\n]+/g, " ")
    if (scene[field] === text) return
    scenes[index] = { ...scene, [field]: text }
    return { next: { ...project, scenes }, key: prefix + field }
  }
  if (field.kind === "block") {
    const blocks = scene.blocks.slice()
    const i = blocks.findIndex((b) => b.id === field.targetId)
    if (i < 0 || blocks[i].text === text) return
    blocks[i] = { ...blocks[i], text }
    scenes[index] = { ...scene, blocks }
  } else {
    const choices = scene.choices.slice()
    const i = choices.findIndex((c) => c.id === field.targetId)
    if (i < 0 || choices[i].label === text) return
    choices[i] = { ...choices[i], label: text }
    scenes[index] = { ...scene, choices }
  }
  return { next: { ...project, scenes }, key: prefix + field.kind + "/" + field.targetId }
}
