import type { Key, Translate } from "./i18n"
import {
  sceneLabel,
  uid,
  type Project,
  type Objective,
  type ObjectiveStage,
  type ObjectiveTrigger,
  type LineMeta,
  type WorldKind,
  type Scene,
  type Choice,
  type Status,
} from "./model.ts"
import { castCell } from "./castModel.ts"
import { sceneStart } from "./outline.ts"

type Languages = LineMeta["translations"]
export const outcomeKeys = { active: "objActive", completed: "objCompleted", failed: "objFailed" } as const
export type ObjectiveLink = {
  kind: "scene" | "storyline" | "character" | "location"
  id: string
}
export type ObjectiveFocus = {
  id?: string
  stageId?: string
  link?: ObjectiveLink
  locale?: string
}
export function resetObjectiveTranslations(translations: Languages): Languages {
  if (!translations || !Object.values(translations).some((copy) => copy.status === "final"))
    return translations
  return Object.fromEntries(
    Object.entries(translations).map(([id, copy]) => [
      id,
      copy.status === "final" ? { ...copy, status: "review" as const } : copy,
    ]),
  )
}
export function objectiveText(item: Objective | ObjectiveStage, locale: string) {
  const key = locale.toLowerCase()
  const language = Object.keys(item.translations ?? {}).find((tag) => tag.toLowerCase() === key) ?? locale
  return {
    language,
    source: "text" in item ? item.text : item.title,
    translation: item.translations?.[language],
  }
}
export function translateObjective(
  project: Project,
  id: string,
  stageId: string | undefined,
  locale: string,
  text: string,
  status: Status,
) {
  function update<T extends Objective | ObjectiveStage>(v: T): T {
    const { language } = objectiveText(v, locale)
    const translations = { ...v.translations }
    if (!text.trim()) delete translations[language]
    else translations[language] = { text, status }
    return { ...v, translations: Object.keys(translations).length ? translations : undefined }
  }
  return {
    ...project,
    objectives: project.objectives?.map((o) =>
      o.id !== id
        ? o
        : stageId
          ? { ...o, stages: o.stages.map((s) => (s.id === stageId ? update(s) : s)) }
          : update(o),
    ),
  }
}

export function detachObjectiveTarget(project: Project, kind: WorldKind | "choice", id: string) {
  if (!project.objectives?.length || kind === "entry" || kind === "variable") return project
  const deleted = new Set<string>()
  if (kind === "scene")
    for (const scene of project.scenes) {
      for (const c of scene.choices) if (scene.id === id || c.target === id) deleted.add(c.id)
    }
  let changed = false
  const objectives = project.objectives.map((o) => {
    if (kind === "scene" || kind === "choice") {
      const stages = o.stages.map((s) => {
        const trigger = s.trigger
        const remove =
          trigger &&
          ((trigger.kind === kind && trigger.target === id) ||
            (kind === "scene" && trigger.kind === "choice" && deleted.has(trigger.target)))
        if (!remove) return s
        changed = true
        return { ...s, trigger: undefined }
      })
      return stages.some((s, i) => s !== o.stages[i]) ? { ...o, stages } : o
    }
    const key = kind === "character" ? "characterId" : kind === "location" ? "locationId" : "storylineId"
    if (o[key] !== id) return o
    changed = true
    return { ...o, [key]: undefined }
  })
  return changed ? { ...project, objectives } : project
}
type Node = { scene: Scene; number: string; reachable: boolean }
type Decision = Node & { choice: Choice }
export function objectiveIndex(project: Project) {
  const scenes = new Map<string, Node>(),
    choices = new Map<string, Decision>()
  const queue = [sceneStart(project)]
  const source = new Map(project.scenes.map((s) => [s.id, s]))
  const found = new Set(queue)
  for (let i = 0; i < queue.length; i++) {
    for (const c of source.get(queue[i])?.choices ?? []) {
      if (!found.has(c.target)) {
        queue.push(c.target)
        found.add(c.target)
      }
    }
  }
  project.scenes.forEach((s, i) => {
    const node = { scene: s, number: sceneLabel(s, i), reachable: found.has(s.id) }
    scenes.set(s.id, node)
    for (const choice of s.choices) choices.set(choice.id, { ...node, choice })
  })
  return {
    scenes,
    choices,
    characters: new Map(project.characters.map((c) => [c.id, c.name])),
    locations: new Map(project.locations?.map((l) => [l.id, l.name])),
    stories: new Map(project.storylines?.map((s) => [s.id, s.title])),
  }
}
export type ObjectiveIndex = ReturnType<typeof objectiveIndex>
export function triggerInfo(index: ObjectiveIndex, trigger?: ObjectiveTrigger) {
  const decision = trigger?.kind === "choice" ? index.choices.get(trigger.target) : undefined
  const node = trigger?.kind === "scene" ? index.scenes.get(trigger.target) : decision
  const target = decision && index.scenes.get(decision.choice.target)
  return { node, choice: decision?.choice, destination: target }
}
export function describes(index: ObjectiveIndex, o: Objective, link: ObjectiveLink) {
  if (link.kind === "scene")
    return o.stages.some((s) => triggerInfo(index, s.trigger).node?.scene.id === link.id)
  return (
    o[link.kind === "character" ? "characterId" : link.kind === "location" ? "locationId" : "storylineId"] ===
    link.id
  )
}
export function objectiveName(index: ObjectiveIndex, link: ObjectiveLink) {
  switch (link.kind) {
    case "scene":
      return index.scenes.get(link.id)?.scene.title
    case "character":
      return index.characters.get(link.id)
    case "location":
      return index.locations.get(link.id)
    case "storyline":
      return index.stories.get(link.id)
  }
}

export function stageIssues(index: ObjectiveIndex, o: Objective) {
  const result = new Map<string, Key[]>()
  const terminal = new Set<string>()
  for (const s of o.stages) {
    const issues: Key[] = []
    if (!s.trigger) issues.push("objDetached")
    else if (!triggerInfo(index, s.trigger).node?.reachable) issues.push("objUnreachable")
    if (o.published && !/[^\p{White_Space}\p{Cc}]/u.test(s.text)) issues.push("objNoText")
    if (
      s.requires.length &&
      (s.mode === "all"
        ? s.requires.some((id) => terminal.has(id))
        : s.requires.every((id) => terminal.has(id)))
    )
      issues.push("objPremature")
    if (issues.length) result.set(s.id, issues)
    if (s.outcome !== "active") terminal.add(s.id)
  }
  return result
}
export function stagePosition(o: Objective, at: number, direction: -1 | 1) {
  const stage = o.stages[at]
  const other = o.stages[at + direction]
  if (!stage || !other) return false
  return direction === -1 ? !stage.requires.includes(other.id) : !other.requires.includes(stage.id)
}
export function moveStage(o: Objective, at: number, direction: -1 | 1): Objective {
  if (!stagePosition(o, at, direction)) return o
  const stages = o.stages.slice()
  const [stage] = stages.splice(at, 1)
  stages.splice(at + direction, 0, stage)
  return { ...o, stages }
}
// Copies keep editorial context but start private. Re-key the whole dependency graph.
export function copyObjective(o: Objective, copyLabel: string): Objective {
  const ids = new Map(o.stages.map((s) => [s.id, uid()]))
  const title = Array.from(o.title).slice(0, 200).join("") + " · " + copyLabel
  return {
    ...o,
    id: uid(),
    title,
    published: false,
    translations: resetObjectiveTranslations(o.translations),
    stages: o.stages.map((s) => ({
      ...s,
      id: ids.get(s.id)!,
      requires: s.requires.map((id) => ids.get(id)!),
    })),
  }
}

export function objectiveMatches(index: ObjectiveIndex, o: Objective, term: string) {
  const q = term.trim().toLocaleLowerCase()
  const matches = (...values: (string | undefined)[]) =>
    values.some((v) => v?.toLocaleLowerCase().includes(q))
  const translated = (lang: Languages) => Object.values(lang ?? {}).some((v) => matches(v.text))
  return (
    !q ||
    matches(
      o.id,
      o.title,
      o.notes,
      index.characters.get(o.characterId ?? ""),
      index.stories.get(o.storylineId ?? ""),
      index.locations.get(o.locationId ?? ""),
    ) ||
    translated(o.translations) ||
    o.stages.some((s) => {
      const { node, choice, destination } = triggerInfo(index, s.trigger)
      return (
        matches(
          s.id,
          s.title,
          s.text,
          s.notes,
          s.trigger?.target,
          node?.scene.title,
          choice?.label,
          destination?.scene.title,
        ) || translated(s.translations)
      )
    })
  )
}

export function objectiveCsv(project: Project, t: Translate) {
  const index = objectiveIndex(project)
  const lines = [
    [
      t("objOne") + " ID",
      t("objTitle"),
      t("objPublic"),
      t("character"),
      t("location"),
      t("arcOne"),
      t("objStage") + " ID",
      t("objStageTitle"),
      t("objOutcome"),
      t("objTrigger"),
      t("objTrigger") + " ID",
      t("scene"),
      t("objOnChoice"),
      t("objPrereqs"),
      t("objLog"),
      t("objNote"),
    ],
  ]
  for (const o of project.objectives ?? []) {
    const shared = [
      o.id,
      o.title,
      o.published ? t("objPublic") : t("objPrivate"),
      index.characters.get(o.characterId ?? "") ?? "",
      index.locations.get(o.locationId ?? "") ?? "",
      index.stories.get(o.storylineId ?? "") ?? "",
    ]
    lines.push([...shared, "", "", "", "", "", "", "", "", "", o.notes])
    for (const s of o.stages) {
      const { node, choice } = triggerInfo(index, s.trigger)
      lines.push([
        ...shared,
        s.id,
        s.title,
        t(outcomeKeys[s.outcome]),
        t(!s.trigger ? "objDraft" : choice ? "objOnChoice" : "objOnScene"),
        s.trigger?.target ?? "",
        node?.scene.title ?? "",
        choice?.label ?? "",
        s.requires.length ? s.mode + " " + s.requires.join(" ") : "",
        s.text,
        s.notes,
      ])
    }
  }
  return "\ufeff" + lines.map((row) => row.map(castCell).join(",")).join("\r\n") + "\r\n"
}
export function objectiveHistory(a: Project, b: Project, t: Translate) {
  const result: { key: Key; name: string }[] = []
  const old = new Map(a.objectives?.map((o) => [o.id, o]))
  for (const row of b.objectives ?? []) {
    const prev = old.get(row.id)
    old.delete(row.id)
    const meta = ({ stages, ...rest }: Objective) => JSON.stringify(rest)
    if (!prev || meta(prev) !== meta(row))
      result.push({
        key: prev ? "edited" : "added",
        name: [t("objOne"), row.title, t(row.published ? "objPublic" : "objPrivate")].join(" · "),
      })
    const missing = new Map(prev?.stages.map((s, i) => [s.id, { s, i }]))
    row.stages.forEach((s, i) => {
      const earlier = missing.get(s.id)
      missing.delete(s.id)
      if (!earlier || earlier.i !== i || JSON.stringify(earlier.s) !== JSON.stringify(s))
        result.push({
          key: earlier ? "edited" : "added",
          name: [row.title, i + 1, s.title, t(outcomeKeys[s.outcome])].join(" · "),
        })
    })
    for (const { s } of missing.values())
      result.push({ key: "removed", name: [row.title, s.title].join(" · ") })
  }
  for (const o of old.values()) result.push({ key: "removed", name: [t("objOne"), o.title].join(" · ") })
  return result
}
