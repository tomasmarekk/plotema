import {
  changeLanguage,
  defaultColumn,
  freshView,
  pinnedFirst,
  type Rule,
  type ViewSettings,
} from "./dialogueView.ts"
import type { LineColumn } from "./grid"
import type { Project } from "./model"
import type { LineFilter } from "./ScriptLineFilters"

export type ProductionCatalog = {
  characters: Pick<Project["characters"][number], "name" | "id">[]
  scenes: Pick<Project["scenes"][number], "title" | "id">[]
  lineFields?: Project["lineFields"]
}

export type ProductionQuery = {
  settings: ViewSettings
  collation: string
  onLabel: string
  offLabel: string
}

// Promote reader-specific predicates to Full view rules before the first
// layout change. Keep either direction of a conversation as separate OR groups.
export function gridSettings(query: string, filter?: LineFilter): ViewSettings {
  const view = changeLanguage(freshView(), filter?.locale ?? "")
  view.query = query
  const { speaker, listener, bothWays, voice, translation } = filter ?? {}
  view.voice = voice ?? ""
  const rules: Rule[] = []
  if (translation === "unfinished") rules.push({ column: "status", op: "not", value: "final" })
  else if (translation) view.status = translation
  if (bothWays && speaker && listener) {
    view.groups = [
      [speaker, listener],
      [listener, speaker],
    ].map(([from, to]) => ({
      rules: [
        ...rules,
        { column: "speaker", op: "is", value: from.id },
        { column: "listener", op: "is", value: to.id },
      ],
    }))
  } else {
    view.speaker = speaker?.id ?? ""
    if (listener) rules.push({ column: "listener", op: "is", value: listener.id })
    if (rules.length) view.groups = [{ rules }]
  }
  for (const id of ["listener", "direction", "assignee", "tags"] as const) {
    if (id !== "listener" || listener) view.columns.push(defaultColumn(id))
  }
  return view
}

export function productionColumns(settings: ViewSettings, width: number) {
  let left = 42
  const ordered = pinnedFirst(settings.columns)
  const columns = ordered.map(({ id, width: size, pinned }) => {
    // Don't obscure every unpinned cell when the viewport shrinks.
    const sticky = pinned && left + size + 160 <= width
    const column = { id, width: size, sticky, left }
    left += size
    return column
  })
  return { columns, total: left + 42 }
}

export function editColumn(settings: ViewSettings, locale?: string): LineColumn | undefined {
  const visible = (id: LineColumn) => settings.columns.some((c) => c.id === id)
  if (locale && visible("translation")) return "translation"
  if (visible("text")) return "text"
}
