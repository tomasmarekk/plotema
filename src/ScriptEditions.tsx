import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  BookCopy,
  BookOpenCheck,
  Download,
  Files,
  FilePenLine,
  FileSpreadsheet,
  LockKeyhole,
  PanelLeft,
  PanelRight,
  Plus,
  Printer,
  RefreshCw,
} from "lucide-react"
import { call, desktop, download, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import { Windowed } from "./Windowed"
import { EditionSetup, type EditionCover } from "./EditionSetup"
import { EditionViewer } from "./EditionViewer"
import { EditionPacket } from "./EditionPacket"
import {
  colorKey,
  editionColors,
  nextEditionRequest,
  type Edition,
  type EditionDraft,
  type EditionSummary,
  type IssuedPage,
} from "./editions"
import "./editions.css"

type Props = { project: EditionCover; close: () => void; denied?: () => void }
type Pending = { draft: EditionDraft; plan: Edition; revision: number; latest: number }

function EditionList({
  items,
  selected,
  open,
}: {
  items: EditionSummary[]
  selected: number
  open: (seq: number) => void
}) {
  const t = useT()
  return (
    <nav className="ed-list" aria-label={t("edReleased")}>
      <h3>
        {t("edReleased")}
        <span>{items.length}</span>
      </h3>
      <Windowed size={24} label={t("edReleased")} items={items}>
        {(item) => (
          <Button
            variant="ghost"
            key={item.seq}
            aria-current={selected === item.seq ? "true" : undefined}
            aria-label={"#" + item.seq + " · " + item.name}
            onPress={() => open(item.seq)}
          >
            <i className="ed-swatch" style={{ background: editionColors[item.color] }} />
            <span className="ed-list-details">
              <strong className="ellipsis" title={item.name}>
                {"#" + item.seq + "  " + item.name}
              </strong>
              <span className="ellipsis">
                {item.date} · {t(colorKey(item.color))}
              </span>
              <small>
                {t("spPageCount")} {item.pageCount} · {t("edChanged")} {item.changed}
              </small>
            </span>
            {item.base !== null && <LockKeyhole size={13} aria-label={t("edLocked") + " #" + item.base} />}
          </Button>
        )}
      </Windowed>
    </nav>
  )
}

type PagedProps = {
  id: string
  revision: number
  denied: () => void
  close: (refresh: boolean) => void
}

export function PagedEditions({ id, revision, denied, close }: PagedProps) {
  const t = useT()
  const [cover, setCover] = useState<EditionCover>()
  const [attempt, retry] = useState(0)
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    const task = new AbortController()
    fail(undefined)
    call<EditionCover>("scriptEditionCover", { id, revision }, task.signal)
      .then((result) => {
        if (task.signal.aborted) return
        if (result.id !== id || result.revision !== revision) throw { code: "conflict" }
        setCover(result)
      })
      .catch((e) => {
        if (task.signal.aborted) return
        if ((e as Failure)?.code === "forbidden") return denied()
        fail(e)
      })
    return () => task.abort()
  }, [id, revision, attempt])
  if (cover) return <ScriptEditions project={cover} denied={denied} close={() => close(true)} />
  const stale = (error as Failure)?.code === "conflict"
  return (
    <Popup title={t("edArchive")} close={() => close(stale)}>
      {error ? (
        <>
          <p role="alert">{failure(t, error)}</p>
          <Button onPress={() => stale ? close(true) : retry(attempt + 1)}>
            {t(stale ? "latest" : "retry")}
          </Button>
        </>
      ) : <Spinner aria-label={t("loading")} />}
    </Popup>
  )
}

export function ScriptEditions({ project, close, denied }: Props) {
  const t = useT()
  const [list, update] = useState<EditionSummary[]>()
  const [chosen, select] = useState<number>()
  const [reload, retry] = useState(0)
  const [issued, load] = useState<Edition>()
  const [proposed, stage] = useState<Pending>()
  const [packet, prepare] = useState(false)
  const [setup, configure] = useState(false),
    [confirm, ask] = useState(false),
    [busy, wait] = useState(false)
  const [left, showLeft] = useState(() => innerWidth >= 1100),
    [right, showRight] = useState(() => innerWidth > 740)
  const [error, fail] = useState<unknown>()
  function report(error: unknown) {
    if (denied && (error as Failure)?.code === "forbidden") return denied()
    fail(error)
  }
  const [sheets, printable] = useState<IssuedPage[]>([])
  const { id, revision } = project
  const latest = list?.[0]
  const selected = chosen ?? latest?.seq
  const current = proposed?.plan ?? (issued?.summary.seq === selected ? issued : undefined)
  const summary = current?.summary
  const stale = (error as Failure)?.code === "conflict" || (!!proposed && proposed.revision !== revision)
  const mayPrint = typeof window.print === "function" && (!desktop || /Windows/i.test(navigator.userAgent))
  const guard = useRef(0)
  const pages = useMemo(
    () =>
      !current
        ? []
        : sheets.filter((p) => current.layout.pages[p.number - Number(!current.summary.includeTitle)] === p),
    [sheets, current],
  )
  useEffect(() => {
    let active = true
    call<EditionSummary[]>("editionList", { id }).then(
      (items) => {
        if (active) update(items)
      },
      (e) => {
        if (active) report(e)
      },
    )
    return () => {
      active = false
    }
  }, [id, reload])
  useEffect(() => {
    if (!selected || issued?.summary.seq === selected || proposed) return
    const seq = selected,
      token = ++guard.current
    fail(undefined)
    call<Edition>("editionRead", { id, seq }).then(
      (data) => {
        if (guard.current === token) load(data)
      },
      (e) => {
        if (guard.current === token) report(e)
      },
    )
    return () => {
      guard.current++
    }
  }, [selected, issued, proposed, id, reload])
  useEffect(() => {
    const resize = () => {
      if (innerWidth < 1100) showLeft(false)
      if (innerWidth <= 740) showRight(false)
    }
    window.addEventListener("resize", resize)
    return () => window.removeEventListener("resize", resize)
  }, [])
  function refresh() {
    update(undefined)
    select(undefined)
    load(undefined)
    fail(undefined)
    retry((n) => n + 1)
  }
  function pick(seq: number) {
    if (busy) return
    stage(undefined)
    fail(undefined)
    select(seq)
    if (innerWidth < 1100) showLeft(false)
  }
  function back() {
    if (proposed) {
      stage(undefined)
      fail(undefined)
      return
    }
    close()
  }
  async function preview(draft: EditionDraft) {
    const head = latest?.seq ?? 0
    const plan = await call<Edition>("editionPlan", nextEditionRequest(project, head, draft)).catch((e) => {
      if ((e as Failure)?.code === "forbidden") denied?.()
      throw e
    })
    stage({ draft, plan, latest: head, revision })
    configure(false)
    fail(undefined)
    showLeft(false)
    showRight(innerWidth > 740)
  }
  async function issue() {
    if (!proposed || !proposed.plan.summary.changed || stale) return
    const { draft, revision, latest } = proposed
    try {
      const item = await call<Edition>("editionCreate", nextEditionRequest({ id, revision }, latest, draft))
      load(item)
      select(item.summary.seq)
      update((items) => [item.summary, ...(items ?? [])])
      stage(undefined)
      ask(false)
      fail(undefined)
      showLeft(innerWidth >= 1100)
    } catch (e) {
      ask(false)
      report(e)
    }
  }
  async function exportPages(format: "pdf" | "csv") {
    if (!current || !pages.length || busy || proposed) return
    wait(true)
    fail(undefined)
    try {
      const content = await call<string>(format === "pdf" ? "editionPdf" : "editionCsv", {
        id,
        seq: current.summary.seq,
        pages: pages.map((p) => p.number),
      })
      const suffix =
        pages.length === current.layout.pages.length
          ? ""
          : " - " + pages[0].label + (pages.length > 1 ? "-" + pages.at(-1)!.label : "")
      await download(
        project.title.slice(0, 40) + " - " + current.summary.seq + " " + current.summary.name + suffix,
        format,
        content,
      )
    } catch (e) {
      report(e)
    } finally {
      wait(false)
    }
  }
  if (setup)
    return (
      <EditionSetup
        project={project}
        latest={latest}
        initial={proposed?.draft}
        preview={preview}
        back={() => configure(false)}
      />
    )
  const newIssue = () => configure(true)
  return (
    <Modal.Backdrop
      className="proof-layer ed-layer"
      isOpen
      isKeyboardDismissDisabled={busy || confirm || packet}
      onOpenChange={(v) => {
        if (!v && !busy && !confirm && !packet) back()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog aria-label={t(proposed ? "edPreview" : "edArchive")} className="ed-book">
          <header className="ed-bar row">
            <Icon run={back} disabled={busy} label={t("back")}>
              <ArrowLeft />
            </Icon>
            {list?.length && !proposed ? (
              <Icon
                run={() => {
                  showLeft(!left)
                  if (innerWidth < 1100) showRight(false)
                }}
                className={left ? "chosen" : ""}
                label={t("edReleased")}
              >
                <PanelLeft />
              </Icon>
            ) : null}
            <strong className="ellipsis">{t(proposed ? "edPreview" : "edArchive")}</strong>
            <span className="ed-book-name ellipsis">{project.title}</span>
            <span className="spacer" />
            {proposed ? (
              <>
                <Button variant="tertiary" size="sm" onPress={newIssue} aria-label={t("edAdjust")}>
                  <FilePenLine />
                  <span>{t("edAdjust")}</span>
                </Button>
                <Button
                  size="sm"
                  isDisabled={stale || !summary?.changed}
                  onPress={() => ask(true)}
                  aria-label={t("edIssue")}
                >
                  <BookOpenCheck />
                  <span>{t("edIssue")}</span>
                </Button>
              </>
            ) : (
              <>
                <Icon label={t("edRefresh")} disabled={busy} run={refresh}>
                  <RefreshCw />
                </Icon>
                {current && (
                  <Button
                    size="sm"
                    className="ep-open"
                    variant="tertiary"
                    aria-label={t("epTitle")}
                    isDisabled={busy}
                    onPress={() => prepare(true)}
                  >
                    <Files />
                    <span>{t("epTitle")}</span>
                  </Button>
                )}
                {current && (
                  <Icon
                    label={t("edCsv")}
                    disabled={busy || !pages.length}
                    run={() => void exportPages("csv")}
                  >
                    <FileSpreadsheet />
                  </Icon>
                )}
                {current && mayPrint && (
                  <Icon label={t("print")} disabled={busy || !pages.length} run={() => window.print()}>
                    <Printer />
                  </Icon>
                )}
                {current && (
                  <Button
                    size="sm"
                    variant="tertiary"
                    aria-label={t("edDownload")}
                    isDisabled={busy || !pages.length}
                    onPress={() => void exportPages("pdf")}
                  >
                    {busy ? <Spinner size="sm" /> : <Download />}
                    <span>{t("edDownload")}</span>
                    <b>{pages.length}</b>
                  </Button>
                )}
                {!!list?.length && (
                  <Button size="sm" isDisabled={busy} aria-label={t("edNew")} onPress={newIssue}>
                    <Plus />
                    <span>{t("edNew")}</span>
                  </Button>
                )}
              </>
            )}
            {current && (
              <Icon
                label={t("edPageList")}
                className={right ? "chosen" : ""}
                run={() => {
                  showRight(!right)
                  if (innerWidth < 1100) showLeft(false)
                }}
              >
                <PanelRight />
              </Icon>
            )}
          </header>
          {(!!error || stale) && (
            <div className="problem" role="alert">
              {stale ? t("edOutdated") : failure(t, error)}
            </div>
          )}
          {proposed && !summary?.changed && (
            <div className="ed-message" role="status">
              {t("edNoChanges")}
            </div>
          )}
          <div className="ed-stage">
            {!proposed && !!list?.length && left && (
              <aside className="ed-left">
                <EditionList items={list} selected={selected ?? 0} open={pick} />
                <div className="ed-rail-note">
                  <BookCopy size={17} />
                  <span>{t("edAllHelp")}</span>
                </div>
              </aside>
            )}
            {current ? (
              <EditionViewer
                key={(proposed ? "new" : "archive") + current.summary.seq}
                projectId={id}
                current={current}
                list={list ?? []}
                showIndex={right}
                hideIndex={() => showRight(false)}
                preview={!!proposed}
                suspendPrint={packet}
                selection={printable}
              />
            ) : list?.length === 0 ? (
              <div className="ed-empty">
                <div className="ed-samples" aria-hidden>
                  <span />
                  <span />
                  <span>
                    <BookCopy size={38} strokeWidth={1.4} />
                  </span>
                </div>
                <h2>{t("edNoItems")}</h2>
                <p>{t("edEmpty")}</p>
                <Button size="sm" onPress={newIssue}>
                  <Plus />
                  {t("edNew")}
                </Button>
                <small>
                  {t("edSaved")} #{revision}
                </small>
              </div>
            ) : !error ? (
              <div className="ed-empty">
                <Spinner aria-label={t("loading")} />
              </div>
            ) : null}
          </div>
          {packet && current && !proposed && (
            <EditionPacket
              id={id}
              current={current}
              list={list ?? []}
              mayPrint={mayPrint}
              close={() => prepare(false)}
            />
          )}
          {confirm && proposed && summary && (
            <Popup title={t("edIssue")} submit={issue} button={t("edIssue")} close={() => ask(false)}>
              <div className="ed-confirm row">
                <i className="ed-swatch" style={{ background: editionColors[summary.color] }} />
                <strong>{"#" + summary.seq + " · " + summary.name}</strong>
              </div>
              <span>{summary.date + " · " + t("edSaved") + " #" + summary.revision}</span>
              <span>{t("edChanged") + " · " + summary.changed + " / " + summary.pageCount}</span>
              <p>{t("edConfirm")}</p>
              <small>{t("edContact")}</small>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
