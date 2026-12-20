import { call } from "./api"
import type { Asset, Character } from "./model"
import type { Roster } from "./ScriptRoster"
import type { CastData } from "./castSheetModel"

type Page = Pick<CastData, "id" | "revision" | "storylines"> & {
  total: number
  offset: number
  rows: Character[]
  assets?: Asset[]
}

export async function readCast(
  { id, revision, total }: Pick<Roster, "id" | "revision" | "total">,
  signal: AbortSignal,
  update?: (loaded: number) => void,
) {
  const characters: Character[] = []
  let first: Page | undefined
  do {
    const offset = characters.length
    const part = await call<Page>("scriptCastTable", { id, revision, offset }, signal)
    signal.throwIfAborted()
    if (
      part.id !== id ||
      part.revision !== revision ||
      part.offset !== offset ||
      part.total !== total ||
      !part.rows.length ||
      part.rows.length + offset > total
    )
      throw { code: "invalid" }
    first ??= part
    characters.push(...part.rows)
    update?.(characters.length)
  } while (characters.length < total)
  return { characters, storylines: first.storylines, assets: new Map(first.assets?.map((a) => [a.id, a])) }
}
