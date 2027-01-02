import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import {
  acknowledgeSave,
  confirmsSave,
  localEdit,
  reconcileSave,
  recoverReconciled,
  reviewSavedTracks,
  sceneChanges,
  workspaceChange,
  type SaveReceipt,
} from "./workspaceChange"
import { call, desktop, commitScriptRevision, revisionCommitter } from "./api"
import { invoke } from "@tauri-apps/api/core"
import { draftJournal } from "./draftJournal"
import { compactHistory, expandHistory, type WritingTimeline } from "./writingHistory"
import { example, exampleId } from "./example"
import type { Project, Summary } from "./model"
import type { MergeDecision } from "./mergeModel"
import type { ApplyCut, InsertCut } from "./cutModel"
import type { ApplyRange } from "./passageModel"
import type { ApplyPass } from "./dialoguePassModel"
import type { ApplyNames } from "./castNameModel"
import type { ApplyWorld, Receipt } from "./worldCopyModel"
import type { ApplyCopy } from "./castCopyModel"
import type { ApplyCast } from "./castMergeModel"
import type { Order } from "./cardModel"
import type { PasteInsert } from "./pasteModel"
import type { RestoreText } from "./historyModel"
import type { AlternatePick } from "./alternateModel"

// Register once before showing any editable project. A listener installed
// after render leaves a gap both on cold start and when switching projects.
let activeClose: (() => Promise<void>) | undefined
let listening: Promise<() => void> | undefined
async function listenForClose() {
  const { getCurrentWindow } = await import("@tauri-apps/api/window")
  return getCurrentWindow().onCloseRequested(async (event) => {
    if (!activeClose) {
      // The library can edit a paged script without mounting a full editor.
      if (!window.dispatchEvent(new Event("plotema:before-close", { cancelable: true }))) event.preventDefault()
      return
    }
    event.preventDefault()
    await activeClose()
  })
}

export async function initialProject(): Promise<Project | null> {
  if (desktop) {
    listening ??= listenForClose()
    await listening
  }
  const list = await call<Summary[]>("list")
  if (list.length) {
    const id = localStorage.getItem("project")
    const entry = list.find((s) => s.id === id) ?? list[0]
    return entry.paged ? null : call("get", { id: entry.id })
  }
  if ((await call<Summary[]>("list", { archived: true })).length) return null
  try {
    return await call("save", { project: example() })
  } catch (error) {
    if ((error as { code: string }).code === "conflict") return call("get", { id: exampleId })
    throw error
  }
}

function finishCell() {
  if (
    document.activeElement instanceof HTMLElement &&
    document.activeElement.closest(".production-grid, .cw-bar")
  )
    document.activeElement.blur()
}

// Keep the actual acknowledged base when reopening a local draft. In
// particular, its revision must never be replaced with a collaborator's head.
export type ResumedDraft = { base: Project; conflict: boolean }

// Only a single write may be outstanding. Edits made while waiting are rebased
// on the acknowledged revision, never replaced with the older response body.
export function useWorkspace(
  initial: Project,
  staleEdit?: () => void,
  interceptClose?: (finish: () => void) => boolean,
  carried?: WritingTimeline,
  resumed?: ResumedDraft,
) {
  const closeGate = useRef(interceptClose)
  closeGate.current = interceptClose
  const [submitRevision] = useState(revisionCommitter)
  const [view, render] = useState(() => localEdit(initial))
  const [state, setState] = useState<"saved" | "saving" | "unsaved">(resumed ? "unsaved" : "saved")
  const [error, setError] = useState<unknown>(() => resumed?.conflict ? { code: "conflict" } : null)
  // Per-tab activity only. Keep the most recent integration revision per scene.
  const [received, setReceived] = useState<ReadonlyMap<string, number>>(new Map())
  const current = useRef(view)
  const persisted = useRef(resumed?.base ?? initial)
  const [journalProblem, warn] = useState(false)
  const [journal] = useState(() =>
    desktop ? draftJournal((request) => invoke("draft_recovery", { request }), warn) : undefined,
  )
  const unconfirmed = useRef<{ snapshot: typeof view; reconciling: boolean } | null>(null)
  const pending = useRef<Promise<Project> | null>(null)
  const mounted = useRef(true)
  const applying = useRef(false)
  const dirty = useRef(!!resumed)
  // Just looking at the recovered text (including switching tabs) is not
  // consent to publish it. Resume autosave on the next edit or explicit save.
  const inspecting = useRef(!!resumed)
  const timer = useRef(0)
  const [opening] = useState(() =>
    resumed ? { past: [resumed.base], future: [] } : compactHistory(initial, carried),
  )
  const past = useRef<Project[]>(opening.past),
    future = useRef<Project[]>(opening.future)
  const last = useRef({ key: "", time: 0 })
  const flush = useCallback((): Promise<Project> => {
    clearTimeout(timer.current)
    if (!mounted.current) return Promise.reject({ code: "staleEdit" })
    if (pending.current) return pending.current
    if (!dirty.current) return Promise.resolve(current.current.project)
    inspecting.current = false
    setState("saving")
    pending.current = (async () => {
      try {
        const accept = async (snapshot: typeof view, saved: SaveReceipt) => {
          // Keep edits made while either the save or the recovery read was in flight.
          const live = current.current
          if (saved.incoming) {
            const next = reconcileSave(persisted.current, snapshot, live, saved, past.current, future.current)
            // A later local edit can touch a peer's scene while the request is in flight.
            // Keep the original base and complete draft for the three-way comparison.
            if (!next) throw { code: "conflict" }
            persisted.current = next.persisted
            current.current = next.view
            past.current = next.past
            future.current = next.future
            last.current.key = ""
            const incoming = saved.incoming
            if (incoming.length) {
              setReceived((previous) => {
                const entries = new Map(previous)
                for (const scene of incoming) entries.set(scene.id, saved.revision)
                return entries
              })
            }
          } else {
            persisted.current = acknowledgeSave(snapshot, saved).project
            current.current = acknowledgeSave(live, saved)
          }
          dirty.current = live !== snapshot
          // An Undo may have crossed this save while its receipt was in flight.
          if (dirty.current) {
            current.current = reviewSavedTracks(persisted.current, current.current, past.current, future.current)
          }
          render(current.current)
          if (dirty.current) journal?.capture(persisted.current, current.current.project)
          else await journal?.clear()
        }
        const lost = unconfirmed.current
        if (lost) {
          const sent = lost.snapshot
          // A transport failure leaves the outcome unknown. Resolve it before
          // submitting another draft. A failed read must remain retryable.
          const head = await call<Project>("get", { id: sent.project.id })
          if (!mounted.current) throw { code: "staleEdit" }
          unconfirmed.current = null
          const recovered = lost.reconciling
            ? recoverReconciled(persisted.current, sent.project, head)
            : confirmsSave(sent.project, head)
              ? head
              : undefined
          if (recovered) await accept(sent, recovered)
          else if (head.id !== sent.project.id || head.revision !== sent.project.revision)
            throw { code: "conflict" }
        }
        while (dirty.current) {
          // A late receipt must not submit newer wording after access was
          // withdrawn, even if the same user has since regained access.
          if (!mounted.current) throw { code: "staleEdit" }
          const snapshot = current.current
          const changes = sceneChanges(persisted.current, snapshot.project)
          if (journal) void journal.commit()
          let reconciling = false
          let saved: SaveReceipt
          try {
            if (changes) {
              try {
                saved = await call<SaveReceipt>("saveScenes", changes)
              } catch (error) {
                if (!mounted.current || (error as { code?: string })?.code !== "conflict") throw error
                reconciling = true
                saved = await call<SaveReceipt>("saveScenes", { ...changes, reconcile: true })
              }
            } else {
              saved = await call<Project>("save", { project: snapshot.project })
            }
          } catch (error) {
            if (!desktop && error instanceof Error) unconfirmed.current = { snapshot, reconciling }
            throw error
          }
          if (!mounted.current) throw { code: "staleEdit" }
          await accept(snapshot, saved)
        }
        setState("saved")
        setError(null)
        return current.current.project
      } catch (e) {
        setState("unsaved")
        setError(e)
        throw e
      } finally {
        pending.current = null
      }
    })()
    return pending.current
  }, [journal])
  const saveLater = (next: typeof view) => {
    inspecting.current = false
    dirty.current = true
    current.current = next
    journal?.capture(persisted.current, next.project)
    render(next)
    setState("unsaved")
    clearTimeout(timer.current)
    timer.current = window.setTimeout(() => flush().catch(() => {}), 850)
  }
  function change(p: Project, key = "") {
    // The callback captures the render that started a possibly asynchronous edit.
    const next = workspaceChange(view, current.current, p)
    if (!next || applying.current) {
      if (staleEdit) staleEdit()
      else setError({ code: "staleEdit" })
      return
    }
    const now = Date.now()
    if (!key || key !== last.current.key || now - last.current.time > 1100) {
      past.current = [...past.current.slice(-79), current.current.project]
    }
    last.current = { key, time: now }
    future.current = []
    saveLater(next)
  }
  function undo(redo = false) {
    if (applying.current) return
    const next = (redo ? future : past).current.pop()
    if (!next) return
    const prev = current.current.project
    ;(redo ? past : future).current.push(prev)
    last.current.key = ""
    const restored = localEdit({ ...next, revision: prev.revision, updatedAt: prev.updatedAt })
    const edit = reviewSavedTracks(persisted.current, restored, past.current, future.current)
    saveLater(edit)
    return { before: prev, after: edit.project }
  }
  // Keep the unsent draft and the failed-save state intact until the server
  // accepts this exact comparison. Undo must start at the colleague's head,
  // never at a version that predates their edits.
  async function applyMerge(local: Project, latest: Project, resolutions: MergeDecision[]) {
    if (pending.current || !dirty.current || current.current.project !== local || local.id !== latest.id)
      throw { code: "staleEdit" }
    clearTimeout(timer.current)
    applying.current = true
    setState("saving")
    pending.current = (async () => {
      try {
        const saved = await call<Project>("mergeApply", {
          project: local,
          latestRevision: latest.revision,
          resolutions,
        })
        past.current = saved.revision === latest.revision ? [] : [latest]
        future.current = []
        last.current.key = ""
        current.current = localEdit(saved)
        persisted.current = saved
        unconfirmed.current = null
        dirty.current = false
        await journal?.clear()
        render(current.current)
        setError(null)
        setState("saved")
        return saved
      } catch (error) {
        setState("unsaved")
        throw error
      } finally {
        applying.current = false
        pending.current = null
      }
    })()
    return pending.current
  }
  async function expand(snapshot: Project, requestId: string, fromRevision?: number) {
    if (fromRevision !== undefined && dirty.current) throw { code: "staleEdit" }
    if (pending.current || applying.current || current.current.project !== snapshot || unconfirmed.current)
      throw { code: "staleEdit" }
    clearTimeout(timer.current)
    applying.current = true
    setState("saving")
    const base = { requestId, id: snapshot.id, revision: snapshot.revision }
    const request = fromRevision === undefined
      ? commitScriptRevision<Summary>("expandScript", { ...base, project: dirty.current ? snapshot : undefined })
      : commitScriptRevision<Summary>("restoreScriptRevision", { ...base, fromRevision })
    pending.current = request.then(async () => {
      dirty.current = false
      await journal?.clear()
      return snapshot
    })
    try {
      await pending.current
      return await request
    } catch (error) {
      setState(dirty.current ? "unsaved" : "saved")
      throw error
    } finally {
      applying.current = false
      pending.current = null
    }
  }
  // These commands check the expected head inside their transaction. Treat the
  // resulting revision as a single undo step without another autosave.
  function applyRecording(sessionId: string, version: number, revision: number, lineIds: string[]) {
    return applyRevision("recordingApply", revision, { sessionId, version, lineIds })
  }
  function applyAudio(sessionId: string, version: number, revision: number, readIds: string[], fit: boolean) {
    return applyRevision("recordingAudioLink", revision, { sessionId, version, readIds, fit })
  }
  const restoreText: RestoreText = (revision, lineId, fromRevision, locale) =>
    applyRevision("restoreText", revision, { lineId, fromRevision, locale: locale || undefined })

  const saveCut: ApplyCut = (revision, data) => applyRevision("cutSave", revision, data)
  const insertCut: InsertCut = (revision, data) =>
    applyRevision("cutInsertApply", revision, { ...data, acknowledge: true })
  const applyRange: ApplyRange = (revision, data) => applyRevision("rangeApply", revision, data)
  async function applySplit(base: Project, draft: Project) {
    const next = workspaceChange(view, current.current, draft)
    if (!next || base !== view.project || draft === base) throw { code: "staleEdit" }
    return applyRevision("save", base.revision, { project: next.project })
  }
  const applySequence: import("./beatSequenceModel").ApplySequence = (revision, data) =>
    applyRevision("beatSequenceApply", revision, data)
  const applyInsert: import("./sceneInsert").ApplyInsert = (revision, data) =>
    applyRevision("sceneInsertApply", revision, data)
  const applyPass: ApplyPass = (revision, data) => applyRevision("dialoguePassApply", revision, data)
  const applyNames: ApplyNames = (revision, data) => applyRevision("castNameApply", revision, data)
  const applyWorld: ApplyWorld = async (revision, data) => {
    let receipt: Receipt | undefined
    await applyRevision("worldCopyApply", revision, data, (value) => {
      receipt = value
    })
    return receipt!
  }
  const applyCopy: ApplyCopy = (revision, data) => applyRevision("castCopyApply", revision, data)
  const applySheet: import("./castSheetModel").ApplySheet = (revision, data) =>
    applyRevision("castSheetApply", revision, data)
  const applyCast: ApplyCast = (revision, data) => applyRevision("castMergeApply", revision, data)
  const applyOrder = (revision: number, order: Order) => applyRevision("cardApply", revision, { order })
  const applyAlternates = (revision: number, picks: AlternatePick[]) =>
    applyRevision("alternateApply", revision, { picks })
  const applyWord = (revision: number, data: { data: string; lineIds: string[]; overrideIds: string[] }) =>
    applyRevision("wordApply", revision, data)
  const applyWorkbook = (
    revision: number,
    { data, lineIds, overrideIds }: import("./wordReviewModel").Returned,
  ) => applyRevision("workbookApply", revision, { data, cells: lineIds, overrides: overrideIds })
  const applyPaste = (revision: number, data: PasteInsert) => applyRevision("pasteApply", revision, data)
  const applyGridPaste: import("./GridPaste").ApplyGridPaste = (revision, data) =>
    applyRevision("gridPasteApply", revision, data)
  const applyReview: import("./sceneReview").ApplyReview = (revision, data) =>
    applyRevision("sceneReviewApply", revision, data)
  const applyDraft = (revision: number, data: import("./draftModel").Request) =>
    applyRevision("draftApply", revision, data)
  const acceptSuggestion = (revision: number, data: Record<string, unknown>) =>
    applyRevision("reviewUpdate", revision, data)

  // A library correction can target the project open behind the reader.
  // Only install it on its exact clean base. A newer local draft or a gap
  // in the revision history must go through the ordinary comparison flow.
  function receiveParagraph(previous: number, receipt: import("./ScriptRewrite").SavedRevision) {
    // Multi-scene receipts cannot be replayed as a single local scene.
    const scene = receipt.scene
    if (!scene) return
    const head = current.current.project
    if (
      head.id !== receipt.id ||
      head.revision !== previous ||
      receipt.revision !== previous + 1 ||
      pending.current ||
      dirty.current ||
      applying.current
    )
      return
    const index = head.scenes.findIndex((s) => s.id === scene.id)
    if (index < 0) return
    const next = {
      ...head,
      revision: receipt.revision,
      updatedAt: receipt.updatedAt,
      scenes: head.scenes.slice(),
    }
    next.scenes[index] = scene
    past.current = [...past.current.slice(-79), head]
    last.current.key = ""
    future.current = []
    persisted.current = next
    current.current = localEdit(next)
    render(current.current)
  }

  // A review can outlive the revision on screen. Reload only an unchanged
  // workspace, even if an autosave or a keystroke arrives during the fetch.
  async function loadLatest(expected?: number) {
    const start = current.current
    if (pending.current || dirty.current) throw { code: "staleEdit" }
    const next = await call<Project>("get", { id: start.project.id })
    if (pending.current || dirty.current || start !== current.current) throw { code: "staleEdit" }
    if (expected !== undefined && next.revision !== expected) throw { code: "conflict" }
    if (next.revision <= start.project.revision) return start.project.revision
    past.current = []
    future.current = []
    last.current.key = ""
    current.current = localEdit(next)
    persisted.current = next
    render(current.current)
    setError(null)
    return next.revision
  }

  async function applyRevision(
    action:
      | "save"
      | "recordingApply"
      | "recordingAudioLink"
      | "restoreText"
      | "cardApply"
      | "alternateApply"
      | "wordApply"
      | "workbookApply"
      | "pasteApply"
      | "gridPasteApply"
      | "draftApply"
      | "sceneReviewApply"
      | "cutSave"
      | "cutInsertApply"
      | "rangeApply"
      | "sceneInsertApply"
      | "beatSequenceApply"
      | "worldCopyApply"
      | "castCopyApply"
      | "castSheetApply"
      | "castMergeApply"
      | "castNameApply"
      | "dialoguePassApply"
      | "reviewUpdate",
    revision: number,
    data: Record<string, unknown>,
    receive?: (value: Receipt) => void,
  ) {
    const head = await flush()
    if (pending.current || dirty.current || head.revision !== revision || head !== current.current.project)
      throw { code: action === "recordingApply" ? "recConflict" : "conflict" }
    applying.current = true
    setState("saving")
    pending.current = (async () => {
      try {
        const payload = action === "save" ? data : { id: head.id, revision, ...data }
        const result = action === "worldCopyApply" ? await call<Receipt>(action, payload) : undefined
        const saved = result
          ? result.project
          : action === "reviewUpdate" || action === "castCopyApply"
            ? (await call<{ project: Project }>(action, payload)).project
            : action === "draftApply" || action === "recordingApply" || action === "recordingAudioLink"
              ? await submitRevision<Project>(action, { id: head.id, revision, ...data })
              : await call<Project>(action, payload)
        if (
          (action === "recordingAudioLink" || action === "cutSave" || action === "sceneReviewApply") &&
          saved.revision === revision
        )
          return head
        past.current = [...past.current.slice(-79), head]
        future.current = []
        last.current.key = ""
        current.current = localEdit(saved)
        persisted.current = saved
        render(current.current)
        setError(null)
        if (result) receive?.(result)
        return saved
      } finally {
        applying.current = false
        pending.current = null
        setState("saved")
      }
    })()
    return pending.current
  }
  const closing = useRef(false)
  const quit = useCallback(
    async function requestClose(confirmed = false) {
      if (!desktop || !mounted.current || closing.current) return
      if (!window.dispatchEvent(new Event("plotema:before-close", { cancelable: true }))) return
      closing.current = true
      try {
        finishCell()
        const { getCurrentWindow } = await import("@tauri-apps/api/window")
        // Recheck the latest revision after a confirmation dialog as well.
        await flush()
        if (!mounted.current) return
        if (!confirmed && closeGate.current?.(() => void requestClose(true))) return
        await getCurrentWindow().destroy()
      } catch (e) {
        setError(e)
      } finally {
        closing.current = false
      }
    },
    [flush],
  )
  useLayoutEffect(() => {
    mounted.current = true
    if (desktop) activeClose = quit
    return () => {
      mounted.current = false
      if (activeClose === quit) activeClose = undefined
    }
  }, [quit])
  useEffect(() => {
    localStorage.setItem("project", initial.id)
    const protect = (e: BeforeUnloadEvent) => {
      finishCell()
      if (dirty.current) {
        e.preventDefault()
        e.returnValue = true
      }
    }
    const hide = () => {
      if (document.hidden) {
        finishCell()
        if (dirty.current && !inspecting.current) void flush().catch(() => {})
      }
    }
    window.addEventListener("beforeunload", protect)
    document.addEventListener("visibilitychange", hide)
    return () => {
      clearTimeout(timer.current)
      window.removeEventListener("beforeunload", protect)
      document.removeEventListener("visibilitychange", hide)
    }
  }, [initial.id, flush])
  return {
    project: view.project,
    canNavigate: () =>
      mounted.current && current.current === view && !pending.current && !dirty.current && !applying.current,
    persisted: persisted.current,
    contentId: view.identity,
    received,
    markSeen: () =>
      setReceived(
        (entries) => new Map([...entries].filter(([id, revision]) => received.get(id) !== revision)),
      ),
    change,
    applyMerge,
    expand,
    writingHistory: (revision: number) =>
      expandHistory(view.project, past.current, future.current, revision, opening.origins),
    receiveParagraph,
    applyRecording,
    applyAudio,
    saveCut,
    insertCut,
    applyRange,
    applySplit,
    applyInsert,
    applySequence,
    applyCast,
    applyCopy,
    applySheet,
    applyWorld,
    applyNames,
    applyPass,
    applyOrder,
    applyAlternates,
    applyWord,
    applyWorkbook,
    applyPaste,
    applyGridPaste,
    applyReview,
    applyDraft,
    acceptSuggestion,
    loadLatest,
    restoreText,
    undo,
    canUndo: !!past.current.length,
    canRedo: !!future.current.length,
    state,
    error,
    journalProblem,
    retireDraft: () => journal?.clear(),
    quit,
    flush,
  }
}
