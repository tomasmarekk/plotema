import { useState, useMemo, useEffect } from "react"
import { Button, Spinner } from "@heroui/react"
import { Globe2 } from "lucide-react"
import { call, download } from "./api"
import { useGridLabels, useT, failure, languages } from "./i18n"
import { type Project } from "./model"
import type { DialogueRow, LineColumn } from "./grid"
import { freshView, type ViewState, type ViewSettings, type Catalog } from "./dialogueView"
import { Popup, SelectionMark } from "./ui"
import { TableViews } from "./TableViews"

type Props = {
  id: string
  state: ViewState
  valid: boolean
  close: () => void
  apply: (view: ViewState) => void
  saveAs: boolean
}

export function DialogueViews(props: Props) {
  return (
    <TableViews
      {...props}
      library="view"
      presets={[{ label: "dvBase", settings: freshView() }]}
      summary={(settings) => <ViewSummary settings={settings} />}
    />
  )
}

function ViewSummary({ settings: s }: { settings: ViewSettings }) {
  const t = useT(),
    l = useGridLabels()
  const filters =
    s.groups.reduce((n, g) => n + g.rules.length, 0) +
    [s.query, s.speaker, s.voice, s.status, s.since].filter(Boolean).length
  return (
    <span className="dv-summary">
      {s.locale && (
        <>
          <Globe2 />
          {languages[s.locale] ?? s.locale} ·{" "}
        </>
      )}
      {l("columns")} {s.columns.length} · {t("filter")} {filters}
      {s.since ? " · #" + s.since : ""}
    </span>
  )
}

type ReportProps = {
  project: Project
  rows: DialogueRow[]
  settings: ViewSettings
  defs: Catalog
  close: () => void
}
export function LineReport({ project, rows, settings, defs, close }: ReportProps) {
  const t = useT()
  const load = (columns: LineColumn[], preview: boolean, signal?: AbortSignal) =>
    call<string>(
      "lineReport",
      {
        project,
        columns,
        locale: settings.locale || undefined,
        lineIds: (preview ? rows.slice(0, 4) : rows).map((r) => r.id),
      },
      signal,
    )
  return (
    <ReportColumns
      count={rows.length}
      settings={settings}
      defs={defs}
      close={close}
      preview={(columns, signal) => load(columns, true, signal)}
      submit={async (columns) => {
        const csv = await load(columns, false)
        if (
          await download(
            [project.title, t("dvReport"), settings.locale].filter(Boolean).join(" - "),
            "csv",
            csv,
          )
        )
          close()
      }}
    />
  )
}

export function ReportColumns({
  count,
  settings,
  defs,
  close,
  preview: load,
  submit,
}: {
  count: number
  settings: ViewSettings
  defs: Catalog
  close: () => void
  preview: (columns: LineColumn[], signal: AbortSignal) => Promise<string>
  submit: (columns: LineColumn[]) => Promise<void>
}) {
  const t = useT()
  const [chosen, pick] = useState(() => new Set(settings.columns.map((c) => c.id)))
  const columns = useMemo(
    () => settings.columns.filter((c) => chosen.has(c.id)).map((c) => c.id),
    [chosen, settings.columns],
  )
  const duplicate =
    new Set(columns.map((id) => (defs.get(id)?.field?.name ?? id).trim().toLowerCase())).size !==
    columns.length
  const [preview, set] = useState<{ data?: string; error?: unknown; columns: typeof columns }>()
  useEffect(() => {
    if (duplicate || !columns.length) return
    const task = new AbortController()
    const timer = setTimeout(() => {
      load(columns, task.signal)
        .then((data) => {
          if (!task.signal.aborted) set({ data, columns })
        })
        .catch((e) => {
          if (!task.signal.aborted) set({ error: e, columns })
        })
    }, 150)
    return () => {
      task.abort()
      clearTimeout(timer)
    }
  }, [load, columns, duplicate])
  const current = preview?.columns === columns ? preview : undefined
  return (
    <Popup
      wide
      title={t("dvReport") + " · " + count + " " + t("lines")}
      close={close}
      submit={() => submit(columns)}
      button={t("export")}
      disabled={!current?.data || duplicate || !columns.length}
    >
      <div className="dv-editor dv-report">
        <p>
          {t("dvReportHint")} {t("dvOnly")}
        </p>
        <div className="dv-line">
          <Button
            size="sm"
            variant="tertiary"
            onPress={() => pick(new Set(settings.columns.map((c) => c.id)))}
          >
            {t("all")}
          </Button>
          <Button size="sm" variant="ghost" onPress={() => pick(new Set())}>
            {t("clear")}
          </Button>
        </div>
        <div className="dv-checks">
          {settings.columns.map(({ id }) => {
            const name = defs.get(id)!.name
            return (
              <div key={id} className="dv-check">
                <SelectionMark
                  caption
                  label={name}
                  checked={chosen.has(id)}
                  set={(v) => {
                    const next = new Set(chosen)
                    if (v) next.add(id)
                    else next.delete(id)
                    pick(next)
                  }}
                />
              </div>
            )
          })}
        </div>
        <strong>
          {t("dvPreview")} · {Math.min(4, count)} / {count}
        </strong>
        <div className="dv-preview">
          {duplicate ? (
            <p role="alert">{t("dvHeader")}</p>
          ) : !columns.length ? (
            <p>{t("dvChooseColumn")}</p>
          ) : current?.data ? (
            <pre tabIndex={0} dir="auto">
              {current.data}
            </pre>
          ) : current?.error ? (
            <p role="alert">{failure(t, current.error)}</p>
          ) : (
            <Spinner aria-label={t("loading")} />
          )}
        </div>
      </div>
    </Popup>
  )
}
