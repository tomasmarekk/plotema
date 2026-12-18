import type { ReviewFilter } from "./reviewModel.ts"

// Only view state crosses a format switch. Both sides reload the discussion
// under the current account and do not cache messages in the navigation trail.
export type ReviewPlace = {
  visible: boolean
  selected?: number
  sceneId?: string
  filter: ReviewFilter
  offset: number
}

export type ThreadSearch = {
  query: string
  status: "open" | "resolved" | "high" | "all"
  scope: ReviewFilter["scope"]
  offset: number
}

export function threadSearchFor(place?: ReviewPlace): ThreadSearch {
  const filter = place?.filter
  return {
    query: [...(filter?.query ?? "")].slice(0, 160).join(""),
    status: !filter || filter.status === "noteOpen" ? "open" : filter.status === "noteResolved" ? "resolved" : "all",
    scope: filter?.scope ?? "all",
    offset: place?.offset ?? 0,
  }
}

export function reviewFilterFor(search: ThreadSearch): ReviewFilter {
  return {
    query: search.query,
    status: search.status === "all" ? "all" : search.status === "resolved" ? "noteResolved" : "noteOpen",
    scope: search.status === "high" ? "notePriority" : search.scope,
  }
}

export function overviewFor(search: ThreadSearch, sceneId: string, author: string, username?: string) {
  const scopes = {
    all: "all",
    notePriority: "priority",
    noteMoved: "moved",
    noteHere: { scene: sceneId },
    noteUnassigned: "unassigned",
    noteMine: { assigned: [author, username, username && "@" + username].filter((s) => s?.trim()) },
    sgSuggestions: "suggestions",
    wnTitle: "imported",
    removed: "removed",
    edited: "edited",
  }
  return { ...search, scope: scopes[search.scope] }
}
