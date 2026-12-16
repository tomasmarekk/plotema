import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Label, Spinner, TextField } from "@heroui/react"
import {
  ChevronLeft,
  ChevronRight,
  Columns2,
  LockKeyhole,
  Maximize,
  Minus,
  Plus,
  Search,
  X,
} from "lucide-react"
import { call } from "./api"
import { failure, useGridLabels, useT } from "./i18n"
import {
  changeKey,
  colorKey,
  editionColors,
  indexEdition,
  selectEdition,
  type Edition,
  type EditionSummary,
  type IssuedPage,
  type PageSelection,
} from "./editions"
import { PrintSheets, Sheet } from "./Paper"
import { Icon, Picker } from "./ui"
import { Windowed } from "./Windowed"

type Props = {
  projectId: string
  current: Edition
  list: EditionSummary[]
  showIndex: boolean
  hideIndex: () => void
  preview: boolean
  suspendPrint: boolean
  selection: (v: IssuedPage[]) => void
}

export function OldProof({ projectId, seq, page }: { projectId: string; seq: number; page: IssuedPage }) {
  const t = useT()
  const [data, set] = useState<Edition>(),
    [error, fail] = useState<unknown>()
  useEffect(() => {
    let active = true
    call<Edition>("editionRead", { id: projectId, seq }).then(
      (e) => {
        if (active) set(e)
      },
      (e) => {
        if (active) fail(e)
      },
    )
    return () => {
      active = false
    }
  }, [projectId, seq])
  const old = data?.layout.pages.find((p) => p.label === page.label)
  if (error) return <p role="alert">{failure(t, error)}</p>
  if (!data) return <Spinner aria-label={t("loading")} />
  return old ? (
    <Sheet page={old} layout={data.layout} />
  ) : (
    <div className="ed-no-prior">
      <Plus size={27} />
      {t("edNoBase")}
    </div>
  )
}

export function EditionViewer({
  projectId,
  current,
  list,
  showIndex,
  hideIndex,
  preview,
  suspendPrint,
  selection,
}: Props) {
  const t = useT(),
    grid = useGridLabels()
  const { layout, summary } = current
  const [mode, filter] = useState<PageSelection>(() =>
    preview && summary.base && summary.changed ? "changes" : "all",
  )
  const [range, type] = useState(""),
    [query, find] = useState("")
  const [number, go] = useState(-1),
    [zoom, setZoom] = useState(0),
    [compare, split] = useState(false)
  const [extent, resize] = useState({ w: 0, h: 0 })
  const desk = useRef<HTMLDivElement>(null)
  const index = useMemo(() => indexEdition(current), [current])
  const issues = useMemo(() => new Map([...list, summary].map((s) => [s.seq, s])), [summary, list])
  const pages = useMemo(() => selectEdition(current, mode, range), [current, mode, range])
  const byNumber = useMemo(() => new Map(index.map((row) => [row.page.number, row])), [index])
  const selected = Math.max(
    0,
    pages.findIndex((p) => p.number === number),
  )
  const page = pages[selected]
  const row = page && byNumber.get(page.number)
  const stamp = row && issues.get(row.change.issued)
  const q = query.toLocaleLowerCase().trim()
  const entries = useMemo(
    () =>
      pages.flatMap((p) => {
        const item = byNumber.get(p.number)
        return item && (!q || item.search.includes(q)) ? [item] : []
      }),
    [pages, q, byNumber],
  )
  const anchor = q
    ? 0
    : Math.max(
        0,
        entries.findIndex((e) => e.page === page),
      )
  const base = summary.base
  const pair = compare && !!base
  const panelWidth = (extent.w - (pair ? 52 : 32)) / (pair ? 2 : 1)
  const ratio = zoom
    ? zoom / 75
    : Math.max(0.26, Math.min(panelWidth / layout.width, (extent.h - 68) / layout.height))
  const percent = Math.round(ratio * 75)
  useLayoutEffect(() => {
    selection(pages)
  }, [selection, pages])
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([e]) => resize({ w: e.contentRect.width, h: e.contentRect.height }))
    observer.observe(desk.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    if (desk.current) desk.current.scrollTop = 0
  }, [page])
  function turn(delta: number) {
    const target = pages[selected + delta]
    if (target) go(target.number)
  }
  function choose(p: IssuedPage) {
    go(p.number)
    if (innerWidth <= 740) hideIndex()
  }
  const size = { width: layout.width * ratio, height: layout.height * ratio }
  const pageName = (p: IssuedPage) => (p.number ? t("spPage") + " " + p.label : t("spTitlePage"))
  return (
    <>
      <main
        className="ed-main"
        onKeyDown={(event) => {
          if (event.target instanceof HTMLInputElement || event.altKey || event.metaKey || event.ctrlKey)
            return
          if (event.key === "PageUp" || event.key === "PageDown") {
            event.preventDefault()
            turn(event.key === "PageUp" ? -1 : 1)
          }
        }}
      >
        <div className="ed-meta row">
          <i className="ed-swatch" style={{ background: editionColors[summary.color] }} />
          <div className="ed-info">
            <h2 className="ellipsis" title={summary.name}>
              #{summary.seq} · {summary.name}
            </h2>
            <span className="ellipsis" title={summary.author}>
              {[
                t(colorKey(summary.color)),
                summary.date,
                summary.paper === "a4" ? "A4" : t("spLetter"),
                t("edSaved") + " #" + summary.revision,
                summary.author,
              ]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
          <span className="spacer" />
          {base && (
            <span className="ed-lock row">
              <LockKeyhole size={13} />
              {t("edLocked")} #{base}
            </span>
          )}
          {base && (
            <Button
              variant={compare ? "secondary" : "tertiary"}
              size="sm"
              isDisabled={!page}
              aria-label={t("edCompare")}
              aria-pressed={compare}
              onPress={() => {
                split(!compare)
                setZoom(0)
              }}
            >
              <Columns2 />
              <span>{t("edCompare")}</span>
            </Button>
          )}
        </div>
        <div className="ed-canvas" ref={desk} tabIndex={0} role="region" aria-label={t("spPages")}>
          {page ? (
            <div className="ed-papers">
              {pair && (
                <div className="ed-panel ed-old" style={{ width: size.width }}>
                  <span className="ed-caption ellipsis">
                    {t("edPrevious")} #{base} · {pageName(page)}
                  </span>
                  <div className="ed-paper" style={size}>
                    <OldProof projectId={projectId} seq={base} page={page} />
                  </div>
                </div>
              )}
              <div className="ed-panel ed-new" style={{ width: size.width }}>
                <span className="ed-caption ellipsis">
                  {pair ? t("edCurrent") + " · " : ""}
                  {pageName(page)}
                  {row && " · " + t(changeKey[row.change.kind])}
                </span>
                <div className="ed-paper" style={size}>
                  <Sheet page={page} layout={layout} />
                </div>
              </div>
            </div>
          ) : (
            <p className="ed-nothing">{t(mode === "range" ? "edBadRange" : "edNoMatch")}</p>
          )}
        </div>
        <div className="ed-nav row">
          <div className="row">
            <Icon label={grid("previous")} run={() => turn(-1)} disabled={!selected}>
              <ChevronLeft />
            </Icon>
            <strong className="ellipsis">{page ? pageName(page) : "—"}</strong>
            <Icon label={grid("next")} run={() => turn(1)} disabled={selected + 1 >= pages.length}>
              <ChevronRight />
            </Icon>
          </div>
          {row && stamp && (
            <div className="ed-last row" title={stamp.name}>
              <i style={{ background: editionColors[stamp.color] }} className="ed-dot" />
              {t("edRetained")} #{stamp.seq}
              <span>·</span>
              {t("edMarks")} {row.change.marks}
            </div>
          )}
          <div className="row">
            <Icon
              label={t("zoomOut")}
              disabled={percent <= 25}
              run={() => setZoom(Math.max(25, percent - 10))}
            >
              <Minus />
            </Icon>
            <Button size="sm" variant="ghost" aria-label={t("zoom")} onPress={() => setZoom(100)}>
              {percent}%
            </Button>
            <Icon
              label={t("zoomIn")}
              disabled={percent >= 200}
              run={() => setZoom(Math.min(200, percent + 10))}
            >
              <Plus />
            </Icon>
            <Icon className={zoom ? "" : "chosen"} label={t("spFit")} run={() => setZoom(0)}>
              <Maximize />
            </Icon>
          </div>
        </div>
      </main>
      {showIndex && (
        <aside className="ed-right">
          <div className="ed-output">
            <Picker
              value={mode}
              label={t("spSelectedPages")}
              options={{ all: t("edAll"), ...(base ? { changes: t("edChanged") } : {}), range: t("edRange") }}
              change={(v) => {
                filter(v as PageSelection)
                find("")
                go(-1)
              }}
            />
            {mode === "range" && (
              <>
                <TextField
                  fullWidth
                  isInvalid={!pages.length}
                  value={range}
                  onChange={(v) => {
                    type(v)
                    go(-1)
                  }}
                >
                  <Label>{t("edLabels")}</Label>
                  <Input autoFocus maxLength={8192} placeholder="1, 2A–4" />
                </TextField>
                {range && !pages.length ? (
                  <small className="proof-warning" role="alert">
                    {t("edBadRange")}
                  </small>
                ) : (
                  <small>{t("edRangeHint")}</small>
                )}
              </>
            )}
            <div className="ed-counts row">
              <span>{t("spPageCount")}</span>
              <strong>
                {pages.length} / {summary.pageCount}
              </strong>
            </div>
            <div className="ed-counts row">
              <span>{t("edChanged")}</span>
              <strong>{summary.changed}</strong>
            </div>
          </div>
          <div className="ed-search">
            <div className="row search">
              <Search size={14} />
              <Input
                aria-label={t("edFind")}
                title={t("edFind")}
                placeholder={t("edFind")}
                value={query}
                onChange={(e) => find(e.target.value)}
              />
              {query && (
                <Icon label={t("clear")} run={() => find("")}>
                  <X />
                </Icon>
              )}
            </div>
          </div>
          <nav className="ed-page-list" aria-label={t("edPageList")}>
            {entries.length === 0 && <small>{t("edNoMatch")}</small>}
            <Windowed
              key={q + "-" + (page?.label ?? "") + "-" + mode}
              size={25}
              initialIndex={anchor}
              items={entries}
              label={t("edPageList")}
            >
              {({ page: p, first, change }) => {
                const color = issues.get(change.issued)?.color ?? "white"
                const title = p.number === 0 ? t("spTitlePage") : (first?.title ?? t("edOmitted"))
                return (
                  <Button
                    key={p.label}
                    size="sm"
                    variant="ghost"
                    aria-label={pageName(p) + " · " + title}
                    aria-current={page === p ? "page" : undefined}
                    onPress={() => choose(p)}
                  >
                    <span
                      className="ed-label"
                      style={{ background: editionColors[color] }}
                      title={pageName(p)}
                    >
                      {p.number ? p.label : "T"}
                    </span>
                    <span className="ed-page-name">
                      <strong className="ellipsis" title={title}>
                        {title}
                      </strong>
                      <small>
                        {t(changeKey[change.kind])} · #{change.issued}
                      </small>
                    </span>
                    {change.marks > 0 && (
                      <span className="ed-star" aria-label={t("edMarks") + " " + change.marks}>
                        *
                      </span>
                    )}
                  </Button>
                )
              }}
            </Windowed>
          </nav>
          <small className="ed-rail-note">{t("edContact")}</small>
        </aside>
      )}
      {!preview && !suspendPrint && <PrintSheets pages={pages} layout={layout} paper={summary.paper} />}
    </>
  )
}
