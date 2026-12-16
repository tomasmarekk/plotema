import type { RunResult, StoryTest, TestIndex, TestPlay } from "./storyTests"

export type Proposal = {
  testId: string
  links: { at: number; link: string }[] | null
  result: RunResult
  stamp: string | null
}
export type Visit = { scene: string; via?: string; inserted: boolean; at: number }

// 'at' refers to a visit on the original path. A loop can require the same
// continuation more than once, and one visit can gain several continuations.
export function extendVisits(test: StoryTest, proposal: Proposal, index: TestIndex) {
  const links = proposal.links ?? []
  const visits: Visit[] = []
  const path: string[] = []
  let valid = true
  let i = 0
  test.scenes.forEach((scene, at) => {
    visits.push({ scene, at, inserted: false, via: test.route.path[at - 1] })
    while (links[i]?.at === at) {
      const via = links[i++].link
      const next = index.choices.get(via)
      if (!next || next.scene.id !== visits.at(-1)?.scene) {
        valid = false
        return
      }
      visits.push({ scene: next.choice.target, via, inserted: true, at })
      path.push(via)
    }
    if (at < test.route.path.length) path.push(test.route.path[at])
  })
  const play: TestPlay | undefined =
    valid && proposal.stamp && i === links.length && path.length === proposal.result.steps
      ? { name: test.name, route: { ...test.route, path } }
      : undefined
  return { visits, play }
}
