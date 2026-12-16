import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  FileMinus2,
  FilePlus2,
  FileSpreadsheet,
  Files,
  Info,
  Maximize,
  Minus,
  Plus,
  Printer,
  RefreshCw,
  Replace,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT, useGridLabels } from "./i18n"
import { type Edition, type EditionSummary, type IssuedPage, editionColors, colorKey } from "./editions"
import { OldProof } from "./EditionViewer"
import { Sheet, PrintSheets } from "./Paper"
import { Icon, Picker, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import "./editionPacket.css"

type Props = { id: string; current: Edition; list: EditionSummary[]; mayPrint: boolean; close: () => void }
type Focus = "all" | "roles" | "scenes"
type Choice = { id: string; previous?: string; current?: string }
type Row = {
  label: string
  action: "insert" | "replace" | "withdraw" | "keep"
  before: number | null
  issued: number | null
  number: number | null
}
type Packet = { choices: Choice[]; rows: Row[] }
const captions = { insert: "epInsert", replace: "epReplace", withdraw: "epWithdraw", keep: "epKeep" } as const
const icons = { insert: FilePlus2, replace: Replace, withdraw: FileMinus2, keep: Check }

function Choices({
  choices,
  selected,
  change,
  label,
}: {
  choices: Choice[]
  selected: string[]
  change: (ids: string[]) => void
  label: string
}) {
  const t = useT()
  const [query, find] = useState("")
  const options = useMemo(() => {
    const counts = new Map<string, number>()
    for (const c of choices) {
      const name = c.current ?? c.previous!
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return choices
      .map((c) => {
        const name = c.current ?? c.previous!
        const suffix = !c.current ? t("epEarlier") : c.previous && c.previous !== c.current ? c.previous : ""
        const text = [name, suffix, counts.get(name)! > 1 ? c.id : ""].filter(Boolean).join(" · ")
        return { id: c.id, text }
      })
      .sort((a, b) => a.text.localeCompare(b.text, undefined, { numeric: true }))
  }, [choices, t])
  const needle = query.trim().toLocaleLowerCase()
  const matches = options.filter((c) => c.text.toLocaleLowerCase().includes(needle))
  const ids = new Set(selected)
  return (
    <>
      <div className="ep-lookup">
        <div className="row">
          <strong className="ellipsis">
            {label} · {selected.length}
          </strong>
          <span className="spacer" />
          <Button size="sm" variant="ghost" isDisabled={!selected.length} onPress={() => change([])}>
            {t("clear")}
          </Button>
        </div>
        <WorldSearch label={t("filter") + " · " + label} value={query} update={find} />
      </div>
      <div className="ep-choices">
        <Windowed key={needle} items={matches} size={16} label={label}>
          {(c) => (
            <SelectionMark
              key={c.id}
              label={c.text}
              caption
              checked={ids.has(c.id)}
              set={(on) => change(on ? [...selected, c.id] : selected.filter((id) => id !== c.id))}
            />
          )}
        </Windowed>
        {!matches.length && <small>{t("edNoMatch")}</small>}
      </div>
    </>
  )
}

function Proof({ id, current, base, row }: { id: string; current: Edition; base: number | null; row: Row }) {
  const t = useT()
  const { layout, summary } = current
  const desk = useRef<HTMLDivElement>(null)
  const [extent, size] = useState({ w: 0, h: 0 })
  const [zoom, scale] = useState(0)
  const [compare, split] = useState(() => innerWidth >= 1170)
  const pair = compare && row.action === "replace"
  const prior = row.action === "withdraw" || pair
  const ratio = zoom
    ? zoom / 75
    : Math.max(
        0.24,
        Math.min(
          (extent.w - (pair ? 52 : 32)) / (pair ? 2 : 1) / layout.width,
          (extent.h - 68) / layout.height,
        ),
      )
  const percent = Math.round(ratio * 75)
  const page = layout.pages.find((p) => p.label === row.label)!
  const style = { width: layout.width * ratio, height: layout.height * ratio }
  const name = page.number ? t("spPage") + " " + row.label : t("spTitlePage")
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => size({ w: e.contentRect.width, h: e.contentRect.height }))
    observer.observe(desk.current!)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    desk.current?.scrollTo(0, 0)
  }, [row.label, pair, base])
  return (
    <>
      <div className="ed-meta row">
        <div className="ed-info">
          <h2 className="ellipsis">
            {name} · {t(captions[row.action])}
          </h2>
          <span className="ellipsis">
            {t("epStamp")} {row.before ? "#" + row.before : "—"} → {row.issued ? "#" + row.issued : "—"}
          </span>
        </div>
        <span className="spacer" />
        {row.action === "replace" && (
          <Button
            size="sm"
            variant={pair ? "secondary" : "tertiary"}
            aria-pressed={pair}
            aria-label={t("edCompare")}
            onPress={() => {
              split(!compare)
              scale(0)
            }}
          >
            <Columns2 />
            <span>{t("edCompare")}</span>
          </Button>
        )}
        <div className="row ep-zoom">
          <Icon label={t("zoomOut")} disabled={percent <= 25} run={() => scale(Math.max(25, percent - 10))}>
            <Minus />
          </Icon>
          <Button size="sm" variant="ghost" aria-label={t("zoom")} onPress={() => scale(100)}>
            {percent}%
          </Button>
          <Icon label={t("zoomIn")} disabled={percent >= 200} run={() => scale(Math.min(200, percent + 10))}>
            <Plus />
          </Icon>
          <Icon label={t("spFit")} className={zoom ? "" : "chosen"} run={() => scale(0)}>
            <Maximize />
          </Icon>
        </div>
      </div>
      {row.action === "withdraw" && (
        <div className="ep-withdraw row">
          <FileMinus2 size={16} />
          {t("epOmit")}
        </div>
      )}
      <div className="ed-canvas" ref={desk} tabIndex={0} role="region" aria-label={t("spPages")}>
        <div className="ed-papers">
          {prior && base && (
            <div className="ed-panel ed-old" style={{ width: style.width }}>
              <span className="ed-caption ellipsis">
                {t("epFrom")} #{base} · {name}
              </span>
              <div className="ed-paper" style={style}>
                <OldProof key={base} projectId={id} seq={base} page={page} />
              </div>
            </div>
          )}
          {row.action !== "withdraw" && (
            <div className="ed-panel ed-new" style={{ width: style.width }}>
              <span className="ed-caption ellipsis">
                {t("edCurrent")} #{summary.seq} · {name}
              </span>
              <div className="ed-paper" style={style}>
                <Sheet page={page} layout={layout} />
              </div>
            </div>
          )}
        </div>
      </div>
    </>
  )
}

export function EditionPacket({ id, current, list, mayPrint, close }: Props) {
  const t = useT(),
    grid = useGridLabels()
  const { summary, layout } = current
  const seq = summary.seq
  const [base, setBase] = useState(summary.base)
  const [focus, setFocus] = useState<Focus>("all")
  const [ids, select] = useState<string[]>([])
  const [showKept, include] = useState(false)
  const [chosen, view] = useState("")
  const [retry, refresh] = useState(0)
  const [busy, wait] = useState(false)
  const [error, fail] = useState<unknown>()
  const issues = useMemo(() => new Map(list.map((s) => [s.seq, s])), [list])
  const copies: Record<string, string> = { first: t("epFirst") }
  for (let n = summary.base; n;) {
    const s = issues.get(n)
    if (!s) break
    copies["s" + n] = "#" + n + " · " + s.name + " · " + s.date
    n = s.base
  }
  const filters = { all: t("edAll"), roles: t("epRoles"), scenes: t("scenes") }
  const query = useMemo(() => ({ id, seq, base, focus, ids }), [id, seq, base, focus, ids])
  const [response, receive] = useState<{ query: typeof query; data?: Packet; error?: unknown }>()
  // Keep the checklist in place during multi-selection, but never show or
  // print a stale result while the next selection is being calculated.
  const result = response?.query === query ? response : undefined
  const packet = result?.data
  const choices =
    response?.query.focus === focus && response.query.base === base ? response.data?.choices : undefined
  useEffect(() => {
    let active = true
    const handle = setTimeout(
      () =>
        call<Packet>("editionPacket", query).then(
          (data) => {
            if (active) receive({ query, data })
          },
          (error) => {
            if (active) receive({ query, error })
          },
        ),
      ids.length ? 75 : 0,
    )
    return () => {
      active = false
      clearTimeout(handle)
    }
  }, [query, retry])
  const rows = packet?.rows ?? []
  const kept = rows.filter((r) => r.action === "keep").length
  const changed = rows.length - kept
  const withdrawn = rows.filter((r) => r.action === "withdraw").length
  const visible = showKept || !changed ? rows : rows.filter((r) => r.action !== "keep")
  const index = Math.max(
    0,
    visible.findIndex((r) => r.label === chosen),
  )
  const row = visible[index]
  const byNumber = useMemo(() => new Map(layout.pages.map((p) => [p.number, p])), [layout])
  const pages: IssuedPage[] = rows.flatMap((r) => (r.number === null ? [] : [byNumber.get(r.number)!]))
  const stamp = (n: number | null) => {
    const s = n ? issues.get(n) : null
    return s ? (
      <span className="ep-stamp row" title={[s.name, t(colorKey(s.color)), s.date].join(" · ")}>
        <i className="ed-dot" style={{ background: editionColors[s.color] }} />#{n}
      </span>
    ) : (
      <span>—</span>
    )
  }
  function choose(values: string[]) {
    select(values)
    view("")
    fail(undefined)
  }
  async function save(format: "csv" | "pdf") {
    if (!packet || busy || !(format === "pdf" ? pages.length : rows.length)) return
    wait(true)
    fail(undefined)
    try {
      const data = await call<string>(format === "pdf" ? "editionPacketPdf" : "editionPacketCsv", query)
      const name =
        summary.name +
        " - " +
        (base ? base + " to " : "") +
        seq +
        " - " +
        (format === "pdf" ? t("epTitle") : t("epSlip"))
      await download(name, format, data)
    } catch (e) {
      fail(e)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal.Backdrop
      className="proof-layer ed-layer"
      isOpen
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !busy) close()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog aria-label={t("epTitle")} className="ed-book ep-book">
          <header className="ed-bar row">
            <Icon label={t("back")} run={close} disabled={busy}>
              <ArrowLeft />
            </Icon>
            <strong className="ellipsis">{t("epTitle")}</strong>
            <span className="ed-book-name ellipsis">
              {base ? "#" + base + " · " + issues.get(base)?.name : t("epFirst")} → #{seq} · {summary.name}
            </span>
            <span className="spacer" />
            <Button
              size="sm"
              variant="tertiary"
              aria-label={t("epSlip")}
              isDisabled={busy || !rows.length}
              onPress={() => void save("csv")}
            >
              <FileSpreadsheet />
              <span>{t("epSlip")}</span>
            </Button>
            {mayPrint && (
              <Icon label={t("print")} disabled={busy || !pages.length} run={() => window.print()}>
                <Printer />
              </Icon>
            )}
            <Button
              size="sm"
              aria-label={t("edDownload")}
              isDisabled={busy || !pages.length}
              onPress={() => void save("pdf")}
            >
              {busy ? <Spinner size="sm" /> : <Download />}
              <span>{t("edDownload")}</span>
              <b>{pages.length}</b>
            </Button>
          </header>
          {!!error && (
            <div className="problem" role="alert">
              {failure(t, error)}
            </div>
          )}
          <div className="ep-stage" inert={busy}>
            <aside className="ep-setup">
              <div className="ed-output">
                <div className="row ep-target">
                  <i className="ed-swatch" style={{ background: editionColors[summary.color] }} />
                  <div className="ed-info">
                    <h2 className="ellipsis" title={summary.name}>
                      #{seq} · {summary.name}
                    </h2>
                    <span className="ellipsis">
                      {t(colorKey(summary.color))} · {summary.date}
                    </span>
                  </div>
                </div>
                <Picker
                  label={t("epFrom")}
                  options={copies}
                  value={base ? "s" + base : "first"}
                  change={(s) => {
                    setBase(s === "first" ? null : Number(s.slice(1)))
                    choose([])
                    include(false)
                  }}
                />
                <small>{t("epHint")}</small>
                <Picker
                  label={t("epScope")}
                  options={filters}
                  value={focus}
                  change={(s) => {
                    setFocus(s as Focus)
                    choose([])
                    include(false)
                  }}
                />
              </div>
              {focus !== "all" && (
                <>
                  {choices && (
                    <Choices
                      key={focus + base}
                      choices={choices}
                      selected={ids}
                      change={choose}
                      label={filters[focus]}
                    />
                  )}
                  <div className="ed-rail-note">
                    <Info size={15} />
                    <span>{t("epFull")}</span>
                  </div>
                </>
              )}
            </aside>
            <main className="ed-main">
              {result?.error ? (
                <div className="ed-empty" role="alert">
                  {failure(t, result.error)}
                  <Icon
                    label={t("edRefresh")}
                    run={() => {
                      receive(undefined)
                      refresh(retry + 1)
                    }}
                  >
                    <RefreshCw />
                  </Icon>
                </div>
              ) : !packet ? (
                <div className="ed-empty">
                  <Spinner aria-label={t("loading")} />
                </div>
              ) : row ? (
                <Proof id={id} current={current} base={base} row={row} />
              ) : (
                <div className="ed-empty">
                  <Files size={32} />
                  <p>{t(focus !== "all" && !ids.length ? "epSelect" : "edNoMatch")}</p>
                </div>
              )}
              {row && (
                <div className="ed-nav row">
                  <div className="row">
                    <Icon
                      label={grid("previous")}
                      run={() => view(visible[index - 1].label)}
                      disabled={index === 0}
                    >
                      <ChevronLeft />
                    </Icon>
                    <strong>
                      {index + 1} / {visible.length}
                    </strong>
                    <Icon
                      label={grid("next")}
                      run={() => view(visible[index + 1].label)}
                      disabled={index + 1 >= visible.length}
                    >
                      <ChevronRight />
                    </Icon>
                  </div>
                  <span className="ellipsis">
                    {!changed ? t("epRetain") : t("epPrint") + " · " + pages.length}
                  </span>
                </div>
              )}
            </main>
            <aside className="ep-list">
              <div className="ep-stats">
                <strong>{t("epList")}</strong>
                <div className="row" role="status">
                  <span>{t("epPrint")}</span>
                  <b>{pages.length}</b>
                </div>
                {!!withdrawn && (
                  <div className="row ep-alert">
                    <span>{t("epWithdraw")}</span>
                    <b>{withdrawn}</b>
                  </div>
                )}
                {!!kept &&
                  (changed ? (
                    <SelectionMark
                      label={t("epKept") + " · " + kept}
                      caption
                      checked={showKept}
                      set={include}
                    />
                  ) : (
                    <small>{t("epRetain")}</small>
                  ))}
              </div>
              <nav className="ed-page-list" aria-label={t("epList")}>
                <Windowed
                  items={visible}
                  size={18}
                  label={t("epList")}
                  cursor={{ index, select: (r) => view(r.label) }}
                >
                  {(item) => {
                    const Mark = icons[item.action]
                    const title = item.label === "Title" ? t("spTitlePage") : t("spPage") + " " + item.label
                    return (
                      <Button
                        key={item.label}
                        variant="ghost"
                        size="sm"
                        aria-current={row === item ? "page" : undefined}
                        aria-label={title + " · " + t(captions[item.action])}
                        onPress={() => view(item.label)}
                      >
                        <Mark className={"ep-" + item.action + "-icon"} />
                        <span className="ed-page-name">
                          <strong className="ellipsis">{title}</strong>
                          <small>{t(captions[item.action])}</small>
                        </span>
                        <span className="ep-stamps row">
                          {stamp(item.before)}
                          <ArrowRight />
                          {stamp(item.issued)}
                        </span>
                      </Button>
                    )
                  }}
                </Windowed>
              </nav>
            </aside>
          </div>
          <PrintSheets layout={layout} paper={summary.paper} pages={pages} />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
