import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Modal, Spinner, Tabs } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Download,
  FileCheck2,
  FilePenLine,
  FileSpreadsheet,
  FileUp,
  MessageSquare,
  Search,
  X,
} from "lucide-react"
import { call, desktop, download } from "./api"
import { WorkbookScope, useWorkbookPage, type ScopeReader } from "./WorkbookScope"
import { GroupField } from "./GroupDialogs"
import { Windowed } from "./Windowed"
import { useT, failure, type Key } from "./i18n"
import { fileBase64 } from "./media"
import { wordChanges } from "./mergeModel"
import type { Project } from "./model"
import type { Reviews } from "./useReviews"
import { WordNotes, type WordNote } from "./WordNotes"
import { WordContext, WordList } from "./WordList"
import { Icon, Menu, Picker, Popup, SelectionMark } from "./ui"
import {
  addReady,
  filters,
  findEdits,
  manuscriptSummary,
  needsReview,
  reviewChapters,
  resolveEdits,
  sceneRange,
  selectable,
  selection,
  states,
  type WorkbookBatch,
  type ChangeView,
  type Filter,
  type Preview,
  type Returned,
} from "./wordReviewModel"
import "./word-review.css"

type Props = {
  reviews?: Reviews
  paged?: { read: ScopeReader; hasScene: boolean }
  project: Project
  index: number
  workbook?: WorkbookBatch
  close: () => void
  reload: () => Promise<number>
  apply: (revision: number, data: Returned, target: string) => Promise<Project | void>
  done?: (scene: string, block: string) => void
}
type FileReview = { preview: Preview; data: string; revision: number; name: string }
const sizeLimit = 8 * 1024 * 1024
function Wording({
  text,
  against,
  label,
  meta,
  addition = false,
}: {
  text: string
  against: string
  label: Key
  meta: string
  addition?: boolean
}) {
  const t = useT()
  return (
    <div className={"wr-version" + (addition ? " wr-proposal" : "")}>
      <div className="wr-bar">
        <b>{t(label)}</b>
        <span>{meta}</span>
      </div>
      <p dir="auto">
        {!text
          ? "—"
          : wordChanges(against, text).map(({ changed, text }, i) =>
              changed ? <mark key={i}>{text}</mark> : text,
            )}
      </p>
    </div>
  )
}
function Detail({
  row,
  selected,
  toggle,
  disabled,
  documentChanged,
}: {
  row: ChangeView
  selected: boolean
  toggle?: (value: boolean) => void
  disabled: boolean
  documentChanged: boolean
}) {
  const t = useT()
  const live = row.current
  const { cell } = row
  const damaged = cell?.invalid === "reference"
  const direction = cell?.field === "direction"
  const current =
    !live || damaged
      ? undefined
      : (direction ? (live.block.meta?.direction ?? "") : live.block.text).replace(/\r\n?/g, "\n")
  const contextValue =
    live && !damaged ? (direction ? live.block.text : live.block.meta?.direction) : undefined
  const compare = current ?? row.original
  const original = [row.title, row.name || t(row.kind)].join(" · ")
  const active = live ? [live.scene.title, live.name || t(live.block.kind)].join(" · ") : original
  return (
    <article className="wr-detail">
      <div className="wr-bar wr-meta">
        <strong data-state={row.state}>{t(states[row.state])}</strong>
        {cell && (
          <code className="xr-code">
            {cell.address} · {cell.lineId}
          </code>
        )}
        {row.tracked && <span>{t("wrTracked")}</span>}
        {row.recheck && selectable(row) && <span className="wr-warn">{t("wrRecheck")}</span>}
      </div>
      {cell?.invalid && (
        <p role="status" className="wr-notice">
          <CircleAlert />
          {t(damaged ? "xrReference" : cell.invalid === "literal" ? "siFormula" : "siLong")}
        </p>
      )}
      {contextValue && !row.context?.some(([key]) => key === (direction ? "text" : "direction")) && (
        <p className="xr-context" dir="auto">
          <b>{t(direction ? "text" : "direction")}</b> {contextValue}
        </p>
      )}
      {needsReview(row) && (
        <p className="wr-notice">
          <CircleAlert />
          {t(cell ? "xrConflict" : documentChanged ? "wrDocumentContext" : "wrOriginalHelp")}
        </p>
      )}
      {!!row.context?.length && <WordContext changes={row.context} />}
      <Wording text={row.original} against={row.proposed ?? row.original} label="wrSource" meta={original} />
      {current != null && (current !== row.original || original !== active) && (
        <Wording text={current} against={row.proposed ?? current} label="wrCurrent" meta={active} />
      )}
      {row.proposed != null && (
        <Wording
          text={row.proposed}
          against={compare}
          label={cell ? "xrReturned" : "wrProposed"}
          meta={original}
          addition
        />
      )}
      {toggle && !disabled && selectable(row) && (
        <div className="wr-toggle">
          <SelectionMark
            checked={selected}
            caption
            label={t(needsReview(row) ? (cell ? "xrChoose" : "wrChooseConflict") : "wrChoose")}
            set={toggle}
          />
        </div>
      )}
      {row.recheck && selectable(row) && <p className="wr-muted">{t("wrApprovalHelp")}</p>}
    </article>
  )
}

type CompareProps = {
  project: Project
  file: FileReview
  busy: boolean
  stale: boolean
  chosen: Set<string>
  setChosen: (ids: Set<string>) => void
  back: () => void
  comments: () => void
  save: (data: Returned) => void
}
function Compare({ project, file, busy, stale, chosen, setChosen, back, save, comments }: CompareProps) {
  const t = useT()
  const { preview } = file
  const stats = preview.workbook
  const [field, selectField] = useState<"text" | "direction" | undefined>()
  const rows = useMemo(() => resolveEdits(project, preview), [project, preview])
  const [query, search] = useState("")
  const [filter, setFilter] = useState<Filter>("all")
  const [focus, show] = useState("")
  const [confirm, review] = useState(false)
  const { visible, counts } = useMemo(
    () =>
      findEdits(
        rows,
        confirm ? "wrIncluded" : filter,
        confirm ? "" : query,
        chosen,
        confirm ? undefined : field,
      ),
    [rows, confirm, filter, query, chosen, field],
  )
  const selected = useMemo(() => selection(rows, chosen), [rows, chosen])
  const at = Math.max(
    0,
    visible.findIndex((r) => r.id === focus),
  )
  const row = visible[at]
  const count = selected.lineIds.length
  const toggle = (value: boolean) => {
    const next = new Set(chosen)
    if (value) next.add(row.id)
    else {
      if (filter === "wrIncluded") show((visible[at + 1] ?? visible[at - 1])?.id ?? "")
      next.delete(row.id)
    }
    setChosen(next)
  }
  const warning = preview.unlinked || preview.other || (stats && stats.total > stats.returned)
  const labels: Record<Filter, string> = {
    all: t("all"),
    wrReady: t("wrReady"),
    wrConflict: t("wrConflict") + " / " + t("wrContext"),
    wrIncluded: t("wrIncluded"),
    wrSkipped: t("wrSkipped"),
  }
  return (
    <>
      <Modal.Body>
        <div className="wr-status">
          <div className="wr-bar">
            <b title={file.name}>{file.name}</b>
            <span>
              {t("wrOriginalRevision")} <strong>#{preview.originalRevision}</strong>
            </span>
            <span>
              {t(stats ? "siRows" : "wrRange")}{" "}
              <strong>
                {stats ? (
                  stats.returned + " / " + stats.total
                ) : (
                  <>
                    {preview.first}–{preview.last}
                  </>
                )}
              </strong>
            </span>
            <span>
              {t(stats ? "csvUnchanged" : "wrUnchanged")} <strong>{preview.unchanged}</strong>
            </span>
          </div>
          {preview.comments && !confirm && (
            <div className="wr-bar wn-action">
              <Button size="sm" variant="secondary" isDisabled={busy || stale} onPress={comments}>
                <MessageSquare />
                {t("wrComment")} <ArrowRight />
              </Button>
              <span>{t("wnHint")}</span>
            </div>
          )}
          {Boolean(warning) && (
            <div className="wr-bar wr-warn" role="status">
              <CircleAlert />
              {stats && (
                <span>
                  {t("xrSkipped")} · {stats.total - stats.returned}{" "}
                  {stats.hidden > 0 && " · " + t("wcHidden") + " " + stats.hidden}
                </span>
              )}
              {!!preview.other && (
                <span>
                  {t("wrOther")} · {preview.other}
                </span>
              )}
              {!!preview.unlinked && (
                <span>
                  {t("wrUnlinked")} · {preview.unlinked}
                </span>
              )}
            </div>
          )}
        </div>
        {!rows.length ? (
          <div className="wr-empty">
            <FileCheck2 />
            {t(stats ? "xrNone" : "wrNoChanges")}
          </div>
        ) : (
          <>
            {confirm ? (
              <div className="wr-summary">
                <b>
                  {t("wrIncluded")} · {count}
                </b>
                <span>{t(stats ? (project.paged ? "xrPagedApply" : "xrApply") : "wrApplyHelp")}</span>
                {!!selected.recheck && (
                  <span className="wr-warn">
                    {t("wrRecheck")} · {selected.recheck}
                  </span>
                )}
              </div>
            ) : (
              <div className="wr-bar wr-tools">
                <label className="wr-search">
                  <Search />
                  <Input
                    value={query}
                    aria-label={t("wrFilter")}
                    placeholder={t("wrFilter")}
                    maxLength={256}
                    onChange={(e) => {
                      search(e.target.value)
                      show("")
                    }}
                  />
                </label>
                {stats && (
                  <Menu
                    label={t("dvColumn")}
                    style="wr-filter"
                    select={(id) => {
                      selectField(id === "text" || id === "direction" ? id : undefined)
                      show("")
                    }}
                    items={["all", "text", "direction"].map((id) => ({
                      id,
                      label: t(id as "all" | "text" | "direction"),
                    }))}
                  >
                    <span>{field ? t(field) : t("dvColumn")}</span>
                    <ChevronDown />
                  </Menu>
                )}
                <Menu
                  label={t("filter")}
                  style="wr-filter"
                  select={(id) => {
                    setFilter(id as Filter)
                    show("")
                  }}
                  items={filters.map((id) => ({ id, label: labels[id] + " · " + counts[id] }))}
                >
                  <span>
                    {labels[filter]} · {counts[filter]}
                  </span>
                  <ChevronDown />
                </Menu>
                <span className="spacer" />
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={!visible.some((r) => r.state === "ready" && !chosen.has(r.id))}
                  onPress={(event) => {
                    // This control becomes disabled immediately after the batch.
                    event.target
                      .closest(".wr-dialog")
                      ?.querySelector<HTMLElement>('.wr-row[aria-current="true"]')
                      ?.focus({ preventScroll: true })
                    setChosen(addReady(chosen, visible))
                  }}
                >
                  {t("wrSelect")}
                </Button>
                <Button size="sm" variant="ghost" isDisabled={!count} onPress={() => setChosen(new Set())}>
                  {t("wrClear")}
                </Button>
              </div>
            )}
            {row ? (
              <div className="wr-work">
                <WordList visible={visible} at={at} confirm={confirm} show={show} label={t("wrCompare")}>
                  {(item) => (
                    <>
                      {" "}
                      <span className="wr-row-title">
                        {chosen.has(item.id) && <Check aria-label={t("wrIncluded")} />}
                        <b>{item.name || t(item.kind)}</b>
                        <span>
                          {item.cell ? (
                            <>
                              {t(item.cell.invalid === "reference" ? "siRow" : item.cell.field)} ·{" "}
                              {item.cell.address}
                            </>
                          ) : (
                            <>
                              {item.title} · {item.position}
                            </>
                          )}
                        </span>
                      </span>
                      <span className="wr-excerpt" dir="auto">
                        {item.proposed || item.original || item.cell?.lineId}
                      </span>
                      <small data-state={item.state}>{t(states[item.state])}</small>
                    </>
                  )}
                </WordList>
                <div className="wr-pane">
                  <div className="wr-bar wr-pager">
                    <b>
                      {row.cell ? (
                        <>
                          {row.cell.address} ·{" "}
                          {t(row.cell.invalid === "reference" ? "siRow" : row.cell.field)}
                        </>
                      ) : (
                        <>
                          {t("line")} {row.position} · {t(row.kind)}
                        </>
                      )}
                    </b>
                    <span className="spacer" />
                    <Icon disabled={!at} label={t("previous")} run={() => show(visible[at - 1].id)}>
                      <ChevronLeft />
                    </Icon>
                    <span>
                      {at + 1} / {visible.length}
                    </span>
                    <Icon
                      disabled={at === visible.length - 1}
                      label={t("next")}
                      run={() => show(visible[at + 1].id)}
                    >
                      <ChevronRight />
                    </Icon>
                  </div>
                  <Detail
                    key={row.id}
                    row={row}
                    selected={chosen.has(row.id)}
                    documentChanged={!!preview.other}
                    toggle={confirm ? undefined : toggle}
                    disabled={busy}
                  />
                </div>
              </div>
            ) : (
              <p className="wr-empty">{t("wrNoMatch")}</p>
            )}
          </>
        )}
      </Modal.Body>
      <Modal.Footer>
        <Button size="sm" variant="ghost" isDisabled={busy} onPress={confirm ? () => review(false) : back}>
          <ArrowLeft />
          {t(confirm ? "back" : "wrNewFile")}
        </Button>
        <span className="spacer" />
        {!confirm && !!counts.wrConflict && <span className="wr-muted wr-one">{t("wrOneByOne")}</span>}
        {!!rows.length && (
          <Button
            size="sm"
            isDisabled={!count || stale}
            isPending={busy}
            onPress={() => {
              if (!confirm) {
                // A filtered list can display a selected row without a click.
                if (row && chosen.has(row.id)) show(row.id)
                review(true)
              } else save({ data: file.data, lineIds: selected.lineIds, overrideIds: selected.overrideIds })
            }}
          >
            {busy ? <Spinner size="sm" /> : confirm ? <Check /> : <ArrowRight />}
            {t(confirm ? "wrApply" : "wrConfirm")} · {count}
          </Button>
        )}
      </Modal.Footer>
    </>
  )
}

export function WordReview({ reviews, project, index, close, apply, done, reload, workbook, paged }: Props) {
  const t = useT()
  const [incoming, tab] = useState(false)
  const [mode, scope] = useState(workbook?.ids || paged ? "batch" : "all")
  const [speaker, choose] = useState("")
  const selection = useWorkbookPage(project, workbook, mode, index, speaker, paged?.read, incoming)
  const batch = selection.page
  const title = t(workbook ? "xrTitle" : "wrTitle")
  const readAction = workbook ? "workbookPreview" : "wordPreview"
  const invalidFile = workbook ? "xrBad" : "wrBadFile"
  const [paper, format] = useState("letter")
  const [layout, setLayout] = useState("screenplay")
  const chapters = useMemo(() => (workbook ? [] : reviewChapters(project)), [project, workbook])
  const [chapterId, setChapter] = useState("")
  const chapter =
    chapters.find((entry) => entry.group.id === chapterId) ??
    chapters.find(({ start, count }) => start <= index && index < start + count) ??
    chapters[0]
  const [from, start] = useState(String(index + 1))
  const [to, end] = useState(String(project.scenes.length))
  const [busy, work] = useState(false)
  const [chosen, setChosen] = useState(new Set<string>())
  const [notes, setNotes] = useState<WordNote[]>()
  const [picks, setPicks] = useState(new Set<number>())
  const [outdated, setOutdated] = useState(false)
  const [leave, ask] = useState<"close" | "back">()
  const pending = useRef(false)
  const [error, warn] = useState("")
  const [saved, report] = useState("")
  const [file, pick] = useState<File>()
  const [current, compare] = useState<FileReview>()
  const input = useRef<HTMLInputElement>(null)
  // A file dialog or a pending action can leave focus on the document body.
  // Keep the keyboard in this dialog when switching between steps.
  useLayoutEffect(() => {
    if (!busy && document.activeElement === document.body)
      document.querySelector<HTMLElement>(".wr-dialog")?.focus({ preventScroll: true })
  }, [busy, current, chosen, leave])
  const range = sceneRange(mode, index, project.scenes.length, from, to, chapter)
  const manuscript = layout === "manuscript"
  const summary = useMemo(
    () =>
      manuscript && range.valid ? manuscriptSummary(project, chapters, range.first, range.last) : undefined,
    [manuscript, project, chapters, range.valid, range.first, range.last],
  )
  const canWrite = workbook
    ? !!batch && batch.count > 0 && batch.count <= 20000 && batch.lineIds.length === batch.count
    : range.valid && summary?.scenes !== 0
  const line = (n: number) => project.scenes[n - 1]
  const { id, revision } = project
  const stale =
    outdated ||
    (!!current && current.revision !== revision) ||
    (!incoming && (selection.error as { code?: string })?.code === "conflict")
  function leaveReview(reason: "close" | "back", discard = false) {
    if (pending.current) return
    if (!discard && (picks.size || (chosen.size && (!notes || reason === "close")))) {
      ask(reason)
      return
    }
    if (reason === "close") {
      close()
      return
    }
    ask(undefined)
    if (notes) {
      setNotes(undefined)
      setPicks(new Set())
      warn("")
      return
    }
    setChosen(new Set())
    compare(undefined)
    pick(undefined)
    warn("")
  }
  async function compareFile(input: File, revision: number) {
    if (input.size < 1 || input.size > sizeLimit) throw { code: "invalid" }
    const data = await fileBase64(input)
    const preview = await call<Preview>(readAction, { id, revision, data })
    compare({ preview, data, revision, name: input.name })
  }
  function refresh() {
    void run(
      async () => {
        const latest = await reload()
        setChosen(new Set())
        setNotes(undefined)
        setPicks(new Set())
        setOutdated(false)
        if (current) {
          const preview = await call<Preview>(readAction, { id, revision: latest, data: current.data })
          compare({ ...current, revision: latest, preview })
        } else if (incoming && file) {
          await compareFile(file, latest)
        }
      },
      current ? "wrInvalid" : invalidFile,
    )
  }
  async function run(action: () => Promise<void>, key: Key) {
    if (pending.current) return
    pending.current = true
    work(true)
    warn("")
    report("")
    try {
      await action()
    } catch (e) {
      const code = (e as { code?: string })?.code
      if (code === "conflict") setOutdated(true)
      else warn(code && code !== "invalid" ? failure(t, e) : t(key))
    } finally {
      work(false)
      pending.current = false
    }
  }
  function read() {
    if (file) void run(() => compareFile(file, revision), invalidFile)
  }
  function write() {
    const { first, last } = range
    if (!canWrite) return
    void run(
      async () => {
        if (batch) {
          const data = await call<string>("workbookExport", {
            id,
            revision,
            lineIds: batch.lineIds,
          })
          const name = project.title.slice(0, 89) + " - Dialogue r" + revision
          if (await download(name, "xlsx", data)) report(name + ".xlsx")
          return
        }
        const data = await call<string>("wordExport", {
          id,
          revision,
          first,
          last,
          a4: paper === "a4",
          layout,
        })
        const name =
          project.title.slice(0, 89) +
          (manuscript ? " - Manuscript" : "") +
          " - r" +
          revision +
          " (" +
          first +
          "-" +
          last +
          ")"
        if (await download(name, "docx", data)) report(name + ".docx")
      },
      workbook ? "xrLimit" : "wrTooBig",
    )
  }
  return (
    <>
      <Modal.Backdrop
        isOpen
        isDismissable={!busy}
        isKeyboardDismissDisabled={busy}
        onOpenChange={(open) => {
          if (!open) leaveReview("close")
        }}
      >
        <Modal.Container size="lg" placement="center" scroll="inside" className="wr-shell">
          <Modal.Dialog aria-label={title} className={"wr-dialog" + (current ? " wr-wide" : "")}>
            <Modal.Header>
              {workbook ? <FileSpreadsheet /> : <FilePenLine />}
              <Modal.Heading>{notes ? t("wnTitle") : title}</Modal.Heading>
              <span className="wr-project" title={project.title}>
                {project.title}
              </span>
              <span className="wr-muted">#{revision}</span>
              <span className="spacer" />
              <Icon label={t("close")} run={() => leaveReview("close")} disabled={busy}>
                <X />
              </Icon>
            </Modal.Header>
            {stale && (
              <div role="alert" className="wr-reload">
                <div>
                  <b>{t("wrStale")}</b>
                  <p>{t(paged ? "xrPagedReload" : "wrReloadHelp")}</p>
                </div>
                <Button size="sm" variant="secondary" isDisabled={busy} onPress={refresh}>
                  {t(current || (incoming && file) ? "wrReload" : "latest")}
                </Button>
              </div>
            )}
            {error && (
              <p role="alert" className="wr-error">
                <CircleAlert />
                {error}
              </p>
            )}
            {current && notes && reviews ? (
              <WordNotes
                project={project}
                reviews={reviews}
                rows={notes}
                closeToThread={chosen.size ? undefined : close}
                name={current.name}
                chosen={picks}
                setChosen={setPicks}
                busy={busy}
                stale={stale}
                documentChanged={!!(current.preview.unlinked || current.preview.other)}
                back={() => leaveReview("back")}
                save={(complete) =>
                  void run(async () => {
                    const result = await call<{ threads: [number, number][] }>("wordNotesImport", {
                      id,
                      revision: current.revision,
                      data: current.data,
                      commentIds: [...picks],
                      confirmIds: notes
                        .filter((n) => n.state === "check" && picks.has(n.id))
                        .map((n) => n.id),
                      ...(!reviews.user ? { author: reviews.author.trim() } : {}),
                    })
                    const imported = new Map(result.threads)
                    setNotes(
                      notes.map((n) =>
                        imported.has(n.id) ? { ...n, state: "imported", threadId: imported.get(n.id)! } : n,
                      ),
                    )
                    setPicks(new Set())
                    complete(result.threads.length)
                    await reviews.refresh()
                  }, "wnBad")
                }
              />
            ) : current ? (
              <Compare
                key={current.revision}
                comments={() =>
                  void run(async () => {
                    const result = await call<WordNote[]>("wordNotesPreview", {
                      id,
                      revision: current.revision,
                      data: current.data,
                    })
                    if (!result.length) throw { code: "invalid" }
                    setNotes(result)
                    if (result.some((n) => n.threadId)) await reviews?.refresh()
                  }, "wnBad")
                }
                project={project}
                file={current}
                stale={stale}
                chosen={chosen}
                setChosen={setChosen}
                busy={busy}
                back={() => leaveReview("back")}
                save={(data) =>
                  void run(async () => {
                    const first =
                      current.preview.rows.find((r) => r.id === data.lineIds[0])?.cell?.lineId ??
                      data.lineIds[0]
                    const next = await apply(current.revision, data, first)
                    if (!next) return
                    const scene = next.scenes.find((s) => s.blocks.some((b) => b.id === first))
                    if (scene && done) done(scene.id, first)
                    else close()
                  }, "wrInvalid")
                }
              />
            ) : (
              <>
                <Modal.Body>
                  <div className="wr-setup">
                    <Tabs
                      selectedKey={incoming ? "incoming" : "export"}
                      isDisabled={busy}
                      onSelectionChange={(key) => {
                        tab(key === "incoming")
                        warn("")
                        report("")
                      }}
                    >
                      <Tabs.ListContainer>
                        <Tabs.List aria-label={title}>
                          <Tabs.Tab id="export">
                            {t("wrExport")}
                            <Tabs.Indicator />
                          </Tabs.Tab>
                          <Tabs.Tab id="incoming">
                            {t("wrIncoming")}
                            <Tabs.Indicator />
                          </Tabs.Tab>
                        </Tabs.List>
                      </Tabs.ListContainer>
                    </Tabs>
                    {incoming ? (
                      <>
                        <p>{t(workbook ? "xrIn" : "wrImportHelp")}</p>
                        {workbook && !desktop && <p className="wr-muted">{t("siServer")}</p>}
                        <div className="wr-pick">
                          <Input
                            hidden
                            aria-label={t(workbook ? "xrPick" : "wrPick")}
                            type="file"
                            ref={input}
                            accept={
                              workbook
                                ? ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                                : ".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                            }
                            onChange={(e) => {
                              const chosen = e.target.files?.[0]
                              if (!chosen) return
                              pick(chosen)
                              warn(!chosen.size || chosen.size > sizeLimit ? t(invalidFile) : "")
                              e.target.value = ""
                            }}
                          />
                          <FileUp />
                          <b>{file?.name ?? t(workbook ? "xrPick" : "wrPick")}</b>
                          <span className="wr-muted">
                            {file
                              ? Math.ceil(file.size / 1024) + " KiB"
                              : workbook
                                ? "XLSX · 8 MiB"
                                : "DOCX · 8 MiB"}
                          </span>
                          <Button
                            variant="secondary"
                            size="sm"
                            isDisabled={busy}
                            onPress={() => input.current?.click()}
                          >
                            {t(file ? "wrNewFile" : "chooseFile")}
                          </Button>
                        </div>
                        <p className="wr-muted">{t(workbook ? "xrEdit" : "wrEditHelp")}</p>
                      </>
                    ) : workbook ? (
                      <WorkbookScope
                        hasScene={paged?.hasScene ?? true}
                        batch={workbook}
                        selection={selection}
                        mode={mode}
                        speaker={speaker}
                        scope={(s) => {
                          scope(s)
                          report("")
                        }}
                        choose={(s) => {
                          choose(s)
                          report("")
                        }}
                      />
                    ) : (
                      <>
                        <div className="wr-options">
                          <Picker
                            label={t("wrLayout")}
                            options={{ screenplay: t("spEdition"), manuscript: t("wrManuscript") }}
                            value={layout}
                            change={(v) => {
                              setLayout(v)
                              report("")
                            }}
                          />
                          <Picker
                            label={t("spPaper")}
                            options={{ letter: t("spLetter"), a4: "A4" }}
                            value={paper}
                            change={(v) => {
                              format(v)
                              report("")
                            }}
                          />
                        </div>
                        <p>{t(manuscript ? "wrProseHelp" : "wrOutHelp")}</p>
                        <div className={"wr-options" + (mode === "chapter" ? " wr-chapter" : " wr-scope")}>
                          <Picker
                            label={t("wrRange")}
                            options={{
                              all: t(manuscript ? "wrBook" : "wrAll"),
                              current: t("wrThis"),
                              ...(chapters.length ? { chapter: t("chapter") } : {}),
                              range: t("wrSelection"),
                            }}
                            value={mode}
                            change={(v) => {
                              scope(v)
                              report("")
                            }}
                          />
                          {mode === "chapter" && chapter && (
                            <GroupField
                              root={false}
                              label={t("chapter")}
                              choices={chapters}
                              value={chapter.group.id}
                              select={(id) => {
                                setChapter(id)
                                report("")
                              }}
                            />
                          )}
                        </div>
                        {mode === "range" && (
                          <div className="wr-options">
                            {(["wrFirst", "wrLast"] as const).map((key, i) => (
                              <label key={key}>
                                {t(key)}
                                <Input
                                  name={key}
                                  type="number"
                                  aria-label={t(key)}
                                  min={1}
                                  max={project.scenes.length}
                                  step={1}
                                  value={i ? to : from}
                                  onChange={(e) => {
                                    ;(i ? end : start)(e.target.value)
                                    report("")
                                  }}
                                />
                              </label>
                            ))}
                          </div>
                        )}
                        {summary ? (
                          <div className="wr-manuscript">
                            <div className="wr-totals" role="status">
                              <span>
                                {t("ptChapters")} <b>{summary.headings.length}</b>
                              </span>
                              <span>
                                {t("scenes")} <b>{summary.scenes}</b>
                              </span>
                              <span>
                                {t("psParagraphs")} <b>{summary.paragraphs}</b>
                              </span>
                            </div>
                            {!summary.scenes && <p className="wr-warn">{t("wrNoProse")}</p>}
                            <Windowed
                              key={range.first + "-" + range.last}
                              items={summary.headings}
                              label={t("ptChapters")}
                              size={5}
                            >
                              {({ id, title, first, last }) => (
                                <div key={id} className="wr-heading">
                                  <span dir="auto">{title}</span>
                                  <small>
                                    {t(first === last ? "scene" : "scenes")}{" "}
                                    {first === last ? first : first + "–" + last}
                                  </small>
                                </div>
                              )}
                            </Windowed>
                          </div>
                        ) : (
                          <div className="wr-span">
                            {range.valid ? (
                              [range.first, ...(range.last !== range.first ? [range.last] : [])].map((n) => (
                                <div key={n}>
                                  <b>{String(n).padStart(2, "0")}</b>
                                  <span>{line(n).title}</span>
                                </div>
                              ))
                            ) : (
                              <span className="wr-warn">
                                {t("wrRange")} · 1–{project.scenes.length}
                              </span>
                            )}
                          </div>
                        )}
                        <div className="wr-guide">
                          <FilePenLine />
                          <p>{t("wrEditHelp")}</p>
                        </div>
                      </>
                    )}
                  </div>
                </Modal.Body>
                <Modal.Footer>
                  {saved && (
                    <span role="status" className="wr-success">
                      <Check />
                      <span>{saved}</span>
                    </span>
                  )}
                  <span className="spacer" />
                  <Button
                    size="sm"
                    isPending={busy}
                    isDisabled={stale || (incoming ? !file?.size || file.size > sizeLimit : !canWrite)}
                    onPress={incoming ? read : write}
                  >
                    {busy ? <Spinner size="sm" /> : incoming ? <Search /> : <Download />}
                    {t(incoming ? (workbook ? "wrCompare" : "wrRead") : workbook ? "wlExport" : "wrDownload")}
                  </Button>
                </Modal.Footer>
              </>
            )}
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {leave && (
        <Popup
          title={t("wrLeave")}
          close={() => ask(undefined)}
          danger
          button={t("wrDiscard")}
          submit={() => leaveReview(leave, true)}
        >
          {t("wrLeaveHelp")}
        </Popup>
      )}
    </>
  )
}
