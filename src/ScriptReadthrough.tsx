import { useEffect, useEffectEvent, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Popup } from "./ui"
import { Readthrough } from "./Readthrough"
import type { Project } from "./model"
import type { SavedRevision } from "./ScriptRewrite"
import { collectPresence, type CatalogPage } from "./scriptPresenceModel"

type Props = {
  id: string
  title: string
  trail?: readonly string[]
  revision: number
  denied: () => void
  saved: (receipt: SavedRevision, count: number) => void
  close: (reload: boolean) => void
  jump: (sceneId: string, blockId?: string) => void
}

// The cast catalog also carries the complete outline and scene labels.
// Never use this projection as the source for printing or export.
export default function ScriptReadthrough({ id, title, revision, trail, denied, saved, close, jump }: Props) {
  const t = useT()
  const [book, show] = useState<Project>()
  const [issue, fail] = useState<unknown>()
  const [count, progress] = useState(0)
  const [attempt, retry] = useState(0)
  const lost = useEffectEvent(denied)
  useEffect(() => {
    const task = new AbortController()
    const { signal } = task
    void collectPresence(
      id,
      revision,
      (offset) => {
        signal.throwIfAborted()
        return call<CatalogPage>("scriptPresenceCatalog", { id, revision, offset }, signal)
      },
      (n) => {
        if (!signal.aborted) progress(n)
      },
    )
      .then(({ scenes, outline }) => {
        if (!signal.aborted)
          show({ id, title, revision, paged: true, updatedAt: 0, characters: [], scenes, outline })
      })
      .catch((e) => {
        if (signal.aborted) return
        if ((e as Failure)?.code === "forbidden") lost()
        else fail(e)
      })
    return () => task.abort()
  }, [id, title, revision, attempt])
  const stale = (issue as Failure)?.code === "conflict"
  if (!book)
    return (
      <Popup title={t("read")} close={() => close(stale)}>
        {issue ? (
          <>
            <p role="alert">{stale ? t("pgChanged") : failure(t, issue)}</p>
            <Button
              size="sm"
              onPress={() => {
                if (stale) close(true)
                else {
                  fail(undefined)
                  progress(0)
                  retry(attempt + 1)
                }
              }}
            >
              {t(stale ? "latest" : "retry")}
            </Button>
          </>
        ) : (
          <div className="row">
            <Spinner size="sm" aria-label={t("loading")} /> {t("scenes")} · {count}
          </div>
        )}
      </Popup>
    )
  return (
    <Readthrough
      project={book}
      trail={trail}
      source={{ denied, saved, refresh: () => close(true) }}
      close={() => close(false)}
      jump={jump}
    />
  )
}
