import type { TitlePage } from "./model.ts"
import { numberChange, type ProductionRow, type SetupBook, type SetupScene } from "./screenplaySetup.ts"

export type SetupPage = Pick<SetupBook, "id" | "revision" | "titlePage" | "hasContact"> & {
  offset: number
  total: number
  title?: string
  rows: SetupScene[]
}

export async function collectSetup(
  id: string,
  revision: number,
  proof: boolean,
  read: (offset: number) => Promise<SetupPage>,
  progress: (count: number, total: number) => void,
): Promise<SetupBook> {
  const scenes: SetupScene[] = []
  const ids = new Set<string>()
  let first: SetupPage | undefined
  do {
    const page = await read(scenes.length)
    first ??= page
    if (
      page.id !== id ||
      page.revision !== revision ||
      page.offset !== scenes.length ||
      page.total !== first.total ||
      !Number.isInteger(page.total) ||
      page.total > 20_000 ||
      !page.rows.length ||
      page.rows.length > 256 ||
      scenes.length + page.rows.length > page.total
    )
      throw { code: "conflict" }
    if (typeof first.title !== "string" || (proof && page.titlePage !== undefined)) throw { code: "invalid" }
    for (const scene of page.rows) {
      if (!scene.id || ids.has(scene.id)) throw { code: "invalid" }
      ids.add(scene.id)
      scenes.push(scene)
    }
    progress(scenes.length, page.total)
  } while (scenes.length < first.total)
  return {
    id,
    revision,
    title: first.title,
    scenes,
    ...(proof ? { hasContact: first.hasContact } : { titlePage: first.titlePage }),
  }
}

export type SetupWrite = { rows: ProductionRow[]; titlePage?: TitlePage }

// Keep both recovery copies and writes limited to the user's actual edits.
// An empty title page explicitly clears the previous credits.
export function setupPatch(base: SetupBook, rows: ProductionRow[], title?: TitlePage): SetupWrite {
  return {
    rows: rows.filter((row, i) => numberChange(base.scenes[i], row)),
    ...(title === undefined ? {} : { titlePage: title }),
  }
}
