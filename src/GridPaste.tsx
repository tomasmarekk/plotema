import { useState, useMemo, useRef, useLayoutEffect, type RefObject } from "react"
import { Button, Input, Modal, Spinner, TextArea } from "@heroui/react"
import { ArrowLeft, ArrowRight, Check, ClipboardPaste, Info, Plus, Search, X } from "lucide-react"
import { call, desktop, type Failure } from "./api"
import { failure, useT, type Key } from "./i18n"
import { dialogueRows } from "./grid"
import type { UnsentEdits } from "./sceneDraft"
import type { Project } from "./model"
import { Icon, Picker, Popup, SelectionMark } from "./ui"
import { letter } from "./sheetModel"
import { useLargePaste } from "./useLargePaste"
import { Windowed } from "./Windowed"
import "./gridPaste.css"

export type Scope = { ids: string[]; selected: boolean; locale: string }
type Field = "text" | "translation" | "direction" | "assignee" | "tags"
type Column = Field | "id" | "ignore"
type Context = { speaker: string; scene: string; text: string }
type Entry = {
  context?: Context
  lineId: string
  row: number
  review: boolean
  pickup: boolean
  changes: { field: Field; before: string; after: string }[]
}
type Range = {
  lineIds: string[]
  text: string
  columns: Column[]
  ordered: boolean
  header: boolean
  locale: string
}
type Report = { rows: Entry[]; unchanged: number; blanks: number }
export type ApplyGridPaste = (revision: number, request: Range & { picks: string[] }) => Promise<Project>
export type PasteView = {
  production?: import("./productionViewModel").ProductionQuery
  query: string
  omitted: boolean
  lineFilter?: ReturnType<typeof import("./ScriptLineFilters").lineRequest>
}
export type ScriptPaste = Range & { view: PasteView; picks: string[] }
type Props = {
  scope: Scope
  unsentEdits?: UnsentEdits
  close: () => void
} & ({
  project: Project
  guard: RefObject<((finish: () => void) => boolean) | null>
  apply: ApplyGridPaste
  paged?: undefined
} | {
  project: Pick<Project, "id" | "title" | "revision">
  guard?: undefined
  paged: {
    view: PasteView
    total: number
    omitted: number
    onFailure: (error: Failure) => void
  }
  apply: (revision: number, request: ScriptPaste) => Promise<void>
})
const limit = 4 * 1024 * 1024
const issues = {
  setup: "siInvalid",
  limit: "gpLimit",
  sceneLimit: "pdLimit",
  scope: "gpUnknown",
  quotes: "siQuote",
  unknown: "gpUnknown",
  duplicate: "gpDuplicate",
  width: "gpWidth",
  count: "gpCount",
  value: "gpValue",
} satisfies Record<string, Key>
type Issue = { issue: { row: number; code: keyof typeof issues } }

export default function GridPaste({ project, scope, guard, close, apply, paged, unsentEdits }: Props) {
  const t = useT()
  const [revision] = useState(project.revision)
  const { selected, locale } = scope
  const lines = useMemo(
    () => {
      const byId = new Map<string, Context>()
      if ("scenes" in project) {
        for (const { id, scene, speaker, block } of dialogueRows(project)) {
          if (!scene.omitted) byId.set(id, { scene: scene.title, speaker: speaker?.name ?? "", text: block.text })
        }
      }
      return byId
    },
    [project],
  )
  const ids = useMemo(() => paged ? scope.ids : scope.ids.filter((id) => lines.has(id)), [scope, lines, paged])
  const omitted = paged?.omitted ?? scope.ids.length - ids.length
  const count = paged ? paged.total - omitted : ids.length
  const [ordered, order] = useState(false)
  const [columns, map] = useState<Column[]>(["id", locale ? "translation" : "text"])
  const [header, skip] = useState(false)
  const [text, write] = useState("")
  const [batch, preview] = useState<{ request: Range; report: Report }>()
  const [picks, pick] = useState<Set<string>>(new Set())
  const [error, warn] = useState("")
  const [busy, wait] = useState(false)
  const [leave, confirm] = useState<() => void>()
  const lock = useRef(false)
  const bytes = useMemo(() => new Blob([text]).size, [text])
  const [conflict, setConflict] = useState(false)
  const stale = project.revision !== revision || conflict
  const within = count > 0 && ids.length <= 20000 && bytes <= limit
  const valid = within && !!text.trim() && columns.some((c) => c !== "id" && c !== "ignore")
  const input = (v: string) => {
    write(v)
    warn("")
  }
  const ref = useLargePaste(input, limit, () => warn(t("gpLimit")))
  const destination = (c: Column) =>
    c === "id"
      ? t("siLineId")
      : c === "ignore"
        ? t("siIgnore")
        : c === "translation"
          ? t(c) + " · " + locale
          : t(c)
  const options: Column[] = [
    "text",
    "direction",
    ...(locale ? ["translation" as const] : []),
    "assignee",
    "tags",
    "ignore",
  ]
  const unused = options.filter((c) => c === "ignore" || !columns.includes(c))
  const choices: Column[] = ordered ? options : ["id", ...options]

  function protect(next: () => void) {
    if (lock.current) return true
    if (!text) return false
    confirm(() => next)
    return true
  }
  useLayoutEffect(() => {
    if (guard) guard.current = protect
    // Keep the pasted input and mapping, never the preview's saved dialogue.
    const draft = () => JSON.stringify({
      id: project.id, revision, lineIds: ids, ...paged?.view, text, columns, ordered, header, locale,
      picks: batch ? [...picks] : undefined,
    }, null, 2)
    if (unsentEdits && text) unsentEdits.current = draft
    const prevent = (e: BeforeUnloadEvent) => {
      if (!text && !lock.current) return
      e.preventDefault()
      e.returnValue = true
    }
    const desktopClose = (e: Event) => {
      if (protect(close)) e.preventDefault()
    }
    window.addEventListener("beforeunload", prevent)
    if (paged) window.addEventListener("plotema:before-close", desktopClose)
    return () => {
      if (guard) guard.current = null
      if (unsentEdits?.current === draft) unsentEdits.current = undefined
      if (paged) window.removeEventListener("plotema:before-close", desktopClose)
      window.removeEventListener("beforeunload", prevent)
    }
  })
  function cancel() {
    if (!protect(close)) close()
  }
  function back() {
    if (lock.current) return
    if (batch) {
      preview(undefined)
      warn("")
    } else cancel()
  }
  async function submit() {
    if (lock.current || stale || !valid) return
    lock.current = true
    wait(true)
    warn("")
    try {
      if (batch) {
        if (!picks.size) return
        const changes = { ...batch.request, picks: [...picks] }
        if (paged) await apply(revision, { ...changes, view: paged.view })
        else await apply(revision, changes)
        close()
        return
      }
      const request: Range = {
        text,
        ordered,
        header,
        columns,
        lineIds: ids,
        locale: columns.includes("translation") ? locale : "",
      }
      const report = await call<Report | Issue>(paged ? "previewScriptPaste" : "gridPastePreview", {
        id: project.id, revision, ...request, view: paged?.view,
      })
      if ("issue" in report) {
        const { row, code } = report.issue
        warn((row ? t("siRow") + " " + row + " · " : "") + t(issues[code]))
        return
      }
      pick(new Set(report.rows.map((r) => r.lineId)))
      preview({ request, report })
    } catch (e) {
      const code = (e as Failure)?.code
      if (code === "conflict") setConflict(true)
      if (code === "conflict" || code === "forbidden") paged?.onFailure(e as Failure)
      warn(code === "conflict" ? t("gpStale") : failure(t, e))
    } finally {
      wait(false)
      lock.current = false
    }
  }
  function mapColumns(next: Column[]) {
    warn("")
    map(next)
  }
  function assignColumn(index: number, next: Column) {
    const updated = columns.slice()
    // Moving the key swaps the two columns so a keyed paste always has one ID.
    if (next === "id") updated[columns.indexOf("id")] = columns[index]
    updated[index] = next
    mapColumns(updated)
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={busy || !!leave}
      onOpenChange={(v) => {
        if (!v && !leave) back()
      }}
    >
      <Modal.Container size="lg" placement="center">
        <Modal.Dialog className="gp-dialog" aria-label={t("gpTitle")}>
          <header className="gp-bar">
            <ClipboardPaste size={17} />
            <strong>{t("gpTitle")}</strong>
            <small className="ellipsis">
              {project.title} · #{revision}
            </small>
            <span className="spacer" />
            {busy && <Spinner aria-label={t("loading")} size="sm" />}
            <Icon label={t("close")} run={cancel} disabled={busy}>
              <X />
            </Icon>
          </header>
          {(error || !within || stale) && (
            <div className="gp-notice" role="alert">
              {stale ? t("gpStale") : error || t(count ? "gpLimit" : "gpUnknown")}
            </div>
          )}
          {batch ? (
            <Changes
              report={batch.report}
              lines={lines}
              name={destination}
              picks={picks}
              select={pick}
              busy={busy}
            />
          ) : (
            <div className="gp-input" aria-busy={busy}>
              <section>
                <div className="gp-label">
                  <h2>{t("gpSource")}</h2>
                  <small>{Math.ceil(bytes / 1024)} / 4096 KiB</small>
                </div>
                <p>{t("gpHelp")}</p>
                <TextArea
                  ref={ref}
                  rows={10}
                  spellCheck={false}
                  autoFocus
                  aria-label={t("gpSource")}
                  placeholder={columns.map(destination).join("\t")}
                  value={text}
                  readOnly={busy}
                  onChange={(e) => input(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === "Enter" && !e.nativeEvent.isComposing) {
                      e.preventDefault()
                      void submit()
                    }
                  }}
                />
                <SelectionMark
                  label={t("gpHeader")}
                  caption
                  checked={header}
                  set={(v) => {
                    if (!busy) {
                      warn("")
                      skip(v)
                    }
                  }}
                />
                {!desktop && (
                  <small className="gp-info">
                    <Info size={14} />
                    {t("gpServer")}
                  </small>
                )}
              </section>
              <aside inert={busy}>
                <h3>
                  {t(selected ? "wlSelected" : "wlVisible")} · {count}
                </h3>
                {!!omitted && (
                  <p>
                    {t("gpOmitted")} · {omitted}
                  </p>
                )}
                {selected && !omitted ? (
                  <Picker
                    label={t("gpOrder")}
                    value={ordered ? "order" : "id"}
                    options={{ id: t("gpById"), order: t("gpByOrder") }}
                    change={(v) => {
                      const next = v === "order"
                      if (next === ordered) return
                      order(next)
                      mapColumns(next ? columns.filter((c) => c !== "id") : ["id", ...columns])
                    }}
                  />
                ) : (
                  <p>{t("gpById")}</p>
                )}
                {ordered && <p className="gp-alert">{t("gpOrderHelp")}</p>}
                <h3>{t("siColumns")}</h3>
                {columns.map((field, i) => (
                  <div className="gp-col" key={i}>
                    <code>{letter(i)}</code>
                    {field === "id" ? (
                      <span>{destination(field)}</span>
                    ) : (
                      <>
                        <Picker
                          label={t("dvColumn") + " " + letter(i)}
                          value={field}
                          options={Object.fromEntries(
                            choices
                              .filter((c) => c === "id" || c === field || unused.includes(c))
                              .map((c) => [c, destination(c)]),
                          )}
                          change={(v) => assignColumn(i, v as Column)}
                        />
                        <Icon
                          label={t("gpRemove") + " " + letter(i)}
                          disabled={columns.length <= (ordered ? 1 : 2)}
                          run={() => mapColumns(columns.filter((_, k) => k !== i))}
                        >
                          <X />
                        </Icon>
                      </>
                    )}
                  </div>
                ))}
                <Button
                  size="sm"
                  variant="tertiary"
                  isDisabled={columns.length >= (ordered ? 11 : 12)}
                  onPress={() => mapColumns([...columns, unused[0]])}
                >
                  <Plus />
                  {t("gpAdd")}
                </Button>
              </aside>
            </div>
          )}
          <footer className="gp-bar">
            {batch ? (
              <Button size="sm" variant="ghost" onPress={back} isDisabled={busy}>
                <ArrowLeft />
                {t("back")}
              </Button>
            ) : (
              <small>{t("gpLimit")}</small>
            )}
            <span className="spacer" />
            {batch && (
              <small>
                {t("wrIncluded")} · {picks.size}
              </small>
            )}
            <Button
              size="sm"
              isDisabled={busy || !valid || stale || (!!batch && !picks.size)}
              onPress={() => void submit()}
            >
              {batch ? (
                <>
                  <Check />
                  {t("wrApply")}
                </>
              ) : (
                <>
                  {t("wrCompare")}
                  <ArrowRight />
                </>
              )}
            </Button>
          </footer>
          {leave && (
            <Popup
              title={t("gpDiscard")}
              close={() => confirm(undefined)}
              button={t("confirm")}
              danger
              submit={() => {
                confirm(undefined)
                leave()
              }}
            >
              <p>
                {project.title} · {Math.ceil(bytes / 1024)} KiB
              </p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Changes({
  report,
  lines,
  picks,
  select,
  name,
  busy,
}: {
  report: Report
  lines: Map<string, Context>
  picks: Set<string>
  select: (ids: Set<string>) => void
  name: (c: Column) => string
  busy: boolean
}) {
  const t = useT()
  const [query, filter] = useState("")
  const list = useRef<HTMLDivElement>(null)
  const [offset, setOffset] = useState(0)
  const filtered = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    const matches = (value?: string) => value?.toLocaleLowerCase().includes(term)
    if (!term) return report.rows
    return report.rows.filter((r) => {
      const line = r.context ?? lines.get(r.lineId)
      return (
        matches(r.lineId) ||
        matches(line?.scene) ||
        matches(line?.speaker) ||
        matches(line?.text) ||
        r.changes.some((c) => matches(c.before) || matches(c.after))
      )
    })
  }, [query, lines, report])
  const marked = filtered.filter((r) => picks.has(r.lineId)).length
  const pickups = report.rows.filter((r) => r.pickup && picks.has(r.lineId)).length
  const reviews = report.rows.filter((r) => r.review && picks.has(r.lineId)).length
  function toggle(rows: Entry[], on: boolean) {
    const next = new Set(picks)
    for (const row of rows)
      if (on) next.add(row.lineId)
      else next.delete(row.lineId)
    select(next)
  }
  return (
    <section className="gp-review" inert={busy}>
      <div className="gp-stats">
        <strong>
          {t("changes")} · {report.rows.length}
        </strong>
        <span>
          {t("csvUnchanged")} · {report.unchanged}
        </span>
        {!!report.blanks && (
          <span>
            {t("locSkip")} · {report.blanks}
          </span>
        )}
        {!!reviews && (
          <span className="gp-alert">
            {t("wrRecheck")} · {reviews}
          </span>
        )}
        {!!pickups && (
          <span className="gp-alert">
            {t("pickup")} · {pickups}
          </span>
        )}
      </div>
      {!!report.rows.length && (
        <div className="gp-tools">
          <label className="gp-search">
            <Search size={15} />
            <Input
              aria-label={t("wrFilter")}
              placeholder={t("wrFilter")}
              value={query}
              onChange={(e) => {
                setOffset(0)
                filter(e.target.value)
              }}
            />
          </label>
          {!!filtered.length && (
            <SelectionMark
              caption
              checked={marked === filtered.length}
              partial={!!marked && marked < filtered.length}
              label={t("findInclude") + " · " + filtered.length}
              set={(v) => toggle(filtered, v)}
            />
          )}
        </div>
      )}
      <div className="gp-list" key={query} ref={list}>
        {!filtered.length ? (
          <p className="gp-empty">{t(query ? "noResults" : "xrNone")}</p>
        ) : (
          <Windowed
            items={filtered}
            size={24}
            label={t("changes")}
            cursor={{
              index: offset,
              select: (first) => {
                setOffset(filtered.indexOf(first))
                if (list.current) list.current.scrollTop = 0
              },
            }}
          >
            {(r) => {
              const line = r.context ?? lines.get(r.lineId)
              return (
                <article className="gp-row" key={r.lineId} data-included={picks.has(r.lineId)}>
                  <header>
                    <SelectionMark
                      label={t("siRow") + " " + r.row + " · " + r.lineId}
                      checked={picks.has(r.lineId)}
                      set={(v) => toggle([r], v)}
                    />
                    <strong>{line?.speaker || "—"}</strong>
                    <small>{line?.scene}</small>
                    <code>{r.lineId}</code>
                    <span className="spacer" />
                    {r.review && <small className="gp-alert">{t("wrRecheck")}</small>}
                    {r.pickup && <small className="gp-alert">{t("pickup")}</small>}
                    <small>
                      {t("siRow")} {r.row}
                    </small>
                  </header>
                  {!r.changes.some((c) => c.field === "text") && (
                    <p className="gp-quote" dir="auto">
                      {line?.text}
                    </p>
                  )}
                  {r.changes.map((c) => (
                    <div key={c.field} className="gp-values">
                      <small>{name(c.field)}</small>
                      <div>
                        <small>{t("findBefore")}</small>
                        <p dir="auto">{c.before || "—"}</p>
                      </div>
                      <div>
                        <small>
                          {t("findAfter")}
                          {c.field === "translation" ? " · " + t("draft") : ""}
                        </small>
                        <p dir="auto">{c.after}</p>
                      </div>
                    </div>
                  ))}
                </article>
              )
            }}
          </Windowed>
        )}
      </div>
      <small className="gp-info">
        <Info size={14} />
        {t("findNote")}
      </small>
    </section>
  )
}
