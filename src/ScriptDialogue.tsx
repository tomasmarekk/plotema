import { lazy, Suspense, useEffect, useEffectEvent, useMemo, useRef, useState, type RefObject } from "react"
import { Button, Modal, Pagination, SearchField, Spinner, Table, Tooltip } from "@heroui/react"
import { ArrowUpRight, ChartNoAxesColumn, CheckCheck, ClipboardPaste, Download, FileSpreadsheet, FileUp, Languages, ListFilter, Mic, Radio, Redo2, Table2, Undo2, X } from "lucide-react"
import { call, commitScriptRevision, textParts, type Failure } from "./api"
import { failure, languages, useGridLabels, useT } from "./i18n"
import { sceneLabel, uid, type Scene, type Status, type Voice } from "./model"
import { Icon, PageJump, SelectionMark } from "./ui"
import { DialogueHints, DialogueId } from "./DialogueCells"
import { ScriptLineFilters, lineRequest, useLineLabel, type LineFilter } from "./ScriptLineFilters"
import { DialogueSelectionWarning } from "./DialogueSelectionWarning"
import { ScriptDialogueEdit } from "./ScriptDialogueEdit"
import {
  LineAssignee, LineState, ProductionEditor, SelectionMenu, saveProduction,
  type DialogueChange, type ProductionEdit,
} from "./ScriptDialogueActions"
import { maxReads, type RecordingSource } from "./recordingModel"
import type { DialogueRecording } from "./ScriptRecording"
import type { SavedRevision } from "./ScriptRewrite"
import type { UnsentEdits } from "./sceneDraft"
import { useProductionView, ViewBar, ViewPanel } from "./ScriptDialogueViews"
import { editColumn, productionColumns } from "./productionViewModel"
import { afterFieldChange, changeLanguage, initialFilter, type ViewState } from "./dialogueView"
import { historyAt, recordEdit, recordRestore, type DialogueHistory, type Direction } from "./dialogueHistory"
import type { FieldTarget } from "./ScriptLineFields"
import type { LineColumn } from "./grid"
import "./script-dialogue.css"

const WorkloadDesk = lazy(() => import("./WorkloadDesk"))
const ScriptWorkbook = lazy(() => import("./ScriptWorkbook"))
const TranslationImport = lazy(() =>
  import("./TranslationImport").then((m) => ({ default: m.TranslationImport })),
)
const ScriptLineFields = lazy(() => import("./ScriptLineFields"))
const GridPaste = lazy(() => import("./GridPaste"))

type PasteScope = { lineIds: string[]; total: number; omitted: number }
type Row = {
  id: string
  sceneId: string
  scene: string
  position: number
  productionNumber?: string
  omitted: boolean
  speaker: string
  listener: string
  text: string
  direction: string
  status: Status
  voice: Voice
  translation: string
  translationStatus: Status | "missing"
  tags: string
  assignee: string
  values?: Record<string, import("./model").LineValue>
}
type Page = {
  rows: Row[]
  total: number
  offset: number
  pageSize: number
  csvMaxRows?: number
  resumePage?: boolean
  productionEdit?: boolean
  productionViews?: boolean
  productionFields?: boolean
  pasteRows?: boolean
  removeTranslation?: boolean
  idBatch?: number
  previousEditable?: string | null
  nextEditable?: string | null
}
type IdBatch = { offset: number; total: number; lineIds: string[] }
type Part = { text: string; count: number; total: number; bytes: number }
type Scope = { query: string; filter?: LineFilter; omitted: boolean; offset: number; view?: ViewState }
type Resume = { offset: number; total: number; unavailable: string[]; page?: Page }
type Cell = { id: string; locale?: string }
type Validation = {
  selected: Set<string>
  anchor?: string
  includePage?: boolean
  revisit: boolean
  advance?: Cell
}
export type DialogueSession = {
  id: string
  revision: number
  scope: Scope
  selected: Set<string>
  unavailable: string[]
  resumePage?: boolean
  anchor?: { id: string; translation: boolean }
  advance?: Cell & { revision: number }
}
type Props = {
  id: string
  revision: number
  title: string
  scene?: Scene
  session: RefObject<DialogueSession | undefined>
  history: RefObject<DialogueHistory | undefined>
  unsentEdits?: UnsentEdits
  saved: (receipt: SavedRevision, base?: number) => void
  responses: (lines: string[]) => void
  record: (selection: DialogueRecording) => void
  refresh: () => void
  close: () => void
  denied: () => void
  open: (sceneId: string, lineId: string, locale?: string) => void
}

// The table collection can mount its rows after the page effect. Restore
// focus only once the actual row exists and the scroll area has a size.
function returnToLine(row: HTMLTableRowElement | null) {
  if (!row) return
  const scroll = row.closest(".pd-scroll")
  const reveal = () => {
    if (document.activeElement !== row) return
    const text = row.querySelector('[data-return-cell="true"] bdi') ?? row
    const tall = scroll && text.getBoundingClientRect().height + 36 > scroll.clientHeight
    text.scrollIntoView({ block: tall ? "start" : "center", inline: "center" })
  }
  const observer = new ResizeObserver(reveal)
  const frame = requestAnimationFrame(() => {
    row.focus({ preventScroll: true })
    reveal()
    if (scroll) observer.observe(scroll)
  })
  return () => {
    cancelAnimationFrame(frame)
    observer.disconnect()
  }
}

export default function ScriptDialogue({
  id, revision, title, scene, session, history, close, denied, open, unsentEdits, saved: committed, refresh, record, responses,
}: Props) {
  const t = useT(),
    l = useGridLabels()
  const [timeline] = useState(() => historyAt(history.current, id, revision))
  const undoButton = useRef<HTMLButtonElement>(null)
  const redoButton = useRef<HTMLButtonElement>(null)
  const navigating = useRef(false)
  const pending = useRef<{ fromRevision: number; requestId: string } | undefined>(undefined)
  const [saved] = useState(() => (session.current?.id === id ? session.current : undefined))
  const [scope, setScope] = useState<Scope>(saved?.scope ?? { query: "", omitted: true, offset: 0 })
  const [selected, select] = useState(() => saved?.selected ?? new Set<string>())
  const [unavailable, setUnavailable] = useState<string[]>(saved?.unavailable ?? [])
  const [anchor, setAnchor] = useState(saved?.anchor)
  // History takes focus only on arrival. A later edit creates a new anchor,
  // even when cancelling on the same row.
  const focusRow = !timeline.focus || anchor !== saved?.anchor
  const [validation, validate] = useState<Validation | undefined>(() =>
    saved && saved.revision !== revision && (anchor || saved.scope.offset || selected.size)
      ? {
          selected,
          anchor: anchor?.id,
          includePage: saved.resumePage,
          revisit: true,
          advance: saved.advance?.revision === revision ? saved.advance : undefined,
        }
      : undefined,
  )
  const restoring = !!validation
  const [editing, edit] = useState<Cell>()
  const [production, manage] = useState<ProductionEdit>()
  const [fields, showFields] = useState<FieldTarget>()
  const [workload, showWorkload] = useState(false)
  const [workbook, showWorkbook] = useState(false)
  const [importing, showImport] = useState(false)
  const [paste, setPaste] = useState<PasteScope>()
  const [saving, wait] = useState(false)
  const [filtering, showFilters] = useState(false)
  const [attempt, retry] = useState(0)
  const [progress, report] = useState<{ done: number; total: number }>()
  const [exportError, fail] = useState<unknown>()
  const task = useRef<AbortController | undefined>(undefined)
  const { query, omitted, offset, filter, view } = scope
  const tools = useProductionView(id, revision, scope, denied)
  const language = view ? view.settings.locale || undefined : filter?.locale
  const translationVisible = !!language && (!view || editColumn(view.settings, language) === "translation")
  const simpleLabel = useLineLabel(filter)
  const label = view ? tools.label : simpleLabel
  const [width, measure] = useState(window.innerWidth)
  useEffect(() => {
    const resize = () => measure(window.innerWidth)
    window.addEventListener("resize", resize)
    return () => window.removeEventListener("resize", resize)
  }, [])
  const layout = useMemo(() => view && productionColumns(view.settings, width), [view, width])
  const request = useMemo(
    () => ({
      id,
      revision,
      query: query.trim(),
      omitted,
      lineFilter: lineRequest(view ? { locale: language } : filter),
      production: view && {
        settings: view.settings,
        collation: new Intl.Collator().resolvedOptions().locale,
        onLabel: t("onValue"),
        offLabel: t("offValue"),
      },
    }),
    [id, revision, query, omitted, filter, view, language, t],
  )
  const reportProject = useMemo(() => ({
    id, revision, title, paged: true, updatedAt: 0, characters: [], scenes: [],
  }), [id, revision, title])
  const reportScope = useMemo(() => ({
    query: request.query, omitted, lineFilter: request.lineFilter, production: request.production,
  }), [request, omitted])
  const settings = view?.settings
  const restricted = !!(request.query || !omitted || settings?.since || settings?.groups.length ||
    settings?.speaker || settings?.status || settings?.voice || filter?.speaker || filter?.listener ||
    filter?.voice || filter?.translation)
  const [result, receive] = useState<{
    request: typeof request
    offset: number
    data?: Page
    error?: unknown
  }>()
  const current = result?.request === request && result.offset === offset ? result : undefined
  const invalidView = !!view && !!tools.defs && !tools.valid
  const page = restoring || (view && !tools.valid) ? undefined : current?.data
  // Keep the scope identity across resizes. A new report request replaces the
  // detail panel, including the author's search and current page.
  const workloadView = useMemo(() => ({ length: page?.total ?? 0, view: reportScope }), [page?.total, reportScope])
  const resumePage = result?.data?.resumePage ?? validation?.includePage ?? saved?.resumePage
  // Only keep the page control for a request with identical filters and revision.
  const navigation = page ?? (!current && result?.request === request ? result.data : undefined)
  const deny = useEffectEvent(denied)
  useEffect(() => {
    // A continuation belongs to this save only. Closing during loading
    // should restore the position later without opening another editor.
    if (session.current?.advance) session.current = { ...session.current, advance: undefined }
    // Closing during validation must leave the previous revision intact.
    if (!restoring) session.current = { id, revision, scope, selected, unavailable, anchor, resumePage }
  }, [session, id, revision, scope, selected, unavailable, anchor, restoring, resumePage])
  useEffect(() => () => task.current?.abort(), [])
  useEffect(() => {
    if (page || (view && !tools.valid)) return
    const controller = new AbortController()
    const { signal } = controller
    async function read() {
      try {
        let next = offset
        let data: Page | undefined
        const missing: string[] = []
        if (validation) {
          const ids = [...validation.selected]
          // Even 128-byte IDs fit the 16 MiB request limit in these groups.
          for (let i = 0; i < Math.max(1, ids.length); i += 100_000) {
            const resume = {
              anchor: validation.anchor,
              lineIds: ids.slice(i, i + 100_000),
              includePage: validation.includePage && i + 100_000 >= ids.length ? true : undefined,
            }
            const result = await call<Resume>("scriptDialogue", { ...request, offset, resume }, signal)
            if (signal.aborted) return
            next = result.offset
            for (const id of result.unavailable) missing.push(id)
            data = result.page
            if (data && (data.offset !== next || data.total !== result.total)) throw { code: "invalid" }
          }
        }
        // Older servers only return the validated offset and missing IDs.
        data ??= await call<Page>("scriptDialogue", { ...request, offset: next }, signal)
        if (signal.aborted) return
        if (validation) {
          const target = validation.advance
          const visible = !target?.locale || (target.locale === language && translationVisible)
          if (target && visible && data.rows.some((row) => row.id === target.id && !row.omitted)) edit(target)
          setUnavailable(missing)
          if (next !== offset) setScope((scope) => ({ ...scope, offset: next }))
          validate(undefined)
        }
        receive({ request, offset: next, data })
      } catch (error) {
        if (signal.aborted) return
        if ((error as Failure)?.code === "forbidden") deny()
        else receive({ request, offset, error })
      }
    }
    const timer = setTimeout(() => void read(), request.query && !validation?.revisit ? 160 : 0)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [request, offset, attempt, validation, page, view, tools.valid, language, translationVisible])

  const busy = saving || progress !== undefined
  const rows = page?.rows ?? []
  const marked = rows.filter((row) => selected.has(row.id)).length
  const size = selected.size || page?.total || 0
  const csvLabel = "CSV · " + size
  const error = (view && tools.error) || current?.error || exportError
  const stale = (error as Failure)?.code === "conflict"
  const editable = page?.productionEdit && !editing && !busy && !stale
  const blocked = busy || filtering || !!editing || !!production || !!paste || workbook || importing || workload || !!fields || !!tools.panel
  const canTravel = !!page && !stale && !blocked
  function publish(receipt: SavedRevision, schema = false) {
    history.current = recordEdit(timeline, receipt, schema ? scope : undefined)
    committed(receipt)
  }
  async function travel(direction: Direction) {
    const target = timeline[direction].at(-1)
    if (!target || navigating.current || !canTravel) return
    navigating.current = true
    wait(true)
    fail(undefined)
    if (pending.current?.fromRevision !== target.revision) {
      pending.current = { fromRevision: target.revision, requestId: uid() }
    }
    try {
      const receipt = await commitScriptRevision<SavedRevision>("restoreScriptRevision", {
        id, revision, ...pending.current,
      })
      history.current = recordRestore(timeline, direction, receipt, scope)
      // Let the next mount validate the checked IDs against the restored rows.
      session.current = { id, revision, scope: target.scope ?? scope, selected, unavailable, resumePage, anchor }
      committed(receipt)
    } catch (reason) {
      navigating.current = false
      wait(false)
      if ((reason as Failure)?.code === "forbidden") return denied()
      fail(reason)
    }
  }
  useEffect(() => {
    if (!canTravel || !timeline.focus || history.current !== timeline) return
    const action = timeline.focus === "undo" ? undoButton : redoButton
    action.current?.focus()
    history.current = { ...timeline, focus: undefined }
  }, [canTravel, history, timeline])
  const shortcut = useEffectEvent((event: KeyboardEvent) => {
    if (
      blocked || event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey) ||
      !(event.target instanceof HTMLElement) || !event.target.closest("[role=dialog]")?.matches(".pd-sheet") ||
      event.target.closest("input:not([type=checkbox]), textarea, [contenteditable=true]")
    ) return
    const key = event.key.toLowerCase()
    if (key !== "z" && key !== "y") return
    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) void travel(event.shiftKey || key === "y" ? "redo" : "undo")
  })
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      shortcut(event)
    }
    window.addEventListener("keydown", handle, true)
    return () => window.removeEventListener("keydown", handle, true)
  }, [])
  function repairTranslation(line: string) {
    if (!editable || !translationVisible || !production?.lineIds.includes(line)) return
    // Recheck the selection and revision even when the line is already
    // on screen. Another editor may have saved since the preview.
    manage(undefined)
    fail(undefined)
    setAnchor({ id: line, translation: true })
    validate({
      selected, anchor: line, includePage: resumePage, revisit: true,
      advance: { id: line, locale: language },
    })
  }
  function removeTranslation(line: string) {
    edit(undefined)
    manage({ action: "removeTranslation", lineIds: [line] })
  }
  function productionSaved(receipt: SavedRevision, target: string, translation = false) {
    // Revalidate the selection even when the new status hides the current row.
    session.current = {
      id, revision, scope, selected, unavailable, resumePage, anchor: { id: target, translation },
    }
    publish(receipt)
  }
  async function setState(row: Row, change: DialogueChange) {
    if (!editable || row.omitted || production) return
    wait(true)
    fail(undefined)
    try {
      const receipt = await saveProduction(id, revision, [row.id], change)
      if (receipt.revision === revision) return wait(false)
      productionSaved(receipt, row.id, "translation" in change)
    } catch (reason) {
      wait(false)
      const code = (reason as Failure)?.code
      if (code === "forbidden") return denied()
      if (code === "invalid" && "translation" in change && change.translation.status === "final") {
        // Preview just the rejected row. The checked lines are a separate selection.
        return manage({ action: "translation", lineIds: [row.id], initialStatus: "final" })
      }
      fail(code === "invalid" && "translation" in change ? { code: "locBad" } : reason)
    }
  }
  function toggle(lines: Row[], checked: boolean) {
    const next = new Set(selected)
    for (const row of lines) {
      if (checked) next.add(row.id)
      else next.delete(row.id)
    }
    select(next)
  }
  // React Aria can move focus from the marker to its row before keyup.
  // Match the full dialogue grid and toggle exactly once on keydown.
  function shortcuts(event: React.KeyboardEvent<HTMLDivElement>) {
    const target = event.target as HTMLElement
    if (busy || editing || target.closest("input:not([type=checkbox])")) return
    const id = target.closest<HTMLElement>("[data-line-id]")?.dataset.lineId
    const row = rows.find((r) => r.id === id)
    if (!row) return
    if (event.key === " " && !target.closest("button")) {
      if (!event.repeat) toggle([row], !selected.has(row.id))
    } else if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !row.omitted) {
      visit(row)
    } else if (event.key === "F2" && !row.omitted && !stale) {
      const column = view && editColumn(view.settings, language)
      if (view && !column) return
      edit({ id: row.id, locale: view && column !== "translation" ? undefined : language })
    } else return
    event.preventDefault()
    event.stopPropagation()
  }
  function cell(row: Row, locale?: string) {
    const value = locale ? row.translation : row.text
    if (row.omitted) return <bdi dir="auto">{value}</bdi>
    if (editing?.id === row.id && editing.locale === locale) {
      const anchor = { id: row.id, translation: !!locale }
      const index = rows.indexOf(row)
      const previous = rows.slice(0, index).findLast((r) => !r.omitted)?.id ?? page?.previousEditable
      const next = rows.slice(index + 1).find((r) => !r.omitted)?.id ?? page?.nextEditable
      return (
        <ScriptDialogueEdit
          previous={previous}
          next={next}
          move={(target) => {
            const advance = { id: target, locale }
            setAnchor({ ...anchor, id: target })
            if (rows.some((r) => r.id === target)) return edit(advance)
            edit(undefined)
            validate({ selected, anchor: target, includePage: resumePage, revisit: true, advance })
          }}
          id={id}
          revision={revision}
          row={row}
          locale={locale}
          remove={locale && page?.removeTranslation && row.translation ? () => removeTranslation(row.id) : undefined}
          unsentEdits={unsentEdits}
          cancel={(error) => {
            if (error?.code === "forbidden") return denied()
            if (error?.code === "conflict") {
              session.current = { id, revision, scope, selected, unavailable, resumePage, anchor }
              return refresh()
            }
            edit(undefined)
            setAnchor(anchor)
          }}
          saved={(receipt, target) => {
            // Keep the old revision so reopening rechecks every checked line.
            session.current = {
              id, revision, scope, selected, unavailable, resumePage,
              anchor: target ? { ...anchor, id: target } : anchor,
              advance: target ? { id: target, locale, revision: receipt.revision } : undefined,
            }
            publish(receipt)
          }}
        />
      )
    }
    const label = [value || "—", l("editHint"), locale || l("source"), row.id].join(" · ")
    return (
      <Button
        className="pd-value"
        variant="ghost"
        aria-label={label}
        isDisabled={!!editing || stale}
        onPress={() => edit({ id: row.id, locale })}
      >
        <bdi dir="auto">{value || "—"}</bdi>
      </Button>
    )
  }
  function viewCell(column: LineColumn, row: Row, returning: boolean) {
    const canEdit = editable && !row.omitted
    const update = canEdit && row.text.trim() ? (change: DialogueChange) => void setState(row, change) : undefined
    if (column === "id") return <div className="pd-line"><DialogueId id={row.id} disabled={!!editing}/></div>
    if (column === "scene") return <>
      <small>{sceneLabel(row, row.position)}{row.omitted && " · " + t("spOmitted")}</small>
      <bdi>{row.scene}</bdi>
    </>
    if (column === "text" || column === "translation") {
      const target = column === "translation"
      return <div className="pd-line" data-return-cell={returning && !!anchor?.translation === target}>
        <div>{cell(row, target ? language : undefined)}</div>
        {target && language && !row.omitted && (
          <Icon label={t("pgTranslate") + " · " + row.id} disabled={!!editing} run={() => visit(row, language)}>
            <Languages />
          </Icon>
        )}
      </div>
    }
    if (column === "status" && language) return row.translationStatus === "missing" ? l("missing") : (
      <LineState type="translation" line={row.id} locale={language} value={row.translationStatus} set={update}
        remove={canEdit && page?.removeTranslation ? () => removeTranslation(row.id) : undefined}/>
    )
    if (column === "voice" || column === "status")
      return <LineState type={column} line={row.id} value={row[column]} set={update}/>
    if (column === "assignee" && canEdit)
      return <LineAssignee line={row.id} name={row.assignee} open={manage}/>
    if (column === "speaker" || column === "listener" || column === "direction" || column === "tags" || column === "assignee")
      return <bdi>{row[column] || "—"}</bdi>
    const field = tools.defs?.get(column)
    const key = column.slice(6)
    const raw = row.values && Object.hasOwn(row.values, key) ? row.values[key] : undefined
    const display = raw === undefined ? "—" : raw === "" ? t("lfEmptyText") : field?.options?.get(String(raw)) ?? String(raw)
    const value = <bdi data-kind={field?.field?.kind} dir="auto">{display}</bdi>
    if (!canEdit || !page?.productionFields || !field?.field) return value
    return (
      <Button
        size="sm" variant="ghost" className="pd-field"
        aria-label={[display, field.name, row.id].join(" · ")}
        onPress={() => showFields({ lineIds: [row.id], initial: key })}
      >
        {value}
      </Button>
    )
  }
  function visit(row: Row, locale?: string) {
    session.current = {
      id,
      revision,
      scope,
      selected,
      unavailable,
      resumePage,
      anchor: { id: row.id, translation: !!locale },
    }
    open(row.sceneId, row.id, locale)
  }
  function clearSelection() {
    if (validation) {
      validate(undefined)
      receive(undefined)
    }
    select(new Set())
    setUnavailable([])
  }
  function change(values: Partial<Scope>) {
    if (values.offset === undefined && selected.size)
      validate({ selected, includePage: resumePage, revisit: false })
    setAnchor(undefined)
    const next = { ...scope, offset: 0, ...values }
    if (next.view && values.query !== undefined && next.view.settings.query !== values.query)
      next.view = { ...next.view, settings: { ...next.view.settings, query: values.query } }
    setScope(next)
    fail(undefined)
  }
  function switchView(view?: ViewState) {
    tools.close()
    // Dropping a filter or fixing a stale view must not drop checked IDs.
    if (!selected.size) validate(undefined)
    change({ view, query: view?.settings.query ?? "", filter: undefined })
  }
  async function runTask(total: number, work: (signal: AbortSignal, update: (done: number) => void) => Promise<void>) {
    if (!page || !total || unavailable.length || restoring || task.current || stale || editing || saving) return
    const job = new AbortController()
    task.current = job
    const update = (done: number) => report({ done, total })
    update(0)
    fail(undefined)
    try {
      await work(job.signal, update)
    } catch (reason) {
      if (job.signal.aborted) return
      if ((reason as Failure)?.code === "forbidden") denied()
      else fail(reason)
    } finally {
      if (job === task.current) {
        task.current = undefined
        report(undefined)
      }
    }
  }

  function selectAll() {
    const batch = page?.idBatch
    if (!page || !batch || !Number.isSafeInteger(batch) || batch < 1) return
    const { total } = page
    return runTask(total, async (signal, update) => {
      const next = new Set<string>()
      while (next.size < total) {
        const offset = next.size
        const part = await call<IdBatch>("scriptDialogue", { ...request, idsOnly: true, offset }, signal)
        if (signal.aborted) return
        if (
          part.offset !== offset ||
          part.total !== total ||
          !Array.isArray(part.lineIds) ||
          part.lineIds.length !== Math.min(batch, total - offset)
        ) throw { code: "invalid" }
        for (const id of part.lineIds) {
          if (typeof id !== "string" || !id || next.has(id)) throw { code: "invalid" }
          next.add(id)
        }
        update(next.size)
      }
      // Never publish a partial selection on cancellation, conflict or malformed data.
      for (const id of selected) if (!next.has(id)) throw { code: "invalid" }
      select(next)
    })
  }
  function preparePaste() {
    if (!page?.pasteRows || !size) return
    if (selected.size > 20_000) return fail({ code: "gpLimit" })
    return runTask(size, async (signal) => {
      // The visible order comes from the same filtered projection as the grid.
      // Empty selection means keyed paste into the view, even above 20k results.
      const result = await call<PasteScope>(
        "scriptDialogue", { ...request, pasteScope: [...selected] }, signal,
      )
      if (signal.aborted) return
      const { total, omitted, lineIds } = result
      if (
        total !== size || !Number.isSafeInteger(omitted) || omitted < 0 || omitted > total ||
        !Array.isArray(lineIds) || lineIds.length !== (selected.size ? total - omitted : 0) ||
        new Set(lineIds).size !== lineIds.length || lineIds.some((key) => !selected.has(key))
      ) throw { code: "invalid" }
      setPaste(result)
    })
  }
  function prepareRecording() {
    if (!page || !size) return
    if (size > maxReads) return fail({ code: "recLength" })
    const { total } = page
    return runTask(size, async (signal) => {
      const ids = selected.size ? [...selected] : rows.length === total ? rows.map((r) => r.id) :
        (await call<IdBatch>("scriptDialogue", { ...request, idsOnly: true, offset: 0 }, signal)).lineIds
      if (signal.aborted) return
      const wanted = new Set(ids)
      if (wanted.size !== size || ids.length !== size) throw { code: "invalid" }
      const locale = language ?? ""
      const source = await call<RecordingSource>("recordingSource", { id, revision, lineIds: ids, locale }, signal)
      if (signal.aborted) return
      if (source.id !== id || source.revision !== revision) throw { code: "conflict" }
      // The recording source includes preceding context. Never turn a cue
      // into a read, and keep script order even for reverse selections.
      const lines = source.scenes.flatMap((s) => s.blocks.filter((b) => wanted.delete(b.id)))
      if (wanted.size) throw { code: "pdRecordingCut" }
      if (lines.some((b) => !b.speaker)) throw { code: "psUnassigned" }
      const speaker = view?.settings.speaker ?? (filter?.bothWays ? "" : filter?.speaker?.id ?? "")
      const here = rows.find((row) => !selected.size || selected.has(row.id))
      session.current = {
        id, revision, scope, selected, unavailable, resumePage,
        anchor: here ? { id: here.id, translation: !!language } : anchor,
      }
      record({ source, seed: { ids: lines.map((b) => b.id), locale, speaker } })
    })
  }
  async function selectWorkload(ids: string[], locale: string) {
    if (!ids.length) return
    const next = new Set(ids)
    const target = ids[0]
    let keep = locale === (language ?? "")
    // A report may switch from a filtered view to the whole script.
    // Preserve the layout, clearing filters only if they hide a result.
    if (keep && restricted) {
      for (let i = 0; i < ids.length && keep; i += 100_000) {
        const resume = { lineIds: ids.slice(i, i + 100_000), anchor: target }
        const check = await call<Resume>("scriptDialogue", { ...request, offset: 0, resume })
        keep = !check.unavailable.length
      }
    }
    if (!keep) {
      const replacement = view && {
        ...view,
        settings: changeLanguage({
          ...view.settings, ...initialFilter, locale: view.settings.locale, since: undefined, groups: [],
        }, locale),
      }
      setScope({ query: "", offset: 0, omitted: true, view: replacement,
        filter: !replacement && locale ? { locale } : undefined })
    }
    setUnavailable([])
    select(next)
    setAnchor({ id: target, translation: !!locale })
    validate({ selected: next, anchor: target, includePage: resumePage, revisit: false })
    fail(undefined)
    showWorkload(false)
  }

  function reportSelection() {
    return selected.size && selected.size !== page?.total ? [...selected] : undefined
  }
  async function previewCsv(columns: LineColumn[], signal: AbortSignal) {
    const part = await call<Part>("scriptDialogue", {
      ...request, offset: 0, csv: { bytes: 0, maxRows: 4, columns, lineIds: reportSelection() },
    }, signal)
    if (part.total !== size || part.count !== Math.min(size, 4)) throw { code: "invalid" }
    return part.text
  }
  function exportCsv(columns?: LineColumn[]) {
    if (!page) return
    return runTask(size, async (signal, update) => {
      // The exact revision and filters already identify a fully checked view.
      const lineIds = reportSelection()
      // The translation interchange follows manuscript order in both editors.
      // Custom columns identify a report that follows the visible sort instead.
      const view = request.production
      const production = !columns && view?.settings.sorts.length
        ? { ...view, settings: { ...view.settings, sorts: [] } }
        : view
      const parts = textParts("csv")
      // Leave the field out when the server only supports the original 512-row protocol.
      const maxRows = page.csvMaxRows && Math.min(page.csvMaxRows, 8192)
      let count = 0,
        bytes = 0
      while (count < size) {
        const part = await call<Part>(
          "scriptDialogue",
          { ...request, production, offset: count, csv: { bytes, lineIds, maxRows, columns } },
          signal,
        )
        if (signal.aborted) return
        if (
          part.total !== size ||
          !Number.isSafeInteger(part.count) ||
          part.count <= 0 ||
          part.count > (maxRows ?? 512) ||
          count + part.count > size ||
          !part.text ||
          typeof part.text !== "string" ||
          part.bytes > 64 * 1024 * 1024
        )
          throw { code: "invalid" }
        if (part.bytes !== bytes + parts.append(part.text)) throw { code: "invalid" }
        bytes = part.bytes
        count += part.count
        update(count)
      }
      await parts.save([title, columns && t("dvReport"), language].filter(Boolean).join(" - "))
    })
  }

  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={blocked}
      onOpenChange={(v) => {
        if (!v && !blocked) close()
      }}
    >
      <Modal.Container placement="center" size="full">
        <Modal.Dialog aria-label={t("dialogue")} className="pd-sheet">
          <header className="row">
            <Table2 size={17} />
            <strong>{t("dialogue")}</strong>
            <span className="ellipsis">{title}</span>
            <span className="spacer" />
            <small>
              {t("revision")} {revision}
            </small>
            <div className="pd-history row">
              <Icon ref={undoButton} label={t("undo")} disabled={!canTravel || !timeline.undo.length} run={() => void travel("undo")}>
                <Undo2 />
              </Icon>
              <Icon ref={redoButton} label={t("redo")} disabled={!canTravel || !timeline.redo.length} run={() => void travel("redo")}>
                <Redo2 />
              </Icon>
            </div>
            <Icon label={t("close")} disabled={busy || !!editing} run={close}>
              <X />
            </Icon>
          </header>
          {(view || result?.data?.productionViews || tools.panel) && (
            <ViewBar tools={tools} active={!!view} reset={() => switchView()} disabled={busy || !!editing || !!validation?.advance}
              fields={page?.productionFields && !stale ? () => showFields({}) : undefined}
              report={!!page && !!size && !stale && !unavailable.length}/>
          )}
          {tools.panel && <ViewPanel tools={tools} apply={switchView} count={size} preview={previewCsv} report={exportCsv}/>}
          <div className="pd-tools row wrap" inert={!!editing}>
            <SearchField
              aria-label={language ? t("pgSearchPair") : t("search")}
              value={query}
              isDisabled={busy || validation?.revisit}
              onChange={(v) => change({ query: v })}
            >
              <SearchField.Group>
                <SearchField.SearchIcon />
                <SearchField.Input maxLength={view ? 256 : 160} placeholder={language ? t("pgSearchPair") : t("search")} />
                <SearchField.ClearButton aria-label={t("clear")} />
              </SearchField.Group>
            </SearchField>
            <Button
              size="sm"
              variant={label ? "secondary" : "ghost"}
              isDisabled={busy || validation?.revisit}
              onPress={() => view ? tools.present("filters") : showFilters(true)}
            >
              <ListFilter />
              <span className="ellipsis">{[t("filter"), label].filter(Boolean).join(" · ")}</span>
            </Button>
            {!busy && !validation?.revisit && (
              <SelectionMark
                caption
                label={t("cbOmitted")}
                checked={omitted}
                set={(v) => change({ omitted: v })}
              />
            )}
            <span className="spacer" />
            {!!selected.size && !unavailable.length && page?.idBatch && !busy && !stale &&
              page.total > rows.length && selected.size < page.total && (
                <Button size="sm" variant="ghost" onPress={() => void selectAll()}>
                  <CheckCheck />
                  {l("selectAll")} ({page.total})
                </Button>
              )}
            {!!selected.size && !unavailable.length && editable && (
              <Icon label={t("rsLink")} disabled={busy || selected.size > 500} run={() => responses([...selected])}>
                <Radio />
              </Icon>
            )}
            {!!selected.size && !unavailable.length && editable && (
              <SelectionMenu selected={selected} locale={language} open={manage} removable={page?.removeTranslation}
                fields={page?.productionFields ? () => showFields({ lineIds: [...selected] }) : undefined}
              />
            )}
            {!!selected.size && !busy && !validation?.revisit && (
              <Button size="sm" variant="ghost" onPress={clearSelection}>
                <X />
                {t("findExclude")} · {selected.size}
              </Button>
            )}
            {page?.idBatch && !busy && (
              <Tooltip delay={500}>
                <Button
                  size="sm"
                  variant="ghost"
                  className="pd-command"
                  aria-label={t("wlShort")}
                  aria-description={t("wlTitle")}
                  isDisabled={stale || restoring || !!unavailable.length}
                  onPress={() => showWorkload(true)}
                >
                  <ChartNoAxesColumn />
                  <span>{t("wlShort")}</span>
                </Button>
                <Tooltip.Content>{t("wlTitle")}</Tooltip.Content>
              </Tooltip>
            )}
            {page?.pasteRows && !busy && (
              <Tooltip delay={500}>
                <Button
                  size="sm"
                  variant="ghost"
                  className="pd-command"
                  aria-label={t("gpTitle")}
                  isDisabled={!size || stale || restoring || !!unavailable.length}
                  onPress={() => void preparePaste()}
                >
                  <ClipboardPaste />
                  <span>{t("gpTitle")}</span>
                </Button>
                <Tooltip.Content>{t("gpTitle")}</Tooltip.Content>
              </Tooltip>
            )}
            {page?.idBatch && !busy && (
              <Tooltip delay={500}>
                <Button
                  size="sm"
                  variant="ghost"
                  className="pd-command"
                  aria-label={t("xrTitle")}
                  isDisabled={stale || restoring || !!unavailable.length}
                  onPress={() => showWorkbook(true)}
                >
                  <FileSpreadsheet />
                  <span>{t("xrTitle")}</span>
                </Button>
                <Tooltip.Content>{t("xrTitle")}</Tooltip.Content>
              </Tooltip>
            )}
            {page?.idBatch && !busy && (
              <Tooltip delay={500}>
                <Button
                  size="sm"
                  variant="ghost"
                  className="pd-command"
                  aria-label={t("recOpen") + " · " + size}
                  isDisabled={!size || stale || restoring || !!unavailable.length}
                  onPress={() => void prepareRecording()}
                >
                  <Mic />
                  <span>{t("recOpen")}</span>
                </Button>
                <Tooltip.Content>{t("recOpen")}</Tooltip.Content>
              </Tooltip>
            )}
            {page?.productionEdit && !busy && (
              <Tooltip delay={500}>
                <Button
                  size="sm"
                  variant="ghost"
                  className="pd-command"
                  aria-label={t("translations")}
                  isDisabled={stale || restoring}
                  onPress={() => showImport(true)}
                >
                  <FileUp />
                  <span>{t("translations")}</span>
                </Button>
                <Tooltip.Content>{t("translations")}</Tooltip.Content>
              </Tooltip>
            )}
            {saving ? <Spinner aria-label={t("loading")} /> : busy ? (
              <>
                <span role="status">
                  {progress?.done} / {progress?.total}
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    task.current?.abort()
                    task.current = undefined
                    report(undefined)
                  }}
                >
                  {t("cancel")}
                </Button>
              </>
            ) : (
              <Button
                size="sm"
                variant="secondary"
                isDisabled={!page || !size || stale || restoring || !!unavailable.length}
                aria-label={(selected.size ? l("exportSelected") : l("exportAll")) + " · " + csvLabel}
                onPress={() => void exportCsv()}
              >
                <Download />
                {csvLabel}
              </Button>
            )}
          </div>
          {!!unavailable.length && !restoring && (
            <DialogueSelectionWarning
              readOnly={!!editing}
              count={selected.size}
              missing={unavailable.length}
              remove={() => {
                const next = new Set(selected)
                for (const key of unavailable) next.delete(key)
                select(next)
                setUnavailable([])
              }}
            />
          )}
          {invalidView && <div role="alert" className="row pd-error">{t("dvStale")}</div>}
          {!!error && (
            <div role="alert" className="row pd-error">
              {!!tools.error && !stale && <Button size="sm" variant="secondary" onPress={tools.retry}>{t("retry")}</Button>}
              {stale ? t("pgChanged") : (error as Failure)?.code === "gpLimit" ? t("gpLimit") : failure(t, error)}
              {stale && <Button size="sm" variant="secondary" onPress={refresh}>{t("latest")}</Button>}
              {!stale && !!current?.error && (
                <Button
                  size="sm"
                  variant="ghost"
                  onPress={() => {
                    receive(undefined)
                    retry(attempt + 1)
                  }}
                >
                  {t("retry")}
                </Button>
              )}
            </div>
          )}
          {!rows.length ? (
            <div className="pd-empty" role="status">
              {page ? t("noResults") : !error && !invalidView && <Spinner aria-label={t("loading")} />}
            </div>
          ) : (
            <Table variant="secondary" className={layout ? "pd-table pd-custom" : "pd-table"}>
              <Table.ScrollContainer className="pd-scroll" inert={busy} onKeyDownCapture={shortcuts}>
                <Table.Content key={offset} keyboardNavigationBehavior="arrow" aria-label={t("dialogue")}
                  style={layout ? { width: layout.total, minWidth: layout.total } : undefined}>
                  <Table.Header>
                    <Table.Column id="select" aria-label={l("selectPage")}>
                      <span inert={!!editing}>
                        <SelectionMark
                          label={l("selectPage")}
                          checked={marked === rows.length}
                          partial={!!marked && marked < rows.length}
                          set={(v) => toggle(rows, v)}
                        />
                      </span>
                    </Table.Column>
                    {layout ? <>
                      {layout.columns.map(({ id, width, left, sticky }, i) => {
                        const sort = view!.settings.sorts.findIndex((s) => s.column === id)
                        return <Table.Column id={id} key={id} isRowHeader={i === 0} data-column={id}
                          data-kind={tools.defs?.get(id)?.field?.kind} data-sticky={sticky}
                          style={{ width, left: sticky ? left : undefined }}>
                          {tools.defs?.get(id)?.name}
                          {sort >= 0 && <span className="pd-sort">{view!.settings.sorts[sort].direction === "ascending" ? "↑" : "↓"}{sort + 1}</span>}
                        </Table.Column>
                      })}
                      <Table.Column id="open" aria-label={l("open")} style={{ width: 42 }}><ArrowUpRight size={14}/></Table.Column>
                    </> : <>
                      <Table.Column id="scene">{t("scene")}</Table.Column>
                      <Table.Column id="speaker">{t("speakerLabel")}</Table.Column>
                      <Table.Column id="source" isRowHeader>
                        {l("source")}
                      </Table.Column>
                      {language ? (
                        <Table.Column id="translation">{languages[language] ?? language}</Table.Column>
                      ) : null}
                      <Table.Column id="status">{t("status")}</Table.Column>
                      <Table.Column id="more">{page?.productionEdit ? t("production") : t("direction")}</Table.Column>
                    </>}
                  </Table.Header>
                  <Table.Body>
                    {rows.map((row) => {
                      const number = sceneLabel(row, row.position)
                      const canEdit = editable && !row.omitted
                      const update = canEdit && row.text.trim() ? (change: DialogueChange) => void setState(row, change) : undefined
                      const returning = row.id === anchor?.id
                      const key = number + " · " + (row.speaker || t("psNone")) + " · " + row.id
                      return (
                        <Table.Row
                          key={row.id}
                          id={row.id}
                          textValue={row.text || row.id}
                          ref={returning && !editing && focusRow ? returnToLine : undefined}
                          data-line-id={row.id}
                          data-checked={selected.has(row.id)}
                          data-returned={returning}
                          data-cut={row.omitted}
                        >
                          <Table.Cell>
                            {/* Keep direct focus on the requested marker. Otherwise the grid can
                                restore the first row before a keyboard user selects this one. */}
                            <span inert={!!editing} onFocus={(event) => event.stopPropagation()}>
                              <SelectionMark
                                label={l("selected") + " · " + key}
                                checked={selected.has(row.id)}
                                set={(v) => toggle([row], v)}
                              />
                            </span>
                          </Table.Cell>
                          {layout ? <>
                            {layout.columns.map(({ id, left, sticky }) => (
                              <Table.Cell key={id} data-column={id} data-sticky={sticky}
                                style={{ left: sticky ? left : undefined }}>
                                {viewCell(id, row, returning)}
                              </Table.Cell>
                            ))}
                            <Table.Cell>
                              {row.omitted ? <small>{t("spOmitted")}</small> : (
                                <Icon label={l("open") + " · " + key} disabled={!!editing} run={() => visit(row)}>
                                  <ArrowUpRight />
                                </Icon>
                              )}
                            </Table.Cell>
                          </> : <>
                            <Table.Cell>
                              <small>
                                {number}
                                {row.omitted && " · " + t("spOmitted")}
                              </small>
                              <bdi>{row.scene}</bdi>
                            </Table.Cell>
                            <Table.Cell>
                              <strong>
                                <bdi>{row.speaker || t("psNone")}</bdi>
                              </strong>
                              {row.listener && (
                                <small>
                                  → <bdi>{row.listener}</bdi>
                                </small>
                              )}
                            </Table.Cell>
                            <Table.Cell>
                              <div className="pd-line" data-return-cell={returning && !anchor?.translation}>
                                <div>
                                  {cell(row)}
                                  <DialogueId id={row.id} disabled={!!editing} />
                                </div>
                                {!row.omitted && (
                                  <Icon label={l("open") + " · " + key} disabled={!!editing} run={() => visit(row)}>
                                    <ArrowUpRight />
                                  </Icon>
                                )}
                              </div>
                            </Table.Cell>
                            {language ? (
                              <Table.Cell>
                                <div className="pd-line" data-return-cell={returning && anchor?.translation}>
                                  <div>
                                    {cell(row, language)}
                                    {row.translationStatus === "missing" ? <small>{l("missing")}</small> : (
                                      <LineState type="translation" line={row.id} locale={language}
                                        remove={canEdit && page?.removeTranslation ? () => removeTranslation(row.id) : undefined}
                                        value={row.translationStatus} set={row.translation.trim() ? update : undefined} />
                                    )}
                                  </div>
                                  {!row.omitted && (
                                    <Icon
                                      label={t("pgTranslate") + " · " + key}
                                      disabled={!!editing}
                                      run={() => visit(row, language)}
                                    >
                                      <Languages />
                                    </Icon>
                                  )}
                                </div>
                              </Table.Cell>
                            ) : null}
                            <Table.Cell>
                              <LineState type="status" line={row.id} value={row.status} set={update} />
                              <LineState type="voice" line={row.id} value={row.voice} set={update} />
                            </Table.Cell>
                            <Table.Cell>
                              <bdi>{row.direction}</bdi>
                              {canEdit ? (
                                <LineAssignee line={row.id} name={row.assignee} open={manage} />
                              ) : row.assignee && (
                                <small>{t("assignee")} · {row.assignee}</small>
                              )}
                              {!!row.tags && (
                                <small>
                                  {t("tags")} · {row.tags}
                                </small>
                              )}
                            </Table.Cell>
                          </>}
                        </Table.Row>
                      )
                    })}
                  </Table.Body>
                </Table.Content>
              </Table.ScrollContainer>
            </Table>
          )}
          <footer className="row wrap" inert={!!editing}>
            <span role="status">
              {l("selected")} · {selected.size}
            </span>
            {!!rows.length && !busy && !editing && (
              <DialogueHints editable={!view || !!editColumn(view.settings, language)} />
            )}
            <span className="spacer" />
            {navigation && !busy && (
              <PageJump
                className="dialogue-jump"
                data={navigation}
                pending={!page}
                jump={(offset) => change({ offset })}
              />
            )}
            <Pagination size="sm" aria-label={t("lines")}>
              <Pagination.Summary aria-live="polite">
                {page && (page.total ? offset + 1 + "–" + (offset + rows.length) + " / " + page.total : "0")}
              </Pagination.Summary>
              <Pagination.Content>
                <Pagination.Item>
                  <Pagination.Previous
                    aria-label={l("previous")}
                    isDisabled={!page || !offset || busy}
                    onPress={() => page && change({ offset: offset - page.pageSize })}
                  >
                    <Pagination.PreviousIcon />
                  </Pagination.Previous>
                </Pagination.Item>
                <Pagination.Item>
                  <Pagination.Next
                    aria-label={l("next")}
                    isDisabled={!page || offset + rows.length >= page.total || busy}
                    onPress={() => page && change({ offset: offset + page.pageSize })}
                  >
                    <Pagination.NextIcon />
                  </Pagination.Next>
                </Pagination.Item>
              </Pagination.Content>
            </Pagination>
          </footer>
          {importing && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <TranslationImport
                close={() => showImport(false)}
                script={{
                  id, revision, refresh, denied,
                  saved: (receipt, base) => {
                    // A refreshed review may include another writer's work.
                    // Undo only the import and never cross that boundary.
                    history.current = recordEdit(historyAt(timeline, id, base), receipt)
                    showImport(false)
                    committed(receipt, base)
                  },
                }}
              />
            </Suspense>
          )}
          {workload && page && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <WorkloadDesk
                project={reportProject}
                selected={selected.size && selected.size === page.total
                  ? workloadView : selected}
                filtered={restricted ? workloadView : undefined}
                since={settings?.since}
                language={language ?? ""}
                close={() => showWorkload(false)}
                refreshScript={() => { showWorkload(false); refresh() }}
                open={(sceneId, lineId) => {
                  session.current = {
                    id, revision, scope, selected, unavailable, resumePage,
                    anchor: { id: lineId, translation: false },
                  }
                  open(sceneId, lineId)
                }}
                show={selectWorkload}
              />
            </Suspense>
          )}
          {workbook && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptWorkbook
                id={id} title={title} revision={revision} sceneId={scene?.id}
                request={request} selected={selected}
                close={() => showWorkbook(false)} refresh={refresh} denied={denied}
                saved={(receipt, target) => {
                  showWorkbook(false)
                  productionSaved(receipt, target)
                }}
              />
            </Suspense>
          )}
          {paste && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <GridPaste
                unsentEdits={unsentEdits}
                project={{ id, revision, title }}
                scope={{ ids: paste.lineIds, selected: !!selected.size, locale: language ?? "" }}
                paged={{
                  view: { query: request.query, omitted, lineFilter: request.lineFilter, production: request.production },
                  total: paste.total,
                  omitted: paste.omitted,
                  onFailure: (error) => error.code === "forbidden" ? denied() : fail(error),
                }}
                close={() => setPaste(undefined)}
                apply={async (revision, data) => {
                  const receipt = await commitScriptRevision<SavedRevision>("applyScriptPaste", {
                    id, revision, ...data, requestId: uid(),
                  })
                  const here = rows.find((row) => data.picks.includes(row.id))
                  productionSaved(receipt, here?.id ?? data.picks[0], !!data.locale)
                }}
              />
            </Suspense>
          )}
          {fields && (
            <Suspense fallback={<Spinner aria-label={t("loading")} />}>
              <ScriptLineFields
                id={id} revision={revision} target={fields} unsentEdits={unsentEdits}
                denied={denied} close={() => showFields(undefined)}
                refresh={() => {
                  const ids = fields.lineIds
                  const here = ids && (rows.find((row) => ids.includes(row.id))?.id ?? ids[0])
                  session.current = {
                    id, revision, scope, selected, unavailable, resumePage,
                    anchor: here ? { id: here, translation: false } : anchor,
                  }
                  showFields(undefined)
                  refresh()
                }}
                saved={(receipt, schema) => {
                  if (schema) {
                    const state = tools.state
                    const columns = afterFieldChange(state.settings, schema.previous, schema.next)
                    const next = { ...state, settings: { ...state.settings, ...columns } }
                    session.current = {
                      id, revision, selected, unavailable, resumePage, anchor,
                      scope: { ...scope, filter: undefined, view: next },
                    }
                    publish(receipt, true)
                  } else {
                    const ids = fields.lineIds!
                    const here = rows.find((row) => ids.includes(row.id))
                    productionSaved(receipt, here?.id ?? ids[0])
                  }
                }}
              />
            </Suspense>
          )}
          {production && (
            <ProductionEditor
              id={id}
              revision={revision}
              edit={production}
              locale={language}
              repair={editable && translationVisible ? repairTranslation : undefined}
              unsentEdits={unsentEdits}
              denied={denied}
              refresh={() => { manage(undefined); refresh() }}
              close={() => manage(undefined)}
              saved={(receipt) => {
                const target = rows.find((row) => production.lineIds.includes(row.id))
                const translated = production.action === "translation" || production.action === "removeTranslation"
                productionSaved(receipt, target?.id ?? rows[0]?.id ?? production.lineIds[0], translated)
              }}
            />
          )}
          {filtering && (
            <ScriptLineFilters
              dialogueOnly
              source={{ id, revision }}
              scene={scene}
              initial={filter}
              apply={(filter) => {
                showFilters(false)
                change({ filter })
              }}
              close={() => showFilters(false)}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
