import { useId, lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, ListBox, Modal, Pagination, SearchField, Spinner, Tabs } from "@heroui/react"
import { useActiveReader } from "./desktopControl"
import { CommandStrip } from "./CommandStrip"
import { ScriptTransfer } from "./ScriptTransfer"
import type { Hit, Recent } from "./findModel"
import { findShortcut } from "./shortcuts"
import {
  ArrowLeft,
  Brain,
  BookCopy,
  BookOpen,
  Boxes,
  CalendarRange,
  Target,
  Tags,
  Variable,
  AudioLines,
  Captions,
  ArrowUpRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  ClipboardCheck,
  Columns3,
  FolderOpen,
  FolderTree,
  Globe2,
  GitCompareArrows,
  GitMerge,
  MapPin,
  File,
  FileDiff,
  FileCheck2,
  FileCog,
  Printer,
  Images,
  History as Clock,
  Download,
  Languages,
  Timer,
  TextQuote,
  Table2,
  Replace,
  Radio,
  Route,
  Search,
  Layers3,
  ListOrdered,
  MessagesSquare,
  MessageSquareText,
  MoveVertical,
  Network,
  Plus,
  PanelLeft,
  PanelsTopLeft,
  Play,
  Pencil,
  ArrowRight,
  UsersRound,
  Undo2,
  Redo2,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { call, desktop, download, latestScene, prepareScriptEdit, commitScriptRevision, type TeamUser } from "./api"
import { failure, useT } from "./i18n"
import { ScriptTranslationComparison, type TranslationLocation } from "./ScriptTranslationComparison"
import { LimitMeasure } from "./TranslationLimits"
import { placeholderProblem, type LimitIssue } from "./localization"
import { sceneLabel, uid, type Choice, type Project, type Scene, type Status } from "./model"
import type { Access, AccessCheck, Opened } from "./projectAccess"
import { ChangeFormat } from "./ScriptFormat"
import { pagedPlace, type ScriptPlace } from "./scriptPlace"
import type { ScriptEntry, WritingVisit } from "./writingHistory"
import { asPlace, emptySteps, leave, matchTarget, readerStep, readerVisit, reopenReader, type Place, type Steps } from "./readerTrail"
import SceneWriter from "./SceneWriter"
import { ScheduleWriting } from "./ScheduleWriting"
import type { WritingSet } from "./scheduleWritingModel"
import type { ReplyFork } from "./leadInModel"
import type { TestRoute } from "./storyTests"
import type { RouteFocus } from "./mapPage"
import { closeReference, emptyReferences, openReference, tabKey } from "./referenceModel"
import { ScriptPlacement, type Placement } from "./ScriptPlacement"
import { ScriptThreads, type ThreadLocation } from "./ScriptThreads"
import { reviewFilterFor, threadSearchFor } from "./reviewPlace"
import { unsentText } from "./useReviews"
import { SceneUpdates } from "./SceneUpdates"
import { ScriptRewrite, type SavedParagraph, type SavedRevision } from "./ScriptRewrite"
import { Chapter } from "./ReadingChapter"
import { RecordingHistory } from "./RecordingHistory"
import {
  ScriptLineFilters,
  RecordingStatus,
  RecordingReview,
  useLineLabel,
  progressKey,
  lineRequest,
  type LineFilter,
} from "./ScriptLineFilters"
import { Icon, Menu, Popup, StatusIcon, renderTab, tabPanel, useReturnFocus } from "./ui"
import "./script-browser.css"

type WordingLabel = "splitScene" | "storyboard" | "tmTitle" | "bfTitle" | "altTitle" | "replace" | "spSetup" | "locImport" | "locGlossary" | "pasteScript" | "ipTitle" | "rvTitle" | "cdTitle"
type WordingContext = {
  split?: { head: string; tail: string }
  addedOrRemovedTerm?: string
}

type Excerpt = { before: string; match: string; after: string; left: boolean; right: boolean }

function Snippet({ value }: { value: Excerpt }) {
  return (
    <bdi dir="auto">
      {value.left && "…"}
      {value.before}
      {value.match && <mark>{value.match}</mark>}
      {value.after}
      {value.right && "…"}
    </bdi>
  )
}

type Row = Pick<Scene, "id" | "title" | "heading" | "status" | "omitted"> & {
  position: number
  number: string | null
  line?: {
    id: string
    index: number
    name?: string
    voice?: import("./model").Voice
    choice?: boolean
    translation?: { status: Status; excerpt: Excerpt }
    termIssue?: { source: string; target: string; count: number }
    placeholderIssue?: PlaceholderIssue
    limitIssues?: LimitIssue[]
    inconsistentWith?: TranslationLocation & { excerpt: Excerpt }
    excerpt: Excerpt
  }
}
type PlaceholderIssue = {
  code: "missingPlaceholder" | "extraPlaceholder" | "placeholderOrder"
  token?: string
  count?: number
  others: number
}
type TranslationCheck = { checked: number; truncated?: boolean }
type Page = {
  located?: string
  matchIndex?: number
  termSource?: string
  glossaryCheck?: TranslationCheck & { terms: number }
  placeholderCheck?: TranslationCheck
  limitCheck?: TranslationCheck
  consistencyCheck?: TranslationCheck
  revision: number
  title: string
  total: number
  matches: number
  offset: number
  pageSize: number
  rows: Row[]
}
type Content = import("./draftJournal").SceneContent
type Props = {
  entry: ScriptEntry & { access?: Access; writing?: import("./interruptedWriting").Rejoined }
  managed?: boolean
  user?: TeamUser
  readOnly?: boolean
  resume?: boolean
  onAccess?: AccessCheck
  unsent?: { current: string }
  unsentEdits?: import("./sceneDraft").UnsentEdits
  updated?: (previous: number, saved: SavedRevision) => void
  close: () => void
  open: (project: Project, sceneId: string, access: Access, visit?: WritingVisit) => void
}

function emptyResultLabel(page?: Page) {
  if (page?.consistencyCheck) return page.consistencyCheck.checked ? "locConsistent" : "locNoFinals"
  if (page?.limitCheck) return page.limitCheck.checked ? "locNoLimitIssues" : "locNoApplicableLimits"
  const check = page?.glossaryCheck ?? page?.placeholderCheck
  if (!check) return "noResults"
  if (check.truncated) return "locWarning"
  if (page?.glossaryCheck?.terms === 0) return "locTermsEmpty"
  if (!check.checked) return "locNoTranslated"
  return page?.placeholderCheck ? "locNoPlaceholderIssues" : "locNoTermIssues"
}

function LimitWarning({ issue }: { issue: LimitIssue }) {
  const Symbol = issue.code === "length" ? TextQuote : Timer
  return (
    <small className="pg-translation-issue">
      <Symbol size={13} aria-hidden="true" />
      <LimitMeasure issue={issue} />
    </small>
  )
}

function PlaceholderWarning({ issue }: { issue: PlaceholderIssue }) {
  const t = useT()
  return (
    <small className="pg-translation-issue">
      <Variable size={13} aria-hidden="true" />
      <span>{placeholderProblem(issue, t)}</span>
      {issue.others > 0 && <strong>+{issue.others}</strong>}
    </small>
  )
}

function rowId(row: Row) {
  return row.line?.id ?? row.id
}

const start: Place = { query: "", offset: 0 }
const statuses = ["all", "draft", "review", "final"] as const

const Find = lazy(() => import("./Find").then((m) => ({ default: m.Find })))
const ScriptDraftCompare = lazy(() => import("./ScriptDraftCompare"))
const Alternates = lazy(() => import("./Alternates").then((m) => ({ default: m.Alternates })))
const History = lazy(() => import("./History").then((m) => ({ default: m.History })))
const ScriptAssets = lazy(() => import("./ScriptAssets"))
const MediaCheck = lazy(() => import("./MediaCheck"))
const ScriptRecording = lazy(() => import("./ScriptRecording"))
const ScriptDialogue = lazy(() => import("./ScriptDialogue"))
const ScriptTiming = lazy(() => import("./ScriptTiming"))
const ScriptTranslations = lazy(() => import("./ScriptTranslations"))
const ScriptReadthrough = lazy(() => import("./ScriptReadthrough"))
const ScriptScreenplay = lazy(() => import("./ScriptScreenplay"))
const PagedEditions = lazy(() => import("./ScriptEditions").then((m) => ({ default: m.PagedEditions })))
const ScriptDelivery = lazy(() => import("./ScriptDelivery"))
const ScriptConversations = lazy(() => import("./ScriptConversations"))
const ScriptCards = lazy(() => import("./ScriptCards"))
const ScriptReviews = lazy(() => import("./ScriptReviews"))
const ScriptAssignments = lazy(() => import("./ScriptAssignments"))
const ScriptStorylines = lazy(() => import("./ScriptStorylines"))
const ScriptWorld = lazy(() => import("./ScriptWorld"))
const ScriptCast = lazy(() => import("./ScriptCast"))
const ScriptSubtitles = lazy(() => import("./ScriptSubtitles"))
const ScriptPathPlanner = lazy(() => import("./ScriptPathPlanner"))
const ScriptPlayback = lazy(() => import("./ScriptPlayback"))
const ScriptMap = lazy(() => import("./ScriptMap"))
const LeadIns = lazy(() => import("./LeadIns"))
const ScriptRouteInsert = lazy(() => import("./ScriptRouteInsert"))
const ScriptChoice = lazy(() => import("./ScriptChoice"))
const ProjectSuggestions = lazy(() => import("./SuggestionBatch").then((m) => ({ default: m.ProjectSuggestions })))
const PagedReview = lazy(() => import("./Reviewer").then(({ PagedReview }) => ({ default: PagedReview })))

export default function ScriptBrowser({
  entry: { initialVisit, writing: initialDraft, ...entry },
  managed,
  user,
  readOnly,
  resume = false,
  onAccess,
  unsent,
  unsentEdits,
  open,
  close,
  updated,
}: Props) {
  const t = useT()
  const panelId = useId()
  const id = entry.id
  const [undo, rememberUndo] = useState(initialVisit?.undo)
  const [rejoined, finishRejoin] = useState(initialDraft)
  const [references, setReferences] = useState(() => {
    const scene = initialDraft?.other?.history.frame.scene
    return scene
      ? openReference(emptyReferences, { kind: "scene", targetId: scene.id, title: scene.title })
      : initialVisit?.references?.state ?? emptyReferences
  })
  const referenceScroll = useRef(initialVisit?.references?.scrolls ?? new Map<string, number>())
  const revision = useRef<number | undefined>(entry.initialScene ? entry.revision : undefined)
  const [place, setPlace] = useState<Place>(() => {
    const writingPlace = entry.paged && !readOnly
      ? entry.initialScene ? initialVisit?.position : pagedPlace(id, user?.username, resume)
      : undefined
    if (initialVisit?.navigation && !readOnly) {
      const prior = reopenReader(initialVisit.navigation.current, writingPlace)
      if (prior) return prior
    }
    return { ...start, locate: entry.initialScene ?? writingPlace?.sceneId, writingPlace, fallbackToStart: true }
  })
  const autoWrite = useRef(initialVisit?.write ?? (!!place.writingPlace &&
    matchMedia("(pointer: fine) and (min-width: 921px)").matches))
  const openLocale = useRef<string | undefined>(undefined)
  const openPanel = useRef<{ scene: string; panel: string } | undefined>(undefined)
  const autoThread = useRef(initialVisit?.reviews?.visible && !initialVisit.write && !initialVisit.openAssets && !initialVisit.openRecording && !initialVisit.openDialogue ? initialVisit.reviews.selected : undefined)
  const [lastWritten, rememberWriting] = useState<ScriptPlace>()
  // A slow navigation must not pull focus away from a newer command.
  useEffect(() => {
    if (!autoWrite.current && !autoThread.current && !openLocale.current && !openPanel.current) return
    const cancel = () => {
      autoWrite.current = false
      autoThread.current = undefined
      openLocale.current = undefined
      openPanel.current = undefined
    }
    window.addEventListener("pointerdown", cancel, true)
    window.addEventListener("keydown", cancel, true)
    return () => {
      window.removeEventListener("pointerdown", cancel, true)
      window.removeEventListener("keydown", cancel, true)
    }
  }, [place])
  const [assigning, assign] = useState(false)
  const [editorial, signOff] = useState(false)
  const [textScope, setTextScope] = useState(!!place.text)
  const [filtering, setFiltering] = useState(false)
  const [history, showHistory] = useState(false)
  const [find, showFind] = useState<{ id: string; title: string; revision: number; replace: boolean }>()
  const [recent, rememberSearch] = useState<Recent[]>([])
  const [comparing, showCompare] = useState(false)
  const [alternates, showAlternates] = useState(false)
  const [wording, markWording] = useState<{
    revision: number; count: number; redo: boolean; requestId: string; label: WordingLabel
    context?: WordingContext
  }>()
  const alternateAttempt = useRef<{ key: string; requestId: string } | undefined>(undefined)
  const alternateGuard = useRef<((finish: () => void) => boolean) | null>(null)
  useEffect(() => {
    if (!alternates) return
    function closing(e: Event) {
      if (alternateGuard.current?.(() => showAlternates(false))) e.preventDefault()
    }
    window.addEventListener("plotema:before-close", closing)
    return () => window.removeEventListener("plotema:before-close", closing)
  }, [alternates])
  const [checking, check] = useState(false)
  const assetLocation = useRef(initialVisit?.assets)
  const [assets, browseAssets] = useState(!!initialVisit?.openAssets && !!entry.paged && !readOnly)
  const [compacting, compact] = useState(false)
  const recordingLocation = useRef(initialVisit?.recording)
  const [studio, setStudio] = useState<boolean | import("./ScriptRecording").DialogueRecording>(
    !!initialVisit?.openRecording && !!entry.paged && !readOnly,
  )
  const handoff = typeof studio === "object" ? studio : undefined
  const [taking, record] = useState(false)
  const [timing, timeScene] = useState<boolean | "board" | { panel: string }>(false)
  const [translating, translate] = useState<boolean | { lineId: string; text: string }>(false)
  const [comparison, compareFinals] = useState<{ trigger: Element | null }>()
  useReturnFocus(comparison)
  const [lastLocale, rememberLocale] = useState<string>()
  const language = place.lineFilter?.locale
  const [steps, remember] = useState<Steps>(initialVisit?.navigation ?? emptySteps)
  const [page, setPage] = useState<Page>()
  const filterLabel = useLineLabel(place.lineFilter, page?.termSource)
  const [index, select] = useState(0)
  const [content, show] = useState<Content>()
  const committed = useRef<Content | undefined>(undefined)
  const [issue, fail] = useState<unknown>()
  const [busy, wait] = useState(false)
  const [writing, write] = useState(false)
  useEffect(() => {
    // Let the reader establish its focus scope before mounting its editor.
    if (rejoined) write(true)
  }, [rejoined])
  const [mapping, showMap] = useState<{
    start: string
    initialGroup?: string
    revision: number
    draft?: { content: Content; position: number; route: RouteFocus; blockId?: string; inline?: boolean }
    focus?: { sceneId: string; blockId: string }
  }>()
  const [playing, play] = useState<boolean | "tests" | TestRoute>(false)
  const [leads, compareLeads] = useState<{ id: string; revision: number; target: string }>()
  const [separation, separate] = useState<{ revision: number; sceneId: string; choice: Choice; fork?: ReplyFork }>()
  const [writingPath, writePath] = useState<{ revision: number; set: WritingSet }>()
  const [planning, plan] = useState(false)
  const [pathPlan, planRoute] = useState<{ revision: number; trigger: Element | null }>()
  useReturnFocus(pathPlan)
  const [dialogueOpen, showDialogue] = useState(!!initialVisit?.openDialogue && !!entry.paged && !readOnly)
  const [dialogueRevision, setDialogueRevision] = useState<number>()
  const dialogueSession = useRef(initialVisit?.dialogue)
  const dialogueHistory = useRef<import("./dialogueHistory").DialogueHistory | undefined>(undefined)
  const [screenplay, showScreenplay] = useState<"setup" | "proof" | "editions" | "read">()
  const [delivery, showDelivery] = useState(false)
  const [deliveryOptions, configureDelivery] = useState<import("./deliveryModel").BuildOptions>()
  const [playtest, keepPlaytest] = useState<import("./PlaytestFeedback").ReturnedPlaytest>()
  const [conversations, showConversations] = useState(false)
  const [cards, showCards] = useState<"structure" | "cards">()
  const companion = useRef<{ scene: string; revision: number } | undefined>(undefined)
  const [savedVisit, readAt] = useState<import("./LineReading").SavedLineVisit>()
  const [worldOpen, showWorld] = useState<
    (import("./ScriptWorld").WorldView & { returnTo?: ScriptPlace }) | false
  >(false)
  const [characters, showCast] = useState<boolean | string>(false)
  const requestedChoice = useRef<string | undefined>(undefined)
  const [branch, editBranch] = useState<{ choice?: Choice }>()
  const [placing, arrange] = useState<Placement>()
  const placed = useRef<{ sceneId: string; previous: number; insert: boolean } | undefined>(undefined)
  const [proposals, reviewProposals] = useState<ReturnType<typeof import("./reviewPlace").overviewFor>>()
  useEffect(() => {
    if (readOnly || user?.role === "reviewer") reviewProposals(undefined)
  }, [readOnly, user?.role])
  const [threadMode, setThreadMode] = useState(initialVisit?.reviews?.visible ?? false)
  const [originalSearch] = useState(() => threadSearchFor(initialVisit?.reviews))
  const [threadSearch, searchThreads] = useState(originalSearch)
  const threadSelection = useRef({ search: originalSearch, selected: initialVisit?.reviews?.selected })
  const reviewPlace = {
    visible: threadMode,
    selected: threadSelection.current.search === threadSearch ? threadSelection.current.selected : undefined,
    filter: threadSearch === originalSearch && initialVisit?.reviews ? initialVisit.reviews.filter : reviewFilterFor(threadSearch),
    offset: threadSearch.offset,
  }
  const [discussion, review] = useState<{
    content: Content; position: number; threadId?: number; note?: import("./ScriptDelivery").Discussion
  }>()
  const [replyDrafts, keepDrafts] = useState(() => initialVisit?.replyDrafts)
  const [leaving, confirmLeave] = useState(false)
  const pending = replyDrafts?.(id, user?.username)
  const notes = pending ? unsentText({ draft: undefined, replies: pending.replies }, t) : ""
  useLayoutEffect(() => {
    if (unsent && !discussion) unsent.current = notes
  }, [unsent, discussion, notes])
  function leaveProject() {
    if (notes) confirmLeave(true)
    else close()
  }
  const [syncedRevision, setSyncedRevision] = useState<number>()
  const [editing, rewrite] = useState<string>()
  const [exporting, transfer] = useState(false)
  const [subtitles, caption] = useState<{ revision: number; title: string; current?: Row }>()
  const sheet = useRef<HTMLDivElement>(null)
  const [listOnly, list] = useState(() => threadMode && !initialVisit?.write && matchMedia("(max-width: 760px)").matches)
  const sidebar = useRef<HTMLElement>(null)
  const header = useRef<HTMLElement>(null)
  const editScene = useRef<HTMLButtonElement>(null)
  const recordingButton = useRef<HTMLButtonElement>(null)
  const restoreCommand = useRef<"writer" | HTMLButtonElement | null>(null)
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])

  // Measure the actual translated labels. Keep the buttons mounted while
  // fitting the toolbar so a keyboard user never loses the focused command.
  const hasUpdate = !!page && page.revision === syncedRevision
  useLayoutEffect(() => {
    const bar = header.current
    if (!bar) return
    let active = true
    const fit = () => {
      if (!active || !bar.clientWidth) return
      const title = bar.querySelector("strong")
      for (const level of ["full", "less", "compact", "icons"]) {
        bar.dataset.fit = level
        if (
          bar.scrollWidth <= bar.clientWidth &&
          (!title || title.clientWidth >= Math.min(title.scrollWidth, 108))
        )
          return
      }
      bar.dataset.fit = "narrow"
      const focused = document.activeElement
      if (focused && bar.contains(focused)) focused.scrollIntoView({ block: "nearest", inline: "nearest" })
    }
    fit()
    // This dialog always fills the window. Observing the toolbar itself
    // would react to its own changes in padding and wrapping in WebKit.
    window.addEventListener("resize", fit)
    void document.fonts.ready.then(fit)
    return () => {
      active = false
      window.removeEventListener("resize", fit)
    }
  }, [t, issue, page?.title, page?.total, page?.revision, discussion, hasUpdate, readOnly])

  function visit(next: Place) {
    readAt(undefined)
    requestedChoice.current = undefined
    autoWrite.current = false
    openLocale.current = undefined
    openPanel.current = undefined
    rememberWriting(undefined)
    placed.current = undefined
    setPage(undefined)
    show(undefined)
    setTextScope(!!next.text)
    setPlace(next)
  }
  function filter(query: string, status?: Status, text = textScope) {
    startSearch()
    visit({ query, status, text, lineFilter: text ? place.lineFilter : undefined, offset: 0 })
  }
  const searchTranslations: import("./ScriptTranslations").TranslationSearch = (request) => {
    const { locale, query, translation, termId, glossaryIssues } = request
    translate(false)
    showDelivery(false)
    rememberLocale(locale)
    setThreadMode(false)
    depart()
    // Delivery can already be on a newer revision than the underlying reader.
    if (delivery || termId || glossaryIssues) revision.current = request.revision
    if (termId || glossaryIssues) list(matchMedia("(max-width: 760px)").matches)
    visit({ text: true, query, offset: 0, lineFilter: { locale, translation, termId, glossaryIssues } })
  }
  function applyLines(lineFilter?: LineFilter) {
    setFiltering(false)
    startSearch()
    visit({ query: place.query, status: place.status, text: true, lineFilter, offset: 0 })
  }
  function turn(direction: number, index = 0) {
    if (!page) return
    const trigger = document.activeElement
    restoreCommand.current = trigger instanceof HTMLButtonElement ? trigger : null
    depart()
    visit({
      query: place.query,
      text: textScope,
      lineFilter: place.lineFilter,
      status: place.status,
      offset: page.offset + direction * page.pageSize,
      index,
    })
  }
  function step(direction: number) {
    if (!page) return
    const next = index + direction
    if (page.rows[next]) selectRow(next)
    else turn(direction, direction === 1 ? 0 : page.pageSize - 1)
  }
  function follow(target: string, focus?: string) {
    if (!page || !target) return
    depart()
    visit({ ...start, locate: target, focus })
  }
  function selectRow(next: number) {
    if (next === index) return
    readAt(undefined)
    depart()
    select(next)
  }
  function startSearch() {
    // Refine one queue without recording every keystroke.
    if (!place.query && !place.status && !place.lineFilter) depart()
    else if (steps.future.length) remember({ past: steps.past, future: [] })
  }
  function depart() {
    remember(leave(steps, here))
  }
  function move(forward: boolean) {
    const next = forward ? ahead : back
    if (!next || busy || !page) return
    restoreCommand.current = document.activeElement === editScene.current ? "writer" : null
    remember(next.steps)
    list(false)
    setThreadMode(false)
    visit(next.place)
  }
  function refreshDialogueReader() {
    // The reader can have a different search, position and scene. Requery it
    // before showing it again, without fetching a hidden scene on every edit.
    committed.current = undefined
    revision.current = undefined
    setDialogueRevision(undefined)
    visit({ ...place, index, expected: undefined })
  }
  function reload() {
    revision.current = undefined
    fail(undefined)
    if (place.lineFilter) visit({ ...place, index, expected: undefined })
    else filter("")
  }

  // Pin the first successful page. Slow searches and scene reads must not
  // replace a newer selection, even if the requests finish out of order.
  useEffect(() => {
    let active = true
    const { query, text, status, offset, locate } = place
    const target = matchTarget(place)
    const timer = window.setTimeout(
      () => {
        void call<Page>("scriptPage", {
          id,
          revision: revision.current,
          query,
          text,
          status,
          offset,
          locate,
          locateBlock: locate ? place.writingPlace?.blockId || undefined : undefined,
          lineFilter: lineRequest(place.lineFilter),
          matchTarget: target,
        })
          .then((next) => {
            if (!active) return
            revision.current = next.revision
            const expected = target ?? place.expected
            if (expected) {
              const match = next.rows.findIndex((r) =>
                r.id === expected.sceneId && (!expected.lineId || r.line?.id === expected.lineId))
              if (match >= 0) {
                select(match)
                setPage(next)
                return
              }
              // Fetch only the page now containing this result, pinned to
              // the revision that supplied its rank. Verify the IDs again.
              if (next.matchIndex !== undefined) {
                const startAt = Math.floor(next.matchIndex / next.pageSize) * next.pageSize
                if (startAt !== offset) {
                  visit({ ...place, offset: startAt, index: next.matchIndex - startAt })
                  return
                }
              }
              if (!place.expected?.keepQueue) {
                visit({ ...start, locate: expected.sceneId, writingPlace: place.writingPlace, choice: place.choice, fallbackToStart: true })
                return
              }
            }
            // Returning from a correction can leave the last page empty.
            if (offset && !next.rows.length) {
              visit({
                ...place,
                offset: Math.floor(Math.max(0, next.matches - 1) / next.pageSize) * next.pageSize,
                index: place.expected?.keepQueue ? Math.max(0, next.matches - 1) % next.pageSize : 0,
                expected: undefined,
              })
              return
            }
            const row = locate ? next.rows.findIndex((r) => r.id === (next.located ?? locate)) : (place.index ?? 0)
            select(Math.max(0, Math.min(row, next.rows.length - 1)))
            setPage(next)
          })
          .catch((error) => {
            if (!active) return
            if (locate && place.fallbackToStart && error?.code === "not_found") {
              visit({ ...start })
            } else fail(error)
          })
      },
      query && !offset && place.index === undefined ? 160 : 0,
    )
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [id, place])
  const row = page?.rows[index]
  const sceneId = row?.id
  const position = row?.position
  useEffect(() => {
    if (!sceneId || position === undefined || !page) return
    const cached = committed.current
    committed.current = undefined
    if (cached?.revision === page.revision && cached.scene.id === sceneId) {
      show(cached)
      return
    }
    let active = true
    show(undefined)
    void call<Content>("scriptScene", {
      id,
      revision: page.revision,
      position,
      sceneId,
    })
      .then((result) => {
        if (active) show(result)
      })
      .catch((error) => {
        if (active) fail(error)
      })
    return () => {
      active = false
    }
  }, [id, page, sceneId, position])
  useLayoutEffect(() => {
    if (!row || threadMode || discussion || writing) return
    // Wait for the list box to mount the new page. The scope tab is selected too.
    const frame = requestAnimationFrame(() => {
      sidebar.current?.querySelector('[role="option"][aria-selected="true"]')?.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [row, listOnly, threadMode, discussion, writing])

  const canBranch = entry.paged && !readOnly
  const current =
    content && content.revision === page?.revision && content.scene.id === row?.id ? content : undefined
  useEffect(() => {
    const target = companion.current
    if (!target) return
    if (issue) companion.current = undefined
    else if (current && current.revision >= target.revision) {
      companion.current = undefined
      if (current.scene.id === target.scene && !current.scene.omitted && canBranch) write(true)
    }
  }, [current, issue, canBranch])
  // Loading a page temporarily disables its navigation and writing commands.
  // Restore focus once the reader is ready, unless the
  // author has already moved to a different control during the request.
  useLayoutEffect(() => {
    if (!restoreCommand.current || writing || !page) return
    if (row && !current && !issue) return
    const command = restoreCommand.current === "writer" ? editScene.current : restoreCommand.current
    restoreCommand.current = null
    const active = document.activeElement
    if (command && (active === document.body || active === command.closest('[role="dialog"]'))) {
      const target = command.isConnected && !command.disabled ? command : sheet.current
      target?.focus({ preventScroll: true })
    }
  }, [writing, page, row, current, issue])
  useEffect(() => {
    if (entry.paged && editing && current) prepareScriptEdit(id, current.revision)
  }, [entry.paged, editing, current, id])
  useEffect(() => {
    const pending = placed.current
    if (!current || !pending || current.scene.id !== pending.sceneId) return
    placed.current = undefined
    updated?.(pending.previous, { ...current, id })
    if (pending.insert) write(true)
  }, [id, current, updated])
  // Resolve the complete choice from the authenticated scene after leaving
  // the variable inspector. Its dependency list deliberately omits translations.
  useEffect(() => {
    const id = requestedChoice.current
    if (!id) return
    if (issue || !canBranch || place.choice !== id) requestedChoice.current = undefined
    else if (current) {
      requestedChoice.current = undefined
      if (current.scene.omitted || current.scene.id !== place.locate) return
      const choice = current.scene.choices.find((c) => c.id === id)
      if (choice) editBranch({ choice })
    }
  }, [current, issue, canBranch, place])
  const choiceFocus = row?.line?.choice ? row.line.id : row?.id === place.locate ? place.choice : undefined
  const requested = row?.id === (page?.located ?? place.locate ?? place.writingPlace?.sceneId) &&
    (!row?.line || row.line.id === place.writingPlace?.blockId) ? place.writingPlace : undefined
  const cursor = lastWritten && lastWritten.sceneId === row?.id && (!row.line || row.line.id === lastWritten.blockId)
    ? lastWritten : requested
  const writingPlace = useMemo(() => {
    if (!cursor || !current || (cursor.blockId && !current.scene.blocks.some((b) => b.id === cursor.blockId))) return
    return { ...cursor, sceneId: current.scene.id }
  }, [cursor, current])
  // A restored draft must remain mounted even if the latest reader page
  // is slow or the scene moved since the interrupted save.
  const manuscript = mapping?.draft?.content ?? rejoined?.main.base ?? current
  const manuscriptPosition = mapping?.draft?.position ?? rejoined?.main.base.position ?? row?.position
  const focus = writingPlace ? writingPlace.blockId || undefined
    : row?.line?.id ?? (row?.id === place.locate ? place.focus : undefined)
  useEffect(() => {
    if (current && row && autoThread.current) {
      const threadId = autoThread.current
      autoThread.current = undefined
      autoWrite.current = false
      const origin = initialVisit?.reviews?.sceneId
      if (origin && origin !== current.scene.id) void discuss({ sceneId: origin, threadId })
      else review({ content: current, position: row.position, threadId })
      return
    }
    if (current && openPanel.current) {
      const { scene, panel } = openPanel.current
      openPanel.current = undefined
      if (entry.paged && !readOnly && !row?.omitted && scene === current.scene.id &&
        current.scene.shots?.some((shot) => shot.panels.some((p) => p.id === panel))) {
        timeScene({ panel })
        return
      }
    }
    if (current && openLocale.current && entry.paged && !readOnly && !row?.omitted) {
      rememberLocale(openLocale.current)
      openLocale.current = undefined
      translate(true)
      return
    }
    if (!current || !autoWrite.current) return
    autoWrite.current = false
    if (entry.paged && !readOnly && !row?.omitted && (writingPlace || (initialVisit?.write && !requested))) write(true)
  }, [current, entry.paged, initialVisit?.write, readOnly, row, requested, writingPlace])
  useLayoutEffect(() => {
    if (current && focus && !listOnly) {
      sheet.current?.querySelector('[data-current-line="true"]')?.scrollIntoView({ block: "center" })
    }
    if (current && choiceFocus && !listOnly) {
      const choices = sheet.current?.querySelector(".pg-choices")
      const selected = choices?.querySelector('[data-selected-choice="true"]')
      const destination = selected ?? choices
      destination?.scrollIntoView({ block: "nearest" })
    }
  }, [current, focus, listOnly, choiceFocus])

  const here = page && row ? readerVisit(row.id, {
    ...place, text: textScope, offset: page.offset, index,
  }, writingPlace, choiceFocus ? undefined : focus, choiceFocus) : undefined
  const back = readerStep(steps, here, false)
  const ahead = readerStep(steps, here, true)
  const navigation = here ? { ...steps, current: here } : undefined
  const positionInScript = writingPlace ?? (here && asPlace(here)?.writingPlace)
  useEffect(() => {
    function key(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.target instanceof HTMLElement) ||
        !event.target.closest('[role="dialog"]')?.classList.contains("script-browser")) return
      if (!event.shiftKey && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p" &&
        canBranch && page && row && !issue && !locked && !discussion) {
        event.preventDefault()
        showScreenplay("proof")
        return
      }
      const command = findShortcut(event)
      if (command && canBranch && page && !issue && !locked && !discussion) {
        event.preventDefault()
        findText(command === "replace")
        return
      }
      if (event.shiftKey || !(event.ctrlKey || event.metaKey) || (event.key !== "[" && event.key !== "]")) return
      event.preventDefault()
      move(event.key === "]")
    }
    window.addEventListener("keydown", key)
    return () => window.removeEventListener("keydown", key)
  })
  const hit = row?.line && current?.scene.blocks[row.line.index]
  const dialogue = hit?.id === row?.line?.id && hit?.kind === "dialogue" ? hit : undefined

  function saved(
    previous: number,
    receipt: SavedParagraph,
    speakers: Content["speakers"],
    target = editing,
    choice?: string,
  ) {
    committed.current = {
      revision: receipt.revision,
      updatedAt: receipt.updatedAt,
      scene: receipt.scene,
      speakers,
    }
    updated?.(previous, receipt)
    // Another writer can publish a revision between our save and the return
    // to the reader. Only reuse our scene when the fresh page still matches.
    revision.current = entry.paged ? undefined : receipt.revision
    setSyncedRevision(receipt.reconciledFrom ? receipt.revision : undefined)
    rewrite(undefined)
    if (row?.line || place.query || place.status) depart()
    visit({ ...start, locate: receipt.scene.id, focus: target, choice })
  }

  // Completed entries can disappear. Resume from the first affected result
  // so a multi-line edit never skips the next item in the queue.
  function refreshQueue(previous: Content, receipt: SavedParagraph, startIndex: number) {
    updated?.(previous.revision, receipt)
    revision.current = receipt.revision
    setSyncedRevision(receipt.reconciledFrom ? receipt.revision : undefined)
    committed.current = { ...receipt, speakers: previous.speakers }
    visit({ ...place, index: startIndex, expected: undefined })
  }

  function publishWording(
    base: number,
    saved: number,
    count: number,
    redo: boolean,
    label: WordingLabel = "altTitle",
    origin = sceneId,
    block?: string,
    context?: WordingContext,
  ) {
    if (!mounted.current) return
    if (saved !== base + 1) throw { code: "conflict" }
    revision.current = saved
    committed.current = undefined
    markWording({ revision: saved, count, redo, requestId: uid(), label, context })
    rememberUndo(undefined)
    remember(emptySteps)
    const { query, status, lineFilter, offset } = place
    // A language-wide check survives any glossary edit. A single-term search
    // can only be repeated if its term still exists in the new revision.
    const keepTerm = lineFilter?.termId && context?.addedOrRemovedTerm !== lineFilter.termId
    if (label === "locGlossary" && (lineFilter?.glossaryIssues || keepTerm)) {
      list(matchMedia("(max-width: 760px)").matches)
      visit({ text: true, query, status, lineFilter, offset, index })
      return
    }
    visit({
      ...start, locate: origin, fallbackToStart: true,
      ...(block && origin ? { focus: block, writingPlace: {
        sceneId: origin, blockId: block, start: 0, end: 0, direction: "forward" as const,
      } } : {}),
    })
    if (origin) placed.current = { sceneId: origin, previous: base, insert: !!block }
  }

  function routeInserted(base: number, revision: number, sceneId: string, variant: boolean) {
    showMap(undefined)
    editBranch(undefined)
    list(false)
    setThreadMode(false)
    publishWording(base, revision, 1, false, variant ? "rvTitle" : "ipTitle", sceneId)
  }

  const exchange: import("./Xliff").ScriptExchange = {
    saved(base, receipt, count) {
      translate(false)
      showDelivery(false)
      list(false)
      setThreadMode(false)
      publishWording(base, receipt.revision, count, false, "locImport", sceneId)
    },
    refresh() {
      translate(false)
      showDelivery(false)
      refreshDialogueReader()
    },
    denied() {
      translate(false)
      showDelivery(false)
      onAccess?.(null)
    },
  }

  async function revertWording() {
    if (!wording || busy || page?.revision !== wording.revision) return
    wait(true)
    try {
      // The immediately preceding revision is the other side of this batch.
      // A newer save by any writer must invalidate the action, never rewind it.
      const saved = await commitScriptRevision<{ revision: number }>("restoreScriptRevision", {
        id, revision: wording.revision, fromRevision: wording.revision - 1, requestId: wording.requestId,
      })
      // Undoing a split removes the new scene, even when it was on the next page.
      const split = wording.context?.split
      const target = split && (wording.redo ? split.tail : split.head)
      publishWording(wording.revision, saved.revision, wording.count, !wording.redo, wording.label,
        target, undefined, wording.context)
    } catch (error) {
      if (mounted.current) fail(error)
    } finally {
      if (mounted.current) wait(false)
    }
  }

  async function edit() {
    if (!current || busy) return
    wait(true)
    try {
      const { project, access }: Opened = managed
        ? await call<Opened>("openProject", { id })
        : { project: await call<Project>("get", { id }), access: "owner" }
      if (!mounted.current) return
      if (access === "reviewer") throw { code: "forbidden" }
      if (project.revision !== current.revision || !project.scenes.some((s) => s.id === current.scene.id))
        throw { code: "conflict" }
      open(project, current.scene.id, access, { position: positionInScript, navigation, reviews: reviewPlace, replyDrafts })
    } catch (error) {
      if (mounted.current) {
        fail(error)
        wait(false)
      }
    }
  }
  async function discuss({ sceneId, threadId, position }: Omit<ThreadLocation, "position"> & { position?: number | null }) {
    if (busy) return
    wait(true)
    try {
      // Search results may be newer than the pinned script. Resolve against
      // the live revision, checking both the stable ID and the scene position.
      // A thread whose scene was deleted remains readable. Its original
      // quote is shown without assigning it to the currently visible scene.
      const destination = position === null
        ? row?.id ?? (await call<Page>("scriptPage", { id })).rows[0]?.id
        : sceneId
      if (!destination) throw { code: "not_found" }
      const content = await latestScene(id, destination)
      if (mounted.current) review({ content, position: content.position, threadId })
    } catch (error) {
      if (!mounted.current) return
      if ((error as { code?: string })?.code === "forbidden") onAccess?.(null)
      fail(error)
    } finally {
      if (mounted.current) wait(false)
    }
  }

  const locked = busy || filtering || taking || history || comparing || alternates || !!find || checking || assets || compacting ||
    !!studio || !!timing || !!translating || !!comparison || !!editing || writing || !!placing || !!branch || !!mapping || !!playing || pathPlan !== undefined || !!leads || !!separation || !!writingPath || !!characters ||
    !!screenplay || delivery || conversations || !!cards || !!worldOpen || !!proposals || planning || assigning || editorial || dialogueOpen || exporting || !!subtitles || leaving
  useActiveReader({
    loaded: !!current,
    state: {
      available: true, id, paged: !!entry.paged, title: page?.title ?? entry.title,
      revision: page?.revision ?? entry.revision, sceneId: sceneId ?? "",
      lineId: focus ?? lastWritten?.blockId ?? "",
      page: dialogueOpen ? "dialogue" : assets ? "assets" : studio ? "recordings" : characters ? "characters" :
        cards ? cards : planning ? "storylines" : delivery ? "delivery" : conversations ? "conversations" :
        translating ? "localization" : timing ? (timing === "board" || typeof timing === "object" ? "storyboard" : "timing") :
        playing === "tests" ? "storyTests" : mapping ? "map" :
        worldOpen && worldOpen.initial !== "rsTitle" && worldOpen.initial !== "wctTitle" ? worldOpen.initial : "script",
      busy: !!(locked || issue || !current || threadMode || discussion || notes),
    },
    navigate(target) {
      if (!canBranch || !current || locked || issue || discussion || notes) return false
      switch (target) {
        case "script": break
        case "assets": browseAssets(true); break
        case "recordings": setStudio(true); break
        case "dialogue": showDialogue(true); break
        case "cards": case "structure": showCards(target); break
        case "storylines": plan(true); break
        case "characters": showCast(true); break
        case "conversations": showConversations(true); break
        case "delivery": showDelivery(true); break
        case "localization": translate(true); break
        case "timing": case "storyboard": timeScene(target === "timing" ? true : "board"); break
        case "map": showMap({ start: current.scene.id, revision: current.revision }); break
        case "storyTests": play("tests"); break
        default: showWorld({ initial: target })
      }
      return true
    },
  })
  function findText(replace: boolean) {
    if (page && canBranch && !issue && !locked && !discussion) {
      showFind({ id, revision: page.revision, title: page.title, replace })
    }
  }
  function openMatch(match: Pick<Hit, "kind" | "field" | "sceneId" | "id" | "start" | "end" | "locale">, source = find?.revision) {
    if (!match.sceneId || !canBranch || source === undefined) return
    revision.current = source
    committed.current = undefined
    const locate = match.sceneId
    const text = match.kind === "block" && match.field === "text"
    depart()
    showFind(undefined)
    list(false)
    setThreadMode(false)
    visit({
      ...start,
      locate,
      focus: match.kind === "block" ? match.id : undefined,
      choice: match.kind === "choice" ? match.id : undefined,
      writingPlace: text
        ? { sceneId: locate, blockId: match.id, start: match.start, end: match.end, direction: "forward" }
        : undefined,
    })
    autoWrite.current = text
    openLocale.current = match.locale
  }
  useEffect(() => {
    if (discussion || !notes) return
    const warn = (event: Event) => {
      event.preventDefault()
      if (event.type === "plotema:before-close" && !locked) confirmLeave(true)
    }
    window.addEventListener("beforeunload", warn)
    window.addEventListener("plotema:before-close", warn)
    return () => {
      window.removeEventListener("beforeunload", warn)
      window.removeEventListener("plotema:before-close", warn)
    }
  }, [discussion, notes, locked])

  if (discussion) {
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        <PagedReview
          key={discussion.content.scene.id}
          entry={{ ...entry, title: page?.title ?? entry.title }}
          position={discussion.position}
          initialThread={discussion.threadId}
          initialNote={discussion.note}
          replyDrafts={replyDrafts}
          initialFilter={discussion.threadId ? reviewPlace.filter : undefined}
          selection={(selected) => { threadSelection.current = { search: threadSearch, selected } }}
          initial={discussion.content}
          user={user}
          readOnly={!!readOnly}
          onAccess={onAccess}
          unsent={unsent}
          close={(changed, drafts) => {
            keepDrafts(() => drafts)
            review(undefined)
            if (changed || discussion.content.revision !== current?.revision ||
              (discussion.threadId !== undefined && discussion.content.scene.id !== current?.scene.id)) {
              if (discussion.content.scene.id !== current?.scene.id) depart()
              revision.current = undefined
              visit({
                ...start,
                locate: discussion.content.scene.id,
                focus: discussion.threadId ? undefined : focus,
              })
            }
          }}
        />
      </Suspense>
    )
  }
  const problem = issue as { code?: string; message?: string } | undefined
  const stale = problem?.code === "conflict"
  const missingTerm = place.lineFilter?.termId && problem?.code === "invalid" && problem.message === "Unknown glossary term"
  const scope = threadMode ? "notePanel" : textScope ? "bdScript" : "scenes"
  const status = place.status ?? "all"
  const translationCheck = page?.glossaryCheck ?? page?.placeholderCheck ?? page?.limitCheck ?? page?.consistencyCheck
  const emptyResults = t(emptyResultLabel(page))
  const range =
    page && page.rows.length
      ? page.offset + 1 + "–" + (page.offset + page.rows.length) + " / " + page.matches
      : "0"
  const renderWriter = (manuscript: Content, manuscriptPosition: number, task?: import("./scheduleWritingModel").WritingVisit) => (
    <SceneWriter
      key={task?.content.scene.id}
      schedule={task?.step}
      account={user?.username}
      denied={() => onAccess?.(null)}
      unsentEdits={unsentEdits}
      id={id}
      projectTitle={page?.title ?? entry.title}
      search={canBranch ? { recent, history: rememberSearch } : undefined}
      position={manuscriptPosition}
      current={manuscript}
      rejoined={rejoined}
      inline={mapping?.draft?.inline}
      fromMap={mapping?.draft?.route}
      focus={task ? undefined : mapping?.draft ? mapping.draft.blockId : focus}
      initialPlace={task ? task.place : rejoined || mapping?.draft ? undefined : writingPlace}
      initialTimeline={undo}
      references={{ state: references, set: setReferences, scrolls: referenceScroll.current }}
      resume={resume}
      close={({ receipt, target, refresh, position, undo, destination, visible, scheduleIndex, version }) => {
        rememberUndo(undo)
        finishRejoin(undefined)
        if (task) {
          if (!destination) {
            if (receipt) updated?.(manuscript.revision, receipt)
            task.leave(version, position, scheduleIndex, visible)
            return
          }
          assign(false)
          writePath(undefined)
          revision.current = undefined
          committed.current = undefined
        }
        restoreCommand.current = !destination && !mapping?.draft ? "writer" : null
        write(false)
        if (mapping?.draft) {
          // Only resume the old route on the same scene lineage. A refresh
          // or a deliberate navigation can make the old endpoints invalid.
          if (destination || refresh || receipt?.reconciledFrom || visible.id !== manuscript.scene.id) {
            showMap(undefined)
          } else {
            showMap({
              start: mapping.start,
              revision: receipt?.revision ?? mapping.revision,
              focus: { sceneId: visible.id, blockId: target },
            })
            if (!receipt) return
            if (current?.scene.id !== receipt.scene.id && !(row?.line || place.query || place.status))
              depart()
            list(false)
          }
        }
        if (destination) {
          if (receipt) updated?.(manuscript.revision, receipt)
          if ("reference" in destination) {
            const returnTo = position?.sceneId === visible.id ? position : {
              sceneId: visible.id, blockId: target, start: 0, end: 0, direction: "none" as const,
            }
            // Re-read the active manuscript after a prior save or pane swap.
            // Preserve the split tabs and caret while editing the reference.
            revision.current = undefined
            committed.current = undefined
            visit({ ...start, locate: visible.id, writingPlace: returnTo })
            showWorld({ ...destination.reference, returnTo })
            return
          }
          if ("match" in destination) {
            openMatch(destination.match, destination.revision)
            return
          }
          if ("changed" in destination) {
            const { base, revision, changed, inserted } = destination
            if (inserted) {
              list(false)
              setThreadMode(false)
            }
            const split = inserted?.splitFrom ? { head: inserted.splitFrom, tail: inserted.sceneId } : undefined
            publishWording(base, revision, changed, false, split ? "splitScene" : inserted ? "pasteScript" : "replace",
              inserted?.sceneId ?? visible.id, inserted?.blockId, { split })
            return
          }
          if (destination.swap) {
            const key = tabKey(destination.swap)
            setReferences((state) => openReference(closeReference(state, key), {
              kind: "scene", targetId: visible.id, title: visible.title,
            }))
          }
          depart()
          revision.current = undefined
          const {sceneId, blockId} = destination
          visit({ ...start, locate: sceneId, writingPlace: {sceneId, blockId, start: 0, end: 0, direction: "none"} })
          autoWrite.current = true
          return
        }
        // An in-place swap can leave the reader, last save and
        // visible manuscript pointing to different scenes.
        if (rejoined || refresh || (receipt?.scene.id ?? manuscript.scene.id) !== visible.id) {
          if (receipt) updated?.(manuscript.revision, receipt)
          if (visible.id !== manuscript.scene.id) depart()
          revision.current = undefined
          visit({ ...start, locate: visible.id, focus: target })
        } else if (receipt) saved(manuscript.revision, receipt, receipt.speakers, target)
        rememberWriting(position)
      }}
    />
  )
  const writer = writing && manuscript && manuscriptPosition !== undefined && renderWriter(manuscript, manuscriptPosition)
  const exportButton = !issue && !readOnly && (!desktop || !managed) && (
    <Icon label={t("export") + " · .jsonl"} disabled={locked || !page} run={() => transfer(true)}>
      <Download />
    </Icon>
  )
  const reader = canBranch && page && {
    id,
    title: page.title,
    revision: page.revision,
    denied() {
      showScreenplay(undefined)
      onAccess?.(null)
    },
    close(reload: boolean) {
      showScreenplay(undefined)
      if (reload) refreshDialogueReader()
    },
    saved(receipt: SavedRevision, count: number) {
      showScreenplay(undefined)
      publishWording(page.revision, receipt.revision, count, false, "spSetup", row?.id)
    },
    jump(scene: string, block?: string) {
      showScreenplay(undefined)
      if (block) {
        openMatch({ kind: "block", id: block, sceneId: scene, field: "text", start: 0, end: 0 }, page.revision)
        return
      }
      list(false)
      setThreadMode(false)
      companion.current = { scene, revision: page.revision }
      revision.current = undefined
      follow(scene)
    },
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={locked}
      onOpenChange={(visible) => {
        if (!visible && !locked) leaveProject()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-browser" aria-label={t("pgBrowse")}>
          <header ref={header} className="pg-head row">
            <Icon label={t("projects")} disabled={busy} run={leaveProject}>
              <ArrowLeft />
            </Icon>
            {!issue && (
              <Icon className="pg-toggle" label={t("scenes")} disabled={busy} run={() => list(!listOnly)}>
                <PanelLeft />
              </Icon>
            )}
            <strong className="ellipsis">{issue ? t("pgBrowse") : (page?.title ?? entry.title)}</strong>
            {page && !issue && (
              <small>
                {t("revision")} {page.revision} · {t("scenes")} {page.total}
              </small>
            )}
            {!issue && hasUpdate && <SceneUpdates />}
            <div className="spacer" />
            {!issue && canBranch && (
              <Menu
                label={t("file")}
                style="pg-arrange"
                items={[
                  { id: "read", label: t("read"), icon: <BookOpen />, disabled: busy || !page },
                  { id: "setup", label: t("spSetup"), icon: <FileCog />, disabled: busy || !page || !row },
                  { id: "proof", label: t("spPages"), icon: <Printer />, disabled: busy || !page || !row },
                  { id: "editions", label: t("edArchive"), icon: <BookCopy />, disabled: busy || !page },
                ]}
                select={(item) => {
                  if (item === "editions" || item === "read" || item === "proof" || item === "setup")
                    showScreenplay(item)
                }}
              >
                <File className="pg-file" size={16} />
                <span>{t("file")}</span>
                <ChevronDown size={14} />
              </Menu>
            )}
            {!issue && canBranch && (
              <Icon label={t("findHeading")} disabled={busy || !page} run={() => findText(true)}>
                <Replace />
              </Icon>
            )}
            {!issue && canBranch && (
              <CommandStrip className="pg-actions">
                <Icon label={t("altTitle")} disabled={busy || !page} run={() => showAlternates(true)}>
                  <TextQuote />
                </Icon>
                <Icon label={t("cdTitle")} disabled={locked || !page} run={() => showCompare(true)}>
                  <FileDiff />
                </Icon>
                <Icon label={t("history")} disabled={busy || !page} run={() => showHistory(true)}>
                  <Clock />
                </Icon>
                <Button size="sm" variant="ghost" className="pg-dialogue" aria-label={t("dialogue")}
                  isDisabled={busy || !page} onPress={() => showDialogue(true)}>
                  <Table2 size={15} />
                  <span>{t("dialogue")}</span>
                </Button>
                <Button size="sm" variant="ghost" className="pg-assets" aria-label={t("assets")}
                  isDisabled={busy || !page} onPress={() => browseAssets(true)}>
                  <Images size={15} />
                  <span>{t("assets")}</span>
                </Button>
                <Icon label={t("mcCheck")} disabled={busy || !page} run={() => check(true)}>
                  <FileCheck2 />
                </Icon>
                <Icon label={t("pgCompact")} disabled={busy || !current} run={() => compact(true)}>
                  <FolderOpen />
                </Icon>
                <Icon label={t("tmSubtitles")} disabled={busy || !page}
                  run={() => page && caption({ revision: page.revision, title: page.title, current: row })}>
                  <Captions />
                </Icon>
                {exportButton}
                <Icon label={t("plPath")} disabled={busy || !page}
                  run={() => page && planRoute({ revision: page.revision, trigger: document.activeElement })}>
                  <Route />
                </Icon>
                <Icon label={t("liTitle")} disabled={locked || !current || !!row?.omitted}
                  run={() => current && compareLeads({ id, revision: current.revision, target: current.scene.id })}>
                  <GitMerge />
                </Icon>
                <Icon
                  label={t("map")}
                  disabled={busy || !current || !!row?.omitted}
                  run={() => current && showMap({ start: current.scene.id, revision: current.revision })}
                >
                  <Network />
                </Icon>
                <Button
                  size="sm"
                  variant="secondary"
                  className="pg-play"
                  aria-label={t("current")}
                  isDisabled={busy || !current || !!row?.omitted || listOnly}
                  onPress={() => play(true)}
                >
                  <Play size={15} />
                  <span>{t("play")}</span>
                </Button>
                <Button
                  className="pg-world"
                  size="sm"
                  variant="ghost"
                  aria-label={t("world")}
                  isDisabled={busy || !page}
                  onPress={() => showWorld({ initial: "world" })}
                >
                  <Globe2 size={15} />
                  <span>{t("world")}</span>
                </Button>
                <Button
                  className="pg-cast"
                  size="sm"
                  variant="ghost"
                  aria-label={t("characters")}
                  isDisabled={busy || !current}
                  onPress={() => showCast(true)}
                >
                  <UsersRound size={15} />
                  <span>{t("characters")}</span>
                </Button>
                <Icon label={t("knowledge")} disabled={busy || !page}
                  run={() => showWorld({ initial: "knowledge", blockId: focus })}>
                  <Brain />
                </Icon>
                <Icon label={t("locations")} disabled={busy || !page} run={() => showWorld({ initial: "locations" })}>
                  <MapPin />
                </Icon>
                <Icon label={t("structure")} disabled={busy || !row || !page} run={() => showCards("structure")}>
                  <FolderTree />
                </Icon>
                <Icon label={t("cards")} disabled={busy || !row || !page} run={() => showCards("cards")}>
                  <Columns3 />
                </Icon>
                <Icon label={t("delivery")} disabled={busy || !row || !page} run={() => showDelivery(true)}>
                  <Boxes />
                </Icon>
                <Icon label={t("conversations")} disabled={busy || !row || !page} run={() => showConversations(true)}>
                  <MessageSquareText />
                </Icon>
                <Icon label={t("rsTitle")} disabled={busy || !page} run={() => showWorld({ initial: "rsTitle" })}>
                  <Radio />
                </Icon>
                <Icon label={t("variables")} disabled={busy || !page} run={() => showWorld({ initial: "variables" })}>
                  <Variable />
                </Icon>
                <Icon label={t("objectives")} disabled={busy || !page} run={() => showWorld({ initial: "objectives" })}>
                  <Target />
                </Icon>
                <Icon label={t("chronology")} disabled={busy || !row || !page} run={() => showWorld({ initial: "chronology" })}>
                  <CalendarRange />
                </Icon>
                <Button
                  className="pg-plan"
                  size="sm"
                  variant="ghost"
                  aria-label={t("storylines")}
                  isDisabled={busy || !current}
                  onPress={() => plan(true)}
                >
                  <Layers3 size={15} />
                  <span>{t("storylines")}</span>
                </Button>
                <Icon label={t("breakdown")} disabled={busy || !row || !page} run={() => showWorld({ initial: "breakdown" })}>
                  <Tags />
                </Icon>
                <Icon
                  ref={recordingButton}
                  className="pg-recording"
                  label={t("recordings")}
                  disabled={busy || !page || (!!row && !current)}
                  run={() => setStudio(true)}
                >
                  <AudioLines />
                </Icon>
                <Icon label={t("sroTitle")} disabled={busy || !page} run={() => signOff(true)}>
                  <ClipboardCheck />
                </Icon>
                <Button
                  className="pg-schedule"
                  size="sm"
                  variant="ghost"
                  aria-label={t("axTitle")}
                  isDisabled={busy || !page}
                  onPress={() => assign(true)}
                >
                  <ClipboardList size={15} />
                  <span>{t("axTitle")}</span>
                </Button>
                <Menu
                  label={t("scriptOrder")}
                  style="pg-arrange"
                  items={[
                    {
                      id: "insert",
                      label: t("ipAction"),
                      icon: <Plus />,
                      disabled: busy || !current || page?.total === 20000,
                    },
                    {
                      id: "move",
                      label: t("pgMoveScene"),
                      icon: <MoveVertical />,
                      disabled: busy || !current || page?.total === 1,
                    },
                  ]}
                  select={(id) => arrange(id === "move" ? "move" : "insert")}
                >
                  <ListOrdered size={16} />
                  <span>{t("scriptOrder")}</span>
                  <ChevronDown size={14} />
                </Menu>
              </CommandStrip>
            )}
            {!entry.paged && exportButton}
            {!issue && entry.paged && (
              <Button
                size="sm"
                variant={readOnly ? "primary" : "ghost"}
                aria-label={t("notePanel")}
                isDisabled={busy || !current || !!row?.omitted || listOnly}
                onPress={() => {
                  if (current && row) review({ content: current, position: row.position })
                }}
                className="pg-discuss"
              >
                <MessagesSquare size={15} />
                <span>{t("notePanel")}</span>
              </Button>
            )}
            {!issue && entry.paged && !readOnly && (
              <Button
                size="sm"
                ref={editScene}
                aria-label={t("pgWrite")}
                isDisabled={busy || !current || !!row?.omitted || listOnly}
                onPress={() => write(true)}
              >
                <Pencil size={14} />
                <span>{t("pgWrite")}</span>
              </Button>
            )}
            {!issue && !entry.paged && (
              <Button
                aria-label={t("spToScript")}
                size="sm"
                isDisabled={busy || !current}
                onPress={() => void edit()}
              >
                {busy ? <Spinner size="sm" /> : <Pencil size={14} />}
                <span>{t("spToScript")}</span>
              </Button>
            )}
          </header>
          {!issue && canBranch && wording && wording.revision === page?.revision && (
            <div className="pg-wording row">
              <span role="status" className="ellipsis">
                {t(wording.label)} · {wording.count} · {t("revision")} {wording.revision}
              </span>
              <Button size="sm" variant="tertiary" onPress={() => void revertWording()} isDisabled={busy}>
                {wording.redo ? <Redo2 /> : <Undo2 />}
                {t(wording.redo ? "redo" : "undo")}
              </Button>
              <Icon label={t("close")} disabled={busy} run={() => markWording(undefined)}><X /></Icon>
            </div>
          )}
          {!issue && canBranch && page && !studio && !dialogueOpen && (
            <RecordingHistory
              id={id}
              revision={page.revision}
              history={dialogueHistory}
              disabled={locked || !!discussion}
              run={async (task) => {
                if (locked || discussion) return
                wait(true)
                try {
                  await task()
                } catch (error) {
                  if (mounted.current) fail(error)
                } finally {
                  if (mounted.current) wait(false)
                }
              }}
              restored={(receipt) => {
                updated?.(page.revision, { id, revision: receipt.revision, updatedAt: receipt.updatedAt })
                refreshDialogueReader()
              }}
            />
          )}
          {issue ? (
            <div className="pg-message" role="alert">
              <p>{missingTerm ? t("locTermMissing") : stale ? t("pgChanged") : failure(t, issue)}</p>
              {missingTerm ? (
                <Button variant="secondary" onPress={() => {
                  revision.current = undefined
                  fail(undefined)
                  applyLines()
                }}>
                  {t("findReset")}
                </Button>
              ) : (
                <Button variant="secondary" onPress={reload}>
                  {t(stale ? "latest" : "retry")}
                </Button>
              )}
            </div>
          ) : (
            <div className="pg-body" data-list={listOnly}>
              <aside ref={sidebar}>
                <Tabs
                  className="pg-scope"
                  selectedKey={scope}
                  onSelectionChange={(value) => {
                    setThreadMode(value === "notePanel")
                    if (value === "notePanel") return
                    const text = value === "bdScript"
                    // Empty modes share the same directory, selection and loaded scene.
                    if (!place.query.trim() && !place.lineFilter) setTextScope(text)
                    else filter(place.query, place.status, text)
                  }}
                >
                  <Tabs.ListContainer>
                    <Tabs.List aria-label={t("search")}>
                      {(["scenes", "bdScript", ...(entry.paged ? ["notePanel" as const] : [])] as const).map(
                        (key) => (
                          <Tabs.Tab isDisabled={busy} id={key} key={key} render={renderTab(panelId, key)}>
                            {t(key)}
                            <Tabs.Indicator />
                          </Tabs.Tab>
                        ),
                      )}
                    </Tabs.List>
                  </Tabs.ListContainer>
                </Tabs>
                <div className="pg-directory" {...tabPanel(panelId, scope)}>
                  {threadMode ? (
                    <ScriptThreads
                      id={id}
                      search={threadSearch}
                      sceneId={row?.id}
                      user={user}
                      change={searchThreads}
                      open={discuss}
                      review={canBranch && page && user?.role !== "reviewer" ? reviewProposals : undefined}
                      reviewing={!!proposals}
                      onAccess={onAccess}
                      busy={busy}
                    />
                  ) : (
                    <>
                      <SearchField
                        aria-label={t(language ? "pgSearchPair" : textScope ? "findQuery" : "spSearch")}
                        isDisabled={busy}
                        value={place.query}
                        onChange={(q) => filter(q, place.status)}
                      >
                        <SearchField.Group>
                          <SearchField.SearchIcon />
                          <SearchField.Input
                            maxLength={160}
                            placeholder={t(language ? "pgSearchPair" : textScope ? "findQuery" : "spSearch")}
                          />
                          <SearchField.ClearButton aria-label={t("clear")} />
                        </SearchField.Group>
                      </SearchField>
                      <div className="row pg-filters">
                        <strong className="ellipsis">
                          {t(language ? "locMatching" : textScope && (place.query.trim() || place.lineFilter) ? "pgHits" : "scenes")}
                        </strong>
                        <div className="spacer" />
                        <Menu
                          label={t("status")}
                          valueLabel={t(status)}
                          items={statuses.map((id) => ({
                            id,
                            label: t(id),
                            icon: status === id ? <Check /> : undefined,
                            disabled: busy,
                          }))}
                          select={(value) =>
                            filter(place.query, value === "all" ? undefined : (value as Status))
                          }
                        >
                          {status !== "all" && <StatusIcon status={status} />}
                          {t(status)}
                          <ChevronDown size={14} />
                        </Menu>
                        {canBranch && (
                          <Icon label={t("projectSearch")} disabled={busy || !page} run={() => findText(false)}>
                            <Search />
                          </Icon>
                        )}
                        {textScope && (
                          <Icon
                            label={t("pgLineFilters")}
                            disabled={busy || !page}
                            run={() => setFiltering(true)}
                          >
                            <SlidersHorizontal />
                          </Icon>
                        )}
                      </div>
                      {place.lineFilter && (
                        <div className="row pg-active-filter">
                          <Button
                            size="sm"
                            variant="secondary"
                            isDisabled={busy || !page}
                            onPress={() => setFiltering(true)}
                          >
                            <span className="ellipsis" title={filterLabel}>
                              {filterLabel}
                            </span>
                          </Button>
                          <Icon label={t("findReset")} disabled={busy} run={() => applyLines()}>
                            <X />
                          </Icon>
                        </div>
                      )}
                      {translationCheck && (
                        <div className="pg-translation-check">
                          <div role="status">
                            {page?.glossaryCheck && <span>{t("locGlossary")} · {page.glossaryCheck.terms}</span>}
                            {page?.glossaryCheck?.terms !== 0 && (
                              <span>{t("locCheckedTranslations")} · {translationCheck.checked}</span>
                            )}
                          </div>
                          {translationCheck.truncated && !!page?.rows.length && <span role="alert">{t("locWarning")}</span>}
                        </div>
                      )}
                      {page?.rows.length ? (
                        <ListBox
                          aria-label={t("scenes")}
                          className="pg-list"
                          selectionMode="single"
                          disallowEmptySelection
                          selectedKeys={row ? [rowId(row)] : []}
                          onSelectionChange={(keys) => {
                            if (busy || keys === "all" || !keys.size) return
                            const next = page.rows.findIndex((r) => keys.has(rowId(r)))
                            if (next >= 0) selectRow(next)
                          }}
                        >
                          {page.rows.map((r, i) => (
                            <ListBox.Item
                              key={rowId(r)}
                              id={rowId(r)}
                              textValue={
                                r.line
                                  ? [
                                      r.title,
                                      ...(r.line.name ? [r.line.name] : []),
                                      r.line.choice ? t("objChoice") + " " + (r.line.index + 1) : r.line.index + 1,
                                      r.line.excerpt.before + r.line.excerpt.match + r.line.excerpt.after,
                                    ].join(" · ")
                                  : r.title
                              }
                              isDisabled={busy}
                              onPress={() => {
                                selectRow(i)
                                list(false)
                              }}
                            >
                              <span className="pg-num">
                                {sceneLabel({ productionNumber: r.number ?? undefined }, r.position)}
                              </span>
                              <span className="pg-title">
                                <strong className="ellipsis">
                                  {r.line && (
                                    <span className="pg-line-no">
                                      {r.line.choice ? t("objChoice") : "¶"} {r.line.index + 1}
                                    </span>
                                  )}
                                  {r.omitted ? t("spOmitted") : r.title}
                                </strong>
                                {r.line?.voice && (
                                  <small className="pg-cue-detail">
                                    <span className="ellipsis">{r.line.name || t("psNone")}</span>
                                    <RecordingStatus voice={r.line.voice} />
                                  </small>
                                )}
                                {r.line ? (
                                  <small className="pg-excerpt">
                                    <Snippet value={r.line.excerpt} />
                                  </small>
                                ) : (
                                  r.heading && !r.omitted && <small className="ellipsis">{r.heading}</small>
                                )}
                                {language && r.line && (
                                  <small className="pg-excerpt pg-target-result">
                                    <strong>{t(progressKey(r.line.translation?.status ?? "missing"))}</strong>
                                    {r.line.translation && <Snippet value={r.line.translation.excerpt} />}
                                  </small>
                                )}
                                {r.line?.placeholderIssue && <PlaceholderWarning issue={r.line.placeholderIssue} />}
                                {r.line?.limitIssues?.map((issue) => (
                                  <LimitWarning key={issue.code} issue={issue} />
                                ))}
                                {r.line?.inconsistentWith && (
                                  <small className="pg-translation-issue" title={t("locInconsistent")}>
                                    <GitCompareArrows size={13} aria-label={t("locInconsistent")} />
                                    <span className="ellipsis"><Snippet value={r.line.inconsistentWith.excerpt} /></span>
                                  </small>
                                )}
                                {r.line?.termIssue && (
                                  <small className="pg-translation-issue pg-term-issue" title={t("locRequired") + " · " +
                                    r.line.termIssue.source + " → " + r.line.termIssue.target}>
                                    <BookOpen size={13} aria-label={t("locRequired")} />
                                    <span className="ellipsis">
                                      <bdi>{r.line.termIssue.source}</bdi> → <bdi>{r.line.termIssue.target}</bdi>
                                    </span>
                                    {r.line.termIssue.count > 1 && <strong>+{r.line.termIssue.count - 1}</strong>}
                                  </small>
                                )}
                              </span>
                              <StatusIcon status={r.status} />
                            </ListBox.Item>
                          ))}
                        </ListBox>
                      ) : (
                        <div className="pg-message" role={translationCheck?.truncated ? "alert" : translationCheck ? "status" : undefined}>
                          {page ? emptyResults : <Spinner aria-label={t("loading")} />}
                        </div>
                      )}
                      <Pagination aria-label={t("scenes")} size="sm">
                        <Pagination.Summary aria-live="polite">
                          {page ? range : ""}{translationCheck?.truncated && "…"}
                        </Pagination.Summary>
                        <Pagination.Content>
                          <Pagination.Item>
                            <Pagination.Previous
                              aria-label={t("readerPrevPage")}
                              isDisabled={busy || !page?.offset}
                              onPress={() => turn(-1)}
                            >
                              <Pagination.PreviousIcon />
                            </Pagination.Previous>
                          </Pagination.Item>
                          <Pagination.Item>
                            <Pagination.Next
                              aria-label={t("readerNextPage")}
                              isDisabled={busy || !page || page.offset + page.pageSize >= page.matches}
                              onPress={() => turn(1)}
                            >
                              <Pagination.NextIcon />
                            </Pagination.Next>
                          </Pagination.Item>
                        </Pagination.Content>
                      </Pagination>
                    </>
                  )}
                </div>
              </aside>
              <div className="pg-right">
                <div className="row pg-tools">
                  <div className="pg-trail">
                    <Icon label={t("back")} disabled={busy || !page || !back} run={() => move(false)}>
                      <ArrowLeft />
                    </Icon>
                    <Icon label={t("navForward")} disabled={busy || !page || !ahead} run={() => move(true)}>
                      <ArrowRight />
                    </Icon>
                  </div>
                  {row && (
                    <>
                      <StatusIcon status={row.status} />
                      <span>{t(row.status)}</span>
                      <span className="ellipsis">{row.omitted ? t("spOmitted") : row.title}</span>
                    </>
                  )}
                  <span className="spacer" />
                  {canBranch && current && row && !row.omitted && (
                    <Icon label={t(current.scene.blocks.length ? "tmTitle" : "storyboard")} disabled={busy} run={() => timeScene(true)}>
                      {current.scene.blocks.length ? <Timer /> : <PanelsTopLeft />}
                    </Icon>
                  )}
                  {!readOnly && current && row && !row.omitted && (
                    <Button
                      size="sm"
                      variant={language ? "secondary" : "ghost"}
                      aria-label={t("pgTranslate")}
                      className="pg-translate"
                      isDisabled={busy}
                      onPress={() => translate(true)}
                    >
                      <Languages size={15} />
                      <span>{t("pgTranslate")}</span>
                    </Button>
                  )}
                  <Icon
                    disabled={busy || !page || page.offset + index === 0}
                    label={t(row?.line ? "findPrev" : "previous")}
                    run={() => step(-1)}
                  >
                    <ChevronLeft />
                  </Icon>
                  <Icon
                    disabled={busy || !page || page.offset + index + 1 >= page.matches}
                    label={t(row?.line ? "findNext" : "next")}
                    run={() => step(1)}
                  >
                    <ChevronRight />
                  </Icon>
                </div>
                {!readOnly && current && language && row?.line?.inconsistentWith && (
                  <div className="pg-take-bar row">
                    <span className="ellipsis">{t("locInconsistent")}</span>
                    <span className="spacer" />
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={busy}
                      onPress={({ target }) => compareFinals({ trigger: target })}
                    >
                      <GitCompareArrows size={15} /> {t("locCompareTranslations")}
                    </Button>
                  </div>
                )}
                {dialogue && current && (
                  <div className="pg-take-bar row">
                    <strong className="ellipsis">{current.speakers[dialogue.speaker] || t("psNone")}</strong>
                    {dialogue.meta?.direction && (
                      <span className="ellipsis" title={dialogue.meta.direction}>
                        {dialogue.meta.direction}
                      </span>
                    )}
                    <span className="spacer" />
                    {readOnly || !dialogue.text.trim() ? (
                      <RecordingStatus voice={dialogue.meta?.voice ?? "pending"} />
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        aria-label={t("pgTake")}
                        isDisabled={busy}
                        onPress={() => record(true)}
                      >
                        <RecordingStatus voice={dialogue.meta?.voice ?? "pending"} />
                        <ChevronDown size={13} />
                      </Button>
                    )}
                  </div>
                )}
                {current && row ? (
                  <div
                    ref={sheet}
                    key={row.id}
                    className="pg-scroll"
                    tabIndex={0}
                    role="group"
                    aria-label={row.title}
                  >
                    <div className="read-page">
                      {!row.omitted && current.scene.synopsis.trim() && (
                        <div className="pg-synopsis">
                          <strong>{t("synopsis")}</strong>
                          <p>{current.scene.synopsis}</p>
                        </div>
                      )}
                      <Chapter
                        scene={current.scene}
                        index={row.position}
                        cast={new Map(Object.entries(current.speakers))}
                        numbered={false}
                        visits={false}
                        focus={focus}
                        edit={busy || readOnly ? undefined : rewrite}
                      />
                      {!row.omitted && !current.scene.blocks.length && <small>{t("emptyScene")}</small>}
                      {!row.omitted && (canBranch || !!current.scene.choices.length) && (
                        <div className="pg-choices">
                          <div className="row">
                            <strong>{t("choices")}</strong>
                            {canBranch && (
                              <>
                                <span className="spacer" />
                                <Icon label={t("objectives") + " · " + row.title} disabled={busy}
                                  run={() => showWorld({
                                    initial: "objectives", objective: { link: { kind: "scene", id: row.id } },
                                  })}>
                                  <Target />
                                </Icon>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  isDisabled={busy}
                                  onPress={() => editBranch({})}
                                >
                                  <Plus size={14} />
                                  {t("newChoice")}
                                </Button>
                              </>
                            )}
                          </div>
                          {current.scene.choices.map((c) => (
                            <div className="row" key={c.id} data-selected-choice={c.id === choiceFocus}>
                              <Button
                                variant="secondary"
                                className="pg-follow"
                                isDisabled={busy || !c.target}
                                onPress={() => follow(c.target)}
                              >
                                {c.label || t(c.target ? "next" : "end")}
                                <ArrowUpRight size={16} />
                              </Button>
                              {canBranch && (
                                <Icon
                                  label={t("editChoice") + " · " + (c.label || t("continue"))}
                                  disabled={busy}
                                  run={() => editBranch({ choice: c })}
                                >
                                  <Pencil />
                                </Icon>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="pg-message">
                    {page && !row ? emptyResults : <Spinner aria-label={t("loading")} />}
                  </div>
                )}
              </div>
            </div>
          )}
          {proposals && canBranch && page && (
            <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
              <ProjectSuggestions
                entry={{ ...entry, title: page.title, revision: page.revision }}
                filter={proposals}
                replyDrafts={replyDrafts}
                user={user}
                onAccess={onAccess}
                close={(receipt, latest) => {
                  reviewProposals(undefined)
                  if (receipt) updated?.(receipt.revision - 1, receipt)
                  if (receipt || latest !== page.revision) refreshDialogueReader()
                }}
              />
            </Suspense>
          )}
          {dialogueOpen && !studio && !worldOpen && canBranch && page && (
            <ScriptDialogue
              key={dialogueRevision ?? page.revision}
              id={id}
              revision={dialogueRevision ?? page.revision}
              title={page.title}
              scene={current?.scene}
              session={dialogueSession}
              history={dialogueHistory}
              record={setStudio}
              responses={(responseLines) => showWorld({ initial: "rsTitle", responseLines })}
              unsentEdits={unsentEdits}
              saved={(receipt, base) => {
                updated?.(base ?? dialogueRevision ?? page.revision, receipt)
                setSyncedRevision(receipt.reconciledFrom ? receipt.revision : undefined)
                setDialogueRevision(receipt.revision)
              }}
              refresh={refreshDialogueReader}
              close={() => {
                showDialogue(false)
                if (dialogueRevision !== undefined) refreshDialogueReader()
              }}
              denied={() => {
                setDialogueRevision(undefined)
                showDialogue(false)
                onAccess?.(null)
              }}
              open={(sceneId, lineId, locale) => {
                setDialogueRevision(undefined)
                showDialogue(false)
                openMatch({ kind: "block", id: lineId, sceneId, field: locale ? "translation" : "text",
                  start: 0, end: 0, locale }, dialogueRevision ?? page.revision)
              }}
            />
          )}
          {filtering && page && (
            <ScriptLineFilters
              source={readOnly ? undefined : { id, revision: page.revision }}
              scene={current?.scene}
              initial={place.lineFilter}
              termSource={page.termSource}
              apply={applyLines}
              close={() => setFiltering(false)}
            />
          )}
          {find && canBranch && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <Find
                paged
                project={find}
                replace={find.replace}
                open={openMatch}
                scene={current?.scene}
                recent={recent}
                history={rememberSearch}
                close={() => showFind(undefined)}
                change={(base, saved, count) => publishWording(base, saved, count, false, "replace")}
              />
            </Suspense>
          )}
          {comparing && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptDraftCompare
                id={id}
                revision={page.revision}
                close={(refresh) => {
                  showCompare(false)
                  if (refresh) refreshDialogueReader()
                }}
                published={(base, saved, count) => publishWording(base, saved, count, false, "cdTitle")}
              />
            </Suspense>
          )}
          {alternates && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <Alternates
                project={{ id, revision: page.revision, title: page.title, paged: true, scenes: [], characters: [] }}
                lineId=""
                unsentEdits={unsentEdits}
                guard={alternateGuard}
                shared={!desktop && !user}
                close={() => showAlternates(false)}
                jump={(sceneId, lineId) => {
                  showAlternates(false)
                  visit({ ...start, locate: sceneId, focus: lineId, choice: lineId })
                }}
                apply={async (base, picks) => {
                  const key = JSON.stringify([id, base, picks])
                  if (alternateAttempt.current?.key !== key) {
                    alternateAttempt.current = { key, requestId: uid() }
                  }
                  const saved = await commitScriptRevision<{ revision: number }>("alternateApply", {
                    id, revision: base, picks, paged: true, requestId: alternateAttempt.current.requestId,
                  })
                  publishWording(base, saved.revision, picks.length, false)
                }}
              />
            </Suspense>
          )}
          {history && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <History
                project={{ ...entry, revision: page.revision, title: page.title, scenes: [], characters: [] }}
                close={() => showHistory(false)}
                restorePaged={async (fromRevision, requestId) => {
                  await commitScriptRevision("restoreScriptRevision", { id, revision: page.revision, fromRevision, requestId })
                  if (!mounted.current) return
                  showHistory(false)
                  revision.current = undefined
                  committed.current = undefined
                  remember(emptySteps)
                  visit({ ...start, locate: current?.scene.id, fallbackToStart: true })
                }}
                restorePagedText={async (base, lineId, fromRevision, locale, sceneId) => {
                  const target = await call<Page>("scriptPage", { id, revision: base, locate: sceneId })
                  const position = target.rows.find((scene) => scene.id === sceneId)?.position
                  if (position === undefined) throw { code: "conflict" }
                  await call("restoreScriptText", { id, revision: base, lineId, fromRevision, locale, sceneId, position })
                  if (!mounted.current) return
                  revision.current = undefined
                  committed.current = undefined
                  remember(emptySteps)
                  visit({ ...start, locate: sceneId, focus: lineId, choice: lineId })
                }}
              />
            </Suspense>
          )}
          {assets && !worldOpen && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptAssets position={assetLocation} id={id} title={page.title} revision={page.revision} unsentEdits={unsentEdits}
                saved={(next) => {
                  // Media edits preserve scene order and line IDs. Keep the
                  // current position and load the new references on this revision.
                  committed.current = undefined
                  revision.current = next
                  setPage({ ...page, revision: next })
                }}
                close={() => browseAssets(false)}
                navigate={({ ref, context, primary }) => {
                  // Return to this file and usage filter when the author
                  // closes the board, unless they jump to a manuscript scene.
                  if (ref.kind === "floor" && context) {
                    showWorld({ initial: "locations", targetId: context, floorId: ref.id })
                    return
                  }
                  if (ref.kind === "location") {
                    showWorld({ initial: "locations", targetId: ref.id, floorId: primary === "arMap" ? "" : undefined })
                    return
                  }
                  if (ref.kind === "entry") {
                    showWorld({ initial: "world", targetId: ref.id })
                    return
                  }
                  browseAssets(false)
                  if (ref.kind === "character") {
                    if (!current) visit({ ...start })
                    showCast(ref.id)
                    return
                  }
                  list(false)
                  follow(ref.owner ?? ref.id, ref.kind === "cue" ? ref.id : undefined)
                  if (ref.kind === "panel" && ref.owner)
                    openPanel.current = { scene: ref.owner, panel: ref.id }
                }}
              />
            </Suspense>
          )}
          {checking && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <MediaCheck id={id} revision={page.revision} close={() => check(false)} />
            </Suspense>
          )}
          {leaving && (
            <Popup
              title={t("projects")}
              button={t("recDrop")}
              danger
              close={() => confirmLeave(false)}
              submit={close}
            >
              <p>{t("readerDiscard")}</p>
              <Button type="button" variant="secondary" onPress={() => void download(t("notePanel"), "txt", notes)}>
                {t("accessNotes")}
              </Button>
            </Popup>
          )}
          {compacting && canBranch && page && current && (
            <ChangeFormat
              entry={{ ...entry, revision: page.revision, title: page.title }}
              close={() => compact(false)}
              submit={async (requestId) => {
                const project = await commitScriptRevision<Project>("compactScript", { id, revision: page.revision, requestId })
                if (mounted.current) open(project, current.scene.id, entry.access ?? "owner", {
                  position: positionInScript,
                  assets: assetLocation.current,
                  recording: recordingLocation.current,
                  dialogue: dialogueSession.current,
                  navigation,
                  reviews: reviewPlace,
                  replyDrafts,
                  references: { state: references, scrolls: referenceScroll.current },
                  undo,
                })
              }}
            />
          )}
          {studio && canBranch && page && (handoff || !row || current || !!issue) && (
            <Suspense>
              <ScriptRecording
                unsentEdits={unsentEdits}
                position={recordingLocation}
                dialogue={handoff}
                history={dialogueHistory}
                saved={(previous, receipt) => {
                  updated?.(previous, receipt)
                  if (handoff) setDialogueRevision(receipt.revision)
                }}
                id={id}
                revision={handoff?.source.revision ?? page.revision}
                current={handoff ? undefined : current}
                speaker={handoff ? handoff.seed.speaker : dialogue?.speaker || place.lineFilter?.speaker?.id}
                voice={handoff ? undefined : place.lineFilter?.voice}
                locale={handoff ? handoff.seed.locale : language}
                close={(changed) => {
                  setStudio(false)
                  if (changed && !handoff) {
                    restoreCommand.current = recordingButton.current
                    refreshDialogueReader()
                  }
                }}
              />
            </Suspense>
          )}
          {timing && canBranch && current && row && (
            <Suspense>
              <ScriptTiming
                initialBoard={timing === "board"}
                panel={typeof timing === "object" ? timing.panel : undefined}
                key={JSON.stringify([id, current.revision, row.id])}
                id={id}
                position={row.position}
                current={current}
                focus={focus}
                unsentEdits={unsentEdits}
                denied={() => onAccess?.(null)}
                close={(sceneId, version, focus) => {
                  timeScene(false)
                  if (version !== current.revision || sceneId !== row.id) {
                    if (sceneId !== row.id || row.line || place.query || place.status) depart()
                    revision.current = undefined
                    visit({ ...start, locate: sceneId, focus, fallbackToStart: true })
                  } else if (focus) follow(row.id, focus)
                }}
                saved={(previous, receipt, label) => {
                  if ("scene" in receipt) updated?.(previous, receipt)
                  // Use the acknowledged head, including any intervening saves
                  // that were reconciled before the timing edit landed.
                  markWording({ revision: receipt.revision, count: 1, redo: false, requestId: uid(), label })
                  rememberUndo(undefined)
                  setSyncedRevision(receipt.reconciledFrom ? receipt.revision : undefined)
                }}
              />
            </Suspense>
          )}
          {comparison && !readOnly && current && language && row?.line?.inconsistentWith && (
            <ScriptTranslationComparison
              id={id}
              current={current}
              locale={language}
              position={row.position}
              lineId={row.line.id}
              other={row.line.inconsistentWith}
              close={() => compareFinals(undefined)}
              denied={() => {
                compareFinals(undefined)
                onAccess?.(null)
              }}
              latest={() => {
                compareFinals(undefined)
                reload()
              }}
              edit={(draft) => {
                compareFinals(undefined)
                translate(draft ?? true)
              }}
              follow={({ sceneId, lineId }) => {
                compareFinals(undefined)
                depart()
                list(false)
                visit({
                  text: true, query: "", offset: 0,
                  lineFilter: { locale: language, inconsistentFinals: true },
                  expected: { sceneId, lineId },
                })
              }}
            />
          )}
          {translating && !readOnly && current && row && (
            <Suspense>
              <ScriptTranslations
                id={id}
                exchange={exchange}
                position={row.position}
                current={current}
                paged={entry.paged}
                initial={language ?? lastLocale}
                suggestion={typeof translating === "object" ? translating : undefined}
                limits={place.lineFilter?.translationLimits}
                focus={choiceFocus ?? focus}
                unsentEdits={unsentEdits}
                close={() => translate(false)}
                search={searchTranslations}
                termSaved={(locale, receipt, addedOrRemovedTerm) => {
                  translate(false)
                  rememberLocale(locale)
                  list(false)
                  setThreadMode(false)
                  publishWording(current.revision, receipt.revision, 1, false, "locGlossary",
                    current.scene.id, undefined, { addedOrRemovedTerm })
                }}
                saved={(locale, receipt) => {
                  translate(false)
                  rememberLocale(locale)
                  if (language) {
                    const first = page!.rows.findIndex((r) => r.id === row.id)
                    refreshQueue(current, receipt, first)
                  } else saved(current.revision, receipt, current.speakers, focus, choiceFocus)
                }}
              />
            </Suspense>
          )}
          {taking && !readOnly && dialogue && current && row && (
            <RecordingReview
              speaker={current.speakers[dialogue.speaker]}
              line={dialogue}
              close={() => record(false)}
              save={async (recording) => {
                try {
                  const receipt = await call<SavedParagraph>("saveParagraph", {
                    id,
                    revision: current.revision,
                    position: row.position,
                    sceneId: current.scene.id,
                    lineId: dialogue.id,
                    text: dialogue.text,
                    recording,
                    reconcile: entry.paged || undefined,
                  })
                  if (!mounted.current) return
                  record(false)
                  refreshQueue(current, receipt, index)
                } catch (error) {
                  if ((error as { code?: string })?.code !== "conflict") throw error
                  record(false)
                  fail(error)
                }
              }}
            />
          )}
          {subtitles && canBranch && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptSubtitles
                id={id}
                {...subtitles}
                close={() => caption(undefined)}
                denied={() => {
                  caption(undefined)
                  onAccess?.(null)
                  fail({ code: "forbidden" })
                }}
              />
            </Suspense>
          )}
          {exporting && page && (
            <ScriptTransfer
              key={page.revision}
              id={id}
              revision={page.revision}
              title={page.title}
              close={(refresh) => {
                transfer(false)
                if (refresh) refreshDialogueReader()
              }}
            />
          )}
          {editorial && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptReviews
                entry={{...entry, revision:page.revision, title:page.title,initialScene:row?.omitted ? undefined : row?.id}}
                username={user?.username}
                unsentEdits={unsentEdits}
                close={(version) => {
                  signOff(false)
                  if (version !== page.revision) refreshDialogueReader()
                }}
                write={(locate) => {
                  signOff(false)
                  revision.current = undefined
                  committed.current = undefined
                  list(false)
                  setThreadMode(false)
                  depart()
                  visit({ ...start, locate })
                }}
              />
            </Suspense>
          )}
          {assigning && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptAssignments
                id={id}
                title={page.title}
                revision={page.revision}
                account={user?.username}
                unsentEdits={unsentEdits}
                current={row?.omitted ? undefined : row?.id}
                writer={(task) => renderWriter(task.content, task.step.rows[task.step.index].index, task)}
                denied={() => onAccess?.(null)}
                close={(version) => {
                  assign(false)
                  if (version !== page.revision) refreshDialogueReader()
                }}
                visit={(locate) => {
                  assign(false)
                  revision.current = undefined
                  committed.current = undefined
                  list(false)
                  setThreadMode(false)
                  depart()
                  visit({ ...start, locate })
                }}
              />
            </Suspense>
          )}
          {planning && current && row && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptStorylines
                id={id}
                title={page?.title ?? entry.title}
                current={row}
                revision={current.revision}
                unsentEdits={unsentEdits}
                saved={(r) =>
                  updated?.(r.revision - 1, {
                    id,
                    revision: r.revision,
                    updatedAt: r.updatedAt,
                    scene: current.scene,
                  })
                }
                close={(reload, target) => {
                  plan(false)
                  if (!reload) return
                  if (target) depart()
                  list(false)
                  revision.current = undefined
                  visit({
                    ...start,
                    locate: target?.scene.id ?? current.scene.id,
                    focus: target?.anchor?.kind === "line" ? target.anchor.id : undefined,
                    choice: target?.anchor?.kind === "choice" ? target.anchor.id : undefined,
                  })
                }}
              />
            </Suspense>
          )}
          {screenplay === "editions" && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <PagedEditions
                key={page.revision}
                id={id}
                revision={page.revision}
                denied={() => {
                  showScreenplay(undefined)
                  onAccess?.(null)
                }}
                close={(refresh) => {
                  showScreenplay(undefined)
                  if (refresh) refreshDialogueReader()
                }}
              />
            </Suspense>
          )}
          {screenplay === "read" && reader && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptReadthrough key={reader.revision} {...reader} />
            </Suspense>
          )}
          {(screenplay === "proof" || screenplay === "setup") && reader && row && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptScreenplay
                key={reader.revision}
                {...reader}
                mode={screenplay}
                current={row.id}
                unsentEdits={unsentEdits}
              />
            </Suspense>
          )}
          {delivery && canBranch && page && row && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptDelivery
                id={id}
                exchange={exchange}
                title={page.title}
                revision={page.revision}
                current={row.id}
                settings={deliveryOptions}
                update={configureDelivery}
                {...{ playtest, keepPlaytest, unsentEdits }}
                denied={() => {
                  showDelivery(false)
                  onAccess?.(null)
                }}
                close={(refresh) => {
                  showDelivery(false)
                  if (refresh) refreshDialogueReader()
                }}
                saved={(previous, receipt) => updated?.(previous, receipt)}
                go={(scene, line, choice) => {
                  showDelivery(false)
                  depart()
                  list(false)
                  setThreadMode(false)
                  revision.current = undefined
                  visit({ ...start, locate: scene, focus: choice ? undefined : line, choice: choice ? line : undefined })
                  if (choice) requestedChoice.current = line
                }}
                objective={(objective) => {
                  showDelivery(false)
                  refreshDialogueReader()
                  showWorld({ initial: "objectives", objective })
                }}
                review={(content, position, note) => {
                  showDelivery(false)
                  review({ content, position, note })
                }}
                search={searchTranslations}
              />
            </Suspense>
          )}
          {conversations && canBranch && page && row && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptConversations
                id={id}
                title={page.title}
                current={row.id}
                revision={page.revision}
                unsentEdits={unsentEdits}
                denied={() => {
                  showConversations(false)
                  onAccess?.(null)
                }}
                saved={(receipt) => updated?.(receipt.revision - 1, receipt)}
                map={(start, version) => {
                  showConversations(false)
                  if (version !== page.revision) refreshDialogueReader()
                  showMap({ start, revision: version })
                }}
                close={(reload, scene, focus) => {
                  showConversations(false)
                  if (scene) {
                    depart()
                    list(false)
                    setThreadMode(false)
                    revision.current = undefined
                    visit({ ...start, locate: scene, focus, fallbackToStart: true })
                  } else if (reload) refreshDialogueReader()
                }}
              />
            </Suspense>
          )}
          {cards && canBranch && page && row && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptCards
                mode={cards}
                alongside={row.omitted ? undefined : (tab, version) => {
                  showCards(undefined)
                  setReferences((state) => openReference(state, tab))
                  list(false)
                  setThreadMode(false)
                  companion.current = { scene: row.id, revision: version }
                  revision.current = undefined
                  visit({ ...start, locate: row.id })
                }}
                map={(initialGroup, start, version) => {
                  showCards(undefined)
                  if (version !== page.revision) refreshDialogueReader()
                  showMap({ initialGroup, start, revision: version })
                }}
                id={id}
                current={row.id}
                username={user?.username}
                revision={page.revision}
                title={page.title}
                unsentEdits={unsentEdits}
                denied={() => {
                  showCards(undefined)
                  onAccess?.(null)
                }}
                saved={(receipt) => updated?.(receipt.revision - 1, receipt)}
                close={(reload, scene, focus) => {
                  showCards(undefined)
                  if (scene) {
                    depart()
                    list(false)
                    setThreadMode(false)
                    revision.current = undefined
                    visit({ ...start, locate: scene, focus })
                  } else if (reload) {
                    committed.current = undefined
                    revision.current = undefined
                    visit({ ...place, index, expected: { sceneId: row.id, lineId: row.line?.id } })
                  }
                }}
              />
            </Suspense>
          )}
          {worldOpen && canBranch && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptWorld
                {...worldOpen}
                fromAssets={assets}
                fromReference={!!worldOpen.returnTo}
                fromWriter={worldOpen.initial === "breakdown" && !!worldOpen.blockId}
                source={worldOpen.returnTo ? undefined : current?.scene}
                savedVisit={savedVisit}
                sceneId={row?.id ?? ""}
                id={id}
                username={user?.username}
                revision={dialogueOpen ? dialogueRevision ?? page.revision : page.revision}
                title={page.title}
                unsentEdits={unsentEdits}
                denied={() => {
                  showWorld(false)
                  showDialogue(false)
                  setDialogueRevision(undefined)
                  browseAssets(false)
                  onAccess?.(null)
                }}
                saved={(receipt) => {
                  updated?.(receipt.revision - 1, receipt)
                  if (dialogueOpen) setDialogueRevision(receipt.revision)
                }}
                close={(reload, scene, focus, choice, editChoice, passage, reading) => {
                  showWorld(false)
                  if (dialogueOpen) {
                    if (!scene && (!reload || dialogueRevision !== undefined)) return
                    showDialogue(false)
                    setDialogueRevision(undefined)
                  }
                  if (scene && focus && passage) {
                    browseAssets(false)
                    openMatch({
                      sceneId: scene, kind: "block", id: focus, field: "text",
                      start: passage.start, end: passage.end,
                    }, passage.revision)
                  } else if (scene) {
                    browseAssets(false)
                    depart()
                    list(false)
                    setThreadMode(false)
                    revision.current = undefined
                    visit({ ...start, locate: scene, focus, choice })
                    readAt(reading)
                    if (editChoice) requestedChoice.current = choice
                  } else if (worldOpen.returnTo) {
                    const writingPlace = worldOpen.returnTo
                    revision.current = undefined
                    visit({ ...start, locate: writingPlace.sceneId, writingPlace })
                    autoWrite.current = true
                  } else if (reload) refreshDialogueReader()
                }}
              />
            </Suspense>
          )}
          {characters && current && row && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptCast
                denied={onAccess ? () => onAccess(null) : undefined}
                id={id}
                revision={current.revision}
                current={row}
                initial={typeof characters === "string" ? characters :
                  dialogue?.speaker || current.scene.blocks.find((b) => b.speaker)?.speaker}
                dialogue={(speaker, listener) => {
                  showCast(false)
                  setThreadMode(false)
                  depart()
                  list(false)
                  revision.current = undefined
                  visit({
                    ...start,
                    text: true,
                    lineFilter: { kind: "dialogue", speaker, listener, bothWays: !!listener },
                  })
                }}
                unsentEdits={unsentEdits}
                saved={(r) =>
                  updated?.(r.revision - 1, {
                    id,
                    revision: r.revision,
                    updatedAt: r.updatedAt,
                  })
                }
                close={(reload, target) => {
                  showCast(false)
                  if (!reload) return
                  if (target) depart()
                  list(false)
                  revision.current = undefined
                  visit({ ...start, locate: target?.scene.id ?? current.scene.id, focus: target?.first, choice: target?.choice })
                  if (target?.editChoice) requestedChoice.current = target.choice
                }}
              />
            </Suspense>
          )}
          {mapping && canBranch && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptMap
                id={id}
                revision={mapping.revision}
                inserted={routeInserted}
                start={mapping.start}
                initialGroup={mapping.initialGroup}
                unsentEdits={unsentEdits}
                close={() => showMap(undefined)}
                denied={() => {
                  showMap(undefined)
                  onAccess?.(null)
                  fail({ code: "forbidden" })
                }}
                focus={mapping.focus}
                card={mapping.draft?.inline && writer}
                write={(content, position, route, blockId, inline) => {
                  showMap({ ...mapping, draft: { content, position, route, blockId, inline } })
                  write(true)
                }}
                open={(target, latest) => {
                  showMap(undefined)
                  list(false)
                  if (latest) {
                    revision.current = undefined
                    remember(emptySteps)
                    visit({ ...start, locate: target, fallbackToStart: true })
                  } else if (target !== current?.scene.id) {
                    depart()
                    visit({ ...start, locate: target })
                  }
                }}
                saved={(receipt) => {
                  showMap({ ...mapping, revision: receipt.revision })
                  list(false)
                  if (current?.scene.id !== receipt.scene.id && !(row?.line || place.query || place.status))
                    depart()
                  saved(mapping.revision, receipt, receipt.speakers, undefined, receipt.choiceId)
                }}
              />
            </Suspense>
          )}
          {pathPlan !== undefined && canBranch && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptPathPlanner
                id={id}
                revision={pathPlan.revision}
                close={(reload, scene, focus) => {
                  planRoute(undefined)
                  if (reload) {
                    revision.current = undefined
                    remember(emptySteps)
                    if (scene) list(false)
                    visit({ ...start, locate: scene ?? current?.scene.id, focus, fallbackToStart: true })
                  } else if (scene) {
                    list(false)
                    if (focus || scene !== current?.scene.id) follow(scene, focus)
                  }
                }}
                denied={() => {
                  planRoute(undefined)
                  onAccess?.(null)
                  fail({ code: "forbidden" })
                }}
              />
            </Suspense>
          )}
          {leads && canBranch && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <LeadIns
                project={leads}
                target={leads.target}
                close={() => compareLeads(undefined)}
                go={(locate, focus) => {
                  compareLeads(undefined)
                  list(false)
                  depart()
                  visit({
                    ...start, locate, focus,
                    writingPlace: focus
                      ? { sceneId: locate, blockId: focus, start: 0, end: 0, direction: "none" }
                      : undefined,
                  })
                  autoWrite.current = !!focus
                }}
                edit={(sceneId, choice, variant, fork) => {
                  compareLeads(undefined)
                  if (variant) {
                    separate({ revision: leads.revision, sceneId, choice, fork })
                    return
                  }
                  list(false)
                  depart()
                  visit({ ...start, locate: sceneId, choice: choice.id })
                  requestedChoice.current = choice.id
                }}
                play={({ route }) => {
                  compareLeads(undefined)
                  play(route)
                }}
                write={(path, source) => {
                  const index = new Map(source.scenes.map((scene, i) => [scene.id, i]))
                  const rows = path.scenes.map((id) => {
                    const position = index.get(id)!
                    return { id, index: position, title: source.scenes[position].title, version: 0 }
                  })
                  compareLeads(undefined)
                  writePath({ revision: leads.revision, set: { label: path.name, rows, path: true } })
                }}
              />
            </Suspense>
          )}
          {separation && canBranch && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptRouteInsert
                {...separation}
                id={id}
                variant
                close={() => separate(undefined)}
                inserted={(base, revision, scene) => {
                  separate(undefined)
                  list(false)
                  setThreadMode(false)
                  publishWording(base, revision, 1, false, separation.fork ? "bfTitle" : "rvTitle", scene)
                }}
              />
            </Suspense>
          )}
          {writingPath && canBranch && (
            <ScheduleWriting
              id={id}
              revision={writingPath.revision}
              set={writingPath.set}
              render={(task) => renderWriter(task.content, task.step.rows[task.step.index].index, task)}
              denied={() => onAccess?.(null)}
              finish={(version, stale) => {
                writePath(undefined)
                if (stale || version !== page?.revision) refreshDialogueReader()
              }}
            />
          )}
          {playing && current && canBranch && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptPlayback
                id={id}
                projectTitle={page?.title ?? entry.title}
                revision={current.revision}
                start={typeof playing === "object" ? playing.start : current.scene.id}
                initialRoute={typeof playing === "object" ? playing : undefined}
                initialTests={playing === "tests"}
                reader={reader && reader.revision === current.revision ? reader : undefined}
                close={() => play(false)}
                locate={(target, latest, focus) => {
                  play(false)
                  list(false)
                  if (latest) {
                    revision.current = undefined
                    remember(emptySteps)
                    visit({ ...start, locate: target })
                  } else if (focus || target !== current.scene.id) follow(target, focus)
                }}
                denied={() => {
                  play(false)
                  onAccess?.(null)
                  fail({ code: "forbidden" })
                }}
              />
            </Suspense>
          )}
          {branch && current && row && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptChoice
                id={id}
                position={row.position}
                current={current}
                choice={branch.choice}
                inserted={routeInserted}
                unsentEdits={unsentEdits}
                close={(reload) => {
                  editBranch(undefined)
                  if (reload) {
                    revision.current = undefined
                    visit({ ...start, locate: current.scene.id, choice: branch.choice?.id })
                  }
                }}
                saved={(receipt) => {
                  editBranch(undefined)
                  saved(current.revision, receipt, receipt.speakers, undefined, receipt.choiceId)
                }}
              />
            </Suspense>
          )}
          {placing && current && row && (
            <ScriptPlacement
              id={id}
              mode={placing}
              revision={current.revision}
              row={row}
              close={() => arrange(undefined)}
              done={({ sceneId }) => {
                arrange(undefined)
                revision.current = undefined
                remember(emptySteps)
                list(false)
                setThreadMode(false)
                visit({ ...start, locate: sceneId })
                placed.current = {
                  sceneId,
                  previous: current.revision,
                  insert: placing === "insert",
                }
              }}
            />
          )}
          {!mapping?.draft?.inline && writer}
          {editing && current && row && (
            <ScriptRewrite
              unsentEdits={unsentEdits}
              id={id}
              paged={entry.paged}
              position={row.position}
              current={current}
              lineId={editing}
              continuity={canBranch ? (initial) => {
                rewrite(undefined)
                showWorld({ initial, blockId: editing, inspectLine: true })
              } : undefined}
              cancel={() => rewrite(undefined)}
              saved={saved}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
