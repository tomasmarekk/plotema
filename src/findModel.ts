import type { Key, Translate } from "./i18n"
import type { Kind, LineMeta, Project } from "./model"
import { groupIndex, outlineTree, pathToScene } from "./outline.ts"

export const areaKeys = {
  script: "script",
  scenes: "scenes",
  choices: "choices",
  production: "findMeta",
  translations: "findTranslations",
  characters: "characters",
  locations: "locations",
  assets: "assets",
  storylines: "storylines",
  knowledge: "knowledge",
  breakdown: "breakdown",
  relationships: "castRelationships",
  objectives: "objectives",
  chronology: "chronology",
  structure: "structure",
  world: "world",
  variables: "variables",
} as const satisfies Record<string, Key>
export type Area = keyof typeof areaKeys
export const areas = Object.keys(areaKeys) as Area[]
export const paragraphTypes: Kind[] = ["action", "dialogue", "parenthetical", "transition"]
const fieldKeys: Record<string, Key> = {
  text: "text",
  title: "title",
  heading: "heading",
  section: "section",
  productionNumber: "spNumber",
  synopsis: "synopsis",
  notes: "notes",
  label: "objChoice",
  target: "target",
  condition: "condition",
  effect: "effect",
  speaker: "speakerLabel",
  listener: "listener",
  tags: "tags",
  assignee: "assignee",
  direction: "direction",
  customField: "castFields",
  translation: "translation",
  description: "description",
  floorName: "atFloor",
  markLabel: "atMark",
  markNotes: "notes",
  name: "name",
  role: "castRole",
  age: "castAge",
  gender: "castGender",
  aliases: "castAliases",
  occupation: "castOccupation",
  goals: "castGoals",
  conflict: "castConflict",
  arc: "castArc",
  backstory: "castBackstory",
  personality: "castPersonality",
  voice: "castVoiceDirection",
  actor: "castActor",
  pronunciation: "castPronunciation",
  summary: "synopsis",
  branch: "eventBranch",
  template: "worldTemplate",
  option: "choices",
  link: "worldLinks",
  attachment: "assets",
  trigger: "objTrigger",
  requires: "objPrereqs",
  status: "status",
}
export type Query = {
  text: string
  sensitive?: boolean
  words?: boolean
  regex?: boolean
  areas?: Area[]
  kinds?: Kind[]
  sceneIds?: string[]
  speakerId?: string
  locale?: string
  replacement?: string
}
export type HitKind =
  | "scene"
  | "block"
  | "choice"
  | "character"
  | "location"
  | "asset"
  | "storyline"
  | "beat"
  | "relationship"
  | "turn"
  | "objective"
  | "stage"
  | "event"
  | "fact"
  | "element"
  | "group"
  | "entry"
  | "variable"
export type Hit = {
  ordinal: number
  kind: HitKind
  area: Area
  id: string
  field: string
  title: string
  before: string
  match: string
  after: string
  rewrittenBefore?: string
  rewrittenAfter?: string
  start: number
  end: number
  sceneId?: string
  blockKind?: Kind
  parentId?: string
  detail?: string
  locale?: string
  editable: boolean
}
export type SearchError = { error: "limit" | "pattern" | "empty" | "invalid" | "selection" }
export type Results = { total: number; areas: Partial<Record<Area, number>>; hits: Hit[]; truncated: boolean }
export type Replacement = { project: Project; changed: number; fields: number }
export type Selection = { all: boolean; ordinals: number[] }
export type Recent = { text: string; sensitive: boolean; words: boolean; regex: boolean }
export type Filters = Recent & {
  area: Area | ""
  kinds: Kind[]
  scope: string
  speakerId: string
  speakerName?: string
  locale: string
}
export type Preview = Replacement & { source: Project; selection: Selection; query: Query }
export const initialSelection: Selection = { all: true, ordinals: [] }
export const batchSize = 28
export const maxSelected = 10000
export function defaults(replace: boolean): Filters {
  return {
    text: "",
    sensitive: false,
    words: false,
    regex: false,
    area: replace ? "script" : "",
    kinds: [],
    scope: "",
    speakerId: "",
    speakerName: "",
    locale: "",
  }
}
export function searchScopes(project: Project, sceneId: string, groupId?: string) {
  const all = outlineTree(project)
  const groups = groupIndex(all)
  const current = groups.find((g) => g.group.id === groupId && g.count)
  const parents = pathToScene(all, sceneId)
  const chain = parents.flatMap((g) => {
    const info = groups.find((x) => x.group === g)
    return info?.count ? [info] : []
  })
  if (current && !chain.includes(current)) chain.unshift(current)
  return chain.map(({ group, count, start }) => ({
    id: group.id,
    name: group.title,
    sceneIds: project.scenes.slice(start, start + count).map((s) => s.id),
  }))
}

export function asQuery(
  filters: Filters,
  scopes: ReturnType<typeof searchScopes>,
  sceneId: string,
  replacement?: string,
): Query {
  const { text, regex, sensitive, words, area, locale, scope, kinds, speakerId } = filters
  const sceneIds = scope === "here" ? [sceneId] : scopes.find((g) => "group/" + g.id === scope)?.sceneIds
  return {
    text,
    sensitive,
    words,
    regex,
    areas: area ? [area] : [],
    kinds,
    sceneIds,
    speakerId: speakerId || undefined,
    locale: locale || undefined,
    replacement,
  }
}
export function fieldLabel(hit: Pick<Hit, "field" | "kind" | "blockKind" | "area">, t: Translate) {
  if (hit.field === "id" || hit.field === "mime") return hit.field.toUpperCase()
  if (hit.field === "voice" && hit.kind === "block") return t("voice")
  if (hit.field === "text" && hit.blockKind) return t(hit.blockKind)
  if (hit.field === "text" && hit.kind === "stage") return t("objLog")
  if (hit.field === "label" && hit.kind !== "choice") return t("name")
  const key = fieldKeys[hit.field]
  return key ? t(key) : t(areaKeys[hit.area])
}
export function toggleOrdinal(sel: Selection, ordinal: number) {
  const ordinals = sel.ordinals.includes(ordinal)
    ? sel.ordinals.filter((i) => i !== ordinal)
    : [...sel.ordinals, ordinal]
  return { ...sel, ordinals }
}
export function selectedCount(sel: Selection, total: number) {
  return sel.all ? total - sel.ordinals.length : sel.ordinals.length
}
export function remember(previous: Recent[], filters: Filters): Recent[] {
  const { text, regex, words, sensitive } = filters
  if (!text.trim()) return previous
  return [{ text, regex, words, sensitive }, ...previous.filter((x) => x.text !== text)].slice(0, 10)
}
export function validationError(query: Query): Key | undefined {
  const bytes = new TextEncoder()
  if (bytes.encode(query.text).length > 1024 || bytes.encode(query.replacement ?? "").length > 8192)
    return "findLength"
}

type Translations = LineMeta["translations"]
// A rewritten parenthetical can also invalidate the following performance.
export function rewriteImpact(before: Project, after: Project) {
  let pickups = 0,
    approvals = 0
  const approved = (a?: string, b?: string) => {
    if (a === "final" && b === "review") approvals++
  }
  function translations(a?: Translations, b?: Translations) {
    if (!a) return
    for (const [locale, copy] of Object.entries(a)) approved(copy.status, b?.[locale]?.status)
  }
  for (const [i, s] of before.scenes.entries()) {
    const n = after.scenes[i]
    s.blocks.forEach((v, j) => {
      const w = n.blocks[j]
      if (v.meta?.voice === "recorded" && w.meta?.voice === "pickup") pickups++
      approved(v.meta?.status ?? s.status, w.meta?.status ?? n.status)
      translations(v.meta?.translations, w.meta?.translations)
    })
    s.choices.forEach((v, j) => translations(v.translations, n.choices[j].translations))
  }
  before.objectives?.forEach((v, i) => {
    const w = after.objectives?.[i]
    translations(v.translations, w?.translations)
    v.stages.forEach((s, j) => translations(s.translations, w?.stages[j].translations))
  })
  return { pickups, approvals }
}

export function asRequest(project: Project, saved: boolean) {
  const { id, revision } = project
  return saved ? { id, revision } : { id, revision, project }
}
export const searchErrors: Record<SearchError["error"], Key> = {
  pattern: "findPattern",
  empty: "findEmpty",
  limit: "findTooLarge",
  invalid: "findInvalid",
  selection: "findChanged",
}
export function activatedPanel(field: string) {
  if (["voice", "actor", "pronunciation"].includes(field)) return "castVoice"
  if (["goals", "conflict", "personality", "backstory", "notes"].includes(field)) return "castBiography"
  return "castProfile"
}
