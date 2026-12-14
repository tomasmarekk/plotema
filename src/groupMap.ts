import type { Choice, OutlineItem, Project, Scene } from "./model.ts"
import { graphSlice } from "./layout.ts"
import { groupIndex, identify, outlineTree } from "./outline.ts"

export type GroupNode = {
  item: OutlineItem
  count: number
  start: number
  links: Map<string, { source: Scene; target: Scene; choice: Choice }[]>
}

// Project one outline level onto the existing scene layout engine. Each
// visible node owns a contiguous range in the original manuscript.
export function groupMap(project: Project, scope: string) {
  const tree = outlineTree(project)
  const groups = new Map(groupIndex(tree).map((entry) => [entry.group.id, entry]))
  const current = groups.get(scope)
  const slice = graphSlice(project, current)
  const nodes = new Map<string, GroupNode>()
  const owner = new Map<string, string>()
  const projected = new Map<string, Scene>()

  for (const item of current?.group.children ?? tree) {
    const id = identify(item)
    if (item.type === "group") {
      const { start, count } = groups.get(item.id)!
      nodes.set(id, { item, start, count, links: new Map() })
      for (let i = start; i < start + count; i++) owner.set(project.scenes[i].id, id)
      projected.set(id, {
        id,
        title: item.title,
        synopsis: item.summary,
        status: "draft",
        heading: "",
        notes: "",
        blocks: [],
        choices: [],
      })
    } else {
      const { scene, index } = slice.lookup.get(item.id)!
      nodes.set(id, { item, start: index, count: 1, links: new Map() })
      owner.set(item.id, id)
      projected.set(id, { ...scene, id, blocks: [], choices: [] })
    }
  }

  // Keep the first occurrence of each destination in choice order. The
  // stable port belongs to the pair of nodes, independent of any one route.
  for (const source of slice.scenes) {
    const from = owner.get(source.id)!
    const node = nodes.get(from)!
    for (const choice of source.choices) {
      const to = owner.get(choice.target)
      if (!to || (from === to && node.item.type === "group")) continue
      const id = "link/" + from + "/" + to
      const route = { source, target: slice.lookup.get(choice.target)!.scene, choice }
      const routes = node.links.get(id)
      if (routes) routes.push(route)
      else {
        node.links.set(id, [route])
        projected.get(from)!.choices.push({
          id,
          target: to,
          label: projected.get(to)!.title,
          condition: "",
          effect: "",
        })
      }
    }
  }

  return {
    nodes,
    scenes: [...projected.values()],
    owner,
    entry: owner.get(slice.entry),
    start: owner.get(slice.start),
  }
}
