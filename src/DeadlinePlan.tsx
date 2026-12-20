import { useContext, useEffect, useMemo, useState } from "react"
import { Button, Label, Modal, NumberField, Spinner } from "@heroui/react"
import { ArrowRight, CalendarRange, Check, RefreshCw, X } from "lucide-react"
import { call, type Failure } from "./api"
import type { Schedule, PlanRow } from "./assignments"
import { failure, Language, useT } from "./i18n"
import { WritingDays, WritingDeadline } from "./TargetForm"
import { Icon, StatusIcon } from "./ui"
import { Windowed } from "./Windowed"

type Props = {
  id: string
  revision: number
  rows: PlanRow[]
  skipped: number
  initial: string
  date: (value: string) => string
  update?: (next: Schedule) => void
  reload?: () => Promise<void>
  done: (count: number, first: string) => void
  close: () => void
}
type Proposal = { deadlines: Record<string, string> }
type Reply = { request: object; proposal?: Proposal; error?: Failure }

export function DeadlinePlan({
  id,
  revision,
  rows,
  skipped,
  initial,
  date,
  update,
  reload,
  done,
  close,
}: Props) {
  const t = useT(),
    language = useContext(Language)
  const [start, setStart] = useState(initial)
  const [limit, setLimit] = useState(1)
  const [days, setDays] = useState(31)
  const [reply, setReply] = useState<Reply>()
  const [busy, lock] = useState(false)
  const [reloaded, notify] = useState(false)
  const [stale, block] = useState(false)
  const scenes = useMemo(() => rows.map(({ id, version }) => ({ id, version })), [rows])
  const request = useMemo(
    () => ({
      id,
      revision,
      edit: { scenes, plan: { start, days, limit } },
    }),
    [id, revision, scenes, start, days, limit],
  )
  const valid =
    start.length === 10 && start >= "1000-01-01" && Number.isInteger(limit) && limit >= 1 && limit <= 100
  // Never enable save for an earlier combination of days, versions or limit.
  const current = reply?.request === request ? reply : undefined
  const proposal = current?.proposal
  const error = current?.error
  useEffect(() => {
    if (!valid || stale) return
    let live = true
    const timer = window.setTimeout(() => {
      call<Proposal>("planDeadlines", request)
        .then((proposal) => {
          if (live) setReply({ request, proposal })
        })
        .catch((error) => {
          if (live) setReply({ request, error })
        })
    }, 120)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [request, valid, stale])
  const preview = useMemo(
    () =>
      proposal
        ? rows
            .map((row) => ({
              row,
              due: proposal.deadlines[row.id],
            }))
            .sort((a, b) => a.due.localeCompare(b.due) || a.row.index - b.row.index)
        : [],
    [proposal, rows],
  )
  const changed = preview.filter((p) => p.due !== p.row.deadline)
  const count = (n: number) => n.toLocaleString(language)
  const refresh = async () => {
    lock(true)
    try {
      if (reload) await reload()
      else update?.(await call<Schedule>("sceneAssignments", { id, revision }))
      notify(error?.code === "conflict")
    } catch (error) {
      const failure = error as Failure
      if (failure.code === "conflict") block(true)
      else setReply({ request, error: failure })
    } finally {
      lock(false)
    }
  }
  const save = async () => {
    if (!proposal || !changed.length || busy || stale) return
    lock(true)
    try {
      const next = await call<Schedule>("assignScenes", {
        id,
        revision,
        edit: { scenes, plan: { ...request.edit.plan, ...proposal } },
      })
      update?.(next)
      done(changed.length, changed[0].due)
    } catch (error) {
      setReply({ request, error: error as Failure })
    } finally {
      lock(false)
    }
  }
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      onOpenChange={(v) => {
        if (!v && !busy) close()
      }}
    >
      <Modal.Container placement="center" size="lg" className="ax-shell">
        <Modal.Dialog aria-label={t("adlPlan")} className="ax-dialog adl-plan">
          <Modal.Header className="ax-head">
            <CalendarRange size={18} />
            <Modal.Heading>{t("adlPlan")}</Modal.Heading>
            <span className="spacer" />
            <Icon label={t("close")} run={close} disabled={busy}>
              <X />
            </Icon>
          </Modal.Header>
          <div className="ax-edit" inert={busy}>
            <div className="ax-form">
              <WritingDeadline value={start} label={t("adlStart")} change={setStart} />
              <WritingDays days={days} set={setDays} />
              <NumberField fullWidth minValue={1} maxValue={100} step={1} value={limit} onChange={setLimit}>
                <Label>{t("adlLimit")}</Label>
                <NumberField.Group>
                  <NumberField.DecrementButton />
                  <NumberField.Input />
                  <NumberField.IncrementButton />
                </NumberField.Group>
              </NumberField>
              <p>{t("adlRules")}</p>
              <p>{t("adlShared")}</p>
              {!!skipped && (
                <small>
                  {t("adlSkipped")} · {count(skipped)}
                </small>
              )}
            </div>
            <div className="ax-preview adl-preview" aria-busy={valid && !current && !stale}>
              {stale || error ? (
                <div className="ax-warning" role="alert">
                  {stale
                    ? t("axStale")
                    : error?.code === "conflict"
                      ? t("axRetry")
                      : error?.code === "invalid"
                        ? t("adlRange")
                        : failure(t, error)}
                  {!stale && (
                    <Button size="sm" variant="secondary" onPress={() => void refresh()}>
                      <RefreshCw />
                      {t("saRefresh")}
                    </Button>
                  )}
                </div>
              ) : !valid ? (
                <p>{t("adlRange")}</p>
              ) : !proposal ? (
                <Spinner aria-label={t("loading")} />
              ) : (
                <>
                  {reloaded && (
                    <div className="ax-warning" role="alert">
                      {t("axRetry")}
                    </div>
                  )}
                  <div className="adl-range">
                    <h3>
                      {t("dvPreview")} · {count(preview.length)}
                    </h3>
                    <strong>
                      {date(preview[0].due)}
                      {preview[0].due !== preview.at(-1)!.due && " – " + date(preview.at(-1)!.due)}
                    </strong>
                    <small>
                      {t("storyDays")} · {count(new Set(preview.map((p) => p.due)).size)}
                    </small>
                  </div>
                  <Windowed items={preview} label={t("scenes")} size={40}>
                    {({ row, due }) => (
                      <div className="adl-proposal" key={row.id} data-scene={row.id}>
                        <StatusIcon status={row.status} />
                        <small>{row.index + 1}</small>
                        <div className="ax-pair">
                          <b dir="auto" className="ellipsis" title={row.title}>
                            {row.title}
                          </b>
                          <small dir="auto" className="ellipsis">
                            {row.writer || t("noteUnassigned")}
                          </small>
                        </div>
                        <div className="adl-change">
                          {due !== row.deadline && (
                            <>
                              <del>{date(row.deadline)}</del> <ArrowRight size={13} />
                            </>
                          )}
                          <time dateTime={due}>{date(due)}</time>
                        </div>
                      </div>
                    )}
                  </Windowed>
                </>
              )}
            </div>
          </div>
          <Modal.Footer className="ax-footer">
            <span aria-live="polite">
              {t("changes")} · {proposal ? count(changed.length) : "—"} / {count(rows.length)}
            </span>
            <span className="spacer" />
            <Button size="sm" variant="secondary" isDisabled={busy} onPress={close}>
              {t("cancel")}
            </Button>
            <Button size="sm" isDisabled={busy || !changed.length || stale} onPress={() => void save()}>
              <Check />
              {t("accessSave")}
            </Button>
          </Modal.Footer>
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
