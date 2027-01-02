import { recastLine } from "./dualDialogue"
import { BackupAccess, BackupIndicator } from "./BackupAccess"
import { toFullDialogue, toPagedDialogue } from "./dialogueHandoff"
import type { Summary, TagAnchor } from "./model"
import { setElement, setTag, validTagAnchor } from "./breakdownModel"
import { lostBeatNames } from "./beatAnchors"
import { patchScene } from "./patchScene"
import { factCharacterUses, removeFactCharacter } from "./knowledgeModel"
import "./navigator.css"
import "./references.css"
import { AlternateContext } from "./AlternateLinks"
import { useAlternateCounts } from "./useAlternateCounts"
import { closeReference, emptyReferences, openReference, tabKey, type ReferenceTab } from "./referenceModel"
import {
  HardDrive,
  Keyboard as KeyboardIcon,
  LogOut,
  ChartNoAxesColumn,
  Target as TargetIcon,
  Table2,
  SlidersHorizontal,
  Workflow,
  ArrowLeft,
  ArrowRight,
  LayoutGrid,
  Columns2,
  MessageSquareDiff,
  ClipboardPaste,
  FilePenLine,
  FileDiff,
  FileSpreadsheet,
  Radio,
  UserRoundPen,
  MessageSquareQuote,
  BookMarked,
  LibraryBig,
  Inbox,
  Waypoints,
  Bookmark,
  BookmarkPlus,
  Command,
} from "lucide-react"
import { inReading, nearestScene, type Seed as CollectionSeed, type Reading } from "./collectionModel"
import { ViewBar } from "./ViewBar"
import { flushSync } from "react-dom"
import { useViewSets } from "./useViewSets"
import type { Dock } from "./panelLayout"
import { viewTabs } from "./viewIcons"
import { record, destinations, isPage, type Target, type Visit, type Destination } from "./navigation"
import { useTrail, useBookmarks, VisibleRecord } from "./useNavigation"
import type { NavigationMode } from "./Navigator"
import type { ObjectiveFocus } from "./objectiveModel"
import { withChoice } from "./choicePathModel"
import type { BuildOptions } from "./deliveryModel"
import type { ReturnedPlaytest } from "./PlaytestFeedback"
import type { TestPlay } from "./storyTests"
import { useScriptPath } from "./useScriptPath"
import { fromScene, type ScriptPath } from "./scriptPathModel"
import type { RecordingSeed } from "./recordingModel"
import type { Access } from "./projectAccess"
import type { ReviewOrigin } from "./WritingInbox"
import type { TeamUser } from "./api"
import { ClipboardCheck, ListChecks, UserRoundCog } from "lucide-react"
import { ReviewContext } from "./ReviewMark"
import { ReviewPanel } from "./ReviewPanel"
import { useReviews, unsentText } from "./useReviews"
import { displayOffset, selectedBlock, sceneAnchor, type ReviewTarget } from "./reviewModel"
import { MessagesSquare, MessageSquarePlus } from "lucide-react"
import { WorldContext, type EventLink, type OpenWorldTarget } from "./WorldLinks"
import { withoutTarget } from "./worldModel"
import type { Reproduction } from "./issueRoutes"
import {
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useCallback,
  useState,
  type ComponentProps,
  type CSSProperties,
  lazy,
  Suspense,
} from "react"
import { Kbd, Button, Spinner, Tooltip } from "@heroui/react"
import {
  ClipboardList,
  PackageOpen,
  GitMerge,
  Upload,
  BookOpen,
  Settings as Cog,
  ShieldCheck,
  Search,
  X,
  ChevronDown,
  PanelLeft,
  FileCog,
  BookCopy,
  Printer,
  Play,
  Download,
  Check,
  LoaderCircle,
  PanelRight,
  PanelBottom,
  Flag,
  Maximize2,
  Focus,
  FilePlus2,
  Save,
  FolderOpen,
  History as Clock,
  Undo2,
  Redo2,
} from "lucide-react"
import type { FocusTarget } from "./usePassage"
import { SceneActivity } from "./SceneActivity"
import { CursorScope } from "./SharedCursors"
import { SceneBrief } from "./SceneBrief"
import { useWorkspace, type ResumedDraft } from "./useWorkspace"
import { useActiveEditor } from "./desktopControl"
import { activeOverlay } from "./overlays"
import { caretOffset, rememberScene, startWriting, useScriptPlace } from "./scriptPlace"
import { undoTarget, type ScriptEntry, type WritingVisit } from "./writingHistory"
import { call, desktop, download } from "./api"
import { commandKey, keys, mac, matchesShortcut, paletteShortcut, searchShortcut, type PaletteShortcut } from "./shortcuts"
import { Language, useT, failure, type Key } from "./i18n"
import { ShortcutGuide } from "./ShortcutGuide"
import {
  addScene,
  makeScene,
  removeScene,
  sceneDependents,
  asCopy,
  type Project,
  type Page,
  type Scene,
  type Choice,
  type Character,
} from "./model"
import { Icon, Popup, Menu, tabPanel, type Item } from "./ui"
import { Variables, ChoiceWithVariables } from "./Variables"
import { CharacterDialog, ExportDialog, NameDialog, ScriptSettings, Settings } from "./dialogs"
import { WritingKeySettings } from "./WritingKeySettings"
import { ChangeFormat } from "./ScriptFormat"
import { Library, NewProject, WritingInbox } from "./Library"
import { Checks, Playback } from "./Review"
import { Script, type ScriptAction } from "./Script"
import { AssetLibrary } from "./Assets"
import { Windowed } from "./Windowed"
const InsertScene = lazy(() => import("./InsertScene"))
const Collections = lazy(() => import("./Collections"))
const SceneReviews = lazy(() => import("./SceneReviews"))
const SceneAssignments = lazy(() => import("./SceneAssignments"))
const WritingTargets = lazy(() => import("./TargetDesk"))
const Locations = lazy(() => import("./Locations").then((m) => ({ default: m.Locations })))
const Localization = lazy(() => import("./LocalizationDesk"))
const ConversationDesk = lazy(() => import("./ConversationDesk"))
const BreakdownDesk = lazy(() => import("./BreakdownDesk"))
const TagEditor = lazy(() => import("./BreakdownEditor").then((m) => ({ default: m.TagEditor })))
const WorldContinuity = lazy(() => import("./WorldContinuity"))
const BeatLinks = lazy(() => import("./BeatLinks"))
const WorldAtLine = lazy(() => import("./WorldAtLine"))
const KnowledgeDesk = lazy(() => import("./KnowledgeDesk"))
const KnowledgeLedger = lazy(() => import("./KnowledgeLedger"))
const Cast = lazy(() => import("./Cast").then((m) => ({ default: m.Cast })))
const Objectives = lazy(() => import("./ObjectiveDesk").then((m) => ({ default: m.ObjectiveDesk })))
const Chronology = lazy(() => import("./Chronology").then((m) => ({ default: m.Chronology })))
const SceneCards = lazy(() => import("./SceneCards").then((m) => ({ default: m.SceneCards })))
const Storylines = lazy(() => import("./Storylines").then((m) => ({ default: m.Storylines })))
import { Bar, Diagnostics, Properties, Resize } from "./Panels"
import { Outline } from "./OutlinePanel"
import { GroupDialog, type OutlineDialog } from "./GroupDialogs"
import { sceneLimit, nudgeScene, sceneStart, outlineTree, pathToScene, groupIndex, siblings } from "./outline"
import { activatedPanel, type Hit, type Recent } from "./findModel"
const Find = lazy(() => import("./Find").then((m) => ({ default: m.Find })))

const ScreenplaySetup = lazy(() =>
  import("./ScreenplaySetup.tsx").then((m) => ({ default: m.ScreenplaySetup })),
)
const ScriptEditions = lazy(() => import("./ScriptEditions").then((m) => ({ default: m.ScriptEditions })))
const ActorSides = lazy(() => import("./ActorSides").then((m) => ({ default: m.ActorSides })))
const PagePreview = lazy(() => import("./PagePreview").then((m) => ({ default: m.PagePreview })))
const Readthrough = lazy(() => import("./Readthrough").then((m) => ({ default: m.Readthrough })))
const TranslationImport = lazy(() =>
  import("./TranslationImport").then((m) => ({ default: m.TranslationImport })),
)
const Graph = lazy(() => import("./Graph").then((m) => ({ default: m.Graph })))
const StoryTests = lazy(() => import("./StoryTestDesk").then((m) => ({ default: m.StoryTests })))
const Delivery = lazy(() => import("./Delivery").then((m) => ({ default: m.Delivery })))
const Production = lazy(() => import("./Production").then((m) => ({ default: m.Production })))

const ViewSetEditor = lazy(() => import("./ViewSetEditor"))
const Navigator = lazy(() => import("./Navigator").then((m) => ({ default: m.Navigator })))
const Alternates = lazy(() => import("./Alternates").then((m) => ({ default: m.Alternates })))
const ResponseDesk = lazy(() => import("./ResponseDesk"))
const DialoguePass = lazy(() => import("./DialoguePass"))
const CastNames = lazy(() => import("./CastNames"))
const WordReview = lazy(() => import("./WordReview").then((m) => ({ default: m.WordReview })))
const DraftRecovery = lazy(() => import("./DraftRecovery"))
const DraftCompare = lazy(() => import("./DraftCompare"))
const PasteScript = lazy(() => import("./PasteScript").then((m) => ({ default: m.PasteScript })))
const GridPaste = lazy(() => import("./GridPaste"))
const Cuts = lazy(() => import("./Cuts").then((m) => ({ default: m.Cuts })))
const References = lazy(() => import("./References").then((m) => ({ default: m.References })))
const Bookmarks = lazy(() => import("./Bookmarks").then((m) => ({ default: m.Bookmarks })))
type Jump = Pick<Hit, "id" | "kind" | "sceneId" | "parentId" | "field" | "locale" | "start" | "end">
const LeadIns = lazy(() => import("./LeadIns"))
const PathPlanner = lazy(() => import("./PathPlanner"))
type Dialog =
  | "saTitle"
  | "plPath"
  | "liTitle"
  | "vsEdit"
  | NavigationMode
  | { kind: "sides"; character: string }
  | { kind: "bookmarks"; target?: Target }
  | { kind: "outline"; data: OutlineDialog }
  | { kind: "removeCharacter"; value: Character }
  | { kind: "addToStory"; id: string }
  | "translations"
  | "search"
  | "replace"
  | "newProject"
  | "ptSave"
  | "library"
  | "pgExpand"
  | { kind: "paged"; entry: Summary }
  | "backupTitle"
  | "drTitle"
  | "wlibOpen"
  | "wlTitle"
  | "sroTitle"
  | "ibTitle"
  | { kind: "inboxReview" | "resumeInbox"; origin: ReviewOrigin }
  | "axTitle"
  | { kind: "assignments"; ids: string[] }
  | "wgtTitle"
  | "swLayout"
  | "wkTitle"
  | { kind: "collections"; seed?: CollectionSeed }
  | "projectAccess"
  | "leaveReviews"
  | "leaveForNew"
  | "leaveForDrafts"
  | "newScene"
  | "renameProject"
  | "rename"
  | "delete"
  | "checks"
  | "settings"
  | { kind: "responses"; eventId?: string; variantId?: string; lineIds?: string[] }
  | { kind: "castNames"; id: string }
  | { kind: "dialoguePass"; id: string; lineId: string }
  | "wrTitle"
  | "cdTitle"
  | { kind: "workbook"; ids?: string[]; selected?: boolean }
  | "edArchive"
  | "spPages"
  | "spSetup"
  | "export"
  | "history"
  | { kind: "lineHistory"; lineId: string; locale?: string }
  | { kind: "alternates"; lineId: string }
  | { kind: "productionTag"; anchor: TagAnchor }
  | { kind: "beatLinks"; anchor?: import("./scriptBeats").Moment }
  | { kind: "knowledge"; blockId: string }
  | { kind: "wctLine"; blockId: string }
  | { kind: "paste"; sceneId: string; blockId: string }
  | ({ kind: "gridPaste" } & import("./GridPaste").Scope)
  | "merge"
  | "shortcuts"
  | "discard"
  | {
      kind: "insertScene"
      value: Choice
      fromEdit?: boolean
      variant?: boolean
      fork?: import("./leadInModel").ReplyFork
    }
  | { kind: "choice"; value?: Choice; target?: string }
  | { kind: "character"; attach?: boolean; blockId?: string; initialName?: string }
export type AccessDrafts = {
  recovery?: { draft: Project; base: Project; sceneId: string }
  edits?: { title: string; data: string }[]
  comments?: string
  wording?: string
}

type Props = {
  managed?: {
    resumed?: ResumedDraft
    access: Access
    user: TeamUser
    openPaged: (entry: Summary & { access?: Access }) => void
    onAccess: (next: Access | null, drafts: AccessDrafts) => void
  }
  expanded: (entry: ScriptEntry) => void
  initial: Project
  initialScene?: string
  initialVisit?: WritingVisit
  initialReview?: ReviewOrigin
  initialPalette?: PaletteShortcut
  open: (p: Project | null, sceneId?: string, granted?: Access, origin?: ReviewOrigin, visit?: WritingVisit) => void
  settings: Omit<ComponentProps<typeof Settings>, "close">
}
const ProjectAccessDialog = lazy(() =>
  import("./ProjectAccessDialog").then((m) => ({ default: m.ProjectAccessDialog })),
)
const Recordings = lazy(() => import("./Recordings").then((m) => ({ default: m.Recordings })))
const SceneTiming = lazy(() => import("./SceneTiming").then((m) => ({ default: m.SceneTiming })))
const History = lazy(() => import("./History").then((m) => ({ default: m.History })))
const MergeEditor = lazy(() => import("./MergeEditor").then((m) => ({ default: m.MergeEditor })))
const WorldLibrary = lazy(() => import("./WorldLibrary"))
const World = lazy(() => import("./World").then((m) => ({ default: m.World })))
// Keep typing local. Cache counts for unchanged paragraphs. The saved
// report uses the same Rust Unicode rules as the pacing and workload views.
const wordBreaks =
  typeof Intl.Segmenter === "function" ? new Intl.Segmenter(undefined, { granularity: "word" }) : undefined
const counts = new WeakMap<{ text: string }, number>()
function estimatedWords(block: { text: string }) {
  const known = counts.get(block)
  if (known !== undefined) return known
  let value = 0
  if (wordBreaks) {
    for (const segment of wordBreaks.segment(block.text)) if (segment.isWordLike) value++
  } else value = block.text.match(/\S+/g)?.length ?? 0
  counts.set(block, value)
  return value
}
export function Workspace({ initial, initialScene, initialVisit, initialReview, initialPalette, open, expanded, settings, managed }: Props) {
  const t = useT()
  const [languageView, setLanguageView] = useState<{ locale?: string; key?: string; serial?: number }>({})
  const [rec, recording] = useState<{ seed?: RecordingSeed; serial: number }>()
  const [recordingDirty, markRecording] = useState(false)
  const [leaveRecording, confirmLeave] = useState<() => void>()
  const [quitWithNotes, confirmQuit] = useState<() => void>()
  function protectClose(next: () => void) {
    function checkNotes() {
      if (!unsentText(reviews, t)) return false
      confirmQuit(() => next)
      return true
    }
    return protectRecording(() => {
      if (!checkNotes()) next()
    }) || checkNotes()
  }
  const cardGuard = useRef<((finish: () => void) => boolean) | null>(null)
  const alternateGuard = useRef<((finish: () => void) => boolean) | null>(null)
  const draftGuard = useRef<((finish: () => void) => boolean) | null>(null)
  const sidesGuard = useRef<((finish: () => void) => boolean) | null>(null)
  const passGuard = useRef<((finish: () => void) => boolean) | null>(null)
  const pasteGuard = useRef<((finish: () => void) => boolean) | null>(null)
  function protectRecording(next: () => void) {
    if (draftGuard.current?.(next)) return true
    if (sidesGuard.current?.(next)) return true
    if (passGuard.current?.(next)) return true
    if (pasteGuard.current?.(next)) return true
    if (alternateGuard.current?.(next)) return true
    if (cardGuard.current?.(next)) return true
    if (!recordingDirty) return false
    confirmLeave(() => next)
    return true
  }
  function prepare(ids: string[], locale: string, speaker: string) {
    function start() {
      recording((prev) => ({ seed: { ids, locale, speaker }, serial: (prev?.serial ?? 0) + 1 }))
      markRecording(false)
      switchPage("recordings")
    }
    if (!protectRecording(start)) start()
  }
  const {
    project,
    canNavigate,
    persisted,
    contentId,
    received,
    markSeen,
    receiveParagraph,
    change,
    undo: travelHistory,
    canUndo,
    canRedo,
    flush,
    restoreText,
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
    applyAlternates,
    acceptSuggestion,
    loadLatest,
    applyWord,
    applyWorkbook,
    applyPaste,
    applyGridPaste,
    applyDraft,
    applyReview,
    applyOrder,
    applyMerge,
    expand,
    writingHistory,
    error,
    journalProblem,
    retireDraft,
    state,
    quit,
  } = useWorkspace(initial, () => fail({ code: "staleEdit" }), protectClose, initialVisit?.undo, managed?.resumed)
  const panelId = useId()
  const dockId = useId()
  const assetLocation = useRef(initialVisit?.assets)
  const recordingLocation = useRef(initialVisit?.recording)
  const initialPlace = initialVisit?.position
  const passageFocus = useRef<FocusTarget | null>(null)
  const { scenes, id, title } = project
  const alternates = useAlternateCounts(id)
  const resume = settings.prefs.resume === true
  const [opening] = useState(() => {
    const start = startWriting(initial, settings.user?.username, resume)
    return initialScene ? { ...start, sceneId: initialScene, place: initialPlace } : start
  })
  const [selection, select] = useState(opening.sceneId)
  const [eventId, selectEvent] = useState("")
  const [deliveryOptions, configureDelivery] = useState<BuildOptions>()
  const [playtest, keepPlaytest] = useState<ReturnedPlaytest>()
  const [eventScene, seedEvent] = useState(false)
  const [eventLink, linkEvents] = useState<EventLink>()
  const [objectiveFocus, setObjectiveFocus] = useState<ObjectiveFocus>({})
  function showObjectives(next: ObjectiveFocus) {
    setObjectiveFocus(next)
    switchPage("objectives")
  }
  function chronology(link: EventLink) {
    selectEvent(link.first)
    linkEvents(link)
    switchPage("chronology")
  }
  const [person, setPerson] = useState(""),
    [story, setStory] = useState(""),
    [writingTarget, setWritingTarget] = useState(""),
    [location, setLocation] = useState("")
  const [boardSeed, seedBoard] = useState<{ sceneId: string; panelId: string }>()
  const [breakdownSeed, seedBreakdown] = useState<{ sceneId: string; blockId?: string }>()
  const [arcSeed, setArcSeed] = useState<string>()
  const [knowledgeSeed, setKnowledgeSeed] = useState<{ person?: string; fact?: string; blockId?: string }>()
  const showCast = (id: string) => {
    setPerson(id)
    switchPage("characters")
  }
  const showLocation = (id: string) => {
    setLocation(id)
    switchPage("locations")
  }
  const showStory = (id: string) => {
    setStory(id)
    switchPage("storylines")
  }
  const [blockId, pick] = useState(opening.place?.blockId ?? "")
  const [reserving, reservationOpen] = useState(false)
  const [details, setDetails] = useState<"scene" | "line" | "character">("scene")
  const [pinnedCast, pinCast] = useState("")
  useEffect(() => {
    if (pinnedCast && !project.characters.some((c) => c.id === pinnedCast)) pinCast("")
    if (!project.characters.length && details === "character") setDetails("scene")
  }, [pinnedCast, project.characters, details])
  const [page, setPage] = useState<Page>("script"),
    [dialog, setDialog] = useState<Dialog | undefined>(
      managed?.resumed?.conflict
        ? "merge"
        : initialReview ? { kind: "inboxReview", origin: initialReview } : initialPalette,
    )
  const [recent, remember] = useState<Recent[]>([])
  const [jumpTo, revealMatch] = useState<{ page: Page; hit: Jump; serial: number }>()
  useEffect(() => {
    if (jumpTo && page !== jumpTo.page) revealMatch(undefined)
  }, [page, jumpTo])
  const [scope, setScope] = useState("")
  const [readGroup, setReadGroup] = useState("")
  const [groupId, selectGroup] = useState("")
  const editOutline = (data: OutlineDialog) => setDialog({ kind: "outline", data })
  const sets = useViewSets(settings.user?.username)
  const { layout, configure } = sets
  const [references, setReferences] = useState(initialVisit?.references?.state ?? emptyReferences)
  const referenceScroll = useRef(initialVisit?.references?.scrolls ?? new Map<string, number>())
  const selectedRef = references.tabs.find((tab) => tabKey(tab) === references.selected)
  const [cutShelf, setCutShelf] = useState<{ cutId: string }>()
  function showCuts(cutId = "") {
    focus(false)
    review(false)
    setFlyout(undefined)
    setReferences((prev) => ({ ...prev, shown: false }))
    setCutShelf({ cutId })
  }
  function hideReferences() {
    setCutShelf(undefined)
    setReferences((prev) => ({ ...prev, shown: false }))
  }
  const { left, right, bottom, l, r, h, dock } = layout
  const [focused, focus] = useState(false),
    [playing, play] = useState<
      string | Reproduction | {
        start: string
        test?: TestPlay
        worldBlock?: string
        fromPath?: true
        storyReturn?: "ctReturn" | "btcReturn"
      }
    >()
  const [testFocus, focusTest] = useState({ id: "", serial: 0 })
  const [reading, read] = useState<string[] | null>()
  const [issue, fail] = useState<unknown>()
  const unsentMerge = useRef(new Map<string, string>())
  const unsentEdits = useRef<import("./sceneDraft").UnsentEdits["current"]>(undefined)
  const recordingEdits = useRef<import("./sceneDraft").UnsentEdits["current"]>(undefined)
  const [busy, block] = useState(false)
  const [width, setWidth] = useState(innerWidth)
  const [height, setHeight] = useState(innerHeight)
  useEffect(() => {
    // Settle the side panels before ResizeObserver measures their children.
    // Otherwise one resize can publish both the old and new panel widths.
    const resize = () =>
      flushSync(() => {
        setWidth(innerWidth)
        setHeight(innerHeight)
      })
    window.addEventListener("resize", resize)
    return () => window.removeEventListener("resize", resize)
  }, [])
  const [reviewing, review] = useState(initialVisit?.reviews?.visible ?? false)
  const [worldFocus, pointWorld] = useState({ id: "", request: 0 })
  const [worldReading, reviewWorld] = useState<{ entryId?: string; trackId?: string; blockId?: string }>()
  function continuity(entryId?: string, trackId?: string, blockId?: string) {
    close()
    switchPage("world")
    reviewWorld({ entryId, trackId, blockId })
  }
  const [variableId, selectVariable] = useState("")
  const [flyout, setFlyout] = useState<"left" | "right">()
  useEffect(() => setFlyout(undefined), [width])
  const scene =
    scenes.find((s) => s.id === selection) ?? scenes.find((s) => s.id === sceneStart(project)) ?? scenes[0]
  const index = scenes.indexOf(scene)
  const [collection, readScenes] = useState<Reading>()
  const inside = !!collection && inReading(scenes, index, collection)
  // An explicit jump outside a collection must always reach its destination.
  useEffect(() => {
    if (collection && !inside) readScenes(undefined)
  }, [inside, collection])
  function toggleContext() {
    if (!collection) return
    if (collection.context && !collection.ids.has(scene.id)) {
      const next = nearestScene(scenes, index, collection.ids)
      if (next) go(next)
    }
    readScenes({ ...collection, context: !collection.context })
  }
  const currentGroup =
    page === "structure" && groupId
      ? groupIndex(outlineTree(project)).find((e) => e.group.id === groupId)
      : undefined
  const dependents = dialog === "delete" ? sceneDependents(project, scene.id) : []
  const lostBeats = dialog === "delete" ? lostBeatNames(project, scene.id) : []
  const canPlaySelection = !currentGroup || !!currentGroup.count
  const selected = scene.blocks.some((b) => b.id === blockId) ? blockId : (scene.blocks[0]?.id ?? "")
  const writingPosition = useScriptPlace(opening, scene.id, resume, page === "script" && !dialog && !busy && !error)
  const close = () => setDialog(undefined)
  useEffect(() => {
    document.title = title + " — Plotema"
    rememberScene(id, scene.id)
  }, [id, scene.id, title])
  const choose = useCallback((id: string, b = "") => {
    select(id)
    selectGroup("")
    pick(b)
    setDetails((value) => (value === "character" ? value : b ? "line" : "scene"))
    if (innerWidth <= 920) setFlyout(undefined)
  }, [])
  const outlineSelect = useCallback(
    (id: string) => {
      choose(id)
      if (scope && !pathToScene(outlineTree(project), id).some((g) => g.id === scope)) setScope("")
      if (page !== "map") setPage("script")
    },
    [choose, page, scope, project],
  )
  function go(id: string, b = "") {
    choose(id, b)
    setPage("script")
    close()
  }
  // In the manuscript, callers manage the selection and caret themselves.
  // When leaving a path comparison, reveal the linked paragraph after mount.
  function openVisit(sceneId: string, block?: string) {
    go(sceneId, block)
    if (block && (page !== "script" || pathEditor.active?.desk !== undefined)) {
      focusPassage({ kind: "block", sceneId, targetId: block }, true)
    }
  }
  const pathEditor = useScriptPath(project, scene.id, openVisit, (test) =>
    play({ start: test.route.start, test, fromPath: true }),
  )
  function editPath(path: ScriptPath, at: number, person?: string, block?: string) {
    play(undefined)
    const begin = () => {
      readScenes(undefined)
      pathEditor.start(path, at, block)
      if (person) {
        hideReferences()
        review(false)
        focus(false)
        pinCast(person)
        setDetails("character")
        if (width <= 920) setFlyout("right")
        else configure({ right: true })
      }
    }
    if (!protectRecording(begin)) begin()
  }
  const checkActions = {
    go,
    replay: (example: Reproduction) => {
      go(example.issue.sceneId)
      play(example)
    },
    edit: (id: string, value: Choice) => {
      go(id)
      setDialog({ kind: "choice", value })
    },
  }
  const openTarget: OpenWorldTarget = (kind, id, block, choiceId) => {
    close()
    switch (kind) {
      case "entry":
        pointWorld((old) => ({ id, request: old.request + 1 }))
        switchPage("world")
        break
      case "character":
        showCast(id)
        break
      case "storyline":
        showStory(id)
        break
      case "scene": {
        const choice = choiceId && project.scenes.find((s) => s.id === id)?.choices.find((c) => c.id === choiceId)
        if (choice) checkActions.edit(id, choice)
        else go(id, block)
        break
      }
      case "location":
        showLocation(id)
        break
      case "variable":
        selectVariable(id)
        switchPage("variables")
        break
    }
  }
  useEffect(() => {
    if (page !== "storyboard") seedBoard(undefined)
    if (page !== "breakdown") seedBreakdown(undefined)
    if (page !== "knowledge") setKnowledgeSeed(undefined)
    if (page !== "characters") setArcSeed(undefined)
    if (page !== "chronology") {
      seedEvent(false)
      linkEvents(undefined)
    }
  }, [page])
  function switchPage(mode: Page) {
    setPage(mode)
    reviewWorld(undefined)
    if (mode === "recordings") recording((prev) => prev ?? { serial: 0 })
    focus(false)
    setFlyout(undefined)
    if (mode === "map") {
      setDetails("scene")
      if (page !== "map" && scope && !pathToScene(outlineTree(project), scene.id).some((g) => g.id === scope))
        setScope("")
    }
    if (mode === "dialogue") {
      const next =
        scene.blocks.find((b) => b.id === selected && b.kind === "dialogue") ??
        scene.blocks.find((b) => b.kind === "dialogue")
      if (next) pick(next.id)
      setDetails("line")
    }
  }
  function update(patch: Partial<Scene>, field?: string) {
    change(patchScene(project, scene, patch), field ? JSON.stringify([scene.id, field]) : undefined)
  }
  const task = async (fn: () => Promise<void>) => {
    block(true)
    try {
      fail(null)
      await fn()
    } catch (err) {
      fail(err)
    } finally {
      block(false)
    }
  }
  const afterSave = (d: Dialog) =>
    void flush()
      .then(() => setDialog(d))
      .catch(() => {})
  function command(action: ScriptAction, target?: string) {
    switch (action) {
      case "beAddScene":
        setDialog({ kind: "productionTag", anchor: { sceneId: scene.id } })
        break
      case "conversations":
        switchPage("conversations")
        break
      case "storyboard":
        if (target) choose(scene.id, target)
        switchPage("storyboard")
        break
      case "bdSceneTitle":
      case "bdTagLine": {
        const b = scene.blocks.find((b) => b.id === (target ?? selected))
        const range = action === "bdTagLine" && b ? selectedBlock(scene.id, b.id, b.text) : undefined
        if (b && range?.start !== undefined && range.end !== undefined) {
          const anchor = {
            sceneId: scene.id,
            blockId: b.id,
            start: range.start,
            quote: b.text.slice(range.start, range.end),
          }
          if (validTagAnchor(anchor)) {
            setDialog({ kind: "productionTag", anchor })
            break
          }
        }
        seedBreakdown({ sceneId: scene.id, blockId: action === "bdTagLine" ? b?.id : undefined })
        switchPage("breakdown")
        break
      }
      case "rsLink":
        afterSave({ kind: "responses", lineIds: [target ?? selected] })
        break
      case "wctLine":
        setDialog({ kind: "wctLine", blockId: target ?? selected })
        break
      case "knLine":
        setDialog({ kind: "knowledge", blockId: target ?? selected })
        break
      case "pasteScript":
        afterSave({ kind: "paste", sceneId: scene.id, blockId: target ?? selected })
        break
      case "objectives":
        showObjectives({ link: { kind: "scene", id: scene.id } })
        break
      case "chronology":
        selectEvent(project.events?.find((e) => e.sceneId === scene.id)?.id ?? "")
        seedEvent(!project.events?.some((e) => e.sceneId === scene.id))
        switchPage("chronology")
        break
      case "focus":
        focus(!focused)
        break
      case "read":
        setReadGroup(currentGroup?.group.id ?? "")
        read(null)
        break
      case "play":
        if (canPlaySelection) play(currentGroup ? scenes[currentGroup.start].id : scene.id)
        break
      case "inspector":
        if (references.shown || cutsOpen) {
          hideReferences()
          review(false)
          if (width <= 920) setFlyout("right")
          else configure({ right: true })
          break
        }
        if (reviewing) {
          review(false)
          if (width > 920) configure({ right: true })
          break
        }
        if (width <= 920) setFlyout(flyout === "right" ? undefined : "right")
        else configure({ right: !right })
        break
      case "up":
      case "down":
        change(nudgeScene(project, scene.id, action === "up" ? -1 : 1))
        select(scene.id)
        break
      default:
        setDialog(action)
    }
  }
  function doAction(key: string) {
    if (
      [
        "library",
        "pgExpand",
        "history",
        "saTitle",
        "edArchive",
        "wrTitle",
        "cdTitle",
        "xrTitle",
        "clTitle",
        "cnTitle",
        "vpTitle",
        "liTitle",
        "rsTitle",
        "wlibOpen",
        "wctTitle",
        "newProject",
        "ptSave",
        "discard",
        "backupTitle",
        "drTitle",
        "wlTitle",
        "sroTitle",
        "ibTitle",
        "axTitle",
        "wgtTitle",
      ].includes(key) &&
      protectRecording(() => {
        recording(undefined)
        markRecording(false)
        if (page === "recordings") setPage("script")
        performAction(key)
      })
    )
      return
    performAction(key)
  }
  function performAction(key: string) {
    if (isPage(key)) {
      switchPage(key)
      return
    }
    switch (key) {
      case "saTitle":
        setDialog(key)
        break
      case "vpTitle": {
        const speaker = page === "script" ? scene.blocks.find((b) => b.id === selected)?.speaker : undefined
        if (project.characters.length)
          afterSave({
            kind: "dialoguePass",
            id: speaker || person || project.characters[0].id,
            lineId: speaker ? selected : "",
          })
        break
      }
      case "cnTitle": {
        const speaker = page === "script" ? scene.blocks.find((b) => b.id === selected)?.speaker : undefined
        if (project.characters.length)
          afterSave({ kind: "castNames", id: speaker || person || project.characters[0].id })
        break
      }
      case "wctTitle":
        continuity()
        break
      case "wlibOpen":
        afterSave("wlibOpen")
        break
      case "rsTitle":
        afterSave({ kind: "responses" })
        break
      case "liTitle":
      case "wkTitle":
      case "swLayout":
        setDialog(key)
        break
      case "clTitle":
        afterSave({ kind: "collections" })
        break
      case "xrTitle":
        afterSave({ kind: "workbook" })
        break
      case "sroTitle":
      case "ibTitle":
      case "axTitle":
      case "wgtTitle":
        afterSave(key)
        break
      case "wlTitle":
        if (page !== "dialogue") switchPage("dialogue")
        setDialog("wlTitle")
        break
      case "drTitle":
        if (desktop && !unsentText(reviews, t)) afterSave(key)
        else if (desktop) setDialog("leaveForDrafts")
        break
      case "backupTitle":
        if (desktop) setDialog(key)
        break
      case "newProject":
        if (unsentText(reviews, t)) setDialog("leaveForNew")
        else afterSave(key)
        break
      case "pgExpand":
        setDialog("pgExpand")
        break
      case "library":
        if (managed && unsentText(reviews, t)) setDialog("leaveReviews")
        else if (managed)
          void flush()
            .then(() => open(null))
            .catch(() => {})
        else afterSave(key)
        break
      case "projectAccess":
      case "history":
      case "wrTitle":
      case "cdTitle":
      case "edArchive":
      case "ptSave":
        afterSave(key)
        break
      case "quitApp":
        void quit()
        break
      case "save":
        void flush().catch(() => {})
        break
      case "undo":
      case "redo":
        undo(key === "redo")
        break
      case "rename":
        if (currentGroup) editOutline({ mode: "editGroup", group: currentGroup.group })
        else setDialog("rename")
        break
      case "newGroup":
        editOutline({ mode: "newGroup", parent: currentGroup?.group.id ?? "" })
        break
      case "newScene":
        if (project.outline || currentGroup) {
          const tree = outlineTree(project)
          const parent =
            page === "map"
              ? scope
              : page === "structure"
                ? groupId
                : (pathToScene(tree, scene.id).at(-1)?.id ?? "")
          editOutline({ mode: "newScene", parent: parent && siblings(tree, parent) ? parent : "" })
        } else setDialog("newScene")
        break
      case "newCharacter":
        setDialog({ kind: "character" })
        break
      case "newChoice":
        if (!currentGroup) setDialog({ kind: "choice" })
        break
      case "noteAdd":
        comment()
        break
      case "showOutline":
        if (width <= 740) setFlyout(flyout === "left" ? undefined : "left")
        else configure({ left: !left })
        break
      case "toggleInspector":
        command("inspector")
        break
      case "focus":
        setPage("script")
        command("focus")
        break
      case "dock":
        if (split && stacked) hideReferences()
        configure({ bottom: !showBottom })
        setPage("script")
        break
      case "reset":
        sets.reset()
        hideReferences()
        setPage("script")
        break
      case "read":
        command("read")
        break
      case "current":
        command("play")
        break
      case "first":
        play({ start: "" })
        break
      case "flags":
        if (split && stacked) hideReferences()
        setPage("script")
        configure({ bottom: true, dock: "flags" })
        break
      case "navPalette":
        launch("navAll")
        break
      case "navCommands":
        launch("navCommands")
        break
      case "cutTitle":
        if (page === "script") cutsOpen ? setCutShelf(undefined) : showCuts()
        break
      case "altTitle":
        openAlternates(selected)
        break
      case "pasteScript":
        command("pasteScript")
        break
      case "refToggle":
        if (split && !cutsOpen) hideReferences()
        else if (selectedRef) alongside(selectedRef)
        else if (here) openHere()
        else launch("refChoose")
        break
      case "refAlongside":
        openHere()
        break
      case "refChoose":
        launch("refChoose")
        break
      case "navBack":
        moveBack(false)
        break
      case "navForward":
        moveBack(true)
        break
      case "bookmarks":
        markHere()
        break
      case "navBookmarkHere":
        if (here) markHere(here)
        break
      case "navBookmarkScene":
        markHere({ kind: "scene", targetId: scene.id })
        break
      default:
        setDialog(key as Dialog)
    }
  }
  const notesOpen = reviewing && page === "script" && !focused
  function revealNotes() {
    hideReferences()
    focus(false)
    setPage("script")
    setFlyout(undefined)
    review(true)
  }
  function showSource(sceneId: string, targetId: string, visit?: number) {
    if (visit === undefined && pathEditor.active) {
      // A source in outline order may be absent from the draft path.
      // Keep that temporary path and its selected visit intact.
      const source = (navigationIndex ?? destinations(project, t)).resolve({ kind: "block", targetId })
      if (source) alongside(source)
      return
    }
    showPassage({ sceneId, targetId, kind: "block" }, true, visit)
  }
  function showPassage(target: ReviewTarget, jump = false, visit?: number) {
    const block = target.kind === "block" ? target.targetId : ""
    if (visit !== undefined) {
      const active = pathEditor.active
      if (!active || active.through < visit || active.path.scenes[visit] !== target.sceneId) return
      active.visit(visit, block)
    } else go(target.sceneId, block)
    if (jump && width <= 990) review(false)
    focusPassage(target, jump)
  }
  function undo(redo = false) {
    const step = travelHistory(redo)
    if (!step || page !== "script" || pathEditor.active || dialog) return
    const target = undoTarget(step.before, step.after, scene.id, split && !cutsOpen ? selectedRef : undefined)
    if (!target) return
    const { sceneId, blockId } = target
    incomingFocus.current = blockId ? { kind: "block", sceneId, targetId: blockId }
      : { kind: "scene", sceneId, targetId: sceneId }
    go(sceneId, blockId)
  }
  const incomingFocus = useRef<ReviewTarget | null>(
    initialScene && !initialPlace ? { kind: "scene", sceneId: initialScene, targetId: initialScene } : null,
  )
  // Wait for the new script tree to commit and the dialog to release focus.
  // A moved paragraph can still be mounted in its previous scene on adoption.
  useEffect(() => {
    const target = incomingFocus.current
    if (!target || dialog) return
    incomingFocus.current = null
    if (page !== "script" || target.sceneId !== scene.id) return
    if (target.kind !== "scene") return focusPassage(target, true)
    // Keyboard navigation in a writing queue starts inside the manuscript.
    const frame = requestAnimationFrame(() => {
      document.querySelector<HTMLTextAreaElement>(".manuscript .slug")?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [dialog, page, scene.id])
  function focusPassage(target: ReviewTarget, jump: boolean) {
    requestAnimationFrame(() => {
      const node =
        target.kind === "scene"
          ? document.querySelector(".manuscript .scene-title")
          : document.getElementById((target.kind === "block" ? "b-" : "review-choice-") + target.targetId)
      if (!node) return
      node.scrollIntoView({ block: "center", inline: "nearest" })
      if (jump && target.kind === "choice")
        node.querySelector<HTMLElement>(".branch-heading button")?.focus({ preventScroll: true })
      if (node instanceof HTMLTextAreaElement) {
        const raw =
          scenes.find((s) => s.id === target.sceneId)?.blocks.find((b) => b.id === target.targetId)?.text ??
          ""
        node.focus({ preventScroll: true })
        node.setSelectionRange(displayOffset(raw, target.start ?? 0), displayOffset(raw, target.end ?? 0))
        // Keep the slug intact when centering an early line would cut it in half.
        const pane = node.closest<HTMLElement>(".page-scroll")
        const slug = node.closest(".manuscript")?.querySelector(".slug")
        if (pane && slug) {
          const heading = slug.getBoundingClientRect()
          const frame = pane.getBoundingClientRect()
          if (heading.top < frame.top && heading.bottom > frame.top) {
            const shift = frame.top - heading.top + 12
            if (node.getBoundingClientRect().bottom + shift <= frame.bottom - 12) pane.scrollTop -= shift
          }
        }
      }
    })
  }
  function findTarget(hit: Jump) {
    close()
    const { id, kind, field, locale, sceneId, parentId } = hit
    const reveal = (page: Page) => {
      revealMatch((old) => ({ page, hit, serial: (old?.serial ?? 0) + 1 }))
      switchPage(page)
    }
    if (locale && (kind === "block" || kind === "choice")) {
      reveal("delivery")
      return
    }
    switch (kind) {
      case "block":
      case "choice":
      case "scene": {
        const source = project.scenes.find((s) => s.id === (sceneId || id))
        if (!source) return
        if (kind === "choice") {
          const choice = source.choices.find((c) => c.id === id)
          if (choice) checkActions.edit(source.id, choice)
          return
        }
        go(source.id, kind === "block" ? id : "")
        if ((kind === "block" && field === "text") || field === "heading") {
          const raw = kind === "block" ? source.blocks.find((b) => b.id === id)?.text : source.heading
          if (!raw) return
          requestAnimationFrame(() => {
            const node =
              kind === "block"
                ? document.getElementById("b-" + id)
                : document.querySelector(".manuscript .slug")
            if (!(node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement)) return
            node.focus({ preventScroll: true })
            node.setSelectionRange(displayOffset(raw, hit.start), displayOffset(raw, hit.end))
            node.scrollIntoView({ block: "center", inline: "nearest" })
          })
        } else if (kind === "block" || ["notes", "synopsis"].includes(field)) {
          review(false)
          focus(false)
          if (width <= 920) setFlyout("right")
          else configure({ right: true })
        }
        break
      }
      case "element":
        reveal("breakdown")
        break
      case "fact":
        reveal("knowledge")
        break
      case "character":
        setPerson(id)
        reveal("characters")
        break
      case "relationship":
      case "turn": {
        const link = project.relationships?.find((r) => r.id === (parentId || id))
        if (link) {
          setPerson(link.from)
          reveal("characters")
        }
        break
      }
      case "asset":
        reveal("assets")
        break
      case "stage":
      case "objective":
        setObjectiveFocus({ id: parentId || id, stageId: kind === "stage" ? id : undefined, locale })
        reveal("objectives")
        break
      case "storyline":
      case "beat":
        setStory(parentId || id)
        reveal("storylines")
        break
      case "event":
        selectEvent(id)
        linkEvents(undefined)
        seedEvent(false)
        reveal("chronology")
        break
      case "group":
        selectGroup(id)
        reveal("structure")
        break
      case "variable":
        selectVariable(id)
        reveal("variables")
        break
      case "location":
        setLocation(id)
        reveal("locations")
        break
      case "entry":
        openTarget(kind, id)
        break
    }
  }
  const found = jumpTo?.hit
  const link =
    found && (found.kind === "relationship" || found.kind === "turn")
      ? project.relationships?.find((r) => r.id === (found.parentId || found.id))
      : undefined
  const books = useBookmarks(project, flush)
  useEffect(() => {
    if (initialPalette && !initialReview) void books.reload().catch(() => {})
  }, [initialPalette, initialReview, books.reload])
  const showingPalette =
    dialog === "navAll" || dialog === "navCommands" || dialog === "navRecent" || dialog === "refChoose"
  const browsing = typeof dialog === "object" && dialog.kind === "bookmarks"
  const language = useContext(Language)
  const navigationIndex = useMemo(
    () => (showingPalette || browsing ? destinations(project, t) : undefined),
    [project, showingPalette, browsing, language],
  )
  function markHere(target?: Target) {
    setDialog({ kind: "bookmarks", target })
    books.start()
  }
  function launch(mode: NavigationMode) {
    setDialog(mode)
    books.start()
  }
  function restoreVisit(v: Visit, known?: Destination) {
    close()
    focus(false)
    setFlyout(undefined)
    const target = v.target
    if (!target) {
      switchPage(v.page)
      return
    }
    const d = known ?? (navigationIndex ?? destinations(project, t)).resolve(target)
    if (!d) {
      fail({ code: "navTargetGone" })
      return
    }
    if (v.page === "localization") {
      setLanguageView((old) => ({ ...old, key: d.kind + ":" + d.targetId, serial: (old.serial ?? 0) + 1 }))
      switchPage(v.page)
      return
    }
    if (d.sceneId && d.kind !== "choice") {
      const line = d.kind === "block" ? d.targetId : ""
      switchPage(v.page)
      choose(d.sceneId, line)
      if (v.page === "map")
        setScope(
          v.scope && pathToScene(outlineTree(project), d.sceneId).some((g) => g.id === v.scope)
            ? v.scope
            : "",
        )
      if (v.page === "script" && line)
        requestAnimationFrame(() => {
          const node = document.getElementById("b-" + line)
          if (!(node instanceof HTMLTextAreaElement)) return
          node.focus({ preventScroll: true })
          const [start, end] = v.caret ?? [0, 0]
          node.setSelectionRange(caretOffset(node.value, start), caretOffset(node.value, end), v.direction)
          node.scrollIntoView({ block: "center", inline: "nearest" })
        })
      return
    }
    findTarget({
      id: d.targetId,
      kind: d.kind,
      parentId: d.parentId,
      sceneId: d.sceneId,
      field: "",
      start: 0,
      end: 0,
    })
  }
  function navigate(v: Visit, d?: Destination) {
    navigation.explicit()
    restoreVisit(v, d)
  }
  const mainTarget: Target | undefined =
    page === "structure" && currentGroup
      ? project.outline
        ? { kind: "group", targetId: currentGroup.group.id }
        : undefined
      : ["script", "map", "conversations", "storyboard", "timing", "dialogue", "structure", "cards"].includes(
            page,
          )
        ? (page === "script" && !!blockId && selected === blockId) ||
          (["storyboard", "timing", "dialogue"].includes(page) && !!selected)
          ? { kind: "block", targetId: selected }
          : { kind: "scene", targetId: scene.id }
        : undefined
  const navigation = useTrail(
    {
      page,
      target: mainTarget,
      sceneId: mainTarget ? scene.id : undefined,
      scope: page === "map" ? scope : undefined,
    },
    project,
    t,
    restoreVisit,
    initialVisit?.navigation,
  )
  const here = navigation.current.target
  function alongside({ kind, targetId, title, revision }: ReferenceTab) {
    close()
    focus(false)
    review(false)
    setFlyout(undefined)
    setCutShelf(undefined)
    setReferences((prev) => openReference(prev, { kind, targetId, title, revision }))
  }
  function openHere() {
    const d = here && (navigationIndex ?? destinations(project, t)).resolve(here)
    if (d) alongside(d)
    else launch("refChoose")
  }
  function mainView(tab: ReferenceTab, swap: boolean) {
    const nav = destinations(project, t)
    const row = nav.resolve(tab)
    if (!row) return fail({ code: "navTargetGone" })
    const prev = here && nav.resolve(here)
    if (swap && prev) {
      setReferences((state) => openReference(closeReference(state, tabKey(tab)), prev))
    }
    navigate({ page: row.page, target: row }, row)
  }
  const canBack = navigation.state.past.length > 0,
    canForward = navigation.state.future.length > 0
  function moveBack(forward: boolean) {
    close()
    navigation.step(forward)
  }
  function checkAccess(next: Access | null): void {
    if (!managed || next === managed.access) return
    if (next !== "owner" && dialog === "projectAccess") close()
    const wording =
      dialog === "merge" ? [...unsentMerge.current.values()].filter(Boolean).join("\n\n") : undefined
    // A session can stay open behind another tool. Keep its draft separate
    // from the active editor so one download never replaces the other.
    const edits = []
    const active = unsentEdits.current?.()
    const studio = recordingEdits.current?.()
    if (active) edits.push({ title: t("pgWrite"), data: active })
    if (studio) edits.push({ title: t("recordings"), data: studio })
    managed.onAccess(next, {
      recovery: state === "saved" ? undefined : { draft: project, base: persisted, sceneId: scene.id },
      edits,
      comments: unsentText(reviews, t),
      wording,
    })
  }
  const reviews = useReviews({
    project,
    sceneId: scene.id,
    user: settings.user,
    onAccess: managed ? checkAccess : undefined,
    visible: notesOpen,
    initialThread: initialVisit?.reviews?.selected,
    initialFilter: initialVisit?.reviews?.filter,
    replyDrafts: initialVisit?.replyDrafts,
    navigate: showPassage,
    reveal: revealNotes,
    acceptSuggestion,
    loadLatest: async () => {
      await loadLatest()
    },
    flush,
  })
  useActiveEditor({
    project, sceneId: scene.id, lineId: selected, page,
    ready: () =>
      canNavigate() && state === "saved" && !busy && !dialog && !issue && !error && !playing &&
      !reading && !pathEditor.active && !recordingDirty && !unsentText(reviews, t) &&
      !activeOverlay('[role="dialog"], [role="alertdialog"]'),
    navigate(target, mode, lineId) {
      setScope("")
      choose(target, lineId)
      switchPage(mode)
      if (mode === "script") {
        focusPassage(lineId ? { kind: "block", sceneId: target, targetId: lineId } :
          { kind: "scene", sceneId: target, targetId: target }, true)
      }
    },
  })
  function comment() {
    const b = scene.blocks.find((b) => b.id === selected)
    reviews.start(b && page === "script" ? selectedBlock(scene.id, b.id, b.text) : sceneAnchor(scene.id))
  }
  const lineHistory = (lineId: string, locale?: string) => afterSave({ kind: "lineHistory", lineId, locale })
  function openAlternates(lineId: string) {
    afterSave({ kind: "alternates", lineId })
  }
  const scriptProps = {
    leadIns: () => doAction("liTitle"),
    lineHistory,
    showBeats: (anchor?: import("./scriptBeats").Moment, jump = false) => {
      if (anchor && jump)
        showPassage(
          { sceneId: scene.id, kind: anchor.kind === "line" ? "block" : "choice", targetId: anchor.id },
          true,
        )
      else setDialog({ kind: "beatLinks", anchor })
    },
    showTiming: (blockId: string) => {
      choose(scene.id, blockId)
      switchPage("timing")
    },
    moveScene: () => editOutline({ mode: "moveTo", item: { type: "scene", id: scene.id } }),
    showGroup: (id: string) => {
      switchPage("structure")
      selectGroup(id)
    },
    scene,
    project,
    go,
    update,
    change,
    showLocation,
    showStory,
    selected,
    pick,
    choice: (value?: Choice, insert?: boolean | "variant") =>
      setDialog(
        value && insert
          ? { kind: "insertScene", value, variant: insert === "variant" }
          : { kind: "choice", value },
      ),
    character: (value?: Character, blockId?: string, attach = false, initialName?: string) =>
      value ? showCast(value.id) : setDialog({ kind: "character", blockId, attach, initialName }),
  }
  const hierarchy = {
    assign: (ids: string[]) => afterSave({ kind: "assignments", ids }),
    alongside,
    flush,
    project,
    scene,
    change,
    character: scriptProps.character,
    actions: doAction,
    groupId,
    selectGroup,
    edit: editOutline,
    inspect: showCast,
    play,
    go,
    read: (id: string) => {
      setReadGroup(id)
      read(null)
    },
    map: (id: string) => {
      switchPage("map")
      setScope(id)
      const entry = groupIndex(outlineTree(project)).find((e) => e.group.id === id)
      if (entry?.count) choose(scenes[entry.start].id)
    },
  }
  const graph = (compact: boolean) => (
    <Graph
      change={change}
      compact={compact}
      project={project}
      selected={scene.id}
      select={(id) => choose(id)}
      open={go}
      scope={compact ? "" : scope}
      setScope={compact ? undefined : setScope}
      add={() =>
        !compact && scope ? editOutline({ mode: "newScene", parent: scope }) : doAction("newScene")
      }
      connect={(source, target) => {
        choose(source)
        setDialog({ kind: "choice", target })
      }}
      edit={(source, value) => {
        choose(source)
        setDialog({ kind: "choice", value })
      }}
    />
  )
  const [initialSheet] = useState(() => toFullDialogue(id, initialVisit?.dialogue))
  const sheet = useRef(initialSheet)
  const castSheet = useRef<import("./castSheetModel").CastView | undefined>(undefined)
  const grid = (compact: boolean) => (
    <Production
      unsentEdits={managed && unsentEdits}
      session={compact ? undefined : sheet}
      flush={flush}
      workload={!compact && dialog === "wlTitle"}
      toggleWorkload={(visible) => setDialog(visible ? "wlTitle" : undefined)}
      workbook={(ids, selected) => afterSave({ kind: "workbook", ids, selected })}
      pasteRows={(scope) => afterSave({ kind: "gridPaste", ...scope })}
      responses={(lineIds) => afterSave({ kind: "responses", lineIds })}
      lineHistory={lineHistory}
      record={prepare}
      translations={() => setDialog("translations")}
      compact={compact}
      sceneId={scene.id}
      project={project}
      change={change}
      selected={selected}
      select={choose}
      open={
        dialog === "wlTitle"
          ? (sceneId, targetId) => showPassage({ kind: "block", sceneId, targetId }, true)
          : go
      }
    />
  )
  // A native window may receive its first key immediately after the script
  // mounts. Register before paint, alongside the workspace close handler.
  useLayoutEffect(() => {
    const shortcuts = (e: KeyboardEvent) => {
      if (
        busy ||
        dialog ||
        reading !== undefined ||
        e.isComposing ||
        activeOverlay(
          '[role="dialog"], [role="menu"], [role="listbox"]:not([hidden] *, .workspace *)',
        )
      )
        return
      if (e.key === "Escape") {
        if (playing) play(undefined)
        else if (notesOpen) review(false)
        else if (flyout) setFlyout(undefined)
        else if (cutsOpen && e.target instanceof Element && e.target.closest(".cuts-pane"))
          setCutShelf(undefined)
        else if (focused) focus(false)
        return
      }
      if (!(e.ctrlKey || e.metaKey) || playing) return
      if (e.defaultPrevented || (e.ctrlKey && e.metaKey) || (!mac && e.getModifierState("AltGraph"))) return
      const k = commandKey(e)
      if (desktop && k === "," && !e.altKey && !e.shiftKey && (mac ? e.metaKey : e.ctrlKey)) {
        e.preventDefault()
        setDialog("settings")
        return
      }
      if (desktop && k === "q" && e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) {
        e.preventDefault()
        if (!e.repeat) void quit()
        return
      }
      if (page === "script" && k === "x" && e.altKey && !e.shiftKey) {
        e.preventDefault()
        doAction("cutTitle")
        return
      }
      if (e.target instanceof HTMLElement && e.target.closest(".cuts-pane")) return
      const inReferences = e.target instanceof HTMLElement && !!e.target.closest(".reference-pane")
      if (
        page === "script" &&
        !inReferences &&
        e.altKey &&
        !e.shiftKey &&
        k === "t" &&
        e.target instanceof HTMLTextAreaElement &&
        e.target.id.startsWith("b-")
      ) {
        e.preventDefault()
        command("bdTagLine", e.target.id.slice(2))
        return
      }
      if (page === "script" && !inReferences && !e.shiftKey && e.altKey && k === "v") {
        if (e.target instanceof HTMLElement && e.target.closest(".review-panel,.production-grid")) return
        e.preventDefault()
        command("pasteScript")
        return
      }
      if (
        e.shiftKey &&
        !e.altKey &&
        k === "l" &&
        (inReferences || page === "script" || page === "dialogue")
      ) {
        if (e.target instanceof HTMLElement && e.target.closest(".review-panel,.recording-workspace")) return
        const row = e.target instanceof HTMLElement ? e.target.closest<HTMLElement>("[data-alt-id]") : null
        if (
          !row &&
          (inReferences || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLInputElement)
        )
          return
        e.preventDefault()
        if (!inReferences || !selectedRef?.revision) openAlternates(row?.dataset.altId || selected)
        return
      }
      if (!e.altKey && !e.shiftKey && (k === "\\" || e.code === "Backslash")) {
        e.preventDefault()
        doAction("refToggle")
        return
      }
      if (
        inReferences &&
        (k === "enter" || matchesShortcut(e, "noteAdd") || (selectedRef?.revision && ["z", "y"].includes(k)))
      ) {
        e.preventDefault()
        return
      }
      const palette = paletteShortcut(e)
      if (palette) {
        e.preventDefault()
        launch(palette)
        return
      }
      if (!e.shiftKey && e.altKey && k === "b") {
        e.preventDefault()
        if (inReferences && selectedRef) {
          if (!selectedRef.revision) markHere({ kind: selectedRef.kind, targetId: selectedRef.targetId })
        } else markHere(here)
        return
      }
      if (!e.shiftKey && !e.altKey && (k === "[" || k === "]")) {
        e.preventDefault()
        if (k === "[" ? canBack : canForward) {
          if (e.target instanceof HTMLElement) e.target.blur()
          moveBack(k === "]")
        }
        return
      }
      if (e.target instanceof HTMLElement && e.target.closest(".review-panel,.recording-workspace")) return
      if (page === "recordings" && !inReferences && ["z", "y", "s"].includes(k)) return
      if (matchesShortcut(e, "noteAdd")) comment()
      else if (matchesShortcut(e, "replace")) setDialog("replace")
      else if (e.altKey) return
      else if (k === "s") void flush().catch(() => {})
      else if (k === "z" || k === "y") {
        if (e.target instanceof HTMLInputElement && !e.target.classList.contains("slug")) return
        undo(k === "y" || e.shiftKey)
      } else if (k === "k" || k === "f") setDialog("search")
      else if (k === "p") setDialog("spPages")
      else if (k === "enter") command("play")
      else if (k === "j") doAction("dock")
      else if (k === "b") doAction("showOutline")
      else return
      e.preventDefault()
    }
    window.addEventListener("keydown", shortcuts)
    return () => window.removeEventListener("keydown", shortcuts)
  })
  const contextual = page === "script" || page === "map" || page === "dialogue"
  const cutsOpen = !!cutShelf && page === "script" && !focused && !notesOpen
  const split = cutsOpen || (!!selectedRef && references.shown && !focused && !notesOpen)
  const showLeft = contextual && (width <= 740 ? flyout === "left" : left) && !focused,
    showRight = reserving || (!split && !notesOpen && contextual && (width <= 920 ? flyout === "right" : right) && !focused)
  const available = width - (showLeft && width > 740 ? Math.min(l, width * 0.29) : 0)
  const compact = page === "script" || page === "map"
  const baseWidth = compact ? 435 : 720
  const forceStack = available < baseWidth + 320
  const stacked = layout.stacked || forceStack
  const referenceMax = Math.max(
    stacked ? 160 : 320,
    Math.floor(stacked ? Math.min(height - 365, (height - 119) * 0.58) : available - baseWidth),
  )
  // Reserve space for the controls and a usable first page in data-heavy views.
  const initialHeight = compact ? 340 : Math.min(340, Math.max(210, height - 119 - 430))
  const referenceSize = Math.min(
    stacked ? layout.referenceHeight || initialHeight : layout.referenceWidth,
    referenceMax,
  )
  const centerPane = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    // When the inspector gives way to a lazy reference, WebKit can deliver
    // the width between removing one pane and inserting the other. Resolve
    // the final layout before its observers see the manuscript and dock.
    void centerPane.current?.getBoundingClientRect()
  }, [split, stacked])
  const showBottom = bottom && !focused && page === "script" && !(split && stacked)
  const words = useMemo(() => scene.blocks.reduce((n, b) => n + estimatedWords(b), 0), [scene.blocks])
  const report = issue || error || (journalProblem && { code: "drUnavailable" }) || (sets.unavailable && { code: "vsLocal" })
  const canExpand =
    project.revision > 0 && !busy && !reviews.busy && !reviews.draft && state !== "saving"
  const capacity = useMemo(() => {
    if ((error as { code?: string })?.code !== "invalid") return false
    return (
      scenes.length > 10000 ||
      scenes.reduce((n, scene) => n + scene.blocks.length + scene.choices.length, 0) > 100000 ||
      new TextEncoder().encode(JSON.stringify(project)).length > 8 * 1024 * 1024
    )
  }, [error, project, scenes])
  const canMerge = (error as { code?: string })?.code === "conflict" && project.revision > 0
  const item = (id: Key, icon?: React.ReactNode, disabled = false): Item => ({
    id,
    label: t(id),
    icon,
    disabled,
  })
  const viewTools: (Item & { className?: string })[] = [
    { ...item("refToggle", <Columns2 />), className: split && !cutsOpen ? "ref-on" : "" },
    ...(page === "script"
      ? [{ ...item("cutTitle", <BookMarked />), className: cutsOpen ? "ref-on" : "" }]
      : []),
  ]
  if (contextual) {
    viewTools.push(
      { ...item("showOutline", <PanelLeft />), className: showLeft ? "chosen" : "" },
      { ...item("dock", <PanelBottom />), className: showBottom ? "chosen" : "" },
      { ...item("toggleInspector", <PanelRight />), className: showRight ? "chosen" : "" },
    )
  } else if (page !== "recordings" && page !== "storyTests") {
    viewTools.push(
      item("undo", <Undo2 />, !canUndo),
      item("redo", <Redo2 />, !canRedo),
      item("history", <Clock />),
    )
  }
  const menus: [Key, Item[]][] = [
    [
      "file",
      [
        item("newProject", <FilePlus2 />),
        item("library", <FolderOpen />),
        ...(desktop ? [item("drTitle", <FileDiff />), item("backupTitle", <HardDrive />)] : []),
        ...(managed?.access === "owner" ? [item("projectAccess", <UserRoundCog />)] : []),
        item("save", <Save />),
        item("pgExpand", <BookOpen />, !canExpand),
        item("ptSave", <FilePlus2 />),
        item("history", <Clock />),
        item("cdTitle", <FileDiff />),
        item("translations", <Upload />),
        item("spSetup", <FileCog />),
        item("spPages", <Printer />),
        item("edArchive", <BookCopy />),
        item("wrTitle", <FilePenLine />),
        item("xrTitle", <FileSpreadsheet />),
        item("export", <Download />),
        item("delivery", <PackageOpen />),
        item("settings", <Cog />),
        ...(desktop ? [item("quitApp", <LogOut />)] : []),
      ],
    ],
    [
      "edit",
      [
        item("undo", <Undo2 />, !canUndo),
        item("redo", <Redo2 />, !canRedo),
        item("search", <Search />),
        item("replace"),
        item("cnTitle", <UserRoundPen />, !project.characters.length),
        item("altTitle", <MessageSquareDiff />),
        item("rename", undefined, page === "variables" || page === "world"),
      ],
    ],
    [
      "insert",
      [
        item("newScene"),
        item("pasteScript", <ClipboardPaste />, page !== "script"),
        item("cutTitle", <BookMarked />, page !== "script"),
        item("newGroup"),
        item("newCharacter"),
        item("newChoice", undefined, !!currentGroup || page === "variables" || page === "world"),
      ],
    ],
    [
      "view",
      [
        item("navPalette", <LayoutGrid />),
        item("vsEdit", <SlidersHorizontal />),
        item("swLayout", <BookOpen />),
        item("wkTitle", <KeyboardIcon />),
        item("clTitle", <LibraryBig />),
        item("refToggle", <Columns2 />),
        item("refAlongside", <Columns2 />, !here),
        item("refChoose"),
        item("navBack", <ArrowLeft />, !canBack),
        item("navForward", <ArrowRight />, !canForward),
        item("bookmarks", <Bookmark />),
        item("navBookmarkHere", <BookmarkPlus />, !here),
        ...(page === "script" && here?.kind === "block" ? [item("navBookmarkScene", <BookmarkPlus />)] : []),
        ...viewTabs.map(([key, icon]) => item(key, icon)),
        item("read", <BookOpen />, !canPlaySelection),
        item("showOutline"),
        item("toggleInspector"),
        item("dock"),
        item("focus"),
        item("reset"),
      ],
    ],
    [
      "tools",
      [
        item("checks", <ShieldCheck />),
        item("storyTests", <ListChecks />),
        item("liTitle", <GitMerge />),
        item("vpTitle", <MessageSquareQuote />, !project.characters.length),
        item("rsTitle", <Radio />),
        item("wlibOpen", <LibraryBig />),
        item("wctTitle", <Waypoints />),
        item("wlTitle", <ChartNoAxesColumn />),
        item("ibTitle", <Inbox />),
        item("axTitle", <ClipboardList />),
        item("sroTitle", <ClipboardCheck />),
        item("wgtTitle", <TargetIcon />),
        item("noteAdd", <MessageSquarePlus />),
        item("flags", <Flag />),
        item("current", <Play />, !canPlaySelection),
        item("navCommands", <Command />),
        item("shortcuts"),
      ],
    ],
  ]
  const contents = (
    <>
      <div
        onSelectCapture={(e) => navigation.remember(e.target)}
        onBlurCapture={(e) => navigation.remember(e.target)}
        inert={!!playing || busy || reading !== undefined}
        className={"workspace " + (focused ? "focused" : "")}
        style={
          {
            "--comments-width": layout.reviewsWidth + "px",
            "--left": l + "px",
            "--right": r + "px",
            "--dock": h + "px",
          } as CSSProperties
        }
      >
        {!focused && (
          <header className="main-head">
            <div className="brand row">
              <img src="/plotema.svg" alt="" width="26" />
              <strong>Plotema</strong>
            </div>
            <div className="menus row">
              {menus.map(([label, items]) => (
                <Menu label={t(label)} style="menu-btn" items={items} select={doAction} key={label}>
                  {t(label)}
                </Menu>
              ))}
            </div>
            <span className="spacer" />
            <div className="row nav-arrows">
              <Icon label={t("navBack")} disabled={!canBack} run={() => moveBack(false)}>
                <ArrowLeft />
              </Icon>
              <Icon label={t("navForward")} disabled={!canForward} run={() => moveBack(true)}>
                <ArrowRight />
              </Icon>
            </div>
            <Tooltip delay={500}>
              <Button
                size="sm"
                variant="ghost"
                className="global-search"
                onPress={() => setDialog("search")}
                aria-label={t("projectSearch") + " " + keys.search}
                ref={searchShortcut}
              >
                <Search />
                <span>{t("projectSearch")}</span>{" "}
                <Kbd variant="light">{keys.search}</Kbd>
              </Button>
              <Tooltip.Content>{t("projectSearch")}</Tooltip.Content>
            </Tooltip>
            <div className="row nav-stars">
              <Icon label={t("bookmarks")} run={() => markHere()}>
                <Bookmark />
              </Icon>
              <Icon label={t("navBookmarkHere")} disabled={!here} run={() => markHere(here)}>
                <BookmarkPlus />
              </Icon>
            </div>
            <span className="spacer" />
            <div className="row actions">
              {desktop && <BackupIndicator run={() => doAction("backupTitle")} />}
              <span className="row save-state" role="status">
                {state === "saved" ? <Check /> : <LoaderCircle />}
                {t(state)}
              </span>
              <i className="divider" />
              {managed?.access === "owner" && (
                <Icon label={t("projectAccess")} run={() => afterSave("projectAccess")}>
                  <UserRoundCog />
                </Icon>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="note-trigger"
                data-open={notesOpen}
                data-count={reviews.total > 0}
                aria-label={t("notePanel")}
                aria-expanded={notesOpen}
                onPress={() => (notesOpen ? review(false) : revealNotes())}
              >
                <MessagesSquare />
                {reviews.total > 0 && <span>{reviews.total}</span>}
              </Button>
              <Button size="sm" variant="ghost" aria-label={t("export")} onPress={() => setDialog("export")}>
                <Download />
                <span>{t("export")}</span>
              </Button>
              <div className="row player-buttons">
                <Button
                  size="sm"
                  className="play-btn"
                  aria-label={t("play")}
                  onPress={() => play({ start: "" })}
                >
                  <Play fill="currentColor" />
                  <span>{t("play")}</span>
                </Button>
                <Menu
                  style="play-options"
                  label={t("playback")}
                  select={doAction}
                  items={[
                    item("first"),
                    item("current", undefined, !canPlaySelection),
                    item("storyTests", <ListChecks />),
                    item("liTitle", <GitMerge />),
                  ]}
                >
                  <ChevronDown />
                </Menu>
              </div>
              <Icon label={t("settings")} run={() => setDialog("settings")}>
                <Cog />
              </Icon>
            </div>
          </header>
        )}
        {!!report && (
          <div className="problem row" role="alert">
            <span>{canMerge && !issue ? t("mergeConflictHint") : failure(t, report)}</span>
            {!!error && (
              <>
                {capacity && (
                  <Button size="sm" isDisabled={!canExpand} onPress={() => doAction("pgExpand")}>
                    <BookOpen size={15} />
                    {t("pgExpand")}
                  </Button>
                )}
                {canMerge && (
                  <Button
                    size="sm"
                    isDisabled={busy || state === "saving"}
                    onPress={() => {
                      fail(null)
                      unsentMerge.current.clear()
                      setDialog("merge")
                    }}
                  >
                    <GitMerge size={15} />
                    {t("mergeOpen")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    fail(null)
                    void flush().catch(() => {})
                  }}
                >
                  {t("retry")}
                </Button>
                {!capacity && (
                  <Button
                    size="sm"
                    variant={canMerge ? "secondary" : "primary"}
                    onPress={() =>
                      void task(async () => {
                        const saved = await call<Project>("save", {
                          project: asCopy(project, title + " – " + t("copyTitle")),
                        })
                        await retireDraft()
                        open(saved)
                      })
                    }
                  >
                    {t("copy")}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() =>
                    void task(async () => {
                      await download(title, "json", JSON.stringify(project))
                    })
                  }
                >
                  <Download />
                  JSON
                </Button>
                <Button size="sm" variant="secondary" onPress={() => doAction("discard")}>
                  {t("latest")}
                </Button>
              </>
            )}
            {!!issue && (
              <Icon label={t("close")} run={() => fail(null)}>
                <X />
              </Icon>
            )}
          </div>
        )}
        {!focused && (
          <div className="workbench-bar row" role="navigation" aria-label={t("view")}>
            <Menu
              style="project-select"
              label={t("projects") + " · " + project.title}
              items={[
                { id: "library", label: t("projects"), icon: <FolderOpen /> },
                { id: "renameProject", label: t("rename") },
                { id: "history", label: t("history"), icon: <Clock /> },
              ]}
              select={doAction}
            >
              {project.id === "plotema-the-last-signal" ? <img src="/signal.svg" alt="" /> : <FolderOpen />}
              <span className="ellipsis">{project.title}</span>
              <ChevronDown />
            </Menu>

            <SceneActivity
              key={id}
              project={project}
              sceneId={scene.id}
              named={!!settings.user}
              source={{
                prefix: "b-",
                current: scene.blocks,
                revision: persisted.revision,
                scene:
                  persisted.scenes[index]?.id === scene.id
                    ? persisted.scenes[index]
                    : persisted.scenes.find((s) => s.id === scene.id),
              }}
              known={reviews.latest}
              received={received}
              markSeen={markSeen}
              saved={state === "saved"}
              visible={dialog === "saTitle"}
              open={() => doAction("saTitle")}
              close={close}
              go={(sceneId, targetId, choice) => {
                if (targetId) {
                  incomingFocus.current = { sceneId, targetId, kind: choice ? "choice" : "block" }
                  if (width <= 990) review(false)
                }
                go(sceneId, choice ? undefined : targetId)
              }}
              load={loadLatest}
              merge={
                canMerge
                  ? () => {
                      fail(null)
                      unsentMerge.current.clear()
                      setDialog("merge")
                    }
                  : undefined
              }
              refresh={reviews.refresh}
            />
            <ViewBar
              panelId={panelId}
              page={page}
              select={switchPage}
              go={() => launch("navAll")}
              settings={sets}
              edit={() => setDialog("vsEdit")}
              failed={(code) => fail({ code })}
              tools={viewTools}
              act={doAction}
            />
          </div>
        )}
        <main>
          {page !== "script" && (
            <h1 className="sr-only">
              {t(page)} · <bdi>{project.title}</bdi>
            </h1>
          )}
          {showLeft && (
            <>
              <Outline {...hierarchy} choose={outlineSelect} />
              <Resize
                label={t("outline")}
                axis="x"
                value={l}
                min={195}
                max={Math.min(innerWidth * 0.29, 440)}
                resize={(l) => configure({ l })}
              />
            </>
          )}
          <div className="workspace-pair" data-stack={split && stacked}>
            <VisibleRecord.Provider value={navigation.report}>
              <div className="center-pane" ref={centerPane}>
                <div
                  className="active-view"
                  {...(!focused && tabPanel(panelId, page))}
                  data-scroll-workspace={split && stacked && !compact}
                >
                  {rec && (
                    <Suspense fallback={page === "recordings" ? <Spinner /> : null}>
                      <Recordings
                        key={rec.serial}
                        unsentEdits={managed && recordingEdits}
                        visible={page === "recordings"}
                        apply={applyRecording}
                        applyAudio={applyAudio}
                        undo={undo}
                        project={project}
                        flush={flush}
                        seed={rec.seed}
                        position={recordingLocation}
                        onDirty={markRecording}
                        go={go}
                      />
                    </Suspense>
                  )}
                  <Suspense fallback={<Spinner />}>
                    {page === "recordings" ? null : page === "script" ? (
                      <ReviewContext.Provider value={reviews.marks}>
                        <Script
                          pins={layout.scriptTools}
                          pin={(scriptTools) => configure({ scriptTools })}
                          key={settings.prefs.font + settings.prefs.size}
                          view={settings.prefs.scriptView}
                          path={pathEditor.active}
                          beginPath={() => editPath(fromScene(scene.id, scene.title), 0)}
                          planPath={() => setDialog("plPath")}
                          collections={{
                            reading: inside ? collection : undefined,
                            open: () => afterSave({ kind: "collections" }),
                            end: () => readScenes(undefined),
                            context: toggleContext,
                          }}
                          setView={(scriptView) => settings.set({ ...settings.prefs, scriptView })}
                          writing={settings.prefs.writing}
                          writingKeys={settings.prefs.writingKeys}
                          keyHints={settings.prefs.keyHints}
                          configureKeys={() => setDialog("wkTitle")}
                          typewriter={settings.prefs.typewriter}
                          {...scriptProps}
                          canShare={settings.user ? state === "saved" : undefined}
                          cuts={{ named: !!managed, save: saveCut, open: showCuts }}
                          applySplit={applySplit}
                          {...{ command, undo, canUndo, canRedo, focused, flush, applyRange, passageFocus }}
                        />
                      </ReviewContext.Provider>
                    ) : page === "objectives" ? (
                      <Objectives
                        key={jumpTo?.serial}
                        focus={objectiveFocus}
                        select={setObjectiveFocus}
                        editChoice={checkActions.edit}
                        run={task}
                        launch={(test) => play({ start: "", test })}
                        flush={flush}
                      />
                    ) : page === "storyTests" ? (
                      state === "saved" ? (
                        <StoryTests
                          playing={!!playing}
                          write={editPath}
                          key={project.revision + "/" + testFocus.serial}
                          project={project}
                          selected={testFocus.id}
                          select={(id) => focusTest((prev) => ({ ...prev, id }))}
                          launch={(test) => play({ start: test?.route.start ?? "", test })}
                          go={go}
                          edit={checkActions.edit}
                        />
                      ) : (
                        <Spinner aria-label={t("loading")} />
                      )
                    ) : page === "localization" ? (
                      <Localization
                        key={languageView.serial}
                        unsentEdits={managed && unsentEdits}
                        project={project}
                        persisted={persisted}
                        change={change}
                        initial={languageView}
                        remember={(locale, key) =>
                          setLanguageView((old) =>
                            old.locale === locale && old.key === key ? old : { ...old, locale, key },
                          )
                        }
                        history={lineHistory}
                        go={(id, block) => {
                          const choice =
                            block &&
                            project.scenes.find((s) => s.id === id)?.choices.find((c) => c.id === block)
                          go(id, choice ? undefined : block)
                          if (choice) setDialog({ kind: "choice", value: choice })
                        }}
                        objective={showObjectives}
                      />
                    ) : page === "delivery" ? (
                      <Delivery
                        key={jumpTo?.serial}
                        translate={(locale, id) => {
                          setLanguageView({ locale, key: id })
                          switchPage("localization")
                        }}
                        initial={found?.locale ? { id: found.id, locale: found.locale } : undefined}
                        objective={showObjectives}
                        project={project}
                        change={change}
                        go={(s, b) => {
                          const choice =
                            b && project.scenes.find((item) => item.id === s)?.choices.find((c) => c.id === b)
                          go(s, choice ? "" : b)
                          if (choice) setDialog({ kind: "choice", value: choice })
                        }}
                        flush={flush}
                        state={state}
                        history={lineHistory}
                        settings={deliveryOptions}
                        playtest={playtest}
                        keepPlaytest={keepPlaytest}
                        draft={
                          reviews.draft || reviews.busy
                            ? undefined
                            : (target, body) => {
                                showPassage(target)
                                reviews.start(target, body)
                              }
                        }
                        update={configureDelivery}
                      />
                    ) : page === "conversations" ? (
                      <ConversationDesk
                        {...{ project, scene, choose, go, change }}
                        edit={(id, value) => {
                          choose(id)
                          setDialog({ kind: "choice", value })
                        }}
                        map={() => switchPage("map")}
                        launch={(path) =>
                          play({
                            start: scene.id,
                            test: {
                              name: scene.title,
                              route: { start: scene.id, path, initial: [], initialValues: {} },
                            },
                          })
                        }
                      />
                    ) : page === "timing" || page === "storyboard" ? (
                      <SceneTiming
                        board={page === "storyboard"}
                        initialPanel={boardSeed?.sceneId === scene.id ? boardSeed.panelId : undefined}
                        mode={(board, id) => {
                          if (id) choose(scene.id, id)
                          switchPage(board ? "storyboard" : "timing")
                        }}
                        {...{ project, scene, selected, choose, go, change }}
                        suspended={!!dialog || !!playing || busy || reading !== undefined || !!issue}
                      />
                    ) : page === "cards" ? (
                      <SceneCards
                        {...{ project, scene, choose, go, change, flush }}
                        saved={state === "saved"}
                        assign={(ids) => afterSave({ kind: "assignments", ids })}
                        guard={cardGuard}
                        apply={applyOrder}
                      />
                    ) : page === "structure" ? (
                      <Outline key={jumpTo?.serial} {...hierarchy} wide choose={choose} />
                    ) : page === "world" && worldReading ? (
                      <WorldContinuity
                        initial={worldReading}
                        go={(sceneId, targetId) =>
                          targetId ? showPassage({ sceneId, targetId, kind: "block" }, true) : go(sceneId)
                        }
                        replay={(path, name, worldBlock) =>
                          play({
                            worldBlock,
                            start: "",
                            test: { name, route: { start: "", path, initial: [], initialValues: {} } },
                          })
                        }
                      />
                    ) : page === "world" ? (
                      <World
                        key={worldFocus.request}
                        initial={worldFocus.id}
                        remember={(id) => pointWorld((old) => ({ ...old, id }))}
                      />
                    ) : page === "breakdown" ? (
                      <BreakdownDesk
                        key={jumpTo?.serial}
                        contentId={contentId}
                        project={project}
                        change={change}
                        initial={found?.kind === "element" ? { elementId: found.id } : breakdownSeed}
                        current={scene.id}
                        go={(sceneId, targetId, start, end) =>
                          targetId
                            ? showPassage({ sceneId, targetId, kind: "block", start, end }, true)
                            : go(sceneId)
                        }
                        world={(id) => openTarget("entry", id)}
                      />
                    ) : page === "knowledge" ? (
                      <KnowledgeDesk
                        key={jumpTo?.serial}
                        project={project}
                        change={change}
                        go={(sceneId, targetId) =>
                          targetId ? showPassage({ sceneId, targetId, kind: "block" }, true) : go(sceneId)
                        }
                        character={showCast}
                        initial={found?.kind === "fact" ? { fact: found.id } : knowledgeSeed}
                        replay={(path, name) =>
                          play({
                            start: "",
                            test: { name, route: { start: "", path, initial: [], initialValues: {} } },
                          })
                        }
                      />
                    ) : page === "characters" ? (
                      <Cast
                        session={castSheet}
                        initialArc={arcSeed}
                        viewTest={(id) => {
                          focusTest(({ serial }) => ({
                            id,
                            serial: serial + 1,
                          }))
                          switchPage("storyTests")
                        }}
                        writeArc={(path, person, visit) => editPath(path, visit, person)}
                        collections={(character) => afterSave({ kind: "collections", seed: { character } })}
                        showStory={showStory}
                        sides={(character) => setDialog({ kind: "sides", character })}
                        renameCharacter={(id) => afterSave({ kind: "castNames", id })}
                        dialoguePass={(id) => afterSave({ kind: "dialoguePass", id, lineId: "" })}
                        applyCast={applyCast}
                        applyCopy={applyCopy}
                        applySheet={applySheet}
                        replay={(test) => play({ start: test.route.start, test })}
                        flush={flush}
                        undo={undo}
                        knowledge={(id) => {
                          setKnowledgeSeed({ person: id })
                          switchPage("knowledge")
                        }}
                        key={jumpTo?.serial}
                        panel={found?.kind === "character" ? activatedPanel(found.field) : undefined}
                        initialNetwork={
                          link
                            ? {
                                peer: link.to,
                                edit:
                                  found?.kind === "turn"
                                    ? { kind: "turn", relationshipId: link.id, id: found.id }
                                    : { kind: "relationship", from: link.from, to: link.to, id: link.id },
                              }
                            : undefined
                        }
                        sceneId={scene.id}
                        launch={(path, name) =>
                          play({
                            start: "",
                            test: { name, route: { start: "", path, initial: [], initialValues: {} } },
                          })
                        }
                        record={(speaker) => prepare([], "", speaker)}
                        project={project}
                        change={change}
                        selected={person}
                        select={setPerson}
                        go={(sceneId, targetId) =>
                          targetId ? showPassage({ sceneId, targetId, kind: "block" }, true) : go(sceneId)
                        }
                        remove={(value) => setDialog({ kind: "removeCharacter", value })}
                      />
                    ) : page === "chronology" ? (
                      <Chronology
                        key={jumpTo?.serial}
                        scene={scene}
                        selected={eventId}
                        select={selectEvent}
                        fromScene={eventScene}
                        link={eventLink}
                      />
                    ) : page === "storylines" ? (
                      <Storylines
                        key={jumpTo?.serial}
                        flush={flush}
                        applySequence={applySequence}
                        contentId={contentId}
                        current={scene.id}
                        session={pathEditor.active}
                        write={editPath}
                        replay={(path, name, storyReturn = "ctReturn") =>
                          play({
                            start: "",
                            storyReturn,
                            test: { name, route: { start: "", path, initial: [], initialValues: {} } },
                          })
                        }
                        beat={found?.kind === "beat" ? found.id : undefined}
                        collections={(storyline) => afterSave({ kind: "collections", seed: { storyline } })}
                        project={project}
                        change={change}
                        selected={story}
                        select={setStory}
                        go={(sceneId, blockId, choiceId) => {
                          if (choiceId) showPassage({ sceneId, kind: "choice", targetId: choiceId }, true)
                          else if (blockId) showPassage({ sceneId, kind: "block", targetId: blockId }, true)
                          else go(sceneId)
                        }}
                        play={play}
                        create={(id) => setDialog({ kind: "addToStory", id })}
                      />
                    ) : page === "variables" ? (
                      <Variables
                        key={jumpTo?.serial}
                        project={project}
                        change={change}
                        go={go}
                        selected={variableId}
                        select={selectVariable}
                        response={(eventId, variantId) =>
                          afterSave({ kind: "responses", eventId, variantId })
                        }
                        edit={(id, value) => {
                          choose(id)
                          setDialog({ kind: "choice", value })
                        }}
                      />
                    ) : page === "assets" ? (
                      <AssetLibrary
                        position={assetLocation}
                        key={jumpTo?.serial}
                        initial={found?.kind === "asset" ? found.id : undefined}
                        project={project}
                        storyboard={(s, _shot, panelId) => {
                          choose(s)
                          seedBoard({ sceneId: s, panelId })
                          switchPage("storyboard")
                        }}
                        timing={(s, b) => {
                          choose(s, b)
                          switchPage("timing")
                        }}
                        change={change}
                        go={go}
                        cast={showCast}
                        location={(id, floorId) => {
                          if (floorId === undefined) return showLocation(id)
                          findTarget({
                            id,
                            kind: "location",
                            field: floorId ? "floorName" : "mapId",
                            parentId: floorId || undefined,
                            start: 0,
                            end: 0,
                          })
                        }}
                      />
                    ) : page === "locations" ? (
                      <Locations
                        flush={flush}
                        key={jumpTo?.serial}
                        jump={found}
                        project={project}
                        change={change}
                        selected={location}
                        select={setLocation}
                        sceneId={scene.id}
                        choose={choose}
                        go={go}
                      />
                    ) : page === "map" ? (
                      graph(false)
                    ) : (
                      grid(false)
                    )}
                  </Suspense>
                </div>
                {showBottom && (
                  <>
                    <Resize
                      axis="y"
                      value={h}
                      min={155}
                      max={Math.max(165, innerHeight - 356)}
                      label={t("dock")}
                      reverse
                      resize={(h) => configure({ h })}
                    />
                    <div className="dock">
                      <Bar
                        panelId={dockId}
                        label={t("dock")}
                        value={dock}
                        set={(v) => configure({ dock: v as Dock })}
                        tabs={[
                          ["map", <Workflow />],
                          ["dialogue", <Table2 />],
                          ["issues", <ShieldCheck />],
                          ["flags", <Flag />],
                        ]}
                      >
                        {(dock === "map" || dock === "dialogue") && (
                          <Icon label={t("open")} run={() => switchPage(dock)}>
                            <Maximize2 />
                          </Icon>
                        )}
                        <Icon label={t("close")} run={() => configure({ bottom: false })}>
                          <X />
                        </Icon>
                      </Bar>
                      <div className="dock-body" {...tabPanel(dockId, dock)}>
                        <Suspense fallback={<Spinner />}>
                          {dock === "map" ? (
                            graph(true)
                          ) : dock === "dialogue" ? (
                            grid(true)
                          ) : (
                            <Diagnostics project={project} {...checkActions} mode={dock} />
                          )}
                        </Suspense>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </VisibleRecord.Provider>
            {split && (
              <>
                <Resize
                  axis={stacked ? "y" : "x"}
                  value={referenceSize}
                  min={stacked ? 160 : 320}
                  max={referenceMax}
                  reverse
                  label={t(cutsOpen ? "cutTitle" : "refPane")}
                  resize={(size) => configure(stacked ? { referenceHeight: size } : { referenceWidth: size })}
                />
                <Suspense
                  fallback={
                    <div className="reference-pane" style={{ flexBasis: referenceSize }} aria-busy="true">
                      <Spinner aria-label={t("loading")} />
                    </div>
                  }
                >
                  {cutsOpen && cutShelf ? (
                    <Cuts
                      key={cutShelf.cutId}
                      initial={cutShelf.cutId}
                      project={project}
                      scene={scene}
                      active={selected}
                      named={!!managed}
                      flush={flush}
                      insert={insertCut}
                      go={go}
                      focus={passageFocus}
                      size={referenceSize}
                      stacked={stacked}
                      forceStack={forceStack}
                      orient={() => configure({ stacked: !stacked })}
                      close={() => setCutShelf(undefined)}
                    />
                  ) : (
                    selectedRef && (
                      <References
                        project={project}
                        change={change}
                        lineHistory={lineHistory}
                        active={selectedRef}
                        state={references}
                        set={setReferences}
                        open={alongside}
                        choose={() => launch("refChoose")}
                        mainView={mainView}
                        current={here}
                        stacked={stacked}
                        forceStack={forceStack}
                        orient={() => configure({ stacked: !stacked })}
                        hide={hideReferences}
                        size={referenceSize}
                        scrolls={referenceScroll.current}
                      />
                    )
                  )}
                </Suspense>
              </>
            )}
          </div>
          {notesOpen && (
            <>
              {width > 990 && (
                <Resize
                  axis="x"
                  reverse
                  label={t("notePanel")}
                  value={Math.min(layout.reviewsWidth, Math.floor(width * 0.4))}
                  min={306}
                  max={Math.min(570, Math.floor(width * 0.4))}
                  resize={(reviewsWidth) => configure({ reviewsWidth })}
                />
              )}
              <div className="note-sidebar">
                <ReviewPanel reviews={reviews} close={() => review(false)} />
              </div>
            </>
          )}
          {showRight && (
            <>
              <Resize
                label={t("details")}
                axis="x"
                value={r}
                min={215}
                max={Math.min(innerWidth * 0.32, 490)}
                reverse
                resize={(r) => configure({ r })}
              />
              <Properties
                {...scriptProps}
                brief={
                  !scene.omitted && (
                    <SceneBrief
                      reservationOpen={reservationOpen}
                      named={!!settings.user}
                      title={scene.title}
                      key={JSON.stringify([project.id, scene.id])}
                      id={project.id}
                      sceneId={scene.id}
                      revision={project.revision}
                      paused={!!dialog || !!playing}
                      final={scene.status === "final"}
                      reviews={() => doAction("sroTitle")}
                      edit={() => afterSave({ kind: "assignments", ids: [scene.id] })}
                    />
                  )
                }
                details={details}
                setDetails={setDetails}
                pinnedCast={pinnedCast}
                pinCast={pinCast}
                path={page === "script" ? pathEditor.active : undefined}
                showArc={(id, arc) => {
                  setArcSeed(arc)
                  showCast(id)
                }}
              />
            </>
          )}
        </main>
        <footer className="row">
          <Button size="sm" variant="ghost" onPress={() => setDialog("checks")}>
            <ShieldCheck />
            {t("checks")}
          </Button>
          <i />
          <span>
            {t("revision")} {project.revision}
          </span>
          <span className="spacer" />
          {contextual ? (
            <>
              <span>
                {t("scene")} {index + 1} / {scenes.length}
              </span>
              <i />
              <Tooltip delay={400}>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t("wgtTitle") + " · ≈" + words + " " + t("words")}
                  onPress={() => doAction("wgtTitle")}
                >
                  <TargetIcon />≈{words} {t("words")}
                </Button>
                <Tooltip.Content>{t("wgtTitle")}</Tooltip.Content>
              </Tooltip>
            </>
          ) : (
            <>
              <span>
                {t("scenes")} {scenes.length}
              </span>
              <i />
              <span>
                {t("characters")} {project.characters.length}
              </span>
            </>
          )}
          <Button variant="ghost" size="sm" onPress={() => doAction("focus")}>
            <Focus />
            {t(focused ? "leaveFocus" : "focus")}
          </Button>
        </footer>
      </div>
      {busy && (
        <div className="busy">
          <Spinner aria-label={t("loading")} />
        </div>
      )}
      {navigationIndex && (
        <Suspense
          fallback={
            <div className="busy">
              <Spinner />
            </div>
          }
        >
          {showingPalette && (
            <Navigator
              project={project}
              trail={navigation.state}
              menus={menus}
              initial={dialog}
              data={books.data}
              resolve={navigationIndex}
              clear={navigation.clear}
              mark={markHere}
              close={close}
              act={(key) => {
                close()
                doAction(key)
              }}
              open={navigate}
              alongside={alongside}
            />
          )}
          {browsing &&
            (books.data ? (
              <Bookmarks
                data={books.data}
                add={dialog.target}
                close={close}
                shared={!desktop && !settings.user}
                save={books.save}
                reload={books.reload}
                resolve={navigationIndex.resolve}
                alongside={alongside}
                open={(target) => {
                  const d = navigationIndex.resolve(target)
                  if (d) navigate({ page: d.page, target }, d)
                }}
              />
            ) : (
              <Popup title={t("bookmarks")} close={close}>
                {books.error ? (
                  <>
                    <p role="alert">{failure(t, books.error)}</p>
                    <Button onPress={() => void books.reload().catch(() => {})}>{t("bmReload")}</Button>
                  </>
                ) : (
                  <Spinner aria-label={t("loading")} />
                )}
              </Popup>
            ))}
        </Suspense>
      )}
      {(dialog === "search" || dialog === "replace") && (
        <Suspense
          fallback={
            <div className="busy">
              <Spinner />
            </div>
          }
        >
          <Find
            project={project}
            scene={scene}
            groupId={currentGroup?.group.id}
            recent={recent}
            history={remember}
            saved={state === "saved"}
            open={findTarget}
            change={change}
            close={close}
            replace={dialog === "replace"}
          />
        </Suspense>
      )}
      {(dialog === "newProject" || dialog === "ptSave") && (
        <NewProject
          openPaged={(entry) => managed ? managed.openPaged(entry) : setDialog({ kind: "paged", entry })}
          shared={!desktop && !settings.user}
          active={project}
          close={close}
          save={
            dialog === "newProject"
              ? async (project) => open(await call<Project>("save", { project }))
              : undefined
          }
        />
      )}
      <Suspense
        fallback={
          <div className="busy">
            <Spinner aria-label={t("loading")} />
          </div>
        }
      >
        {reading !== undefined && (
          <Readthrough
            groupId={reading === null ? readGroup : undefined}
            project={project}
            trail={reading ?? undefined}
            close={() => read(undefined)}
            jump={(id, block) => {
              read(undefined)
              play(undefined)
              if (block) showPassage({ kind: "block", sceneId: id, targetId: block }, true)
              else go(id)
            }}
          />
        )}
        {dialog === "liTitle" && (
          <LeadIns
            project={project}
            target={scene.id}
            close={close}
            go={(sceneId, targetId) =>
              targetId ? showPassage({ sceneId, targetId, kind: "block" }, true) : go(sceneId)
            }
            edit={(id, value, variant, fork) => {
              go(id)
              setDialog(variant ? { kind: "insertScene", value, variant, fork } : { kind: "choice", value })
            }}
            write={(path) => editPath(path, path.route.path.length)}
            play={(test) => {
              close()
              play({ start: test.route.start, test, fromPath: true })
            }}
          />
        )}
        {dialog === "plPath" && (
          <PathPlanner
            project={project}
            target={scene.id}
            close={close}
            write={(path) => editPath(path, path.route.path.length)}
            preview={(test) => {
              close()
              play({ start: test.route.start, test, fromPath: true })
            }}
          />
        )}
        {dialog === "translations" && <TranslationImport project={project} close={close} change={change} />}
      </Suspense>
      {playing && (
        <Playback
          read={read}
          write={(path) => editPath(path, path.route.path.length)}
          project={project}
          start={typeof playing === "string" ? playing : "start" in playing ? playing.start : ""}
          example={typeof playing === "object" && "issue" in playing ? playing : undefined}
          test={typeof playing === "object" && "test" in playing ? playing.test : undefined}
          flush={flush}
          fromTests={page === "storyTests"}
          fromPath={typeof playing === "object" && "fromPath" in playing && playing.fromPath}
          fromConversations={page === "conversations"}
          fromObjectives={page === "objectives"}
          worldBlock={typeof playing === "object" && "worldBlock" in playing ? playing.worldBlock : undefined}
          fromKnowledge={
            page === "knowledge" && typeof playing === "object" && "test" in playing && !!playing.test
          }
          storyReturn={typeof playing === "object" && "storyReturn" in playing ? playing.storyReturn : undefined}
          fromMap={
            page === "characters" && typeof playing === "object" && "test" in playing && !!playing.test
          }
          onCaptured={(id) => focusTest(({ serial }) => ({ id, serial: serial + 1 }))}
          onTests={(id) => {
            play(undefined)
            if (id && page !== "storyTests") focusTest(({ serial }) => ({ id, serial: serial + 1 }))
            switchPage("storyTests")
          }}
          go={go}
          close={() => play(undefined)}
        />
      )}
      {dialog === "pgExpand" && (
        <ChangeFormat
          entry={project}
          draft={state === "saved" ? undefined : project}
          writing={page === "script" && !scene.omitted ? capacity || resume : undefined}
          close={close}
          submit={async (requestId, write) => {
            const position = writingPosition.current
            const navigationState = navigation.captured()
            const saved = await expand(project, requestId)
            expanded({
              ...saved,
              initialScene: scene.id,
              initialVisit: {
                write,
                position: page === "script" && position?.sceneId === scene.id ? position : undefined,
                undo: writingHistory(saved.revision),
                assets: assetLocation.current,
                openAssets: page === "assets",
                recording: recordingLocation.current,
                openRecording: page === "recordings",
                dialogue: toPagedDialogue(id, project.revision, sheet.current),
                openDialogue: page === "dialogue",
                references: { state: references, scrolls: referenceScroll.current },
                replyDrafts: reviews.pendingReplies(),
                reviews: {
                  visible: notesOpen,
                  selected: reviews.selected,
                  sceneId: reviews.current?.jump?.sceneId ??
                    scenes.find((s) => s.id === reviews.current?.thread.anchor.sceneId)?.id,
                  filter: reviews.filter,
                  offset: initialVisit?.reviews?.filter === reviews.filter ? initialVisit.reviews.offset : 0,
                },
                navigation: page === "script" ? navigationState : record(navigationState, {
                  page: "script", sceneId: scene.id, target: { kind: "scene", targetId: scene.id },
                }),
              },
            })
          }}
        />
      )}
      {quitWithNotes && (
        <Popup
          title={t("close")}
          button={t("recDrop")}
          danger
          close={() => confirmQuit(undefined)}
          submit={() => {
            confirmQuit(undefined)
            quitWithNotes()
          }}
        >
          <p>{t("accessNotesHint")}</p>
          <Button type="button" variant="secondary" onPress={() => void download(t("notePanel"), "txt", unsentText(reviews, t))}>
            {t("accessNotes")}
          </Button>
        </Popup>
      )}
      {(dialog === "leaveReviews" || dialog === "leaveForNew" || dialog === "leaveForDrafts") && (
        <Popup
          title={t(dialog === "leaveForNew" ? "newProject" : dialog === "leaveForDrafts" ? "drTitle" : "projects")}
          button={t("open")}
          danger
          close={close}
          submit={async () => {
            await flush()
            if (dialog === "leaveForNew") setDialog("newProject")
            else if (dialog === "leaveForDrafts") setDialog("drTitle")
            else open(null)
          }}
        >
          <p>{t("readerDiscard")}</p>
        </Popup>
      )}
      {dialog === "projectAccess" && managed?.access === "owner" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <ProjectAccessDialog
            id={id}
            title={title}
            user={managed.user}
            close={close}
            changed={checkAccess}
          />
        </Suspense>
      )}
      {dialog === "wlibOpen" && (
        <Suspense fallback={<Spinner />}>
          <WorldLibrary
            project={project}
            username={managed?.user.username}
            flush={flush}
            apply={applyWorld}
            close={close}
            done={(result) => {
              if (result.entryIds.length) openTarget("entry", result.entryIds[0])
              else if (result.locationIds.length) openTarget("location", result.locationIds[0])
              else openTarget("entry", "")
            }}
          />
        </Suspense>
      )}
      {dialog === "drTitle" && desktop && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <DraftRecovery close={close} open={open} />
        </Suspense>
      )}
      {dialog === "backupTitle" && <BackupAccess close={close} flush={flush} />}
      {(dialog === "library" || (typeof dialog === "object" && dialog.kind === "paged")) && (
        <Library
          initialPreview={typeof dialog === "object" ? dialog.entry : undefined}
          updated={receiveParagraph}
          user={settings.user}
          shared={!desktop && !settings.user}
          active={project}
          resume={resume}
          open={(p, to, visit) => {
            if (to && p?.id === project.id && p.revision === project.revision) go(to)
            else open(p, to, undefined, undefined, visit)
          }}
          inbox={() => setDialog("ibTitle")}
          close={close}
        />
      )}
      {typeof dialog === "object" && dialog.kind === "outline" && (
        <GroupDialog
          dialog={dialog.data}
          project={project}
          close={close}
          save={(next, item) => {
            if (next !== project) change(next)
            close()
            if (!item) {
              selectGroup("")
              return
            }
            if (item.type === "group") {
              selectGroup(item.id)
              if (dialog.data.mode === "newGroup") switchPage("structure")
            } else if (dialog.data.mode === "newScene" && page !== "structure" && page !== "map") go(item.id)
            else choose(item.id)
          }}
        />
      )}
      {leaveRecording && (
        <Popup
          title={t("recordings")}
          danger
          button={t("recDrop")}
          close={() => confirmLeave(undefined)}
          submit={() => {
            confirmLeave(undefined)
            leaveRecording()
          }}
        >
          <p>{t("recUnsaved")}</p>
        </Popup>
      )}
      {dialog === "vsEdit" && (
        <Suspense
          fallback={
            <div className="busy">
              <Spinner />
            </div>
          }
        >
          <ViewSetEditor settings={sets} close={close} page={page} />
        </Suspense>
      )}
      {(dialog === "sroTitle" || (typeof dialog === "object" && dialog.kind === "inboxReview")) && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <SceneReviews
            inbox={
              typeof dialog === "object"
                ? () => setDialog({ kind: "resumeInbox", origin: dialog.origin })
                : undefined
            }
            project={project}
            current={scene.id}
            username={settings.user?.username}
            apply={applyReview}
            guard={draftGuard}
            reload={loadLatest}
            close={close}
            write={(sceneId) => {
              incomingFocus.current = { kind: "scene", sceneId, targetId: sceneId }
              if (width <= 990) review(false)
              pathEditor.end()
              readScenes(undefined)
              go(sceneId)
            }}
          />
        </Suspense>
      )}
      {(dialog === "ibTitle" || (typeof dialog === "object" && dialog.kind === "resumeInbox")) && (
        <WritingInbox
          openPaged={(entry) => managed ? managed.openPaged(entry) : setDialog({ kind: "paged", entry })}
          resume={typeof dialog === "object" ? dialog.origin : undefined}
          username={settings.user?.username}
          close={close}
          confirmLeave={(item) =>
            (item.id !== project.id || item.revision !== project.revision) && !!unsentText(reviews, t)
          }
          open={(next, sceneId, origin) => {
            if (next.project.id !== project.id || next.project.revision !== project.revision)
              return open(next.project, sceneId, next.access, origin)
            incomingFocus.current = { kind: "scene", sceneId, targetId: sceneId }
            if (width <= 990) review(false)
            pathEditor.end()
            readScenes(undefined)
            go(sceneId)
            if (origin) setDialog({ kind: "inboxReview", origin })
          }}
        />
      )}
      {(dialog === "axTitle" || (typeof dialog === "object" && dialog.kind === "assignments")) && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <SceneAssignments
            project={project}
            current={scene.id}
            seed={typeof dialog === "object" ? dialog.ids : undefined}
            account={settings.user?.username}
            close={close}
            write={(ids, name) => {
              incomingFocus.current = { kind: "scene", sceneId: ids[0], targetId: ids[0] }
              if (width <= 990) review(false)
              pathEditor.end()
              readScenes(
                ids.length > 1
                  ? { name, ids: new Set(ids), settings: { mode: "list", ids }, context: false }
                  : undefined,
              )
              go(ids[0])
            }}
          />
        </Suspense>
      )}
      {dialog === "wgtTitle" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <WritingTargets
            project={project}
            scene={scene.id}
            initial={writingTarget}
            select={setWritingTarget}
            close={close}
            open={(id) => showPassage({ sceneId: id, kind: "scene", targetId: id }, true)}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "collections" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <Collections
            project={project}
            index={index}
            seed={dialog.seed}
            reading={dialog.seed ? undefined : collection}
            close={close}
            start={(next, target) => {
              pathEditor.end()
              readScenes(next)
              go(target)
            }}
          />
        </Suspense>
      )}
      {dialog === "wkTitle" && (
        <WritingKeySettings
          writingKeys={settings.prefs.writingKeys}
          keyHints={settings.prefs.keyHints}
          save={(values) => settings.set({ ...settings.prefs, ...values })}
          close={close}
        />
      )}
      {dialog === "swLayout" && (
        <Popup title={t("swLayout")} close={close}>
          <ScriptSettings {...settings} detail />
        </Popup>
      )}
      {dialog === "settings" && (
        <Settings
          {...settings}
          close={close}
          signOut={async () => {
            close()
            const exit = () =>
              void task(async () => {
                await flush()
                await settings.signOut()
              })
            if (!protectRecording(exit)) exit()
          }}
        />
      )}
      {dialog === "export" && (
        <ExportDialog
          project={project}
          close={close}
          preview={() => setDialog("spPages")}
          delivery={() => {
            close()
            switchPage("delivery")
          }}
        />
      )}
      {dialog === "spSetup" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <ScreenplaySetup project={project} sceneId={scene.id} close={close} change={change} />
        </Suspense>
      )}
      {dialog === "edArchive" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <ScriptEditions project={project} close={close} />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "sides" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <ActorSides character={dialog.character} guard={sidesGuard} flush={flush} close={close} />
        </Suspense>
      )}
      {dialog === "spPages" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <PagePreview
            project={project}
            close={close}
            jump={(id) => {
              close()
              go(id)
            }}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "productionTag" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <TagEditor
            project={project}
            anchor={dialog.anchor}
            value={undefined}
            elementId={undefined}
            save={(tag, element) => {
              change(setTag(element ? setElement(project, element) : project, tag))
              close()
            }}
            close={close}
            remove={close}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "beatLinks" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <BeatLinks
            project={project}
            scene={scene}
            anchor={dialog.anchor}
            preferred={story}
            close={close}
            save={(next, storyId) => {
              change(next)
              setStory(storyId)
            }}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "wctLine" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <WorldAtLine
            path={pathEditor.active}
            jump={showSource}
            project={project}
            scene={scene}
            initialBlock={dialog.blockId}
            close={close}
            change={change}
            open={continuity}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "knowledge" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <KnowledgeLedger
            path={pathEditor.active}
            jump={showSource}
            project={project}
            scene={scene}
            initialBlock={dialog.blockId}
            close={close}
            change={change}
            open={(fact, blockId) => {
              setKnowledgeSeed({ fact, blockId })
              close()
              switchPage("knowledge")
            }}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "responses" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <ResponseDesk
            project={project}
            change={change}
            close={close}
            flush={flush}
            initial={dialog}
            undo={undo}
            canUndo={canUndo}
            canRedo={canRedo}
            open={(sceneId, targetId) => showPassage({ sceneId, targetId, kind: "block" }, true)}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "dialoguePass" && !!project.characters.length && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <DialoguePass
            project={project}
            unsentEdits={managed && unsentEdits}
            initial={dialog.id}
            lineId={dialog.lineId}
            guard={passGuard}
            apply={applyPass}
            flush={flush}
            assets={new Map((project.assets ?? []).map((a) => [a.id, a]))}
            close={close}
            go={go}
            undo={undo}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "castNames" && !!project.characters.length && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <CastNames
            project={project}
            initial={dialog.id}
            apply={applyNames}
            close={close}
            undo={undo}
            done={(id) => {
              setPerson(id)
              close()
            }}
          />
        </Suspense>
      )}
      {dialog === "cdTitle" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <DraftCompare project={project} close={close} apply={applyDraft} reload={loadLatest} guard={draftGuard} />
        </Suspense>
      )}
      {(dialog === "wrTitle" || (typeof dialog === "object" && dialog.kind === "workbook")) && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <WordReview
            reviews={reviews}
            project={project}
            index={index}
            workbook={dialog === "wrTitle" ? undefined : dialog}
            apply={dialog === "wrTitle" ? applyWord : applyWorkbook}
            reload={loadLatest}
            close={close}
            done={(sceneId, blockId) => {
              go(sceneId, blockId)
              // Let the modal release its focus scope and mount the destination scene.
              requestAnimationFrame(() =>
                requestAnimationFrame(() => {
                  if (!activeOverlay('[role="dialog"]'))
                    document.getElementById("b-" + blockId)?.focus()
                }),
              )
            }}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "gridPaste" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <GridPaste
            project={project}
            unsentEdits={managed && unsentEdits}
            scope={dialog}
            close={close}
            guard={pasteGuard}
            apply={applyGridPaste}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "paste" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <PasteScript
            project={project}
            unsentEdits={managed && unsentEdits}
            sceneId={dialog.sceneId}
            blockId={dialog.blockId}
            close={close}
            guard={pasteGuard}
            apply={applyPaste}
            done={(sceneId, blockId) => {
              go(sceneId, blockId)
              requestAnimationFrame(() => document.getElementById("b-" + blockId)?.focus())
            }}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "alternates" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <Alternates
            project={project}
            unsentEdits={managed && unsentEdits}
            lineId={dialog.lineId}
            apply={applyAlternates}
            guard={alternateGuard}
            close={close}
            refresh={alternates.refresh}
            shared={!desktop && !settings.user}
            jump={(sceneId, lineId) => go(sceneId, lineId)}
          />
        </Suspense>
      )}
      {(dialog === "history" || (typeof dialog === "object" && dialog.kind === "lineHistory")) && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <History
            project={project}
            open={open}
            close={close}
            initial={typeof dialog === "object" ? dialog : undefined}
            restoreText={restoreText}
            reopenPaged={async (fromRevision, requestId) => {
              const saved = await expand(project, requestId, fromRevision)
              expanded({ ...saved, initialScene: scene.id })
            }}
          />
        </Suspense>
      )}
      {dialog === "checks" && <Checks project={project} {...checkActions} close={close} />}
      {dialog === "shortcuts" && <ShortcutGuide close={close} writingKeys={settings.prefs.writingKeys} />}
      {(dialog === "newScene" || (typeof dialog === "object" && dialog.kind === "addToStory")) &&
        (scenes.length >= sceneLimit ? (
          <Popup title={t("newScene")} close={close}>
            {t("sceneLimitReached")}
          </Popup>
        ) : (
          <NameDialog
            title={t("newScene")}
            close={close}
            canLink={!scenes.at(-1)?.choices.length}
            save={(title, link) => {
              const next = {
                ...makeScene(title),
                section: scenes.at(-1)?.section,
                storylineIds: typeof dialog === "object" ? [dialog.id] : undefined,
              }
              const result = addScene(project, next, link)
              if (result === project) throw { code: "invalid" }
              change(result)
              go(next.id)
            }}
          />
        ))}
      {dialog === "rename" && (
        <NameDialog
          title={t("sceneName")}
          value={scene.title}
          close={close}
          save={(title) => {
            update({ title })
            close()
          }}
        />
      )}
      {dialog === "renameProject" && (
        <NameDialog
          title={t("projectName")}
          value={title}
          close={close}
          save={(title) => {
            change({ ...project, title })
            close()
          }}
        />
      )}
      {dialog === "delete" && (
        <Popup
          title={scene.title}
          close={close}
          button={t("delete")}
          danger
          disabled={!!dependents.length}
          submit={() => {
            const next = removeScene(project, scene.id)
            change(next)
            go(next.scenes[Math.max(0, index - 1)].id)
          }}
        >
          {dependents.length ? (
            <>
              <p role="alert">{t("chDeleted")}</p>
              <Windowed items={dependents} label={t("chOpens")} size={12}>
                {({ scene: owner, choice }) => (
                  <Button
                    key={choice.id}
                    size="sm"
                    variant="tertiary"
                    onPress={() => {
                      choose(owner.id)
                      setDialog({ kind: "choice", value: choice })
                    }}
                  >
                    <span className="pg-clip">
                      {owner.title} · {choice.label || t("continue")}
                    </span>
                  </Button>
                )}
              </Windowed>
            </>
          ) : (
            <>
              {t("removeScene")}
              {!!lostBeats.length && (
                <p>
                  {t("baDetach")} {lostBeats.join(", ")}
                </p>
              )}
            </>
          )}
        </Popup>
      )}
      {dialog === "merge" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <MergeEditor
            project={project}
            rememberText={(id, text) => unsentMerge.current.set(id, text)}
            close={close}
            apply={async (local, latest, decisions) => {
              const saved = await applyMerge(local, latest, decisions)
              const moved = saved.scenes.find((s) => s.blocks.some((b) => b.id === selected))
              if (moved && moved.id !== scene.id) choose(moved.id, selected)
              close()
            }}
          />
        </Suspense>
      )}
      {dialog === "discard" && (
        <Popup
          title={t("latest")}
          close={close}
          button={t("latest")}
          danger
          submit={async () => {
            const latest = await call<Project>("get", { id })
            await retireDraft()
            open(latest)
          }}
        >
          {t("discard")}
        </Popup>
      )}
      {typeof dialog === "object" && dialog.kind === "insertScene" && (
        <Suspense fallback={<Spinner aria-label={t("loading")} />}>
          <InsertScene
            project={project}
            scene={scene}
            choice={dialog.value}
            variant={dialog.variant}
            fork={dialog.fork}
            flush={flush}
            apply={applyInsert}
            close={() => (dialog.fromEdit ? setDialog({ kind: "choice", value: dialog.value }) : close())}
            open={(created) => {
              if (scope) setScope("")
              go(created.id, created.blocks[0]?.id)
            }}
          />
        </Suspense>
      )}
      {typeof dialog === "object" && dialog.kind === "choice" && (
        <ChoiceWithVariables
          saved={state === "saved"}
          insert={(value, variant) => setDialog({ kind: "insertScene", value, variant, fromEdit: true })}
          value={dialog.value}
          target={dialog.target}
          scene={scene}
          project={project}
          close={close}
          save={(c, created, base) => {
            change(withChoice(base, scene, dialog.value, c, created))
            close()
          }}
        />
      )}
      {typeof dialog === "object" && dialog.kind === "removeCharacter" && (
        <Popup
          title={t("delete") + " · " + dialog.value.name}
          close={close}
          button={t("delete")}
          danger
          submit={() => {
            const id = dialog.value.id
            change({
              ...removeFactCharacter(withoutTarget(project, "character", id), id),
              characters: project.characters.filter((c) => c.id !== id),
              characterArcs: project.characterArcs?.filter((a) => a.characterId !== id),
              relationships: project.relationships?.filter((link) => link.from !== id && link.to !== id),
              scenes: scenes.map((s) => ({
                ...s,
                castIds: s.castIds?.filter((cid) => cid !== id),
                shots: s.shots?.map((shot) =>
                  shot.castIds.includes(id)
                    ? { ...shot, castIds: shot.castIds.filter((c) => c !== id) }
                    : shot,
                ),
                blocks: s.blocks.map((b) => ({
                  ...b,
                  speaker: b.speaker === id ? "" : b.speaker,
                  meta: b.meta?.listener === id ? { ...b.meta, listener: "" } : b.meta,
                })),
              })),
            })
            setPerson("")
            close()
          }}
        >
          {t("removeCharacter")} {t("removeReference")}
          {project.characterArcs?.some((a) => a.characterId === dialog.value.id) && (
            <p>
              {t("delete")} · {t("caTitle")} (
              {project.characterArcs.filter((a) => a.characterId === dialog.value.id).length}) ·{" "}
              {t("relTurns")} (
              {project.characterArcs
                .filter((a) => a.characterId === dialog.value.id)
                .reduce((n, a) => n + a.points.length, 0)}
              )
            </p>
          )}
          {factCharacterUses(project, dialog.value.id) > 0 && (
            <p>
              {t("knRemove")} ({factCharacterUses(project, dialog.value.id)})
            </p>
          )}
        </Popup>
      )}
      {typeof dialog === "object" && dialog.kind === "character" && (
        <CharacterDialog
          project={project}
          initialName={dialog.initialName}
          close={close}
          save={(c) => {
            if (!c) return
            const next = dialog.attach
              ? scenes.map((s) => (s === scene ? { ...s, castIds: [...(s.castIds ?? []), c.id] } : s))
              : dialog.blockId
                ? scenes.map((s) =>
                    !s.blocks.some((b) => b.id === dialog.blockId)
                      ? s
                      : {
                          ...s,
                          blocks: recastLine(s.blocks, dialog.blockId!, c.id),
                        },
                  )
                : scenes
            change({ ...project, characters: [...project.characters, c], scenes: next })
            setPerson(c.id)
            close()
            if (dialog.blockId)
              requestAnimationFrame(() => document.getElementById("b-" + dialog.blockId)?.focus())
          }}
        />
      )}
    </>
  )
  return (
    <WorldContext.Provider
      value={{
        project,
        change,
        open: openTarget,
        chronology,
        objectives: showObjectives,
        library: () => doAction("wlibOpen"),
        continuity,
      }}
    >
      <AlternateContext.Provider value={{ open: openAlternates, counts: alternates.counts }}>
        <CursorScope enabled={!!settings.user}>{contents}</CursorScope>
      </AlternateContext.Provider>
    </WorldContext.Provider>
  )
}
