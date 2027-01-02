import {
  uid,
  type Analysis,
  type Asset,
  type Character,
  type Format,
  type Project,
  type Scene,
  type Summary,
  type Timing,
  type Voice,
  type Variable,
  type Shot,
} from "../src/project.js"
import { choiceEdit, conflict, missing, person, place, projectDraft, screenplay } from "./author.js"
import { reviewPage, reviewScene } from "./review.js"
import {
  applyDrafts,
  preview,
  reviewedChanges,
  type TranslationFile,
  type TranslationPreview,
  type TranslationSelection,
} from "./translations.js"
export type { TranslationFile, TranslationPreview, TranslationSelection }
import { printRequest, readingCopy, screenplaySource } from "../src/pageProof.js"
import { writeBundle } from "../src/mediaBundle.js"
import { checkedRuntime, decodeBundle, offline, openPlayer } from "./delivery.js"
export {
  openPlayer,
  readPlaytest,
  type PlayerAction,
  type Player,
  type PlayerView,
  type PlaytestRoute,
  type PlaytestNote,
} from "./delivery.js"
import { patchDraft, type Patch } from "./patch.js"
import { connectTransport, invalid, PlotemaError, type Options, type Transport } from "./transport.js"
import type {
  Access,
  ProjectAccess,
  ProjectGrants,
  SceneKey,
  ReservationEdit,
  SceneReservation,
  SceneVisit,
  SceneActivity,
  WritingAction,
  WritingTarget,
  SharedDraft,
  ReadingScope,
  ExportOptions,
  XliffOptions,
  SceneRange,
  TranslationUnit,
  CharacterInput,
  CheckpointColor,
  ChoiceChange,
  Destination,
  EditorState,
  Frame,
  HistoryEntry,
  Note,
  Layout,
  MediaFile,
  MediaPage,
  PrintOptions,
  RuntimeBuild,
  RuntimeOptions,
  TestRun,
  Placement,
  ProjectInput,
  Receipt,
  ReviewThread,
  Revision,
  Route,
  SceneEdit,
  ScenePage,
  SceneQuery,
  SceneRef,
  SceneResult,
  SearchResult,
  Selection,
  Speaker,
  StoryTest,
  TestKey,
  Translation,
  Wording,
} from "./types.js"

export * from "../src/project.js"
export type * from "./types.js"
import type { NativeArguments } from "./schemas.js"
export type { NativeArguments }
export type { Account, Options, WorkspaceOptions, ServerOptions } from "./transport.js"
export { desktopWorkspace } from "./transport.js"
export { PlotemaError, projectDraft }

export * from "./commands.js"
export * from "./patch.js"
import { describe, type CommandName } from "./commands.js"
import type { ControlQuery, Controls, EditorFile, Interaction, NativeCommand } from "./types.js"

export function reference({ id, revision }: Revision): Revision {
  if (!id || !Number.isSafeInteger(revision) || revision < 1) invalid("Supply a project ID and its saved revision")
  return { id, revision }
}
function receipt({ id, revision, updatedAt }: Receipt): Receipt {
  return { id, revision, updatedAt }
}
function route(input: Route) {
  return { start: "", initial: [], initialValues: {}, path: [], ...input }
}
function checkedRange(total: number, { start, end }: SceneRange) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= end || end > total)
    invalid("Choose a nonempty scene range within the manuscript. End is exclusive.")
  return { start, end }
}
function readingScope(total: number, { range, visits }: ReadingScope) {
  if (visits) {
    if (range || !visits.length) invalid("Supply a nonempty path or one scene range")
    return { start: 0, end: visits.length, visits: visits.map(({ position, sceneId }) => ({ position, sceneId })) }
  }
  return { ...checkedRange(total, range ?? { start: 0, end: total }), visits: undefined }
}
function selection(project: Project, options: ReadingScope) {
  const { start, end, visits } = readingScope(project.scenes.length, options)
  const order = visits
    ? visits.map(({ position, sceneId }) => {
        const scene = project.scenes[position]
        if (!scene || scene.id !== sceneId) invalid("The selected visit does not match the saved scene")
        return scene
      })
    : project.scenes.slice(start, end)
  return { order, start, visits: !!visits }
}
type Replacement = {
  error?: string
  project?: Project
  changed: number
  fields: number
  scenes?: number
  pickups?: number
  approvals?: number
}

export async function connect(options: Options) {
  return Plotema.connect(options)
}

export class Plotema {
  readonly #transport: Transport
  readonly #write: boolean
  #closing?: Promise<void>

  private constructor(transport: Transport, write: boolean) {
    this.#transport = transport
    this.#write = write
  }
  static async connect(options: Options) {
    return new Plotema(await connectTransport(options), options.write === true)
  }
  get mode() {
    return this.#transport.mode
  }
  get user() {
    return this.#transport.user
  }
  get managed() {
    return !!this.#transport.managed
  }
  get writable() {
    return this.#write
  }

  /** Execute an allowlisted action through the same validation and permissions as the editor. */
  async call<T = unknown>(action: CommandName, payload: unknown = {}): Promise<T> {
    if (this.#closing) throw new PlotemaError("closed", "The client is closed")
    const info = describe(action)
    if (!info) invalid("Unknown Plotema command")
    if ((info.scope === "managed" && !this.managed) || (info.scope === "named" && !this.user))
      throw new PlotemaError("unavailable", "Connect to a named server workspace for this command")
    if (!this.#write && info.mode !== "read") throw new PlotemaError("read_only", "Write access is disabled")
    return (await this.#transport.send(action, payload)) as T
  }
  close() {
    return (this.#closing ??= this.#transport.close())
  }
  [Symbol.asyncDispose]() {
    return this.close()
  }

  list(archived = false) {
    return this.call<(Summary & { access?: Access })[]>("list", { archived })
  }
  /** Read a Full snapshot and the calling account's grant in one transaction. */
  openProject(id: string) {
    return this.call<{ project: Project; access: Access }>("openProject", { id })
  }
  projectAccess(id: string) {
    return this.call<ProjectAccess>("projectAccess", { id })
  }
  /** Replace the complete member list at a reviewed policy version. */
  updateProjectAccess(id: string, { version, owner, members }: ProjectGrants) {
    return this.call<ProjectAccess>("updateProjectAccess", { id, version, owner, members })
  }
  sceneReservation({ id, sceneId }: SceneKey, history = false) {
    return this.call<SceneReservation>("sceneReservation", { id, sceneId, history })
  }
  updateSceneReservation({ id, sceneId }: SceneKey, edit: ReservationEdit, history = false) {
    return this.call<SceneReservation>("updateSceneReservation", { id, sceneId, edit, history })
  }
  /** Omit update to inspect, or send a null scene with an increasing sequence to leave. */
  sceneActivity(id: string, update?: SceneVisit) {
    return this.call<SceneActivity>("sceneActivity", { id, update })
  }
  /** Edits here affect a shared draft. Save the agreed wording separately with editLine. */
  writeTogether<T extends WritingAction>({ id, revision, sceneId, lineId, tab }: WritingTarget, op: T) {
    return this.call<T extends { kind: "leave" } ? null : SharedDraft>("writeTogether", {
      id,
      revision,
      sceneId,
      lineId,
      tab,
      op,
    })
  }
  async summary(id: string) {
    return (await this.list()).find((p) => p.id === id) ?? missing("No accessible project with this ID")
  }
  private async paged(ref: Revision) {
    const { id, revision } = reference(ref)
    const head = await this.summary(id)
    if (head.revision !== revision) conflict()
    return !!head.paged
  }
  /** With a revision, read an immutable historical Full snapshot. */
  get(id: string, revision?: number) {
    return this.call<Project>("get", { id, revision })
  }
  private async full(ref: Revision) {
    const { id, revision } = reference(ref)
    const project = await this.get(id)
    if (project.revision !== revision) conflict()
    return project
  }
  validate(project: Project) {
    return this.call<null>("validate", { project })
  }
  save(project: Project) {
    return this.call<Project>("save", { project })
  }
  create(input: ProjectInput) {
    return this.save(projectDraft(input))
  }
  createPaged(input: ProjectInput) {
    return this.call<Summary>("createPagedScript", { project: projectDraft(input) })
  }
  async setArchived(ref: Revision, archived: boolean) {
    const result = await this.call<Summary>(archived ? "archive" : "unarchive", reference(ref))
    return { ...receipt(result), title: result.title, paged: !!result.paged }
  }
  /** Commit the edited Full draft exactly once. Throw from edit to abandon all changes. */
  async update(ref: Revision, edit: (draft: Project) => void | Promise<void>) {
    const base = reference(ref)
    const draft = await this.full(base)
    await edit(draft)
    if (draft.id !== base.id || draft.revision !== base.revision)
      invalid("Do not change the draft identity or base revision")
    return this.save(draft)
  }
  async patch(ref: Revision, changes: readonly Patch[], commit = false) {
    const draft = patchDraft(await this.full(ref), changes)
    if (commit) return this.save(draft)
    await this.validate(draft)
    return draft
  }
  copy(ref: Revision, title: string, paged = false) {
    return this.call<Summary>("copyScript", { ...reference(ref), title, paged })
  }
  private async reviewCopy(ref: Revision) {
    if (!this.managed && this.user?.role !== "reviewer") return
    const head = await this.summary(ref.id)
    if (!head.paged && (head.access === "reviewer" || this.user?.role === "reviewer")) return this.full(ref)
  }
  async page(ref: Revision, query: SceneQuery = {}) {
    const copy = await this.reviewCopy(ref)
    if (copy) return reviewPage(copy, query)
    return this.call<ScenePage>("scriptPage", {
      ...query,
      ...reference(ref),
      text: query.text ?? !!query.lineFilter,
    })
  }
  async *rows(ref: Revision, query: Omit<SceneQuery, "locate"> = {}) {
    const base = reference(ref)
    let offset = query.offset ?? 0
    do {
      const page = await this.page(base, { ...query, offset })
      yield* page.rows
      if (page.offset + page.pageSize >= page.matches) return
      offset = page.offset + page.pageSize
    } while (true)
  }
  private async locate(ref: SceneRef) {
    const base = reference(ref)
    const { sceneId } = ref
    let { position } = ref
    if (position === undefined) {
      const page = await this.page(base, { locate: sceneId })
      position = page.rows.find((row) => row.id === sceneId)?.position ?? missing("Unknown scene")
    }
    return { ...base, sceneId, position }
  }
  async scene(ref: SceneRef): Promise<SceneResult> {
    const copy = await this.reviewCopy(ref)
    if (copy) return reviewScene(copy, ref)
    const key = await this.locate(ref)
    const content = await this.call<Pick<SceneResult, "updatedAt" | "scene" | "speakers">>("scriptScene", key)
    return { ...key, ...content }
  }
  async editScene(ref: SceneRef, edit: SceneEdit) {
    const key = await this.locate(ref)
    const { scene } = await this.scene(key)
    const saved = await this.call<Omit<SceneResult, "position">>("saveScriptScene", {
      ...key,
      ...screenplay(scene, edit),
    })
    return { ...saved, position: key.position }
  }
  async editLine(ref: SceneRef, lineId: string, text: string) {
    return this.call<Receipt & { scene: Scene }>("saveParagraph", { ...(await this.locate(ref)), lineId, text })
  }
  async markRecording(ref: SceneRef, lineId: string, text: string, recording: Voice) {
    return this.call<Receipt & { scene: Scene }>("saveParagraph", {
      ...(await this.locate(ref)),
      lineId,
      text,
      recording,
    })
  }
  async translate(ref: SceneRef, locale: string, changes: Translation[]) {
    return this.call<Receipt & { scene: Scene }>("saveScriptTranslations", {
      ...(await this.locate(ref)),
      locale,
      changes,
    })
  }
  async timing(ref: SceneRef, changes: { lineId: string; timing: Timing | null }[]) {
    return this.call<Receipt>("saveScriptTiming", { ...(await this.locate(ref)), changes, receiptOnly: true })
  }
  async storyboard(ref: SceneRef, shots: Shot[]) {
    const key = await this.locate(ref)
    if (await this.paged(key))
      return this.call<Receipt>("saveScriptTiming", {
        ...key,
        changes: [],
        receiptOnly: true,
        storyboard: { shots, order: shots.map((s) => s.id) },
      })
    const { scene } = await this.scene(key)
    scene.shots = shots
    return this.saveScenes(key, [scene])
  }
  saveScenes(ref: Revision, scenes: Scene[]) {
    return this.call<Receipt>("saveScenes", { ...reference(ref), scenes })
  }
  async placeScene(ref: Revision, change: Placement) {
    const base = reference(ref)
    if (await this.paged(base)) {
      const op = "insert" in change ? { insert: { heading: "", ...change.insert } } : { move: change.move }
      return this.call<Receipt & { position: number; sceneId: string }>("placeScriptScene", {
        ...base,
        change: op,
        anchorId: change.anchorId,
        before: change.before ?? false,
      })
    }
    const project = await this.full(base)
    const target = place(project, change)
    return { ...receipt(await this.save(project)), ...target }
  }
  async choice(ref: SceneRef, change: ChoiceChange, newVariables: Variable[] = []) {
    const key = await this.locate(ref)
    const { scene } = await this.scene(key)
    const { patch, choiceId } = choiceEdit(scene, change)
    if (await this.paged(key)) {
      const result = await this.call<Receipt & { choiceId: string }>("saveScriptChoice", {
        ...key,
        change: patch,
        newVariables,
      })
      return { ...receipt(result), choiceId: result.choiceId }
    }
    if (newVariables.length) {
      const project = await this.full(key)
      project.variables = [...(project.variables ?? []), ...newVariables]
      project.scenes[key.position] = scene
      return { ...receipt(await this.save(project)), choiceId }
    }
    return { ...(await this.saveScenes(key, [scene])), choiceId }
  }
  cast(ref: Revision, query = "", offset = 0) {
    return this.call<{ revision: number; matches: number; rows: Speaker[]; offset: number }>("scriptCharacters", {
      ...reference(ref),
      view: { kind: "speakers", query, offset },
    })
  }
  async character(ref: Revision, characterId: string): Promise<Character> {
    const base = reference(ref)
    if (await this.paged(base)) {
      const result = await this.call<{ character: Character }>("scriptCharacters", {
        ...base,
        view: { kind: "profile", characterId },
      })
      return result.character ?? missing("Unknown character")
    }
    return (await this.full(base)).characters.find((c) => c.id === characterId) ?? missing("Unknown character")
  }
  async saveCharacter(ref: Revision, input: CharacterInput) {
    const base = reference(ref)
    const old = input.id ? await this.character(base, input.id) : undefined
    const character = person({ ...old, ...input }, 0)
    if (await this.paged(base)) {
      const { name, description, color, profile } = character
      return this.call<Receipt & { character: Character }>("saveScriptCharacter", {
        ...base,
        characterId: input.id,
        fields: { name, description, color, profile },
      })
    }
    const project = await this.update(base, (draft) => {
      if (input.id) draft.characters[draft.characters.findIndex((c) => c.id === input.id)] = character
      else draft.characters.push(character)
    })
    return { ...receipt(project), character }
  }

  async analyze(ref: Revision) {
    return this.call<Analysis>("analyze", { project: await this.full(ref) })
  }
  async play(ref: Revision, input: Route = {}): Promise<{ frame: Frame; scene: Scene }> {
    const base = reference(ref)
    if (await this.paged(base)) return this.call("scriptPlay", { ...base, route: route(input) })
    const project = await this.full(base)
    const frame = await this.call<Frame>("play", { ...input, project })
    return { frame, scene: project.scenes.find((s) => s.id === frame.sceneId) ?? missing("Unknown scene") }
  }
  tests(ref: Revision) {
    return this.call<StoryTest[]>("storyTestList", reference(ref))
  }
  saveTest(ref: Revision, name: string, path: Route, notes = "") {
    return this.call<StoryTest>("storyTestSave", { ...reference(ref), name, notes, route: route(path) })
  }
  runTests(ref: Revision, tests: TestKey[], continuity = false) {
    return this.call<TestRun>("storyTestRun", {
      ...reference(ref),
      tests: tests.map(({ testId, version }) => ({ testId, version })),
      continuity,
    })
  }
  async find(ref: Revision, query: Wording, offset = 0, limit = 40) {
    const base = reference(ref)
    const action = (await this.paged(base)) ? "scriptFind" : "projectSearch"
    const result = await this.call<SearchResult & { error?: string }>(action, { ...base, query, offset, limit })
    if (result.error) invalid("Search failed: " + result.error)
    return result
  }
  /** Omitting expected returns counts only. Supplying the reviewed count commits the same selection. */
  async replace(ref: Revision, query: Wording & { replacement: string }, selection: Selection, expected?: number) {
    const base = reference(ref)
    const paged = await this.paged(base)
    const input = structuredClone({ ...base, query, selection })
    const { project, error, ...counts } = await this.call<Replacement>(
      paged ? "previewScriptReplace" : "projectReplace",
      input,
    )
    if (error) invalid("Replacement failed: " + error)
    if (expected === undefined) return { ...base, ...counts, saved: false }
    if (!expected || expected !== counts.changed) conflict()
    const result = paged
      ? await this.call<Receipt>("applyScriptReplace", { ...input, requestId: uid() })
      : await this.save(project ?? invalid("Missing replacement draft"))
    return { ...receipt(result), ...counts, saved: true }
  }

  history(id: string) {
    return this.call<HistoryEntry[]>("history", { id })
  }
  checkpoint(ref: Revision, name: string, note = "", color: CheckpointColor = "blue") {
    return this.call<HistoryEntry>("checkpointCreate", { ...reference(ref), name, note, color })
  }
  async restore(ref: Revision, fromRevision: number) {
    const base = reference(ref)
    if (await this.paged(base))
      return this.call<Receipt>("restoreScriptRevision", { ...base, fromRevision, requestId: uid() })
    return receipt(await this.call<Project>("restore", { ...base, fromRevision }))
  }
  reviews(id: string, sceneId?: string) {
    return this.call<{ revision: number; version: number; threads: ReviewThread[] }>("reviewList", { id, sceneId })
  }
  async comment(
    ref: Revision,
    { anchor, body, priority = "normal", assignee = "", author = "Plotema SDK", requestId = uid() }: Note,
  ) {
    const { id, revision } = reference(ref)
    const { position } = await this.locate({ id, revision, sceneId: anchor.sceneId, position: anchor.position })
    return this.call<{ threadId: number }>("reviewCreate", {
      id,
      requestId,
      body,
      priority,
      assignee,
      author,
      anchor: { ...anchor, position, revision },
    })
  }
  reply(id: string, threadId: number, body: string, author = "Plotema SDK", requestId: string = uid()) {
    return this.call<{ threadId: number }>("reviewReply", { id, threadId, body, author, requestId })
  }
  resolve(
    id: string,
    threadId: number,
    version: number,
    resolved: boolean,
    author = "Plotema SDK",
    requestId: string = uid(),
  ) {
    return this.call<{ threadId: number }>("reviewUpdate", {
      id,
      threadId,
      version,
      action: resolved ? "resolve" : "reopen",
      author,
      requestId,
    })
  }
  importDraft(format: Exclude<Format, "csv">, text: string, title?: string) {
    return this.call<Project>("import", { format, text, title })
  }
  /** A portable Full project, including private fields and all linked media. */
  async bundle(ref: Revision) {
    try {
      return await writeBundle(await this.full(ref), (hash) => this.call("getAsset", { hash }))
    } catch (e) {
      if ((e as { code?: string })?.code === "bundleLimit") invalid("Bundle media exceeds 128 MiB")
      throw e
    }
  }
  previewBundle(data: string | Uint8Array) {
    return decodeBundle(data, (text) => this.importDraft("json", text))
  }
  async importBundle(data: string | Uint8Array, sha256: string) {
    const { draft } = await decodeBundle(data, (text) => this.importDraft("json", text), {
      sha256,
      upload: (content) => this.call("putAsset", content),
    })
    return this.save(draft)
  }
  async export(ref: Revision, format: Format, options: ExportOptions = {}) {
    const base = reference(ref)
    const { range, visits, includeTitle = true, contact = false, ...full } = options
    const reading = format === "fountain" || format === "fdx"
    if (await this.paged(base)) {
      if (!reading || !includeTitle || contact || Object.values(full).some((o) => o !== undefined))
        invalid("Paged reading copies support Fountain or FDX with an optional scene range or path")
      return this.call<string>("scriptReadingCopy", {
        ...base,
        format,
        ...readingScope((await this.page(base)).total, options),
      })
    }
    const project = await this.full(base)
    if (range || visits) {
      if (!reading || contact || Object.values(full).some((o) => o !== undefined))
        invalid("Use a scene range or path only for public Fountain or FDX reading copies")
      const selected = selection(project, options)
      const copy = readingCopy(project, selected.order, selected.visits)
      const firstSceneNumber = range && !project.scenes.some((s) => s.productionNumber) ? selected.start + 1 : undefined
      return this.call<string>("export", {
        format,
        firstSceneNumber,
        project: screenplaySource(copy, includeTitle, false),
      })
    }
    return this.call<string>("export", { ...full, format, project: screenplaySource(project, includeTitle, contact) })
  }
  private async print(ref: Revision, input: PrintOptions) {
    const { paper = "letter", includeTitle = true, contact = false, showNumbers = true } = input
    const options = { paper, includeTitle, contact, showNumbers }
    const base = reference(ref)
    if (await this.paged(base)) return { ...base, ...readingScope((await this.page(base)).total, input), options }
    const project = await this.full(base)
    const { order, start, visits } = selection(project, input)
    return printRequest(project, order, start, visits, options)
  }
  async layout(ref: Revision, options: PrintOptions = {}) {
    const request = await this.print(ref, options)
    return this.call<Layout>("project" in request ? "paginate" : "scriptProof", request)
  }
  /** Use page numbers from layout(). Contact details are excluded by default. */
  async pdf(ref: Revision, options: PrintOptions = {}, pages?: number[]): Promise<Uint8Array> {
    const request = await this.print(ref, options)
    const b64 = await this.call<string>("project" in request ? "screenplayPdf" : "scriptProofPdf", {
      ...request,
      pages,
    })
    return Buffer.from(b64, "base64")
  }
  async xliff(ref: Revision, source: string, locale: string, options: XliffOptions = {}) {
    const base = reference(ref)
    const input = { source, locale, context: options.context ?? true, includePrivate: options.includePrivate ?? false }
    const { range, objectivesOnly } = options
    let units = options.units?.map(({ id, kind }) => ({ id, kind }))
    if ([range, units, objectivesOnly].filter(Boolean).length > 1 || units?.length === 0)
      invalid("Select one scene range, objective text or a nonempty list of translation units")
    if (await this.paged(base)) {
      // The core XLIFF command alone uses one-based inclusive endpoints.
      if (range) checkedRange((await this.page(base)).total, range)
      const scope = range
        ? { range: [range.start + 1, range.end] }
        : units
          ? { selection: units }
          : objectivesOnly
            ? "objectives"
            : "project"
      return this.call<string>("scriptXliffExport", { ...base, ...input, scope })
    }
    const project = await this.full(base)
    if (range || objectivesOnly) {
      units = []
      const add = (kind: TranslationUnit["kind"], id: string, text: string) => {
        if (text.trim()) units!.push({ kind, id })
      }
      if (range) {
        for (const scene of selection(project, { range }).order) {
          for (const block of scene.blocks) add("block", block.id, block.text)
          for (const choice of scene.choices) add("choice", choice.id, choice.label)
        }
      } else {
        for (const goal of project.objectives ?? []) {
          add("objective", goal.id, goal.title)
          for (const stage of goal.stages) add("stage", stage.id, stage.text)
        }
      }
    }
    return this.call<string>("xliffExport", { project, units, ...input })
  }
  private async translationReview(base: Revision, file: TranslationFile) {
    if (!["csv", "xliff"].includes(file.format) || (file.format === "xliff" && !file.locale))
      invalid("Supply a translation CSV or XLIFF with its target locale")
    const project = (await this.paged(base)) ? undefined : await this.full(base)
    const xliff = file.format === "xliff"
    const action = project
      ? xliff
        ? "xliffPreview"
        : "translations"
      : xliff
        ? "scriptXliffPreview"
        : "scriptTranslationCsvPreview"
    const reviewed = await this.call<Omit<TranslationPreview, "sha256">>(action, {
      ...(project ? { project } : base),
      text: file.text,
      ...(xliff && { locale: file.locale }),
    })
    return { project, result: preview(file, reviewed) }
  }
  async previewTranslations(ref: Revision, file: TranslationFile) {
    return (await this.translationReview(reference(ref), { ...file })).result
  }
  async applyTranslations(ref: Revision, file: TranslationFile, selection: TranslationSelection) {
    const base = reference(ref)
    const source = { ...file }
    const choice = structuredClone(selection)
    const { project, result } = await this.translationReview(base, source)
    const { selected, overrides, changes } = reviewedChanges(result, choice)
    if (project) {
      applyDrafts(project, result.locale, changes)
      return receipt(await this.save(project))
    }
    return receipt(
      await this.call<Receipt>(source.format === "xliff" ? "applyScriptXliff" : "applyScriptTranslationCsv", {
        ...base,
        locale: result.locale,
        text: source.text,
        selected,
        overrides,
        requestId: choice.requestId ?? uid(),
      }),
    )
  }

  /** Preview a game build. Set emit to request the runtime JSON when the report permits delivery. */
  runtime(ref: Revision, options: RuntimeOptions = {}, emit = false) {
    return this.call<RuntimeBuild>("scriptRuntimeBuild", {
      ...reference(ref),
      emit,
      options: {
        startSceneId: "",
        reachableOnly: true,
        directions: false,
        audio: false,
        locales: [],
        requireFinal: true,
        allowFallback: false,
        ...options,
      },
    })
  }
  /** Export a standalone HTML playtest with Plotema's offline WebAssembly player. */
  async reader(ref: Revision, sha256: string, options: RuntimeOptions = {}, language = "en") {
    return offline(await this.runtime(ref, options, true), sha256, language)
  }
  async player(ref: Revision, sha256: string, options: RuntimeOptions = {}) {
    const story = checkedRuntime(await this.runtime(ref, options, true), sha256)
    return openPlayer(story, sha256)
  }
  async media(ref: Revision, offset = 0): Promise<MediaPage> {
    const base = reference(ref)
    if (await this.paged(base)) return this.call("scriptMediaPage", { ...base, offset })
    const assets = (await this.full(base)).assets ?? []
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > assets.length) invalid("Invalid media page")
    return {
      total: assets.length,
      rows: assets
        .slice(offset, offset + 256)
        .map(({ id, name, mime, bytes, hash }) => ({ id, name, mime, bytes, hash })),
    }
  }
  async download(hash: string): Promise<{ mime: string; data: Uint8Array }> {
    const file = await this.call<{ mime: string; base64: string }>("getAsset", { hash })
    return { mime: file.mime, data: Buffer.from(file.base64, "base64") }
  }
  upload(mime: string, data: Uint8Array) {
    return this.call<MediaFile>("putAsset", { mime, base64: Buffer.from(data).toString("base64") })
  }
  /** Link already uploaded files to this revision in a single save. */
  async addAssets(ref: Revision, assets: Asset[]) {
    const base = reference(ref)
    if (!assets.length) invalid("Supply at least one asset")
    if (await this.paged(base))
      return receipt(
        await this.call<Receipt>("addScriptAssets", {
          ...base,
          assets,
          requestId: uid(),
        }),
      )
    return receipt(
      await this.update(base, (draft) => {
        draft.assets = [...(draft.assets ?? []), ...assets]
      }),
    )
  }
  /** Publish only after iteration completes. Access and revision are checked on each part. */
  async *jsonLines(ref: Revision, includeMedia = false) {
    const base = reference(ref)
    let offset = 0
    for (;;) {
      const part = await this.call<Revision & { text: string; next: number; count: number; offset: number }>(
        "scriptTransfer",
        { ...base, offset, includeMedia },
      )
      if (
        part.id !== base.id ||
        part.revision !== base.revision ||
        part.offset !== offset ||
        !Number.isSafeInteger(part.next) ||
        part.next <= offset ||
        part.next > part.count
      )
        invalid("Inconsistent script transfer")
      yield part.text
      if (part.next === part.count) return
      offset = part.next
    }
  }

  /** Stage and validate a JSONL copy. No workspace change until finishImport(token, "apply"). */
  async stageImport(source: AsyncIterable<Uint8Array | string> | Iterable<Uint8Array | string>, size: number) {
    if (this.#closing) throw new PlotemaError("closed", "The client is closed")
    if (!this.writable) throw new PlotemaError("read_only", "Write access is disabled")
    if (!Number.isSafeInteger(size) || size <= 0 || size > 1024 ** 3 + 65536) invalid("Invalid transfer size")
    const token = uid()
    let offset = 0
    try {
      for await (const chunk of source) {
        const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk
        for (let i = 0; i < bytes.length; i += 4 * 1024 * 1024) {
          const data = bytes.subarray(i, i + 4 * 1024 * 1024)
          const part = (await this.#transport.upload({ action: "chunk", size, offset, token, data })) as {
            offset: number
          }
          offset += data.length
          if (part.offset !== offset) invalid("Unexpected upload offset")
        }
      }
      if (offset !== size) invalid("Incomplete upload")
      const preview = (await this.#transport.upload({ action: "preview", token })) as {
        id: string
        title: string
        scenes: number
        lines: number
        choices: number
        assets: number
      }
      return { ...preview, token }
    } catch (e) {
      await this.finishImport(token, "cancel").catch(() => {})
      throw e
    }
  }
  async finishImport(token: string, action: "cancel" | "apply" | "receipt") {
    if (this.#closing) throw new PlotemaError("closed", "The client is closed")
    if (!this.writable) throw new PlotemaError("read_only", "Write access is disabled")
    return (await this.#transport.upload({ token, action })) as { id: string | null } | null
  }

  async #editor<T>(action: string, payload: unknown = {}): Promise<T> {
    if (this.#closing) throw new PlotemaError("closed", "The client is closed")
    if (this.mode !== "desktop") throw new PlotemaError("unavailable", "Launch a desktop session for this command")
    if (!this.writable && !["editorState", "editorControls"].includes(action))
      throw new PlotemaError("read_only", "Write access is disabled")
    return (await this.#transport.send(action, payload)) as T
  }
  editorState() {
    return this.#editor<EditorState>("editorState")
  }
  controls(query: ControlQuery = {}) {
    return this.#editor<Controls>("editorControls", query)
  }
  act(interaction: Interaction) {
    return this.#editor<{ dispatched: true }>("editorAct", interaction)
  }
  /** Supply bytes to a file input in the active dialog. No local paths cross the pipe. */
  async chooseFiles(ref: string, files: EditorFile[]) {
    if (
      !files.length ||
      files.some((f) => !f.name || /[\\/\u0000]/.test(f.name)) ||
      files.reduce((total, f) => total + f.data.byteLength, 0) > 32 * 1024 * 1024
    )
      invalid("Supply plain filenames and up to 32 MiB of data")
    return this.#editor<{ dispatched: true }>("editorAct", {
      kind: "files",
      ref,
      files: files.map(({ name, mime, data }) => ({ name, mime, base64: Buffer.from(data).toString("base64") })),
    })
  }
  async native<T = unknown, C extends NativeCommand = NativeCommand>(command: C, args: NativeArguments[C]) {
    const result = await this.#editor<{ value: T; failure?: { code: string; message?: string } }>("editorNative", {
      command,
      args,
    })
    if (result.failure)
      throw new PlotemaError(result.failure.code, result.failure.message ?? "Desktop operation failed")
    return result.value
  }
  show(destination: Destination) {
    return this.#editor<EditorState>("editorShow", destination)
  }
  requestClose() {
    return this.#editor<null>("editorClose")
  }
}
