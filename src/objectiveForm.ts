import type { Key } from "./i18n"
import { uid, type Objective, type ObjectiveStage, type ObjectiveTrigger, type Project } from "./model.ts"
import { resetObjectiveTranslations, triggerInfo, type ObjectiveIndex } from "./objectiveModel.ts"
import { validTitle } from "./outline.ts"

export type ObjectiveEdit =
  | { kind: "objective"; id?: string; characterId?: string; locationId?: string; storylineId?: string }
  | { kind: "stage"; objectiveId: string; id?: string; trigger?: ObjectiveTrigger }

export type ObjectiveDraft =
  | { kind: "objective"; projectId: string; original?: Objective; value: Objective }
  | { kind: "stage"; projectId: string; parent: Objective; original?: ObjectiveStage; value: ObjectiveStage }
type Change = { project: Project; objective?: Objective; stage?: ObjectiveStage }
const encoder = new TextEncoder()

export function objectiveDraft(project: Project, edit: ObjectiveEdit): ObjectiveDraft | undefined {
  const parent = project.objectives?.find(
    (o) => o.id === (edit.kind === "stage" ? edit.objectiveId : edit.id),
  )
  if (edit.kind === "objective") {
    if (edit.id !== undefined && !parent) return
    return {
      kind: edit.kind,
      projectId: project.id,
      original: parent,
      value: parent ?? {
        id: uid(),
        title: "",
        notes: "",
        published: false,
        stages: [],
        characterId: edit.characterId,
        locationId: edit.locationId,
        storylineId: edit.storylineId,
      },
    }
  }
  if (!parent) return
  const original = parent.stages.find((s) => s.id === edit.id)
  if (edit.id !== undefined && !original) return
  return {
    kind: edit.kind,
    projectId: project.id,
    parent,
    original,
    value: original ?? {
      id: uid(),
      title: "",
      text: "",
      notes: "",
      outcome: "active",
      mode: "all",
      requires: [],
      trigger: edit.trigger,
    },
  }
}

export function earlierStages(parent: Objective, id: string) {
  const at = parent.stages.findIndex((s) => s.id === id)
  return at < 0 ? parent.stages : parent.stages.slice(0, at)
}

export function dependentStages(draft: ObjectiveDraft) {
  if (draft.kind !== "stage" || !draft.original) return []
  const { id } = draft.original
  return draft.parent.stages.filter((s) => s.requires.includes(id))
}

export function staleObjective(project: Project, draft: ObjectiveDraft) {
  const source = draft.kind === "stage" ? draft.parent : draft.original
  return (
    draft.projectId !== project.id ||
    (!!source && !project.objectives?.includes(source)) ||
    (!!draft.original && draft.original.id !== draft.value.id)
  )
}

export function objectiveProblem(
  project: Project,
  draft: ObjectiveDraft,
  index: ObjectiveIndex,
): Key | undefined {
  const value = draft.value
  if (staleObjective(project, draft)) return "staleEdit"
  if (!draft.original) {
    const rows = project.objectives ?? []
    if (
      draft.kind === "objective"
        ? rows.length >= 1000
        : rows.reduce((n, o) => n + o.stages.length, 0) >= 10000
    )
      return "objLimitReached"
    if (rows.some((o) => o.id === value.id || o.stages.some((s) => s.id === value.id))) return "staleEdit"
  }
  if (!validTitle(value.title)) return "eventNameHint"
  if (draft.kind === "objective") {
    const { characterId, locationId, storylineId } = draft.value
    if (
      (characterId && !index.characters.has(characterId)) ||
      (locationId && !index.locations.has(locationId)) ||
      (storylineId && !index.stories.has(storylineId))
    )
      return "staleEdit"
    return
  }
  const { trigger, requires, text } = draft.value
  if (encoder.encode(text).length > 65536) return "objLogLimit"
  if (trigger && !triggerInfo(index, trigger).node) return "objDetached"
  if (requires.length > 64) return "objPrereqHint"
  if (requires.length) {
    const pending = new Set(requires)
    if (pending.size !== requires.length) return "objOrder"
    for (const stage of draft.parent.stages) {
      if (stage.id === value.id) break
      pending.delete(stage.id)
      if (!pending.size) return
    }
    return "objOrder"
  }
}

function replace(project: Project, objective: Objective, stage?: ObjectiveStage): Change {
  const rows = project.objectives ?? []
  const next = rows.some((o) => o.id === objective.id)
    ? rows.map((o) => (o.id === objective.id ? objective : o))
    : [...rows, objective]
  return { project: { ...project, objectives: next }, objective, stage }
}

// Only the objective title and journal entries are localization sources.
export function saveObjective(
  project: Project,
  draft: ObjectiveDraft,
  index: ObjectiveIndex,
): Change | undefined {
  if (objectiveProblem(project, draft, index)) return
  const title = draft.value.title.trim()
  if (draft.kind === "objective") {
    const objective = { ...draft.value, title }
    if (draft.original?.title !== title && objective.translations)
      objective.translations = resetObjectiveTranslations(objective.translations)
    return replace(project, objective)
  }
  const { parent, original, value } = draft
  const stage = { ...value, title }
  if (original?.text !== stage.text && stage.translations)
    stage.translations = resetObjectiveTranslations(stage.translations)
  const stages = original ? parent.stages.map((s) => (s === original ? stage : s)) : [...parent.stages, stage]
  return replace(project, { ...parent, stages }, stage)
}

export function deleteObjective(project: Project, draft: ObjectiveDraft, unlink = false): Change | undefined {
  if (!draft.original || staleObjective(project, draft)) return
  if (draft.kind === "objective")
    return { project: { ...project, objectives: project.objectives?.filter((o) => o !== draft.original) } }
  const { parent, original } = draft
  const dependent = dependentStages(draft)
  if (dependent.length && !unlink) return
  const stages = parent.stages
    .filter((s) => s !== original)
    .map((s) =>
      s.requires.includes(original.id)
        ? { ...s, requires: s.requires.filter((id) => id !== original.id) }
        : s,
    )
  return replace(project, { ...parent, stages })
}
