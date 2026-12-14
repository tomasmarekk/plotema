import type { Project, Scene } from "./model"

export type ReviewKind = "scene" | "block" | "choice"
export type ReviewTarget = {
  kind: ReviewKind
  sceneId: string
  targetId: string
  start?: number
  end?: number
}
export type Anchor = ReviewTarget & { revision: number; text: string; speaker: string; sceneTitle: string }
export type ReviewPriority = "normal" | "high"
export type ReviewEvent = {
  action: "create" | "reply" | "resolve" | "reopen" | "assign" | "prioritize" | "reattach"
  author: string
  authorId?: string | null
  createdAt: number
  body: string
  previousAnchor?: Anchor | null
}
export type Thread = {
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
  visit: (kind: ReviewKind, id: string, text: string, speaker?: string) => void,
) {
  visit("scene", scene.id, scene.title)
  for (const b of scene.blocks) visit("block", b.id, b.text, b.speaker)
  for (const c of scene.choices) visit("choice", c.id, c.label)
}
export function snapshot(project: Project, target: ReviewTarget): Anchor | undefined {
  const scene = project.scenes.find((s) => s.id === target.sceneId)
  if (!scene) return
  let found: Anchor | undefined
  sceneTargets(scene, (kind, id, text, speaker) => {
    if (kind === target.kind && id === target.targetId)
      found = {
        ...target,
        revision: project.revision,
        sceneTitle: scene.title,
        text,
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
export function samePassage(a: Anchor, b: Anchor) {
  return a.kind === b.kind && a.targetId === b.targetId && a.text === b.text && a.speaker === b.speaker
}

// A text match on some other line is never enough to move a discussion.
// On the original line, only highlight a changed selection when it is unique.
function jumpTarget(before: Anchor, now: Anchor): ReviewTarget {
  const { kind, sceneId, targetId } = now
  const target = { kind, sceneId, targetId }
  if (before.start == null || before.end == null) return target
  if (before.text === now.text) return { ...target, start: before.start, end: before.end }
  const fragment = quote(before)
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
    sceneTargets(scene, (kind, targetId, text, speaker) => {
      const key = reviewKey(kind, targetId)
      if (!targets.has(key)) return
      map.set(key, {
        kind,
        targetId,
        sceneId: scene.id,
        sceneTitle: scene.title,
        text,
        speaker: (speaker && names.get(speaker)) || "",
        revision: project.revision,
      })
    })
    if (map.size === targets.size) break
  }
  return threads.map((thread) => {
    const original = thread.anchor
    const current = map.get(reviewKey(original.kind, original.targetId))
    return {
      thread,
      current,
      changed: !!current && !samePassage(original, current),
      moved: !!current && original.sceneId !== current.sceneId,
      jump: current && jumpTarget(original, current),
    }
  })
}

export const reviewScopes = [
  "all",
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
        current?.text,
        current?.speaker,
        current?.sceneTitle,
        assignee,
        "#" + thread.id,
      ].some((s) => s && lower(s).includes(q)) ||
      events.some((e) =>
        [e.body, e.author, e.authorId, e.previousAnchor?.text].some((s) => s && lower(s).includes(q)),
      )
    )
  })
}
