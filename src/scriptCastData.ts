import { call } from "./api"
import type { Asset, Character } from "./model"
import type { Roster } from "./ScriptRoster"
import type { CastData } from "./castSheetModel"
import type { CastIdentity } from "./castModel"

type Source = Pick<Roster, "id" | "revision" | "total">
type Page<T> = Pick<CastData, "id" | "revision" | "storylines"> & {
  total: number
  offset: number
  rows: T[]
  assets?: Asset[]
}

async function readRows<T>(
  { id, revision, total }: Omit<Source, "total"> & { total?: number },
  view: "breakdown" | "matching" | "profiles",
  signal: AbortSignal,
  update?: (loaded: number) => void,
) {
  const characters: T[] = []
  let first: Page<T> | undefined
  do {
    const offset = characters.length
    const part = await call<Page<T>>(
      "scriptCastTable",
      { id, revision, offset, ...(view !== "profiles" && { [view]: true }) },
      signal,
    )
    signal.throwIfAborted()
    total ??= part.total
    if (
      part.id !== id ||
      part.revision !== revision ||
      part.offset !== offset ||
      part.total !== total ||
      !Number.isSafeInteger(total) ||
      (!part.rows.length && total !== 0) ||
      part.rows.length + offset > total
    )
      throw { code: "invalid" }
    first ??= part
    characters.push(...part.rows)
    update?.(characters.length)
  } while (characters.length < total)
  return { characters, first }
}

export async function readIdentities(book: Source, signal: AbortSignal) {
  const { characters } = await readRows<CastIdentity>(book, "breakdown", signal)
  if (new Set(characters.map((row) => row.id)).size !== book.total) throw { code: "invalid" }
  return characters
}

export async function readCast(book: Source, signal: AbortSignal, update?: (loaded: number) => void) {
  const { characters, first } = await readRows<Character>(book, "profiles", signal, update)
  return { characters, storylines: first.storylines, assets: new Map(first.assets?.map((a) => [a.id, a])) }
}

export async function readInsertCast(book: Omit<Source, "total">, signal: AbortSignal) {
  const { characters, first } = await readRows<Character>(book, "matching", signal)
  return { characters, assets: first.assets ?? [] }
}
