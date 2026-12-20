import { Button, Input, Pagination, Spinner, Table, TextArea } from "@heroui/react"
import {
  ArrowLeft,
  ArrowDownWideNarrow,
  BookmarkPlus,
  SlidersHorizontal,
  ArrowUpRight,
  Check,
  Columns3,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Download,
  FileUp,
  ListFilter,
  PaintBucket,
  Plus,
  Undo2,
  X,
} from "lucide-react"
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { failure, useGridLabels, useT } from "./i18n"
import { Icon, Menu, Popup, SelectionMark } from "./ui"
import { Portrait } from "./CastPortrait"
import { WorldSearch } from "./WorldLinks"
import { Windowed } from "./Windowed"
import type { Asset } from "./model"
import type { Credits } from "./castModel"
import {
  type Column,
  type Order,
  type ApplySheet,
  type CastData,
  type CastCell,
  type CastTotals,
  type Counts,
  fields,
  cell,
  customColumns,
  label,
  matching,
  type CastSettings,
  type CastView,
  castCounts,
  countFor,
  freshCast,
  layoutFits,
  measures,
  properties,
  validCastView,
  setCell,
} from "./castSheetModel"
import { SheetBatch, type Batch } from "./SheetBatch"
import { CastViews } from "./CastViews"
import { sameView } from "./dialogueView"
import "./castSheet.css"

type Props<T extends CastData> = {
  project: T
  session: React.RefObject<CastView | undefined>
  selected: string
  assets: Map<string, Asset>
  credits?: Map<string, Credits>
  flush: () => Promise<T>
  change: (next: T, key?: string) => void
  editing?: (cell?: CastCell) => void
  apply: ApplySheet<T>
  undo: () => void
  close: () => void
  open: (id: string) => void
}

function Columns({
  project,
  settings,
  apply,
  close,
}: {
  project: CastData
  settings: CastSettings
  apply: (v: Column[]) => void
  close: () => void
}) {
  const t = useT()
  const shown = settings.columns
  const [chosen, set] = useState(shown)
  const [extra, add] = useState<Column[]>(shown.filter((c) => c.startsWith("field:")))
  const [name, type] = useState("")
  const [q, filter] = useState("")
  const custom = useMemo(
    () => [...new Set([...extra, ...customColumns(project.characters)])],
    [project.characters, extra],
  )
  const key = ("field:" + name.trim()) as Column
  const matches = [...(Object.keys(fields) as Column[]), ...custom].filter((k) =>
    label(k, t).toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()),
  )
  const fits = layoutFits(settings, chosen)
  const canAdd =
    name.trim() &&
    !custom.includes(key) &&
    new TextEncoder().encode(name.trim()).length <= 240 &&
    !/[\p{Cc}]/u.test(name) &&
    chosen.length < 23
  return (
    <Popup
      wide
      title={t("dvLayout")}
      close={close}
      submit={() => apply(chosen)}
      disabled={!fits || !chosen.length || chosen.length > 23 || !!name.trim()}
    >
      {!fits && <p role="alert">{t("cvKeep")}</p>}
      <div className="cw-layout">
        <div>
          <WorldSearch label={t("filter")} value={q} update={filter} />
          <div className="cw-options">
            <Windowed items={matches} size={12} label={t("dvColumn")} key={q}>
              {(k) => (
                <div key={k} className="row">
                  <SelectionMark
                    caption
                    checked={chosen.includes(k)}
                    label={label(k, t)}
                    set={(v) => set(v ? [...chosen, k] : chosen.filter((c) => c !== k))}
                  />
                  {k.startsWith("field:") && <small>{t("castFields")}</small>}
                </div>
              )}
            </Windowed>
          </div>
          <div className="row">
            <Input
              aria-label={t("castFields")}
              placeholder={t("castFields")}
              value={name}
              onChange={(e) => type(e.target.value)}
            />
            <Icon
              label={t("gpAdd")}
              disabled={!canAdd}
              run={() => {
                add([...extra, key])
                set([...chosen, key])
                type("")
                filter("")
              }}
            >
              <Plus />
            </Icon>
          </div>
        </div>
        <div className="cw-ordered">
          <strong>
            {t("dvLayout")} · {chosen.length} / 23
          </strong>
          {chosen.map((k, i) => {
            const shift = (to: number) => {
              const copy = [...chosen]
              copy.splice(i, 1)
              copy.splice(to, 0, k)
              set(copy)
            }
            const labeled = (action: string) => action + " · " + label(k, t)
            return (
              <div key={k} className="row">
                <small>{String.fromCharCode(i + 65)}</small>
                <span className="ellipsis">{label(k, t)}</span>
                <span className="spacer" />
                <Icon label={labeled("←")} disabled={!i} run={() => shift(i - 1)}>
                  <ChevronLeft />
                </Icon>
                <Icon label={labeled("→")} disabled={i === chosen.length - 1} run={() => shift(i + 1)}>
                  <ChevronRight />
                </Icon>
                <Icon label={labeled(t("gpRemove"))} run={() => set(chosen.filter((c) => c !== k))}>
                  <X />
                </Icon>
              </div>
            )
          })}
        </div>
      </div>
    </Popup>
  )
}
const size = 40
function width(k: Column) {
  if (k === "age") return 94
  if (k === "gender") return 132
  if (["voice", "description", "notes", "backstory", "personality", "goals", "arc", "conflict"].includes(k))
    return 350
  return 200
}

// Profile changes leave production totals intact. Keep the current scope
// across table saves, but never filter another storyline with stale counts.
function useCounts(
  { id, revision }: CastData,
  credits: Map<string, Credits> | undefined,
  story: string,
  needed: boolean,
  words: boolean,
) {
  const local = useMemo(() => credits && castCounts(credits, story, words), [credits, story, words])
  const [remote, set] = useState<{ story: string; counts?: Counts; error?: unknown }>()
  const current = remote?.story === story ? remote : undefined
  useEffect(() => {
    if (credits || !needed || current) return
    const task = new AbortController()
    void call<Record<string, CastTotals>>("scriptCastCounts", { id, revision, story }, task.signal).then(
      (rows) => {
        if (!task.signal.aborted) set({ story, counts: new Map(Object.entries(rows)) })
      },
      (error) => {
        if (!task.signal.aborted) set({ story, error })
      },
    )
    return () => task.abort()
  }, [credits, id, revision, story, needed, current])
  return {
    counts: local ?? current?.counts,
    error: needed && current?.error,
    retry: () => set(undefined),
  }
}

export function CastSheet<T extends CastData>({
  session,
  project,
  selected,
  assets,
  credits,
  flush,
  change,
  editing,
  apply,
  undo,
  close,
  open,
}: Props<T>) {
  const t = useT(),
    l = useGridLabels()
  const [state, setState] = useState<CastView>(() => session.current ?? { settings: freshCast() })
  const { current, preset, settings } = state
  const viewName = current?.name ?? (preset && t(preset.label))
  const { columns, query, story, missing, sorts, groups } = settings
  const valid = validCastView(settings, project)
  const baseline = current?.settings ?? preset?.settings
  const modified = !!baseline && !sameView(settings, baseline)
  const [panel, present] = useState<"layout" | "filters" | "sort" | "views" | "save">()
  const metrics = measures(settings)
  const measuring = valid && (!!story || !!metrics.length)
  const { counts, error, retry } = useCounts(
    project,
    credits,
    story,
    measuring || (valid && panel === "filters"),
    metrics.includes("count:words"),
  )
  const waiting = measuring && !counts
  const options = properties(columns, t)
  const rules = groups.reduce((n, g) => n + g.rules.length, 0)
  useLayoutEffect(() => {
    session.current = state
  }, [session, state])
  const [marked, choose] = useState(new Set<string>())
  const [batch, request] = useState<Batch>()
  const [receipt, report] = useState<{ saved: T; count: number }>()
  const [cursor, go] = useState({ id: selected, col: columns[0] })
  const modifiedHint = useId()
  const filterHint = useId()
  const view = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const rows = useMemo(
    () => (valid && !waiting ? matching(project.characters, counts ?? new Map(), settings) : []),
    [project.characters, counts, settings, valid, waiting],
  )
  const [page, turn] = useState(() =>
    Math.max(0, Math.floor(rows.findIndex((c) => c.id === selected) / size)),
  )
  const last = Math.max(0, Math.ceil(rows.length / size) - 1)
  const start = Math.min(last, page) * size
  const visible = rows.slice(start, start + size)
  const person = visible.find((c) => c.id === cursor.id) ?? visible[0]
  const col = columns.includes(cursor.col) ? cursor.col : columns[0]
  const value = person ? cell(person, col) : null
  const selectedRows = rows.filter((c) => marked.has(c.id))
  // Editing a cell can remove the last marked row from a live filter.
  // Never expand that empty selection to the remaining cast.
  const scope = marked.size ? selectedRows : rows
  const hidden = marked.size - selectedRows.length
  const index = rows.indexOf(person)
  const selectedStory = project.storylines?.find((s) => s.id === story)
  function markRow(id: string, checked: boolean) {
    const next = new Set(marked)
    if (checked) next.add(id)
    else next.delete(id)
    choose(next)
  }
  function update(next: CastView) {
    setState(next)
    present(undefined)
    if (sameView(settings, next.settings)) return
    if (!sameView({ ...settings, sorts: [] }, { ...next.settings, sorts: [] })) choose(new Set())
    turn(0)
    if (view.current) view.current.scrollLeft = 0
  }
  function patch(values: Partial<CastSettings>) {
    update({ ...state, settings: { ...settings, ...values } })
  }
  function paste(id: string, column: Column, text?: string) {
    const from = Math.max(
      0,
      scope.findIndex((c) => c.id === id),
    )
    if (scope.length)
      request({
        kind: "paste",
        rows: scope.slice(from),
        cols: columns.slice(columns.indexOf(column)),
        active: column,
        text,
      })
  }
  useLayoutEffect(() => {
    if (view.current) view.current.scrollTop = 0
  }, [start, settings])
  const [writing, type] = useState<{ id: string; col: Column; original: string; text: string }>()
  useLayoutEffect(() => {
    editing?.(
      writing && writing.text !== writing.original
        ? { id: writing.id, column: writing.col, value: writing.text }
        : undefined,
    )
  }, [writing, editing])
  useLayoutEffect(() => {
    if (!writing) return
    const frame = requestAnimationFrame(() => {
      view.current
        ?.querySelector('[data-cw][data-active="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" })
    })
    return () => cancelAnimationFrame(frame)
  }, [writing?.id, writing?.col])
  function finish() {
    if (!writing) return
    if (writing.text !== writing.original) change(setCell(project, writing.id, writing.col, writing.text))
    type(undefined)
  }
  // An edit may change the next row's page or filter out a Tab target.
  // Resolve its identity against the updated rows before accepting input.
  const [pending, seek] = useState<typeof cursor>()
  useLayoutEffect(() => {
    if (!pending) return
    const position = rows.findIndex((c) => c.id === pending.id)
    if (position >= 0 && (position < start || position >= start + size)) {
      turn(Math.floor(position / size))
      return
    }
    seek(undefined)
    if (pending.id !== person?.id || pending.col !== col || value === null) return
    field.current?.focus()
    field.current?.select()
  }, [pending, rows, start, person, col, value])
  function focus(id: string, k: Column) {
    const next = { id, col: k }
    go(next)
    seek(next)
  }
  function move(step: number) {
    const i = index * columns.length + columns.indexOf(col) + step
    if (i < 0 || i >= rows.length * columns.length) return
    const n = Math.floor(i / columns.length)
    focus(rows[n].id, columns[i % columns.length])
  }
  return (
    <section
      className="cw-desk"
      aria-label={t("cwTable")}
      onKeyDownCapture={(e) => {
        // A grid can move focus from the checkbox to its row between key
        // down and key up. Treat both as one press on the same record.
        if (e.key !== " " || e.ctrlKey || e.altKey || e.metaKey) return
        const target = e.target as HTMLElement
        const row = target.closest<HTMLElement>("[data-cw-row]")
        if (!row || (target !== row && !target.closest("td:first-child"))) return
        e.preventDefault()
        e.stopPropagation()
        const id = row.dataset.cwRow!
        if (!e.repeat) markRow(id, !marked.has(id))
      }}
      onFocusCapture={(e) => {
        const el = e.target.closest<HTMLElement>("[data-cw]")
        if (el && !writing) go({ id: el.dataset.cw!, col: el.dataset.field as Column })
      }}
      onPasteCapture={(e) => {
        const el = (e.target as HTMLElement).closest<HTMLElement>("[data-cw]")
        const raw = e.clipboardData.getData("text/plain")
        if (
          e.target === field.current &&
          person &&
          raw.includes("\t") &&
          writing?.text === writing?.original
        ) {
          e.preventDefault()
          e.stopPropagation()
          paste(person.id, col, raw)
        } else if (el && raw) {
          e.preventDefault()
          e.stopPropagation()
          paste(el.dataset.cw!, el.dataset.field as Column, raw)
        }
      }}
    >
      <header className="cw-head row wrap">
        <Icon label={t("back")} run={close}>
          <ArrowLeft />
        </Icon>
        <h2>{t("cwTable")}</h2>
        <span className="ordinal">
          {rows.length} / {project.characters.length}
        </span>
        <Button
          size="sm"
          className="dv-current"
          aria-label={viewName ? t("dvViews") + " · " + viewName : t("dvViews")}
          aria-describedby={modified ? modifiedHint : undefined}
          variant="ghost"
          onPress={() => present("views")}
        >
          <span className="ellipsis" title={viewName}>
            {viewName ?? t("dvViews")}
          </span>
          {modified && (
            <>
              <i aria-hidden title={t("dvModified")} />
              <span hidden id={modifiedHint}>
                {t("dvModified")}
              </span>
            </>
          )}
          <ChevronDown />
        </Button>
        <Icon label={t("dvSaveAs")} disabled={!valid} run={() => present("save")}>
          <BookmarkPlus />
        </Icon>
        <span className="spacer" />
        <Button
          size="sm"
          variant="tertiary"
          onPress={() => request({ kind: "workbook", rows: [], cols: columns, active: col })}
        >
          <FileUp />
          {t("import")} XLSX
        </Button>
        <Button
          size="sm"
          variant="secondary"
          isDisabled={!scope.length}
          onPress={() => request({ kind: "export", rows: scope, cols: columns, active: col })}
        >
          <Download />
          {t("export")} · {scope.length}
        </Button>
      </header>
      <div className="cw-tools row wrap">
        <WorldSearch
          label={t("castSearch")}
          value={query}
          update={(q) => patch({ query: Array.from(q).slice(0, 256).join("") })}
        />
        {(!!project.storylines?.length || !!story) && (
          <Menu
            label={t("storylines")}
            valueLabel={selectedStory?.title ?? story}
            items={[
              { id: "*", label: t("all") },
              ...(project.storylines ?? []).map((s) => ({ id: s.id, label: s.title })),
            ]}
            select={(id) => {
              patch({ story: id === "*" ? "" : id })
            }}
          >
            <span className="ellipsis">{selectedStory?.title ?? (story ? story : t("storylines"))}</span>
            <ChevronDown />
          </Menu>
        )}
        <Menu
          label={t("cwMissing")}
          valueLabel={missing && label(missing, t)}
          items={[{ id: "*", label: t("all") }, ...columns.map((id) => ({ id, label: label(id, t) }))]}
          select={(id) => {
            patch({ missing: id === "*" ? "" : (id as Column) })
          }}
        >
          <ListFilter />
          <span className="ellipsis">
            {missing ? t("cwMissing") + " · " + label(missing, t) : t("cwMissing")}
          </span>
          <ChevronDown />
        </Menu>
        <Button
          size="sm"
          aria-describedby={filterHint}
          variant={rules ? "secondary" : "ghost"}
          onPress={() => present("filters")}
        >
          <SlidersHorizontal />
          <span hidden id={filterHint}>
            {t("dvAdvanced")}
          </span>
          {t("filter")}
          {rules ? " · " + rules : ""}
        </Button>
        {(story || missing || query || rules > 0) && (
          <Icon
            label={t("ctClear")}
            run={() => {
              patch({ query: "", story: "", missing: "", groups: [] })
            }}
          >
            <X />
          </Icon>
        )}
        <span className="spacer" />
        <Button size="sm" variant={sorts.length ? "secondary" : "ghost"} onPress={() => present("sort")}>
          <ArrowDownWideNarrow />
          {t("dvSort")}
          {sorts.length ? " · " + sorts.length : ""}
        </Button>
        <Button size="sm" variant="ghost" onPress={() => present("layout")}>
          <Columns3 />
          {t("dvLayout")}
        </Button>
      </div>
      {!!error && (
        <div className="cw-outside row" role="alert">
          {failure(t, error)}
          <Button size="sm" variant="ghost" onPress={retry}>
            {t("retry")}
          </Button>
        </div>
      )}
      {(!valid || (hidden > 0 && !waiting)) && (
        <div className="cw-outside row" role="status">
          {!valid ? t("dvStale") : t("cvHidden") + " · " + hidden}
          <Button
            size="sm"
            variant="ghost"
            onPress={() => (!valid ? update({ settings: freshCast() }) : choose(new Set()))}
          >
            {t(!valid ? "dvReset" : "cbClear")}
          </Button>
        </div>
      )}
      <div className="cw-bar">
        <div className="cw-cellname">
          <strong>{person ? String.fromCharCode(columns.indexOf(col) + 65) + (index + 1) : "—"}</strong>
          <span className="ellipsis">{label(col, t)}</span>
        </div>
        <TextArea
          ref={field}
          rows={1}
          aria-label={t("cwEdit")}
          disabled={value === null}
          dir="auto"
          placeholder={value === null ? (person ? t("cwAmbiguous") : "") : t("cwEdit")}
          value={writing?.text ?? value ?? ""}
          onFocus={() => {
            if (person && value !== null) type({ id: person.id, col, original: value, text: value })
          }}
          onChange={(e) => {
            if (person && value !== null) type({ id: person.id, col, original: value, text: e.target.value })
          }}
          onBlur={finish}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
              e.preventDefault()
              e.stopPropagation()
              e.currentTarget.blur()
              void flush().catch(() => {})
              return
            }
            if (e.key === "Escape") {
              e.preventDefault()
              e.stopPropagation()
              type(undefined)
              requestAnimationFrame(() => field.current?.blur())
            } else if (
              (e.key === "Enter" && !e.shiftKey) ||
              (e.key === "Tab" && !!writing && writing.original !== writing.text)
            ) {
              e.preventDefault()
              e.stopPropagation()
              e.currentTarget.blur()
              move(e.key === "Tab" ? (e.shiftKey ? -1 : 1) : columns.length)
            }
          }}
        />
        <Button
          size="sm"
          variant="ghost"
          isDisabled={!person || !scope.length}
          onPress={() => paste(person.id, col)}
        >
          <ClipboardPaste />
          {t("cwPaste")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          isDisabled={!scope.length}
          onPress={() => request({ kind: "fill", rows: scope, cols: columns, active: col })}
        >
          <PaintBucket />
          {t("cwFill")} · {scope.length}
        </Button>
      </div>
      {receipt && receipt.saved === project && (
        <div role="status" className="cw-saved row">
          <Check />
          {t("cwSaved")} · {receipt.count}
          <Button variant="ghost" size="sm" onPress={() => undo()}>
            <Undo2 />
            {t("undo")}
          </Button>
          <span className="spacer" />
          <Icon label={t("close")} run={() => report(undefined)}>
            <X />
          </Icon>
        </div>
      )}
      <Table variant="secondary" className="cw-grid">
        {/* The table's roving focus can redirect Space to its first row on
            entry. The across-pages control has its own stop before the grid. */}
        <div className="cw-mark-all">
          <SelectionMark
            label={t("cwMarked")}
            checked={!!rows.length && selectedRows.length === rows.length}
            partial={!!selectedRows.length && selectedRows.length < rows.length}
            set={(v) => choose(new Set(v ? rows.map((c) => c.id) : []))}
          />
        </div>
        <Table.ScrollContainer ref={view}>
          <Table.Content
            aria-label={t("cwTable")}
            key={JSON.stringify([metrics, columns])}
            style={{ minWidth: 236 + metrics.length * 116 + columns.reduce((n, k) => n + width(k), 0) }}
            sortDescriptor={sorts[0]}
            onSortChange={(v) => {
              patch({ sorts: [v as Order] })
            }}
          >
            <Table.Header>
              <Table.Column id="check" textValue={t("cwMarked")} aria-label={t("takeSelected")}>
                <span aria-hidden="true" />
              </Table.Column>
              <Table.Column id="name" isRowHeader allowsSorting>
                {({ sortDirection }) => (
                  <Table.SortableColumnHeader sortDirection={sortDirection}>
                    {t("character")}
                  </Table.SortableColumnHeader>
                )}
              </Table.Column>
              {metrics.map((k) => (
                <Table.Column key={k} id={k} allowsSorting style={{ width: 116 }} className="cw-metric">
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection}>
                      <span className="ellipsis" title={options.get(k)}>
                        {options.get(k)}
                      </span>
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
              ))}
              {columns.map((k, i) => (
                <Table.Column key={k} id={k} allowsSorting style={{ width: width(k) }}>
                  {({ sortDirection }) => (
                    <Table.SortableColumnHeader sortDirection={sortDirection}>
                      <small>{String.fromCharCode(i + 65)}</small>
                      <span className="ellipsis" title={label(k, t)}>
                        {label(k, t)}
                      </span>
                    </Table.SortableColumnHeader>
                  )}
                </Table.Column>
              ))}
            </Table.Header>
            <Table.Body
              renderEmptyState={() =>
                waiting && !error ? <Spinner aria-label={t("loading")} /> : <p>{t("noResults")}</p>
              }
            >
              {visible.map((c, r) => (
                <Table.Row key={c.id} id={c.id} textValue={c.name} data-cw-row={c.id}>
                  <Table.Cell>
                    <SelectionMark
                      label={t("takeSelected") + " · " + c.name}
                      checked={marked.has(c.id)}
                      set={(v) => markRow(c.id, v)}
                    />
                  </Table.Cell>
                  <Table.Cell>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="cw-person"
                      aria-label={t("castProfile") + " · " + c.name}
                      onPress={() => open(c.id)}
                    >
                      <small>{start + r + 1}</small>
                      <Portrait character={c} assets={assets} />
                      <span className="ellipsis" dir="auto">
                        {c.name}
                      </span>
                      <ArrowUpRight />
                    </Button>
                  </Table.Cell>
                  {metrics.map((k) => (
                    <Table.Cell key={k} className="cw-metric" data-measure={k}>
                      {countFor(counts!, c.id, k)}
                    </Table.Cell>
                  ))}
                  {columns.map((k) => {
                    const val = cell(c, k)
                    return (
                      <Table.Cell
                        key={k}
                        data-active={person === c && col === k}
                        data-cw={c.id}
                        data-field={k}
                      >
                        <Button
                          className="cw-entry"
                          size="sm"
                          variant="ghost"
                          aria-label={c.name + " · " + label(k, t)}
                          onPress={() => (val === null ? open(c.id) : focus(c.id, k))}
                        >
                          {val === null ? (
                            <small className="cw-warning">{t("cwAmbiguous")}</small>
                          ) : val ? (
                            <span className="ellipsis" dir="auto" title={val}>
                              {val}
                            </span>
                          ) : (
                            <small>—</small>
                          )}
                        </Button>
                      </Table.Cell>
                    )
                  })}
                </Table.Row>
              ))}
            </Table.Body>
          </Table.Content>
        </Table.ScrollContainer>
        <Table.Footer>
          <span>
            {t("takeSelected")} · {selectedRows.length}
          </span>
          {!!marked.size && !hidden && (
            <Icon label={t("cbClear")} run={() => choose(new Set())}>
              <X />
            </Icon>
          )}
          <span className="spacer" />
          <Pagination size="sm" aria-label={t("characters")}>
            <Pagination.Summary>
              {rows.length ? start + 1 : 0}–{start + visible.length} / {rows.length}
            </Pagination.Summary>
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  isDisabled={!start}
                  aria-label={l("previous")}
                  onPress={() => turn(Math.min(page, last) - 1)}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  isDisabled={page >= last}
                  aria-label={l("next")}
                  onPress={() => turn(page + 1)}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        </Table.Footer>
      </Table>
      {panel === "layout" ? (
        <Columns
          project={project}
          settings={settings}
          close={() => present(undefined)}
          apply={(columns) => patch({ columns })}
        />
      ) : (
        panel && (
          <CastViews
            panel={panel}
            project={project}
            counts={counts}
            credits={credits}
            valid={valid}
            state={state}
            apply={update}
            close={() => present(undefined)}
          />
        )
      )}
      {batch && (
        <SheetBatch
          batch={batch}
          flush={flush}
          apply={apply}
          close={() => request(undefined)}
          saved={(count, saved) => {
            report({ count, saved })
            request(undefined)
            choose(new Set())
          }}
        />
      )}
    </section>
  )
}
