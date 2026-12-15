import { reviewChoiceTranslations } from "./runtimeText.ts"
import { choiceLabels, variableIndex } from "./stateModel.ts"
import type { Block, Project, Scene, LineMeta } from "./model"

function cue(blocks: Block[], index: number) {
  const before = blocks[index - 1]
  return before?.kind === "parenthetical" ? before.text.trim() : ""
}

// Writer, inspector, search/replace and spreadsheet all use this transition.
// Keep existing takes and translations available when their source changes.
export function trackChanges(previous: Project, next: Project): Project {
  const old = new Map(previous.scenes.map((s) => [s.id, s]))
  let adjusted = false
  const scenes = next.scenes.map((scene) => {
    const from = old.get(scene.id)
    if (!from) return scene
    if (from.choices !== scene.choices) {
      const byId = new Map(from.choices.map((c) => [c.id, c]))
      let reviewed = false
      const choices = scene.choices.map((c) => {
        const prior = byId.get(c.id)
        if (!prior || prior.label === c.label) return c
        const next = reviewChoiceTranslations(prior, c)
        if (next !== c) reviewed = true
        return next
      })
      if (reviewed) {
        adjusted = true
        scene = { ...scene, choices }
      }
    }
    if (scene.blocks === from.blocks) return scene
    const index = new Map(from.blocks.map((b, i) => [b.id, i]))
    let changed = false
    const blocks = scene.blocks.map((b, i) => {
      const j = index.get(b.id)
      if (j === undefined) return b
      const prior = from.blocks[j]
      if (prior.kind !== "dialogue" && b.kind !== "dialogue") {
        if (prior.text === b.text && prior.kind === b.kind) return b
        const current = b.meta?.translations
        if (!current || !Object.values(current).some((v) => v.status === "final")) return b
        changed = true
        const translations = Object.fromEntries(
          Object.entries(current).map(([k, v]) => [
            k,
            v.status === "final" ? { ...v, status: "review" as const } : v,
          ]),
        )
        return { ...b, meta: { ...b.meta, translations } }
      }
      if (
        prior.kind === b.kind &&
        prior.speaker === b.speaker &&
        prior.text === b.text &&
        prior.meta?.direction === b.meta?.direction &&
        prior.meta?.listener === b.meta?.listener &&
        cue(from.blocks, j) === cue(scene.blocks, i)
      )
        return b
      const meta: LineMeta = { ...b.meta }
      if ((meta.status ?? scene.status) === "final") meta.status = "review"
      if (meta.voice === "recorded") meta.voice = "pickup"
      if (meta.translations)
        meta.translations = Object.fromEntries(
          Object.entries(meta.translations).map(([k, v]) => [
            k,
            v.status === "final" ? { ...v, status: "review" } : v,
          ]),
        )
      if (!Object.keys(meta).length) return b
      changed = true
      return { ...b, meta }
    })
    if (!changed) return scene
    adjusted = true
    return { ...scene, blocks }
  })
  return adjusted ? { ...next, scenes } : next
}

export type Match = {
  scene: Scene
  block?: Block
  field: "scene" | "text" | "choices" | "notes" | "synopsis" | "heading"
  source: string
  after: string
  replaceable: boolean
}
export function lookup(project: Project, query: string, sensitive: boolean, replacement: string) {
  const matches: Match[] = []
  if (!query.trim()) return matches
  const escaped = query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
  const pattern = new RegExp(escaped, sensitive ? "gu" : "giu")
  const has = (value?: string) => value && value.search(pattern) !== -1
  const vars = variableIndex(project.variables)
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  for (const s of project.scenes) {
    const add = (field: Match["field"], source: string, block?: Block, replaceable = false) => {
      matches.push({
        scene: s,
        field,
        source,
        block,
        replaceable,
        after: replaceable ? source.replace(pattern, () => replacement) : source,
      })
    }
    if (has(s.title) || has(s.id) || has(s.section))
      add("scene", [s.section, s.title].filter(Boolean).join(" / "))
    for (const field of ["heading", "synopsis", "notes"] as const) if (has(s[field])) add(field, s[field])
    for (const b of s.blocks) {
      if (has(b.text)) add("text", b.text, b, true)
      else if (
        [
          b.id,
          cast.get(b.speaker),
          cast.get(b.meta?.listener ?? ""),
          b.meta?.tags,
          b.meta?.direction,
          b.meta?.assignee,
        ].some(has)
      )
        add("text", b.text, b)
    }
    for (const c of s.choices) {
      const { condition, effect } = choiceLabels(c, vars)
      if ([c.id, c.label, condition, effect].some(has))
        add("choices", [c.label, condition, effect].filter(Boolean).join(" · "))
    }
  }
  return matches
}
export function replaceMatches(project: Project, matches: Match[]) {
  const updates = new Map(matches.filter((m) => m.replaceable && m.block).map((m) => [m.block!.id, m.after]))
  return {
    ...project,
    scenes: project.scenes.map((s) =>
      s.blocks.some((b) => updates.has(b.id))
        ? { ...s, blocks: s.blocks.map((b) => (updates.has(b.id) ? { ...b, text: updates.get(b.id)! } : b)) }
        : s,
    ),
  }
}

export function flagMap(project: Project) {
  const flags = new Map<string, { read: Set<Scene>; write: Set<Scene> }>()
  for (const s of project.scenes)
    for (const c of s.choices) {
      for (const [key, value] of [
        ["read", c.condition],
        ["write", c.effect],
      ] as const) {
        const name = value.trim().replace(/^!/, "")
        if (!name) continue
        const entry = flags.get(name) ?? { read: new Set<Scene>(), write: new Set<Scene>() }
        entry[key].add(s)
        flags.set(name, entry)
      }
    }
  return flags
}
