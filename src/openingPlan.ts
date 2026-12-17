import type { Project } from "./model"
import type { Template, TemplateNode } from "./projectTemplates"

export type DraftProfile = {
  id: string
  kind: "character" | "location"
  name: string
  description: string
  role: string
  color: string
  links: ReadonlySet<string>
}
export type DraftScene = { key: string; index: number; title: string; groups: readonly string[] }

// A new outline may have repeated scene names. A starter can also grow an
// episode, insert a route before the ending or move the exit of a dialogue hub.
export function draftScenes(template: Template, scope: string, opening: string): DraftScene[] {
  const scenes: DraftScene[] = []
  function walk(nodes: TemplateNode[], groups: string[], path: number[]) {
    const occurrences = new Map<string, number>()
    nodes.forEach((node, i) => {
      if (node.type === "group") {
        walk(node.children, [...groups, node.title], [...path, i])
        return
      }
      const index = scenes.length
      const nth = occurrences.get(node.title) ?? 0
      occurrences.set(node.title, nth + 1)
      const key = scope.startsWith("starter:")
        ? JSON.stringify([scope, path, node.title, nth])
        : JSON.stringify([scope, index])
      scenes.push({
        key,
        index,
        title: index === 0 && opening.trim() ? opening.trim() : node.title,
        groups,
      })
    })
  }
  walk(template.outline, [], [])
  return scenes
}

export function assignScenes(
  profiles: DraftProfile[],
  selected: DraftProfile,
  rows: DraftScene[],
  add: boolean,
) {
  const keys = rows.map((row) => row.key)
  return profiles.map((profile) => {
    const active = profile.id === selected.id
    const replace = add && selected.kind === "location" && profile.kind === "location"
    if (!active && !replace) return profile
    const links = new Set(profile.links)
    for (const key of keys) {
      if (active && add) links.add(key)
      else links.delete(key)
    }
    return { ...profile, links }
  })
}

// Saving a copy switches to a new, versioned template. Mirror this outline's
// links in the local draft only. Template exports never receive the profiles.
export function copyDraftLinks(profiles: DraftProfile[], from: DraftScene[], to: DraftScene[]) {
  return profiles.map((profile) => {
    const links = new Set(profile.links)
    for (const { index, key } of from) {
      if (links.has(key)) links.add(to[index].key)
    }
    return { ...profile, links }
  })
}

export function sceneCredits(profiles: DraftProfile[], scenes: DraftScene[]) {
  const credits = new Map(scenes.map(({ key }) => [key, [] as DraftProfile[]]))
  const counts = new Map<string, number>()
  for (const profile of profiles) {
    let count = 0
    for (const key of profile.links) {
      const list = credits.get(key)
      if (list) {
        list.push(profile)
        count++
      }
    }
    counts.set(profile.id, count)
  }
  return { credits, counts }
}

export function populateDraft(project: Project, profiles: DraftProfile[], scenes: DraftScene[]): Project {
  if (!profiles.length) return project
  if (scenes.length !== project.scenes.length) throw { code: "invalid" }
  const { credits } = sceneCredits(profiles, scenes)
  const locations = profiles
    .filter((p) => p.kind === "location")
    .map(({ id, name, description }) => ({
      id,
      name,
      description,
    }))
  return {
    ...project,
    characters: profiles
      .filter((p) => p.kind === "character")
      .map(({ id, name, color, description, role }) => ({
        id,
        name,
        color,
        description,
        ...(role && { profile: { role } }),
      })),
    ...(locations.length && { locations }),
    scenes: project.scenes.map((scene, index) => {
      const list = credits.get(scenes[index].key)!
      const castIds = list.filter((p) => p.kind === "character").map((p) => p.id)
      const location = list.find((p) => p.kind === "location")
      return {
        ...scene,
        ...(castIds.length && { castIds }),
        ...(location && { locationId: location.id }),
      }
    }),
  }
}
