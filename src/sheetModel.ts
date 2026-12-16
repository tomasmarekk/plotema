import type { Key, Translate } from "./i18n"
import type { Project } from "./model"

export const columns = {
  ignore: "siIgnore",
  text: "text",
  speaker: "speakerLabel",
  listener: "listener",
  direction: "direction",
  scene: "siScene",
  sceneId: "siSceneId",
  heading: "heading",
  location: "location",
  lineId: "siLineId",
  type: "type",
  target: "pgTo",
  assignee: "assignee",
  tags: "tags",
  field: "siField",
  translation: "translation",
} as const satisfies Record<string, Key>
export type Role = keyof typeof columns
export type Format = "auto" | "comma" | "semicolon" | "tab" | "xlsx"
export type Source = { format: Format; data: string; sheet?: string }
export type Row = { n: number; cells: (string | null)[] }
export type Grid = {
  rows: Row[]
  width: number
  hiddenRows: number
  hiddenColumns: number[]
  hiddenSheets: number
  numeric: number
  sheet?: string
  sheets: string[]
  format: Format
}
export type Link = { index: number; role: Role; name?: string }
export type Edit = { n: number; index: number; value: string }
export type Setup = {
  header: number
  links: Link[]
  fillDown: boolean
  linear: boolean
  edits: Map<string, Edit>
}
export type Issue = { row: number; index: number; code: string; other?: number }
export type Review = {
  project: Project | null
  issueCount: number
  issues: Issue[]
  skipped: number
  rows: number
  regrouped: boolean
}

const errors: Record<string, Key> = {
  formula: "siFormula",
  missingScene: "siMissing",
  badId: "siBadId",
  badName: "siBadName",
  conflict: "siConflict",
  duplicate: "siDuplicate",
  badType: "siType",
  badTarget: "siTarget",
  extraTarget: "siExtra",
  choiceMeta: "siChoice",
  noSpeaker: "siSpeaker",
  extraSpeaker: "siAction",
  long: "siLong",
  emptyText: "siEmpty",
  "Invalid quoting or delimiter": "siQuote",
  "Expected UTF-8 table": "siUtf",
  "Worksheet exceeds import limits": "siLimit",
  "No script rows": "siNoRows",
  "Invalid worksheet mapping": "siInvalid",
  "Cannot read worksheet": "siFile",
  "No visible worksheet": "siFile",
}
export const message = (t: Translate, code: string) => (Object.hasOwn(errors, code) ? t(errors[code]) : "")
export const keyFor = (n: number, i: number) => n + "." + i
export function letter(i: number): string {
  return (i >= 26 ? letter(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26))
}
export function value(row: Row, index: number, edits: Setup["edits"]) {
  return edits.get(keyFor(row.n, index))?.value ?? (index < row.cells.length ? row.cells[index] : "")
}
export function label(row: Row | undefined, i: number) {
  return row?.cells[i]?.trim().slice(0, 128) || letter(i)
}
const normalize = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[\s._/-]+/g, "")
const aliases: Partial<Record<Role, string[]>> = {
  text: [
    "line",
    "text",
    "dialogue",
    "dialog",
    "spoken text",
    "source string",
    "source text",
    "line text",
    "dialogue text",
    "script",
    "caption",
    "utterance",
    "texte",
    "texte source",
    "texto",
    "texto original",
    "fala",
    "réplique",
    "台詞",
    "セリフ",
    "文本",
    "台词",
    "대사",
  ],
  speaker: [
    "speaker",
    "character",
    "character name",
    "speaker name",
    "role",
    "who",
    "personnage",
    "personaje",
    "personagem",
    "sprecher",
    "figur",
    "話者",
    "角色",
    "화자",
  ],
  listener: ["listener", "addressee", "spoken to", "target character"],
  direction: [
    "direction",
    "delivery",
    "line direction",
    "performance direction",
    "director notes",
    "voice direction",
  ],
  scene: [
    "scene",
    "scene name",
    "scene title",
    "node",
    "conversation",
    "sequence",
    "scène",
    "szene",
    "escena",
    "cena",
    "场景",
    "シーン",
    "장면",
  ],
  sceneId: ["scene id", "scene key", "node id", "conversation id"],
  heading: ["slugline", "scene heading", "heading"],
  location: ["location", "place", "location name"],
  lineId: ["line id", "string id", "string key", "dialogue id", "line key"],
  type: ["kind", "type", "line type", "row type"],
  target: ["target", "target id", "target scene", "destination", "target scene id", "next scene"],
  assignee: ["assignee", "assigned to"],
  tags: ["tags"],
}
const recognized = new Map(
  Object.entries(aliases).flatMap(([role, names]) =>
    names.map((name) => [normalize(name), role as Role] as const),
  ),
)
export function visible(grid: Grid) {
  return Array.from({ length: grid.width }, (_, i) => i).filter((i) => !grid.hiddenColumns.includes(i))
}
export function setup(grid: Grid, header = grid.rows[0]?.n ?? 0): Setup {
  const row = grid.rows.find((r) => r.n === header)
  const links: Link[] = []
  const used = new Set<Role>()
  const locales = new Set<string>()
  for (const index of visible(grid)) {
    const label = row?.cells[index]?.trim() ?? ""
    const role = recognized.get(normalize(label))
    if (role && !used.has(role)) {
      used.add(role)
      links.push({ role, index })
    } else if (/^translation[: _-]+[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(label)) {
      const name = label.replace(/^translation[: _-]+/i, "")
      if (!locales.has(name.toLowerCase())) {
        links.push({ index, role: "translation", name })
        locales.add(name.toLowerCase())
      }
    }
  }
  return { header, links, fillDown: false, linear: false, edits: new Map() }
}
export const grouped = (links: Link[]) => links.some((l) => l.role === "scene" || l.role === "sceneId")
export function changeLink(setup: Setup, change: Link) {
  const links = setup.links.filter((l) => l.index !== change.index)
  if (change.role !== "ignore") links.push(change)
  links.sort((a, b) => a.index - b.index)
  return {
    ...setup,
    links,
    linear: setup.linear && grouped(links) && !links.some((l) => l.role === "target"),
    fillDown: setup.fillDown && grouped(links),
  }
}
// One stop per cell in reading order. A source row number is a separate
// stop in the frozen gutter, even when a cell in the same row also matches.
export function searchRows(grid: Grid, options: Setup, query: string) {
  const term = query.trim().toLowerCase()
  const { header, edits } = options
  const indices = visible(grid)
  // A sparse row can have edits past its last original cell.
  const ends = new Map<number, number>()
  for (const { n, index } of edits.values()) ends.set(n, Math.max(ends.get(n) ?? 0, index + 1))
  const rows: Row[] = []
  const matches: { at: number; column: number }[] = []
  const first: number[] = []
  for (const row of grid.rows) {
    if (row.n <= header) continue
    if (!term) {
      rows.push(row)
      continue
    }
    const at = rows.length
    const start = matches.length
    if (String(row.n) === term) matches.push({ at, column: -1 })
    const edited = ends.get(row.n)
    const end = Math.max(row.cells.length, edited ?? 0)
    for (const column of indices) {
      if (column >= end) break
      const cell = edited ? value(row, column, edits) : row.cells[column]
      if (cell?.toLowerCase().includes(term)) matches.push({ at, column })
    }
    if (matches.length > start) {
      rows.push(row)
      first.push(start)
    }
  }
  return { term, rows, matches, first }
}

// Case folding can expand a character (e.g. İ). Convert the offsets back to
// source text before highlighting so an adjacent letter never gets selected.
export function sheetMatch(text: string, term: string) {
  if (!term) return
  const folded = text.toLowerCase()
  const start = folded.indexOf(term)
  if (start < 0) return
  const end = start + term.length
  if (folded.length === text.length) return { start, end }
  let offset = 0,
    source = 0,
    from = 0
  for (const char of text) {
    if (offset <= start) from = source
    offset += char.toLowerCase().length
    source += char.length
    if (offset >= end) return { start: from, end: source }
  }
}
export function legal(setup: Setup) {
  const { links } = setup
  return links.some((l) => l.role === "text") && (grouped(links) || !links.some((l) => l.role === "target"))
}
export const sample = [
  [
    "scene_id",
    "Scene",
    "Line ID",
    "Type",
    "Speaker",
    "Listener",
    "Text",
    "Direction",
    "Target",
    "Location",
    "Translation:fr",
    "Studio",
  ],
  [
    "pier",
    "The crossing",
    "VO_001",
    "dialogue",
    "Ada",
    "Oren",
    "How much time is left?",
    "Above the wind",
    "",
    "Pier",
    "Il reste combien de temps ?",
    "Stage A",
  ],
  [
    "pier",
    "The crossing",
    "VO_002",
    "dialogue",
    "Oren",
    "Ada",
    "One minute.",
    "After a beat",
    "",
    "Pier",
    "Une minute.",
    "Stage B",
  ],
  [
    "pier",
    "The crossing",
    "ACT_003",
    "action",
    "",
    "",
    "A bell rings.",
    "",
    "",
    "Pier",
    "Une cloche sonne.",
    "",
  ],
  [
    "pier",
    "The crossing",
    "CH_004",
    "choice",
    "",
    "",
    "Board the ferry",
    "",
    "deck",
    "",
    "Monter à bord",
    "",
  ],
  ["pier", "The crossing", "CH_005", "choice", "", "", "Stay behind", "", "quay", "", "Rester ici", ""],
  [
    "deck",
    "The last boat",
    "VO_006",
    "dialogue",
    "Ada",
    "Oren",
    "Wait for me!",
    "Calling out",
    "",
    "Ferry",
    "Attends-moi !",
    "Stage A",
  ],
  [
    "quay",
    "The return",
    "VO_007",
    "dialogue",
    "Oren",
    "Ada",
    "See you tomorrow.",
    "Quietly",
    "",
    "Pier",
    "À demain.",
    "Stage B",
  ],
]
  .map((row) => row.join("\t"))
  .join("\n")
