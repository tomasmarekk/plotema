import type { Kind, Project, JournalEntry } from "./model"
import type { Key } from "./i18n"
import { validRuntimeLocale } from "./runtimeText.ts"

export type BuildOptions = {
  startSceneId: string
  reachableOnly: boolean
  directions: boolean
  audio: boolean
  audioPolicy?: "recorded" | "complete" | "linked"
  locales: string[]
  requireFinal: boolean
  allowFallback: boolean
}

export const releaseDefaults: BuildOptions = {
  startSceneId: "",
  reachableOnly: true,
  directions: false,
  audio: false,
  locales: [],
  requireFinal: true,
  allowFallback: false,
}

export function parseSettings(text: string, project: Project): BuildOptions | undefined {
  try {
    if (text.length > 65536) return
    const value = JSON.parse(text)
    if (!value || typeof value !== "object") return
    const policy = Object.hasOwn(value, "audioPolicy")
    if (Object.keys(value).length !== Object.keys(releaseDefaults).length + Number(policy)) return
    if (policy && (!value.audio || !["recorded", "complete", "linked"].includes(value.audioPolicy))) return
    for (const [key, base] of Object.entries(releaseDefaults)) {
      if (!Object.hasOwn(value, key) || typeof value[key] !== typeof base) return
    }
    const { startSceneId, locales } = value
    if (startSceneId && !project.scenes.some((s) => s.id === startSceneId)) return
    if (
      !Array.isArray(locales) ||
      locales.length > 16 ||
      locales.some((l) => typeof l !== "string" || !validRuntimeLocale(l))
    )
      return
    const tags = locales.map((l) => l.toLowerCase())
    if (new Set(tags).size !== tags.length) return
    return { ...value, locales: tags.sort() }
  } catch {
    return
  }
}

export type Coverage = {
  locale: string
  total: number
  translated: number
  final: number
  fallback: number
  dubbed?: number
}
export type BuildIssue = {
  code:
    | "missing"
    | "unapproved"
    | "flag"
    | "omitted"
    | "empty"
    | "speaker"
    | "voicePending"
    | "voicePickup"
    | "voiceMissing"
    | "objectiveLimit"
    | "objectiveText"
    | "objectiveTrigger"
  objectiveId?: string
  stageId?: string
  lineId?: string
  sceneId: string
  locale?: string
}
export type BuildReport = {
  objectives?: number
  stages?: number
  scenes: number
  lines: number
  dialogue: number
  choices: number
  characters: number
  audio: number
  voice?: { total: number; ready: number; pending: number; pickup: number; missing: number }
  bytes: number
  sha256: string
  excluded: number
  blocked: boolean
  issues: BuildIssue[]
  truncated: boolean
  coverage: Coverage[]
}
export type Excerpt = { id: string; sceneId: string; text: string; speaker: string }
export type Build = { report: BuildReport; content?: string; excerpts?: Excerpt[] }

export function runtimeInput(project: Project) {
  return project.paged ? { id: project.id, revision: project.revision } : { project }
}
export type Step = {
  choiceLabels?: Record<string, string>
  taken?: string[]
  journal?: JournalEntry[]
  sceneId: string
  flags: string[]
  values: Record<string, number>
  available: string[]
  status: "playing" | "ending" | "blocked"
  lines: {
    id: string
    kind: Kind
    speaker: string
    listener?: string
    startMs: number
    durationMs: number
    text: string
    fallback: boolean
  }[]
  choices: { id: string; target: string; text: string; fallback: boolean }[]
}

export const issueLabels: Record<BuildIssue["code"], Key> = {
  objectiveLimit: "objSize",
  objectiveText: "objNoText",
  objectiveTrigger: "objTriggerProblem",
  missing: "rtMissing",
  unapproved: "rtReview",
  flag: "rtFlag",
  omitted: "rtOmitted",
  empty: "rtEmpty",
  speaker: "rtSpeaker",
  voicePending: "rtVoicePending",
  voicePickup: "rtVoicePickup",
  voiceMissing: "rtVoiceMissing",
}
export function blocking(issue: BuildIssue, options: BuildOptions) {
  return (
    issue.code === "flag" ||
    issue.code.startsWith("objective") ||
    (issue.code.startsWith("voice") && options.audio && options.audioPolicy === "complete") ||
    (!options.allowFallback && (issue.code === "missing" || issue.code === "unapproved"))
  )
}
export function deliveryIndex(project: Project, excerpts?: Excerpt[]) {
  const scenes = new Map(project.scenes.map((scene, index) => [scene.id, { scene, index }]))
  const cast = new Map(project.characters.map((c) => [c.id, c]))
  const choices = new Map(project.scenes.flatMap((s) => s.choices.map((c) => [c.id, c] as const)))
  const blocks = new Map<string, Pick<Excerpt, "text" | "speaker">>(project.scenes.flatMap((s) => s.blocks.map((b) => [b.id, b] as const)))
  for (const line of excerpts ?? []) blocks.set(line.id, line)
  const objectives = new Map(project.objectives?.map((o) => [o.id, o]))
  const stages = new Map(project.objectives?.flatMap((o) => o.stages.map((s) => [s.id, s] as const)))
  return { scenes, cast, choices, blocks, objectives, stages }
}
export type DeliveryIndex = ReturnType<typeof deliveryIndex>

export function selectedLocales(projectTags: string[], options: BuildOptions, locale: string) {
  const tags = new Map<string, string>()
  for (const s of [...projectTags, ...options.locales, locale]) {
    const key = s.toLowerCase()
    if (key && !tags.has(key)) tags.set(key, s)
  }
  return [...tags].sort(([a], [b]) => a.localeCompare(b, "en"))
}

export function changeLanguage(options: BuildOptions, locale: string, include: boolean) {
  const tags = new Set(options.locales)
  const l = locale.toLowerCase()
  if (include && tags.size < 16 && validRuntimeLocale(l)) tags.add(l)
  if (!include) tags.delete(l)
  return { ...options, locales: [...tags].sort() }
}
export function cueTime(ms: number) {
  const digits = (s: number, n = 2) => String(Math.floor(s)).padStart(n, "0")
  return (
    (ms >= 3600000 ? digits(ms / 3600000) + ":" : "") +
    digits((ms / 60000) % 60) +
    ":" +
    digits((ms / 1000) % 60) +
    "." +
    digits(ms % 1000, 3)
  )
}
export function issueContext(index: DeliveryIndex, issue: BuildIssue) {
  if (issue.objectiveId) {
    const title = index.objectives.get(issue.objectiveId)?.title ?? ""
    const stage = index.stages.get(issue.stageId ?? "")
    return { speaker: stage ? stage.title : undefined, text: stage?.text || title }
  }
  const id = issue.lineId ?? ""
  const block = index.blocks.get(id)
  return {
    text: block?.text ?? index.choices.get(id)?.label ?? "",
    speaker: index.cast.get(block?.speaker ?? "")?.name,
  }
}
