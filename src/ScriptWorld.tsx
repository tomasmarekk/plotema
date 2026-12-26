import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner, TextArea } from "@heroui/react"
import { ArrowLeft, Brain, CalendarRange, Globe2, MapPin, Redo2, Save, Tags, Target as ObjectiveIcon, Undo2, Variable, Waypoints, X } from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Objective, type Project, type ResponseEvent, type Scene } from "./model"
import type { Target } from "./navigation"
import { recordTitle, referenceNames, type Details, type SavedReference } from "./referenceModel"
import { ReferenceDetails } from "./ReferenceDetails"
import type { SavedLineVisit } from "./LineReading"
import type { UnsentEdits } from "./sceneDraft"
import type { SavedRevision } from "./ScriptRewrite"
import { Icon, Popup } from "./ui"
import { World } from "./World"
import { CastLinkAction, type CastLink } from "./ScriptCastLinks"
import { ScriptCopyNotice, restoreCopy, type CopyUndo } from "./ScriptCopyNotice"
import type { Receipt } from "./worldCopyModel"
import { WorldContext, eventLink, type EventLink, type WorldReferences } from "./WorldLinks"
import type { ObjectiveFocus } from "./objectiveModel"
import { delta, readWorld, savedObjectives, variablePatch, worldPatch, type WorldPage } from "./scriptAtlasModel"
import { savedContinuity, continuityPatch } from "./scriptContinuityModel"
import { chronologyPatch, savedChronology } from "./scriptChronologyModel"
import { breakdownPatch, savedBreakdown } from "./scriptBreakdownModel"

import { readResponses } from "./scriptResponseLines"
import { extendResponseIndex, type Index } from "./responseDeskModel"

const ResponseDesk = lazy(() => import("./ResponseDesk"))
const BreakdownDesk = lazy(() => import("./BreakdownDesk"))
const Objectives = lazy(() => import("./ObjectiveDesk").then((m) => ({ default: m.ObjectiveDesk })))
const Variables = lazy(() => import("./Variables").then((m) => ({ default: m.Variables })))
const Chronology = lazy(() => import("./Chronology").then((m) => ({ default: m.Chronology })))
const ScriptLibrary = lazy(() => import("./ScriptLibrary"))

const Locations = lazy(() => import("./Locations").then((m) => ({ default: m.Locations })))

const KnowledgeDesk = lazy(() => import("./KnowledgeDesk"))
const WorldContinuity = lazy(() => import("./WorldContinuity"))
const KnowledgeLedger = lazy(() => import("./KnowledgeLedger"))
const WorldAtLine = lazy(() => import("./WorldAtLine"))
const ScriptPlayback = lazy(() => import("./ScriptPlayback"))

export type WorldView = {
  initial: "world" | "locations" | "knowledge" | "wctTitle" | "chronology" | "variables" | "objectives" | "breakdown" | "rsTitle"
  responseLines?: string[]
  tag?: import("./model").TagAnchor
  objective?: ObjectiveFocus
  castLink?: CastLink
  link?: EventLink
  targetId?: string
  floorId?: string
  blockId?: string
  inspectLine?: boolean
}
type View = WorldView & { sceneId: string }
type Passage = { start: number; end: number }
type Departure = { reading?: SavedLineVisit; scene?: string; block?: string; passage?: Passage; choice?: string; editChoice?: boolean; view?: View }
type Props = View & {
  fromAssets?: boolean
  fromCast?: boolean
  fromReference?: boolean
  fromWriter?: boolean
  source?: Scene
  savedVisit?: SavedLineVisit
  id: string
  title: string
  revision: number
  username?: string
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision) => void
  close: (
    reload: boolean, scene?: string, block?: string, choice?: string, editChoice?: boolean,
    passage?: Passage & { revision: number }, reading?: SavedLineVisit,
  ) => void
  denied: () => void
}
export type WorldEdit = ReturnType<typeof worldPatch> & {
  continuity?: ReturnType<typeof continuityPatch>
  chronology?: ReturnType<typeof chronologyPatch>
  variables?: ReturnType<typeof variablePatch>
  responses?: ReturnType<typeof delta<ResponseEvent>> & { variables: ReturnType<typeof variablePatch> }
  objectives?: ReturnType<typeof delta<Objective>>
  breakdown?: ReturnType<typeof breakdownPatch>
}

function changes(base: Project, next: Project, view: WorldView["initial"]): WorldEdit {
  if (view === "rsTitle" || view === "variables" || view === "objectives" || view === "breakdown") {
    const edit: WorldEdit = {
      entries: [], templates: [], removeEntries: [], removeTemplates: [], assets: [], atlas: undefined,
    }
    if (view === "breakdown") edit.breakdown = breakdownPatch(base, next)
    else if (view === "objectives") edit.objectives = delta(base.objectives, next.objectives)
    else if (view === "rsTitle") {
      edit.responses = { ...delta(base.responses, next.responses), variables: variablePatch(base, next) }
    } else edit.variables = variablePatch(base, next)
    return edit
  }
  const edit: WorldEdit = worldPatch(base, next, view === "locations")
  if (view === "chronology") edit.chronology = chronologyPatch(base, next)
  if (view === "knowledge" || view === "wctTitle") edit.continuity = continuityPatch(base, next)
  return edit
}

function Related({
  id,
  revision,
  target,
  close,
  open,
  link,
  filter,
}: {
  id: string
  revision: number
  target: Target
  link?: EventLink
  filter: (link: EventLink) => void
  close: () => void
  open: (target: Target) => void
}) {
  const t = useT()
  const [data, receive] = useState<SavedReference>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    const task = new AbortController()
    call<SavedReference>("referenceRead", { id, revision, ...target }, task.signal).then(
      (value) => {
        if (!task.signal.aborted) receive(value)
      },
      (error) => {
        if (!task.signal.aborted) fail(error)
      },
    )
    return () => task.abort()
  }, [id, revision, target])
  return (
    <Popup
      title={data?.record ? recordTitle(data.record) : t(referenceNames[target.kind])}
      close={close}
      wide
    >
      {error ? (
        <p role="alert">{failure(t, error)}</p>
      ) : !data ? (
        <Spinner aria-label={t("loading")} />
      ) : data.record ? (
        <>
          {link && (
            <Button size="sm" variant="secondary" onPress={() => filter(link)}>
              <CalendarRange size={15} />
              {t("chronology")} · {link.count}
            </Button>
          )}
          <ReferenceDetails
            details={{ kind: target.kind, record: data.record } as Details}
            context={data.context}
            readOnly
            open={open}
          />
        </>
      ) : (
        <p>{t("noResults")}</p>
      )}
    </Popup>
  )
}

export default function ScriptWorld(props: Props) {
  const [view, switchTo] = useState<View & { revision: number }>({
    initial: props.initial,
    tag: props.tag,
    objective: props.objective,
    castLink: props.castLink,
    link: props.link,
    targetId: props.targetId,
    floorId: props.floorId,
    blockId: props.blockId,
    inspectLine: props.inspectLine,
    sceneId: props.sceneId,
    revision: props.revision,
  })
  return (
    <Editor
      key={view.initial}
      {...props}
      {...view}
      tag={view.tag}
      objective={view.objective}
      castLink={view.castLink}
      targetId={view.targetId}
      floorId={view.floorId}
      blockId={view.blockId}
      inspectLine={view.inspectLine}
      switchTo={(next, revision) => switchTo({ ...next, revision })}
      close={(changed, ...target) => props.close(changed || view.revision !== props.revision, ...target)}
    />
  )
}

function Editor({
  id, title, revision, username, saved, denied, close, unsentEdits,
  initial, tag, responseLines, objective, link, fromCast, castLink, targetId, floorId, fromAssets, fromReference, fromWriter, sceneId, switchTo, blockId, inspectLine, source, savedVisit,
}: Props & { switchTo: (view: View, revision: number) => void }) {
  const [connection, connect] = useState(castLink)
  const atlas = initial === "locations"
  const knowledge = initial === "knowledge"
  const continuity = knowledge || initial === "wctTitle"
  const timeline = initial === "chronology"
  const variables = initial === "variables"
  const objectives = initial === "objectives"
  const production = initial === "breakdown"
  const responses = initial === "rsTitle"
  const [lines, setLines] = useState<Index>()
  const toWorld = atlas || variables || objectives || production
  const [goal, selectGoal] = useState<ObjectiveFocus>(objective ?? {})
  const [running, setRunning] = useState(false)
  const Glyph = production ? Tags : objectives ? ObjectiveIcon : variables ? Variable : timeline ? CalendarRange : atlas ? MapPin : knowledge ? Brain : continuity ? Waypoints : Globe2
  const [ledger, showLedger] = useState(!!inspectLine)
  const [route, replay] = useState<{ path: string[]; blockId?: string; stageId?: string }>()
  function witness(path: string[], _name: string, blockId?: string) {
    replay({ path, blockId })
  }
  const [seed, focus] = useState<{
    key: number; fact?: string; entryId?: string; trackId?: string; blockId?: string
  }>({ key: 0, entryId: knowledge ? undefined : targetId, fact: knowledge ? targetId : undefined, blockId })
  const [selected, choose] = useState(sceneId)
  const [place, showPlace] = useState(targetId ?? "")
  const t = useT()
  const [base, setBase] = useState<Project>()
  const [draft, setDraft] = useState<Project>()
  const breakdownContent = useMemo(() => Symbol(), [draft?.scenes, draft?.elements, draft?.breakdown])
  const [dependencies, index] = useState({
    locales: [] as string[],
    protected: new Set<string>(),
    references: new Map<string, WorldReferences>(),
    locationEvents: new Map<string, EventLink>(),
  })
  const [before, undoStack] = useState<Project[]>([])
  const [after, redoStack] = useState<Project[]>([])
  const [working, wait] = useState(false)
  const busy = working || running
  const [error, fail] = useState<unknown>()
  const [leaving, confirm] = useState<Departure>()
  const [related, inspect] = useState<Target>()
  const [jump, select] = useState<{ id: string; key: number; link?: EventLink }>({
    id: targetId ?? "", key: 0, link,
  })
  const [recovery, copy] = useState(false)
  const [library, showLibrary] = useState(false)
  const [transfer, remember] = useState<CopyUndo<Project>>()
  const [attempt, retry] = useState(0)
  const [progress, update] = useState("")
  const last = useRef<string | undefined>(undefined)
  const request = useRef<{ draft: Project; requestId: string } | undefined>(undefined)
  const saving = useRef(false)
  const dirty = draft !== base
  const stale = (error as Failure)?.code === "conflict"
  const changed = stale || (!!base && base.revision !== revision)
  const paged = useMemo(() => ({
    ...dependencies,
    dirty,
    scanFailed: (error: unknown) => {
      const code = (error as Failure)?.code
      if (code === "forbidden") denied()
      else if (code === "conflict") fail(error)
    },
  }), [dependencies, dirty, denied])
  async function load(version: number, signal?: AbortSignal) {
    if (initial === "rsTitle") {
      const current = await readResponses(id, version, signal, responseLines)
      signal?.throwIfAborted()
      setLines(current.index)
      setBase(current.project)
      setDraft(current.project)
      return current.project
    }
    const { project: snapshot, dependencies } = await readWorld(
      id, title, version, initial === "knowledge" || initial === "wctTitle" ? "continuity" : initial,
      (offset) => {
        signal?.throwIfAborted()
        return call<WorldPage>("scriptWorld", {
          id, revision: version, offset, ...(atlas && { atlas }), ...(continuity && { continuity, anchor: blockId }),
          ...(production && { breakdown: true }), ...(timeline && { chronology: true }), ...(variables && { variables: true }), ...(objectives && { objectives: true }),
        }, signal)
      },
      (text) => { if (!signal?.aborted) update(text) },
    )
    signal?.throwIfAborted()
    // Header edits do not change the reader's paragraph text. Keep that
    // scene available for the at-line inspectors, including unmarked lines.
    const project = production ? savedBreakdown(snapshot)
      : timeline ? savedChronology(snapshot) : continuity ? savedContinuity({
      ...snapshot,
      scenes: source ? snapshot.scenes.map((s) => s.id === source.id ? source : s) : snapshot.scenes,
    }) : snapshot
    if (objective?.stageId && !objective.id) {
      const parent = project.objectives?.find((o) => o.stages.some((s) => s.id === objective.stageId))
      selectGoal({ ...objective, id: parent?.id })
    }
    index(dependencies)
    setBase(project)
    setDraft(project)
    if (atlas && !targetId && version === revision) {
      showPlace(project.scenes.find((s) => s.id === sceneId)?.locationId ?? "")
    }
    return project
  }
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    void load(revision, signal).catch((error) => {
      if (signal.aborted) return
      if ((error as Failure)?.code === "forbidden") denied()
      else fail(error)
    })
    return () => task.abort()
  }, [id, revision, title, initial, attempt])

  function exportDraft() {
    return JSON.stringify({ id, revision: base!.revision, ...changes(base!, draft!, initial) }, null, 2)
  }
  useLayoutEffect(() => {
    if (!dirty) return
    if (unsentEdits) unsentEdits.current = exportDraft
    function prevent(e: Event) {
      e.preventDefault()
      if (e.type === "plotema:before-close" && !saving.current) confirm({})
    }
    window.addEventListener("plotema:before-close", prevent)
    window.addEventListener("beforeunload", prevent)
    return () => {
      if (unsentEdits) unsentEdits.current = undefined
      window.removeEventListener("plotema:before-close", prevent)
      window.removeEventListener("beforeunload", prevent)
    }
  }, [dirty, draft, base, unsentEdits])
  function change(next: Project, key?: string) {
    if (!draft || saving.current || draft === next) return
    if (!key || key !== last.current) undoStack([...before.slice(-39), draft])
    last.current = key
    redoStack([])
    setDraft(next)
  }
  function travel(redo: boolean) {
    const list = redo ? after : before
    if (saving.current || !list.length || !draft) return
    last.current = undefined
    if (redo) {
      undoStack([...before, draft])
      redoStack(after.slice(0, -1))
    } else {
      redoStack([...after, draft])
      undoStack(before.slice(0, -1))
    }
    const previous = list.at(-1)!
    // A response save only changes two metadata collections. Undo returns
    // their previous values on top of the latest acknowledged revision.
    if (responses && base) {
      const { responses, variables } = previous
      setDraft(responses === base.responses && variables === base.variables ? base : { ...base, responses, variables })
    } else setDraft(previous)
  }
  async function save(propagate = false) {
    if (!dirty || !base || !draft || stale || saving.current) return
    saving.current = true
    wait(true)
    fail(undefined)
    try {
      if (request.current?.draft !== draft) request.current = { draft, requestId: uid() }
      const edit = changes(base, draft, initial)
      const receipt = await commitScriptRevision<SavedRevision>("saveScriptWorld", {
        id,
        revision: base.revision,
        requestId: request.current.requestId,
        ...edit,
      })
      const next = {
        ...draft,
        revision: receipt.revision,
        updatedAt: receipt.updatedAt,
        assets: [...(base.assets ?? []), ...edit.assets],
      }
      const persisted = production ? savedBreakdown(next)
        : objectives ? savedObjectives(base, next)
        : timeline ? savedChronology(next) : continuity ? savedContinuity(next) : next
      setDraft(persisted)
      setBase(persisted)
      last.current = undefined
      if (!responses) {
        undoStack([])
        redoStack([])
      }
      request.current = undefined
      if (receipt.revision !== base.revision) {
        remember(undefined)
        saved(receipt)
      }
      return persisted
    } catch (e) {
      if ((e as Failure)?.code === "forbidden") return denied()
      fail(e)
      if (propagate) throw e
    } finally {
      saving.current = false
      wait(false)
    }
  }
  async function flush(reload = false): Promise<Project> {
    if (!base || !draft || stale || saving.current) throw { code: "conflict" }
    if (dirty) {
      const result = await save(responses)
      if (!result) throw { code: "storage" }
      return result
    }
    if (!reload) return base
    saving.current = true
    wait(true)
    try {
      const latest = await call<{ revision: number }>("scriptPage", { id })
      if (latest.revision === base.revision) return base
      const project = await load(latest.revision)
      remember(undefined)
      last.current = undefined
      undoStack([])
      redoStack([])
      return project
    } catch (e) {
      paged.scanFailed(e)
      throw e
    } finally {
      saving.current = false
      wait(false)
    }
  }
  async function runObjective(task: () => Promise<void>) {
    if (busy) return
    setRunning(true)
    if (!stale) fail(undefined)
    try {
      await task()
    } catch (error) {
      if ((error as Failure)?.code === "forbidden") return denied()
      // Keep the original save error if the requested rehearsal could not start.
      fail((prior: unknown) => prior ?? error)
    } finally {
      setRunning(false)
    }
  }
  async function importLibrary() {
    if (busy || saving.current || stale) return
    if (!dirty || await save()) showLibrary(true)
  }
  function displayTransfer(next: Project, focus = "") {
    setDraft(next)
    setBase(next)
    undoStack([])
    redoStack([])
    last.current = undefined
    fail(undefined)
    select((old) => ({ id: focus, key: old.key + 1 }))
    saved({ id, revision: next.revision, updatedAt: next.updatedAt })
  }
  function copied({ project, entryIds, locationIds }: Receipt) {
    showLibrary(false)
    remember({ previous: base!, requestId: uid() })
    // A transfer receipt contains the new library but no scene bodies.
    // Keep the existing map projection and cast across a library import.
    if (atlas) {
      displayTransfer({ ...project, scenes: base!.scenes, characters: base!.characters })
      if (locationIds.length) showPlace(locationIds[0])
      return
    }
    displayTransfer(project, entryIds[0])
    if (!entryIds.length && locationIds.length) {
      inspect({ kind: "location", targetId: locationIds[0] })
    }
  }
  async function undoCopy() {
    if (!transfer || dirty || stale || !base || saving.current) return
    saving.current = true
    wait(true)
    try {
      displayTransfer(await restoreCopy(transfer, base.revision))
      remember(undefined)
    } catch (error) {
      if ((error as Failure)?.code === "forbidden") return denied()
      fail(error)
    } finally {
      wait(false)
      saving.current = false
    }
  }
  function depart(to: Departure, version = base?.revision ?? revision) {
    if (to.view) switchTo(to.view, version)
    else close(changed || version !== revision, to.scene, to.block, to.choice, to.editChoice,
      to.passage && { ...to.passage, revision: version }, to.reading)
  }
  function leave(to: Departure = {}) {
    if (saving.current) return
    if (dirty) confirm(to)
    else depart(to)
  }
  function visit(target: Target, block?: string, choice?: string) {
    inspect(undefined)
    const { kind, targetId } = target
    if (kind === "entry" && initial === "world") select({ id: targetId, key: jump.key + 1 })
    else if (kind === "element" && production) select({ id: targetId, key: jump.key + 1 })
    else if (kind === "element") leave({ view: { initial: "breakdown", targetId, sceneId: selected } })
    else if (kind === "objective" || kind === "stage") {
      const next = kind === "stage" ? { stageId: targetId } : { id: targetId }
      if (objectives) {
        const owner = draft?.objectives?.find((o) => o.stages.some((s) => s.id === next.stageId))
        selectGoal({ ...next, id: next.id ?? owner?.id })
      } else leave({ view: { initial: "objectives", objective: next, sceneId: selected } })
    } else if (kind === "variable") leave({ view: { initial: "variables", targetId, sceneId: selected } })
    else if (kind === "event" && timeline) select({ id: targetId, key: jump.key + 1 })
    else if (kind === "event") leave({ view: { initial: "chronology", targetId, sceneId: selected } })
    else if (kind === "location" && atlas) showPlace(targetId)
    else if (kind === "entry" || kind === "location") {
      leave({ view: { initial: kind === "entry" ? "world" : "locations", targetId, sceneId: selected } })
    } else if (kind === "scene") leave({ scene: targetId, block, choice })
    else inspect(target)
  }
  function go(scene: string, block?: string) {
    showLedger(false)
    replay(undefined)
    leave({ scene, block })
  }
  const atLine = continuity && source ? draft?.scenes.find((s) => s.id === source.id) : undefined
  const reading = draft && atLine ? {
    id, revision: draft.revision, initial: savedVisit,
    open: (scene: string, block: string, reading?: SavedLineVisit) => {
      showLedger(false)
      leave({ scene, block, reading })
    },
  } : undefined
  const notice = (
    <>
      {!!error && (
        <div className="row wrap" role="alert">
          {stale ? t("gpStale") : failure(t, error)}
          {dirty && (
            <Button variant="secondary" size="sm" onPress={() => copy(true)}>
              {t("pgCopyChanges")}
            </Button>
          )}
          {stale ? (
            <Button size="sm" variant="secondary" onPress={() => leave()}>
              {t("latest")}
            </Button>
          ) : (
            !base && (
              <Button
                size="sm"
                variant="secondary"
                onPress={() => {
                  fail(undefined)
                  retry(attempt + 1)
                }}
              >
                {t("retry")}
              </Button>
            )
          )}
        </div>
      )}
    </>
  )
  const prompts = (
    <>
      {leaving && (
        <Popup
          title={t("unsaved")}
          danger
          close={() => confirm(undefined)}
          button={t("takeReset")}
          leading={!stale && (
            <Button
              type="button"
              onPress={async () => {
                confirm(undefined)
                const result = await save()
                if (result) depart(leaving, result.revision)
              }}
            >
              <Save />
              {t("save")}
            </Button>
          )}
          submit={() => depart(leaving)}
        >
          <p>{title}</p>
        </Popup>
      )}
      {recovery && (
        <Popup title={t("pgCopyChanges")} close={() => copy(false)} wide>
          <TextArea
            rows={12}
            readOnly
            aria-label={t("changes")}
            value={exportDraft()}
            onFocus={(e) => e.target.select()}
          />
        </Popup>
      )}
    </>
  )
  if (responses) {
    if (!draft || !lines) {
      return (
        <Popup title={t("rsTitle")} close={() => leave()}>
          {notice}
          {!error && <Spinner aria-label={t("loading")} />}
        </Popup>
      )
    }
    return (
      <Suspense fallback={<Spinner aria-label={t("loading")} />}>
        <ResponseDesk
          project={draft}
          source={{
            index: lines,
            failed: paged.scanFailed,
            remember: (rows) => {
              if (rows.length) setLines((prior) => extendResponseIndex(rows, prior))
            },
          }}
          initial={{ lineIds: responseLines }}
          change={change}
          undo={travel}
          canUndo={!busy && !!before.length}
          canRedo={!busy && !!after.length}
          flush={flush}
          busy={busy}
          save={() => void save()}
          close={() => leave()}
          open={go}
          controls={
            <>
              {notice}
              <Button size="sm" isDisabled={busy || !dirty || stale} onPress={() => void save()}>
                {busy ? <Spinner size="sm" /> : <Save />}
                {t("save")}
              </Button>
            </>
          }
        />
        {prompts}
      </Suspense>
    )
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!leaving || !!related || recovery || library || !!route || (ledger && !!atLine)}
      onOpenChange={(open) => {
        if (!open) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-world" aria-label={t(initial)}>
          <div
            className="script-world-body"
            onKeyDown={(e) => {
              if (
                !(e.ctrlKey || e.metaKey) ||
                e.nativeEvent.isComposing ||
                e.defaultPrevented ||
                (e.target as HTMLElement).closest('[role="dialog"]') !== e.currentTarget.parentElement
              )
                return
              if (e.key.toLowerCase() === "s") {
                e.preventDefault()
                void save()
              } else if (
                e.key.toLowerCase() === "z" &&
                !(e.target as HTMLElement).closest("input,textarea")
              ) {
                e.preventDefault()
                travel(e.shiftKey)
              }
            }}
          >
            <header className="row">
              {(fromAssets || fromReference || fromCast) && (
                <Icon label={t("back") + " · " + t(fromCast ? "characters" : fromAssets ? "assets" : fromWriter ? "pgWrite" : "refPane")} disabled={busy} run={() => leave()}>
                  <ArrowLeft />
                </Icon>
              )}
              <Glyph size={16} />
              <strong>{t(initial)}</strong>
              {continuity ? (
                <>
                  <Button variant="ghost" size="sm" isDisabled={busy || !draft || stale} onPress={() =>
                    leave({ view: { initial: knowledge ? "wctTitle" : "knowledge", sceneId: selected, blockId } })}>
                    {knowledge ? <Waypoints size={15} /> : <Brain size={15} />}
                    {t(knowledge ? "wctTitle" : "knowledge")}
                  </Button>
                  {atLine && (
                    <Button variant="secondary" size="sm" isDisabled={busy || stale || !atLine.blocks.length}
                      onPress={() => showLedger(true)}>
                      {t(knowledge ? "knInspect" : "wctInspect")}
                    </Button>
                  )}
                </>
              ) : (
                <Button
                  variant="ghost"
                  size="sm"
                  isDisabled={busy || !draft || stale}
                  onPress={() => leave({ view: { initial: toWorld ? "world" : "locations", sceneId: selected } })}
                >
                  {toWorld ? <Globe2 size={15} /> : <MapPin size={15} />}
                  {t(toWorld ? "world" : "locations")}
                </Button>
              )}
              <span className="ellipsis">{title}</span>
              <span className="spacer" />
              <small role="status">
                {dirty ? t("unsaved") : t("revision") + " " + (base?.revision ?? revision)}
              </small>
              <Icon label={t("undo")} disabled={busy || !before.length} run={() => travel(false)}>
                <Undo2 />
              </Icon>
              <Icon label={t("redo")} disabled={busy || !after.length} run={() => travel(true)}>
                <Redo2 />
              </Icon>
              <Button size="sm" isDisabled={busy || !dirty || stale} onPress={() => void save()}>
                {busy ? <Spinner size="sm" /> : <Save />}
                {t("save")}
              </Button>
              {!fromAssets && !fromReference && !fromCast && (
                <Icon label={t("close")} disabled={busy} run={() => leave()}>
                  <X />
                </Icon>
              )}
            </header>
            {transfer && base?.revision === transfer.previous.revision + 1 && (
              <ScriptCopyNotice world disabled={busy || dirty || stale} undo={undoCopy} close={() => remember(undefined)} />
            )}
            {notice}
            {draft ? (
              <div className="script-world-content" inert={busy}>
                <WorldContext.Provider
                  value={{
                    project: draft,
                    change,
                    library: importLibrary,
                    chronology: (link) => leave({ view: {
                      initial: "chronology", link, targetId: link.first, sceneId: selected,
                    } }),
                    continuity: (targetId) => leave({ view: { initial: "wctTitle", targetId, sceneId: selected } }),
                    open: (kind, targetId, block, choice) => visit({ kind, targetId }, block, choice),
                    paged,
                  }}
                >
                  {production ? (
                    <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                      <BreakdownDesk
                        key={jump.key}
                        project={draft}
                        contentId={breakdownContent}
                        current={selected}
                        initial={jump.id ? { elementId: jump.id } : blockId ? { sceneId: selected, blockId, tag } : undefined}
                        change={change}
                        onFailure={paged.scanFailed}
                        go={(scene, block, start, end) => leave({
                          scene, block,
                          passage: start !== undefined && end !== undefined ? { start, end } : undefined,
                        })}
                        world={(targetId) => visit({ kind: "entry", targetId })}
                      />
                    </Suspense>
                  ) : objectives ? (
                    <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                      <Objectives
                        focus={goal}
                        select={selectGoal}
                        editChoice={(scene, choice) => leave({ scene, choice: choice.id, editChoice: true })}
                        launch={({ stageId, route }) => replay({ path: route.path, stageId })}
                        run={runObjective}
                        flush={flush}
                      />
                      {route && (
                        <ScriptPlayback id={id} projectTitle={title} revision={draft.revision} start=""
                          objective={{ project: draft, stageId: route.stageId, path: route.path }}
                          close={() => replay(undefined)}
                          locate={(scene, latest, block) => {
                            if (latest) fail({ code: "conflict" })
                            go(scene, block)
                          }}
                          denied={denied}
                        />
                      )}
                    </Suspense>
                  ) : variables ? (
                    <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                      <Variables
                        project={draft}
                        change={change}
                        selected={jump.id}
                        select={(id) => select((old) => ({ ...old, id }))}
                        go={go}
                        edit={(scene, choice) => leave({ scene, choice: choice.id, editChoice: true })}
                      />
                    </Suspense>
                  ) : timeline ? (
                    <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                      <Chronology
                        key={jump.key}
                        scene={draft.scenes.find((s) => s.id === selected) ?? draft.scenes[0]}
                        selected={jump.id}
                        select={(id) => select((old) => ({ ...old, id }))}
                        fromScene={false}
                        link={jump.link}
                      />
                    </Suspense>
                  ) : continuity ? (
                    <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                      {knowledge ? (
                        <KnowledgeDesk
                          key={seed.key}
                          initial={seed}
                          project={draft}
                          change={change}
                          go={go}
                          character={(targetId) => visit({ kind: "character", targetId })}
                          replay={witness}
                        />
                      ) : (
                        <WorldContinuity key={seed.key} initial={seed} go={go} replay={witness} />
                      )}
                      {ledger && atLine && (knowledge ? (
                        <KnowledgeLedger
                          project={draft}
                          scene={atLine}
                          initialBlock={seed.blockId}
                          change={change}
                          saved={reading}
                          close={() => showLedger(false)}
                          open={(fact, blockId) => {
                            focus({ key: seed.key + 1, fact, blockId })
                            showLedger(false)
                          }}
                        />
                      ) : (
                        <WorldAtLine
                          project={draft}
                          scene={atLine}
                          initialBlock={seed.blockId}
                          change={change}
                          saved={reading}
                          close={() => showLedger(false)}
                          open={(entryId, trackId, blockId) => {
                            focus({ key: seed.key + 1, entryId, trackId, blockId })
                            showLedger(false)
                          }}
                        />
                      ))}
                      {route && (
                        <ScriptPlayback id={id} projectTitle={title} revision={draft.revision}
                          start={draft.startSceneId ?? draft.scenes[0].id}
                          witness={{ ...route, project: draft, knowledge }}
                          close={() => replay(undefined)}
                          locate={(scene, latest, block) => {
                            if (latest) fail({ code: "conflict" })
                            go(scene, block)
                          }}
                          denied={denied}
                        />
                      )}
                    </Suspense>
                  ) : atlas ? (
                    <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                      <Locations
                        project={draft}
                        change={change}
                        flush={flush}
                        selected={place}
                        jump={targetId && floorId !== undefined ? {
                          kind: "location",
                          id: targetId,
                          field: floorId ? "floorName" : "mapId",
                          parentId: floorId || undefined,
                        } : undefined}
                        select={showPlace}
                        sceneId={selected}
                        choose={choose}
                        go={(scene) => leave({ scene })}
                      />
                    </Suspense>
                  ) : (
                    <World
                      key={jump.key}
                      initial={jump.id}
                      remember={(id) => select((old) => ({ ...old, id }))}
                    />
                  )}
                  {connection && (
                    <CastLinkAction link={connection} sourceId={targetId} close={() => connect(undefined)} />
                  )}
                </WorldContext.Provider>
              </div>
            ) : (
              !error && (
                <div className="script-world-wait">
                  <Spinner aria-label={t("loading")} />
                  {progress}
                </div>
              )
            )}
            {prompts}
            {library && base && (
              <Suspense fallback={<Spinner size="sm" aria-label={t("loading")} />}>
                <ScriptLibrary kind="world" project={base} username={username} done={copied} close={() => showLibrary(false)} />
              </Suspense>
            )}
            {related && draft && (
              <Related
                key={related.kind + related.targetId}
                id={id}
                revision={draft.revision}
                target={related}
                link={timeline && (related.kind === "character" || related.kind === "storyline")
                  ? eventLink(draft.events, related.kind, related.targetId) : undefined}
                filter={(link) => {
                  inspect(undefined)
                  select({ id: link.first, key: jump.key + 1, link })
                }}
                open={visit}
                close={() => inspect(undefined)}
              />
            )}
          </div>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
