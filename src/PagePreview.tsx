import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Sheet, PrintSheets } from "./Paper"
import { Button, Input, Modal, Spinner, TextField, Label } from "@heroui/react"
import {
  ArrowLeft,
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Maximize,
  Minus,
  Pencil,
  Plus,
  Printer,
  SlidersHorizontal,
} from "lucide-react"
import { call, desktop, download } from "./api"
import { failure, useGridLabels, useT } from "./i18n"
import { number, type Project, type Scene } from "./model"
import { pageScenes, printRequest, selectProof, type Layout, type Paper } from "./pageProof"
import { Icon, Picker, SelectionMark } from "./ui"
import type { SetupBook, SetupScene } from "./screenplaySetup"
import { Windowed } from "./Windowed"
import "./pageProof.css"

type Props = {
  close: () => void
  jump: (id: string) => void
} & (
  | { project: Project; paged?: false; order?: Scene[]; start?: number; visits?: boolean }
  | { project: SetupBook; paged: true; path?: import("./reading").SavedVisit[]; start: number; end: number; controls: React.ReactNode; denied: () => void; stale: () => void }
)

// The outline follows the visit index because a route can revisit a scene.
// Keep the number of mounted HeroUI controls independent of script length.
function ProofOutline({
  order,
  start,
  assigned,
  sceneMap,
  sceneIndex,
  cover,
  onCover,
  open,
}: {
  order: SetupScene[]
  start: number
  assigned: boolean
  sceneMap: Map<number, number>
  sceneIndex?: number
  cover: boolean
  onCover: boolean
  open: (n: number, scene?: number) => void
}) {
  const t = useT(),
    batch = 28,
    omitted = t("spOmitted")
  const [query, setQuery] = useState("")
  const q = query.toLocaleLowerCase().trim()
  const items = useMemo(() => {
    const entries = [...sceneMap]
    if (!q) return entries
    return entries.filter(([i]) => {
      const s = order[i]
      const label = assigned ? s.productionNumber : number(i + start)
      return [label, label && "#" + label, s.omitted ? omitted : s.title, s.omitted ? "" : s.heading].some(
        (field) => field?.toLocaleLowerCase().includes(q),
      )
    })
  }, [order, start, assigned, sceneMap, q, omitted])
  const anchor = q
    ? 0
    : Math.max(
        0,
        items.findIndex(([i]) => i === sceneIndex),
      )
  return (
    <nav aria-label={t("scenes")} className="proof-scenes">
      <h2>{t("outline")}</h2>
      {(sceneMap.size > batch || query) && (
        <Input
          className="proof-find"
          aria-label={t("spSearch")}
          placeholder={t("spSearch")}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
      )}
      {!items.length && q && <small>{t("noResults")}</small>}
      {cover && !q && (
        <Button
          size="sm"
          variant="ghost"
          aria-current={onCover ? "page" : undefined}
          onPress={() => {
            open(0)
          }}
        >
          <FileText />
          <span className="ellipsis">{t("spTitlePage")}</span>
        </Button>
      )}
      <Windowed
        key={q + "-" + (sceneIndex ?? "cover")}
        items={items}
        size={batch}
        initialIndex={anchor}
        label={t("scenes")}
      >
        {([i, n]) => {
          const s = order[i]
          return (
            <Button
              key={i}
              size="sm"
              variant="ghost"
              aria-current={i === sceneIndex ? "page" : undefined}
              onPress={() => {
                open(n, i)
              }}
            >
              <span className="ordinal">{assigned ? (s.productionNumber ?? "–") : number(i + start)}</span>
              <span className="ellipsis">{s.omitted ? t("spOmitted") : s.title}</span>
              <small>{n}</small>
            </Button>
          )
        }}
      </Windowed>
    </nav>
  )
}

function PageInput({ current, go }: { current: number; go: (page: number) => void }) {
  const t = useT()
  const [value, set] = useState(String(current))
  return (
    <Input
      aria-label={t("spOpenPage")}
      inputMode="numeric"
      value={value}
      onChange={(e) => set(e.target.value)}
      onFocus={(e) => e.target.select()}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault()
          e.currentTarget.blur()
        }
      }}
      onBlur={() => {
        set(String(current))
        if (/^\d{1,4}$/.test(value)) go(Number(value))
      }}
    />
  )
}

export function PagePreview(props: Props) {
  const { project, start = 0, close, jump } = props
  const full = props.paged ? undefined : props.project
  const route = props.paged ? undefined : props.order ?? full?.scenes
  const path = props.paged ? props.path : undefined
  const visits = props.paged ? !!path : !!props.visits
  const end = props.paged ? props.end : undefined
  const order = useMemo(
    () => route ?? (path ? path.map((visit) => project.scenes[visit.position]) : project.scenes.slice(start, end)),
    [route, project, start, end, path],
  )
  const t = useT()
  const grid = useGridLabels()
  const [sidebar, toggle] = useState(() => innerWidth > 740)
  const [paper, setPaper] = useState<Paper>("letter")
  const [includeTitle, title] = useState(true),
    [contact, reveal] = useState(false)
  const assigned = !visits && project.scenes.some((s) => s.productionNumber)
  const [showNumbers, numbers] = useState(() => assigned || visits || order.length !== project.scenes.length)
  const [mode, select] = useState("all"),
    [range, enter] = useState("")
  const [position, setPage] = useState(0),
    [selected, selectScene] = useState<number>(),
    [zoom, scale] = useState(0)
  const [busy, saving] = useState(false),
    [error, fail] = useState<unknown>()
  const viewport = useRef<HTMLDivElement>(null)
  const [bounds, resize] = useState({ w: 0, h: 0 })
  const request = useMemo(() => {
    const options = { paper, includeTitle, contact, showNumbers }
    return full && route
      ? printRequest(full, route, start, visits, options)
      : { id: project.id, revision: project.revision, start, end, visits: path, options }
  }, [project, full, route, start, end, path, visits, paper, includeTitle, contact, showNumbers])
  useEffect(() => {
    if (end === undefined) return
    setPage(0)
    selectScene(undefined)
    select("all")
    enter("")
  }, [start, end])
  const [result, set] = useState<{ request: typeof request; layout?: Layout; error?: unknown }>()
  useEffect(() => {
    const task = new AbortController()
    fail(undefined)
    call<Layout>(full ? "paginate" : "scriptProof", request, task.signal).then(
      (layout) => {
        if (!task.signal.aborted) set({ request, layout })
      },
      (error) => {
        if (!task.signal.aborted) set({ request, error })
      },
    )
    return () => task.abort()
  }, [request, full])
  const ready = result?.request === request
  const layout = ready ? result.layout : undefined
  const problem = ready ? (result.error ?? error) : undefined
  const code = (problem as { code?: string })?.code
  useEffect(() => {
    if (props.paged && code === "forbidden") props.denied()
  }, [code])
  const leave = props.paged && code === "conflict" ? props.stale : close
  const pages = useMemo(() => (layout ? selectProof(layout, mode, range) : []), [layout, mode, range])
  const sceneMap = useMemo(
    () => (layout ? pageScenes({ ...layout, pages }) : new Map<number, number>()),
    [layout, pages],
  )
  const count = layout ? layout.pages.length - Number(includeTitle) : 0
  const current = pages.findIndex((p) => p.number === position)
  const index = Math.max(0, current),
    page = pages[index]
  const fit = layout ? Math.min((bounds.w - 44) / layout.width, (bounds.h - 44) / layout.height) : 1
  const ratio = zoom ? zoom / 75 : Math.max(0.15, fit)
  const percent = Math.round(ratio * 75)
  const printable = typeof window.print === "function" && (!desktop || /Windows/i.test(navigator.userAgent))
  useLayoutEffect(() => {
    const box = viewport.current!
    const ob = new ResizeObserver(([entry]) =>
      resize({ w: entry.contentRect.width, h: entry.contentRect.height }),
    )
    ob.observe(box)
    const collapse = () => {
      if (innerWidth <= 740) toggle(false)
    }
    window.addEventListener("resize", collapse)
    return () => {
      ob.disconnect()
      window.removeEventListener("resize", collapse)
    }
  }, [])
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [page])
  function go(number: number, scene?: number) {
    setPage(number)
    selectScene(scene)
  }
  const turn = (i: number) => {
    if (pages[i]) go(pages[i].number)
  }
  async function save() {
    if (!pages.length || busy) return
    saving(true)
    fail(undefined)
    try {
      const data = await call<string>(full ? "screenplayPdf" : "scriptProofPdf", {
        ...request, pages: pages.map((p) => p.number),
      })
      await download(project.title, "pdf", data)
    } catch (e) {
      fail(e)
    } finally {
      saving(false)
    }
  }
  const visible = new Set(pages.map((p) => p.number))
  const sceneIndex =
    selected !== undefined && sceneMap.get(selected) === page?.number
      ? selected
      : page?.lines.find((l) => l.scene !== undefined)?.scene
  const active = sceneIndex === undefined ? undefined : order[sceneIndex]
  const invalid = !!layout && !pages.length
  return (
    <Modal.Backdrop
      isOpen
      className="proof-layer"
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) leave()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="proof" aria-label={t("spPages")}>
          <header className="proof-bar row">
            <Icon label={t("back")} run={leave} disabled={busy}>
              <ArrowLeft />
            </Icon>
            <Icon label={t("settings")} run={() => toggle(!sidebar)} className={sidebar ? "chosen" : ""}>
              <SlidersHorizontal />
            </Icon>
            <strong className="ellipsis">{t("spPages")}</strong>
            <span className="proof-name ellipsis">{project.title}</span>
            <span className="spacer" />
            <Icon
              label={t("spToScript")}
              disabled={!active || busy}
              run={() => {
                if (active) jump(active.id)
              }}
            >
              <Pencil />
            </Icon>
            {printable && (
              <Button
                size="sm"
                variant="tertiary"
                aria-label={t("print")}
                isDisabled={!page || busy}
                onPress={() => window.print()}
              >
                <Printer />
                <span>{t("print")}</span>
              </Button>
            )}
            <Button
              size="sm"
              aria-label={t("spSavePdf")}
              isDisabled={!page || busy}
              onPress={() => void save()}
            >
              {busy ? <Spinner size="sm" /> : <Download />}
              <span>{t("spSavePdf")}</span>
            </Button>
          </header>
          {!!problem && (
            <div className="problem" role="alert">
              {failure(t, problem)}
            </div>
          )}
          <div
            className="proof-desk"
            onKeyDown={(e) => {
              if (e.target instanceof HTMLInputElement || e.ctrlKey || e.altKey || e.metaKey) return
              if (e.key === "PageUp" || e.key === "PageDown") {
                e.preventDefault()
                turn(index + (e.key === "PageUp" ? -1 : 1))
              }
            }}
          >
            {sidebar && (
              <aside aria-label={t("spEdition")} className="proof-rail">
                <div className="proof-fields">
                  <Picker
                    label={t("spPaper")}
                    options={{ letter: t("spLetter"), a4: "A4" }}
                    value={paper}
                    change={(v) => setPaper(v as Paper)}
                  />
                  <SelectionMark caption label={t("spShowNumbers")} checked={showNumbers} set={numbers} />
                  {showNumbers && assigned && order.some((s) => !s.productionNumber) && (
                    <small>{t("spNumbersHint")}</small>
                  )}
                  <SelectionMark
                    caption
                    label={t("spIncludeTitle")}
                    checked={includeTitle}
                    set={(v) => {
                      title(v)
                      reveal(false)
                      if (mode === "title") select("all")
                    }}
                  />
                  {includeTitle && (project.titlePage?.contact || (props.paged && props.project.hasContact)) && (
                    <SelectionMark caption label={t("spIncludeContact")} checked={contact} set={reveal} />
                  )}
                </div>
                {props.paged && props.controls}
                <div className="proof-fields">
                  <Picker
                    label={t("spPageCount")}
                    options={{
                      all: t("spAllPages"),
                      ...(includeTitle ? { title: t("spTitleOnly") } : {}),
                      range: t("spPageRange"),
                    }}
                    value={mode}
                    change={(v) => {
                      select(v)
                      go(0)
                      fail(undefined)
                    }}
                  />
                  {mode === "range" && (
                    <TextField
                      fullWidth
                      isInvalid={invalid}
                      value={range}
                      onChange={(v) => {
                        enter(v)
                        fail(undefined)
                      }}
                    >
                      <Label>{t("spBody")}</Label>
                      <Input autoFocus placeholder="1–3, 5" maxLength={4096} />
                    </TextField>
                  )}
                  {invalid ? (
                    <div className="proof-warning" role="alert">
                      {t("spBadRange")}
                    </div>
                  ) : (
                    <small>{mode === "range" ? t("spRangeHint") : t("spPdfHint")}</small>
                  )}
                  <div className="row">
                    {t("spSelectedPages")}
                    <span className="spacer" />
                    <strong>
                      {pages.length} / {layout?.pages.length ?? "–"}
                    </strong>
                  </div>
                </div>
                {layout && pages.length > 0 && (
                  <ProofOutline
                    key={mode}
                    order={order}
                    start={start}
                    assigned={assigned}
                    sceneMap={sceneMap}
                    sceneIndex={sceneIndex}
                    cover={visible.has(0)}
                    onCover={page.number === 0}
                    open={(n, i) => {
                      go(n, i)
                      if (innerWidth <= 740) toggle(false)
                    }}
                  />
                )}
              </aside>
            )}
            <main className="proof-main">
              {invalid && !sidebar && (
                <div className="problem" role="alert">
                  {t("spBadRange")}
                </div>
              )}
              <div className="proof-scroll" tabIndex={0} ref={viewport}>
                {!ready && <Spinner aria-label={t("loading")} />}
                {page && layout && (
                  <div
                    className="proof-frame"
                    style={{ width: layout.width * ratio, height: layout.height * ratio }}
                  >
                    <Sheet page={page} layout={layout} />
                  </div>
                )}
              </div>
              <footer className="proof-nav row">
                <div className="row">
                  <Icon label={t("spFirst")} run={() => turn(0)} disabled={index === 0}>
                    <ChevronFirst />
                  </Icon>
                  <Icon label={grid("previous")} run={() => turn(index - 1)} disabled={index === 0}>
                    <ChevronLeft />
                  </Icon>
                  {page?.number === 0 ? (
                    <strong>{t("spTitlePage")}</strong>
                  ) : (
                    <>
                      <PageInput
                        key={page?.number ?? 0}
                        current={page?.number ?? 0}
                        go={(n) => {
                          if (visible.has(n)) go(n)
                        }}
                      />
                      <span>/ {count}</span>
                    </>
                  )}
                  <Icon label={grid("next")} run={() => turn(index + 1)} disabled={index + 1 >= pages.length}>
                    <ChevronRight />
                  </Icon>
                  <Icon
                    label={t("spLast")}
                    run={() => turn(pages.length - 1)}
                    disabled={index + 1 >= pages.length}
                  >
                    <ChevronLast />
                  </Icon>
                </div>
                <div className="row">
                  <Icon
                    label={t("zoomOut")}
                    disabled={!page || percent <= 25}
                    run={() => scale(Math.max(25, percent - 10))}
                  >
                    <Minus />
                  </Icon>
                  <Button size="sm" variant="ghost" aria-label={t("zoom")} onPress={() => scale(100)}>
                    {percent}%
                  </Button>
                  <Icon
                    label={t("zoomIn")}
                    disabled={!page || percent >= 200}
                    run={() => scale(Math.min(200, percent + 10))}
                  >
                    <Plus />
                  </Icon>
                  <Icon label={t("spFit")} className={!zoom ? "chosen" : ""} run={() => scale(0)}>
                    <Maximize />
                  </Icon>
                </div>
              </footer>
            </main>
          </div>
          <PrintSheets layout={layout} pages={pages} paper={paper} />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
