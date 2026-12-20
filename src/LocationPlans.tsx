import { useState, useRef, useMemo, useEffect, useEffectEvent, useLayoutEffect, useContext } from "react"
import { createPortal, flushSync } from "react-dom"
import { Button, Modal, Spinner, Tooltip } from "@heroui/react"
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  FileImage,
  Printer,
  SlidersHorizontal,
  Minus,
  Plus,
  Focus,
  Layers,
  Files,
} from "lucide-react"
import { call, desktop, download, type Failure } from "./api"
import { Language, failure, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import type { Project } from "./model"
import { initialScope, listPlans, planSelection, type Catalog } from "./planSelection"
import { preparePlans, verifyPlans, type PlanSource } from "./planSource"
import { composePlans, browserMeasure, planHtml, type Sheet, type Paper } from "./planSheets"
import { PlanOptions } from "./PlanOptions"
import "./locationPlans.css"

type Props = { flush: (reload?: boolean) => Promise<Project>; paged?: boolean; close: () => void; locationId: string; floorId: string }
export function LocationPlans({ flush, paged, close, locationId, floorId }: Props) {
  const t = useT(),
    [catalog, set] = useState<Catalog>(),
    [error, warn] = useState<unknown>(),
    [attempt, retry] = useState(0)
  const prepare = useEffectEvent(async () => {
    if (paged) return flush(attempt > 0)
    const p = await flush()
    return attempt ? call<Project>("get", { id: p.id }) : p
  })
  useEffect(() => {
    let alive = true
    prepare()
      .then((p) => listPlans(p, locationId))
      .then((c) => {
        if (alive) set(c)
      })
      .catch((e) => {
        if (alive) warn(e)
      })
    return () => {
      alive = false
    }
  }, [attempt, locationId])
  const reload = () => {
    set(undefined)
    warn(undefined)
    retry((v) => v + 1)
  }
  if (!catalog)
    return (
      <Popup title={t("lpTitle")} close={close}>
        {error ? (
          <>
            <p role="alert">{failure(t, error)}</p>
            <Button onPress={reload}>{t("retry")}</Button>
          </>
        ) : (
          <Spinner aria-label={t("loading")} />
        )}
      </Popup>
    )
  return <Desk {...{ catalog, floorId, close, reload }} />
}

function previewUrl(page: Sheet) {
  return URL.createObjectURL(new Blob([page.svg], { type: "image/svg+xml;charset=utf-8" }))
}
function Photo({ page, alt }: { page: Sheet; alt: string }) {
  const ref = useRef<HTMLImageElement>(null)
  useLayoutEffect(() => {
    const url = previewUrl(page)
    ref.current!.src = url
    return () => URL.revokeObjectURL(url)
  }, [page])
  return <img ref={ref} alt={alt} draggable={false} />
}

const printable = typeof window.print === "function" && (!desktop || /Windows/i.test(navigator.userAgent))
type Format = "svg" | "html" | "print"
function Desk({
  catalog,
  floorId,
  close,
  reload,
}: {
  catalog: Catalog
  floorId: string
  close: () => void
  reload: () => void
}) {
  const t = useT(),
    language = useContext(Language)
  const [scope, update] = useState(() =>
    initialScope(catalog.floors.some((f) => f.id === floorId) ? floorId : ""),
  )
  const [grid, setGrid] = useState(true),
    [paper, setPaper] = useState<Paper>("a4")
  const [fullPage, layout] = useState(false)
  const [sidebar, settings] = useState(() => innerWidth >= 800)
  const [zoom, magnify] = useState(1),
    [index, turn] = useState(0)
  const [source, receive] = useState<PlanSource>()
  const [error, warn] = useState<unknown>(),
    [attempt, retry] = useState(0)
  const [printing, showPrint] = useState(false),
    [busy, wait] = useState<Format>()
  const selection = useMemo(() => planSelection(catalog, scope), [scope, catalog])
  const { request, rows, total, problem } = selection
  const printArea = useRef<HTMLDivElement>(null)
  const exportButton = useRef<HTMLElement | null>(null)
  // Disabling an export button can leave focus on the document body or
  // the dialog itself. Respect a user who moved to another control.
  useLayoutEffect(() => {
    if (busy) return
    const trigger = exportButton.current
    exportButton.current = null
    if (!trigger?.isConnected || document.querySelector(".session-lock")) return
    const focused = document.activeElement
    if (focused === document.body || focused === trigger.closest(".lp-desk"))
      trigger.focus({ preventScroll: true })
  }, [busy])
  const active = useRef(false),
    locked = useRef(false)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  useEffect(() => {
    let stale = false
    warn(undefined)
    receive(undefined)
    if (problem) return
    const timeout = window.setTimeout(() => {
      preparePlans(request).then(
        (result) => {
          if (!stale) receive(result)
        },
        (e) => {
          if (!stale) warn(e)
        },
      )
    }, 140)
    return () => {
      stale = true
      clearTimeout(timeout)
    }
  }, [request, problem, attempt])
  const result = useMemo(() => {
    if (!source || source.request !== request) return
    try {
      return { pages: composePlans(source, paper, grid, t, browserMeasure(), fullPage) }
    } catch (e) {
      return { error: e }
    }
  }, [source, request, paper, grid, language, fullPage])
  const sheets = result?.pages ?? []
  const current = Math.min(index, Math.max(0, sheets.length - 1))
  const page = sheets[current]
  const fault = error || result?.error
  const { code, message } = (fault || {}) as Failure
  const conflict = code === "conflict"
  const reason = problem
    ? t(problem)
    : conflict
      ? t("lpConflict")
      : message?.startsWith("Atlas handoff exceeds")
        ? t("lpBig")
        : fault
          ? failure(t, fault)
          : undefined
  const ready = !!page && !busy && !reason
  const scale = (value: number) => magnify(Math.min(3, Math.max(0.5, Math.round(value * 100) / 100)))
  const slider = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    slider.current
      ?.querySelector('[aria-current="page"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" })
  }, [current, page])
  const viewport = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    viewport.current?.scrollTo(0, 0)
  }, [page])
  async function send(format: Format) {
    if (locked.current || !source || source.request !== request || !ready) return
    locked.current = true
    wait(format)
    try {
      await verifyPlans(source)
      if (!active.current || document.querySelector(".session-lock")) return
      const name = catalog.location.slice(0, 60) + " - " + t("lpTitle") + " - r" + catalog.revision
      if (format === "html")
        await download(
          name,
          "html",
          planHtml(sheets, paper, catalog.location + " · " + t("lpTitle"), language),
        )
      else if (format === "svg") await download(name + " - " + (current + 1), "svg", page.svg)
      else {
        flushSync(() => showPrint(true))
        const images = Array.from(printArea.current?.querySelectorAll("img") ?? [])
        if (images.length !== sheets.length) throw { code: "lpImage" }
        await Promise.all(images.map((i) => i.decode()))
        if (active.current && !document.querySelector(".session-lock")) window.print()
      }
    } catch (e) {
      if (active.current) warn(e)
    } finally {
      locked.current = false
      if (active.current) {
        wait(undefined)
        showPrint(false)
      }
    }
  }
  const move = (d: number) => turn(Math.min(sheets.length - 1, Math.max(0, current + d)))
  const buttons = [
    ...(printable
      ? ([{ format: "print", label: t("print"), hint: t("print"), icon: Printer }] as const)
      : []),
    { format: "svg", label: t("lpSvg"), hint: t("lpSvgHint"), icon: FileImage },
    { format: "html", label: t("lpHtml"), hint: t("lpHtmlHint"), icon: Download },
  ] as const
  useEffect(() => {
    function keys(e: KeyboardEvent) {
      if (document.querySelector(".session-lock")) return
      // An export button can keep its tooltip open after a download.
      // Route Escape back to the map without dismissing the parent editor.
      if (
        e.key === "Escape" && !e.isComposing && !locked.current &&
        e.target instanceof Element &&
        (e.target.matches(".lp-desk") || e.target.closest(".lp-desk .lp-download"))
      ) {
        e.preventDefault()
        e.stopPropagation()
        close()
        return
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "p" && printable) {
        e.preventDefault()
        void send("print")
        return
      }
      if (
        !ready ||
        (e.target instanceof HTMLInputElement && e.target.type !== "checkbox") ||
        e.altKey ||
        e.ctrlKey ||
        e.metaKey
      )
        return
      if (e.key === "PageUp" || e.key === "PageDown") {
        move(e.key === "PageUp" ? -1 : 1)
        e.preventDefault()
      }
    }
    window.addEventListener("keydown", keys, true)
    return () => window.removeEventListener("keydown", keys, true)
  })
  const guardClose = () => {
    if (!locked.current) close()
  }
  return (
    <Modal.Backdrop
      isOpen
      className="lp-layer"
      isKeyboardDismissDisabled={!!busy}
      onOpenChange={(v) => {
        if (!v) guardClose()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="lp-desk" aria-label={t("lpTitle")}>
          <header className="lp-head row">
            <Icon label={t("back")} run={guardClose} disabled={!!busy}>
              <ArrowLeft />
            </Icon>
            <Icon
              label={t("settings")}
              run={() => settings(!sidebar)}
              className={sidebar ? "lp-on" : ""}
              disabled={!!busy}
            >
              <SlidersHorizontal />
            </Icon>
            <strong className="ellipsis">{t("lpTitle")}</strong>
            <span className="ellipsis lp-name">
              {catalog.location} · {t("revision")} {catalog.revision}
            </span>
            <span className="spacer" />
            {buttons.map(({ format, label, hint, icon: Symbol }) => (
              <Tooltip delay={400} key={format}>
                <Button
                  className="lp-download"
                  size="sm"
                  isDisabled={!ready}
                  variant={format === "html" ? "primary" : format === "svg" ? "tertiary" : "ghost"}
                  aria-label={label}
                  onPress={(event) => {
                    if (event.target instanceof HTMLElement) exportButton.current = event.target
                    void send(format)
                  }}
                >
                  {busy === format ? <Spinner size="sm" /> : <Symbol size={15} />}
                  <span>{label}</span>
                </Button>
                <Tooltip.Content>{hint}</Tooltip.Content>
              </Tooltip>
            ))}
          </header>
          <div className="lp-work">
            {sidebar && (
              <div className="lp-settings" inert={!!busy}>
                <PlanOptions
                  {...{ catalog, scope, rows, total, grid, setGrid, paper, setPaper, fullPage }}
                  layout={(value) => {
                    layout(value)
                    turn(0)
                  }}
                  update={(s) => {
                    update(s)
                    turn(0)
                  }}
                  done={() => settings(false)}
                />
              </div>
            )}
            <section className="lp-view" aria-label={t("sdProof")}>
              {reason ? (
                <div className="lp-feedback" role={problem === "lpEmpty" ? "status" : "alert"}>
                  <Layers size={26} />
                  <p>{reason}</p>
                  {!problem && (
                    <Button
                      size="sm"
                      variant="tertiary"
                      onPress={() => (conflict ? reload() : retry((a) => a + 1))}
                    >
                      {t(conflict ? "readerRefresh" : "retry")}
                    </Button>
                  )}
                </div>
              ) : page ? (
                <div className="lp-viewport" ref={viewport}>
                  <div className="lp-scroll">
                    <div
                      className="lp-paper"
                      style={{
                        width: `min(${100 * zoom}cqw,${(page.width / page.height) * 100 * zoom}cqh)`,
                        aspectRatio: page.width + "/" + page.height,
                      }}
                    >
                      <div className="lp-sheet">
                        <Photo page={page} alt={page.name + " · " + t("spPage") + " " + (current + 1)} />
                      </div>
                    </div>
                  </div>
                </div>
              ) : (
                <Spinner className="lp-loader" size="lg" aria-label={t("loading")} />
              )}
              <footer className="row lp-nav">
                <Icon label={t("lpPrevious")} disabled={!ready || current === 0} run={() => move(-1)}>
                  <ChevronLeft />
                </Icon>
                <span aria-live="polite">
                  {page ? current + 1 : 0} / {sheets.length}
                </span>
                <Icon
                  label={t("lpNext")}
                  disabled={!ready || current + 1 >= sheets.length}
                  run={() => move(1)}
                >
                  <ChevronRight />
                </Icon>
                <small className="lp-caption ellipsis">{page?.name}</small>
                <span className="spacer" />
                <Icon label={t("zoomOut")} disabled={!page || zoom <= 0.5} run={() => scale(zoom / 1.2)}>
                  <Minus />
                </Icon>
                <span>{Math.round(zoom * 100)}%</span>
                <Icon label={t("zoomIn")} disabled={!page || zoom >= 3} run={() => scale(zoom * 1.2)}>
                  <Plus />
                </Icon>
                <Icon label={t("spFit")} run={() => scale(1)}>
                  <Focus />
                </Icon>
              </footer>
            </section>
            {page && !reason && (
              <aside className="lp-pages" ref={slider} aria-label={t("spPageCount")}>
                <div className="row">
                  <Files size={15} />
                  {t("spPageCount")} · {sheets.length}
                </div>
                {sheets.map((p, i) => (
                  <Button
                    variant="ghost"
                    key={i}
                    size="sm"
                    aria-current={current === i ? "page" : undefined}
                    aria-label={t("spPage") + " " + (i + 1) + " · " + p.name}
                    onPress={() => turn(i)}
                    isDisabled={!!busy}
                  >
                    <div className="lp-mini" style={{ aspectRatio: p.width + "/" + p.height }}>
                      {Math.abs(current - i) < 6 ? <Photo page={p} alt="" /> : <Files size={24} />}
                    </div>
                    <div className="row">
                      <small>{i + 1}</small>
                      <span className="ellipsis" dir="auto">
                        {p.continuation ? t("lpKey") : p.name}
                      </span>
                    </div>
                  </Button>
                ))}
              </aside>
            )}
          </div>
          {printing &&
            createPortal(
              <div className={"lp-print lp-" + paper} ref={printArea}>
                {sheets.map((p, i) => (
                  <Photo key={i} page={p} alt={p.name} />
                ))}
              </div>,
              document.body,
            )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
