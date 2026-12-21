import { useEffect, useMemo, useState } from "react"
import { Spinner } from "@heroui/react"
import { FileSpreadsheet, RefreshCw } from "lucide-react"
import { failure, useT } from "./i18n"
import { Icon, Picker } from "./ui"
import type { Project } from "./model"
import { type WorkbookBatch, workbookLines } from "./wordReviewModel"

export type WorkbookPage = {
  lineIds: string[]
  sample: ReturnType<typeof workbookLines>["visible"]
  people: [string, string][]
  count: number
  scenes: number
  omitted: number
}
export type ScopeReader = (mode: string, speaker: string, signal: AbortSignal) => Promise<WorkbookPage>

// Keep the export disabled until the reply belongs to these exact filters.
// Returning a file does not depend on a working export scope.
export function useWorkbookPage(
  project: Project,
  batch: WorkbookBatch | undefined,
  mode: string,
  index: number,
  speaker: string,
  read: ScopeReader | undefined,
  incoming: boolean,
) {
  const local = useMemo<WorkbookPage | undefined>(() => {
    if (!batch || read) return
    const { visible, omitted } = workbookLines(project, batch, mode, index, speaker)
    return {
      lineIds: visible.map((r) => r.id),
      sample: visible.slice(0, 3),
      people: project.characters.map((c) => [c.id, c.name]),
      count: visible.length,
      scenes: new Set(visible.map((r) => r.sceneId)).size,
      omitted,
    }
  }, [project, batch, mode, index, speaker, read])
  const [attempt, retry] = useState(0)
  const key = useMemo(() => ({ mode, speaker, read, attempt }), [mode, speaker, read, attempt])
  const [result, receive] = useState<{ key: typeof key; page?: WorkbookPage; error?: unknown }>()
  useEffect(() => {
    if (!key.read || incoming) return
    const task = new AbortController()
    void key.read(key.mode, key.speaker, task.signal).then(
      (page) => {
        if (!task.signal.aborted) receive({ key, page })
      },
      (error) => {
        if (!task.signal.aborted) receive({ key, error })
      },
    )
    return () => task.abort()
  }, [key, incoming])
  return {
    page: local ?? (result?.key === key ? result.page : undefined),
    error: result?.key === key ? result.error : undefined,
    retry: () => retry((v) => v + 1),
    people: local?.people ?? result?.page?.people ?? [],
  }
}

export function WorkbookScope({
  batch,
  selection,
  hasScene,
  mode,
  scope,
  speaker,
  choose,
}: {
  batch: WorkbookBatch
  selection: ReturnType<typeof useWorkbookPage>
  hasScene: boolean
  mode: string
  scope: (s: string) => void
  speaker: string
  choose: (s: string) => void
}) {
  const t = useT()
  const choices: Record<string, string> = {}
  if (batch.ids || batch.selected != null) choices.batch = t(batch.selected ? "wlSelected" : "wlVisible")
  choices.all = t("dvBase")
  if (hasScene) choices.current = t("wrThis")
  const speakers = Object.fromEntries([["*", t("locScope")], ...selection.people])
  const { page: lines, error } = selection
  return (
    <>
      <p>{t("xrOut")}</p>
      <div className="wr-options">
        <Picker label={t("wlScope")} options={choices} value={mode} change={scope} />
        <Picker
          label={t("speakerLabel")}
          options={speakers}
          value={speaker || "*"}
          change={(key) => choose(key === "*" ? "" : key)}
        />
      </div>
      {error != null ? (
        <div role="alert" className="wr-error">
          {failure(t, error)}
          <Icon label={t("retry")} run={selection.retry}>
            <RefreshCw />
          </Icon>
        </div>
      ) : !lines ? (
        <Spinner aria-label={t("loading")} />
      ) : (
        <div className="xr-preview">
          <div className="wr-bar">
            <strong>
              {t("lines")} · {lines.count}
            </strong>
            <span className="spacer" />
            <span>
              {t("scenes")} · {lines.scenes}
            </span>
            {!!lines.omitted && (
              <span className="wr-warn">
                {t("siIgnore")} · {lines.omitted}
              </span>
            )}
          </div>
          {lines.sample.map((line) => (
            <div className="xr-row" key={line.id}>
              <span title={line.title + " · " + line.id}>{line.title || line.id}</span>
              <b title={line.name}>{line.name || "—"}</b>
              <span dir="auto" title={line.text}>
                {line.text || "—"}
              </span>
            </div>
          ))}
          {!lines.count && <p className="wr-muted">{t("noResults")}</p>}
          {lines.count > 20000 && (
            <p className="wr-warn" role="alert">
              {t("xrLimit")}
            </p>
          )}
        </div>
      )}
      <div className="wr-guide">
        <FileSpreadsheet />
        <p>{t("xrEdit")}</p>
      </div>
    </>
  )
}
