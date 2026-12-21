import { useState, useRef, useMemo, useEffect, useLayoutEffect } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Download,
  FileText,
  Info,
  Maximize,
  Minus,
  Plus,
  SlidersHorizontal,
} from "lucide-react"
import { call, download } from "./api"
import { useT, useGridLabels, failure } from "./i18n"
import { Sheet } from "./Paper"
import type { Layout } from "./pageProof"
import { Icon, Picker, Popup, SelectionMark } from "./ui"
import { SideField } from "./SidesBuilder"
import { type SidesPlan, type SideSummary, validLabels } from "./sidesModel"
import type { Project } from "./model"

type Request = { id: string; revision: number; plan: SidesPlan }
type Props = {
  project: Pick<Project, "id" | "revision">
  plan: SidesPlan
  summary: SideSummary
  change: (patch: Partial<SidesPlan>) => void
  busy: boolean
  run: (operation: () => Promise<void>) => Promise<void>
}
export function SidesProof({ project, plan, summary, change, busy, run }: Props) {
  const t = useT(),
    grid = useGridLabels()
  const request = useMemo(
    () => ({ id: project.id, revision: project.revision, plan }),
    [project.id, project.revision, plan],
  )
  const [result, store] = useState<{ request: Request; layout?: Layout; error?: unknown }>()
  const ready = validLabels(plan)
  const [visible, show] = useState(() => innerWidth > 830 || !ready)
  const [plain, read] = useState<{ request: Request; text: string }>()
  const [position, turn] = useState(0)
  const [zoom, scale] = useState(0)
  const [size, resize] = useState({ w: 700, h: 840 })
  const viewport = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!ready) return
    let live = true
    const timeout = setTimeout(() => {
      call<Layout>("sidesPreview", request).then(
        (layout) => {
          if (live) {
            store({ request, layout })
            turn((p) => Math.max(0, Math.min(p, layout.pages.length - 1)))
          }
        },
        (error) => {
          if (live) store({ request, error })
        },
      )
    }, 200)
    return () => {
      live = false
      clearTimeout(timeout)
    }
  }, [request, ready])
  const layout = ready && result?.request === request ? result.layout : undefined
  const error = ready && result?.request === request ? result.error : undefined
  const page = layout?.pages[position]
  const ratio = layout
    ? zoom || Math.max(0.25, Math.min((size.w - 40) / layout.width, (size.h - 40) / layout.height))
    : 1
  useLayoutEffect(() => {
    const ob = new ResizeObserver(([entry]) =>
      resize({ w: entry.contentRect.width, h: entry.contentRect.height }),
    )
    ob.observe(viewport.current!)
    return () => ob.disconnect()
  }, [])
  useEffect(() => {
    if (viewport.current) viewport.current.scrollTop = 0
  }, [page])
  const filename = plan.title.trim() + " - " + plan.role.trim()
  function showText() {
    void run(async () => {
      read({ request, text: await call<string>("sidesText", request) })
    })
  }
  async function saveText() {
    if (plain?.request !== request) return
    // Re-check the revision and the exact text the performer will receive.
    const data = await call<string>("sidesText", request).catch((e) => {
      if (e?.code === "conflict") throw { code: "sdConflict" }
      throw e
    })
    if (data !== plain.text) throw { code: "sdConflict" }
    if (await download(filename, "txt", data)) read(undefined)
  }
  function savePdf() {
    if (!page || busy) return
    void run(async () => {
      const data = await call<string>("sidesPdf", request)
      await download(filename, "pdf", data)
    })
  }
  const index = page?.lines.find((l) => l.scene != null)?.scene
  const focus = summary.ranges[index ?? 0]
  return (
    <div className="sd-proof">
      {visible && (
        <aside className="sd-options sd-scroller">
          <div className="row">
            <h2>{t("recFields")}</h2>
            <span className="spacer" />
            <Icon label={t("close")} run={() => show(false)}>
              <ChevronLeft />
            </Icon>
          </div>
          <small>{t("sdDetails")}</small>
          <SideField
            label={t("recAlias")}
            value={plan.title}
            limit={64}
            required
            update={(title) => change({ title })}
          />
          <SideField
            label={t("recRole")}
            value={plan.role}
            limit={64}
            required
            update={(role) => change({ role })}
          />
          <SideField
            label={t("sdRecipient")}
            value={plan.recipient}
            limit={96}
            update={(recipient) => change({ recipient })}
          />
          <hr />
          <Picker
            label={t("spPaper")}
            options={{ letter: t("spLetter"), a4: "A4" }}
            value={plan.paper}
            change={(paper) => change({ paper: paper === "letter" ? "letter" : "a4" })}
          />
          <small>{t("sdHeadingHint")}</small>
          {(
            [
              ["highlight", "sdHighlight"],
              ["includeHeadings", "sdHeadings"],
              ["revealCast", "sdNames"],
            ] as const
          ).map(([field, label]) => (
            <SelectionMark
              key={field}
              label={t(label)}
              checked={plan[field]}
              set={(checked) => change({ [field]: checked })}
              caption
            />
          ))}
          <div className="sd-info">
            <Info size={15} />
            <span>{t("sdPrivacy")}</span>
          </div>
          <Button variant="secondary" size="sm" className="sd-collapse" onPress={() => show(false)}>
            {t("sdProof")}
          </Button>
        </aside>
      )}
      {plain?.request === request && (
        <Popup
          title={t("psPlain")}
          button={t("save") + " .txt"}
          wide
          close={() => read(undefined)}
          submit={saveText}
        >
          <div className="sd-info">
            <Info size={15} />
            <span>{t("sdPrivacy")}</span>
          </div>
          <pre className="sd-text" dir="auto">
            {plain.text}
          </pre>
        </Popup>
      )}
      <main className="sd-paper">
        <div className="sd-proof-head row">
          <Icon label={t("settings")} className={visible ? "chosen" : ""} run={() => show(!visible)}>
            <SlidersHorizontal />
          </Icon>
          <strong className="ellipsis">{t("sdProof")}</strong>
          {page && focus && (
            <small className="ellipsis">
              {t("sdExcerpt")} {(index ?? 0) + 1} · {t("scene")} {focus.source.number}
            </small>
          )}
          <span className="spacer" />
          <Button
            size="sm"
            variant="tertiary"
            aria-label={t("psPlain")}
            isDisabled={!ready || busy}
            onPress={showText}
          >
            <FileText />
            <span>{t("psPlain")}</span>
          </Button>
          <Button size="sm" isDisabled={!page || busy} onPress={savePdf}>
            <Download />
            {t("spSavePdf")}
          </Button>
        </div>
        <div
          className="proof-scroll"
          tabIndex={0}
          ref={viewport}
          onKeyDown={(e) => {
            if (!layout) return
            if (e.key === "ArrowLeft") turn(Math.max(0, position - 1))
            else if (e.key === "ArrowRight") turn(Math.min(layout.pages.length - 1, position + 1))
            else return
            e.preventDefault()
          }}
        >
          {error || !ready ? (
            <div className="sd-empty">
              <AlertCircle />
              <span role="alert">
                {!ready
                  ? t("sdDetails")
                  : failure(
                      t,
                      (error as { code: string })?.code === "conflict" ? { code: "sdConflict" } : error,
                    )}
              </span>
            </div>
          ) : page && layout ? (
            <div
              className="proof-frame"
              style={{ width: layout.width * ratio, height: layout.height * ratio }}
            >
              <Sheet page={page} layout={layout} />
            </div>
          ) : (
            <Spinner aria-label={t("loading")} />
          )}
        </div>
        <div className="row sd-proof-nav">
          <Icon label={grid("previous")} run={() => turn(position - 1)} disabled={!page || position <= 0}>
            <ChevronLeft />
          </Icon>
          <span>
            {t("spPage")} {page?.number ?? "–"} / {layout?.pages.length ?? "–"}
          </span>
          <Icon
            label={grid("next")}
            run={() => turn(position + 1)}
            disabled={!layout || position >= layout.pages.length - 1}
          >
            <ChevronRight />
          </Icon>
          <span className="sd-v" />
          <Icon label={t("zoomOut")} disabled={ratio <= 0.35} run={() => scale(Math.max(0.35, ratio - 0.2))}>
            <Minus />
          </Icon>
          <span>{Math.round(ratio * 75)}%</span>
          <Icon label={t("zoomIn")} disabled={ratio >= 3} run={() => scale(Math.min(3, ratio + 0.2))}>
            <Plus />
          </Icon>
          <Icon label={t("spFit")} run={() => scale(0)}>
            <Maximize />
          </Icon>
        </div>
      </main>
      <aside className="sd-page-list sd-scroller">
        <h2>{t("sdExcerpts")}</h2>
        {layout &&
          summary.ranges.map((r, i) => {
            const n = layout.pages.findIndex((p) => p.lines[0]?.scene === i)
            return (
              <Button
                key={i}
                size="sm"
                fullWidth
                variant={index === i ? "secondary" : "ghost"}
                aria-current={index === i || undefined}
                isDisabled={n < 0}
                onPress={() => turn(n)}
              >
                <span className="ordinal">{i + 1}</span>
                <span className="ellipsis">
                  {t("scene")} {r?.source.number}
                </span>
                <span className="spacer" />
                <small>
                  {t("spPage")} {n + 1}
                </small>
              </Button>
            )
          })}
      </aside>
    </div>
  )
}
