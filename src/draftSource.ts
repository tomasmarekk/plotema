import { call } from "./api"
import type { Block, Character, Choice, Project, Scene } from "./model"

// Keep projections out of the save/export APIs. Only the imported draft
// itself needs a complete Project. Review keys also cover unshown metadata.
export type ManuscriptScene = Pick<
  Scene, "id" | "title" | "heading" | "productionNumber" | "omitted" | "status"
> & {
  blocks: Pick<Block, "id" | "kind" | "text" | "speaker">[]
  choices: Pick<Choice, "id" | "label" | "target">[]
}
export type Manuscript = Pick<Project, "id" | "title" | "revision"> & {
  scenes: ManuscriptScene[]
  characters: Pick<Character, "id" | "name" | "profile">[]
}
type Page = Partial<Pick<Manuscript, "title" | "characters">> & {
  id: string
  revision: number
  sourceRevision: number
  paged: boolean
  scenes: ManuscriptScene[]
  offset: number
  count: number
}

export async function draftSource(
  id: string,
  sourceRevision?: number,
  signal?: AbortSignal,
  progress?: (done: number, count: number) => void,
) {
  const scenes: ManuscriptScene[] = []
  let first: Page | undefined
  for (;;) {
    signal?.throwIfAborted()
    const page: Page = await call("draftSource", {
      id, sourceRevision, revision: first?.revision, offset: scenes.length,
    }, signal)
    first ??= page
    if (
      page.id !== id || page.offset !== scenes.length || page.revision !== first.revision ||
      page.sourceRevision !== (sourceRevision ?? page.revision) || page.count !== first.count ||
      !page.scenes.length || scenes.length + page.scenes.length > page.count ||
      first.title === undefined || !first.characters
    ) throw { code: "conflict" }
    scenes.push(...page.scenes)
    progress?.(scenes.length, page.count)
    if (scenes.length === page.count) {
      return {
        id, revision: page.sourceRevision, title: first.title, characters: first.characters, scenes,
        projected: true, paged: first.paged,
      }
    }
  }
}
