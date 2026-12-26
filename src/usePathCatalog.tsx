import { useEffect, useEffectEvent, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import type { Project } from "./model"
import { collectCards, type CardPage } from "./scriptCardsModel"
import { Popup } from "./ui"

// Only the planner can change revision in place. A comparison is pinned to
// the two test versions and the revision shown in the test list.
export function usePathCatalog(
  id: string,
  revision: number,
  mode: "planning" | "comparison",
  denied: () => void,
  close: () => void,
  refreshTests?: () => void,
) {
  const t = useT()
  const [project, show] = useState<Project>()
  const [progress, report] = useState("")
  const [error, warn] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const reject = useEffectEvent(denied)
  const stale = (error as Failure)?.code === "conflict"
  useEffect(() => {
    const request = new AbortController()
    const { signal } = request
    async function read() {
      // Refresh only the revision and the menu catalog. Requirements are
      // stable IDs, so a reordered script keeps the same stops and exclusions.
      const version = attempt && mode === "planning"
        ? (await call<{ revision: number }>("scriptPage", { id }, signal)).revision
        : revision
      const { project } = await collectCards(
        id,
        version,
        (offset) => {
          signal.throwIfAborted()
          return call<CardPage>("scriptCards", { id, revision: version, offset, [mode]: true }, signal)
        },
        (n, total) => {
          if (!signal.aborted) report(n + " / " + total)
        },
      )
      if (!signal.aborted) show(project)
    }
    void read().catch((e) => {
      if (signal.aborted) return
      if ((e as Failure)?.code === "forbidden") reject()
      else warn(e)
    })
    return () => request.abort()
  }, [id, revision, mode, attempt])
  function latest() {
    show(undefined)
    report("")
    warn(undefined)
    retry((n) => n + 1)
  }
  const status = (
    <Popup title={t(mode === "planning" ? "plPath" : "relCompare")} close={close}>
      {error ? (
        <>
          <p role="alert">{stale ? t(mode === "planning" ? "pgChanged" : "qsStale") : failure(t, error)}</p>
          <Button size="sm" onPress={stale && refreshTests ? refreshTests : latest}>
            {t(stale && !refreshTests ? "latest" : "retry")}
          </Button>
        </>
      ) : (
        <div className="row" role="status">
          <Spinner size="sm" aria-label={t("loading")} />
          {progress}
        </div>
      )}
    </Popup>
  )
  return { project, status, latest, changed: stale || attempt > 0 }
}
