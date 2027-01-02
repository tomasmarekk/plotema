import type { Asset, Block, Emphasis, Character, Choice, Kind, Scene, Status, Variable, Voice } from "../src/project.js"
import type { Account } from "./transport.js"
export type {
  EditorState,
  Destination,
  ControlQuery,
  Control,
  Controls,
  Interaction,
  NativeCommand,
} from "../src/editorProtocol.js"

export type Revision = { id: string; revision: number }
export type SceneRef = Revision & { sceneId: string; position?: number }
export type Receipt = Revision & { updatedAt: number }
export type Access = "owner" | "editor" | "reviewer"
export type ProjectGrants = {
  version: number
  owner: string | null
  members: { username: string; access: Exclude<Access, "owner"> }[]
}
export type ProjectAccess = ProjectGrants & { accounts: Account[] }
export type SceneKey = { id: string; sceneId: string }
export type EditorFile = { name: string; mime: string; data: Uint8Array }
export type ReservationEdit = { kind: "reserve"; revision: number } | { kind: "extend" | "release"; token: number }
export type SceneReservation = {
  revision: number
  now: number
  current: { token: number; holder: string; expires: number; mine: boolean; mayRelease: boolean } | null
  history?: {
    holder: string
    started: number
    revision: number
    ended: number | null
    reason: "extended" | "released" | "expired" | "revoked" | "archived" | "removed" | "snapshot" | null
    by: string | null
  }[]
}
export type Cursor = { revision: number; line: string; offset?: number }
export type SceneVisit = { tab: string; sequence: number; scene: string | null; cursor?: Cursor }
export type SceneActivity = {
  revision: number
  people: { username: string; displayName: string; sceneId: string; cursor?: Cursor }[]
}
export type WritingTarget = Revision & { sceneId: string; lineId: string; tab: string }
export type WritingAction =
  | { kind: "join"; position: number }
  | {
      kind: "sync"
      room: number
      version: number
      edit?: { number: number; text: string }
      pointing?: boolean
      offset?: number
    }
  | { kind: "leave"; room: number }
export type SharedDraft = {
  room: number
  version: number
  revision: number
  accepted: number
  people: Record<string, string>
  cursors: Record<string, number>
  text?: string
  ranges?: [number, number, number, number][]
}
export type SceneResult = Receipt & { scene: Scene; position: number; speakers: Record<string, string> }
export type LineInput = Pick<Block, "text"> &
  Partial<Pick<Block, "id" | "kind" | "speaker" | "emphasis" | "cueExtension">>
export type CharacterInput = Pick<Character, "name"> & Partial<Omit<Character, "name">>
export type ChoiceInput = Pick<Choice, "target" | "label"> & Partial<Omit<Choice, "target" | "label" | "translations">>
export type SceneInput = Pick<Scene, "title"> &
  Partial<Pick<Scene, "id" | "heading" | "synopsis" | "notes" | "status">> & {
    blocks?: LineInput[]
    choices?: ChoiceInput[]
  }
export type ProjectInput = {
  title: string
  characters?: CharacterInput[]
  variables?: Variable[]
  scenes?: SceneInput[]
  startSceneId?: string
}
export type SceneEdit = Partial<Pick<Scene, "title" | "heading" | "synopsis" | "notes">> & {
  /** Modify only the specified existing lines, retaining their IDs and production data. */
  update?: (Pick<Block, "id"> & Partial<Pick<Block, "text" | "kind" | "speaker">>)[]
  /** Inserts go at the end by default. A null afterId puts them at the start. */
  insert?: LineInput[]
  afterId?: string | null
  remove?: string[]
  choiceLabels?: Pick<Choice, "id" | "label">[]
}
export type Placement = { anchorId: string; before?: boolean } & (
  { insert: { title: string; heading?: string; productionNumber?: string } } | { move: string }
)
export type ChoiceChange =
  | { kind: "add"; choice: Omit<ChoiceInput, "id">; index?: number }
  | { kind: "update"; id: string; choice: Partial<Omit<ChoiceInput, "id">>; index?: number }
  | { kind: "remove"; id: string }

export type LineFilter = {
  kind?: Kind
  speaker?: string
  listener?: string
  voice?: Voice
  bothWays?: boolean
  choicesOnly?: boolean
  locale?: string
  translation?: Status | "missing" | "unfinished"
  glossaryIssues?: boolean
  placeholderIssues?: boolean
  inconsistentFinals?: boolean
  translationLimits?: { maxDialogue?: number; maxChoice?: number; maxReadingSpeed?: number }
}
export type SceneQuery = {
  offset?: number
  status?: Status
  text?: boolean
  query?: string
  lineFilter?: LineFilter
  locate?: string
}
export type Excerpt = { before: string; match: string; after: string; left: boolean; right: boolean }
export type SceneRow = Pick<Scene, "id" | "title" | "heading" | "status" | "omitted"> & {
  position: number
  blocks: number
  choices: number
  number: string | null
  line?: {
    id: string
    index: number
    name?: string
    voice?: Voice
    choice?: boolean
    excerpt: Excerpt
    translation?: { status: Status; excerpt: Excerpt }
  }
}
export type ScenePage = Revision & {
  title: string
  offset: number
  pageSize: number
  total: number
  matches: number
  rows: SceneRow[]
  glossaryCheck?: { checked: number; terms: number; truncated: boolean }
  placeholderCheck?: { checked: number; truncated: boolean }
}
export type Translation = { lineId: string; source: string; text: string; status: Status }
export type Route = { start?: string; initial?: string[]; initialValues?: Record<string, number>; path?: string[] }
export type Frame = {
  sceneId: string
  flags: string[]
  available: string[]
  blocked: { id: string; condition: string }[]
  values: Record<string, number>
  trail: string[]
}
export type TestKey = { testId: string; version: number }
export type TurnCheck = {
  characterId: string
  arcId: string
  pointId: string
  step: number
  arrival: number
  after: number
}
export type StoryTest = TestKey & {
  name: string
  notes: string
  author: string
  revision: number
  sourceRevision?: number
  route: Required<Route>
  scenes: string[]
  status: "playing" | "blocked" | "ending"
  turn?: TurnCheck
  turns?: TurnCheck[]
}
export type TestRun = {
  results: {
    testId: string
    passed: boolean
    steps: number
    sceneId: string
    status: StoryTest["status"] | "invalid"
    first?: {
      at: number
      code: string
      key: string
      expected: string
      actual: string
      objectiveId?: string
      turn?: TurnCheck
    }
  }[]
  coverage: { scenes: string[]; taken: string[]; allowed: string[]; denied: string[] }
  continuity?: Record<string, unknown>
}
export type Speaker = Pick<Character, "id" | "name" | "color"> & { aliases: string }
export type CheckpointColor = "blue" | "mint" | "gold" | "rose" | "violet"
export type HistoryEntry = {
  revision: number
  title: string
  updatedAt: number
  operation: string
  checkpoint?: { name: string; note: string; color: CheckpointColor }
}
export type ReviewAnchor = {
  sceneId: string
  kind: "scene" | "block" | "choice"
  targetId: string
  position?: number
  start?: number
  end?: number
}
export type Note = {
  anchor: ReviewAnchor
  body: string
  priority?: "normal" | "high"
  assignee?: string
  author?: string
  requestId?: string
}
export type ReviewThread = {
  id: number
  version: number
  anchor: ReviewAnchor & {
    revision: number
    text: string
    speaker: string
    sceneTitle: string
    speakerId?: string
    blockKind?: Kind
    destination?: string
  }
  suggestion?: { text: string; status: "pending" | "declined" | "accepted"; revision?: number }
  priority: "normal" | "high"
  assignee: string
  resolved: boolean
  events: { action: string; author: string; authorId?: string | null; createdAt: number; body: string }[]
}
export type Wording = {
  text: string
  sensitive?: boolean
  words?: boolean
  regex?: boolean
  sceneIds?: string[]
  speakerId?: string
  kinds?: Kind[]
  areas?: string[]
  locale?: string
}
export type Selection = { all: boolean; ordinals: number[] }
export type SearchResult = {
  total: number
  areas: Record<string, number>
  hits: {
    id: string
    ordinal: number
    sceneId?: string
    start: number
    end: number
    kind: string
    area: string
    field: string
    title: string
    before: string
    after: string
    match: string
    editable: boolean
    blockKind?: Kind
    locale?: string
  }[]
  truncated: boolean
}

/** Zero-based scene positions. end is exclusive. */
export type SceneRange = { start: number; end: number }
export type ReadingScope = {
  range?: SceneRange
  /** Instead of a range, an ordered path. It can revisit the same scene. */
  visits?: { position: number; sceneId: string }[]
}
export type ExportOptions = ReadingScope & {
  includeTitle?: boolean
  contact?: boolean
  locale?: string
  lineIds?: string[]
  firstSceneNumber?: number
  screenplay?: { sections?: boolean; summaries?: boolean; branchNotes?: boolean }
}
export type TranslationUnit = { kind: "block" | "choice" | "objective" | "stage"; id: string }
export type XliffOptions = {
  context?: boolean
  includePrivate?: boolean
  range?: SceneRange
  units?: TranslationUnit[]
  objectivesOnly?: boolean
}
export type PrintOptions = ReadingScope & {
  paper?: "letter" | "a4"
  includeTitle?: boolean
  /** Include title-page contact details only when explicitly selected. */
  contact?: boolean
  showNumbers?: boolean
}
export type Layout = {
  width: number
  height: number
  pages: {
    number: number
    label?: string
    lines: {
      x: number
      y: number
      width?: number
      text: string
      kind: string
      bold?: boolean
      highlight?: boolean
      emphasis?: Emphasis[]
      scene?: number
      block?: number
    }[]
  }[]
}
export type RuntimeOptions = {
  startSceneId?: string
  reachableOnly?: boolean
  directions?: boolean
  audio?: boolean
  audioPolicy?: "recorded" | "complete" | "linked"
  locales?: string[]
  requireFinal?: boolean
  allowFallback?: boolean
}
export type RuntimeReport = {
  scenes: number
  lines: number
  dialogue: number
  choices: number
  characters: number
  audio: number
  bytes: number
  sha256: string
  excluded: number
  blocked: boolean
  truncated: boolean
  objectives?: number
  stages?: number
  voice?: { total: number; ready: number; pending: number; pickup: number; missing: number }
  issues: { code: string; sceneId: string; lineId?: string; locale?: string; objectiveId?: string; stageId?: string }[]
  coverage: { locale: string; total: number; translated: number; final: number; fallback: number; dubbed?: number }[]
}
export type RuntimeBuild = {
  report: RuntimeReport
  content?: string
  excerpts?: { id: string; sceneId: string; text: string; speaker: string }[]
}
export type MediaFile = Pick<Asset, "hash" | "bytes" | "mime">
export type MediaPage = { total: number; rows: Omit<Asset, "description">[] }
