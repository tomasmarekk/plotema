import { useState, useEffect, useContext } from "react"
import { Button, Spinner } from "@heroui/react"
import { GitCompare } from "lucide-react"
import { call } from "./api"
import { useT, Language, failure } from "./i18n"
import { Popup } from "./ui"
import { Wording } from "./MergeComparison"
import { Windowed } from "./Windowed"
import { type Project } from "./model"
import type { LineSource } from "./historyModel"
import { inspectLine, type LineSnapshot } from "./lineChanges"

export function LineChange({
  project,
  lineId,
  revision,
}: {
  project: LineSource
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
function Details({ project, lineId, revision }: { project: LineSource; lineId: string; revision: number }) {
  const t = useT(),
    language = useContext(Language)
  const [changes, set] = useState<ReturnType<typeof inspectLine>>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    let active = true
    const fetch = (n: number): LineSnapshot | Promise<LineSnapshot> => {
      if (project.paged)
        return call<LineSnapshot>("scriptLineSnapshot", { id: project.id, revision: n, lineId })
      return n === project.revision ? project : call<Project>("get", { id: project.id, revision: n })
    }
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

export { RestoreImpact } from "./RestoreImpact"
