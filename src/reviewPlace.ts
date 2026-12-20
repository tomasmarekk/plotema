import type { ReviewFilter } from "./reviewModel.ts"

// Both editors reload the discussion under the current account. The navigation
// trail carries only the view, never messages or unsent text.
export type ReviewPlace = {
  visible: boolean
  selected?: number
  sceneId?: string
  filter: ReviewFilter
  offset: number
}

// A live visit can resume the same writer's replies. A function keeps their
// text out of serialized navigation, project data and saved preferences.
type Attempt = { signature: string; requestId: string }
export type ReplyDrafts = (id: string, username?: string) => {
  author: string
  replies: Record<number, string>
  attempts: Map<number, Attempt>
} | undefined

export function keepReplies(
  id: string,
  username: string | undefined,
  author: string,
  replies: Record<number, string>,
  attempts: Map<number, Attempt>,
): ReplyDrafts | undefined {
  const active = Object.entries(replies).filter(([, body]) => body.trim())
  if (!active.length) return
  const retained = new Map<number, Attempt>()
  for (const [key] of active) {
    const attempt = attempts.get(Number(key))
    if (attempt) retained.set(Number(key), attempt)
  }
  const state = { author, replies: Object.fromEntries(active), attempts: retained }
  return (project, account) => project === id && account === username ? state : undefined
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
