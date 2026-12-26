import { useContext, useEffect, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call } from "./api"
import { byline, operations, type Revision } from "./historyModel"
import { failure, Language, useT } from "./i18n"
import { Popup, SelectionMark } from "./ui"
import "./references.css"

type Page = { entries: Revision[]; nextBefore?: number | null }
export function SavedVersions({
  id,
  before,
  hint,
  close,
  pick,
}: {
  id: string
  before?: number
  hint?: string
  close: () => void
  pick: (r: Revision) => void
}) {
  const t = useT(),
    language = useContext(Language)
  const [filter, only] = useState(false)
  const [page, set] = useState<Page>()
  const [error, warn] = useState<unknown>()
  const [request, next] = useState<{ before?: number }>({})
  const [busy, wait] = useState(true)
  useEffect(() => {
    let active = true
    warn(undefined)
    wait(true)
    call<Page>("referenceVersions", {
      id,
      checkpointsOnly: filter,
      before: request.before ?? before,
    })
      .then((result) => {
        if (active)
          set((last) =>
            request.before && last ? { ...result, entries: [...last.entries, ...result.entries] } : result,
          )
      })
      .catch((e) => {
        if (active) warn(e)
      })
      .finally(() => {
        if (active) wait(false)
      })
    return () => {
      active = false
    }
  }, [id, filter, request, before])
  return (
    <Popup title={t("refVersions")} close={close}>
      <p>{hint ?? t("refVersionHint")}</p>
      <SelectionMark
        caption
        checked={filter}
        label={t("revCheckpoints")}
        set={(value) => {
          only(value)
          set(undefined)
          next({})
        }}
      />
      <div className="ref-versions">
        {page?.entries.map((v) => (
          <Button key={v.revision} variant="ghost" onPress={() => pick(v)}>
            <span className="ref-number">
              {t("revision")} {v.revision}
            </span>
            <span className="ref-version-description">
              <strong>{v.checkpoint?.name || t(operations[v.operation])}</strong>
              <span>
                {byline(v.author, t)} · {new Date(v.updatedAt).toLocaleString(language)}
              </span>
              {v.checkpoint?.note && <span>{v.checkpoint.note}</span>}
            </span>
          </Button>
        ))}
        {page && !page.entries.length && <p>{t("noResults")}</p>}
      </div>
      {busy ? (
        <Spinner aria-label={t("loading")} />
      ) : error ? (
        <>
          <p role="alert">{failure(t, error)}</p>
          <Button variant="secondary" onPress={() => next({ ...request })}>
            {t("retry")}
          </Button>
        </>
      ) : page?.nextBefore ? (
        <Button variant="secondary" onPress={() => next({ before: page.nextBefore ?? undefined })}>
          {t("refEarlier")}
        </Button>
      ) : null}
    </Popup>
  )
}
