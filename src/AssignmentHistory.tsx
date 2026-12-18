import { useContext, useEffect, useEffectEvent, useState } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import { ArrowLeft, ArrowRight, Check, History, X } from "lucide-react"
import { call, type Failure } from "./api"
import type { Assignment, Fields, Task } from "./assignments"
import { failure, Language, useT } from "./i18n"
import { Icon, SelectionMark } from "./ui"

type Earlier = Assignment & { changedAt: number | null; revision: number | null }
type HistoryPage = { entries: Earlier[]; more: boolean }
const labels = {
  writer: "axWriter",
  deadline: "wgtDeadline",
  urgent: "rsPriority",
  brief: "axBrief",
} as const
type Props = {
  id: string
  revision: number
  row: Task
  patch: Partial<Fields>
  date: (s: string) => string
  take: (updates: Partial<Fields>) => void
  close: () => void
}

export function AssignmentHistory({ id, revision, row, patch, date, take, close }: Props) {
  const t = useT(),
    language = useContext(Language)
  const [cursors, page] = useState([row.version])
  const [index, select] = useState(0)
  const [fields, check] = useState<(keyof Fields)[]>([])
  const [data, set] = useState<HistoryPage>()
  const [error, fail] = useState<Failure>()
  const [attempt, retry] = useState(0)
  const { id: sceneId, version } = row
  const before = cursors.at(-1)
  const leave = useEffectEvent(close)
  useEffect(() => {
    // A tooltip from the underlying schedule can consume Escape before
    // it reaches the dialog. Only handle keys focused inside this layer.
    function escape(event: KeyboardEvent) {
      if (
        event.key !== "Escape" ||
        event.isComposing ||
        !(event.target instanceof Element) ||
        !event.target.closest('[role="dialog"]')?.classList.contains("ax-history")
      )
        return
      event.preventDefault()
      event.stopPropagation()
      leave()
    }
    window.addEventListener("keydown", escape, true)
    return () => window.removeEventListener("keydown", escape, true)
  }, [])

  useEffect(() => {
    let live = true
    call<HistoryPage>("assignmentHistory", { id, revision, sceneId, version, before })
      .then((value) => {
        if (live) set(value)
      })
      .catch((e) => {
        if (live) fail(e)
      })
    return () => {
      live = false
    }
  }, [id, revision, sceneId, version, before, attempt])
  const choose = (n: number) => {
    select(n)
    check([])
  }
  const go = (next: number[]) => {
    choose(0)
    set(undefined)
    fail(undefined)
    page(next)
  }
  const item = data?.entries[index]
  const draft = { ...row, ...patch }
  const format = (v: Fields, key: keyof Fields) => {
    switch (key) {
      case "deadline":
        return date(v.deadline)
      case "urgent":
        return t(v.urgent ? "notePriority" : "axNormal")
      case "writer":
        return v.writer || t("noteUnassigned")
      case "brief":
        return v.brief || "—"
    }
  }
  const stamp = (v: Earlier) =>
    v.changedAt === null
      ? ""
      : new Date(v.changedAt).toLocaleString(language, { dateStyle: "medium", timeStyle: "short" })
  return (
    <Modal.Backdrop
      isOpen
      onOpenChange={(v) => {
        if (!v) close()
      }}
    >
      <Modal.Container placement="center" size="lg" className="ax-shell">
        <Modal.Dialog aria-label={t("axHistory")} className="ax-dialog ax-history">
          <Modal.Header className="ax-head">
            <History size={17} />
            <Modal.Heading>{t("axHistory")}</Modal.Heading>
            <small className="ellipsis" dir="auto">
              {row.title}
            </small>
            <span className="spacer" />
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </Modal.Header>
          {item && data ? (
            <div className="ah-main">
              <aside>
                <div className="ah-pages">
                  <Icon
                    label={t("saNewer")}
                    run={() => go(cursors.slice(0, -1))}
                    disabled={cursors.length === 1}
                  >
                    <ArrowLeft />
                  </Icon>
                  <span>
                    v{data.entries[0].version} – v{data.entries.at(-1)!.version}
                  </span>
                  <Icon
                    label={t("saOlder")}
                    run={() => go([...cursors, data.entries.at(-1)!.version])}
                    disabled={!data.more}
                  >
                    <ArrowRight />
                  </Icon>
                </div>
                <div className="ah-list" key={before}>
                  {data.entries.map((v, n) => (
                    <Button
                      key={v.version}
                      className="ah-item"
                      size="sm"
                      variant="ghost"
                      aria-label={["v" + v.version, v.author, stamp(v)].filter(Boolean).join(" · ")}
                      aria-pressed={item === v}
                      onPress={() => {
                        if (n !== index) choose(n)
                      }}
                    >
                      <b>v{v.version}</b>
                      <span className="ax-pair">
                        <span className="ellipsis">{v.author}</span>
                        {v.changedAt !== null && <small>{stamp(v)}</small>}
                      </span>
                    </Button>
                  ))}
                </div>
              </aside>
              <div className="ah-compare" key={item.version}>
                <h3 dir="auto">{row.title}</h3>
                <small>
                  {t("axChanged")} · {item.author}
                  {item.changedAt !== null && " · " + stamp(item)}
                  {item.revision !== null && " · " + t("revision") + " " + item.revision}
                </small>
                <p>{t("axChooseFields")}</p>
                <div className="ah-head">
                  <b>{t("axDraft")}</b>
                  <b>v{item.version}</b>
                </div>
                {(Object.keys(labels) as (keyof Fields)[]).map((key) => {
                  const diff = item[key] !== draft[key]
                  const on = fields.includes(key)
                  const label = t(labels[key])
                  return (
                    <div key={key} className="ah-field" data-selected={on} data-same={!diff}>
                      {diff ? (
                        <SelectionMark
                          label={label}
                          checked={on}
                          caption
                          set={(yes) => check(yes ? [...fields, key] : fields.filter((f) => f !== key))}
                        />
                      ) : (
                        <b>{label}</b>
                      )}
                      <div className="ah-values">
                        <div dir="auto">{format(draft, key)}</div>
                        <div dir="auto">{format(item, key)}</div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          ) : (
            <Modal.Body className="ah-empty">
              {error ? (
                <p role="alert">{error.code === "conflict" ? t("axOldHistory") : failure(t, error)}</p>
              ) : data ? (
                <p>{t("axNoHistory")}</p>
              ) : (
                <Spinner aria-label={t("loading")} />
              )}
              {!!error && error.code !== "conflict" && (
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => {
                    fail(undefined)
                    retry(attempt + 1)
                  }}
                >
                  {t("retry")}
                </Button>
              )}
            </Modal.Body>
          )}
          <Modal.Footer className="ax-footer">
            <span className="spacer" />
            <Button autoFocus variant="secondary" size="sm" onPress={close}>
              {t("cancel")}
            </Button>
            {item && (
              <Button
                size="sm"
                isDisabled={!fields.length}
                onPress={() => take(Object.fromEntries(fields.map((key) => [key, item[key]])))}
              >
                <Check />
                {t("axUseFields")} · {fields.length}
              </Button>
            )}
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
