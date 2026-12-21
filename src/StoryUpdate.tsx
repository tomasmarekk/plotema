import { useContext, useEffect, useMemo, useRef, useState } from "react"
import { Spinner } from "@heroui/react"
import { ArrowRight } from "lucide-react"
import { call, download } from "./api"
import { CopyText } from "./BuildReport"
import type { BuildOptions } from "./deliveryModel"
import { operations, type Revision } from "./historyModel"
import { failure, Language, useT } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import type { Project } from "./model"
import { useDates } from "./RevisionParts"
import { Popup } from "./ui"

type Props = {
  project: Project
  options: BuildOptions
  sha256: string
  failed?: (error: unknown) => void
  close: () => void
}
type Report =
  | { status: "baseBlocked" }
  | {
      status: "ready" | "full"
      fromRevision: number
      revision: number
      baseSha256: string
      sha256: string
      targetBytes: number
      updateBytes?: number
      content?: string
    }

export function StoryUpdate({ project, options, sha256, close, failed }: Props) {
  const t = useT()
  const language = useContext(Language)
  const { full } = useDates()
  const { id, revision } = project
  const [history, setHistory] = useState<Revision[]>()
  const [selected, select] = useState("")
  const [preview, setPreview] = useState<Report>()
  const [error, fail] = useState<unknown>()
  const [saving, setSaving] = useState(false)
  const active = useRef(false)

  useEffect(() => {
    active.current = true
    let current = true
    call<Revision[]>("history", { id }).then(
      (rows) => {
        if (current) setHistory(rows.filter((row) => row.revision < revision))
      },
      (e) => current && fail(e),
    )
    return () => {
      active.current = false
      current = false
    }
  }, [id, revision])

  const rows = useMemo(
    () =>
      history?.map((row) => ({
        id: String(row.revision),
        label: "#" + row.revision + " · " + (row.checkpoint?.name ?? full(row.updatedAt)),
        detail: row.checkpoint ? full(row.updatedAt) : t(operations[row.operation]),
      })),
    [history, full, t],
  )
  const fromRevision = Number(selected || rows?.[0]?.id)
  const request = useMemo(
    () => ({ id, revision, fromRevision, options, sha256 }),
    [id, revision, fromRevision, options, sha256],
  )
  useEffect(() => {
    if (!fromRevision) return
    let current = true
    fail(undefined)
    const timer = setTimeout(() => {
      call<Report>("runtimeUpdate", { ...request, emit: false }).then(
        (data) => current && setPreview(data),
        (e) => {
          if (current) {
            failed?.(e)
            fail(e)
          }
        },
      )
    }, 120)
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [fromRevision, request])

  async function save() {
    if (preview?.status !== "ready") return
    setSaving(true)
    try {
      const result = await call<Report>("runtimeUpdate", {
        ...request,
        emit: true,
      })
      if (!active.current) return
      if (
        result.status !== "ready" ||
        result.baseSha256 !== preview.baseSha256 ||
        result.sha256 !== sha256 ||
        result.fromRevision !== fromRevision ||
        !result.content
      )
        throw { code: "staleEdit" }
      await download(project.title + "-r" + fromRevision + "-r" + revision, "plotemaupdate", result.content)
      close()
    } catch (e) {
      failed?.(e)
      throw e
    } finally {
      setSaving(false)
    }
  }

  const ready = preview?.status === "ready"
  return (
    <Popup
      title={t("rtUpdate")}
      close={close}
      submit={rows?.length ? save : undefined}
      disabled={!ready || saving}
      button={t("rtGetUpdate")}
    >
      {rows?.length === 0 ? (
        <p>{t("rtFirstUpdate")}</p>
      ) : (
        <>
          {!!rows?.length && (
            <div className="dl-update" inert={saving}>
              <p>{t("rtUpdateHint")}</p>
              <Lookup
                label={t("bcFrom")}
                rows={rows}
                selected={String(fromRevision)}
                choose={(id) => {
                  if (!saving && Number(id) !== fromRevision) {
                    setPreview(undefined)
                    select(id)
                  }
                }}
              />
            </div>
          )}
          <div className="dl-update" aria-live="polite">
            {error ? (
              <p role="alert">{failure(t, error)}</p>
            ) : !preview ? (
              <Spinner aria-label={t("loading")} size="sm" />
            ) : preview.status === "baseBlocked" ? (
              <p>{t("rtUpdateBlocked")}</p>
            ) : (
              <>
                <div className="dl-update-head">
                  <strong>
                    #{fromRevision} <ArrowRight size={14} /> #{revision}
                  </strong>
                  {ready && preview.updateBytes && (
                    <span>
                      {t("rtSavedBytes")}{" "}
                      {(
                        Math.floor(
                          (1000 * (preview.targetBytes - preview.updateBytes)) / preview.targetBytes,
                        ) / 1000
                      ).toLocaleString(language, {
                        style: "percent",
                        maximumFractionDigits: 1,
                      })}
                    </span>
                  )}
                </div>
                <dl className="dl-update-sizes">
                  <div>
                    <dt>{t("rtFullSize")}</dt>
                    <dd>{preview.targetBytes.toLocaleString(language)} B</dd>
                  </div>
                  {preview.updateBytes && (
                    <div>
                      <dt>.plotemaupdate</dt>
                      <dd>{preview.updateBytes.toLocaleString(language)} B</dd>
                    </div>
                  )}
                </dl>
                {!ready ? (
                  <p>{t("rtPreferFull")}</p>
                ) : (
                  <div className="dl-update-checks">
                    {[
                      [fromRevision, preview.baseSha256],
                      [revision, preview.sha256],
                    ].map(([rev, digest]) => (
                      <div className="dl-row" key={rev}>
                        <span>#{rev}</span>
                        <code title={String(digest)}>{digest}</code>
                        <CopyText text={String(digest)} label={t("rtCopyHash") + " #" + rev} />
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </Popup>
  )
}
