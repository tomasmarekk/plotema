import { fold } from "./navigation.ts"
import type { Project } from "./model.ts"
import { routeTo, type RunResult, type StoryTest } from "./storyTests.ts"

export type Journey = Omit<RunResult, "testId"> & { visits: number[] }
export type Impact = StoryTest & { original: Journey; draft: Journey }
export type Comparison = { tests: Impact[]; draft: Project; path?: string[] }
export const groups = ["ixNew", "ixFixed", "ixFail", "ixPass"] as const
export type Group = (typeof groups)[number] | "navAll"
export function verdict(test: Impact) {
  if (test.original.passed) return test.draft.passed ? "ixPass" : "ixNew"
  return test.draft.passed ? "ixFixed" : "ixFail"
}

export function impactList(tests: Impact[], query: string, filter: Group) {
  const text = fold(query.trim())
  const hits = text
    ? tests.filter((test) => fold([test.name, test.notes, test.testId].join(" ")).includes(text))
    : tests
  const rows = hits.filter((row) => filter === "navAll" || verdict(row) === filter)
  rows.sort((a, b) => groups.indexOf(verdict(a)) - groups.indexOf(verdict(b)))
  return {
    rows,
    counts: new Map<Group, number>([
      ["navAll", hits.length],
      ...groups.map((group) => [group, hits.filter((t) => verdict(t) === group).length] as const),
    ]),
  }
}

export function focusStep(test: Impact) {
  return test.draft.first?.at ?? test.original.first?.at ?? test.route.path.length
}

export function replayAt(test: Impact, side: "original" | "draft", step: number) {
  const journey = test[side]
  if (!Number.isInteger(step) || step < 0 || step >= journey.visits.length || journey.status === "invalid")
    return
  return routeTo(test, step)
}
