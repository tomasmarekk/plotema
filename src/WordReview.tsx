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
  FileUp,
  Search,
  X,
} from "lucide-react"
import { call, download } from "./api"
import { useT, failure, type Key } from "./i18n"
import { fileBase64 } from "./media"
import { wordChanges } from "./mergeModel"
import type { Project, Kind } from "./model"
import { Icon, Menu, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import {
  addReady,
  filters,
  findEdits,
  needsReview,
  resolveEdits,
  sceneRange,
  selectable,
  selection,
  states,
  type ChangeView,
  type Filter,
  type Preview,
  type Returned,
} from "./wordReviewModel"
import "./word-review.css"

type Props = {
  project: Project
  index: number
  close: () => void
  reload: () => Promise<number>
  apply: (revision: number, data: Returned) => Promise<Project>
  done: (scene: string, block: string) => void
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
        {wordChanges(against, text).map(({ changed, text }, i) =>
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
  const current = live?.block.text.replace(/\r\n?/g, "\n")
  const compare = current ?? row.original
  const original = [row.title, row.name || t(row.kind)].join(" · ")
  const active = live ? [live.scene.title, live.name || t(live.block.kind)].join(" · ") : original
  return (
    <article className="wr-detail">
      <div className="wr-bar wr-meta">
        <strong data-state={row.state}>{t(states[row.state])}</strong>
        {row.tracked && <span>{t("wrTracked")}</span>}
        {row.recheck && selectable(row) && <span className="wr-warn">{t("wrRecheck")}</span>}
      </div>
      {needsReview(row) && (
        <p className="wr-notice">
          <CircleAlert />
          {t(documentChanged ? "wrDocumentContext" : "wrOriginalHelp")}
        </p>
      )}
      {!!row.context?.length && (
        <dl className="wr-context">
          {row.context.map(([key, before, after]) => (
            <div key={key}>
              <dt>{t(key === "kind" ? "type" : key)}</dt>
              <dd>
                <span aria-label={t("wrSource")}>{(key === "kind" ? t(before as Kind) : before) || "—"}</span>
                <ArrowRight />
                <span aria-label={t("wrCurrent")}>{(key === "kind" ? t(after as Kind) : after) || "—"}</span>
              </dd>
            </div>
          ))}
        </dl>
      )}
      <Wording text={row.original} against={row.proposed ?? row.original} label="wrSource" meta={original} />
      {current != null && (current !== row.original || original !== active) && (
        <Wording text={current} against={row.proposed ?? current} label="wrCurrent" meta={active} />
      )}
      {row.proposed != null && (
        <Wording text={row.proposed} against={compare} label="wrProposed" meta={original} addition />
      )}
      {toggle && !disabled && selectable(row) && (
        <div className="wr-toggle">
          <SelectionMark
            checked={selected}
            caption
            label={t(needsReview(row) ? "wrChooseConflict" : "wrChoose")}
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
  save: (data: Returned) => void
}
function Compare({ project, file, busy, stale, chosen, setChosen, back, save }: CompareProps) {
  const t = useT()
  const { preview } = file
  const rows = useMemo(() => resolveEdits(project, preview), [project, preview])
  const [query, search] = useState("")
  const [filter, setFilter] = useState<Filter>("all")
  const [focus, show] = useState("")
  const [confirm, review] = useState(false)
  const { visible, counts } = useMemo(
    () => findEdits(rows, confirm ? "wrIncluded" : filter, confirm ? "" : query, chosen),
    [rows, confirm, filter, query, chosen],
  )
  const selected = useMemo(() => selection(rows, chosen), [rows, chosen])
  const at = Math.max(
    0,
    visible.findIndex((r) => r.id === focus),
  )
  const row = visible[at]
  const list = useRef<HTMLElement>(null)
  const moveFocus = useRef(false)
  useLayoutEffect(() => {
    const active = list.current?.querySelector<HTMLElement>('.wr-row[aria-current="true"]')
    if (!active) return
    if (moveFocus.current) active.focus({ preventScroll: true })
    moveFocus.current = false
    active.scrollIntoView({ block: "nearest" })
  }, [row?.id, confirm])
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
  const warning = preview.unlinked || preview.other || preview.comments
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
              {t("wrRange")}{" "}
              <strong>
                {preview.first}–{preview.last}
              </strong>
            </span>
            <span>
              {t("wrUnchanged")} <strong>{preview.unchanged}</strong>
            </span>
          </div>
          {Boolean(warning) && (
            <div className="wr-bar wr-warn" role="status">
              <CircleAlert />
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
              {preview.comments && <span>{t("wrComment")}</span>}
            </div>
          )}
        </div>
        {!rows.length ? (
          <div className="wr-empty">
            <FileCheck2 />
            {t("wrNoChanges")}
          </div>
        ) : (
          <>
            {confirm ? (
              <div className="wr-summary">
                <b>
                  {t("wrIncluded")} · {count}
                </b>
                <span>{t("wrApplyHelp")}</span>
                {!!selected.recheck && (
                  <span className="wr-warn">
                    {t("wrRecheck")} · {selected.recheck}
                  </span>
                )}
              </div>
            ) : (
              <div className="wr-bar wr-tools">
                <div className="wr-search">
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
                </div>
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
                  onPress={() => {
                    // This control becomes disabled immediately after the batch.
                    list.current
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
                <section
                  className="wr-list"
                  ref={list}
                  aria-label={t("wrCompare")}
                  onKeyDown={(event) => {
                    if (!(event.target instanceof Element) || !event.target.closest(".wr-row")) return
                    const dir = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0
                    if (!dir) return
                    event.preventDefault()
                    if (visible[at + dir]) {
                      moveFocus.current = true
                      show(visible[at + dir].id)
                    }
                  }}
                >
                  <Windowed
                    items={visible}
                    size={32}
                    label={t("wrCompare")}
                    cursor={{ index: at, select: (first) => show(first.id) }}
                  >
                    {(item) => (
                      <Button
                        variant="ghost"
                        key={item.id}
                        className="wr-row"
                        excludeFromTabOrder={row.id !== item.id}
                        aria-current={row.id === item.id ? "true" : undefined}
                        onPress={() => show(item.id)}
                      >
                        <span className="wr-row-title">
                          {chosen.has(item.id) && <Check aria-label={t("wrIncluded")} />}
                          <b>{item.name || t(item.kind)}</b>
                          <span>
                            {item.title} · {item.position}
                          </span>
                        </span>
                        <span className="wr-excerpt" dir="auto">
                          {item.proposed || item.original}
                        </span>
                        <small data-state={item.state}>{t(states[item.state])}</small>
                      </Button>
                    )}
                  </Windowed>
                </section>
                <div className="wr-pane">
                  <div className="wr-bar wr-pager">
                    <b>
                      {t("line")} {row.position} · {t(row.kind)}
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
              if (!confirm) review(true)
              else save({ data: file.data, lineIds: selected.lineIds, overrideIds: selected.overrideIds })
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

export function WordReview({ project, index, close, apply, done, reload }: Props) {
  const t = useT()
  const [incoming, tab] = useState(false)
  const [mode, scope] = useState("all")
  const [paper, format] = useState("letter")
  const [from, start] = useState(String(index + 1))
  const [to, end] = useState(String(project.scenes.length))
  const [busy, work] = useState(false)
  const [chosen, setChosen] = useState(new Set<string>())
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
  const range = sceneRange(mode, index, project.scenes.length, from, to)
  const line = (n: number) => project.scenes[n - 1]
  const { id, revision } = project
  const stale = outdated || (!!current && current.revision !== revision)
  function leaveReview(reason: "close" | "back", discard = false) {
    if (pending.current) return
    if (chosen.size && !discard) {
      ask(reason)
      return
    }
    if (reason === "close") {
      close()
      return
    }
    ask(undefined)
    setChosen(new Set())
    compare(undefined)
    pick(undefined)
    warn("")
  }
  function refresh() {
    void run(async () => {
      const latest = await reload()
      if (current) {
        const preview = await call<Preview>("wordPreview", { id, revision: latest, data: current.data })
        setChosen(new Set())
        compare({ ...current, revision: latest, preview })
      }
      setOutdated(false)
    }, "wrInvalid")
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
    if (!file) return
    void run(async () => {
      if (file.size < 1 || file.size > sizeLimit) throw { code: "invalid" }
      const data = await fileBase64(file)
      const preview = await call<Preview>("wordPreview", { id, revision, data })
      compare({ preview, data, revision, name: file.name })
    }, "wrBadFile")
  }
  function write() {
    const { first, last, valid } = range
    if (!valid) return
    void run(async () => {
      const data = await call<string>("wordExport", { id, revision, first, last, a4: paper === "a4" })
      const name = project.title.slice(0, 89) + " - r" + revision + " (" + first + "-" + last + ")"
      if (await download(name, "docx", data)) report(name + ".docx")
    }, "wrTooBig")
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
          <Modal.Dialog aria-label={t("wrTitle")} className={"wr-dialog" + (current ? " wr-wide" : "")}>
            <Modal.Header>
              <FilePenLine />
              <Modal.Heading>{t("wrTitle")}</Modal.Heading>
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
                  <p>{t("wrReloadHelp")}</p>
                </div>
                <Button size="sm" variant="secondary" isDisabled={busy} onPress={refresh}>
                  {t(current ? "wrReload" : "latest")}
                </Button>
              </div>
            )}
            {error && (
              <p role="alert" className="wr-error">
                <CircleAlert />
                {error}
              </p>
            )}
            {current ? (
              <Compare
                key={current.revision}
                project={project}
                file={current}
                stale={stale}
                chosen={chosen}
                setChosen={setChosen}
                busy={busy}
                back={() => leaveReview("back")}
                save={(data) =>
                  void run(async () => {
                    const next = await apply(current.revision, data)
                    const first = data.lineIds[0]
                    const scene = next.scenes.find((s) => s.blocks.some((b) => b.id === first))
                    if (scene) done(scene.id, first)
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
                        <Tabs.List aria-label={t("wrTitle")}>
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
                        <p>{t("wrImportHelp")}</p>
                        <div className="wr-pick">
                          <Input
                            hidden
                            aria-label={t("wrPick")}
                            type="file"
                            ref={input}
                            accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                            onChange={(e) => {
                              const chosen = e.target.files?.[0]
                              if (!chosen) return
                              pick(chosen)
                              warn(!chosen.size || chosen.size > sizeLimit ? t("wrBadFile") : "")
                              e.target.value = ""
                            }}
                          />
                          <FileUp />
                          <b>{file?.name ?? t("wrPick")}</b>
                          <span className="wr-muted">
                            {file ? Math.ceil(file.size / 1024) + " KiB" : "DOCX · 8 MiB"}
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
                        <p className="wr-muted">{t("wrEditHelp")}</p>
                      </>
                    ) : (
                      <>
                        <p>{t("wrOutHelp")}</p>
                        <div className="wr-options">
                          <Picker
                            label={t("wrRange")}
                            options={{ all: t("wrAll"), current: t("wrThis"), range: t("wrSelection") }}
                            value={mode}
                            change={(v) => {
                              scope(v)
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
                    isDisabled={stale || (incoming ? !file?.size || file.size > sizeLimit : !range.valid)}
                    onPress={incoming ? read : write}
                  >
                    {busy ? <Spinner size="sm" /> : incoming ? <Search /> : <Download />}
                    {t(incoming ? "wrRead" : "wrDownload")}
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
