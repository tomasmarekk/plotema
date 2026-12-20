import { call } from "./api"
import type { Choice, Variable } from "./model"
import type { MapRow } from "./ScriptMapScope"

export type RouteFocus = { offset: number; choiceId?: string; page?: MapPage }
export type MapPage = {
  revision: number
  sceneId: string
  offset: number
  pageSize: number
  total: number
  rows: MapRow[]
  edges: { source: string; choice: Choice }[]
  variables: Pick<Variable, "id" | "name" | "kind" | "options">[]
  prior: Record<string, { position: number; label: string }>
}
// Directory construction can outlive the card or the editor that requested it.
export async function requestMapPage(
  request: Omit<RouteFocus, "page"> & { id: string; revision: number; sceneId: string },
  signal: AbortSignal,
) {
  while (!signal.aborted) {
    const page = await call<MapPage | { pending: true }>("scriptMap", {
      ...request,
      offset: request.choiceId ? 0 : request.offset,
      background: true,
    })
    if (!("pending" in page)) return page
    await new Promise((resolve) => setTimeout(resolve, 140))
  }
}
