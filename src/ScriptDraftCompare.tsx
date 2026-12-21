import { useEffect, useRef, useState } from "react"
import { Spinner } from "@heroui/react"
import { revisionCommitter } from "./api"
import { draftSource } from "./draftSource"
import DraftCompare from "./DraftCompare"
import { failure, useT } from "./i18n"
import { Popup } from "./ui"

type Props = {
  id: string
  revision: number
  close: (refresh: boolean) => void
  published: (base: number, saved: number, count: number) => void
}

export default function ScriptDraftCompare({ id, revision, close, published }: Props) {
  const t = useT()
  const guard = useRef<((finish: () => void) => boolean) | null>(null)
  const [submit] = useState(revisionCommitter)
  const [source, setSource] = useState<Awaited<ReturnType<typeof draftSource>>>()
  const [progress, update] = useState("")
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const committed = useRef(false)
  const exit = () => close(!committed.current && source?.revision !== revision)
  useEffect(() => {
    function closing(event: Event) {
      if (guard.current?.(exit)) event.preventDefault()
    }
    window.addEventListener("plotema:before-close", closing)
    return () => window.removeEventListener("plotema:before-close", closing)
  })
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    draftSource(id, undefined, signal, (done, count) => {
      if (!signal.aborted) update(done + " / " + count)
    }).then(
      (current) => {
        if (signal.aborted) return
        if (current.paged) setSource(current)
        else fail({ code: "conflict" })
      },
      (e) => { if (!signal.aborted) fail(e) },
    )
    return () => controller.abort()
  }, [id, attempt])
  if (!source)
    return (
      <Popup
        title={t("cdTitle")}
        close={exit}
        button={t("retry")}
        submit={error ? () => { fail(undefined); update(""); retry(attempt + 1) } : undefined}
      >
        {error ? <p role="alert">{failure(t, error)}</p> : (
          <div className="row" role="status">
            <Spinner aria-hidden="true" />
            {progress ? t("scenes") + " " + progress : t("loading")}
          </div>
        )}
      </Popup>
    )
  return (
    <DraftCompare
      guard={guard}
      project={source}
      close={exit}
      reload={async () => {
        const current = await draftSource(id)
        if (!current.paged) throw { code: "conflict" }
        setSource(current)
        return current.revision
      }}
      apply={async (base, data) => {
        const saved = await submit<{ revision: number }>("draftApply", { id, revision: base, ...data })
        published(base, saved.revision, (data.picks?.length ?? 0) + (data.insertions?.length ?? 0))
        committed.current = true
      }}
    />
  )
}
