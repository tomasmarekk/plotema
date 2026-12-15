import { sceneLabel, type Choice, type Scene } from "./model.ts"
import type { Translate } from "./i18n"
import { fold } from "./navigation.ts"

export type ChoicePlace = { scene: Scene; choice: Choice }
export const priorLimit = 32

export function samePrior(a: Choice["prior"], b: Choice["prior"]) {
  if (!a || !b) return a === b
  return (
    a.mode === b.mode &&
    a.tests.length === b.tests.length &&
    a.tests.every(({ choice, taken }, i) => choice === b.tests[i].choice && taken === b.tests[i].taken)
  )
}

export function priorLabel(
  prior: NonNullable<Choice["prior"]>,
  names: ReadonlyMap<string, string>,
  t: Translate,
) {
  return [
    t(prior.mode === "all" ? "hcAll" : "hcAny"),
    ...prior.tests.map(
      ({ choice, taken }) => t(taken ? "hcTaken" : "hcUntaken") + " · " + (names.get(choice) ?? choice),
    ),
  ].join("\n")
}

export function historyIndex(scenes: Scene[], sourceId: string) {
  const names = new Map<string, string>()
  const byId = new Map<string, ChoicePlace>()
  const add = (scene: Scene) => {
    for (const choice of scene.choices) byId.set(choice.id, { scene, choice })
  }
  // Prefer topics in this conversation, then keep the project's script order.
  scenes.forEach((s, i) => {
    names.set(s.id, sceneLabel(s, i) + " · " + s.title)
    if (s.id === sourceId) add(s)
  })
  for (const s of scenes) if (s.id !== sourceId) add(s)
  return { names, byId }
}

export type HistoryIndex = ReturnType<typeof historyIndex>

export function validPrior(draft: Choice, index: HistoryIndex) {
  if (!draft.prior) return true
  const { mode, tests } = draft.prior
  if (mode !== "all" && mode !== "any") return false
  if (!tests.length || tests.length > priorLimit) return false
  const seen = new Set([draft.id])
  for (const { choice, taken } of tests) {
    if (typeof taken !== "boolean" || seen.has(choice) || !index.byId.has(choice)) return false
    seen.add(choice)
  }
  return true
}

// Normalize repeated scene titles only once, even on a very large hub.
// A copied stable ID should win over any incidental label matches.
export function previousChoices(index: HistoryIndex, exclude: Set<string>, query: string, fallback: string) {
  const terms = fold(query).split(/\s+/).filter(Boolean)
  const sceneText = new Map<string, string>()
  function scene(id: string) {
    let text = sceneText.get(id)
    if (text === undefined) {
      text = fold(id + " " + (index.names.get(id) ?? ""))
      sceneText.set(id, text)
    }
    return text
  }
  const exact = index.byId.get(query.trim())
  const rows: ChoicePlace[] = []
  if (exact && !exclude.has(exact.choice.id)) rows.push(exact)
  for (const item of index.byId.values()) {
    const { choice } = item
    if (item === exact || exclude.has(choice.id)) continue
    if (terms.length) {
      const label = fold(choice.id + " " + (choice.label || fallback))
      if (
        !terms.every(
          (word) =>
            label.includes(word) ||
            scene(item.scene.id).includes(word) ||
            scene(choice.target).includes(word),
        )
      )
        continue
    }
    rows.push(item)
  }
  return rows
}
