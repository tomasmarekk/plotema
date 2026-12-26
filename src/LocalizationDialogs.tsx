import { useEffect, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { Trash2 } from "lucide-react"
import { call } from "./api"
import { failure, useT, type Translate } from "./i18n"
import { sceneLabel, type Project, type Status } from "./model"
import type { Revision } from "./historyModel"
import { Picker, Popup, SelectionMark } from "./ui"
import { TranslationLimitFields, useTranslationLimits } from "./TranslationLimits"
import { TranslationVoice } from "./TranslationVoice"
import { Lookup } from "./KnowledgeEditor"
import { Windowed } from "./Windowed"
import {
  type Segment,
  type Edit,
  type Limits,
  type LanguageIssue,
  type Findings,
  unitKey,
  translationProblem,
  translationVoice,
  formatIssue,
  placeholderProblem,
} from "./localization"
import type { memoryIndex } from "./translationMemory"
import { castCell } from "./castModel"

export function contextTitle(s: Segment, t: Translate) {
  if (s.row) {
    const row = s.row
    const role = row.speaker?.name || t("label" in row.entry ? "choiceLabel" : row.entry.kind)
    return sceneLabel(row.scene, row.sceneIndex) + " · " + row.scene.title + " / " + role
  }
  return s.stage ? s.objective!.title + " / " + s.stage.title : t("objOne") + " · " + s.objective?.title
}
export function problem(i: LanguageIssue, report: Findings, t: Translate) {
  const term = i.termId && report.byTerm.get(i.termId)
  switch (i.code) {
    case "missingPlaceholder":
    case "extraPlaceholder":
    case "placeholderOrder":
      return placeholderProblem(i, t)
    case "term":
      return t("locRequired") + " · " + (term ? term.source + " → " + term.target : "")
    case "length":
    case "speed":
      return t(i.code === "length" ? "locLong" : "locFast") + " · " + i.actual + " / " + i.limit
    case "inconsistent":
      return t("locInconsistent")
  }
}
export function issuesCsv(rows: Segment[], index: Findings, t: Translate) {
  const header = ["kind", "id", "locale", "context", "source", "target", "code", "issue"]
  const lines = [header.map(castCell).join(",")]
  for (const s of rows) {
    const values = [s.kind, s.id, s.locale, contextTitle(s, t), s.source, s.text]
    const issues = index.issues.get(s.key) ?? []
    if (s.status === "missing") lines.push([...values, "missing", t("locMissing")].map(castCell).join(","))
    for (const issue of issues)
      lines.push([...values, issue.code, problem(issue, index, t)].map(castCell).join(","))
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n"
}

export function Preferences({
  project,
  current,
  limits,
  apply,
  close,
}: {
  project: Project
  current?: Project
  limits: Limits
  apply: (l: Limits, earlier?: Project) => void
  close: () => void
}) {
  const t = useT()
  const [revisions, show] = useState<Revision[]>()
  const [error, fail] = useState<unknown>()
  const [id, pick] = useState(String(current?.revision ?? 0))
  const draft = useTranslationLimits(limits)
  useEffect(() => {
    let alive = true
    call<Revision[]>("history", { id: project.id })
      .then((result) => {
        if (alive) show(result)
      })
      .catch((e) => {
        if (alive) fail(e)
      })
    return () => {
      alive = false
    }
  }, [project.id])
  const rows = [
    { id: "0", label: t("locLive") },
    ...(revisions ?? [])
      .filter((r) => r.revision <= project.revision)
      .map((r) => ({
        id: String(r.revision),
        label: "#" + r.revision + " · " + (r.checkpoint?.name || r.title),
        detail: new Date(r.updatedAt).toLocaleString(),
      })),
  ]
  return (
    <Popup
      wide
      close={close}
      title={t("locQuality")}
      button={t("locApplyLimits")}
      disabled={draft.invalid}
      submit={async () => {
        const snapshot =
          id === "0"
            ? undefined
            : current?.revision === Number(id)
              ? current
              : await call<Project>("get", { id: project.id, revision: Number(id) })
        apply(draft.values, snapshot)
      }}
    >
      <TranslationLimitFields draft={draft} />
      <strong>{t("locMemory")}</strong>
      {!revisions && !error ? (
        <Spinner size="sm" />
      ) : (
        <Lookup label={t("locPreviousVersion")} rows={rows} selected={id} choose={pick} />
      )}
      <small>{t("locCompareHint")}</small>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {!draft.empty && (
        <Button size="sm" variant="tertiary" onPress={draft.clear}>
          <Trash2 />
          {t("clear")}
        </Button>
      )}
    </Popup>
  )
}
export type BatchMode = "reuse" | "status"
type BatchProps = {
  mode: BatchMode
  items: Segment[]
  memory: ReturnType<typeof memoryIndex>
  report: Findings
  selected: boolean
  canApprove: boolean
  apply: (edits: Edit[]) => Promise<void>
  close: () => void
}
export function Batch({ mode, items, memory, report, selected, canApprove, apply, close }: BatchProps) {
  const t = useT()
  const [status, set] = useState<Status>("review")
  const [exclude, skip] = useState(new Set<string>())
  const reuse = mode === "reuse"
  const { proposed, pickups } = useMemo(() => {
    const rows: Edit[] = []
    for (const s of items) {
      if (reuse) {
        const text = memory.suggestion(s)
        if (text && !translationProblem(s, text)) rows.push({ segment: s, text })
      } else if (
        s.status !== "missing" &&
        s.status !== status &&
        !(status === "final" && report.issues.get(s.key)?.some(formatIssue))
      ) {
        rows.push({ segment: s, text: s.text, status })
      }
    }
    const pickups = new Map<string, ReturnType<typeof translationVoice>>()
    for (const { segment, text, status = "draft" } of rows) {
      const voice = segment.row && translationVoice(segment.row, { text, status })
      if (voice?.preview) pickups.set(segment.key, voice)
    }
    return { proposed: rows, pickups }
  }, [items, reuse, memory, status, report])
  const keep = proposed.filter((e) => !exclude.has(e.segment.key))
  const pickupCount = keep.reduce((n, e) => n + Number(pickups.has(e.segment.key)), 0)
  const blocked = !reuse && status === "final" && !canApprove
  return (
    <Popup
      wide
      close={close}
      title={t(reuse ? "locReuse" : "locChange")}
      button={t("locApply") + " · " + keep.length}
      disabled={blocked || !keep.length}
      submit={() => apply(keep)}
    >
      <p>{t(selected ? "locPickedHelp" : "locAutoHelp")}</p>
      {!reuse && (
        <Picker
          label={t("status")}
          value={status}
          options={{ draft: t("draft"), review: t("review"), final: t("final") }}
          change={(id) => {
            set(id as Status)
            skip(new Set())
          }}
        />
      )}
      <small>{t(reuse ? "locMemoryHelp" : "locBatchHelp")}</small>
      <div className="lz-row" role="status">
        <strong>
          {t("locPreview")} · {keep.length} / {items.length}
        </strong>
        <small>
          {t("locSkip")} · {items.length - keep.length}
        </small>
        {pickupCount > 0 && <strong className="lz-pickups lz-warn">{t("findPickups")} · {pickupCount}</strong>}
      </div>
      {blocked && <p role="alert">{t("locWarning")}</p>}
      {!proposed.length && <p className="lz-hint">{t(reuse ? "locNoMatch" : "locNoSelection")}</p>}
      <Windowed items={proposed} size={10} label={t("locPreview")}>
        {(e) => (
          <div key={e.segment.key} className="lz-compare">
            <SelectionMark
              label={
                contextTitle(e.segment, t) + " · " + e.segment.source +
                (pickups.has(e.segment.key) ? " · " + t("locDubPreview") : "")
              }
              checked={!exclude.has(e.segment.key)}
              set={(v) => {
                const left = new Set(exclude)
                if (v) left.delete(e.segment.key)
                else left.add(e.segment.key)
                skip(left)
              }}
            />
            <div>
              <small>{contextTitle(e.segment, t)}</small>
              <p dir="auto">{e.segment.source}</p>
              <p dir="auto">
                <b>{e.text}</b>
              </p>
              {!exclude.has(e.segment.key) && <TranslationVoice state={pickups.get(e.segment.key)} />}
              {(report.issues.get(unitKey(e.segment)) ?? []).slice(0, 4).map((issue, i) => (
                <small key={i} className="lz-warn">
                  {problem(issue, report, t)}
                </small>
              ))}
            </div>
          </div>
        )}
      </Windowed>
    </Popup>
  )
}
