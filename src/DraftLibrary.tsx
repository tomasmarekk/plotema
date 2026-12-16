import { useEffect, useRef, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import { ArrowRight, FileDiff, RefreshCw, Trash2 } from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { Field, Icon, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { fold } from "./navigation"
import { useDates } from "./RevisionParts"
import { reference, type Content, type Summary } from "./draftReview"

export function DraftLibrary({
  id,
  revision,
  resume,
  close,
}: {
  id: string
  revision: number
  resume: (summary: Summary, content: Content) => Promise<void>
  close: () => void
}) {
  const t = useT()
  const { full } = useDates()
  const [attempt, retry] = useState(0)
  const [list, show] = useState<Summary[]>()
  const [query, search] = useState("")
  const [removing, remove] = useState<Summary>()
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const lock = useRef(false)
  useEffect(() => {
    let active = true
    show(undefined)
    warn(undefined)
    call<Summary[]>("draftReviewList", { id }).then(
      (rows) => {
        if (active) show(rows)
      },
      (e) => {
        if (active) warn(e)
      },
    )
    return () => {
      active = false
    }
  }, [id, attempt])
  const items =
    list?.filter((row) => fold([row.name, row.author, row.notes].join(" ")).includes(fold(query.trim()))) ??
    []
  const open = async (row: Summary) => {
    if (lock.current) return
    lock.current = true
    wait(true)
    warn(undefined)
    try {
      const content = await call<Content>("draftReviewGet", { id, review: reference(row) })
      await resume(row, content)
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
      lock.current = false
    }
  }
  if (removing)
    return (
      <Popup
        title={t("dsDelete")}
        button={t("delete")}
        danger
        close={() => remove(undefined)}
        submit={async () => {
          await call("draftReviewDelete", { id, review: reference(removing) })
          remove(undefined)
          retry(attempt + 1)
        }}
      >
        <b className="cd-wrap">{removing.name}</b>
        <p>{t("dsDeleteInfo")}</p>
      </Popup>
    )
  return (
    <Popup title={t("dsLibrary")} wide close={busy ? undefined : close}>
      <div className="ds-tools">
        <Input
          type="search"
          fullWidth
          value={query}
          onChange={(e) => search(e.target.value)}
          aria-label={t("dsSearch")}
          placeholder={t("dsSearch")}
        />
        <Icon label={t("retry")} run={() => retry(attempt + 1)} disabled={busy}>
          <RefreshCw />
        </Icon>
      </div>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {((!list && !error) || busy) && <Spinner aria-label={t("loading")} size="sm" />}
      {list && !list.length && <p>{t("dsEmpty")}</p>}
      {!!list?.length && !items.length && <p>{t("noResults")}</p>}
      <div className="ds-reviews">
        <Windowed key={query} label={t("dsLibrary")} items={items} size={5}>
          {(row) => (
            <article className="ds-review" key={row.key}>
              <div className="ds-title">
                <FileDiff size={15} />
                <strong className="ellipsis" title={row.name} dir="auto">
                  {row.name}
                </strong>
                <small>v{row.version}</small>
              </div>
              <small className="cd-wrap">
                {row.author} · {full(row.updatedAt)}
              </small>
              {row.notes && (
                <p className="cd-wrap" dir="auto">
                  {row.notes}
                </p>
              )}
              <div className="ds-bottom">
                <small>
                  #{row.fromRevision}
                  {row.fromRevision !== row.revision && " → #" + row.revision} · {t("takeSelected")}{" "}
                  {row.selected}
                </small>
                <Icon label={t("delete") + " · " + row.name} run={() => remove(row)} disabled={busy}>
                  <Trash2 />
                </Icon>
                <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => void open(row)}>
                  {t("open")}
                  <ArrowRight size={14} />
                </Button>
              </div>
              {row.revision !== revision && (
                <small className="ds-changed">
                  {t("dsRecheck")} #{revision}
                </small>
              )}
            </article>
          )}
        </Windowed>
      </div>
    </Popup>
  )
}

export function SaveReview({
  current,
  title,
  content,
  done,
  close,
  conflict,
  busy,
}: {
  current?: Summary
  title: string
  content: Content
  done: (saved: Summary) => void
  close: () => void
  conflict: boolean
  busy: (v: boolean) => void
}) {
  const t = useT()
  const [name, rename] = useState(current?.name ?? Array.from(title).slice(0, 120).join(""))
  const [notes, write] = useState(current?.notes ?? "")
  const [copy, duplicate] = useState(conflict)
  const [changed, block] = useState(conflict)
  const [pending, wait] = useState(false)
  const lock = useRef(false)
  const invalid = Array.from(name).length > 120 || new TextEncoder().encode(notes).length > 8192
  return (
    <Popup
      title={t("dsSave")}
      close={close}
      disabled={pending || !name.trim() || invalid}
      button={copy ? t("copy") : t("save")}
      submit={async () => {
        if (lock.current) return
        lock.current = true
        busy(true)
        wait(true)
        try {
          const saved = await call<Summary>("draftReviewSave", {
            id: content.comparison.id,
            name,
            notes,
            review: current && !copy ? reference(current) : undefined,
            content,
          })
          done(saved)
        } catch (e) {
          if ((e as Failure)?.code === "draftReviewConflict") {
            duplicate(true)
            block(true)
          }
          throw e
        } finally {
          lock.current = false
          busy(false)
          wait(false)
        }
      }}
    >
      <Field label={t("name")} value={name} change={rename} focus required />
      <Field label={t("notes")} multi value={notes} change={write} />
      {invalid && <small role="alert">{t("dsLimit")}</small>}
      {current && !changed && !pending && (
        <SelectionMark label={t("copy")} caption checked={copy} set={duplicate} />
      )}
      <small>{t("dsPrivacy")}</small>
    </Popup>
  )
}
