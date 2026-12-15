import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  Download,
  FileCheck2,
  FileCog,
  FileJson,
  RefreshCw,
  ShieldCheck,
  TriangleAlert,
  X,
} from "lucide-react"
import { call, download } from "./api"
import { failure, useT, type Key } from "./i18n"
import type { Project, ResponseEvent } from "./model"
import type { Built, DeliveryOptions, DeliveryReport, Index } from "./responseDeskModel"
import { Icon, Picker, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./response-delivery.css"

type Props = {
  project: Project
  event: ResponseEvent
  index: Index
  flush: () => Promise<Project>
  close: () => void
  inspect: (eventId: string, lineId: string) => void
}
type Request = { project: Project; options: DeliveryOptions }
type Result = { request: Request; report?: DeliveryReport; error?: unknown; saved?: boolean }
type Output = "bank" | "options"

async function build(request: Request, flush: Props["flush"], emit: boolean) {
  const { project, options } = request
  const saved = await flush()
  if (saved.id !== project.id || saved.revision !== project.revision) throw { code: "staleEdit" }
  return call<Built>("responseBuild", { id: saved.id, revision: saved.revision, options, emit })
}

function Checks({
  report,
  project,
  index,
  inspect,
  busy,
}: Pick<Props, "project" | "index" | "inspect"> & { report: DeliveryReport; busy: boolean }) {
  const t = useT()
  const keys = useMemo(() => new Map(project.responses?.map((e) => [e.id, e.key])), [project.responses])
  const { issues } = report
  const metrics: [Key, number][] = [
    ["rsEvents", report.events],
    ["rsVariants", report.variants],
    ["lines", report.lines],
    ["rtSubstituted", report.fallback],
  ]
  return (
    <>
      <div className="rsd-head" role="status">
        {report.blocked ? <CircleAlert className="rsd-error" /> : <FileCheck2 className="rsd-ok" />}
        <h3>{t(report.blocked ? "rtBlocked" : "rtReady")}</h3>
        {report.bytes > 0 && <span>{report.bytes.toLocaleString()} B</span>}
      </div>
      <dl className="rsd-totals">
        {metrics.map(([label, amount]) => (
          <div key={label}>
            <dt>{t(label)}</dt>
            <dd className={label === "rtSubstituted" && amount ? "rsd-warn" : ""}>
              {amount.toLocaleString()}
            </dd>
          </div>
        ))}
      </dl>
      {report.sha256 && (
        <div className="rsd-hash">
          <span>SHA-256</span>
          <code>{report.sha256}</code>
        </div>
      )}
      {!issues.length ? (
        <p className="rsd-clean">
          <Check />
          {t("rtClean")}
        </p>
      ) : (
        <section className="rsd-issues">
          <h3>
            {t("rsIssues")} · {report.issueCount.toLocaleString()}
          </h3>
          {report.blocked && <p>{t("rsAdjust")}</p>}
          {report.issueCount > issues.length && <p className="rsd-warn">{t("rtLimited")}</p>}
          <Windowed items={issues} size={6} label={t("rsIssues")}>
            {(issue, i) => {
              const { eventId, lineId, blocked, code } = issue
              const line = index.byId.get(lineId)
              const eventKey = keys.get(eventId) ?? eventId
              const text = line?.block.text || lineId
              const excerpt =
                text.length > 240 ? text.slice(0, 240).replace(/[\uD800-\uDBFF]$/, "") + "…" : text
              const summary = line
                ? [line.scene.title, line.name, excerpt].filter(Boolean).join(" · ")
                : lineId
              return (
                <Button
                  key={i}
                  variant="ghost"
                  className="rsd-issue"
                  isDisabled={busy}
                  onPress={() => inspect(eventId, lineId)}
                >
                  {blocked ? (
                    <CircleAlert className="rsd-error" aria-label={t("rtCheck")} />
                  ) : (
                    <TriangleAlert className="rsd-warn" aria-label={t("rtNote")} />
                  )}
                  <span>
                    <strong>{t(code)}</strong>
                    <code title={eventKey}>{eventKey}</code>
                    {summary && (
                      <small dir="auto" title={summary}>
                        {summary}
                      </small>
                    )}
                  </span>
                  <ArrowUpRight />
                </Button>
              )
            }}
          </Windowed>
        </section>
      )}
    </>
  )
}

export function ResponseDelivery({ project, event, index, flush, close, inspect }: Props) {
  const t = useT()
  const [scope, setScope] = useState("current")
  const [locale, setLocale] = useState("")
  const [requireFinal, setFinal] = useState(true)
  const [fallback, setFallback] = useState(false)
  const [attempt, retry] = useState(0)
  const [result, setResult] = useState<Result>()
  const [saving, setSaving] = useState<Output>()
  const pending = useRef(false)
  const active = useRef<Request | null>(null)
  const request = useMemo<Request>(
    () => ({
      project,
      options: {
        eventIds: scope === "all" ? (project.responses ?? []).map((e) => e.id) : [event.id],
        locale,
        requireFinal,
        allowFallback: !!locale && fallback,
      },
    }),
    [project, event.id, scope, locale, requireFinal, fallback, attempt],
  )
  const current = result?.request === request ? result : undefined
  const report = current?.report
  const ready = !!report?.sha256 && report.bytes > 0 && !report.blocked
  const busy = !!saving

  // An autosave can replace the project while a preview is in flight. A result
  // only belongs to the exact settings and project that requested it.
  useLayoutEffect(() => {
    active.current = request
    return () => {
      active.current = null
    }
  }, [request])
  useEffect(() => {
    const timer = window.setTimeout(async () => {
      try {
        const { report } = await build(request, flush, false)
        if (active.current === request) setResult({ request, report })
      } catch (error) {
        if (active.current === request) setResult({ request, error })
      }
    }, 140)
    return () => window.clearTimeout(timer)
  }, [request, flush])

  async function save(output: Output) {
    const emit = output === "bank"
    if (pending.current || !report || (emit && !ready)) return
    pending.current = true
    setSaving(output)
    try {
      const verified = await build(request, flush, emit)
      if (active.current !== request) return
      if (verified.report.blocked !== report.blocked || verified.report.sha256 !== report.sha256)
        throw { code: "staleEdit" }
      const data = emit ? verified.content : JSON.stringify(request.options, null, 2)
      if (!data) throw { code: "staleEdit" }
      const title = Array.from(project.title).slice(0, 50).join("")
      const base = title + (emit ? ".responses" : ".responses.options")
      const saved = await download(base, "json", data)
      if (active.current === request) setResult({ request, report, saved })
    } catch (error) {
      if (active.current === request) setResult({ request, error })
    } finally {
      pending.current = false
      setSaving(undefined)
    }
  }
  const error = current?.error as { code?: string; message?: string } | undefined
  const problem =
    error?.code === "invalid" && error.message?.includes("16 MiB") ? t("rsTooLarge") : failure(t, error)
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(open) => {
        if (!open && !pending.current) close()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside" className="rsd-shell">
        <Modal.Dialog aria-label={t("rsRelease")} className="rsd-dialog">
          <Modal.Header>
            <FileJson />
            <Modal.Heading>{t("rsRelease")}</Modal.Heading>
            <small>
              {t("revision")} #{project.revision}
            </small>
            <Icon label={t("close")} disabled={busy} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          <Modal.Body>
            <div className="rsd-columns">
              <div className="rsd-options" inert={busy}>
                <Picker
                  label={t("rsScope")}
                  value={scope}
                  change={setScope}
                  options={{ current: t("rsCurrent"), all: t("rsAll") }}
                />
                <code className="rsd-event" dir="auto">
                  {scope === "current" ? event.key : project.title}
                </code>
                <Picker
                  label={t("language")}
                  value={locale || "_source"}
                  options={{
                    _source: t("rtSource"),
                    ...Object.fromEntries(index.locales.map((tag) => [tag, tag])),
                  }}
                  change={(v) => {
                    setLocale(v === "_source" ? "" : v)
                    setFallback(false)
                  }}
                />
                <SelectionMark label={t("rsFinal")} caption checked={requireFinal} set={setFinal} />
                {locale && (
                  <SelectionMark label={t("rtFallback")} caption checked={fallback} set={setFallback} />
                )}
                <div className="rsd-disclosure">
                  <ShieldCheck />
                  <p>{t("rsPublishHelp")}</p>
                </div>
              </div>
              <section className="rsd-report" aria-label={t("rtSummary")} aria-busy={!current}>
                {report ? (
                  <Checks
                    key={attempt}
                    report={report}
                    project={project}
                    index={index}
                    inspect={inspect}
                    busy={busy}
                  />
                ) : current ? (
                  <div className="rsd-problem">
                    <p role="alert">{problem}</p>
                    <Button size="sm" variant="secondary" onPress={() => retry((n) => n + 1)}>
                      <RefreshCw />
                      {t("rtRecheck")}
                    </Button>
                  </div>
                ) : (
                  <Spinner aria-label={t("loading")} />
                )}
              </section>
            </div>
          </Modal.Body>
          <Modal.Footer>
            {current?.saved && !busy && (
              <span className="rsd-ok" role="status">
                <Check />
                {t("saved")}
              </span>
            )}
            <Button
              size="sm"
              variant="secondary"
              isDisabled={busy || !report}
              isPending={saving === "options"}
              onPress={() => void save("options")}
            >
              {saving === "options" ? <Spinner size="sm" /> : <FileCog />}
              {t("rsOptions")}
            </Button>
            <Button
              size="sm"
              isDisabled={busy || !ready}
              isPending={saving === "bank"}
              onPress={() => void save("bank")}
            >
              {saving === "bank" ? <Spinner size="sm" /> : <Download />}
              {t("rsFile")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
