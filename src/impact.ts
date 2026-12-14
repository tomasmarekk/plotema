import type { Kind, LineMeta, Project } from "./model"

type Translation = NonNullable<LineMeta["translations"]>[string]

export interface TranslationChange {
  locale: string
  before?: Translation
  after?: Translation
}

export interface RevisionLine {
  sceneId: string
  scene: string
  sceneNumber: number
  position: number
  kind: Kind | "choices"
  text: string
  speakerId?: string
  speaker?: string
  listener?: string
  listenerName?: string
  translations?: LineMeta["translations"]
  direction?: string
  destinationId?: string
  destination?: string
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

function index(project: Project) {
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  const titles = new Map(project.scenes.map((s) => [s.id, s.title]))
  const lines = new Map<string, RevisionLine>()
  project.scenes.forEach((s, i) => {
    const location = { sceneId: s.id, scene: s.title, sceneNumber: i + 1 }
    s.blocks.forEach((b, j) => {
      const previous = s.blocks[j - 1]
      lines.set(b.id, {
        ...location,
        position: j + 1,
        kind: b.kind,
        text: b.text,
        speakerId: b.speaker,
        speaker: cast.get(b.speaker),
        listener: b.meta?.listener || undefined,
        listenerName: cast.get(b.meta?.listener || ""),
        translations: b.meta?.translations,
        direction:
          [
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
        destinationId: c.target,
        destination: titles.get(c.target),
        condition: c.condition,
        effect: c.effect,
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

export function revisionImpact(before: Project, after: Project): LineChange[] {
  const old = index(before),
    current = index(after)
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
      a?.destinationId !== b?.destinationId ||
      a?.condition !== b?.condition ||
      a?.effect !== b?.effect ||
      a?.sceneId !== b?.sceneId ||
      oldOrder.get(id) !== newOrder.get(id)
    const translations = changedTranslations(a?.translations, b?.translations)
    if (!sourceChanged && !translations.length) continue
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
