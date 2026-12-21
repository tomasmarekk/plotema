import type { Block, Character, Choice, Project, Scene, Status } from "./model"

type Translations = NonNullable<Choice["translations"]>
type Entry = Block | Choice
// Match the runtime package's coverage checks for control-only and blank text.
const visible = /[^\p{White_Space}\p{Cc}]/u
export type RuntimeRow = {
  id: string
  scene: Scene
  sceneIndex: number
  index: number
  entry: Entry
  speaker?: Character
  listener?: Character
  destination?: Scene
  source: string
  locale: string
  text: string
  status: Status | "missing" | ""
}

export type RuntimeFilter = {
  query: string
  kind: "" | "dialogue" | "choice" | "directions"
  status: "" | Status | "missing" | "pending"
}

export function validRuntimeLocale(tag: string) {
  return tag.length <= 64 && /^[a-zA-Z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/.test(tag)
}

function translations(entry: Entry) {
  return "label" in entry ? entry.translations : entry.meta?.translations
}

export function runtimeLocales(project: Pick<Project, "scenes" | "objectives">, sceneLocales: string[] = []) {
  const tags = new Map(sceneLocales.map((tag) => [tag.toLowerCase(), tag]))
  function collect(entry: Entry) {
    add(translations(entry))
  }
  function add(values?: Translations) {
    if (!values) return
    for (const tag of Object.keys(values)) {
      const key = tag.toLowerCase()
      if (!tags.has(key)) tags.set(key, tag)
    }
  }
  for (const scene of project.scenes) {
    scene.blocks.forEach(collect)
    scene.choices.forEach(collect)
  }
  for (const o of project.objectives ?? []) {
    add(o.translations)
    for (const stage of o.stages) add(stage.translations)
  }
  return [...tags.values()].sort((a, b) => a.localeCompare(b, "en"))
}

// Only approved wording needs its status changed. Older choice editors may pass
// the editable fields without the translations attached to the original.
export function reviewChoiceTranslations(previous: Choice, next: Choice): Choice {
  const current = next.translations ?? previous.translations
  if (!current || previous.id !== next.id) return next
  const updated =
    (previous.label !== next.label || previous.target !== next.target) &&
    Object.values(current).some((v) => v.status === "final")
  if (!updated) return current === next.translations ? next : { ...next, translations: current }
  const copies = { ...current }
  for (const [locale, value] of Object.entries(current)) {
    if (value.status === "final") copies[locale] = { ...value, status: "review" }
  }
  return { ...next, translations: copies }
}

// The project stores original locale spelling per entry. Use that exact key
// when writing, even if a different spelling was selected in the language menu.
function tagFor(values: Translations | undefined, locale: string) {
  if (!values || !locale || Object.hasOwn(values, locale)) return locale
  const normalized = locale.toLowerCase()
  return Object.keys(values).find((key) => key.toLowerCase() === normalized) ?? locale
}

export function runtimeRows(project: Pick<Project, "scenes" | "characters">, language: string) {
  const rows: RuntimeRow[] = []
  const scenes = new Map(project.scenes.map((s) => [s.id, s]))
  const cast = new Map(project.characters.map((c) => [c.id, c]))
  const locale = validRuntimeLocale(language) ? language : ""
  project.scenes.forEach((scene, sceneIndex) => {
    const append = (entry: Entry, index: number) => {
      const choice = "label" in entry
      const source = choice ? entry.label : entry.text
      if (!visible.test(source)) return
      const values = translations(entry)
      const key = tagFor(values, locale)
      const target = key && values && Object.hasOwn(values, key) ? values[key] : undefined
      rows.push({
        id: entry.id,
        scene,
        sceneIndex,
        index,
        entry,
        speaker: !choice && entry.speaker ? cast.get(entry.speaker) : undefined,
        listener: !choice && entry.meta?.listener ? cast.get(entry.meta.listener) : undefined,
        destination: choice ? scenes.get(entry.target) : undefined,
        source,
        locale: key,
        text: target?.text ?? "",
        status: !key ? "" : target && visible.test(target.text) ? target.status : "missing",
      })
    }
    scene.blocks.forEach(append)
    scene.choices.forEach(append)
  })
  return rows
}

export function approvable(row: RuntimeRow) {
  return row.status === "draft" || row.status === "review"
}

export function filterRuntime(rows: RuntimeRow[], filter: RuntimeFilter) {
  const { kind, status } = filter
  const term = filter.query.trim().toLowerCase()
  if (!kind && !status && !term) return rows
  return rows.filter((row) => {
    const { entry, scene } = row
    if (
      kind &&
      kind !== ("label" in entry ? "choice" : entry.kind === "dialogue" ? "dialogue" : "directions")
    )
      return false
    if (status && !(status === "pending" ? approvable(row) : status === row.status)) return false
    if (!term) return true
    return [
      row.id,
      row.source,
      row.text,
      scene.id,
      scene.title,
      scene.section,
      scene.heading,
      scene.productionNumber,
      row.destination?.title,
      row.speaker?.name,
      row.listener?.name,
      "kind" in entry ? entry.meta?.direction : undefined,
    ].some((value) => value?.toLowerCase().includes(term))
  })
}

export function runtimeTextIssue(row: RuntimeRow, text: string) {
  if (new TextEncoder().encode(text).length > 65_536) return "rsTooLong"
  const values = translations(row.entry)
  if (text && values && !Object.hasOwn(values, row.locale) && Object.keys(values).length >= 128)
    return "rsTooMany"
}

function apply(entry: Entry, values: Translations): Entry {
  return "label" in entry
    ? { ...entry, translations: values }
    : { ...entry, meta: { ...entry.meta, translations: values } }
}

function replaceRows(project: Project, edits: Map<RuntimeRow, Translations>) {
  if (!edits.size) return project
  const scenes = [...project.scenes]
  for (const [row, values] of edits) {
    const original = project.scenes[row.sceneIndex]
    if (original !== row.scene) return project
    const scene =
      scenes[row.sceneIndex] === original
        ? (scenes[row.sceneIndex] = { ...original })
        : scenes[row.sceneIndex]
    if ("label" in row.entry) {
      if (original.choices[row.index] !== row.entry) return project
      if (scene.choices === original.choices) scene.choices = [...scene.choices]
      scene.choices[row.index] = apply(row.entry, values) as Choice
    } else {
      if (original.blocks[row.index] !== row.entry) return project
      if (scene.blocks === original.blocks) scene.blocks = [...scene.blocks]
      scene.blocks[row.index] = apply(row.entry, values) as Block
    }
  }
  return { ...project, scenes }
}

export function editRuntimeText(project: Project, row: RuntimeRow, text: string): Project {
  if (!row.locale || row.text === text || runtimeTextIssue(row, text)) return project
  const values = { ...translations(row.entry) }
  if (text === "") delete values[row.locale]
  else values[row.locale] = { text, status: "draft" }
  return replaceRows(project, new Map([[row, values]]))
}

// An approval is atomic across all pages. Ignore untranslated rows and never
// overwrite a newer entry if the result list changed during confirmation.
export function setRuntimeStatus(project: Project, rows: RuntimeRow[], status: Status): Project {
  const edits = new Map<RuntimeRow, Translations>()
  for (const row of rows) {
    if (!row.status || row.status === "missing" || row.status === status) continue
    const values = translations(row.entry)
    const target = values?.[row.locale]
    if (!target || !visible.test(target.text)) continue
    edits.set(row, { ...values, [row.locale]: { ...target, status } })
  }
  return replaceRows(project, edits)
}
