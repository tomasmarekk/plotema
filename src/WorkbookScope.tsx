import { FileSpreadsheet } from "lucide-react"
import { useT } from "./i18n"
import { Picker } from "./ui"
import type { Project } from "./model"
import type { WorkbookBatch, workbookLines } from "./wordReviewModel"

export function WorkbookScope({
  batch,
  project,
  lines,
  mode,
  scope,
  speaker,
  choose,
}: {
  batch: WorkbookBatch
  project: Project
  lines: ReturnType<typeof workbookLines>
  mode: string
  scope: (s: string) => void
  speaker: string
  choose: (s: string) => void
}) {
  const t = useT()
  const choices: Record<string, string> = {}
  if (batch.ids) choices.batch = t(batch.selected ? "wlSelected" : "wlVisible")
  choices.all = t("dvBase")
  choices.current = t("wrThis")
  const speakers = Object.fromEntries([
    ["*", t("locScope")],
    ...project.characters.map((c) => [c.id, c.name]),
  ])
  const { visible, omitted } = lines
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
      <div className="xr-preview">
        <div className="wr-bar">
          <strong>
            {t("lines")} · {visible.length}
          </strong>
          <span className="spacer" />
          <span>
            {t("scenes")} · {new Set(visible.map((l) => l.sceneId)).size}
          </span>
          {!!omitted && (
            <span className="wr-warn">
              {t("siIgnore")} · {omitted}
            </span>
          )}
        </div>
        {visible.slice(0, 3).map((line) => (
          <div className="xr-row" key={line.id}>
            <span title={line.title + " · " + line.id}>{line.title || line.id}</span>
            <b title={line.name}>{line.name || "—"}</b>
            <span dir="auto" title={line.text}>
              {line.text || "—"}
            </span>
          </div>
        ))}
        {!visible.length && <p className="wr-muted">{t("noResults")}</p>}
        {visible.length > 20000 && (
          <p className="wr-warn" role="alert">
            {t("xrLimit")}
          </p>
        )}
      </div>
      <div className="wr-guide">
        <FileSpreadsheet />
        <p>{t("xrEdit")}</p>
      </div>
    </>
  )
}
