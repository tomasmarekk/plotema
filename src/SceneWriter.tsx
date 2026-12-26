import {
  lazy,
  Suspense,
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react"
import { useToolbarKeys } from "./useToolbarKeys"
import { Alert, Button, Kbd, Modal, Spinner, Toolbar, Tooltip } from "@heroui/react"
import {
  AlignLeft,
  AlignRight,
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ClipboardPaste,
  Columns2,
  Download,
  MessageSquare,
  Network,
  PanelRight,
  Parentheses,
  Plus,
  Radio,
  Redo2,
  Save,
  Search,
  Tags,
  Trash2,
  Undo2,
  UsersRound,
} from "lucide-react"
import { invoke } from "@tauri-apps/api/core"
import { call, desktop, download, latestScene, prepareScriptEdit, type Failure } from "./api"
import { draftJournal, resumeScene, type ResumedScene, type SceneContent as Content } from "./draftJournal"
import { dualLayout } from "./dualDialogue"
import { reword } from "./emphasis"
import { failure, useT } from "./i18n"
import { canSplitAfter, makeBlock, uid, type Block, type Character, type Kind, type Scene } from "./model"
import { validTagAnchor } from "./breakdownModel"
import type { WorldView } from "./ScriptWorld"
import { ScriptRows } from "./ScriptRows"
import { Windowed } from "./Windowed"
import { SceneChoices, SceneLineMenu } from "./SceneChoices"
import { useAlternateCounts } from "./useAlternateCounts"
import { SceneUpdates } from "./SceneUpdates"
import { WriteTogether, type WritingTarget } from "./WriteTogether"
import {
  checkSavedScene,
  FollowStatus,
  FollowToggle,
  SavedDifferences,
  useSceneFollow,
  type Notice,
} from "./SceneFollow"
import type { SavedParagraph } from "./ScriptRewrite"
import { SpeakerPicker } from "./SpeakerPicker"
import { speakerAfter } from "./speakerModel"
import {
  begin,
  change,
  compareDraft,
  draftImpact,
  followDraft,
  sameDraft,
  sceneFields,
  scenePayload,
  sceneEdits,
  type UnsentEdits,
  type ParagraphSources,
  travel,
  type Difference,
} from "./sceneDraft"
import { findShortcut, keys, saveShortcut } from "./shortcuts"
import type { Hit, Recent } from "./findModel"
import { afterSceneSave, rememberScene, reopenHistory, sceneHistory, type WritingTimeline } from "./writingHistory"
import { caretOffset, scriptPlaceKey, useWritingPosition, type ScriptPlace } from "./scriptPlace"
import { Field, Icon, Menu, Popup, WritingArea } from "./ui"
import { ParagraphRemoval, removedParagraphs, type CutImpact } from "./ParagraphRemoval"
import { paragraphKinds } from "./writingKeys"
import { ScenePeers } from "./SceneActivity"
import { CursorScope } from "./SharedCursors"
import { SceneBrief } from "./SceneBrief"
import {
  acceptWording,
  adoptWording,
  type LineRequest,
  type LineTool,
  changedCompanion,
  ownsReference,
  restoredSources,
  writeAlongside,
  type Companion,
  type PositionedScene,
} from "./scenePair"
import { localChanges, type Rejoined, type SentScene } from "./interruptedWriting"
import { closeReference, openReference, tabKey, type ReferenceTab, type SavedReference } from "./referenceModel"
import { changeKind, editLine, fixedParagraph, type LineEdit, type Wording } from "./referenceSceneModel"
import type { ScriptReferences } from "./ScriptReferences"
import type { RouteFocus } from "./mapPage"
import { ScheduleBar } from "./ScheduleWriting"
import "./scene-writer.css"

const SceneConnections = lazy(() => import("./SceneConnections"))

const ReferencePicker = lazy(() => import("./ScriptReferences").then((m) => ({ default: m.ReferencePicker })))
const ScriptReferencePane = lazy(() => import("./ScriptReferences").then((m) => ({ default: m.ScriptReferencePane })))

const Find = lazy(() => import("./Find").then((m) => ({ default: m.Find })))
const ScriptAssignments = lazy(() => import("./ScriptAssignments"))
const ScriptInsert = lazy(() => import("./ScriptInsert"))
const SceneSplit = lazy(() => import("./SplitDialog").then((m) => ({ default: m.SceneSplit })))
const SceneLineTools = lazy(() => import("./SceneLineTools"))
const ScriptCast = lazy(() => import("./ScriptCast"))

type Receipt = SavedParagraph & Content
type PairedReceipt = Receipt & { companion?: Receipt }
type PairConflict = { main: PositionedScene; other: PositionedScene; mainDraft?: Scene }
type Person = Pick<Character, "id" | "name" | "color">
type Destination =
  | { reference: WorldView }
  | { sceneId: string; blockId: string; swap?: ReferenceTab }
  | { match: Hit; revision: number }
  | { base: number; revision: number; changed: number; inserted?: { sceneId: string; blockId: string; splitFrom?: string } }
type Props = {
  schedule?: import("./scheduleWritingModel").WritingStep
  inline?: boolean
  fromMap?: RouteFocus
  search?: { recent: Recent[]; history: (next: Recent[]) => void }
  references?: ScriptReferences
  id: string
  position: number
  current: Content
  projectTitle: string
  resumed?: ResumedScene
  rejoined?: Rejoined
  account?: string
  unsentEdits?: UnsentEdits
  denied?: () => void
  focus?: string
  initialPlace?: ScriptPlace
  initialTimeline?: WritingTimeline
  resume?: boolean
  close: (visit: {
    scheduleIndex?: number
    version: number
    receipt?: Receipt
    target: string
    refresh: boolean
    position?: ScriptPlace
    undo?: WritingTimeline
    destination?: Destination
    visible: Scene
  }) => void
}
const symbols = {
  action: AlignLeft,
  dialogue: MessageSquare,
  parenthetical: Parentheses,
  transition: AlignRight,
}

export default function SceneWriter(props: Props) {
  return (
    <CursorScope enabled={!!props.account}>
      <SceneEditor {...props} />
    </CursorScope>
  )
}

function SceneEditor({
  schedule,
  inline,
  fromMap,
  references,
  search,
  id,
  position: initialPosition,
  initialPlace,
  initialTimeline,
  resume,
  current,
  focus,
  close,
  projectTitle,
  resumed,
  rejoined,
  account,
  unsentEdits,
  denied,
}: Props) {
  const t = useT()
  const [inCard, showCard] = useState(!!inline)
  const addAction = useRef<HTMLButtonElement>(null)
  const [base, setBase] = useState(current)
  const [timeline, retain] = useState(initialTimeline)
  const [initialUndo] = useState(() => sceneHistory(initialTimeline, current.scene.id))
  const position = base.position ?? initialPosition
  const [saved, acknowledge] = useState<Receipt>()
  const [history, write] = useState(() => {
    if (rejoined) return rejoined.main.history
    if (!resumed) return reopenHistory(initialUndo, id, current.revision, current.scene, initialPlace?.blockId || focus)
    const recovered = resumeScene(current.scene, resumed.script.scene)
    return begin(
      recovered,
      recovered.blocks.some((b) => b.id === resumed.script.active) ? resumed.script.active : undefined,
    )
  })
  const [sources, rememberSources] = useState<ParagraphSources>(() =>
    rejoined ? rejoined.main.sources ?? new Map() : resumed
      ? new Map(Object.entries(resumed.script.restore ?? {}))
      : (history.past.length || history.next.length) && initialUndo?.sources
        ? initialUndo.sources
        : new Map(),
  )
  const [journalProblem, warn] = useState(false)
  const [firstJournal] = useState(() =>
    desktop
      ? draftJournal((request) => invoke("draft_recovery", { request }), warn, 150, resumed?.row.token)
      : undefined,
  )
  const [companion, setCompanion] = useState<Companion | undefined>(rejoined?.other)
  const [pairConflict, reconcilePair] = useState<PairConflict>()
  const [otherFocused, focusOther] = useState(false)
  const [secondEditor] = useState(uid)
  const [otherProblem, warnOther] = useState(false)
  const [secondJournal] = useState(() =>
    desktop ? draftJournal((request) => invoke("draft_recovery", { request }), warnOther) : undefined,
  )
  const [closing, leaving] = useState(false)
  const { scene, active } = history.frame
  const { blocks } = scene
  const index = blocks.findIndex((b) => b.id === active)
  const line = blocks[index]
  const [routes, showRoutes] = useState<"panel" | "modal" | undefined>(() =>
    fromMap && innerWidth >= 1200 ? "panel" : undefined,
  )
  const [route, track] = useState({ sceneId: current.scene.id, focus: fromMap ?? { offset: 0 } })
  useEffect(() => {
    const wide = matchMedia("(min-width: 1200px)")
    // Resizing while typing should never open a modal over the manuscript.
    const resize = () => showRoutes((mode) => (mode === "panel" && !wide.matches ? undefined : mode))
    wide.addEventListener("change", resize)
    return () => wide.removeEventListener("change", resize)
  }, [])
  const [docked, dock] = useState(true)
  const [drawer, toggle] = useState<boolean | undefined>(() => (window.innerWidth <= 860 ? false : undefined))
  const inspector = useRef<HTMLElement>(null)
  const [reserving, reservationOpen] = useState(false)
  const [choosing, choose] = useState(false)
  const split = !!references?.state.shown && !reserving
  const details = reserving || (!split && (drawer ?? docked))
  const center = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    void center.current?.getBoundingClientRect()
  }, [split, details])
  function toggleReferences() {
    if (!references || reserving) return
    if (!references.state.tabs.length) choose(true)
    else references.set((s) => ({...s, shown: !s.shown}))
  }
  useLayoutEffect(() => {
    const narrow = window.matchMedia("(max-width: 860px)")
    // Keep the desktop preference separate from a temporary overlay. A writer
    // editing a note must be able to continue through a resize.
    function resize() {
      toggle(narrow.matches ? !!inspector.current?.contains(document.activeElement) : undefined)
    }
    narrow.addEventListener("change", resize)
    return () => narrow.removeEventListener("change", resize)
  }, [])
  const [saving, wait] = useState(false)
  const [savingPair, pairPending] = useState(!!rejoined?.uncertain?.other)
  const [firstEditor] = useState(uid)
  // Recovery tokens and idempotent write attempts follow the manuscript.
  // Swapping the panes must never clear a draft or start a new journal.
  const [flipped, flip] = useState(false)
  const journal = flipped ? secondJournal : firstJournal
  const otherJournal = flipped ? firstJournal : secondJournal
  const editor = flipped ? secondEditor : firstEditor
  const otherEditor = flipped ? firstEditor : secondEditor
  const sequence = useRef(0)
  const [uncertain, unconfirmed] = useState<SentScene | undefined>(rejoined?.uncertain)
  const inFlight = useRef<SentScene | undefined>(rejoined?.uncertain)
  const [notSaved, missed] = useState(false)
  const [confirm, ask] = useState<"cut" | "exit" | "line" | "step" | "tag">()
  const [pendingVisit, advance] = useState<number | WorldView>()
  const [lineTool, inspectLine] = useState<LineRequest | { kind: "split"; blockId: string } | { kind: "paste"; sceneId: string; blockId: string } | {
    kind: "find"
    replace: boolean
    sceneId: string
  }>()
  const [choiceJump, jumpChoice] = useState<{ id: string }>()
  const alternates = useAlternateCounts(id)
  const [placements, showPlacements] = useState<CutImpact>()
  const [issue, fail] = useState<unknown>()
  const [remote, compare] = useState<Content | undefined>(
    resumed && resumed.latest.revision !== current.revision ? resumed.latest : undefined,
  )
  const [refresh, reload] = useState(false)
  const [following, follow] = useState(false)
  const [notice, notify] = useState<Notice>()
  const [showChanges, viewChanges] = useState(false)
  const [together, shareLine] = useState<WritingTarget>()
  const [reviewing, checkReview] = useState(false)
  const [picking, pick] = useState<{ anchor: HTMLElement; index: number }>()
  const [assigning, assign] = useState(false)
  const [creating, create] = useState<{ name?: string; line: string; initial?: string }>()
  const [cast, setCast] = useState<Map<string, Character>>()
  const [castError, report] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const place = useWritingPosition(scriptPlaceKey(id, account), scene.id, resume, true)
  const cueSelection = useRef<
    | {
        id: string
        start: number
        end: number
        direction: HTMLTextAreaElement["selectionDirection"]
      }
    | undefined
  >(initialPlace && { ...initialPlace, id: initialPlace.blockId })
  const caret = useRef<{ id: string; offset?: number } | undefined>({ id: initialPlace?.blockId ?? active })
  const layout = useMemo(() => dualLayout(blocks), [blocks])
  const edited = !sameDraft(scene, base.scene)
  const otherEdited = changedCompanion(companion)
  const dirty = edited || otherEdited || !!uncertain
  const selectedTab = references?.state.tabs.find((tab) => tabKey(tab) === references.state.selected)
  const alongside = companion?.history.frame.scene
  const inOther = !!(otherFocused && split && alongside && selectedTab && ownsReference(alongside, selectedTab))
  // A reconciled single-scene save can replace the untouched reference.
  // Pause its history with its inputs, without falling through to the main scene.
  const otherPaused = (saving || !!uncertain) && !savingPair
  const focusedHistory = otherFocused && split ? (inOther && !otherPaused ? companion?.history : undefined) : history
  const pendingOther = useRef<Scene | undefined>(rejoined?.uncertain?.other?.scene)
  const pending = useRef<Scene | undefined>(rejoined?.uncertain?.scene)
  useLayoutEffect(() => {
    if (!unsentEdits || (!dirty && !saving)) return
    // If an undo overtakes a pending save, include the restored wording.
    const from = !edited && (saving || uncertain) && pending.current ? pending.current : base.scene
    const serialize = () => {
      const changes = sceneEdits(id, position, base.revision, from, scene)
      if (!companion || (!otherEdited && !((saving || uncertain) && pendingOther.current)))
        return JSON.stringify(changes, null, 2)
      const other = companion.base
      const prior = !otherEdited && pendingOther.current ? pendingOther.current : other.scene
      const second = sceneEdits(id, other.position, other.revision, prior, companion.history.frame.scene)
      return JSON.stringify({ ...changes, companion: second }, null, 2)
    }
    unsentEdits.current = Object.assign(serialize, {
      writing: () => {
        const sent = inFlight.current
        return {
          main: localChanges(id, { ...base, position }, active, scene, sources, sent),
          other: companion && (otherEdited || sent?.other)
            ? localChanges(id, companion.base, companion.history.frame.active,
              companion.history.frame.scene, companion.sources, sent?.other)
            : undefined,
        }
      },
    })
    return () => {
      unsentEdits.current = undefined
    }
  }, [unsentEdits, edited, dirty, saving, uncertain, id, position, base, active, scene, sources, companion, otherEdited])
  const cut = useMemo(() => {
    const removed = removedParagraphs(base.scene, blocks)
    if (companion && otherEdited)
      return removed.concat(removedParagraphs(companion.base.scene, companion.history.frame.scene.blocks))
    return removed
  }, [blocks, base, companion, otherEdited])
  const impact = useMemo(() => draftImpact(base.scene, blocks, scene.choices), [base, blocks, scene.choices])
  const locked =
    closing || !!confirm || !!lineTool || !!remote || !!pairConflict || reviewing || showChanges || !!together || (saving && cut.length > 0)
  const sceneId = base.scene.id
  const insertionTarget = lineTool?.kind === "paste"
    ? [base.scene, companion?.base.scene].find((candidate) => candidate?.id === lineTool.sceneId &&
        (!lineTool.blockId || candidate.blocks.some((b) => b.id === lineTool.blockId)))
    : undefined
  const revision = base.revision
  const source = useMemo(() => ({ id, revision, title: projectTitle }), [id, revision, projectTitle])
  useEffect(() => {
    if (confirm !== "cut") return
    let live = true
    call<CutImpact>("scriptCutImpact", { id, revision, blockIds: cut.map(({ block }) => block.id) })
      .then((impact) => { if (live) showPlacements(impact) })
      .catch((error) => {
        if (!live) return
        cancelPrompt()
        reportSceneError(error)
      })
    return () => { live = false }
  }, [confirm, id, revision, cut])
  const briefRevision = Math.max(revision, rejoined?.locations.get(sceneId)?.revision ?? 0)
  const canFollow = !!account && !scene.omitted
  const readingPoint = useRef<{ input: HTMLElement; top: number } | undefined>(undefined)
  useLayoutEffect(() => {
    const point = readingPoint.current
    readingPoint.current = undefined
    if (!point || document.activeElement !== point.input) return
    const pane = point.input.closest(".page-scroll")
    if (pane) pane.scrollTop += point.input.getBoundingClientRect().top - point.top
  }, [base])
  // A rejected write or receipt check can arrive before the next grant
  // poll. Capture edits from both panes while the writer is still mounted.
  function reportSceneError(error: unknown) {
    if ((error as Failure | undefined)?.code === "forbidden") denied?.()
    fail(error)
  }
  const sync = useSceneFollow({
    id,
    position,
    revision,
    sceneId,
    enabled: canFollow && following,
    stop(error) {
      notify(undefined)
      follow(false)
      reload(true)
      reportSceneError(error)
    },
    paused: locked || saving || otherEdited || !!uncertain || assigning || reserving || !!creating || choosing || !!picking || !!notice?.held,
    receive(change) {
      const next: Content = {
        position: change.position,
        revision: change.revision,
        updatedAt: change.updatedAt,
        scene: change.scene ?? base.scene,
        speakers: change.speakers ?? base.speakers,
      }
      reload(true)
      setCompanion(undefined)
      if (change.scene) {
        const element = document.activeElement
        const focused =
          element instanceof HTMLTextAreaElement || element instanceof HTMLInputElement
            ? element.id.startsWith("scene-write-")
              ? element.id
              : "fields"
            : undefined
        const merged = !change.review && followDraft(base.scene, history, next.scene, focused)
        notify({ previous: base, current: next, author: change.author, held: !merged })
        if (!merged) return
        // A longer paragraph above the caret can reflow several lines.
        if (element instanceof HTMLTextAreaElement && element.closest(".page-scroll"))
          readingPoint.current = { input: element, top: element.getBoundingClientRect().top }
        write(merged)
      }
      setBase(next)
    },
  })

  async function compareBoth(otherId: string) {
    const [main, other] = await Promise.all([latestScene(id, sceneId), latestScene(id, otherId)])
    if (main.revision !== other.revision) throw { code: "conflict" }
    reconcilePair({ main, other })
  }

  async function reviewUpdate() {
    if (!notice?.held || reviewing || saving) return
    checkReview(true)
    fail(undefined)
    try {
      // The room may have advanced while the author was reading the alert.
      // Recheck membership and use the current scene before opening a choice.
      if (otherEdited && companion) {
        await compareBoth(companion.base.scene.id)
        return
      }
      const latest = await checkSavedScene({ id, revision, sceneId, position })
      if (!("review" in latest)) throw { code: "conflict" }
      compare({
        position: latest.position,
        revision: latest.revision,
        updatedAt: latest.updatedAt,
        scene: latest.scene ?? base.scene,
        speakers: latest.speakers ?? base.speakers,
      })
    } catch (problem) {
      reportSceneError(problem)
    } finally {
      checkReview(false)
    }
  }

  // A recovered or merged draft can have speakers absent from the stored scene.
  function cueRequest(revision: number, position: number, draft?: Scene, stack = history) {
    const ids = new Set(cast?.keys())
    for (const block of draft?.blocks ?? []) if (block.speaker) ids.add(block.speaker)
    for (const frames of [stack.past, stack.next]) {
      for (const frame of frames) {
        for (const block of frame.scene.blocks) if (block.speaker) ids.add(block.speaker)
      }
    }
    const target = draft?.id ?? sceneId
    const current = rejoined?.locations.get(target)
    if (current && current.revision > revision) ({ revision, position } = current)
    return {
      id,
      revision,
      view: { kind: "cues", scene: { sceneId: target, position }, include: Array.from(ids) },
    }
  }
  const [roster, updateRoster] = useState(() =>
    cueRequest(
      resumed?.latest.revision ?? revision,
      resumed?.latest.position ?? position,
      resumed || rejoined ? scene : undefined,
    ),
  )

  useEffect(() => {
    let live = true
    report(undefined)
    void call<Person[]>("scriptCharacters", roster)
      .then((people) => {
        if (!live) return
        setCast(new Map(people.map((p) => [p.id, { ...p, description: "" }])))
        prepareScriptEdit(id, roster.revision)
      })
      .catch((error) => {
        if (live) report(error)
      })
    return () => {
      live = false
    }
  }, [id, sceneId, roster, attempt])

  useLayoutEffect(() => {
    if (!journal) return
    // While a write is pending, undoing all the way back to the original
    // text is also an edit if the in-flight revision reaches the database.
    if (edited || saving || uncertain) journal.captureScene(id, projectTitle, base, position, active, scene, sources)
    else void journal.clear()
  }, [journal, id, projectTitle, base, position, active, scene, sources, edited, saving, uncertain])

  useLayoutEffect(() => {
    if (!otherJournal) return
    if (companion && (otherEdited || ((saving || uncertain) && pendingOther.current))) {
      const { base, history } = companion
      otherJournal.captureScene(id, projectTitle, base, base.position, history.frame.active, history.frame.scene, companion.sources)
    } else void otherJournal.clear()
  }, [otherJournal, companion, id, projectTitle, otherEdited, saving, uncertain])

  useEffect(() => {
    if (!journal) return
    const flush = () => {
      if (document.hidden) {
        void journal.commit()
        void otherJournal?.commit()
      }
    }
    document.addEventListener("visibilitychange", flush)
    return () => document.removeEventListener("visibilitychange", flush)
  }, [journal, otherJournal])
  useEffect(() => {
    if (!dirty && !saving && !closing) return
    function guard(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !saving && !locked && !creating && !assigning) ask("exit")
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [dirty, saving, locked, closing, creating, assigning])

  function go(id: string, offset?: number) {
    caret.current = { id, offset }
    write((h) => ({ ...h, frame: { ...h.frame, active: id }, group: undefined }))
  }
  function edit(next: Scene, target = active, group?: string) {
    if (locked) return
    write((h) => change(h, { scene: next, active: target }, group))
  }
  function replace(i: number, b: Block, typing = false) {
    const next = [...blocks]
    next[i] = b
    if (!typing) caret.current = { id: b.id }
    edit({ ...scene, blocks: next }, b.id, typing ? "text/" + b.id : undefined)
  }
  function undo(redo = false) {
    if (locked || uncertain?.cut || !focusedHistory) return
    if (inOther && companion) {
      const next = travel(companion.history, redo)
      if (next !== companion.history) setCompanion({ ...companion, history: next })
      return
    }
    const next = travel(history, redo)
    if (history === next) return
    if (next.frame.scene.choices === scene.choices ||
      !document.activeElement?.closest(".sw-choice, .rsheet-choice"))
      caret.current = { id: next.frame.active }
    write(next)
  }
  function insert(at: number, kind: Kind) {
    const next = [...blocks]
    const speaker = kind === "dialogue" && cast ? speakerAfter(scene, at, cast) : ""
    const b = makeBlock(kind, "", speaker)
    next.splice(at + 1, 0, b)
    caret.current = { id: b.id, offset: 0 }
    edit({ ...scene, blocks: next }, b.id)
  }
  function remove(i: number) {
    const next = blocks.filter((_, j) => i !== j)
    const target = next[Math.max(i - 1, 0)]?.id ?? ""
    caret.current = { id: target }
    edit({ ...scene, blocks: next }, target)
  }
  function move(delta: number) {
    const next = [...blocks]
    next.splice(index, 1)
    next.splice(index + delta, 0, line)
    caret.current = { id: active }
    edit({ ...scene, blocks: next })
  }
  function fixed(i: number) {
    return fixedParagraph(scene, layout, i)
  }
  function convert(i: number, kind: Kind) {
    const next = changeKind(scene, layout, cast ?? new Map(), i, kind)
    if (next) replace(i, next.blocks[i])
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>, i: number) {
    if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229 || e.shiftKey) return
    const b = blocks[i]
    const { selectionStart: start, selectionEnd: end } = e.currentTarget
    if (e.altKey && ["ArrowUp", "ArrowDown"].includes(e.key)) {
      const delta = e.key === "ArrowUp" ? -1 : 1
      if (blocks[i + delta]) move(delta)
    } else if (e.altKey) return
    else if (
      b.kind === "dialogue" &&
      (e.key === "F2" || ((e.ctrlKey || e.metaKey) && e.key === "2")) &&
      cast
    ) {
      cueSelection.current = { id: b.id, start, end, direction: e.currentTarget.selectionDirection }
      pick({ index: i, anchor: e.currentTarget })
    } else if ((e.ctrlKey || e.metaKey) && /^[1-4]$/.test(e.key))
      convert(i, paragraphKinds[Number(e.key) - 1])
    else if (e.ctrlKey || e.metaKey) return
    else if (e.key === "Tab" && !fixed(i))
      convert(i, paragraphKinds[(paragraphKinds.indexOf(b.kind) + 1) % 4])
    else if (e.key === "Enter") {
      const next = editLine(scene, layout, cast ?? new Map(), i, { start, end })
      if (next) {
        caret.current = { id: next.active, offset: next.offset }
        edit({ ...scene, blocks: next.blocks }, next.active)
      }
    } else if (e.key === "Backspace" && !b.text && blocks.length > 1) remove(i)
    else if (e.key === "ArrowUp" && !end && i) go(blocks[i - 1].id)
    else if (e.key === "ArrowDown" && start === b.text.length && blocks[i + 1]) go(blocks[i + 1].id, 0)
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  // Keep the handler identity stable. Typing should only update the line
  // that changed, even when the scene contains hundreds of other textareas.
  const handlers = {
    tools: openLine,
    split(blockId: string) {
      if (!search || stepLocked || active !== blockId || !canSplitAfter(blocks, index, layout)) return
      // The menu item unmounts when the preview opens. On cancel, restore
      // the original selection once both the prompt and the preview close.
      caret.current = { id: blockId }
      if (place.current?.blockId === blockId) cueSelection.current = { ...place.current, id: blockId }
      inspectLine({ kind: "split", blockId })
      if (dirty) ask("line")
    },
    field(k: "title" | "synopsis" | "notes", value: string) {
      edit({ ...scene, [k]: value }, active, k)
    },
    key,
    pick,
    select(i: number) {
      const target = blocks[i].id
      if (target !== active) write((h) => ({ ...h, frame: { ...h.frame, active: target }, group: undefined }))
    },
    text(i: number, text: string) {
      replace(i, { ...blocks[i], ...reword(blocks[i], text) }, true)
    },
  }
  const actions = useRef(handlers)
  useLayoutEffect(() => {
    actions.current = handlers
  })
  useLayoutEffect(() => {
    const target = caret.current
    if (!target || locked || picking || creating) return
    caret.current = undefined
    const input = target.id
      ? document.getElementById("scene-write-" + target.id)
      : inCard
        ? addAction.current
        : document.querySelector(".scene-writer .manuscript textarea.slug")
    if (!(input instanceof HTMLElement)) return
    const selection = cueSelection.current
    cueSelection.current = undefined
    const restore = () => {
      input.focus({ preventScroll: true })
      if (!(input instanceof HTMLTextAreaElement)) return
      const offset = target.offset ?? input.value.length
      if (selection?.id === target.id)
        input.setSelectionRange(caretOffset(input.value, selection.start), caretOffset(input.value, selection.end), selection.direction)
      else input.setSelectionRange(offset, offset)
    }
    restore()
    if (selection) {
      // A nested modal can release its focus scope after this layout pass.
      // Cancel the retry if the writer has already moved on.
      const events = new AbortController()
      const cancel = () => events.abort()
      const options = { capture: true, signal: events.signal }
      window.addEventListener("pointerdown", cancel, options)
      window.addEventListener("keydown", cancel, options)
      // The speaker picker keeps the manuscript inert until React finishes
      // cleanup. Reclaim lost focus before the enclosing dialog's next frame
      // can send it back to the previously edited paragraph.
      queueMicrotask(() => {
        if (!events.signal.aborted && input.isConnected && document.activeElement === document.body) restore()
      })
      requestAnimationFrame(() => {
        if (events.signal.aborted) return
        events.abort()
        // A writer can already have focused the other pane before this
        // frame, including through an assistive or programmatic action.
        const focused = document.activeElement
        if (!input.isConnected || focused === input) return
        if (focused?.matches("textarea, input, [contenteditable=true]") && input.closest(".sw-root")?.contains(focused))
          return
        restore()
      })
    }
    const paragraph = input.closest(".paragraph") ?? input
    paragraph.scrollIntoView({ block: selection ? "center" : "nearest" })
  })

  function accept(sent: SentScene, receipt: PairedReceipt) {
    const { companion: second, ...primary } = receipt
    if (sent.other && (!second || second.scene.id !== sent.other.scene.id || second.revision !== receipt.revision))
      throw new Error("Missing companion receipt")
    const other = sent.other
    inFlight.current = undefined
    setCompanion((latest) => {
      if (!latest) return
      if (other && second) {
        return {
          base: { ...second, position: second.position ?? other.position },
          history: acceptWording(latest.history, other.scene, second.scene),
          sources: afterSceneSave(latest.sources ?? new Map(), latest.base.scene, second.scene,
            { revision: latest.base.revision, position: latest.base.position }, latest.history),
        }
      }
      // A local single-scene save cannot change another scene, whereas
      // reconciliation may have brought in a peer's different version.
      if (receipt.reconciledFrom) return
      return { ...latest, base: { ...latest.base, revision: receipt.revision, updatedAt: receipt.updatedAt } }
    })
    // Only an uninterrupted local write can advance the untouched scenes.
    retain((prior) => prior?.revision === base.revision &&
      receipt.revision === base.revision + 1 && !receipt.reconciledFrom
      ? { ...prior, revision: receipt.revision } : undefined)
    setBase({ ...primary, position: primary.position ?? position })
    acknowledge(primary)
    notify(undefined)
    reload(false)
    // A late receipt must not replace text entered since Ctrl+S. A cut
    // becomes reversible only when the server confirms the save.
    rememberSources((previous) =>
      afterSceneSave(previous, base.scene, receipt.scene, { revision: base.revision, position }, history),
    )
    write((h) => acceptWording(h, sent.scene, receipt.scene))
  }

  async function resolveSave(sent: SentScene) {
    // The original request may still be in transit. Only the server can
    // distinguish a committed save from one it can still cancel.
    try {
      const result = await call<{ saved: true; receipt: Receipt } | { saved: false }>(
        "checkScriptSceneSave",
        { id, sceneId, revision, position, attempt: sent.attempt },
      )
      if (result.saved) {
        const other = sent.other
        if (other) {
          const second = await call<{ saved: true; receipt: Receipt } | { saved: false }>(
            "checkScriptSceneSave",
            { id, sceneId: other.scene.id, revision, position: other.position, attempt: other.attempt },
          )
          if (!second.saved) throw new Error("Companion save is unconfirmed")
          accept(sent, { ...result.receipt, companion: second.receipt })
        } else accept(sent, result.receipt)
        // A peer may have advanced the script after this particular receipt.
        reload(true)
      } else if (result.saved === false) {
        missed(true)
      } else throw new Error("Invalid scene save result")
      inFlight.current = undefined
      unconfirmed(undefined)
    } catch (error) {
      unconfirmed(sent)
      if ((error as Failure)?.code === "forbidden") reportSceneError(error)
    }
  }

  function sourcesForSave(draft: Scene, origins?: ParagraphSources) {
    return restoredSources(draft, origins, (revision) =>
      call<SavedReference>("referenceRead", { id, kind: "scene", targetId: draft.id, revision }))
  }
  async function submit(allowCut = false, fromToolbar = false) {
    if (saving || remote || pairConflict) return
    if (uncertain) {
      wait(true)
      fail(undefined)
      try {
        await resolveSave(uncertain)
      } finally {
        wait(false)
      }
      return
    }
    if (!dirty || !scene.title.trim()) return
    if (notice?.held) return reviewUpdate()
    if (cut.length && !allowCut) {
      showPlacements(undefined)
      ask("cut")
      return
    }
    if (allowCut && !placements) return
    // Save becomes disabled, so neither the toolbar nor the deletion
    // dialog can own focus. Keyboard saves leave the active field alone.
    if ((allowCut || fromToolbar) && !inOther) {
      caret.current = { id: active }
      if (place.current?.blockId === active) cueSelection.current = { ...place.current, id: active }
    }
    ask(undefined)
    const number = ++sequence.current
    const other = companion && otherEdited ? {
      scene: companion.history.frame.scene,
      position: companion.base.position,
      attempt: { editor: otherEditor, number },
    } : undefined
    const sent = { scene, cut: !!cut.length, attempt: { editor, number }, other }
    pairPending(!!other)
    pendingOther.current = other?.scene
    pending.current = scene
    wait(true)
    fail(undefined)
    missed(false)
    try {
      // Persist the current checkpoint before the database lock is taken.
      // A failed journal must never prevent an ordinary save.
      if (journal) await Promise.all([journal.commit(), otherJournal?.commit()])
      const payload = {
        ...scenePayload(id, position, revision, base.scene, scene, await sourcesForSave(scene, sources)),
        updateLinks: allowCut || sources.size ? true : undefined,
        attempt: desktop ? undefined : sent.attempt,
        companion: other && companion ? {
          ...scenePayload(id, other.position, revision, companion.base.scene, other.scene,
            await sourcesForSave(other.scene, companion.sources)),
          updateLinks: allowCut || companion.sources?.size ? true : undefined,
          attempt: desktop ? undefined : other.attempt,
        } : undefined,
      }
      // A failed history read has no pending write to recover.
      inFlight.current = sent
      const receipt = await call<PairedReceipt>("saveScriptScene", payload)
      accept(sent, receipt)
    } catch (error) {
      inspectLine(undefined)
      const code = (error as Failure)?.code
      if (inFlight.current === sent && !desktop && (error instanceof Error || !code || code === "storage")) {
        await resolveSave(sent)
        return
      }
      inFlight.current = undefined
      if (code !== "conflict") {
        reportSceneError(error)
        return
      }
      reload(true)
      try {
        if (other) await compareBoth(other.scene.id)
        else compare(await latestScene(id, sceneId))
      } catch (problem) {
        reportSceneError(problem)
      }
    } finally {
      wait(false)
    }
  }
  function insertScript() {
    if (!search || stepLocked) return
    const target = inOther && companion ? companion.history.frame : history.frame
    inspectLine({ kind: "paste", sceneId: target.scene.id, blockId: target.active })
    if (dirty) ask("line")
  }
  function findText(replace: boolean) {
    if (!search || locked || saving || uncertain || notice?.held) return
    // Keep the initiating pane as the current scene through the save dialog.
    inspectLine({ kind: "find", replace, sceneId: inOther && alongside ? alongside.id : sceneId })
    if (dirty) ask("line")
  }
  function openMatch(match: Hit) {
    if (match.kind === "block" && match.field === "text" && match.sceneId === sceneId) {
      cueSelection.current = { id: match.id, start: match.start, end: match.end, direction: "forward" }
      go(match.id)
      inspectLine(undefined)
    } else {
      void exit(false, { match, revision })
    }
  }
  function openLine(kind: LineTool, lineId: string, owner = sceneId, origin?: PositionedScene) {
    if (locked || saving || uncertain || notice?.held || scene.omitted) return
    const source = companion?.base.scene.id === owner ? companion.base : origin
    const index = owner === sceneId ? position : source?.revision === revision ? source.position : undefined
    if (index === undefined) return
    inspectLine({ kind, lineId, sceneId: owner, position: index })
    if (dirty) ask("line")
  }
  function cancelPrompt() {
    advance(undefined)
    ask(undefined)
    inspectLine(undefined)
  }
  function lineSaved(origin: PositionedScene, receipt: PositionedScene & SavedParagraph) {
    if (receipt.id !== id || receipt.scene.id !== origin.scene.id || receipt.position !== origin.position ||
      origin.revision !== revision || receipt.revision !== revision + 1) {
      reload(true)
      throw { code: "conflict" }
    }
    const version = { revision: receipt.revision, updatedAt: receipt.updatedAt }
    const main = receipt.scene.id === sceneId
    const primary = main ? receipt : { ...base, id, position, ...version }
    if (main) {
      write((h) => adoptWording(h, receipt.scene))
      setCompanion((c) => c && { ...c, base: { ...c.base, ...version } })
    } else {
      const current = companion?.base.scene.id === origin.scene.id ? companion : openCompanion(origin)
      if (current !== companion) retain(rememberOther)
      setCompanion({ ...current, base: receipt, history: adoptWording(current.history, receipt.scene) })
    }
    retain((prior) => prior?.revision === revision ? { ...prior, revision: receipt.revision } : undefined)
    setBase(primary)
    acknowledge(primary)
    fail(undefined)
    notify(undefined)
    reload(false)
  }
  function jumpToLine(target: Scene, lineId: string) {
    inspectLine(undefined)
    if (target.id === sceneId) {
      if (scene.choices.some((c) => c.id === lineId)) jumpChoice({ id: lineId })
      else go(lineId)
      return
    }
    const choice = target.choices.some((c) => c.id === lineId)
    references?.set((s) => openReference(s, {
      kind: choice ? "choice" : "block", targetId: lineId, title: target.title,
    }))
  }
  function editReference(field: Wording, text: string) {
    if (typeof field === "string") {
      const value = field === "heading" ? text.replace(/[\r\n]+/g, " ") : text
      edit({ ...scene, [field]: value }, active, field)
    } else if (field.kind === "block") {
      const i = blocks.findIndex((b) => b.id === field.targetId)
      if (i >= 0) handlers.text(i, text)
    } else {
      write((h) => writeAlongside(h, field, text))
    }
  }

  // Keep the existing shared history budget even when several different
  // references take turns in the second pane during one writing session.
  function rememberOther(prior?: WritingTimeline) {
    if (!companion || otherEdited || companion.base.revision !== revision) return prior
    return rememberScene(prior, { id, revision, history: companion.history, sources: companion.sources }, revision)
  }

  function openCompanion(origin: PositionedScene): Companion {
    const prior = sceneHistory(timeline, origin.scene.id)
    return {
      base: origin,
      history: reopenHistory(prior, id, revision, origin.scene),
      sources: prior?.revision === origin.revision ? prior.sources : undefined,
    }
  }

  // A reopened reference can have undo steps before its first keystroke.
  function focusReference(origin: PositionedScene) {
    if (locked || saving || uncertain || otherEdited || origin.revision !== revision) return
    const incoming = openCompanion(origin)
    if (incoming.history.past.length || incoming.history.next.length) {
      retain(rememberOther)
      setCompanion(incoming)
    }
  }

  function updateOther(origin: PositionedScene | undefined, apply: (h: Companion["history"]) => Companion["history"]) {
    if (locked || (origin && origin.revision !== revision)) return
    if (origin && companion && origin.scene.id !== companion.base.scene.id && !saving && !uncertain)
      retain(rememberOther)
    setCompanion((previous) => {
      const existing = previous && (!origin || previous.base.scene.id === origin.scene.id)
      if (!existing && (!origin || changedCompanion(previous) || saving || uncertain)) return previous
      const draft = existing ? previous : origin && openCompanion(origin)
      if (!draft) return previous
      return { ...draft, history: apply(draft.history) }
    })
  }
  function editOther(origin: PositionedScene | undefined, field: Wording, text: string) {
    updateOther(origin, (h) => writeAlongside(h, field, text))
  }
  function restructure(origin: PositionedScene | undefined, source: Scene, next: LineEdit) {
    if (locked || saving || uncertain || notice?.held) return
    const apply = (h: Companion["history"]) => {
      if (h.frame.scene.id !== source.id || !sameDraft(h.frame.scene, source)) return h
      return change(h, { scene: { ...h.frame.scene, blocks: next.blocks }, active: next.active })
    }
    const person = next.person
    if (person) setCast((old) => new Map(old).set(person.id, person))
    if (source.id === sceneId) write(apply)
    else updateOther(origin, apply)
  }
  function showOther() {
    if (!references || !alongside) return
    references.set((s) => openReference(s, { kind: "scene", targetId: alongside.id, title: alongside.title }))
  }

  function mainView(tab: ReferenceTab, swap: boolean, target?: Scene, origin?: PositionedScene) {
    if (tab.revision || locked || saving || uncertain || reserving) return
    if (tab.kind === "character") {
      // Returning from the profile must not collapse a selected search hit.
      if (place.current?.blockId === active) cueSelection.current = { ...place.current, id: active }
      create({ initial: tab.targetId, line: active })
      return
    }
    if (tab.kind === "objective" || tab.kind === "stage") {
      if (dirty || swap || notice?.held) return
      return void exit(false, {
        reference: {
          initial: "objectives",
          objective: tab.kind === "stage" ? { stageId: tab.targetId } : { id: tab.targetId },
        },
      })
    }
    if (tab.kind === "entry" || tab.kind === "location" || tab.kind === "fact" || tab.kind === "event" || tab.kind === "variable" || tab.kind === "element") {
      if (dirty || swap || notice?.held) return
      return void exit(false, {
        reference: {
          initial: tab.kind === "element" ? "breakdown" :
            tab.kind === "variable" ? "variables" : tab.kind === "event" ? "chronology" : tab.kind === "fact" ? "knowledge"
            : tab.kind === "entry" ? "world" : "locations",
          targetId: tab.targetId,
        },
      })
    }
    if (!target || target.omitted) return
    const blockId = tab.kind === "block" ? tab.targetId : ""
    if (target.id === sceneId) {
      if (blockId) go(blockId)
      return
    }
    if (!dirty) return void exit(false, { sceneId: target.id, blockId, swap: swap ? tab : undefined })
    if (!swap || !references || notice?.held || !ownsReference(target, tab)) return
    const incoming = companion?.base.scene.id === target.id
      ? companion
      : !otherEdited && origin?.scene.id === target.id && openCompanion(origin)
    if (!incoming || incoming.base.revision !== revision) return
    const { frame } = incoming.history
    const lineId = blockId || frame.active
    const selection = incoming.place
    caret.current = { id: lineId }
    cueSelection.current = selection?.blockId === lineId ? { ...selection, id: lineId } : undefined
    focusOther(false)
    follow(false)
    notify(undefined)
    if (incoming !== companion) retain(rememberOther)
    flip(!flipped)
    setCompanion({ base: { ...base, position }, history: { ...history, group: undefined }, sources, place: place.current })
    setBase(incoming.base)
    write({ ...incoming.history, group: undefined, frame: { ...frame, active: lineId } })
    rememberSources(incoming.sources ?? new Map())
    updateRoster(cueRequest(revision, incoming.base.position, frame.scene, incoming.history))
    references.set((s) => openReference(closeReference(s, tabKey(tab)), {
      kind: "scene", targetId: scene.id, title: scene.title,
    }))
  }

  async function exit(keep = false, destination?: Destination, scheduleIndex?: number) {
    if (closing) return
    if (journal) {
      leaving(true)
      if (keep && edited) journal.captureScene(id, projectTitle, base, position, active, scene, sources)
      if (keep && otherEdited && companion) {
        const { base, history } = companion
        otherJournal?.captureScene(id, projectTitle, base, base.position, history.frame.active, history.frame.scene, companion.sources)
      }
      const results = await Promise.all([
        keep && edited ? journal.keep() : journal.clear(),
        keep && otherEdited ? otherJournal?.keep() : otherJournal?.clear(),
      ])
      const done = results.every((ok) => ok !== false)
      // Don't confirm discarding unsaved work when the local file remains.
      // A failed cleanup must still allow a saved scene to close.
      if (!done && dirty) {
        leaving(false)
        ask(undefined)
        return
      }
    }
    let undo = timeline?.revision === revision ? timeline : undefined
    if (refresh || (dirty && saved)) undo = undefined
    else if (!dirty) {
      if (history.past.length || history.next.length)
        undo = rememberScene(undo, { id, revision, history, sources }, revision)
      undo = rememberOther(undo)
    }
    close({ receipt: saved, target: active, refresh, position: place.current, undo, destination,
      visible: base.scene, version: revision, scheduleIndex })
  }
  const stepLocked = locked || saving || !!uncertain || !!creating || choosing || !!picking ||
    assigning || reserving || !!notice?.held
  function moveInSet(index: number) {
    if (!schedule || stepLocked || index === schedule.index || !schedule.rows[index]) return
    if (dirty) {
      advance(index)
      ask("step")
    } else void exit(false, undefined, index)
  }
  function tagPassage(response = false) {
    if (!search || stepLocked || inOther || !line) return
    const input = document.getElementById("scene-write-" + line.id)
    const request: WorldView = response
      ? { initial: "rsTitle", responseLines: [line.id] }
      : { initial: "breakdown", blockId: line.id }
    if (!response && input instanceof HTMLTextAreaElement && input.value === line.text) {
      const start = input.selectionStart, end = input.selectionEnd
      const tag = { sceneId, blockId: line.id, start, quote: line.text.slice(start, end) }
      if (validTagAnchor(tag)) {
        request.tag = tag
        place.current = { sceneId, blockId: line.id, start, end, direction: input.selectionDirection }
      }
    }
    if (dirty) {
      advance(request)
      ask("tag")
    } else void exit(false, { reference: request })
  }
  // Wait for the confirmed save, including any paragraph removal review.
  // A conflict or typing that overtakes the save must keep this scene open.
  useEffect(() => {
    if (pendingVisit === undefined || confirm || saving || closing) return
    advance(undefined)
    if (dirty || stepLocked || issue) return
    if (typeof pendingVisit === "number") void exit(false, undefined, pendingVisit)
    else void exit(false, { reference: pendingVisit })
  }, [pendingVisit, confirm, saving, closing, dirty, stepLocked, issue])
  function dismiss() {
    if (
      saving ||
      picking ||
      closing ||
      creating ||
      choosing ||
      assigning ||
      reserving ||
      reviewing ||
      showChanges ||
      together
    )
      return
    if (confirm) cancelPrompt()
    else if (lineTool) return
    else if (pairConflict) reconcilePair(undefined)
    else if (remote) compare(undefined)
    else if (dirty) ask("exit")
    else void exit()
  }
  const toolbarKeys = useToolbarKeys()
  function hotkey(e: KeyboardEvent) {
    if (locked || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return
    if (inCard && e.key === "Escape") {
      e.stopPropagation()
      e.preventDefault()
      dismiss()
      return
    }
    if (schedule && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey &&
        (e.key === "PageUp" || e.key === "PageDown")) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) moveInSet(schedule.index + (e.key === "PageUp" ? -1 : 1))
      return
    }
    if (search && (e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.key.toLowerCase() === "t" &&
        e.target instanceof HTMLTextAreaElement && e.target.id === "scene-write-" + active) {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) tagPassage()
      return
    }
    if (search && (e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.key.toLowerCase() === "v") {
      e.preventDefault()
      e.stopPropagation()
      if (!e.repeat) insertScript()
      return
    }
    toolbarKeys.handle(e)
    if ((!e.ctrlKey && !e.metaKey) || e.altKey) return
    const key = e.key.toLowerCase()
    const command = findShortcut(e)
    if (search && command) {
      showCard(false)
      if (!e.repeat) findText(command === "replace")
    } else if (references && !e.shiftKey && (key === "\\" || e.code === "Backslash")) {
      showCard(false)
      if (!e.repeat) toggleReferences()
    } else if (e.shiftKey && key === "l") {
      const row = (e.target as Element).closest<HTMLElement>(".sw-center [data-alt-id]")
      if (!row?.dataset.altId) return
      if (!e.repeat) openLine("alternates", row.dataset.altId)
    } else if (key === "s") {
      if (!e.repeat) void submit()
    } else if (key === "z" || key === "y") undo(key === "y" || e.shiftKey)
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  async function backup(source = scene, speakers = base.speakers) {
    try {
      await download(
        source.title,
        "txt",
        [
          source.title,
          source.heading,
          source.synopsis,
          ...source.blocks.map((b) => {
            const name = cast?.get(b.speaker)?.name || speakers[b.speaker] || b.speaker
            return (name ? name.toUpperCase() + "\n" : "") + b.text
          }),
          ...source.choices.map((choice, i) => t("choiceLabel") + " " + (i + 1) + "\n" + choice.label),
          source.notes,
        ].join("\n\n"),
      )
    } catch (error) {
      fail(error)
    }
  }
  const KindIcon = line && symbols[line.kind]
  // Keep the same editor instance and recovery token when switching layouts.
  // Longer error and recovery messages belong in the full writer.
  useLayoutEffect(() => {
    if (inCard && (issue || uncertain || notSaved || journalProblem || castError)) showCard(false)
  }, [inCard, issue, uncertain, notSaved, journalProblem, castError])
  if (inCard) {
    const expand = (blockId: string) => {
      if (place.current?.blockId === blockId) cueSelection.current = { ...place.current, id: blockId }
      showCard(false)
      go(blockId)
    }
    return (
      <>
        <section
          className="sw-card"
          aria-label={t("pgWrite") + " · " + scene.title}
          inert={locked}
          onKeyDownCapture={hotkey}
        >
          <div className="graph-script-tools">
            <Icon label={t("read")} disabled={saving} run={dismiss}><BookOpen /></Icon>
            <Icon label={t("undo")} disabled={!history.past.length} run={() => undo()}><Undo2 /></Icon>
            <Icon label={t("redo")} disabled={!history.next.length} run={() => undo(true)}><Redo2 /></Icon>
            <span className="spacer" />
            <span className="ellipsis" role="status">
              {saving ? t("saving") : dirty ? t("unsaved") : t("revision") + " " + revision}
            </span>
            <Icon
              ref={saveShortcut}
              label={t("save")}
              disabled={saving || !dirty || !scene.title.trim()}
              run={() => void submit(false, true)}
            >
              {saving ? <Spinner size="sm" aria-hidden /> : <Save />}
            </Icon>
            <Icon label={t("pgWrite")} run={() => expand(active)}><ArrowUpRight /></Icon>
          </div>
          <div className="graph-script-lines">
            <Windowed
              items={blocks}
              size={32}
              label={t("lines")}
              cursor={{ index: Math.max(0, index), select: (first) => go(first.id, 0) }}
            >
              {(block, i) => (
                <Paragraph
                  key={block.id}
                  block={block}
                  index={i}
                  selected={block.id === active}
                  actions={actions}
                  ready={!!cast}
                  person={cast?.get(block.speaker)}
                  fallback={base.speakers[block.speaker]}
                  expand={expand}
                />
              )}
            </Windowed>
            {!blocks.length && <small>{t("emptyScene")}</small>}
          </div>
          <div className="graph-script-tools sw-card-add">
            {(["action", "dialogue"] as const).map((kind) => (
              <Button
                key={kind}
                ref={kind === "action" ? addAction : undefined}
                size="sm"
                variant="ghost"
                aria-label={t("add") + " · " + t(kind)}
                onPress={() => insert(blocks.length - 1, kind)}
              >
                <Plus />
                <span className="ellipsis">{t(kind)}</span>
              </Button>
            ))}
          </div>
        </section>
        {overlays()}
      </>
    )
  }
  return (
    <Modal.Backdrop
      className="scene-writer-layer"
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={saving || choosing || !!picking || !!creating || assigning || reserving}
      onOpenChange={(open) => {
        if (!open) dismiss()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="scene-writer" aria-label={t("pgWrite")}>
          <div className="sw-root" onFocusCapture={(event) => {
            toolbarKeys.remember(event)
            const target = event.target as HTMLElement
            if (target.closest(".page-scroll, .sw-main > aside, .reference-pane"))
              focusOther(!!target.closest(".reference-pane[data-companion]"))
          }} onKeyDownCapture={hotkey} inert={locked}>
            <header className="row sw-head">
              <Icon label={schedule?.path ? t("pgBrowse") : schedule ? t("back") + " · " + t("axTitle") : fromMap ? t("back") + " · " + t("map") : t("pgBrowse")} disabled={saving} run={dismiss}>
                <ArrowLeft />
              </Icon>
              <span className="sw-number">{scene.productionNumber || position + 1}</span>
              <strong className="ellipsis" title={scene.title}>{scene.title || t("siScene")}</strong>
              <small>
                {t("revision")} {revision}
              </small>
              {saved?.reconciledFrom && saved.revision === revision && <SceneUpdates />}
              <div className="spacer" />
              {canFollow && (
                <FollowToggle
                  enabled={following}
                  toggle={() => {
                    if (following) notify(undefined)
                    follow(!following)
                  }}
                />
              )}
              <span className="sw-state" role="status">
                {saving ? (
                  t("saving")
                ) : uncertain ? (
                  t("swUnverified")
                ) : dirty ? (
                  t("unsaved")
                ) : (
                  <>
                    <Check size={14} />
                    {t("saved")}
                  </>
                )}
              </span>
              <Icon label={t("undo")} disabled={!focusedHistory?.past.length || uncertain?.cut} run={() => undo()}>
                <Undo2 />
              </Icon>
              <Icon label={t("redo")} disabled={!focusedHistory?.next.length || uncertain?.cut} run={() => undo(true)}>
                <Redo2 />
              </Icon>
              <Tooltip delay={500}>
                <Button
                  size="sm"
                  className="sw-save"
                  ref={saveShortcut}
                  aria-label={t("save")}
                  isDisabled={saving || !!uncertain || !dirty || !scene.title.trim()}
                  onPress={() => void submit(false, true)}
                >
                  {saving ? <Spinner size="sm" /> : <Save size={15} />}
                  <span className="sw-save-label">{t("save")}</span>
                </Button>
                <Tooltip.Content>{t("save")}</Tooltip.Content>
              </Tooltip>
              <Kbd variant="light" aria-hidden="true">{keys.save}</Kbd>
              {references && (
                <Button variant="ghost" size="sm" isIconOnly
                  aria-label={t("refToggle")} aria-pressed={split} isDisabled={reserving}
                  onPress={toggleReferences}>
                  <Columns2 size={17} />
                </Button>
              )}
              <Button
                variant="ghost"
                size="sm"
                isIconOnly
                aria-label={t("inspector")}
                aria-pressed={details}
                onPress={() => {
                  if (split) references?.set((s) => ({...s, shown: false}))
                  if (drawer === undefined) dock(split || !docked)
                  else toggle(split || !drawer)
                }}
              >
                <PanelRight size={17} />
              </Button>
            </header>
            {schedule && <ScheduleBar step={schedule} move={moveInSet} disabled={stepLocked} />}
            <div className="sw-main">
              {routes && references && (
                <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                  <SceneConnections
                    id={id}
                    revision={revision}
                    scene={scene}
                    route={route.sceneId === sceneId ? route.focus : { offset: 0 }}
                    jump={(focus) => track({ sceneId, focus })}
                    modal={routes === "modal"}
                    close={() => showRoutes(undefined)}
                    denied={denied}
                    alongside={(peer) => {
                      showRoutes(undefined)
                      references.set((state) =>
                        openReference(state, {
                          kind: "scene",
                          targetId: peer.id,
                          title: peer.title,
                        }),
                      )
                    }}
                    showChoice={(id) => {
                      if (routes === "modal") showRoutes(undefined)
                      jumpChoice({ id })
                    }}
                  />
                </Suspense>
              )}
              <div className="sw-center" ref={center}>
                <Toolbar className="row sw-tools st-bar" aria-label={t("stBar")} aria-keyshortcuts="Alt+F10">
                  {line && (
                    <Menu
                      label={t("block")}
                      valueLabel={t(line.kind)}
                      items={paragraphKinds.map((id) => {
                        const Symbol = symbols[id]
                        return {
                          id,
                          label: t(id),
                          icon: <Symbol />,
                          disabled: fixed(index) || line.kind === id,
                        }
                      })}
                      select={(v) => convert(index, v as Kind)}
                    >
                      <KindIcon size={15} />
                      <span className="ellipsis">{t(line.kind)}</span>
                      <ChevronDown size={13} />
                    </Menu>
                  )}
                  <Menu
                    label={t("paragraph")}
                    items={[
                      ...paragraphKinds.map((id) => {
                        const Symbol = symbols[id]
                        return { id, label: t(id), icon: <Symbol /> }
                      }),
                      ...(search ? [{ id: "paste", label: t("pasteScript"), icon: <ClipboardPaste />, disabled: stepLocked }] : []),
                    ]}
                    select={(v) => v === "paste" ? insertScript() : insert(index, v as Kind)}
                  >
                    <Plus size={16} />
                    <span className="sw-add-label">{t("paragraph")}</span>
                    <ChevronDown size={13} />
                  </Menu>
                  {canFollow && line && (
                    <Button
                      variant="ghost"
                      size="sm"
                      className="wt-launch"
                      aria-label={t("wtTitle")}
                      isDisabled={saving || !!uncertain}
                      onPress={() => {
                        shareLine({
                          id,
                          sceneId,
                          revision,
                          position,
                          lineId: line.id,
                          line: index + 1,
                          text: line.text,
                          title: scene.title,
                        })
                      }}
                    >
                      <UsersRound size={15} />
                      <span>{t("wtTitle")}</span>
                    </Button>
                  )}
                  <div className="spacer" />
                  {references && (
                    <Tooltip delay={500}>
                      <Button
                        variant="ghost"
                        size="sm"
                        isIconOnly
                        aria-label={t("gmDirect")}
                        aria-pressed={!!routes}
                        isDisabled={reserving}
                        onPress={() => showRoutes(routes ? undefined : innerWidth >= 1200 ? "panel" : "modal")}
                      >
                        <Network size={16} />
                      </Button>
                      <Tooltip.Content>{t("gmDirect")}</Tooltip.Content>
                    </Tooltip>
                  )}
                  {search && line?.kind === "dialogue" && (
                    <Icon label={t("rsLink")} disabled={stepLocked || inOther} run={() => tagPassage(true)}>
                      <Radio />
                    </Icon>
                  )}
                  {search && (
                    <Icon label={t("bdTagLine")} disabled={stepLocked || inOther || !line} run={() => tagPassage()}>
                      <Tags />
                    </Icon>
                  )}
                  {search && (
                    <Icon label={t("projectSearch")} disabled={saving || !!uncertain || !!notice?.held} run={() => findText(false)}>
                      <Search />
                    </Icon>
                  )}
                  <Icon label={t("up")} disabled={index <= 0} run={() => move(-1)}>
                    <ArrowUp />
                  </Icon>
                  <Icon label={t("down")} disabled={!line || index === blocks.length - 1} run={() => move(1)}>
                    <ArrowDown />
                  </Icon>
                  <Icon label={t("delete")} disabled={!line} run={() => remove(index)}>
                    <Trash2 />
                  </Icon>
                </Toolbar>
                {(journalProblem || otherProblem) && (
                  <div role="alert" className="row sw-error">
                    {t("drUnavailable")}
                  </div>
                )}
                {(uncertain || (notSaved && dirty)) && (
                  <Alert status="warning" role="alert" className="sw-save-notice">
                    <Alert.Indicator aria-hidden="true" />
                    <Alert.Content>
                      <Alert.Description>{t(uncertain ? "swUnconfirmed" : "swNotSaved")}</Alert.Description>
                    </Alert.Content>
                    {uncertain && (
                      <Button size="sm" variant="secondary" isDisabled={saving} onPress={() => void submit()}>
                        {t("swCheckSave")}
                      </Button>
                    )}
                  </Alert>
                )}
                {!!(issue || castError) && (
                  <div role="alert" className="row sw-error">
                    <span>{failure(t, issue || castError)}</span>
                    {!!castError && (
                      <Button
                        size="sm"
                        variant="secondary"
                        onPress={() => {
                          updateRoster(cueRequest(revision, position, scene))
                          retry(attempt + 1)
                        }}
                      >
                        {t("retry")}
                      </Button>
                    )}
                    <Button size="sm" variant="secondary" onPress={() => void backup()}>
                      <Download size={14} />
                      {t("export")}
                    </Button>
                  </div>
                )}
                <div className="page-scroll">
                  <div className="manuscript">
                    <div className="screenplay">
                      <WritingArea
                        label={t("heading")}
                        value={scene.heading}
                        placeholder={t("heading")}
                        style="slug"
                        change={(heading) => edit({ ...scene, heading }, active, "heading")}
                        keys={(e) => {
                          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                            e.preventDefault()
                            if (blocks.length) go(blocks[0].id, 0)
                            else insert(-1, "action")
                          }
                        }}
                      />
                      <ScriptRows blocks={blocks} layout={layout} active={active}>
                        {(b, i) => (
                          <Paragraph
                            key={b.id}
                            block={b}
                            index={i}
                            selected={active === b.id}
                            canSplit={search && active === b.id ? !stepLocked && canSplitAfter(blocks, i, layout) : undefined}
                            count={alternates.counts.get(b.id)}
                            actions={actions}
                            ready={!!cast}
                            person={cast?.get(b.speaker)}
                            fallback={base.speakers[b.speaker]}
                          />
                        )}
                      </ScriptRows>
                      {!blocks.length && (
                        <Button variant="secondary" onPress={() => insert(-1, "action")}>
                          <Plus size={16} />
                          {t("enterHint")}
                        </Button>
                      )}
                    </div>
                    {!!scene.choices.length && (
                      <SceneChoices key={scene.id}
                        tools={openLine} counts={alternates.counts} jumpTo={choiceJump}
                        id={id} revision={revision} position={position} scene={scene} base={base.scene}
                        change={(targetId, text) => editReference({ kind: "choice", targetId }, text)}
                        open={references && ((target) => references.set((s) => openReference(s, {
                          kind: "scene", targetId: target.id, title: target.title,
                        })))}
                      />
                    )}
                  </div>
                </div>
                {following && canFollow && (notice || sync.offline) ? (
                  <FollowStatus
                    notice={notice}
                    offline={sync.offline}
                    retry={sync.check}
                    reviewing={reviewing}
                    dismiss={() => notify(undefined)}
                    open={() => (notice?.held ? void reviewUpdate() : viewChanges(true))}
                  />
                ) : (
                  <footer className="row sw-foot">
                    <span>
                      {t("line")} {index + 1} / {blocks.length}
                    </span>
                    <div className="spacer" />
                    {alongside && otherEdited ? (
                      <div className="row sw-pair">
                        <Button size="sm" variant="ghost" onPress={showOther}
                          aria-label={t("refPane") + " · " + alongside.title}
                          aria-description={t("unsaved")}>
                          <Columns2 size={14} />
                          <span className="ellipsis" title={t("unsaved") + " · " + alongside.title}>
                            <span className="sw-pair-status">{t("unsaved")}</span>
                            {alongside.title}
                          </span>
                        </Button>
                      </div>
                    ) : (
                      <>
                        <span>
                          <Kbd variant="light">Enter</Kbd>
                          {t("enterHint")}
                        </span>
                        <span>
                          <Kbd variant="light">Tab</Kbd>
                          {t("block")}
                        </span>
                        <span>
                          <Kbd variant="light">F2</Kbd>
                          {t("speakerLabel")}
                        </span>
                      </>
                    )}
                  </footer>
                )}
              </div>
              {split && references && (
                <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                  <ScriptReferencePane
                    references={references} account={account} id={id} revision={revision}
                    draft={scene} cast={cast} edit={editReference} choose={() => choose(true)} mainView={mainView}
                    alongside={{
                      tools: { counts: alternates.counts, open: openLine },
                      draft: alongside, dirty: otherEdited || saving || !!uncertain,
                      original: (id) => id === sceneId ? base.scene : id === alongside?.id ? companion?.base.scene : undefined,
                      paused: otherPaused, focus: focusReference, edit: editOther, restructure,
                    }}
                    canLeave={!dirty && !saving} canEdit={!saving && !uncertain && !notice?.held}
                  />
                </Suspense>
              )}
              {details && (
                <aside ref={inspector}>
                  <div className="row">
                    <strong>{t("inspector")}</strong>
                    <div className="spacer" />
                    <Icon label={t("export") + " · .txt"} run={() => void backup()}>
                      <Download />
                    </Icon>
                  </div>
                  {account && !scene.omitted && (
                    <ScenePeers
                      key={"peers-" + scene.id}
                      id={id}
                      sceneId={scene.id}
                      source={{ prefix: "scene-write-", revision, scene: base.scene, current: blocks }}
                      go={(line) => {
                        if (!blocks.some((b) => b.id === line)) return
                        if (drawer) toggle(false)
                        go(line)
                      }}
                    />
                  )}
                  {!scene.omitted && (
                    <SceneBrief
                      reservationOpen={reservationOpen}
                      named={!!account}
                      title={scene.title}
                      key={scene.id}
                      id={id}
                      sceneId={scene.id}
                      revision={briefRevision}
                      paused={saving || !!uncertain || assigning || !!remote}
                      final={scene.status === "final"}
                      edit={() => assign(true)}
                    />
                  )}
                  <Details
                    title={scene.title}
                    synopsis={scene.synopsis}
                    notes={scene.notes}
                    actions={actions}
                  />
                  {impact.speakers.size > 0 && (
                    <section className="sw-cast">
                      <div className="row">
                        <strong>{t("epRoles")}</strong>
                        <div className="spacer" />
                        <span>{t("lines")}</span>
                      </div>
                      <div className="sw-voices">
                        {Array.from(impact.speakers, ([speaker, lines]) => {
                          const person = cast?.get(speaker)
                          const target = lines[(lines.indexOf(active) + 1) % lines.length]
                          const name = person?.name || base.speakers[speaker] || speaker
                          return (
                            <div className="sw-voice" key={speaker}>
                              <Button
                                variant="ghost"
                                size="sm"
                                className="sw-role"
                                aria-label={name + " · " + t("lines") + " " + lines.length}
                                aria-pressed={line?.speaker === speaker}
                                onPress={() => go(target)}
                              >
                                <i style={{ background: person?.color }} />
                                <span className="ellipsis">{name}</span>
                                <span className="spacer" />
                                <span> · {t("lines")} {lines.length}</span>
                              </Button>
                              {references && (
                                <Icon label={t("refAlongside") + " · " + name}
                                  run={() => references.set((s) => openReference(s, {
                                    kind: "character", targetId: speaker, title: name,
                                  }))}>
                                  <Columns2 />
                                </Icon>
                              )}
                            </div>
                          )
                        })}
                      </div>
                    </section>
                  )}
                  <section className="sw-stats">
                    <div className="row">
                      <strong>{t("pgRange")}</strong>
                      <div className="spacer" />
                      {blocks.length}
                    </div>
                    {(
                      [
                        ["added", impact.added],
                        ["edited", impact.edited],
                        ["removed", cut.length],
                        ["qrReview", impact.approvals],
                        ["pickup", impact.pickups],
                        ["findTranslations", impact.translations],
                      ] as const
                    ).map(
                      ([label, value]) =>
                        value > 0 && (
                          <div className="row" key={label}>
                            <span>{t(label)}</span>
                            <div className="spacer" />
                            {value}
                          </div>
                        ),
                    )}
                  </section>
                  <small>{t("pgReviewNote")}</small>
                </aside>
              )}
            </div>
          </div>
          {overlays()}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )

  function overlays() {
    return (
      <>
          {assigning && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptAssignments
                id={id}
                revision={briefRevision}
                title={projectTitle}
                current={scene.id}
                account={account}
                unsentEdits={unsentEdits}
                close={() => assign(false)}
              />
            </Suspense>
          )}
          {choosing && references && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ReferencePicker id={id} revision={revision} close={() => choose(false)}
                choose={(tab) => references.set((s) => openReference(s, tab))} />
            </Suspense>
          )}
          {creating && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptCast
                denied={denied}
                id={id}
                revision={revision}
                initial={creating.initial}
                create={creating.name}
                unsentEdits={unsentEdits}
                close={(refresh, target) => {
                  if (target) references?.set((s) => openReference(s, {
                    kind: "scene", targetId: target.scene.id, title: target.scene.title,
                  }))
                  create(undefined)
                  if (refresh) reload(true)
                  go(creating.line)
                }}
                saved={(r) => {
                  const speakers = { ...base.speakers, [r.character.id]: r.character.name }
                  const next = { ...base, id, speakers, revision: r.revision, updatedAt: r.updatedAt }
                  setBase(next)
                  setCompanion((prior) => prior && ({
                    ...prior,
                    base: { ...prior.base, revision: r.revision, updatedAt: r.updatedAt,
                      speakers: { ...prior.base.speakers, [r.character.id]: r.character.name } },
                  }))
                  acknowledge(next)
                  setCast((old) => new Map(old).set(r.character.id, r.character))
                  create(undefined)
                  if (creating.initial) {
                    go(creating.line)
                    return
                  }
                  const at = blocks.findIndex((b) => b.id === creating.line)
                  if (at >= 0) replace(at, { ...blocks[at], speaker: r.character.id })
                  go(creating.line)
                }}
              />
            </Suspense>
          )}
          {picking && cast && (
            <SpeakerPicker
              pending
              create={
                saving || uncertain
                  ? undefined
                  : (name) => {
                      create({ name, line: blocks[picking.index].id })
                      pick(undefined)
                    }
              }
              scene={scene}
              index={picking.index}
              anchor={picking.anchor}
              cast={cast}
              source={{ id, revision }}
              cancel={() => {
                pick(undefined)
                go(blocks[picking.index].id)
              }}
              choose={(speaker, person) => {
                if (person && !cast.has(speaker)) setCast(new Map(cast).set(speaker, person))
                pick(undefined)
                replace(picking.index, { ...blocks[picking.index], speaker })
              }}
            />
          )}
          {confirm && (
            <Modal.Backdrop
              isOpen
              isDismissable={false}
              isKeyboardDismissDisabled={closing}
              onOpenChange={(open) => {
                if (!open) cancelPrompt()
              }}
            >
              <Modal.Container
                placement="center"
                size={confirm === "cut" ? "md" : journal ? "lg" : "sm"}
                scroll="inside"
              >
                <Modal.Dialog aria-label={t(confirm === "cut" ? "delete" : "unsaved")}>
                  <Modal.Header>
                    <Modal.Heading>{t(confirm === "cut" ? "delete" : "unsaved")}</Modal.Heading>
                  </Modal.Header>
                  <Modal.Body className={confirm === "cut" ? "fields" : undefined}>
                    {confirm === "cut" ? (
                      <>
                        <p>{t("pgCut")}</p>
                        <ParagraphRemoval items={cut} impact={placements} />
                      </>
                    ) : (
                      uncertain ? t("swUnconfirmed") : (
                        <>
                          {confirm === "tag" && (
                            <strong>{t(typeof pendingVisit === "object" && pendingVisit.initial === "rsTitle" ? "rsLink" : "bdTagLine")}</strong>
                          )}
                          {confirm === "step" && typeof pendingVisit === "number" && (
                            <strong dir="auto">{schedule?.rows[pendingVisit]?.title}</strong>
                          )}
                          {confirm === "line" && (
                            <strong>
                              {lineTool?.kind === "find"
                                ? t(lineTool.replace ? "findHeading" : "projectSearch")
                                : lineTool?.kind === "split" ? t("splitScene")
                                : t(lineTool?.kind === "paste" ? "pasteScript" : lineTool?.kind === "history" ? "revLine" : "altTitle")}
                            </strong>
                          )}
                          {edited && <p>{scene.title}</p>}
                          {otherEdited && <p>{alongside?.title}</p>}
                        </>
                      )
                    )}
                  </Modal.Body>
                  <Modal.Footer className="flex-wrap">
                    <Button isDisabled={closing} variant="secondary" onPress={cancelPrompt}>
                      {t("wcKeep")}
                    </Button>
                    <Button
                      variant={confirm === "exit" || confirm === "cut" ? "danger-soft" : "primary"}
                      isDisabled={closing || (confirm === "cut" && !placements) ||
                        (confirm !== "exit" && confirm !== "cut" && !scene.title.trim())}
                      onPress={() => (confirm === "exit" ? void exit() : void submit(confirm === "cut"))}
                    >
                      {t(confirm === "exit" ? "recDrop" : "accessSave")}
                    </Button>
                    {journal && confirm === "exit" && (
                      <Button isDisabled={closing} onPress={() => void exit(true)}>
                        {closing ? <Spinner size="sm" /> : <Save size={15} />}
                        {t("drKeepScene")}
                      </Button>
                    )}
                  </Modal.Footer>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          )}
          {lineTool && !dirty && !saving && !confirm && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              {lineTool.kind === "split" ? (
                <SceneSplit
                  key={revision}
                  scene={base.scene}
                  after={lineTool.blockId}
                  close={() => inspectLine(undefined)}
                  script={{
                    id, revision, position, unsentEdits, denied,
                    changed: () => reload(true),
                    done: (sceneId, blockId) => exit(false, {
                      base: revision, revision: revision + 1, changed: 1,
                      inserted: { sceneId, blockId, splitFrom: base.scene.id },
                    }),
                  }}
                />
              ) : lineTool.kind === "paste" ? insertionTarget ? (
                <ScriptInsert
                  id={id} title={projectTitle} revision={revision}
                  scene={insertionTarget}
                  blockId={lineTool.blockId}
                  unsentEdits={unsentEdits}
                  close={() => inspectLine(undefined)}
                  done={(sceneId, blockId, changed) => {
                    void exit(false, { base: revision, revision: revision + 1, changed, inserted: { sceneId, blockId } })
                  }}
                />
              ) : (
                <Popup title={t("pasteScript")} close={() => inspectLine(undefined)}>
                  <p role="alert">{t("pgChanged")}</p>
                </Popup>
              ) : lineTool.kind === "find" ? (
                search && (
                  <Find
                    paged
                    project={source}
                    scene={lineTool.sceneId === sceneId ? base.scene : companion?.base.scene}
                    replace={lineTool.replace}
                    recent={search.recent}
                    history={search.history}
                    close={() => inspectLine(undefined)}
                    open={openMatch}
                    change={(base, revision, changed) => void exit(false, { base, revision, changed })}
                  />
                )
              ) : (
                <SceneLineTools
                  id={id} revision={revision} request={lineTool} shared={!desktop && !account}
                  unsentEdits={unsentEdits}
                  close={() => inspectLine(undefined)} refresh={alternates.refresh}
                  saved={lineSaved} jump={jumpToLine}
                />
              )}
            </Suspense>
          )}
          {together && (
            <WriteTogether
              target={together}
              available={base.scene.blocks.some(
                (b) =>
                  b.id === together.lineId &&
                  b.text === together.text &&
                  b.kind === line.kind &&
                  b.speaker === line.speaker,
              )}
              close={() => shareLine(undefined)}
              denied={() => {
                shareLine(undefined)
                denied?.()
              }}
              apply={(text) => {
                const next = blocks.map((b) => (b.id === together.lineId ? { ...b, ...reword(b, text) } : b))
                caret.current = { id: together.lineId }
                write((h) => change(h, { scene: { ...scene, blocks: next }, active: together.lineId }))
                shareLine(undefined)
              }}
            />
          )}
          {showChanges && notice && (
            <Popup
              wide
              title={t("changes") + " · #" + notice.current.revision}
              close={() => viewChanges(false)}
            >
              <SavedDifferences previous={notice.previous} current={notice.current} />
            </Popup>
          )}
          {pairConflict && companion && (
            <PairComparison
              conflict={pairConflict}
              base={base} scene={scene} companion={companion}
              cast={cast} backup={backup}
              cancel={() => reconcilePair(undefined)}
              chooseMain={(mainDraft) => reconcilePair({ ...pairConflict, mainDraft })}
              apply={(mainDraft, otherDraft) => {
                const { main, other } = pairConflict
                setBase(main)
                notify(undefined)
                reload(true)
                updateRoster(cueRequest(main.revision, main.position, mainDraft))
                if (mainDraft !== scene || !sameDraft(main.scene, base.scene))
                  write(begin(mainDraft, mainDraft.blocks.some((b) => b.id === active) ? active : undefined))
                setCompanion({
                  base: other,
                  sources: companion.sources,
                  history: otherDraft === companion.history.frame.scene && sameDraft(other.scene, companion.base.scene)
                    ? companion.history : begin(otherDraft),
                })
                reconcilePair(undefined)
              }}
            />
          )}
          {remote && (
            <Compare
              base={base.scene}
              previous={notice?.held || scene.choices !== base.scene.choices ? base : undefined}
              draft={scene}
              remote={remote}
              cast={cast}
              cancel={() => compare(undefined)}
              backup={backup}
              apply={(next) => {
                setBase(remote)
                setCompanion(undefined)
                notify(undefined)
                reload(true)
                updateRoster(cueRequest(remote.revision, remote.position ?? position, next))
                write(begin(next, next.blocks.some((b) => b.id === active) ? active : undefined))
                compare(undefined)
              }}
            />
          )}
      </>
    )
  }
}

const Details = memo(function Details({
  title,
  synopsis,
  notes,
  actions,
}: {
  title: string
  synopsis: string
  notes: string
  actions: { current: Actions }
}) {
  const t = useT()
  const fields = { title, synopsis, notes }
  return (
    <>
      {sceneFields
        .filter((k) => k !== "heading")
        .map((k) => (
          <Field
            key={k}
            label={t(k === "title" ? "siScene" : k)}
            multi={k !== "title"}
            required={k === "title"}
            value={fields[k]}
            change={(value) => actions.current.field(k, value)}
          />
        ))}
    </>
  )
})

type Actions = {
  tools: (kind: LineTool, lineId: string) => void
  split: (blockId: string) => void
  field: (k: "title" | "synopsis" | "notes", value: string) => void
  key: (e: KeyboardEvent<HTMLTextAreaElement>, index: number) => void
  select: (index: number) => void
  text: (index: number, text: string) => void
  pick: (value: { anchor: HTMLElement; index: number }) => void
}
const Paragraph = memo(function Paragraph({
  block: b,
  index,
  selected,
  canSplit,
  count,
  actions,
  person,
  fallback,
  ready,
  expand,
}: {
  block: Block
  index: number
  selected: boolean
  canSplit?: boolean
  count?: number
  actions: { current: Actions }
  person?: Character
  fallback?: string
  ready: boolean
  expand?: (id: string) => void
}) {
  const t = useT()
  const cue = useRef<HTMLButtonElement>(null)
  const name = [person?.name || fallback || t("psNone"), b.cueExtension].filter(Boolean).join(" ")
  const speaker = b.kind === "dialogue" && (
    <Button
      ref={cue}
      variant="ghost"
      className={expand ? "graph-speaker" : "speaker"}
      aria-label={expand ? t("speaker") + " " + (index + 1) + " · " + name : undefined}
      isDisabled={!ready}
      onPress={() => {
        actions.current.select(index)
        actions.current.pick({ index, anchor: cue.current! })
      }}
    >
      {person && <i style={{ background: person.color }} />}
      {name}
      <ChevronDown size={12} />
    </Button>
  )
  const field = (
    <WritingArea
      id={"scene-write-" + b.id}
      label={t(b.kind) + " " + (index + 1)}
      placeholder={t(b.kind)}
      value={b.text}
      emphasis={b.emphasis}
      focus={() => actions.current.select(index)}
      change={(text) => actions.current.text(index, text)}
      keys={(e) => actions.current.key(e, index)}
    />
  )
  if (expand) {
    const label = t(b.kind) + " " + (index + 1)
    return (
      <div className="graph-block" data-current-line={selected || undefined}>
        <div className="graph-block-head">
          <span>{index + 1}</span>
          {speaker || <span className="ellipsis">{t(b.kind)}</span>}
          <span className="spacer" />
          <Icon label={t("open") + " · " + label} run={() => expand(b.id)}>
            <ArrowUpRight />
          </Icon>
        </div>
        {field}
      </div>
    )
  }
  return (
    <div className={"paragraph " + b.kind} data-selected={selected} data-alt-id={b.id}>
      <span className="sw-index" aria-hidden="true" data-alt-count={count}>
        {index + 1}
      </span>
      {speaker}
      {field}
      {selected && (
        <SceneLineMenu
          label={t(b.kind) + " " + (index + 1)}
          open={(kind) => actions.current.tools(kind, b.id)}
          split={canSplit === undefined ? undefined : { allowed: canSplit, run: () => actions.current.split(b.id) }}
        />
      )}
    </div>
  )
})

// Stage both decisions. Closing the second comparison leaves *both* drafts
// and their original revision intact until the author accepts the merge.
function PairComparison({
  conflict, base, scene, companion, cast, backup, cancel, chooseMain, apply,
}: {
  conflict: PairConflict
  base: Content
  scene: Scene
  companion: Companion
  cast?: ReadonlyMap<string, Character>
  backup: (scene: Scene, speakers: Content["speakers"]) => Promise<void>
  cancel: () => void
  chooseMain: (scene: Scene) => void
  apply: (main: Scene, other: Scene) => void
}) {
  const { main, other, mainDraft } = conflict
  const draft = companion.history.frame.scene
  // A peer can redirect a choice without editing its label. Retain the
  // latest branch context in the comparison and in the merged draft.
  const unchanged = (a: Scene, b: Scene) => !a.omitted && sameDraft(a, b) &&
    JSON.stringify(a.choices) === JSON.stringify(b.choices)
  const showOther = !!mainDraft || unchanged(main.scene, base.scene)
  const before = showOther ? companion.base : base
  const mine = showOther ? draft : scene
  return (
    <Compare key={mine.id} base={before.scene} draft={mine}
      previous={before} remote={showOther ? other : main} cast={cast}
      cancel={cancel} backup={() => backup(mine, before.speakers)}
      apply={(merged) => {
        if (showOther) apply(mainDraft ?? scene, merged)
        else if (unchanged(other.scene, companion.base.scene)) apply(merged, draft)
        else chooseMain(merged)
      }}
    />
  )
}

function Compare({
  base,
  previous,
  draft,
  remote,
  cast,
  cancel,
  backup,
  apply,
}: {
  base: Scene
  previous?: Content
  draft: Scene
  remote: Content
  cast?: ReadonlyMap<string, Character>
  cancel: () => void
  backup: () => Promise<void>
  apply: (scene: Scene) => void
}) {
  const t = useT()
  const [choices, choose] = useState(new Map<number, boolean>())
  const result = compareDraft(
    base,
    draft,
    remote.scene,
    new Set([...choices].filter(([, mine]) => mine).map(([i]) => i)),
  )
  function describe(value: Difference["mine"], people = remote.speakers) {
    if (typeof value === "string") return value
    const label = people[value.speaker] || cast?.get(value.speaker)?.name || value.speaker
    return [t(value.kind), label, value.text].filter(Boolean).join(" · ")
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      onOpenChange={(open) => {
        if (!open) cancel()
      }}
    >
      <Modal.Container placement="center" size="lg" scroll="inside">
        <Modal.Dialog aria-label={t("mergeHeading")} className="sw-compare">
          <Modal.Header>
            <Modal.Heading>
              {t("mergeHeading")} · {t("revision")} {remote.revision}
            </Modal.Heading>
          </Modal.Header>
          <Modal.Body>
            <strong>{draft.title}</strong>
            <p>{t(result ? "pgCombine" : "pgClash")}</p>
            {result?.conflicts.map((diff, i) => (
              <section key={i}>
                <strong>{t(diff.key)}{"index" in diff ? " " + (diff.index + 1) : ""}</strong>
                <p className="sw-original">
                  <span>{t("spBefore")}</span>
                  {describe(diff.before, previous?.speakers) || "—"}
                </p>
                <div>
                  {[true, false].map((mine) => (
                    <div key={String(mine)} data-selected={choices.get(i) === mine}>
                      <p dir="auto">{describe(mine ? diff.mine : diff.latest) || "—"}</p>
                      <Button
                        size="sm"
                        variant={choices.get(i) === mine ? "primary" : "secondary"}
                        aria-pressed={choices.get(i) === mine}
                        onPress={() => choose(new Map(choices).set(i, mine))}
                      >
                        {t(mine ? "mergePickMine" : "mergePickLatest")}
                      </Button>
                    </div>
                  ))}
                </div>
              </section>
            ))}
            {previous && (
              <SavedDifferences previous={previous} current={remote} conflicts={result?.conflicts} />
            )}
          </Modal.Body>
          <Modal.Footer>
            <Button variant="ghost" onPress={() => void backup()}>
              <Download size={14} />
              {t("export")}
            </Button>
            <Button variant="secondary" onPress={cancel}>
              {t("cancel")}
            </Button>
            {result && (
              <Button
                isDisabled={choices.size !== result.conflicts.length}
                onPress={() => apply(result.merged)}
              >
                {t("wcKeep")}
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
