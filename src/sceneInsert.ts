import type { Choice, Project, Scene } from "./model.ts"
import { sceneStart } from "./outline.ts"
import type { Translate } from "./i18n"
import { sceneLabel } from "./model.ts"
import { fold } from "./navigation.ts"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel.ts"

type Crossing = { id: string; name: string; version: number; counts: Record<string, number> }
export type InsertPreview = {
  stamp: string
  tests: Crossing[]
  locales?: Record<string, string[]>
  variant?: { retain: string[]; tags: number; shots?: number }
}
export type ApplyInsert = (
  revision: number,
  data: {
    choiceId: string
    targetId: string
    variant?: boolean
    fork?: { path: string[]; keep: string[] }
    insert: {
      choices: string[]
      stamp: string
      beforeTarget: boolean
      title: string
      heading: string
      productionNumber?: string
      beatId?: string
      speaker?: string
      text: string
      copy?: {
        shots: boolean
        breakdown: boolean
        transitions?: string[]
        edits: { id: string; text: string }[]
      }
    }
  },
) => Promise<Project>

// A loop inside the reply does not give the original another entrance.
// Playback from the start does, even when only one other scene leads back.
export function sharedReplies(project: Project) {
  const entrances = new Set([sceneStart(project)])
  const shared = new Set<string>()
  for (const scene of project.scenes) {
    for (const choice of scene.choices) {
      if (choice.target === scene.id) continue
      if (entrances.has(choice.target)) shared.add(choice.target)
      entrances.add(choice.target)
    }
  }
  return shared
}

export function insertionPaths(
  project: Project, choice: Choice, t: Translate, variant = false, approved?: Record<string, string[]>,
) {
  const vars = variableIndex(project.variables)
  let names: ReturnType<typeof choiceNames> | undefined
  const rows = project.scenes.flatMap((scene, index) =>
    scene.choices.flatMap((c, position) => {
      if (c.target !== choice.target || (variant && scene.id === choice.target)) return []
      if (c.prior && !names) names = choiceNames(project, t)
      const rules = choiceLabels(c, vars, t, names)
      const label = c.label || t("continue")
      const locales = approved && Object.hasOwn(approved, c.id) ? approved[c.id] : Object.entries(c.translations ?? {})
        .filter(([, v]) => v.status === "final")
        .map(([key]) => key)
      const origin = sceneLabel(scene, index) + " · " + scene.title
      return [
        {
          id: c.id,
          origin,
          option: (c as Choice & { menuPosition?: number }).menuPosition ?? position + 1,
          label,
          locales,
          rules: [rules.condition, rules.effect].filter(Boolean).join(" → "),
          search: fold([origin, scene.id, c.id, label].join(" ")),
        },
      ]
    }),
  )
  return { primary: rows.find((r) => r.id === choice.id), others: rows.filter((r) => r.id !== choice.id) }
}

// A single saved route may cross this junction on two different choices
// or may take one choice repeatedly. Count routes and visits separately.
export function insertionImpact(
  paths: ReturnType<typeof insertionPaths>,
  selected: Set<string>,
  preview?: InsertPreview,
) {
  let translations = paths.primary?.locales.length ?? 0
  for (const row of paths.others) if (selected.has(row.id)) translations += row.locales.length
  const tests = (preview?.tests ?? []).flatMap((test) => {
    let visits = 0
    for (const [id, n] of Object.entries(test.counts)) if (selected.has(id)) visits += n
    return visits ? [{ id: test.id, name: test.name, visits }] : []
  })
  return { tests, translations }
}

// Narrative records and choices outside the reply keep their stable targets.
// Report them by name while the writer can still change the selected paths.
export function originalLinks(p: Project, reply: Scene, t: Translate, transitions: Scene[] = []) {
  const scenes = [reply, ...transitions]
  const copied = new Set(scenes.map((s) => s.id))
  const exits = new Set(scenes.flatMap((s) => s.choices.map((c) => c.id)))
  const lines = new Set(scenes.flatMap((s) => s.blocks.map((b) => b.id)))
  const links: { type: string; label: string }[] = []
  for (const [i, scene] of p.scenes.entries()) {
    if (copied.has(scene.id)) continue
    for (const c of scene.choices)
      if (c.prior?.tests.some((test) => exits.has(test.choice)))
        links.push({
          type: t("hcPrior"),
          label: sceneLabel(scene, i) + " · " + scene.title + " · " + (c.label || t("continue")),
        })
  }
  for (const obj of p.objectives ?? [])
    for (const stage of obj.stages) {
      const trigger = stage.trigger
      if (trigger && (trigger.kind === "scene" ? copied.has(trigger.target) : exits.has(trigger.target)))
        links.push({ type: t("objectives"), label: obj.title + " · " + stage.title })
    }
  for (const story of p.storylines ?? [])
    for (const beat of story.beats) {
      if (
        copied.has(beat.sceneId ?? "") ||
        (beat.anchor && (beat.anchor.kind === "choice" ? exits : lines).has(beat.anchor.id))
      )
        links.push({ type: t("cbBeats"), label: story.title + " · " + beat.title })
    }
  for (const fact of p.facts ?? [])
    if (fact.events.some((e) => e.blockId && lines.has(e.blockId)))
      links.push({ type: t("knowledge"), label: fact.title })
  for (const track of p.worldTracks ?? [])
    if (track.events.some((e) => e.blockId && lines.has(e.blockId)))
      links.push({ type: t("continuity"), label: track.title })
  for (const event of p.responses ?? [])
    if (event.variants.some((v) => v.lineIds.some((id) => lines.has(id))))
      links.push({ type: t("rsTitle"), label: event.key })
  for (const arc of p.characterArcs ?? [])
    for (const point of arc.points)
      if (copied.has(point.sceneId ?? ""))
        links.push({ type: t("castArc"), label: arc.title + " · " + point.title })
  for (const rel of p.relationships ?? [])
    for (const turn of rel.turns ?? [])
      if (copied.has(turn.sceneId ?? ""))
        links.push({ type: t("castRelationships"), label: rel.label + " · " + turn.label })
  for (const event of p.events ?? [])
    if (copied.has(event.sceneId ?? "")) links.push({ type: t("chronology"), label: event.title })
  for (const entry of p.world?.entries ?? [])
    if (entry.links.some((l) => l.kind === "scene" && copied.has(l.target)))
      links.push({ type: t("world"), label: entry.name })
  for (const mark of p.mapMarks ?? [])
    if (mark.link?.kind === "scene" && copied.has(mark.link.target))
      links.push({ type: t("locations"), label: mark.label })
  return links
}
