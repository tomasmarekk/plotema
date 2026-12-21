import { useState, useRef, useEffect, useCallback, useMemo, useLayoutEffect } from "react"
import { call, desktop, type TeamUser, type Failure } from "./api"
import type { Translate } from "./i18n"
import { keepReplies, type ReplyDrafts } from "./reviewPlace"
import { uid, type Project } from "./model"
import {
  snapshot,
  quote,
  anchorInput,
  reviewIndex,
  reviewKey,
  matchingNotes,
  samePassage,
  defaultReviewFilter,
  type ReviewTarget,
  type ReviewFilter,
  type Thread,
  type ReviewList,
  type Anchor,
  type ReviewPriority,
} from "./reviewModel"
export type { ReviewTarget } from "./reviewModel"

interface Options {
  readOnly?: boolean
  position?: number
  initialThread?: number
  initialFilter?: ReviewFilter
  proposals?: ReturnType<typeof import("./reviewPlace").overviewFor>
  replyDrafts?: ReplyDrafts
  onAccess?: import("./projectAccess").AccessCheck
  project: Project
  user?: TeamUser
  sceneId: string
  visible: boolean
  navigate: (target: ReviewTarget, jump?: boolean) => void
  reveal?: () => void
  reload?: () => Promise<void>
  flush?: () => Promise<Project>
  acceptSuggestion?: (revision: number, data: Record<string, unknown> & { id: string; requestId: string }) => Promise<unknown>
  loadLatest?: () => Promise<void>
}
export type NoteDraft = {
  anchor: Anchor
  priority: ReviewPriority
  assignee: string
  body: string
  suggestion?: string
}
export type BatchItem = { threadId: number; version: number }
export type BatchPreview = {
  revision: number
  lines: { sceneId: string; kind: "block" | "choice"; targetId: string; text: string }[]
}
type Update =
  | { action: "resolve" | "reopen" }
  | { action: "assign"; assignee: string }
  | { action: "prioritize"; priority: ReviewPriority }
  | { action: "reattach"; anchor: ReturnType<typeof anchorInput> }
type Collection = Required<Omit<ReviewList, "access">> & { context?: Project }
const empty: Thread[] = []
const identityKey = "comment-author"
export type Reviews = ReturnType<typeof useReviews>

// Recover only the writer's unsent text. Do not copy the quoted script,
// old messages or any other author's comments into the download.
export function unsentText(reviews: Pick<Reviews, "draft" | "replies">, t: Translate) {
  const notes: string[] = []
  const draft = reviews.draft
  if (draft?.suggestion !== undefined && draft.suggestion && draft.suggestion !== quote(draft.anchor))
    notes.push(t("sgReplacement") + "\n" + draft.suggestion)
  if (reviews.draft?.body.trim()) notes.push(t("noteBody") + "\n" + reviews.draft.body)
  for (const [id, body] of Object.entries(reviews.replies)) {
    if (body.trim()) notes.push(t("noteReply") + " #" + id + "\n" + body)
  }
  return notes.join("\n\n")
}

export function useReviews({
  project: manuscript,
  proposals,
  user,
  sceneId,
  position,
  initialThread,
  initialFilter,
  replyDrafts,
  visible,
  navigate,
  reveal,
  flush,
  acceptSuggestion,
  loadLatest,
  reload,
  onAccess,
  readOnly,
}: Options) {
  const { id } = manuscript
  const [saved, setSaved] = useState<Collection>()
  // A proposal review pins the first reading. Later comment events can
  // invalidate checked versions but must never replace the text being decided.
  const project = saved?.context ?? manuscript
  // A scene desk remounts on navigation. The proposals scope spans the directory.
  const scope = position === undefined ? undefined : sceneId
  const scopedRevision = scope ? project.revision : undefined
  const loadedRevision = useRef<number | undefined>(undefined)
  const source = proposals ? manuscript : undefined
  const version = useRef(-1)
  const [error, warn] = useState<unknown>()
  const [failure, report] = useState<unknown>()
  const [busy, block] = useState(false)
  const resumed = replyDrafts?.(id, user?.username)
  const [author, rename] = useState(() =>
    user?.displayName ?? resumed?.author ?? localStorage.getItem(identityKey) ?? "",
  )
  const [selected, select] = useState<number | undefined>(initialThread)
  const [filter, search] = useState<ReviewFilter>(initialFilter ?? defaultReviewFilter)
  const [draft, compose] = useState<NoteDraft>()
  const [replies, rewrite] = useState<Record<number, string>>(() => resumed?.replies ?? {})
  // An unrelated review action must not replace the retry ID of a reply
  // whose server acknowledgement was lost.
  const attempts = useRef(new Map(resumed?.attempts))
  const last = useRef<{ signature: string; requestId: string } | undefined>(undefined)
  function pendingReplies() {
    return keepReplies(id, user?.username, author, replies, attempts.current)
  }
  const unsent = !!draft || Object.values(replies).some((text) => text.trim())
  useEffect(() => {
    if (!unsent || position !== undefined || proposals) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [position, unsent, proposals])
  const mutating = useRef(false)
  const accessCheck = useRef(onAccess)
  useLayoutEffect(() => {
    accessCheck.current = onAccess
    return () => {
      accessCheck.current = undefined
    }
  }, [onAccess])
  const sequence = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++sequence.current
    try {
      const next = await call<ReviewList & { context?: Pick<Project, "scenes" | "characters"> }>("reviewList", {
        id,
        proposals,
        sceneId: scope,
        includeThread: scope ? initialThread : undefined,
        // Script changes can move a thread without a new comment event.
        since: version.current < 0 || loadedRevision.current !== scopedRevision ? undefined : version.current,
      })
      if (request === sequence.current && next.access) accessCheck.current?.(next.access)
      if (next.version < version.current) return
      if (source && next.threads && !next.context) throw { code: "invalid" }
      if (next.threads && request === sequence.current) loadedRevision.current = scopedRevision
      version.current = next.version
      setSaved((prev) => {
        if (prev && prev.version === next.version && prev.revision >= next.revision) return prev
        return {
          threads: next.threads ?? prev?.threads ?? [],
          context: prev?.context ?? (source && next.context
            ? { ...source, ...next.context, revision: next.revision }
            : undefined),
          version: next.version,
          revision: Math.max(next.revision, prev?.revision ?? 0),
        }
      })
      warn(null)
    } catch (e) {
      if (request !== sequence.current) return
      if ((e as Failure)?.code === "forbidden") accessCheck.current?.(null)
      warn(e)
    }
  }, [id, scope, initialThread, scopedRevision, proposals, source])
  const managed = !!onAccess
  useEffect(() => {
    let stopped = false
    const tick = () => {
      if (!document.hidden && !stopped) void refresh()
    }
    tick()
    const timer = window.setInterval(tick, visible ? 5000 : managed ? 8000 : desktop ? 60000 : 20000)
    document.addEventListener("visibilitychange", tick)
    window.addEventListener("online", tick)
    return () => {
      stopped = true
      clearInterval(timer)
      document.removeEventListener("visibilitychange", tick)
      window.removeEventListener("online", tick)
    }
  }, [refresh, visible, managed])

  const threads = saved?.threads ?? empty
  const counts = useMemo(() => {
    const byTarget = new Map<string, number>()
    let total = 0
    for (const thread of threads) {
      if (thread.resolved) continue
      const key = reviewKey(thread.anchor.kind, thread.anchor.targetId)
      byTarget.set(key, (byTarget.get(key) ?? 0) + 1)
      total++
    }
    return { total, byTarget }
  }, [threads])
  const items = useMemo(() => (visible ? reviewIndex(project, threads) : []), [visible, project, threads])
  const results = useMemo(
    () => matchingNotes(items, filter, sceneId, author, user?.username),
    [items, filter, sceneId, author, user],
  )
  const current = items.find((r) => r.thread.id === selected)
  function start(target: ReviewTarget, body = "") {
    const anchor = snapshot(project, target)
    if (!anchor) return
    report(null)
    reveal?.()
    compose({ anchor, body, assignee: "", priority: "normal" })
  }
  function show(target: ReviewTarget) {
    const matches = threads.filter(
      (t) => !t.resolved && t.anchor.kind === target.kind && t.anchor.targetId === target.targetId,
    )
    if (!matches.length) return start(target)
    report(null)
    reveal?.()
    search(defaultReviewFilter)
    select(matches[0].id)
  }
  // A manuscript can have hundreds of paragraph controls. Keep the callbacks
  // current without invalidating every margin button on each keystroke.
  const actions = useRef({ show, start })
  useLayoutEffect(() => {
    actions.current = { show, start }
  })
  const active = current?.thread.anchor
  const marks = useMemo(
    () => ({
      active,
      sceneId,
      count: (kind: ReviewTarget["kind"], targetId: string) =>
        counts.byTarget.get(reviewKey(kind, targetId)) ?? 0,
      show: (target: ReviewTarget) => actions.current.show(target),
      start: (target: ReviewTarget) => actions.current.start(target),
    }),
    [counts, sceneId, active],
  )
  function view(threadId?: number) {
    report(null)
    select(threadId)
    const target = items.find((r) => r.thread.id === threadId)?.jump
    if (target) navigate(target)
  }
  function importedThread(threadId: number) {
    if (draft) return
    const thread = threads.find((item) => item.id === threadId)
    if (!thread || thread.events[0]?.wordAuthor === undefined) return
    return () => {
      // Opening the panel from the import preview can precede its index.
      const target = reviewIndex(project, [thread])[0].jump
      report(null)
      search({ status: thread.resolved ? "noteResolved" : "noteOpen", scope: "wnTitle", query: "" })
      select(threadId)
      reveal?.()
      if (target) navigate(target)
    }
  }
  async function savedAnchor(anchor: Anchor, proposal = false) {
    const stored = flush ? await flush() : project
    const actual = snapshot(stored, anchorInput(anchor))
    if (!actual || !samePassage(anchor, actual, proposal)) throw { code: "noteConflict" }
    return { ...anchorInput(actual), position }
  }
  async function send(action: string, payload: object, accept?: { revision: number; threadId: number }) {
    const actor = author.trim()
    const data = { id, ...payload, ...(!user ? { author: actor } : {}) }
    const signature = JSON.stringify([action, data, accept])
    const replyId = action === "reviewReply" && "threadId" in payload && typeof payload.threadId === "number"
      ? payload.threadId : undefined
    const previous = replyId === undefined ? last.current : attempts.current.get(replyId)
    const attempt = previous?.signature === signature ? previous : { signature, requestId: uid() }
    if (replyId === undefined) last.current = attempt
    else attempts.current.set(replyId, attempt)
    let result: { threadId: number }
    try {
      const request = { ...data, requestId: attempt.requestId }
      if (accept) {
        if (!acceptSuggestion || readOnly || user?.role === "reviewer") throw { code: "forbidden" }
        await acceptSuggestion(accept.revision, request)
        result = { threadId: accept.threadId }
      } else result = await call(action, request)
    } catch (e) {
      if ((e as Failure)?.code === "conflict") {
        await refresh()
        throw { code: accept ? "sgUnavailable" : "noteConflict" }
      }
      throw e
    }
    if (replyId === undefined) last.current = undefined
    else attempts.current.delete(replyId)
    if (!user) {
      try {
        localStorage.setItem(identityKey, actor)
      } catch {
        // Missing storage must not turn a committed review into a failed request.
      }
    }
    await refresh()
    return result.threadId
  }
  async function perform(task: () => Promise<void>, propagate = false) {
    if (mutating.current) return
    mutating.current = true
    block(true)
    report(null)
    try {
      await task()
    } catch (e) {
      if (propagate) throw e
      report(e)
    } finally {
      mutating.current = false
      block(false)
    }
  }
  async function create() {
    if (!draft) return
    await perform(async () => {
      const anchor = await savedAnchor(draft.anchor, draft.suggestion !== undefined)
      const threadId = await send("reviewCreate", {
        anchor,
        body: draft.body.trim(),
        ...(draft.suggestion === undefined ? {} : { suggestion: draft.suggestion }),
        priority: draft.priority,
        assignee: draft.assignee.trim(),
      })
      compose(undefined)
      search(defaultReviewFilter)
      select(threadId)
    }, true)
  }
  async function update(thread: Thread, patch: Update, propagate = false) {
    await perform(async () => {
      await send("reviewUpdate", { threadId: thread.id, version: thread.version, ...patch })
    }, propagate)
  }
  async function decide(thread: Thread, action: "accept" | "decline", revision: number) {
    await perform(async () => {
      const threadId = thread.id
      if (!thread.suggestion || thread.suggestion.status !== "pending" || readOnly || !acceptSuggestion)
        throw { code: "sgUnavailable" }
      await send(
        "reviewUpdate",
        { threadId, version: thread.version, action },
        action === "accept" ? { revision, threadId } : undefined,
      )
    }, true)
  }
  async function previewBatch(items: BatchItem[]) {
    if (readOnly || !acceptSuggestion) throw { code: "forbidden" }
    const saved = flush ? await flush() : project
    try {
      return await call<BatchPreview>("reviewBatchPreview", { id, revision: saved.revision, items })
    } catch (e) {
      if ((e as Failure)?.code === "conflict") {
        await refresh()
        throw { code: "sgUnavailable" }
      }
      throw e
    }
  }
  async function acceptBatch(items: BatchItem[], revision: number) {
    if (mutating.current || !items.length || items.some((item) => replies[item.threadId]?.trim()))
      throw { code: "sgUnavailable" }
    await perform(async () => {
      await send("reviewUpdate", { action: "acceptBatch", items }, { revision, threadId: items[0].threadId })
    }, true)
  }
  async function loadScript() {
    await perform(async () => {
      await loadLatest?.()
      await refresh()
    }, true)
  }
  function replyText(id: number, body: string) {
    rewrite((prev) => ({ ...prev, [id]: body }))
  }
  async function reply(thread: Thread) {
    const body = replies[thread.id]
    await perform(async () => {
      await send("reviewReply", { threadId: thread.id, body: body.trim() })
      rewrite((prev) => (prev[thread.id] === body ? { ...prev, [thread.id]: "" } : prev))
    })
  }
  return {
    user,
    author,
    rename,
    project,
    sceneId,
    readOnly: readOnly || user?.role === "reviewer",
    visible,
    selected,
    view,
    importedThread,
    current,
    results,
    items,
    previewBatch,
    acceptBatch,
    filter,
    search,
    refresh,
    latest: saved?.revision ?? project.revision,
    total: counts.total,
    loaded: !!saved,
    busy,
    error,
    failure,
    report,
    marks,
    count: marks.count,
    start,
    show,
    draft,
    compose,
    create,
    decide,
    loadScript,
    update,
    reply,
    replies,
    pendingReplies,
    replyText,
    navigate,
    savedAnchor,
    reload,
  }
}
