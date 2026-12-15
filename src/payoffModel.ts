import type { Beat, Project, Storyline } from "./model"

export type Payoff = NonNullable<Beat["payoff"]>
export const setupLimit = 16
export const payoffLimit = 1000

export function dependentPayoffs(story: Storyline, setupId: string): Beat[] {
  return story.beats.filter((beat) => beat.payoff?.setups.includes(setupId))
}

// Adding any transitive dependent as a setup would close a cycle, even in "any" mode.
export function circularSetups(story: Storyline, beatId: string): Set<string> {
  const dependents = new Map<string, string[]>()
  for (const beat of story.beats) {
    for (const setup of beat.payoff?.setups ?? []) {
      const list = dependents.get(setup) ?? []
      list.push(beat.id)
      dependents.set(setup, list)
    }
  }
  const blocked = new Set([beatId])
  for (const id of blocked) {
    for (const next of dependents.get(id) ?? []) blocked.add(next)
  }
  return blocked
}

export function payoffCount(project: Project) {
  let count = 0
  for (const story of project.storylines ?? []) {
    for (const beat of story.beats) if (beat.payoff) count++
  }
  return count
}

function withoutPayoff(beat: Beat): Beat {
  const copy = { ...beat }
  delete copy.payoff
  return copy
}

export function setPayoff(
  project: Project,
  story: Storyline,
  beatId: string,
  payoff?: Payoff,
): Storyline | undefined {
  const beat = story.beats.find((candidate) => candidate.id === beatId)
  if (!beat) return
  let replacement: Beat
  if (payoff) {
    if (!beat.payoff && payoffCount(project) >= payoffLimit) return
    const selected = new Set(payoff.setups)
    if (!selected.size || selected.size > setupLimit || selected.size !== payoff.setups.length) return
    const blocked = circularSetups(story, beatId)
    const setups = story.beats.filter((b) => selected.has(b.id) && !blocked.has(b.id)).map((b) => b.id)
    if (setups.length !== selected.size) return
    replacement = { ...beat, payoff: { ...payoff, setups } }
  } else {
    replacement = withoutPayoff(beat)
  }
  return { ...story, beats: story.beats.map((b) => (b === beat ? replacement : b)) }
}

// Only prune after editing the entire storyline. Reordering temporarily takes a beat out.
export function prunePayoffs(story: Storyline): Storyline {
  const ids = new Set(story.beats.map((b) => b.id))
  const beats = story.beats.map((beat) => {
    if (!beat.payoff || beat.payoff.setups.every((id) => ids.has(id))) return beat
    const setups = beat.payoff.setups.filter((id) => ids.has(id))
    return setups.length ? { ...beat, payoff: { ...beat.payoff, setups } } : withoutPayoff(beat)
  })
  return { ...story, beats }
}
