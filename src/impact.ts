import type { Translate } from "./i18n"
import { sameEmphasis } from "./emphasis.ts"
import type { Emphasis, Choice, Kind, LineMeta, Project, RuleEffect, RuleTest, Timing } from "./model"
import { sameTiming } from "./timing.ts"
import { choiceLabels, choiceNames, variableIndex } from "./stateModel.ts"
import { samePrior } from "./priorChoices.ts"

type Translation = NonNullable<LineMeta["translations"]>[string]

export interface TranslationChange {
  locale: string
  before?: Translation
  after?: Translation
}

export interface RevisionLine {
  emphasis?: Emphasis[]
  sceneId: string
  scene: string
  sceneNumber: number
  position: number
  kind: Kind | "choices"
  text: string
  speakerId?: string
  timing?: Timing
  audio?: string
  speaker?: string
  listener?: string
  listenerName?: string
  translations?: LineMeta["translations"]
  direction?: string
  destinationId?: string
  destination?: string
  choice?: Choice
  condition?: string
  effect?: string
}

export interface LineChange {
  id: string
  status: "added" | "removed" | "edited"
  before?: RevisionLine
  after?: RevisionLine
  sourceChanged: boolean
  translations: TranslationChange[]
  voice: boolean
}

function index(project: Project & { position?: number; targets?: Record<string, string> }) {
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  const media = new Map(project.assets?.map((a) => [a.id, a.name]))
  const titles = new Map(project.scenes.map((s) => [s.id, s.title]))
  const lines = new Map<string, RevisionLine>()
  project.scenes.forEach((s, i) => {
    const location = { sceneId: s.id, scene: s.title, sceneNumber: (project.position ?? 0) + i + 1 }
    s.blocks.forEach((b, j) => {
      const previous = s.blocks[j - 1]
      lines.set(b.id, {
        ...location,
        position: j + 1,
        kind: b.kind,
        text: b.text,
        ...(b.emphasis?.length ? { emphasis: b.emphasis } : {}),
        speakerId: b.speaker,
        timing: b.timing,
        audio: b.timing?.audioId ? media.get(b.timing.audioId) : undefined,
        speaker: cast.get(b.speaker),
        listener: b.meta?.listener || undefined,
        listenerName: cast.get(b.meta?.listener || ""),
        translations: b.meta?.translations,
        direction:
          [
            b.cueExtension,
            b.kind === "dialogue" && previous?.kind === "parenthetical" ? previous.text.trim() : "",
            b.meta?.direction,
          ]
            .filter(Boolean)
            .join(" · ") || undefined,
      })
    })
    s.choices.forEach((c, j) => {
      lines.set(c.id, {
        ...location,
        position: j + 1,
        kind: "choices",
        text: c.label,
        translations: c.translations,
        destinationId: c.target,
        destination: titles.get(c.target) ?? project.targets?.[c.target],
        choice: c,
      })
    })
  })
  return lines
}

// Locale tags are case-insensitive. Keep the latest spelling for display
// and retain removed locales so a deletion is visible in the comparison.
function changedTranslations(a: LineMeta["translations"], b: LineMeta["translations"]) {
  if (a === b) return []
  const targets = new Map<string, TranslationChange>()
  for (const [locale, before] of Object.entries(a ?? {})) {
    targets.set(locale.toLowerCase(), { locale, before })
  }
  for (const [locale, after] of Object.entries(b ?? {})) {
    const key = locale.toLowerCase()
    const before = targets.get(key)?.before
    if (before?.text === after.text && before.status === after.status) targets.delete(key)
    else targets.set(key, { locale, before, after })
  }
  return [...targets.values()]
}

// Only compare the order of items that remain in the same list. Adding a line
// at the top of a scene must not mark every following line as edited.
function sharedOrder(lines: Map<string, RevisionLine>, other: Map<string, RevisionLine>) {
  const positions = new Map<string, number>()
  let list = "",
    position = 0
  for (const [id, line] of lines) {
    const peer = other.get(id)
    const choice = line.kind === "choices"
    if (peer?.sceneId !== line.sceneId || choice !== (peer.kind === "choices")) continue
    const key = line.sceneId + (choice ? ":choices" : ":blocks")
    if (key !== list) {
      list = key
      position = 0
    }
    positions.set(id, position++)
  }
  return positions
}

// Compare the saved rules directly. Display labels can change on a rename,
// and two different variable IDs can display the same name across revisions.
function sameSteps(a: (RuleTest | RuleEffect)[] = [], b: (RuleTest | RuleEffect)[] = []) {
  return (
    a.length === b.length &&
    a.every(
      ({ variable, op, value }, i) => variable === b[i].variable && op === b[i].op && value === b[i].value,
    )
  )
}

function sameRules(a?: Choice, b?: Choice) {
  if (a === b) return true
  return (
    a?.condition === b?.condition &&
    a?.effect === b?.effect &&
    !!a?.once === !!b?.once &&
    samePrior(a?.prior, b?.prior) &&
    a?.logic?.mode === b?.logic?.mode &&
    sameSteps(a?.logic?.tests, b?.logic?.tests) &&
    sameSteps(a?.logic?.effects, b?.logic?.effects)
  )
}

export function revisionImpact(before: Project, after: Project, t?: Translate): LineChange[] {
  const old = index(before),
    current = index(after)
  const beforeVariables = variableIndex(before.variables)
  const afterVariables = variableIndex(after.variables)
  let beforeNames: Map<string, string> | undefined, afterNames: Map<string, string> | undefined
  const oldOrder = sharedOrder(old, current),
    newOrder = sharedOrder(current, old)
  const changes: LineChange[] = []
  for (const id of new Set([...current.keys(), ...old.keys()])) {
    const a = old.get(id),
      b = current.get(id)
    // A changed cue or speaker can affect a take even when the words match.
    // A renamed character or scene keeps its identity and requires no new take.
    const content =
      a?.text !== b?.text ||
      a?.speakerId !== b?.speakerId ||
      a?.listener !== b?.listener ||
      a?.direction !== b?.direction ||
      a?.kind !== b?.kind
    const sourceChanged =
      content ||
      !sameEmphasis(a?.emphasis, b?.emphasis) ||
      !sameTiming(a?.timing, b?.timing) ||
      a?.destinationId !== b?.destinationId ||
      !sameRules(a?.choice, b?.choice) ||
      a?.sceneId !== b?.sceneId ||
      oldOrder.get(id) !== newOrder.get(id)
    const translations = changedTranslations(a?.translations, b?.translations)
    if (!sourceChanged && !translations.length) continue
    // Resolve only the changed choices, using each revision's own vocabulary.
    if (a?.choice?.prior) beforeNames ??= choiceNames(before, t)
    if (b?.choice?.prior) afterNames ??= choiceNames(after, t)
    if (a?.choice) Object.assign(a, choiceLabels(a.choice, beforeVariables, t, beforeNames))
    if (b?.choice) Object.assign(b, choiceLabels(b.choice, afterVariables, t, afterNames))
    changes.push({
      id,
      status: !a ? "added" : !b ? "removed" : "edited",
      before: a,
      after: b,
      sourceChanged,
      translations,
      voice: content && [a, b].some((line) => line?.kind === "dialogue" && line.text.trim()),
    })
  }
  return changes
}
