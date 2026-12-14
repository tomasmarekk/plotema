import type { Key } from "./i18n"
import type { Paper, Layout, ProofPage } from "./pageProof"

export const editionColors = {
  white: "#FFFFFF",
  blue: "#D9EAFE",
  pink: "#FBDCE7",
  yellow: "#FFF4B8",
  green: "#D7F2DF",
  goldenrod: "#FFDD91",
  buff: "#F5E4C6",
  salmon: "#FFBEAB",
  cherry: "#FF9BA0",
  tan: "#E3C5A4",
} as const
export type EditionColor = keyof typeof editionColors
export function colorKey(color: EditionColor): Key {
  return ("ed" + color[0].toUpperCase() + color.slice(1)) as Key
}
export type EditionDraft = {
  base: number | null
  name: string
  color: EditionColor
  date: string
  paper: Paper
  includeTitle: boolean
  showNumbers: boolean
}
export type EditionSummary = EditionDraft & {
  seq: number
  revision: number
  author?: string
  createdAt: number
  changed: number
  pageCount: number
  renderer: number
}
export type PageChange = {
  number: number
  kind: "original" | "unchanged" | "inserted" | "revised" | "omitted"
  marks: number
  issued: number
}
export type IssuedPage = ProofPage & { label: string }
export type Edition = {
  summary: EditionSummary
  layout: Omit<Layout, "pages"> & { pages: IssuedPage[] }
  changes: PageChange[]
  scenes: { id: string; title: string; productionNumber?: string }[]
}
export type PageSelection = "all" | "changes" | "range"

// Range endpoints are production labels. The actual order comes from the
// frozen proof, including nested insertions between e.g. 3 and 3A.
export function labeledPages(pages: IssuedPage[], input: string) {
  if (!input.trim() || input.length > 8192) return []
  const byLabel = new Map(pages.map((page, index) => [page.label.toUpperCase(), index]))
  let last = -1
  const result: IssuedPage[] = []
  for (const item of input.split(",")) {
    const parts = item.split(/[-–—]/)
    if (parts.length > 2) return []
    const a = byLabel.get(parts[0].trim().toUpperCase()),
      b = byLabel.get((parts[1] ?? parts[0]).trim().toUpperCase())
    if (a === undefined || b === undefined || a <= last || b < a || parts.some((s) => !s.trim())) return []
    for (let i = a; i <= b; i++) result.push(pages[i])
    last = b
  }
  return result
}
export function selectEdition(edition: Edition, mode: PageSelection, input: string) {
  const pages = edition.layout.pages
  if (mode === "changes")
    return pages.filter((_, i) => edition.changes[i] && edition.changes[i].kind !== "unchanged")
  if (mode === "range") return labeledPages(pages, input)
  return pages
}
export function nextEditionRequest(
  project: { id: string; revision: number },
  latest: number,
  draft: EditionDraft,
) {
  return { ...draft, id: project.id, revision: project.revision, latest }
}
export function indexEdition(edition: Edition) {
  const { layout, changes, scenes } = edition
  return layout.pages.map((page, index) => {
    const sceneIds = new Set<number>()
    const headings: string[] = []
    for (const line of page.lines) {
      if (line.scene !== undefined) sceneIds.add(line.scene)
      if (line.kind === "heading") headings.push(line.text)
    }
    const names = [...sceneIds].map((i) => scenes[i]).filter(Boolean)
    const search = [
      page.label,
      ...headings,
      ...names.flatMap((s) => [s.productionNumber ? "#" + s.productionNumber : "", s.title]),
    ]
      .join(" ")
      .toLocaleLowerCase()
    return { page, change: changes[index], first: names[0], search }
  })
}

export const changeKey = {
  original: "edOriginal",
  unchanged: "edSame",
  revised: "edRevised",
  inserted: "edInserted",
  omitted: "edOmitted",
} as const
