import type { Beat, Project, Storyline } from "./model"

export type Payoff = NonNullable<Beat["payoff"]>
export const setupLimit = 16
export const payoffLimit = 1000

export function dependentPayoffs(story: Storyline, setupIds: ReadonlySet<string>): Beat[] {
  return story.beats.filter((beat) => beat.payoff?.setups.some((id) => setupIds.has(id)))
}

export function setupStories(project: Project, story: Storyline) {
  return [story, ...(project.storylines ?? []).filter((s) => s.id !== story.id)]
}

export function setupLinks(stories: Storyline[], selected: ReadonlySet<string>) {
  const setups: string[] = []
  const external: [string, string][] = []
  for (const story of stories) {
    for (const beat of story.beats) {
      if (!selected.has(beat.id)) continue
      setups.push(beat.id)
      if (story !== stories[0]) external.push([beat.id, story.id])
    }
  }
  return external.length ? { setups, origins: Object.fromEntries(external) } : { setups }
}

// Adding any transitive dependent as a setup would close a cycle, even in "any" mode.
export function circularSetups(stories: Storyline[], beatId: string): Set<string> {
  const dependents = new Map<string, string[]>()
  for (const story of stories)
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
    const stories = setupStories(project, story)
    const blocked = circularSetups(stories, beatId)
    if (payoff.setups.some((id) => blocked.has(id))) return
    const links = setupLinks(stories, selected)
    const origins = Object.entries(payoff.origins ?? {})
    if (
      links.setups.length !== selected.size ||
      origins.length !== Object.keys(links.origins ?? {}).length ||
      origins.some(
        ([id, owner]) => !links.origins || !Object.hasOwn(links.origins, id) || links.origins[id] !== owner,
      )
    )
      return
    replacement = { ...beat, payoff: { mode: payoff.mode, required: payoff.required, ...links } }
  } else {
    replacement = withoutPayoff(beat)
  }
  return { ...story, beats: story.beats.map((b) => (b === beat ? replacement : b)) }
}

// Reordering temporarily removes a beat. Prune only after the whole edit.
export function prunePayoffs(stories: Storyline[], removed: Set<string>) {
  if (!removed.size) return stories
  return stories.map((story) => {
    if (!dependentPayoffs(story, removed).length) return story
    const beats = story.beats.map((beat) => {
      const rule = beat.payoff
      if (!rule?.setups.some((id) => removed.has(id))) return beat
      const setups = rule.setups.filter((id) => !removed.has(id))
      if (!setups.length) return withoutPayoff(beat)
      const origins = Object.entries(rule.origins ?? {}).filter(([id]) => !removed.has(id))
      const payoff: Payoff = { setups, mode: rule.mode, required: rule.required }
      if (origins.length) payoff.origins = Object.fromEntries(origins)
      return { ...beat, payoff }
    })
    return { ...story, beats }
  })
}
