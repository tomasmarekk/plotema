import { reword } from "./emphasis.ts"
import { reviewChoiceTranslations } from "./runtimeText.ts"
import { choiceLabels, variableIndex } from "./stateModel.ts"
import type { Block, Choice, Project, Scene, LineMeta } from "./model"

function cue(blocks: Block[], index: number) {
  const before = blocks[index - 1]
  return before?.kind === "parenthetical" ? before.text.trim() : ""
}

function finalWords(meta: LineMeta | undefined, locale: string) {
  const values = meta?.translations
  if (!values) return
  const tag = Object.keys(values).find((key) => key.toLowerCase() === locale)
  const target = tag && values[tag]
  return target && target.status === "final" && target.text.trim() ? target.text : undefined
}

// Retain the previous clip for comparison when a translation changes.
// Never let an approval follow different words or a replacement take.
function reviewTracks(prior: Block, current: Block, sameSource: boolean, replaced: Set<string>) {
  const clip = current.timing?.audioId
  if (clip && replaced.has(clip) && prior.meta?.voice === "recorded" && current.meta?.voice === "recorded")
    current = { ...current, meta: { ...current.meta, voice: "pickup" } }
  const tracks = current.meta?.voiceTracks
  if (!tracks) return current
  let next = tracks
  for (const [locale, track] of Object.entries(tracks)) {
    if (track.voice !== "recorded") continue
    const text = finalWords(current.meta, locale)
    if (
      sameSource && text && text === finalWords(prior.meta, locale) &&
      track.audioId === prior.meta?.voiceTracks?.[locale]?.audioId && !(track.audioId && replaced.has(track.audioId))
    ) continue
    if (next === tracks) next = { ...tracks }
    next[locale] = { ...track, voice: "pickup" }
  }
  return tracks === next ? current : { ...current, meta: { ...current.meta, voiceTracks: next } }
}

// Writer, inspector, search/replace and spreadsheet all use this transition.
// Keep existing takes and translations available when their source changes.
export function trackChanges(previous: Project, next: Project, mode: "edit" | "tracks" = "edit"): Project {
  const old = new Map(previous.scenes.map((s) => [s.id, s]))
  const replaced = new Set<string>()
  if (previous.assets !== next.assets && previous.assets && next.assets) {
    const hashes = new Map(previous.assets.filter((a) => a.mime.startsWith("audio/")).map((a) => [a.id, a.hash]))
    for (const asset of next.assets)
      if (hashes.has(asset.id) && hashes.get(asset.id) !== asset.hash) replaced.add(asset.id)
  }
  // A split or a move can put an existing line into another scene.
  // Build the cross-scene index only when local lookup misses an approved line.
  let global:
    { lines: Map<string, { blocks: Block[]; index: number }>; choices: Map<string, Choice> } | undefined
  function original() {
    if (!global) {
      const lines = new Map<string, { blocks: Block[]; index: number }>()
      const choices = new Map<string, Choice>()
      for (const scene of previous.scenes) {
        scene.blocks.forEach((b, index) => lines.set(b.id, { blocks: scene.blocks, index }))
        for (const choice of scene.choices) choices.set(choice.id, choice)
      }
      global = { lines, choices }
    }
    return global
  }
  let adjusted = false
  const scenes = next.scenes.map((scene) => {
    const from = old.get(scene.id)
    if (mode === "edit" && from?.choices !== scene.choices) {
      const byId = new Map(from?.choices.map((c) => [c.id, c]))
      let reviewed = false
      const choices = scene.choices.map((c) => {
        const prior = byId.get(c.id) ?? (c.translations ? original().choices.get(c.id) : undefined)
        if (!prior || (prior.label === c.label && prior.target === c.target)) return c
        const next = reviewChoiceTranslations(prior, c)
        if (next !== c) reviewed = true
        return next
      })
      if (reviewed) {
        adjusted = true
        scene = { ...scene, choices }
      }
    }
    if (!replaced.size && scene.blocks === from?.blocks) return scene
    const index = new Map(from?.blocks.map((b, i) => [b.id, i]))
    let changed = false
    const blocks = scene.blocks.map((b, i) => {
      if (mode === "tracks" && !replaced.size && !b.meta?.voiceTracks) return b
      const j = index.get(b.id)
      const location =
        from && j !== undefined
          ? { blocks: from.blocks, index: j }
          : b.meta?.translations ||
              b.meta?.voiceTracks ||
              b.meta?.voice === "recorded" ||
              b.meta?.status === "final" ||
              scene.status === "final"
            ? original().lines.get(b.id)
            : undefined
      if (!location) return b
      const prior = location.blocks[location.index]
      // Plain editors (the dialogue grid, map, inspector and live references)
      // copy the original spans by reference. Leave explicit ranges from the
      // manuscript editor, search and passage operations untouched.
      if (mode === "edit" && prior.emphasis?.length && b.emphasis === prior.emphasis && b.text !== prior.text) {
        b = { ...b, ...reword(prior, b.text) }
        changed = true
      }
      const sameText =
        prior.text === b.text &&
        prior.kind === b.kind &&
        prior.speaker === b.speaker &&
        prior.cueExtension === b.cueExtension &&
        (prior.meta?.direction ?? "") === (b.meta?.direction ?? "") &&
        (prior.meta?.listener ?? "") === (b.meta?.listener ?? "")
      const sameSource = sameText && cue(location.blocks, location.index) === cue(scene.blocks, i)
      const reviewed = reviewTracks(prior, b, sameSource, replaced)
      if (reviewed !== b) {
        changed = true
        b = reviewed
      }
      if (mode === "tracks") return b
      if (prior.kind !== "dialogue" && b.kind !== "dialogue") {
        if (sameText) return b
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
      if (sameSource) return b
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
