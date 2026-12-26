import {
  useId,
  useLayoutEffect,
  lazy,
  Suspense,
  useContext,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type RefObject,
} from "react"
import { Button, Input, Pagination, Table, TextArea, Spinner } from "@heroui/react"
import {
  Upload,
  History,
  ArrowUpRight,
  ListFilter,
  Bookmark,
  Settings2,
  ArrowDownWideNarrow,
  FileSpreadsheet,
  ClipboardPaste,
  ChartNoAxesColumn,
  Radio,
  Save,
  PencilLine,
  Pin,
  ChevronDown,
  Columns3,
  Download,
  Languages,
  ListOrdered,
  Mic,
  RotateCcw,
  Search,
  Trash2,
  UserRound,
  X,
} from "lucide-react"
import { DialogueHints, DialogueId, TranslationRemoval, useDialogueItems, VoiceIcon } from "./DialogueCells"
import { call, download } from "./api"
import { formatIssue, placeholderProblem, type Check } from "./localization"
import {
  dialogueRows,
  editStatus,
  editText,
  lineStatus,
  translation,
  updateLines,
  type DialogueRow,
  type LineColumn,
  type LineFilter,
  type LineSort,
} from "./grid"

import {
  freshView,
  initialFilter,
  changeLanguage,
  catalog,
  viewRows,
  validSettings,
  sameView,
  pinnedFirst,
  defaultColumn,
  afterFieldChange,
  type ViewSettings,
  type ViewState,
} from "./dialogueView"
import { useDialogueCheckpoint } from "./useDialogueCheckpoint"
import { CommandStrip } from "./CommandStrip"
import { ArrangeColumns, FilterLines, SortLines } from "./ViewOptions"
import { DialogueViews, LineReport } from "./DialogueViews"
import { LineFields, EditLineValues } from "./LineFields.tsx"
import { lineValueLabel, valueOfField } from "./lineFields"
import { Language, failure, languages, useT, useGridLabels } from "./i18n"
import { sceneLabel, type Block, type Project, type Status, type Voice } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import { Field, Icon, Menu, PageJump, Popup, StatusIcon, SelectionMark } from "./ui"
import { AlternateButton, AlternateContext } from "./AlternateLinks"
import { dialoguePageSize as pageSize } from "./dialogueHandoff"
import { DialogueSelectionWarning } from "./DialogueSelectionWarning"
import "./production.css"
import "./dialogueViews.css"

const WorkloadDesk = lazy(() => import("./WorkloadDesk"))

// Select the line in the scroll container's capture handler, but keep the
// grid from moving focus back to the row when a control is focused directly.
function keepCellFocus(event: FocusEvent) {
  event.stopPropagation()
}

function focusTextCell(event: FocusEvent) {
  keepCellFocus(event)
  // F2 can start from another column. Native focus can leave part of the
  // editor clipped, including the caret or the focus ring on return.
  event.currentTarget.closest("td")?.scrollIntoView({ block: "nearest", inline: "nearest" })
}

export type SheetSession = {
  projectId: string
  view: ViewState
  checked: Set<string>
  selected: string
  page: number
  anchor?: string
  includeOmitted?: boolean
  transferred?: boolean
}

interface ProductionProps {
  flush: () => Promise<Project>
  workload: boolean
  workbook: (ids: string[], selected: boolean) => void
  pasteRows: (scope: import("./GridPaste").Scope) => void
  responses: (lineIds: string[]) => void
  toggleWorkload: (visible: boolean) => void
  session?: RefObject<SheetSession | undefined>
  unsentEdits?: UnsentEdits
  lineHistory: (id: string, locale?: string) => void
  record: (ids: string[], locale: string, speaker: string) => void
  translations: () => void
  project: Project
  sceneId: string
  selected: string
  compact: boolean
  select: (sceneId: string, blockId: string) => void
  open: (sceneId: string, blockId: string) => void
  change: (project: Project, key?: string) => void
}

type Panel = "layout" | "filters" | "sort" | "schema" | "views" | "save" | "report" | "removeTranslation"
type CellSelection = { ids: Set<string>; initial?: string }

// Keep a draft in the active cell. Re-sorting or filtering on each keystroke
// would move the insertion point or remove the row before the edit is done.
function CellEditor({
  id,
  text,
  label,
  unsentEdits,
  draft,
  finish,
}: {
  id: string
  text: string
  label: string
  unsentEdits?: UnsentEdits
  draft: (value: string) => string
  finish: (value: string, step?: number) => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const alternates = useContext(AlternateContext)
  const closed = useRef(false)
  useLayoutEffect(() => {
    const node = ref.current!
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
    const blur = () => node.blur()
    window.addEventListener("blur", blur)
    return () => window.removeEventListener("blur", blur)
  }, [])
  useLayoutEffect(() => {
    if (!unsentEdits) return
    // Access can change while this uncontrolled field still owns the edit.
    const node = ref.current!
    const read = () => closed.current || node.value === text ? "" : draft(node.value)
    const previous = unsentEdits.current
    unsentEdits.current = read
    return () => {
      if (unsentEdits.current === read) unsentEdits.current = previous
    }
  }, [unsentEdits, text, draft])
  function commit(value: string, step?: number) {
    if (closed.current) return
    closed.current = true
    finish(value, step)
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (
      alternates &&
      !e.nativeEvent.isComposing &&
      (e.ctrlKey || e.metaKey) &&
      e.shiftKey &&
      !e.altKey &&
      e.key.toLowerCase() === "l"
    ) {
      e.preventDefault()
      e.stopPropagation()
      // Commit the draft first. A sort or filter may move the row on blur.
      e.currentTarget.blur()
      requestAnimationFrame(() => alternates.open(id))
      return
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.currentTarget.blur()
      return
    }
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    if (e.key === "Escape") {
      e.preventDefault()
      commit(text, 0)
    } else if ((e.key === "Enter" && !e.shiftKey) || e.key === "Tab") {
      e.preventDefault()
      commit(e.currentTarget.value, e.shiftKey ? -1 : 1)
    }
  }
  return (
    <TextArea
      ref={ref}
      dir="auto"
      aria-label={label}
      rows={2}
      defaultValue={text}
      onFocus={focusTextCell}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={key}
    />
  )
}

export function Production(props: ProductionProps) {
  return <DialogueTable key={props.project.id + "/" + (props.compact ? props.sceneId : "")} {...props} />
}

function DialogueTable({
  flush,
  workload,
  toggleWorkload,
  workbook,
  pasteRows,
  responses,
  session,
  unsentEdits,
  lineHistory,
  record,
  translations,
  project,
  sceneId,
  selected,
  compact,
  select,
  open,
  change,
}: ProductionProps) {
  const t = useT(),
    l = useGridLabels()
  const modifiedHint = useId()
  const filterHint = useId()
  const workloadHint = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const language = useContext(Language)
  const alternates = useContext(AlternateContext)
  const [saved] = useState(() => session?.current?.projectId === project.id ? session.current : undefined)
  const [view, setView] = useState<ViewState>(() => saved?.view ?? { settings: freshView(compact) })
  const { current, settings: filter } = view
  const { locale, sorts, groups, since } = filter
  const sort = sorts[0]
  const [panel, present] = useState<Panel>()
  const [cells, setCells] = useState<CellSelection>()
  const { changed, ready: compared, error: loadError, reload } = useDialogueCheckpoint(project, since)
  const [room, resize] = useState(0)
  useLayoutEffect(() => {
    const area = viewport.current!
    const observer = new ResizeObserver(() => resize(area.clientWidth))
    observer.observe(area)
    return () => observer.disconnect()
  }, [])
  const defs = useMemo(
    () =>
      catalog(project, locale, t, {
        source: l("source"),
        target: languages[locale] ?? locale,
        missing: l("missing"),
      }),
    [project.scenes, project.characters, project.lineFields, language, locale],
  )
  const ready = !!validSettings(filter, defs)
  const modified = useMemo(
    () => !sameView(filter, current?.settings ?? view.preset?.settings ?? freshView(compact)),
    [filter, current, view.preset, compact],
  )
  const [page, setPage] = useState(saved?.page ?? 0)
  const [includeOmitted, include] = useState(saved?.includeOmitted ?? true)
  const [checked, check] = useState(() => saved?.checked ?? new Set<string>())
  const [editing, edit] = useState<string>()
  const [assign, setAssign] = useState<string>()
  const [error, setError] = useState("")
  const [approvalError, setApprovalError] = useState<{ message: string; lineId?: string }>()
  const [exporting, setExporting] = useState(false)
  const [checking, setChecking] = useState(false)
  const busy = exporting || checking
  const approval = useRef<AbortController | undefined>(undefined)
  // Never apply a check to a newer draft, a different language or selection.
  // Desktop commands can still finish after a cancellation.
  useLayoutEffect(() => {
    setApprovalError(undefined)
    return () => approval.current?.abort()
  }, [project, view, checked, includeOmitted, editing])
  const scope = compact ? sceneId : undefined
  const lines = useMemo(() => dialogueRows(project, scope), [project, scope])
  const hasOmissions = useMemo(() => lines.some((row) => row.scene.omitted), [lines])
  const rows = useMemo(() => {
    const source = includeOmitted ? lines : lines.filter((row) => !row.scene.omitted)
    return viewRows(source, filter, defs, changed)
  }, [lines, filter, defs, changed, includeOmitted])
  const selectedRows = useMemo(
    () => (checked.size ? rows.filter((row) => checked.has(row.id)) : []),
    [rows, checked],
  )
  const loaded = ready && compared
  const missing = checked.size - selectedRows.length
  const blocked = !loaded || !!missing
  const removal = useMemo(() => {
    if (panel !== "removeTranslation" || !locale) return
    let approved = 0, changed = 0, omitted = 0
    const scenes = new Set<string>()
    for (const { block, scene } of selectedRows) {
      if (scene.omitted) {
        omitted++
        continue
      }
      const target = translation(block, locale)
      if (!target?.text) continue
      changed++
      if (target.status === "final") approved++
      scenes.add(scene.id)
    }
    return { selected: checked.size, changed, approved, omitted, scenes: scenes.size }
  }, [panel, locale, selectedRows, checked.size])
  // A checked line can disappear on edit or while the table is closed. A
  // partial or empty selection must never silently become all matching lines.
  const targets = checked.size ? selectedRows : rows
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1)
  const start = Math.min(page, lastPage) * pageSize
  const visible = rows.slice(start, start + pageSize)
  const marked = visible.filter((row) => checked.has(row.id)).length
  const activeFilters = !!(
    !includeOmitted ||
    filter.query ||
    filter.speaker ||
    filter.status ||
    filter.voice ||
    groups.length ||
    since
  )

  // Deliberate paging can leave the script cursor on a different page.
  // Keep the first visible line in that case, but follow a new script cursor.
  const anchor = visible.some((r) => r.id === selected) ? selected : visible[0]?.id
  useLayoutEffect(() => {
    if (!session) return
    session.current = {
      projectId: project.id,
      view,
      checked,
      selected,
      page: loaded ? start / pageSize : page,
      includeOmitted,
      anchor: loaded ? anchor : session.current?.anchor,
    }
  }, [session, project.id, view, checked, selected, loaded, start, page, anchor, includeOmitted])
  const followed = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    if (!loaded || followed.current === selected) return
    const returning = followed.current === undefined && saved && (saved.transferred || saved.selected === selected)
    followed.current = selected
    const target = returning ? saved.anchor : selected
    if (!target) return
    const index = rows.findIndex((row) => row.id === target)
    if (index < 0) return
    setPage(Math.floor(index / pageSize))
    const frame = requestAnimationFrame(() => {
      const row = viewport.current?.querySelector(`[data-line-id="${CSS.escape(target)}"]`)
      row?.scrollIntoView({ block: "nearest", inline: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [selected, loaded, saved, rows])
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [start, filter, sort])

  function close() {
    present(undefined)
  }
  function apply(next: ViewState) {
    setView(next)
    setPage(0)
    edit(undefined)
    close()
  }
  function patch(data: Partial<ViewSettings>) {
    apply({ ...view, settings: { ...filter, ...data } })
  }
  function reset(next: Partial<LineFilter>) {
    const settings = next.locale !== undefined ? changeLanguage(filter, next.locale) : filter
    apply({ ...view, settings: { ...settings, ...next } })
  }
  function selectWorkload(matches: string[], target: string) {
    if (!matches.length) return
    const ids = new Set(matches)
    const keep = target === locale && rows.filter((row) => ids.has(row.id)).length === ids.size
    let result = rows
    // Keep an existing view if every selected line is visible. Otherwise
    // remove limiting filters and retain the user's chosen column layout.
    if (!keep) {
      const base = ready ? { ...filter, ...initialFilter, locale, since: undefined, groups: [] } : freshView()
      const settings = changeLanguage(base, target)
      const catalogForLocale = catalog(project, target, t, {
        source: l("source"),
        target: languages[target] ?? target,
        missing: l("missing"),
      })
      include(true)
      result = viewRows(lines, settings, catalogForLocale)
      apply({ ...view, settings })
    }
    const place = result.findIndex((row) => ids.has(row.id))
    check(ids)
    setPage(Math.max(0, Math.floor(place / pageSize)))
    const first = result[place] ?? lines.find((line) => line.id === matches[0])
    if (first) select(first.scene.id, first.id)
    toggleWorkload(false)
  }
  function schema(next: Project) {
    patch(afterFieldChange(filter, project.lineFields ?? [], next.lineFields ?? []))
    change(next)
  }
  function toggleSort(next: LineSort) {
    patch({ sorts: [next, ...sorts.filter((s) => s.column !== next.column)].slice(0, 4) })
  }
  function toggle(batch: DialogueRow[], mark: boolean) {
    const ids = new Set(checked)
    for (const row of batch)
      if (mark) ids.add(row.id)
      else ids.delete(row.id)
    check(ids)
  }
  function update(batch: DialogueRow[], apply: (b: Block) => Block) {
    const next = updateLines(project, new Set(batch.map((row) => row.id)), apply)
    if (next !== project) change(next)
  }
  function bulk(apply: (b: Block) => Block) {
    if (blocked) return
    update(selectedRows, apply)
    check(new Set())
  }
  async function setStatus(status: Status, row?: DialogueRow) {
    if (!row && blocked) return
    if (status !== "final") approval.current?.abort()
    const batch = row ? [row] : selectedRows
    if (locale && status === "final") {
      if (busy || !batch.length) return
      setError("")
      const visible = /[^\p{White_Space}\p{Cc}]/u
      for (const { id, scene, block } of batch) {
        const problem = scene.omitted ? "spOmitted"
          : !visible.test(block.text) ? "lfEmptyText"
          : !visible.test(translation(block, locale)?.text ?? "") ? "tmMissing" : undefined
        if (problem) {
          setApprovalError({ message: [t(problem), id, t("pdBlocked")].join(" · ") })
          return
        }
      }
      const request = new AbortController()
      approval.current = request
      setChecking(true)
      setApprovalError(undefined)
      try {
        const units = batch.map(({ id }) => ({ kind: "block", id }))
        const result = await call<Check>("localizationCheck", { project, locale, units }, request.signal)
        if (request.signal.aborted) return
        const issue = result.issues.find(formatIssue)
        if (issue) {
          setApprovalError({
            message: [t("pdVariables"), issue.id, placeholderProblem(issue, t)].join(" · "),
            lineId: issue.id,
          })
          return
        }
        if (result.truncated !== false || result.checked !== units.length) {
          setApprovalError({ message: t("locWarning") })
          return
        }
      } catch (err) {
        if (!request.signal.aborted) setApprovalError({ message: failure(t, err) })
        return
      } finally {
        approval.current = undefined
        setChecking(false)
      }
    }
    const apply = (block: Block) => editStatus(block, status, locale)
    if (row) update(batch, apply)
    else bulk(apply)
  }
  function begin(row: DialogueRow) {
    select(row.scene.id, row.id)
    edit(row.id)
  }
  function finish(row: DialogueRow, value: string, step?: number) {
    update([row], (b) => editText(b, value, locale))
    const next = step ? rows[rows.indexOf(row) + step] : null
    if (next) return begin(next)
    edit(undefined)
    // The grid remounts the button after updating its collection. Only restore
    // keyboard focus if blur or another interaction has not moved it elsewhere.
    if (step === undefined) return
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return
      const cell = `[data-line-id="${CSS.escape(row.id)}"] .pg-text`
      viewport.current?.querySelector<HTMLButtonElement>(cell)?.focus()
    })
  }
  function shortcuts(e: KeyboardEvent<HTMLDivElement>) {
    const target = e.target as HTMLElement
    // The grid can restore focus to the row before the checkbox receives
    // keyup. Handle Space on the row marker in the same step as on a cell.
    const marker = e.key === " " && target.matches('.pg-mark input[type="checkbox"]')
    if (!marker && target.closest("textarea,input")) return
    const id = target.closest<HTMLElement>("[data-line-id]")?.dataset.lineId
    const row = visible.find((r) => r.id === id)
    if (!row) return
    if (e.key === "F2" && fields.includes(locale ? "translation" : "text")) begin(row)
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) open(row.scene.id, row.id)
    else if (e.key === " " && !target.closest("button")) {
      if (!e.repeat) toggle([row], !checked.has(row.id))
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  async function exportCsv() {
    if (blocked || !targets.length) return
    const lineIds = targets.map((r) => r.id)
    setExporting(true)
    setApprovalError(undefined)
    setError("")
    try {
      const csv = await call<string>("export", {
        project,
        format: "csv",
        lineIds,
        locale: locale || undefined,
      })
      await download([project.title, t("dialogue"), locale].filter(Boolean).join(" - "), "csv", csv)
    } catch (err) {
      setError(failure(t, err))
    } finally {
      setExporting(false)
    }
  }

  const cols = pinnedFirst(filter.columns).filter((c) => defs.has(c.id))
  // The accessibility tree needs a row header even when a saved view's
  // last column was removed. The stale view stays empty until repaired.
  if (!cols.length) cols.push(defaultColumn("text"))
  const fields = cols.map((c) => c.id)
  const repairIndex = approvalError?.lineId && fields.includes("translation")
    ? rows.findIndex((row) => row.id === approvalError.lineId)
    : -1
  const minWidth = cols.reduce((sum, c) => sum + c.width, (alternates ? 4 : 3) * 33)
  const widths = new Map<LineColumn, number>(cols.map((c) => [c.id, c.width]))
  // Assign spare space to the writing area. Fixed pixel offsets let pinned
  // columns line up under their headings, even after a sidebar resize.
  const expand = cols.filter((c) => !c.pinned && ["text", "translation"].includes(c.id))
  const stretch = expand.length ? expand : cols.slice(-1)
  let extra = Math.max(room - minWidth, 0)
  stretch.forEach(({ id, width }, i) => {
    const add = Math.floor(extra / (stretch.length - i))
    widths.set(id, width + add)
    extra -= add
  })
  const offsets = new Map<LineColumn, number>()
  let left = 33
  for (const col of cols) {
    if (!col.pinned || left + col.width > room - 150) break
    offsets.set(col.id, left)
    left += col.width
  }
  const sticky = offsets.size ? " pg-fixed" : ""
  const style = (key: LineColumn) => ({ width: widths.get(key), left: offsets.get(key) })
  const colClass = (key: LineColumn) =>
    "pg-col-" + (key.startsWith("field/") ? "custom" : key) + (offsets.has(key) ? " pg-fixed" : "")
  const hint =
    groups.reduce((n, g) => n + g.rules.length, 0) +
    [filter.query, filter.speaker, filter.voice, filter.status, since].filter(Boolean).length
  const data = { settings: filter, defs, close }
  const { statusItems: statuses, voiceItems } = useDialogueItems()
  const statusItems = busy && locale
    ? statuses.map((item) => ({ ...item, disabled: item.id === "final" }))
    : statuses
  const all = { id: "*", label: t("all") }
  const speakers = [...defs.get("speaker")!.options!].map(([id, label]) => ({ id, label }))
  function cell(row: DialogueRow, key: LineColumn) {
    const { block, id } = row,
      meta = block.meta
    const cellName = (value: string, field: string) => [value, field, id].filter(Boolean).join(" · ")
    switch (key) {
      case "id":
        return <DialogueId id={id} />
      case "scene":
        return (
          <span className="pg-clip" title={row.scene.title}>
            {sceneLabel(row.scene, row.sceneIndex)} · {row.scene.title}
          </span>
        )
      case "speaker":
        return (
          <span className="pg-person">
            <i style={{ background: row.speaker?.color }} />
            <span className="pg-clip" title={row.speaker?.name}>
              {row.speaker?.name || "—"}
            </span>
          </span>
        )
      case "text":
      case "translation": {
        const text = key === "text" ? block.text : (translation(block, locale)?.text ?? "")
        if (locale && key === "text")
          return (
            <span dir="auto" className="pg-clip" title={text}>
              {text || "—"}
            </span>
          )
        if (editing === id)
          return (
            <CellEditor
              id={id}
              label={l("editHint") + " · " + id}
              text={text}
              unsentEdits={unsentEdits}
              draft={(value) => JSON.stringify({
                id: project.id, revision: project.revision, sceneId: row.scene.id, lineId: id,
                locale: locale || undefined, text: value,
              }, null, 2)}
              finish={(value, step) => finish(row, value, step)}
            />
          )
        return (
          <Button
            variant="ghost"
            className="pg-text"
            onPress={() => begin(row)}
            aria-label={cellName(text, l("editHint"))}
            onFocus={focusTextCell}
          >
            <span dir="auto" className="pg-clip" title={text || l("editHint")}>
              {text || "—"}
            </span>
          </Button>
        )
      }
      case "status": {
        const status = lineStatus(row, locale)
        if (status === "missing")
          return (
            <span className="pg-clip" title={l("missing")}>
              {l("missing")}
            </span>
          )
        return (
          <Menu
            label={cellName(t(status), t("status"))}
            onFocus={keepCellFocus}
            items={statusItems}
            style="pg-state"
            select={(v) => void setStatus(v as Status, row)}
          >
            <StatusIcon status={status} />
            <span className="pg-clip" title={t(status)}>
              {t(status)}
            </span>
          </Menu>
        )
      }
      case "voice": {
        const voice = meta?.voice ?? "pending",
          Glyph = VoiceIcon[voice]
        return (
          <Menu
            label={cellName(t(voice), l("sourceVoice"))}
            onFocus={keepCellFocus}
            items={voiceItems}
            style={"pg-state pg-" + voice}
            select={(v) => update([row], (b) => ({ ...b, meta: { ...b.meta, voice: v as Voice } }))}
          >
            <Glyph />
            <span className="pg-clip" title={t(voice)}>
              {t(voice)}
            </span>
          </Menu>
        )
      }
      default: {
        const field = defs.get(key)?.field
        if (field) {
          const value = lineValueLabel(field, valueOfField(block, field.id), t)
          return (
            <Button
              variant="ghost"
              aria-label={cellName(value, field.name)}
              onFocus={keepCellFocus}
              onPress={() => setCells({ ids: new Set([id]), initial: field.id })}
            >
              <span className="pg-clip" title={value} dir="auto">
                {value || "—"}
              </span>
            </Button>
          )
        }
        const value =
          key === "listener" ? row.listener?.name : meta?.[key as "direction" | "tags" | "assignee"]
        return (
          <span className="pg-clip" title={value}>
            {value || "—"}
          </span>
        )
      }
    }
  }
  const selection = checked.size
  const csvLabel = "CSV · " + (selection || rows.length)
  const exportLabel = (selection ? l("exportSelected") : l("exportAll")) + " · " + csvLabel
  const viewLabel = current?.name ?? t(view.preset?.label ?? "dvBase")
  const speakerLabel = speakers.find((s) => s.id === filter.speaker)?.label
  const statusLabel = filter.status === "missing" ? l("missing") : filter.status && t(filter.status)
  const voiceLabel = filter.voice && t(filter.voice)
  const languageLabel = locale ? (languages[locale] ?? locale) : l("source")
  return (
    <div className={"production-grid" + (compact ? " pg-compact" : "")} role="group" aria-label={t("dialogue")}>
      {!compact && (
        <CommandStrip className="pg-toolbar dv-toolbar">
          <Button
            size="sm"
            variant="tertiary"
            className="dv-current"
            aria-label={t("dvViews") + " · " + viewLabel}
            aria-describedby={modified ? modifiedHint : undefined}
            onPress={() => present("views")}
          >
            <Bookmark />
            <span className="pg-clip" title={current?.name}>
              {viewLabel}
            </span>
            {modified && (
              <>
                <i aria-hidden title={t("dvModified")} />
                <span hidden id={modifiedHint}>{t("dvModified")}</span>
              </>
            )}
            <ChevronDown />
          </Button>
          <Icon label={t("dvSaveAs")} disabled={!ready} run={() => present("save")}>
            <Save />
          </Icon>
          {modified && (
            <Icon label={t("dvReset")} run={() => apply({ settings: freshView() })}>
              <RotateCcw />
            </Icon>
          )}
          <i className="dv-divider" />
          <Button
            size="sm"
            variant="ghost"
            aria-describedby={filterHint}
            className={hint ? "on" : ""}
            onPress={() => present("filters")}
          >
            <ListFilter />
            <span hidden id={filterHint}>{t("dvAdvanced")}</span>
            {t("filter")}
            {hint ? " · " + hint : ""}
            {since ? "  #" + since : ""}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className={sorts.length ? "on" : ""}
            onPress={() => present("sort")}
          >
            <ArrowDownWideNarrow />
            {t("dvSort")}
            {sorts.length ? " · " + sorts.length : ""}
          </Button>
          <Button size="sm" variant="ghost" aria-label={t("dvLayout")} onPress={() => present("layout")}>
            <Columns3 />
            {l("columns")}
          </Button>
          <Button size="sm" variant="ghost" aria-label={t("lfManage")} onPress={() => present("schema")}>
            <Settings2 />
            {t("lfManage")}
          </Button>
          <span className="spacer" />
          <Button
            size="sm"
            variant="ghost"
            aria-describedby={workloadHint}
            isDisabled={busy || blocked}
            onPress={() => toggleWorkload(true)}
          >
            <ChartNoAxesColumn />
            <span hidden id={workloadHint}>{t("wlTitle")}</span>
            {t("wlShort")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isDisabled={busy || blocked}
            onPress={() =>
              workbook(
                targets.map((r) => r.id),
                !!selection,
              )
            }
          >
            <FileSpreadsheet />
            {t("xrTitle")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            isDisabled={busy || blocked || !targets.length}
            onPress={() =>
              pasteRows({
                ids: targets.map((r) => r.id),
                selected: !!selection,
                locale,
              })
            }
          >
            <ClipboardPaste />
            {t("gpTitle")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            aria-label={t("dvReport")}
            isDisabled={busy || blocked || !targets.length}
            onPress={() => present("report")}
          >
            <Download />
            {t("dvReport")}
          </Button>
        </CommandStrip>
      )}
      <CommandStrip>
        <div className="pg-query">
          <Search size={14} />
          <Input
            aria-label={l("search")}
            maxLength={256}
            value={filter.query}
            placeholder={l("search")}
            onChange={(e) => reset({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.stopPropagation()
                reset({ query: "" })
              }
            }}
          />
        </div>
        <Menu
          label={l("filterHint") + " · " + t("speakerLabel")}
          valueLabel={speakerLabel}
          style={"pg-filter" + (filter.speaker ? " on" : "")}
          items={[all, ...speakers]}
          select={(v) => reset({ speaker: v === "*" ? "" : v })}
        >
          <UserRound />
          <span className="pg-clip">
            {speakerLabel ?? t("speakerLabel")}
          </span>
          <ChevronDown />
        </Menu>
        <Menu
          label={l("filterHint") + " · " + t("status")}
          valueLabel={statusLabel}
          style={"pg-filter" + (filter.status ? " on" : "")}
          items={
            locale ? [all, ...statusItems, { id: "missing", label: l("missing") }] : [all, ...statusItems]
          }
          select={(v) => reset({ status: v === "*" ? "" : (v as LineFilter["status"]) })}
        >
          <span className="pg-clip">
            {statusLabel || t("status")}
          </span>
          <ChevronDown />
        </Menu>
        {!locale && (
          <Menu
            label={l("filterHint") + " · " + t("voice")}
            valueLabel={voiceLabel}
            style={"pg-filter" + (filter.voice ? " on" : "")}
            items={[all, ...voiceItems]}
            select={(v) => reset({ voice: v === "*" ? "" : (v as Voice) })}
          >
            <span className="pg-clip">{voiceLabel || t("voice")}</span>
            <ChevronDown />
          </Menu>
        )}
        {!compact && (hasOmissions || !includeOmitted) && (
          <SelectionMark
            caption
            label={t("cbOmitted")}
            checked={includeOmitted}
            set={(value) => {
              include(value)
              setPage(0)
            }}
          />
        )}
        {activeFilters && (
          <Icon
            label={l("clear")}
            run={() => {
              include(true)
              patch({ ...initialFilter, locale, groups: [], since: undefined })
            }}
          >
            <X />
          </Icon>
        )}
        <span className="spacer" />
        {sort && (
          <Icon label={l("order")} run={() => patch({ sorts: [] })}>
            <ListOrdered />
          </Icon>
        )}
        {!compact && (
          <Menu
            label={t("translation")}
            valueLabel={languageLabel}
            style={"pg-filter" + (locale ? " on" : "")}
            items={[
              { id: "*", label: l("source") },
              ...Object.entries(languages).map(([id, label]) => ({ id, label })),
            ]}
            select={(v) => reset({ locale: v === "*" ? "" : v, voice: "", status: "" })}
          >
            {checking ? <Spinner size="sm" aria-label={t("loading")} /> : <Languages />}
            <span className="pg-clip">{languageLabel}</span>
            <ChevronDown />
          </Menu>
        )}
        {compact && (
          <Icon label={l("columns")} run={() => present("layout")}>
            <Columns3 />
          </Icon>
        )}
        {!compact && (
          <Icon label={t("translations")} run={translations}>
            <Upload />
          </Icon>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("recOpen")}
          isDisabled={busy || blocked || !targets.length}
          onPress={() =>
            record(
              targets.map((row) => row.id),
              locale,
              filter.speaker,
            )
          }
        >
          <Mic />
          <span>{t("recordings")}</span>
        </Button>
        <Button
          size="sm"
          variant="tertiary"
          className="pg-csv"
          aria-label={exportLabel}
          isDisabled={busy || blocked || !targets.length}
          onPress={() => void exportCsv()}
        >
          <Download />
          <span title={exportLabel}>{csvLabel}</span>
        </Button>
      </CommandStrip>
      {loaded && missing > 0 && (
        <DialogueSelectionWarning
          count={selection}
          missing={missing}
          clear={() => check(new Set())}
          remove={() => check(new Set(selectedRows.map((row) => row.id)))}
        />
      )}
      {!!selection && !blocked && (
        <CommandStrip className="pg-toolbar pg-bulk">
          <Icon label={t("clear")} run={() => check(new Set())}>
            <X />
          </Icon>
          <strong>
            {l("selected")} · {selection}
          </strong>
          {rows.length > visible.length && selection < rows.length && (
            <Button size="sm" variant="ghost" onPress={() => toggle(rows, true)}>
              {l("selectAll")} ({rows.length})
            </Button>
          )}
          <span className="spacer" />
          <Icon
            label={t("rsLink")}
            disabled={busy || selection > 500}
            run={() => responses(selectedRows.map((r) => r.id))}
          >
            <Radio />
          </Icon>
          {!selectedRows.some((r) => lineStatus(r, locale) === "missing") && (
            <Menu
              label={t("status")}
              items={statusItems}
              style="pg-filter"
              select={(v) => void setStatus(v as Status)}
            >
              {t("status")} <ChevronDown />
            </Menu>
          )}
          {!locale && (
            <Menu
              label={t("voice")}
              items={voiceItems}
              style="pg-filter"
              select={(v) => bulk((b) => ({ ...b, meta: { ...b.meta, voice: v as Voice } }))}
            >
              {t("voice")} <ChevronDown />
            </Menu>
          )}
          {locale && (
            <Icon label={t("pdRemove") + " · " + locale} disabled={busy || !!editing} run={() => present("removeTranslation")}>
              <Trash2 />
            </Icon>
          )}
          {!!project.lineFields?.length && (
            <Button
              size="sm"
              variant="ghost"
              onPress={() => setCells({ ids: new Set(selectedRows.map((r) => r.id)) })}
            >
              <PencilLine />
              {t("lfEdit")}
            </Button>
          )}
          <Button size="sm" variant="ghost" onPress={() => setAssign("")}>
            <UserRound />
            {t("assignee")}
          </Button>
        </CommandStrip>
      )}
      {!ready && (
        <div className="pg-error" role="alert">
          {t("dvStale")}
          <Button size="sm" variant="ghost" onPress={() => apply({ settings: freshView(compact) })}>
            {t("dvReset")}
          </Button>
        </div>
      )}
      {!!since && !compared && (
        <div className="pg-error" role="status">
          {loadError ? failure(t, loadError) : t("loading")}
          {!!loadError && (
            <Button size="sm" variant="ghost" onPress={reload}>
              {t("retry")}
            </Button>
          )}
        </div>
      )}
      {(error || approvalError) && (
        <div className="pg-error pg-alert" role="alert">
          <span className="spacer">{error || approvalError?.message}</span>
          {repairIndex >= 0 && (
            <Button
              size="sm"
              variant="ghost"
              aria-label={l("editHint") + " · " + rows[repairIndex].id}
              onPress={() => {
                setPage(Math.floor(repairIndex / pageSize))
                begin(rows[repairIndex])
              }}
            >
              <PencilLine />
              {l("editHint")}
            </Button>
          )}
          <Icon label={t("close")} run={() => error ? setError("") : setApprovalError(undefined)}>
            <X />
          </Icon>
        </div>
      )}
      <Table variant="secondary" className="pg-table">
        <Table.ScrollContainer
          ref={viewport}
          className="pg-scroll"
          style={{ scrollPaddingLeft: left }}
          onKeyDownCapture={shortcuts}
          onFocusCapture={(e) => {
            const id = (e.target as HTMLElement).closest<HTMLElement>("[data-line-id]")?.dataset.lineId
            const line = visible.find((row) => row.id === id)
            if (line && line.id !== selected) select(line.scene.id, line.id)
          }}
        >
          {/* Reset React Aria's row-position focus restoration when Tab moves editing to another page. */}
          <Table.Content
            key={start}
            keyboardNavigationBehavior="arrow"
            aria-label={t("dialogue")}
            sortDescriptor={sort}
            style={{ minWidth }}
            onSortChange={(v) => toggleSort(v as LineSort)}
            onRowAction={(id) => {
              const row = visible.find((r) => r.id === id)
              if (row) select(row.scene.id, row.id)
            }}
          >
            <Table.Header>
              <Table.Column
                className={"pg-mark" + sticky}
                style={{ left: 0 }}
                id="mark"
                aria-label={l("selectPage")}
              >
                <span onFocus={keepCellFocus}>
                  <SelectionMark
                    label={l("selectPage")}
                    checked={!!marked && marked === visible.length}
                    partial={!!marked && marked < visible.length}
                    set={(v) => toggle(visible, v)}
                  />
                </span>
              </Table.Column>
              {fields.map((key) => (
                <Table.Column
                  key={key}
                  id={key}
                  isRowHeader={key === (fields.includes("speaker") ? "speaker" : fields[0])}
                  allowsSorting
                  style={style(key)}
                  className={colClass(key)}
                >
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection}>
                      {offsets.has(key) && <Pin aria-label={t("dvPin")} size={11} />}
                      <span className="pg-clip" title={defs.get(key)?.name}>
                        {defs.get(key)?.name}
                      </span>
                      {sorts.length > 1 &&
                        sorts.map(
                          (s, i) =>
                            s.column === key && (
                              <small key={i}>
                                {i + 1}
                                {i ? (s.direction === "ascending" ? "↑" : "↓") : ""}
                              </small>
                            ),
                        )}
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
              ))}
              {alternates && (
                <Table.Column id="alternates" className="pg-alternate">
                  <span className="sr-only">{t(locale ? "altSource" : "altTitle")}</span>
                </Table.Column>
              )}
              <Table.Column id="history" className="pg-history">
                <span className="sr-only">{t("revLine")}</span>
              </Table.Column>
              <Table.Column id="open" className="pg-open">
                <span className="sr-only">{l("open")}</span>
              </Table.Column>
            </Table.Header>
            <Table.Body
              renderEmptyState={() => (
                <div className="pg-empty">{lines.length ? t("noResults") : l("empty")}</div>
              )}
            >
              {visible.map((row) => (
                <Table.Row
                  key={row.id}
                  id={row.id}
                  textValue={row.block.text}
                  data-line-id={row.id}
                  data-alt-id={row.id}
                  data-current-line={selected === row.id}
                  data-marked={checked.has(row.id)}
                >
                  <Table.Cell className={"pg-mark" + sticky} style={{ left: 0 }}>
                    <span onFocus={keepCellFocus}>
                      <SelectionMark
                        label={l("lineId") + " · " + row.id}
                        checked={checked.has(row.id)}
                        set={(v) => toggle([row], v)}
                      />
                    </span>
                  </Table.Cell>
                  {fields.map((key) => (
                    <Table.Cell key={key} style={style(key)} className={colClass(key)}>
                      {cell(row, key)}
                    </Table.Cell>
                  ))}
                  {alternates && (
                    <Table.Cell className="pg-alternate">
                      <AlternateButton id={row.id} place="grid" localized={!!locale} />
                    </Table.Cell>
                  )}
                  <Table.Cell className="pg-history">
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      aria-label={t("revLine") + " · " + row.id}
                      onFocus={keepCellFocus}
                      onPress={() => lineHistory(row.id, locale)}
                    >
                      <History />
                    </Button>
                  </Table.Cell>
                  <Table.Cell className="pg-open">
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      aria-label={l("open") + " · " + row.id}
                      onFocus={keepCellFocus}
                      onPress={() => open(row.scene.id, row.id)}
                    >
                      <ArrowUpRight />
                    </Button>
                  </Table.Cell>
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
        {(!compact || lastPage > 0) && (
          <Table.Footer>
            <Pagination size="sm" aria-label={t("lines")}>
              <Pagination.Summary aria-live="polite">
                {rows.length ? start + 1 : 0}–{start + visible.length} / {rows.length} {t("lines")}
              </Pagination.Summary>
              {lastPage > 0 && (
                <Pagination.Content>
                  <Pagination.Item>
                    <Pagination.Previous
                      aria-label={l("previous")}
                      isDisabled={!start}
                      onPress={() => setPage(start / pageSize - 1)}
                    >
                      <Pagination.PreviousIcon />
                    </Pagination.Previous>
                  </Pagination.Item>
                  <Pagination.Item>
                    <Pagination.Next
                      aria-label={l("next")}
                      isDisabled={page >= lastPage}
                      onPress={() => setPage(start / pageSize + 1)}
                    >
                      <Pagination.NextIcon />
                    </Pagination.Next>
                  </Pagination.Item>
                </Pagination.Content>
              )}
            </Pagination>
            <PageJump
              className="dialogue-jump"
              data={{ total: rows.length, offset: start, pageSize }}
              jump={(offset) => setPage(offset / pageSize)}
            />
            {!compact && <DialogueHints />}
          </Table.Footer>
        )}
      </Table>
      {workload &&
        (!loaded ? (
          <Popup title={t("wlTitle")} close={() => toggleWorkload(false)}>
            <div role="status">
              {!ready ? t("dvStale") : loadError ? failure(t, loadError) : t("loading")}
            </div>
            {ready && !!loadError && (
              <Button size="sm" variant="ghost" onPress={reload}>
                {t("retry")}
              </Button>
            )}
          </Popup>
        ) : missing ? (
          <Popup title={t("wlTitle")} close={() => toggleWorkload(false)}>
            <p role="alert">{t(selection === missing ? "pdNoneAvailable" : "pdUnavailable")}</p>
          </Popup>
        ) : (
          <Suspense fallback={<Spinner size="sm" />}>
            <WorkloadDesk
              project={project}
              selected={selectedRows}
              filtered={activeFilters ? rows : undefined}
              since={since}
              language={locale}
              flush={flush}
              close={() => toggleWorkload(false)}
              open={open}
              show={selectWorkload}
            />
          </Suspense>
        ))}
      {panel === "layout" && <ArrangeColumns {...data} compact={compact} apply={patch} />}
      {panel === "sort" && <SortLines {...data} apply={patch} />}
      {panel === "filters" && <FilterLines {...data} id={project.id} apply={patch} />}
      {(panel === "views" || panel === "save") && (
        <DialogueViews
          id={project.id}
          state={view}
          valid={ready}
          close={close}
          apply={apply}
          saveAs={panel === "save"}
        />
      )}
      {panel === "report" && !blocked && (
        <LineReport {...data} project={project} rows={targets} />
      )}
      {panel === "schema" && <LineFields project={project} change={schema} close={close} />}
      {cells && (
        <EditLineValues
          project={project}
          {...cells}
          change={(next) => {
            change(next)
            check(new Set())
          }}
          close={() => setCells(undefined)}
        />
      )}
      {removal && (
        <Popup
          title={[t("pdRemove"), locale, selection].join(" · ")}
          close={close}
          danger
          button={t("delete")}
          disabled={blocked || busy || !removal.changed || !!removal.omitted}
          submit={() => {
            bulk((block) => editText(block, "", locale))
            close()
          }}
        >
          {blocked ? <p role="alert">{t("pdUnavailable")}</p> : <TranslationRemoval {...removal} />}
        </Popup>
      )}
      {assign !== undefined && (
        <Popup
          title={t("assignee") + " · " + selection}
          close={() => setAssign(undefined)}
          submit={() => {
            bulk((b) => ({ ...b, meta: { ...b.meta, assignee: assign.trim() } }))
            if (!fields.includes("assignee")) patch({ columns: [...cols, defaultColumn("assignee")] })
            setAssign(undefined)
          }}
        >
          <Field label={t("name")} focus value={assign} change={setAssign} hint={t("none")} />
        </Popup>
      )}
    </div>
  )
}
