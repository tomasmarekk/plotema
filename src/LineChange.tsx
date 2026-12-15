import { useState, useEffect, useMemo, useContext } from "react"
import { Button, Spinner } from "@heroui/react"
import { GitCompare, AlertCircle } from "lucide-react"
import { call } from "./api"
import { useT, Language, failure } from "./i18n"
import { Popup } from "./ui"
import { Wording } from "./MergeComparison"
import { Windowed } from "./Windowed"
import { type Project } from "./model"
import { inspectLine, affectedApprovals } from "./lineChanges"

export function LineChange({
  project,
  lineId,
  revision,
}: {
  project: Project
  lineId: string
  revision: number
}) {
  const t = useT()
  const [open, show] = useState(false)
  return (
    <>
      <Button size="sm" variant="tertiary" onPress={() => show(true)}>
        <GitCompare />
        {t("revInspect")}
      </Button>
      {open && (
        <Popup
          wide
          title={t("revInspect") + " · #" + (revision - 1) + " → #" + revision}
          close={() => show(false)}
        >
          <Details project={project} lineId={lineId} revision={revision} />
        </Popup>
      )}
    </>
  )
}
function Details({ project, lineId, revision }: { project: Project; lineId: string; revision: number }) {
  const t = useT(),
    language = useContext(Language)
  const [changes, set] = useState<ReturnType<typeof inspectLine>>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    let active = true
    const fetch = (n: number) =>
      n === project.revision ? project : call<Project>("get", { id: project.id, revision: n })
    Promise.all([fetch(revision - 1), fetch(revision)])
      .then(([a, b]) => {
        if (active) set(inspectLine(a, b, lineId, t))
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [project, revision, lineId, language])
  if (error) return <p role="alert">{failure(t, error)}</p>
  if (!changes) return <Spinner aria-label={t("loading")} />
  if (!changes.length) return <p>{t("revNoChanges")}</p>
  return (
    <div className="rev-delta">
      <Windowed items={changes} size={10} label={t("changes")}>
        {(c) => (
          <article key={c.key}>
            <strong>
              {t(c.label)} {c.locale ?? c.name}
            </strong>
            <div className="merge-versions">
              <div>
                <small>#{revision - 1}</small>
                <Wording emphasis={c.beforeMarks} text={c.before ?? ""} from={c.after} missing={false} />
              </div>
              <div>
                <small>#{revision}</small>
                <Wording
                  emphasis={c.afterMarks}
                  text={c.after ?? ""}
                  from={c.before}
                  missing={c.after === undefined}
                />
              </div>
            </div>
          </article>
        )}
      </Windowed>
    </div>
  )
}

export function RestoreImpact({
  project,
  lineId,
  replacement,
  locale,
}: {
  project: Project
  lineId: string
  replacement: string
  locale: string
}) {
  const t = useT()
  const changes = useMemo(
    () => affectedApprovals(project, lineId, replacement, locale),
    [project, lineId, replacement, locale],
  )
  if (!changes.length) return null
  return (
    <div className="rev-approvals">
      <strong className="row">
        <AlertCircle size={15} />
        {t("mergeReviewFlags")}
      </strong>
      {changes.map((c) => (
        <p key={c.id}>
          {[
            c.speaker || t(c.kind),
            c.status && t("final") + " → " + t("review"),
            c.pickup && t("recorded") + " → " + t("pickup"),
            c.locales.length > 0 && c.locales.join(", ") + " → " + t("review"),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ))}
    </div>
  )
}
