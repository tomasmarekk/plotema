import type { Kind, Project, Scene } from "./model"

export type ReviewKind = "scene" | "block" | "choice"
export type ReviewTarget = {
  kind: ReviewKind
  sceneId: string
  targetId: string
  start?: number
  end?: number
}
export type Anchor = ReviewTarget & {
  revision: number
  text: string
  speaker: string
  sceneTitle: string
  speakerId?: string
  blockKind?: Kind
  destination?: string
}
export type ReviewPriority = "normal" | "high"
export type ReviewEvent = {
  action:
    "create" | "reply" | "resolve" | "reopen" | "assign" | "prioritize" | "reattach" | "accept" | "decline"
  author: string
  wordAuthor?: string
  authorId?: string | null
  createdAt: number
  body: string
  previousAnchor?: Anchor | null
}
export type Suggestion = {
  text: string
} & ({ status: "pending" | "declined" } | { status: "accepted"; revision: number })
export type Thread = {
  suggestion?: Suggestion
  id: number
  version: number
  anchor: Anchor
  priority: ReviewPriority
  assignee: string
  resolved: boolean
  events: ReviewEvent[]
}
export type ReviewList = {
  access?: import("./projectAccess").Access
  version: number
  revision: number
  threads?: Thread[]
}
export type ReviewItem = {
  thread: Thread
  current?: Anchor
  changed: boolean
  moved: boolean
  jump?: ReviewTarget
}
export const reviewKey = (kind: ReviewKind, id: string) => kind + ":" + id
export const sceneAnchor = (id: string): ReviewTarget => ({ kind: "scene", sceneId: id, targetId: id })

export function quote(a: Anchor) {
  return a.start != null && a.end != null ? a.text.slice(a.start, a.end) : a.text
}
// The proposal always operates on the original UTF-16 range. Never find
// and replace the same word elsewhere in a paragraph.
export function proposedText(anchor: Anchor, text: string) {
  return anchor.text.slice(0, anchor.start ?? 0) + text + anchor.text.slice(anchor.end ?? anchor.text.length)
}

export function suggestionProblem(anchor: Anchor, text: string) {
  if (
    anchor.kind === "scene" ||
    quote(anchor) === text ||
    /[\p{Cc}\p{Cs}]/u.test(text.replace(/[\t\n\r]/g, "")) ||
    !proposedText(anchor, text).trim()
  )
    return "sgInvalid"
  const encoder = new TextEncoder()
  if (encoder.encode(text).length > 65536 || encoder.encode(proposedText(anchor, text)).length > 262144)
    return "sgLong"
}

// Re-proposing a quote requires an exact, unambiguous selection in the
// current paragraph. An old partial correction can never replace a full line.
export function revisedAnchor(item: ReviewItem): Anchor | undefined {
  const { current, jump, thread } = item
  if (!current || !jump || current.kind === "scene") return
  if (thread.anchor.start != null && (jump.start == null || jump.start === jump.end)) return
  return { ...current, ...jump }
}

export function validReviewText(value: string, name = false) {
  const text = value.trim()
  return (
    text.length > 0 &&
    !/\p{Cc}/u.test(name ? text : text.replace(/[\t\n\r]/g, "")) &&
    new TextEncoder().encode(text).length <= (name ? 128 : 16384)
  )
}

function sceneTargets(
  scene: Scene,
  visit: (
    kind: ReviewKind,
    id: string,
    text: string,
    speaker?: string,
    blockKind?: Kind,
    destination?: string,
  ) => void,
) {
  visit("scene", scene.id, scene.title)
  for (const b of scene.blocks) visit("block", b.id, b.text, b.speaker, b.kind)
  for (const c of scene.choices) visit("choice", c.id, c.label, undefined, undefined, c.target)
}
export function snapshot(project: Project, target: ReviewTarget): Anchor | undefined {
  const scene = project.scenes.find((s) => s.id === target.sceneId)
  if (!scene) return
  let found: Anchor | undefined
  sceneTargets(scene, (kind, id, text, speaker, blockKind, destination) => {
    if (kind === target.kind && id === target.targetId)
      found = {
        ...target,
        revision: project.revision,
        sceneTitle: scene.title,
        text,
        speakerId: speaker,
        blockKind,
        destination,
        speaker: (speaker && project.characters.find((c) => c.id === speaker)?.name) || "",
      }
  })
  return found
}
// Construct the command explicitly. Snapshots carry server-derived data that
// an editor must not be able to supply as part of a new anchor.
export function anchorInput(a: Anchor) {
  const { revision, kind, sceneId, targetId, start, end } = a
  return { revision, kind, sceneId, targetId, ...(start != null && end != null ? { start, end } : {}) }
}
// HTML textareas normalize CRLF to LF. Projects imported as JSON can retain
// the original line endings, so selection offsets must cross that boundary.
export function sourceOffset(raw: string, offset: number) {
  if (!raw.includes("\r")) return offset
  let i = 0
  for (let n = 0; n < offset && i < raw.length; n++, i++) {
    if (raw[i] === "\r" && raw[i + 1] === "\n") i++
  }
  return i
}
export function displayOffset(raw: string, offset: number) {
  return raw.slice(0, offset).replaceAll("\r\n", "\n").length
}
export function selectedBlock(sceneId: string, targetId: string, raw: string): ReviewTarget {
  const field = document.getElementById("b-" + targetId)
  const full: ReviewTarget = { kind: "block", sceneId, targetId }
  if (!(field instanceof HTMLTextAreaElement)) return full
  const { selectionStart: start, selectionEnd: end } = field
  return field.value.slice(start, end).trim() && field.value === raw.replace(/\r\n?/g, "\n")
    ? { ...full, start: sourceOffset(raw, start), end: sourceOffset(raw, end) }
    : full
}
export function samePassage(a: Anchor, b: Anchor, proposal = false) {
  if (a.kind !== b.kind || a.targetId !== b.targetId || a.text !== b.text) return false
  // Ordinary comments retain the original printed cue. Proposals also
  // track who is speaking or where the choice leads, independent of names.
  if (proposal && a.kind === "block" && a.speakerId != null)
    return a.speakerId === b.speakerId && a.blockKind === b.blockKind
  if (proposal && a.kind === "choice" && a.destination != null) return a.destination === b.destination
  return a.speaker === b.speaker
}

// A text match on some other line is never enough to move a discussion.
// On the original line, only highlight a changed selection when it is unique.
function jumpTarget(before: Anchor, now: Anchor): ReviewTarget {
  const { kind, sceneId, targetId } = now
  const target = { kind, sceneId, targetId }
  if (before.start == null || before.end == null) return target
  if (before.text === now.text) return { ...target, start: before.start, end: before.end }
  const fragment = quote(before)
  if (!fragment) return target
  const i = now.text.indexOf(fragment)
  if (i < 0 || now.text.indexOf(fragment, i + 1) >= 0) return target
  return { ...target, start: i, end: i + fragment.length }
}

export function reviewIndex(project: Project, threads: Thread[]): ReviewItem[] {
  if (!threads.length) return []
  const targets = new Set(threads.map((t) => reviewKey(t.anchor.kind, t.anchor.targetId)))
  const map = new Map<string, Anchor>()
  const names = new Map(project.characters.map((c) => [c.id, c.name]))
  for (const scene of project.scenes) {
    sceneTargets(scene, (kind, targetId, text, speaker, blockKind, destination) => {
      const key = reviewKey(kind, targetId)
      if (!targets.has(key)) return
      map.set(key, {
        kind,
        targetId,
        sceneId: scene.id,
        sceneTitle: scene.title,
        text,
        speakerId: speaker,
        blockKind,
        destination,
        speaker: (speaker && names.get(speaker)) || "",
        revision: project.revision,
      })
    })
    if (map.size === targets.size) break
  }
  return threads.map((thread) => {
    const original = thread.anchor
    const current = map.get(reviewKey(original.kind, original.targetId))
    const edit = thread.suggestion
    const accepted = edit?.status === "accepted"
    const expected =
      accepted && current
        ? {
            ...original,
            text: proposedText(original, edit.text),
            ...(original.start != null ? { end: original.start + edit.text.length } : {}),
          }
        : original
    return {
      thread,
      current,
      changed: !!current && !samePassage(expected, current, !!edit),
      moved: !!current && original.sceneId !== current.sceneId,
      jump: current && jumpTarget(expected, current),
    }
  })
}

export const reviewScopes = [
  "all",
  "sgSuggestions",
  "wnTitle",
  "noteHere",
  "noteMine",
  "notePriority",
  "edited",
  "removed",
  "noteMoved",
  "noteUnassigned",
] as const
export type ReviewFilter = {
  status: "all" | "noteOpen" | "noteResolved"
  scope: (typeof reviewScopes)[number]
  query: string
}
export const defaultReviewFilter: ReviewFilter = { status: "noteOpen", scope: "all", query: "" }
export function matchingNotes(
  items: ReviewItem[],
  filter: ReviewFilter,
  scene: string,
  author: string,
  username?: string,
) {
  const lower = (text: string) => text.trim().toLowerCase()
  const q = lower(filter.query)
  const mine = [author, username ?? "", username ? "@" + username : ""].map(lower).filter(Boolean)
  return items.filter(({ thread, current, changed, moved }) => {
    const { anchor, priority, assignee, events, resolved } = thread
    if (filter.status !== "all" && resolved !== (filter.status === "noteResolved")) return false
    switch (filter.scope) {
      case "wnTitle":
        if (events[0]?.wordAuthor === undefined) return false
        break
      case "sgSuggestions":
        if (!thread.suggestion) return false
        break
      case "noteHere":
        if ((current?.sceneId ?? anchor.sceneId) !== scene) return false
        break
      case "notePriority":
        if (priority !== "high") return false
        break
      case "edited":
        if (!changed) return false
        break
      case "noteMoved":
        if (!moved) return false
        break
      case "removed":
        if (current) return false
        break
      case "noteMine":
        if (!mine.includes(lower(assignee))) return false
        break
      case "noteUnassigned":
        if (assignee) return false
    }
    return (
      !q ||
      [
        anchor.text,
        anchor.speaker,
        anchor.sceneTitle,
        thread.suggestion?.text,
        current?.text,
        current?.speaker,
        current?.sceneTitle,
        assignee,
        "#" + thread.id,
      ].some((s) => s && lower(s).includes(q)) ||
      events.some((e) =>
        [e.body, e.author, e.authorId, e.wordAuthor, e.previousAnchor?.text].some(
          (s) => s && lower(s).includes(q),
        ),
      )
    )
  })
}
