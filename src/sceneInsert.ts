import type { Choice, Project } from "./model.ts"
import type { Translate } from "./i18n"
import { sceneLabel } from "./model.ts"
import { fold } from "./navigation.ts"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel.ts"

type Crossing = { id: string; name: string; version: number; counts: Record<string, number> }
export type InsertPreview = { stamp: string; tests: Crossing[] }
export type ApplyInsert = (
  revision: number,
  data: {
    choiceId: string
    targetId: string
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
    }
  },
) => Promise<Project>

export function insertionPaths(project: Project, choice: Choice, t: Translate) {
  const vars = variableIndex(project.variables)
  let names: ReturnType<typeof choiceNames> | undefined
  const rows = project.scenes.flatMap((scene, index) =>
    scene.choices.flatMap((c, position) => {
      if (c.target !== choice.target) return []
      if (c.prior && !names) names = choiceNames(project, t)
      const rules = choiceLabels(c, vars, t, names)
      const label = c.label || t("continue")
      const locales = Object.entries(c.translations ?? {})
        .filter(([, v]) => v.status === "final")
        .map(([key]) => key)
      const origin = sceneLabel(scene, index) + " · " + scene.title
      return [
        {
          id: c.id,
          origin,
          option: position + 1,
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
