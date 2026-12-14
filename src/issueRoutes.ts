import type { Analysis } from "./model"

export type Finding = Analysis["issues"][number]
export type Reproduction = { issue: Finding; path: string[] }

// All branches share their prefix. Compute lengths once even if thousands
// of findings use the same path. A root witness is a valid zero-step replay.
export function routeLengths(routes: Analysis["routes"]) {
  const depths: number[] = []
  if (routes?.[0] !== null) return depths
  depths.push(0)
  for (let i = 1; i < routes.length; i++) {
    const step = routes[i]
    if (!step || !Number.isInteger(step.parent) || step.parent < 0 || step.parent >= i || !step.choice) break
    depths.push(depths[step.parent] + 1)
  }
  return depths
}

export function reproduce(analysis: Analysis, issue: Finding): Reproduction | undefined {
  const { routes } = analysis
  if (!routes || routes[0] !== null || issue.witness === undefined) return
  let cursor = issue.witness
  const path: string[] = []
  while (cursor !== 0) {
    const step = routes[cursor]
    if (
      !Number.isInteger(cursor) ||
      !step ||
      !Number.isInteger(step.parent) ||
      step.parent < 0 ||
      step.parent >= cursor ||
      !step.choice
    )
      return
    path.push(step.choice)
    cursor = step.parent
  }
  return { issue, path: path.reverse() }
}
