import { useState } from "react"
import { Button, TextArea } from "@heroui/react"
import { ArrowLeft, ArrowRight } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { fileBase64 } from "./media"
import { number, sceneLabel, type Project } from "./model"
import { fields, labels, propose, type Report, type SceneCell, type SceneRow } from "./sceneTableModel"
import { message, type Grid } from "./sheetModel"
import { Popup, SelectionMark } from "./ui"
import { useLargePaste } from "./useLargePaste"
import { Windowed } from "./Windowed"

export type PasteTarget =
  | {
      kind: "append"
      group: string
      name: string
    }
  | {
      kind: "existing"
      rows: SceneRow[]
      start: SceneCell
      text?: string
    }

const limit = 8 * 1024 * 1024

export default function SceneTablePaste({
  project,
  target,
  close,
  apply,
}: {
  project: Project
  target: PasteTarget
  close: () => void
  apply: (report: Report) => void
}) {
  const t = useT()
  const [initial] = useState(project)
  const append = target.kind === "append"
  const [text, write] = useState((!append && target.text) || "")
  const [header, skipFirst] = useState(false)
  const [skipEmpty, skipBlanks] = useState(true)
  const [report, preview] = useState<Report>()
  const [error, warn] = useState("")
  const [busy, wait] = useState(false)
  const input = useLargePaste(
    (value) => {
      write(value)
      warn("")
    },
    limit,
    () => warn(t("siLimit")),
  )
  const stale = initial.scenes !== project.scenes || initial.outline !== project.outline
  const columns = fields.slice(append ? 0 : fields.indexOf(target.start.field))
  const start = !append && target.rows.find((r) => r.scene.id === target.start.id)
  async function review() {
    if (busy || stale) return
    if (report) {
      apply(report)
      return
    }
    const source = new Blob([text])
    if (source.size > limit) {
      warn(t("siLimit"))
      return
    }
    wait(true)
    warn("")
    try {
      const grid = await call<Grid>("sheetRead", { format: "tab", data: await fileBase64(source) })
      const result = propose(project, { grid, header, skipEmpty, destination: target })
      if ("error" in result) {
        warn((result.n ? t("siRow") + " " + result.n + " · " : "") + t(result.error))
      } else preview(result)
    } catch (e) {
      warn(message(t, (e as Failure)?.message) || failure(t, e))
    } finally {
      wait(false)
    }
  }
  return (
    <Popup
      title={t(append ? "stAdd" : "stExisting")}
      wide
      close={close}
      submit={review}
      disabled={!text.trim() || busy || stale}
      button={report ? t("cnApply") + " · " + report.rows.length : t("cnPreview")}
      leading={
        report ? (
          <Button variant="ghost" size="sm" onPress={() => preview(undefined)}>
            <ArrowLeft />
            {t("back")}
          </Button>
        ) : undefined
      }
    >
      <div className="sct-paste">
        <strong>
          {append
            ? target.name
            : start &&
              sceneLabel(start.scene, start.index) +
                " · " +
                start.scene.title +
                " · " +
                t(labels[target.start.field])}
        </strong>
        {!report ? (
          <>
            <p>{t(append ? "stEnd" : "stHelp")}</p>
            <div className="sct-cols">
              {columns.map((field) => (
                <span key={field}>
                  {String.fromCharCode(65 + fields.indexOf(field))} · {t(labels[field])}
                </span>
              ))}
            </div>
            <TextArea
              ref={input}
              rows={7}
              autoFocus
              aria-label={t("gpSource")}
              placeholder={t("gpSource")}
              disabled={busy}
              dir="auto"
              value={text}
              onChange={(e) => {
                write(e.target.value)
                warn("")
              }}
            />
            <SelectionMark
              caption
              label={t("gpHeader")}
              checked={header}
              set={(v) => {
                skipFirst(v)
                warn("")
              }}
            />
            {!append && (
              <SelectionMark
                caption
                label={t("stSkip")}
                checked={skipEmpty}
                set={(v) => {
                  skipBlanks(v)
                  warn("")
                }}
              />
            )}
          </>
        ) : (
          <>
            <div className="sct-cols">
              <strong>
                {t("scenes")} · {report.rows.length}
              </strong>
              {!!report.skipped && (
                <span>
                  {t("qsSkip")} · {report.skipped}
                </span>
              )}
              {!!report.cleared && (
                <strong className="sct-warning">
                  {t("stClear")} · {report.cleared}
                </strong>
              )}
            </div>
            <Windowed label={t("changes")} items={report.rows} size={6}>
              {(row) => (
                <section className="sct-proposal" key={row.n}>
                  <strong>
                    <small>
                      {t("siRow")} {row.n}
                    </small>{" "}
                    <ArrowRight size={13} />{" "}
                    {append ? number(row.index) : sceneLabel(initial.scenes[row.index], row.index)} ·{" "}
                    <bdi>{row.title}</bdi>
                    {row.group && <small dir="auto">{row.group}</small>}
                  </strong>
                  {row.changes.map((edit) => (
                    <div key={edit.field} data-append={append}>
                      <small>{t(labels[edit.field])}</small>
                      {!append && (
                        <>
                          <bdi>{edit.before || "—"}</bdi>
                          <ArrowRight size={13} />
                        </>
                      )}
                      {edit.after ? (
                        <bdi>{edit.after}</bdi>
                      ) : (
                        <span className="sct-warning">{t("clear")}</span>
                      )}
                    </div>
                  ))}
                </section>
              )}
            </Windowed>
          </>
        )}
        {(error || stale) && <p role="alert">{stale ? t("staleEdit") : error}</p>}
      </div>
    </Popup>
  )
}
