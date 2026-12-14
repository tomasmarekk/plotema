import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react"
import { Button, Input, Pagination, Table, TextArea } from "@heroui/react"
import {
  Upload,
  History,
  ArrowUpRight,
  Check,
  ChevronDown,
  Columns3,
  Download,
  Languages,
  ListOrdered,
  Mic,
  MicOff,
  RotateCcw,
  Search,
  UserRound,
  X,
} from "lucide-react"
import { call, download } from "./api"
import {
  dialogueRows,
  editStatus,
  editText,
  filterLines,
  lineStatus,
  translation,
  updateLines,
  type DialogueRow,
  type LineColumn,
  type LineFilter,
  type LineSort,
} from "./grid"

import { failure, languages, useT, useGridLabels } from "./i18n"
import type { Block, Project, Status, Voice } from "./model"
import { Field, Icon, Menu, Popup, StatusIcon, SelectionMark } from "./ui"
import "./production.css"

interface ProductionProps {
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

const pageSize = 40
const statuses = ["draft", "review", "final"] as const
const voices = ["pending", "recorded", "pickup"] as const
const initialFilter: LineFilter = { query: "", speaker: "", status: "", voice: "", locale: "" }
const VoiceIcon = { pending: MicOff, recorded: Mic, pickup: RotateCcw }
const optional = ["listener", "assignee", "tags"] as const
type ExtraColumn = (typeof optional)[number]

// Keep a draft in the active cell. Re-sorting or filtering on each keystroke
// would move the insertion point or remove the row before the edit is done.
function CellEditor({
  text,
  label,
  finish,
}: {
  text: string
  label: string
  finish: (value: string, step?: number) => void
}) {
  const ref = useRef<HTMLTextAreaElement>(null)
  const closed = useRef(false)
  useLayoutEffect(() => {
    const node = ref.current!
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
    const blur = () => node.blur()
    window.addEventListener("blur", blur)
    return () => window.removeEventListener("blur", blur)
  }, [])
  function commit(value: string, step = 0) {
    if (closed.current) return
    closed.current = true
    finish(value, step)
  }
  function key(e: KeyboardEvent<HTMLTextAreaElement>) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.currentTarget.blur()
      return
    }
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    if (e.key === "Escape") {
      e.preventDefault()
      commit(text)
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
      onFocus={(e) => e.stopPropagation()}
      onBlur={(e) => commit(e.currentTarget.value)}
      onKeyDown={key}
    />
  )
}

export function Production(props: ProductionProps) {
  return <DialogueTable key={props.project.id + "/" + (props.compact ? props.sceneId : "")} {...props} />
}

function DialogueTable({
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
  const viewport = useRef<HTMLDivElement>(null)
  const [filter, setFilter] = useState(initialFilter)
  const [sort, setSort] = useState<LineSort>()
  const [page, setPage] = useState(0)
  const [checked, check] = useState<Set<string>>(new Set())
  const [editing, edit] = useState<string>()
  const [assign, setAssign] = useState<string>()
  const [columns, show] = useState<ExtraColumn[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const { locale } = filter
  const scope = compact ? sceneId : undefined
  const lines = useMemo(() => dialogueRows(project, scope), [project, scope])
  const rows = useMemo(() => filterLines(lines, filter, sort), [lines, filter, sort])
  const selectedRows = useMemo(
    () => (checked.size ? rows.filter((row) => checked.has(row.id)) : []),
    [rows, checked],
  )
  const lastPage = Math.max(0, Math.ceil(rows.length / pageSize) - 1)
  const start = Math.min(page, lastPage) * pageSize
  const visible = rows.slice(start, start + pageSize)
  const marked = visible.filter((row) => checked.has(row.id)).length
  const activeFilters = !!(filter.query || filter.speaker || filter.status || filter.voice)

  // Follow selection from the outline or script without overriding deliberate
  // page changes. Navigation and bulk selection are independent.
  useLayoutEffect(() => {
    const index = rows.findIndex((row) => row.id === selected)
    if (index < 0) return
    setPage(Math.floor(index / pageSize))
    const frame = requestAnimationFrame(() => {
      viewport.current?.querySelector('[data-current-line="true"]')?.scrollIntoView({ block: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [selected])
  useLayoutEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [start, filter, sort])

  function reset(next: Partial<LineFilter>) {
    setFilter({ ...filter, ...next })
    setPage(0)
    check(new Set())
    edit(undefined)
    if (next.locale !== undefined) setSort(undefined)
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
    update(selectedRows, apply)
    check(new Set())
  }
  function begin(row: DialogueRow) {
    select(row.scene.id, row.id)
    edit(row.id)
  }
  function finish(row: DialogueRow, value: string, step = 0) {
    update([row], (b) => editText(b, value, locale))
    const next = step ? rows[rows.indexOf(row) + step] : null
    if (next) begin(next)
    else edit(undefined)
  }
  function shortcuts(e: KeyboardEvent<HTMLDivElement>) {
    if ((e.target as HTMLElement).closest("textarea,input")) return
    const id = (e.target as HTMLElement).closest<HTMLElement>("[data-line-id]")?.dataset.lineId
    const row = visible.find((r) => r.id === id)
    if (!row) return
    if (e.key === "F2") begin(row)
    else if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) open(row.scene.id, row.id)
    else if (e.key === " " && !(e.target as HTMLElement).closest("button"))
      toggle([row], !checked.has(row.id))
    else return
    e.preventDefault()
    e.stopPropagation()
  }
  async function exportCsv() {
    const lineIds = (selectedRows.length ? selectedRows : rows).map((r) => r.id)
    setBusy(true)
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
      setBusy(false)
    }
  }

  const header: Record<LineColumn, string> = {
    id: "ID",
    scene: t("scene"),
    speaker: t("speakerLabel"),
    text: locale ? l("source") : t("text"),
    translation: languages[locale],
    status: t("status"),
    voice: t("voice"),
    listener: t("listener"),
    assignee: t("assignee"),
    tags: t("tags"),
  }
  const fields: LineColumn[] = ["id"]
  if (!compact) fields.push("scene")
  fields.push("speaker", "text")
  if (locale) fields.push("translation")
  fields.push("status")
  if (!locale) fields.push("voice")
  fields.push(...columns)

  const statusItems = statuses.map((id) => ({
    id,
    label: t(id),
    icon: (
      <span aria-hidden>
        <StatusIcon status={id} />
      </span>
    ),
  }))
  const voiceItems = voices.map((id) => {
    const Glyph = VoiceIcon[id]
    return { id, label: t(id), icon: <Glyph size={14} /> }
  })
  const all = { id: "*", label: t("all") }
  const speakers = useMemo(() => {
    const names = new Set<string>(),
      duplicates = new Set<string>()
    for (const c of project.characters) {
      if (names.has(c.name)) duplicates.add(c.name)
      names.add(c.name)
    }
    return project.characters.map((c) => ({
      id: c.id,
      label: c.name + (duplicates.has(c.name) ? " · " + c.id : ""),
    }))
  }, [project.characters])

  function cell(row: DialogueRow, key: LineColumn) {
    const { block, id } = row,
      meta = block.meta
    switch (key) {
      case "id":
        return <code title={id}>{id.length > 10 ? id.slice(0, 3) + "…" + id.slice(-5) : id}</code>
      case "scene":
        return (
          <span className="pg-clip" title={row.scene.title}>
            {String(row.sceneIndex + 1).padStart(2, "0")} · {row.scene.title}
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
        const label = l("editHint") + " · " + id
        if (editing === id)
          return <CellEditor label={label} text={text} finish={(value, step) => finish(row, value, step)} />
        return (
          <Button variant="ghost" className="pg-text" onPress={() => begin(row)} aria-label={label}>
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
            label={t("status") + " · " + id}
            items={statusItems}
            style="pg-state"
            select={(v) => update([row], (b) => editStatus(b, v as Status, locale))}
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
            label={l("sourceVoice") + " · " + id}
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
        const value = key === "listener" ? row.listener?.name : meta?.[key]
        return (
          <span className="pg-clip" title={value}>
            {value || "—"}
          </span>
        )
      }
    }
  }
  const selection = selectedRows.length
  const exportLabel = (selection ? l("exportSelected") : l("exportAll")) + " · " + (selection || rows.length)
  return (
    <div className={"production-grid" + (compact ? " pg-compact" : "")} aria-label={t("dialogue")}>
      <div className="pg-toolbar">
        {!compact && <strong>{t("dialogue")}</strong>}
        <div className="pg-query">
          <Search size={14} />
          <Input
            aria-label={l("search")}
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
          style={"pg-filter" + (filter.speaker ? " on" : "")}
          items={[all, ...speakers]}
          select={(v) => reset({ speaker: v === "*" ? "" : v })}
        >
          <UserRound />
          <span className="pg-clip">
            {speakers.find((s) => s.id === filter.speaker)?.label ?? t("speakerLabel")}
          </span>
          <ChevronDown />
        </Menu>
        <Menu
          label={l("filterHint") + " · " + t("status")}
          style={"pg-filter" + (filter.status ? " on" : "")}
          items={
            locale ? [all, ...statusItems, { id: "missing", label: l("missing") }] : [all, ...statusItems]
          }
          select={(v) => reset({ status: v === "*" ? "" : (v as LineFilter["status"]) })}
        >
          <span className="pg-clip">
            {filter.status === "missing" ? l("missing") : t(filter.status || "status")}
          </span>
          <ChevronDown />
        </Menu>
        {!locale && (
          <Menu
            label={l("filterHint") + " · " + t("voice")}
            style={"pg-filter" + (filter.voice ? " on" : "")}
            items={[all, ...voiceItems]}
            select={(v) => reset({ voice: v === "*" ? "" : (v as Voice) })}
          >
            <span className="pg-clip">{t(filter.voice || "voice")}</span>
            <ChevronDown />
          </Menu>
        )}
        {activeFilters && (
          <Icon label={l("clear")} run={() => reset({ ...initialFilter, locale })}>
            <X />
          </Icon>
        )}
        <span className="spacer" />
        {sort && (
          <Icon label={l("order")} run={() => setSort(undefined)}>
            <ListOrdered />
          </Icon>
        )}
        {!compact && (
          <Menu
            label={t("translation")}
            style={"pg-filter" + (locale ? " on" : "")}
            items={[
              { id: "*", label: l("source") },
              ...Object.entries(languages).map(([id, label]) => ({ id, label })),
            ]}
            select={(v) => reset({ locale: v === "*" ? "" : v, voice: "", status: "" })}
          >
            <Languages />
            <span className="pg-clip">{locale ? languages[locale] : l("source")}</span>
            <ChevronDown />
          </Menu>
        )}
        <Menu
          label={l("columns")}
          style="pg-filter pg-icon"
          items={optional.map((id) => ({
            id,
            label: t(id),
            icon: columns.includes(id) ? <Check size={14} /> : null,
          }))}
          select={(id) =>
            show(optional.filter((k) => (k === id ? !columns.includes(k) : columns.includes(k))))
          }
        >
          <Columns3 />
        </Menu>
        {!compact && (
          <Icon label={t("translations")} run={translations}>
            <Upload />
          </Icon>
        )}
        <Button
          size="sm"
          variant="ghost"
          aria-label={t("recOpen")}
          isDisabled={!rows.length || busy}
          onPress={() =>
            record(
              (selection ? selectedRows : rows).map((row) => row.id),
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
          isDisabled={!rows.length || busy}
          onPress={() => void exportCsv()}
        >
          <Download />
          <span title={exportLabel}>CSV · {selection || rows.length}</span>
        </Button>
      </div>
      {!!selection && (
        <div className="pg-toolbar pg-bulk">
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
          {!selectedRows.some((r) => lineStatus(r, locale) === "missing") && (
            <Menu
              label={t("status")}
              items={statusItems}
              style="pg-filter"
              select={(v) => bulk((b) => editStatus(b, v as Status, locale))}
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
          <Button size="sm" variant="ghost" onPress={() => setAssign("")}>
            <UserRound />
            {t("assignee")}
          </Button>
        </div>
      )}
      {error && (
        <div className="pg-error" role="alert">
          {error}
          <Icon label={t("close")} run={() => setError("")}>
            <X />
          </Icon>
        </div>
      )}
      <Table variant="secondary" className="pg-table">
        <Table.ScrollContainer
          ref={viewport}
          className="pg-scroll"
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
            aria-label={t("dialogue")}
            sortDescriptor={sort}
            style={{ minWidth: (locale ? 763 : compact ? 589 : 669) + columns.length * 102 }}
            onSortChange={(v) => {
              setPage(0)
              setSort(v as LineSort)
            }}
            onRowAction={(id) => {
              const row = visible.find((r) => r.id === id)
              if (row) select(row.scene.id, row.id)
            }}
          >
            <Table.Header>
              <Table.Column className="pg-mark" id="mark" aria-label={l("selectPage")}>
                <SelectionMark
                  label={l("selectPage")}
                  checked={!!marked && marked === visible.length}
                  partial={!!marked && marked < visible.length}
                  set={(v) => toggle(visible, v)}
                />
              </Table.Column>
              {fields.map((key) => (
                <Table.Column
                  key={key}
                  id={key}
                  isRowHeader={key === "speaker"}
                  allowsSorting
                  className={"pg-col-" + key}
                >
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection}>
                      <span className="pg-clip" title={header[key]}>
                        {header[key]}
                      </span>
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
              ))}
              <Table.Column id="history" className="pg-history" aria-label={t("revLine")} />
              <Table.Column id="open" className="pg-open" aria-label={l("open")} />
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
                  data-current-line={selected === row.id}
                  data-marked={checked.has(row.id)}
                >
                  <Table.Cell className="pg-mark">
                    <SelectionMark
                      label={l("lineId") + " · " + row.id}
                      checked={checked.has(row.id)}
                      set={(v) => toggle([row], v)}
                    />
                  </Table.Cell>
                  {fields.map((key) => (
                    <Table.Cell key={key} className={"pg-col-" + key}>
                      {cell(row, key)}
                    </Table.Cell>
                  ))}
                  <Table.Cell className="pg-history">
                    <Button
                      isIconOnly
                      size="sm"
                      variant="ghost"
                      aria-label={t("revLine") + " · " + row.id}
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
            {!compact && (
              <span className="pg-hint">
                <kbd>F2</kbd> {l("editHint")} <kbd>Ctrl ↵</kbd> {l("open")}
              </span>
            )}
          </Table.Footer>
        )}
      </Table>
      {assign !== undefined && (
        <Popup
          title={t("assignee") + " · " + selection}
          close={() => setAssign(undefined)}
          submit={() => {
            bulk((b) => ({ ...b, meta: { ...b.meta, assignee: assign.trim() } }))
            if (!columns.includes("assignee")) show([...columns, "assignee"])
            setAssign(undefined)
          }}
        >
          <Field label={t("name")} focus value={assign} change={setAssign} hint={t("none")} />
        </Popup>
      )}
    </div>
  )
}
