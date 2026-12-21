import type { Project, Scene } from "./model.ts"
import type { Exchanges } from "./presenceModel.ts"

type Heading = Pick<
  Scene,
  | "id"
  | "title"
  | "heading"
  | "status"
  | "castIds"
  | "storylineIds"
  | "section"
  | "omitted"
  | "productionNumber"
>
export type CatalogPage = Pick<Project, "id" | "revision" | "outline" | "storylines"> & {
  total: number
  offset: number
  rows: (Heading & { exchanges: [string, string, number][] })[]
}

export async function collectPresence(
  id: string,
  revision: number,
  read: (offset: number) => Promise<CatalogPage>,
  progress: (n: number, total: number) => void,
) {
  const scenes: Scene[] = []
  const exchanges: Exchanges = new Map()
  let first: CatalogPage | undefined
  do {
    const page = await read(scenes.length)
    first ??= page
    if (
      page.id !== id ||
      page.revision !== revision ||
      page.offset !== scenes.length ||
      page.total !== first.total ||
      !Number.isInteger(page.total) ||
      page.total > 20000 ||
      !page.rows.length ||
      page.rows.length > 256 ||
      scenes.length + page.rows.length > page.total
    )
      throw { code: "conflict" }
    for (const { exchanges: pairs, ...heading } of page.rows) {
      if (!heading.id || exchanges.has(heading.id) || !Array.isArray(pairs)) throw { code: "invalid" }
      exchanges.set(heading.id, pairs)
      // The grid needs outline order and explicit cast only. Fetch the
      // selected scene separately and never save a projection as a project.
      scenes.push({ ...heading, synopsis: "", notes: "", blocks: [], choices: [] })
    }
    progress(scenes.length, page.total)
  } while (scenes.length < first.total)
  return { scenes, exchanges, outline: first.outline ?? undefined, storylines: first.storylines }
}

export type Listing = { characterId: string; listed: boolean; sceneIds: string[] }

// Both dialogs change one role. Reject any ambiguous multi-role patch
// instead of treating inferred speaking or listening as a cast credit.
export function presenceEdit(base: Project, next: Project) {
  if (
    base.id !== next.id ||
    base.revision !== next.revision ||
    base.scenes.length !== next.scenes.length ||
    base.characters.length !== next.characters.length
  )
    throw { code: "conflict" }
  if (base.characters !== next.characters) {
    const people = next.characters.filter((p, i) => base.characters[i] !== p)
    if (
      base.scenes !== next.scenes ||
      people.length !== 1 ||
      base.characters[next.characters.indexOf(people[0])].id !== people[0].id
    )
      throw { code: "invalid" }
    return { cells: [{ id: people[0].id, column: "actor" as const, value: people[0].profile?.actor ?? "" }] }
  }
  let patch: Listing | undefined
  for (const [i, scene] of next.scenes.entries()) {
    const before = base.scenes[i]
    if (before === scene) continue
    if (scene.id !== before.id) throw { code: "conflict" }
    const prev = new Set(before.castIds),
      after = new Set(scene.castIds)
    const changes = [...prev].filter((id) => !after.has(id)).concat([...after].filter((id) => !prev.has(id)))
    if (changes.length !== 1) throw { code: "invalid" }
    const [characterId] = changes,
      listed = after.has(characterId)
    patch ??= { characterId, listed, sceneIds: [] }
    if (patch.characterId !== characterId || patch.listed !== listed) throw { code: "invalid" }
    patch.sceneIds.push(scene.id)
  }
  if (!patch) throw { code: "invalid" }
  return patch
}
