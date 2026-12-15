import type { Key, Translate } from "./i18n"
import type { GroupKind, WorldField } from "./model"

export type TemplateNode =
  | { type: "group"; kind: GroupKind; title: string; children: TemplateNode[] }
  | { type: "scene"; title: string }
export type TemplateField = { name: string; kind: WorldField["kind"]; options?: string[] }
export type Template = {
  format: "plotema-template-1"
  name: string
  description: string
  outline: TemplateNode[]
  start: number
  links: { from: number; to: number; label: string }[]
  storylines: { title: string; color: string; scenes: number[] }[]
  lineFields: TemplateField[]
  worldTemplates: { name: string; color: string; fields: TemplateField[] }[]
}

export type LibraryRef = { id: string; version: number; updatedAt: number }
export type Listing = LibraryRef & Pick<Template, "name" | "description">
export type Stored = LibraryRef & { template: Template }

export const starters = {
  blank: ["blank", "ptBlankHint"],
  film: ["ptFilm", "ptFilmHint"],
  series: ["ptSeries", "ptSeriesHint"],
  novel: ["ptNovel", "ptNovelHint"],
  stage: ["ptStage", "ptStageHint"],
  audio: ["ptAudio", "ptAudioHint"],
  fork: ["ptFork", "ptForkHint"],
  hub: ["ptHub", "ptHubHint"],
} as const satisfies Record<string, readonly [Key, Key]>
export type Starter = keyof typeof starters
export const starterIds = Object.keys(starters) as Starter[]
export const settings = {
  episodes: ["ptEpisodes", 1, 52, 4],
  chapters: ["ptChapters", 1, 100, 8],
  perChapter: ["ptPerChapter", 1, 20, 2],
  perAct: ["ptPerAct", 1, 20, 3],
  routes: ["ptRoutes", 2, 8, 2],
  topics: ["ptTopics", 1, 24, 3],
} as const satisfies Record<string, readonly [Key, number, number, number]>
export type Option = keyof typeof settings
export type Adjustments = Partial<Record<Option, number>>
export const sizes: Partial<Record<Starter, Option[]>> = {
  series: ["episodes"],
  novel: ["chapters", "perChapter"],
  stage: ["perAct"],
  fork: ["routes"],
  hub: ["topics"],
}

export function quantity(key: Option, values: Adjustments) {
  const [, low, high, initial] = settings[key]
  const n = values[key]
  return n === undefined || !Number.isFinite(n) ? initial : Math.min(high, Math.max(low, Math.round(n)))
}
export function linear(kind: Starter) {
  return kind !== "blank" && kind !== "fork" && kind !== "hub"
}

export function starter(kind: Starter, t: Translate, values: Adjustments = {}, sequence = false): Template {
  const [name, hint] = starters[kind]
  const base: Template = {
    format: "plotema-template-1",
    name: t(name),
    description: t(hint),
    outline: [],
    start: 0,
    links: [],
    storylines: [],
    lineFields: [],
    worldTemplates: [],
  }
  const scene = (title: string): TemplateNode => ({ type: "scene", title })
  const group = (kind: GroupKind, title: string, children: TemplateNode[]): TemplateNode => ({
    type: "group",
    title,
    kind,
    children,
  })
  const numbered = (key: Key, i: number) => t(key) + " " + (i + 1)
  const repeat = <T>(key: Option, row: (index: number) => T) =>
    Array.from({ length: quantity(key, values) }, (_, i) => row(i))
  const link = (from: number, to: number, label: string) => base.links.push({ from, to, label })
  switch (kind) {
    case "blank":
      base.outline = [scene(numbered("scene", 0))]
      break
    case "film": {
      const acts: Key[][] = [
        ["ptOpening", "ptCatalyst", "ptTurn"],
        ["ptRising", "ptMidpoint", "ptSetback"],
        ["ptClimax", "ptResolution"],
      ]
      base.outline = acts.map((items, i) =>
        group(
          "act",
          numbered("act", i),
          items.map((k) => scene(t(k))),
        ),
      )
      break
    }
    case "series": {
      const a: number[] = [],
        b: number[] = []
      base.outline = repeat("episodes", (i) => {
        const offset = i * 5
        a.push(offset, offset + 1, offset + 3, offset + 4)
        b.push(offset + 2, offset + 3)
        return group("episode", numbered("episode", i), [
          scene(t("ptTeaser")),
          ...[0, 1, 2].map((n) => scene(numbered("act", n))),
          scene(t("ptTag")),
        ])
      })
      base.storylines = [
        { title: t("ptArcA"), color: "#84cebe", scenes: a },
        { title: t("ptArcB"), color: "#c5a6eb", scenes: b },
      ]
      break
    }
    case "novel":
      base.outline = repeat("chapters", (i) =>
        group(
          "chapter",
          numbered("chapter", i),
          repeat("perChapter", (j) => scene(numbered("scene", j))),
        ),
      )
      break
    case "stage":
      base.outline = [0, 1].map((i) =>
        group(
          "act",
          numbered("act", i),
          repeat("perAct", (j) => scene(numbered("scene", j))),
        ),
      )
      base.worldTemplates = [
        {
          name: t("ptProps"),
          color: "#f0b68a",
          fields: [
            { name: t("ptMaterial"), kind: "text" },
            { name: t("ptQty"), kind: "number" },
          ],
        },
      ]
      break
    case "audio":
      base.outline = [
        scene(t("ptIntro")),
        group(
          "episode",
          numbered("episode", 0),
          [0, 1, 2].map((i) => scene(numbered("sequence", i))),
        ),
        scene(t("ptOutro")),
      ]
      base.lineFields = [
        { name: t("ptMusic"), kind: "text" },
        { name: t("ptMic"), kind: "text" },
      ]
      break
    case "fork": {
      const paths = repeat("routes", (i) => scene(numbered("ptRoute", i)))
      const join = paths.length + 1
      base.outline = [
        group("sequence", t("ptDecision"), [scene(t("ptOpening")), ...paths]),
        group("sequence", t("ptResolution"), [
          scene(t("ptJoin")),
          scene(numbered("ending", 0)),
          scene(numbered("ending", 1)),
        ]),
      ]
      paths.forEach((s, i) => link(0, i + 1, s.title))
      paths.forEach((_, i) => link(i + 1, join, ""))
      link(join, join + 1, numbered("ending", 0))
      link(join, join + 2, numbered("ending", 1))
      break
    }
    case "hub": {
      const topics = repeat("topics", (i) => scene(numbered("ptTopic", i)))
      base.outline = [
        group("conversation", numbered("conversation", 0), [
          scene(t("ptIntro")),
          ...topics,
          scene(t("ptLeave")),
        ]),
      ]
      topics.forEach((s, i) => link(0, i + 1, s.title))
      link(0, topics.length + 1, t("ptLeave"))
      topics.forEach((_, i) => link(i + 1, 0, t("ptReturn")))
      break
    }
  }
  if (sequence && linear(kind)) {
    const count = preview(base).scenes.length
    for (let i = 1; i < count; i++) link(i - 1, i, "")
  }
  return base
}

export const defaults = {
  outline: true,
  names: false,
  links: false,
  labels: false,
  storylines: false,
  lineFields: false,
  worldTemplates: false,
}
export type ExtractOptions = typeof defaults
export function configure(current: ExtractOptions, key: keyof ExtractOptions, next: boolean): ExtractOptions {
  const x = { ...current, [key]: next }
  if (!x.outline) {
    x.names = false
    x.links = false
  }
  if (!x.links) x.labels = false
  return x
}

type Row = { node: TemplateNode; depth: number; index: number; size: number }
export function preview(template: Template) {
  const rows: Row[] = [],
    scenes: string[] = []
  function add(nodes: TemplateNode[], depth: number) {
    for (const node of nodes) {
      const index = scenes.length
      const row = { node, depth, index, size: 1 }
      rows.push(row)
      if (node.type === "scene") scenes.push(node.title)
      else {
        add(node.children, depth + 1)
        row.size = scenes.length - index
      }
    }
  }
  add(template.outline, 0)
  const outgoing = scenes.map(() => [] as number[])
  for (const { from, to } of template.links) outgoing[from].push(to)
  const levels: number[][] = []
  const seen = new Set([template.start])
  let step = [template.start]
  while (step.length) {
    levels.push(step)
    const next: number[] = []
    for (const from of step)
      for (const to of outgoing[from])
        if (!seen.has(to)) {
          next.push(to)
          seen.add(to)
        }
    step = next
  }
  return { rows, scenes, outgoing, levels, reachable: seen.size }
}

export const maxTemplateBytes = 2 * 1024 * 1024
export function templateProblem(
  list: Listing[],
  name: string,
  description: string,
  id?: string,
): Key | undefined {
  const size = (s: string) => new TextEncoder().encode(s).length
  const normalize = (s: string) => s.trim().normalize("NFC").toLowerCase()
  if (!name.trim() || size(name.trim()) > 120 || /[\p{Cc}\u2028\u2029]/u.test(name.trim()))
    return "ptNameHint"
  if (size(description) > 4096 || /\p{Cc}/u.test(description.replace(/[\r\n\t]/g, ""))) return "invalid"
  if (!id && list.length >= 64) return "ptLimit"
  if (list.some((x) => x.id !== id && normalize(x.name) === normalize(name))) return "ptUsed"
}
