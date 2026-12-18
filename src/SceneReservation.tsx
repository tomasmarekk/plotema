import { Button, Modal, Spinner } from "@heroui/react"
import { Clock3, History, LockKeyhole, LockKeyholeOpen, RefreshCw, X } from "lucide-react"
import { useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import { call, type Failure } from "./api"
import { failure, Language, useT } from "./i18n"
import { Icon } from "./ui"
import "./scene-reservation.css"

const reasons = {
  extended: "holdExtended",
  released: "holdReleased",
  expired: "holdExpired",
  revoked: "holdRevoked",
  archived: "archived",
  removed: "removed",
  snapshot: "holdSnapshot",
} as const
type Entry = {
  holder: string
  started: number
  revision: number
  ended: number | null
  reason: keyof typeof reasons | null
  by: string | null
}
type Reservation = { token: number; holder: string; expires: number; mine: boolean; mayRelease: boolean }
type Status = { revision: number; now: number; current: Reservation | null; history?: Entry[] }
type Edit = { kind: "reserve"; revision: number } | { kind: "release" | "extend"; token: number }
type Props = {
  reservationOpen: (open: boolean) => void
  id: string
  sceneId: string
  revision: number
  title: string
  paused: boolean
}

export function SceneReservation({ reservationOpen, id, sceneId, revision, title, paused }: Props) {
  const language = useContext(Language)
  const t = useT()
  const [open, show] = useState(false)
  const [breaking, ask] = useState<number>()
  const [status, update] = useState<Status>()
  const [error, fail] = useState<Failure>()
  const [problem, report] = useState<Failure>()
  const [busy, wait] = useState(false)
  const [attempt, refresh] = useState(0)
  const sequence = useRef(0)
  // The inspector hosts this portal. Keep it mounted across layout breakpoints.
  useLayoutEffect(() => {
    if (!open) return
    reservationOpen(true)
    return () => reservationOpen(false)
  }, [open, reservationOpen])

  useEffect(() => {
    if (paused || busy || !revision) return
    let timer = 0
    const stop = () => {
      ++sequence.current
      clearTimeout(timer)
    }
    const check = async () => {
      stop()
      if (document.hidden) return
      const ticket = sequence.current
      let delay = 15000
      try {
        const info = await call<Status>("sceneReservation", { id, sceneId, history: open })
        if (ticket !== sequence.current) return
        update(info)
        fail(undefined)
        // Use server time for expiry. Never renew a reservation by polling.
        if (info.current) delay = Math.max(250, Math.min(delay, info.current.expires - info.now + 100))
      } catch (e) {
        if (ticket !== sequence.current) return
        update(undefined)
        fail(e as Failure)
      } finally {
        if (ticket === sequence.current) timer = window.setTimeout(check, delay)
      }
    }
    timer = window.setTimeout(check, open ? 0 : 200)
    document.addEventListener("visibilitychange", check)
    window.addEventListener("focus", check)
    window.addEventListener("online", check)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("focus", check)
      window.removeEventListener("online", check)
    }
  }, [id, sceneId, revision, paused, open, busy, attempt])

  function close() {
    ask(undefined)
    show(false)
    report(undefined)
  }
  async function submit(edit: Edit) {
    if (busy) return
    ++sequence.current
    wait(true)
    report(undefined)
    try {
      const info = await call<Status>("updateSceneReservation", { id, sceneId, history: true, edit })
      update(info)
      close()
    } catch (e) {
      ask(undefined)
      update(undefined)
      report(e as Failure)
    } finally {
      wait(false)
    }
  }
  const past = status?.history?.filter((entry) => entry.ended !== null) ?? []
  const hold = status?.current
  const confirm = !!hold && !hold.mine && breaking === hold.token
  const clock = (time: number) => new Date(time).toLocaleTimeString(language, { timeStyle: "short" })
  const stamp = (time: number) =>
    new Date(time).toLocaleString(language, { dateStyle: "short", timeStyle: "short" })
  const who = hold?.mine ? t("holdMine") : t("holdBy") + " @" + hold?.holder
  const stale = status && status.revision !== revision
  return (
    <>
      <Button
        size="sm"
        variant="ghost"
        className="sr-hold"
        data-owned={hold ? (hold.mine ? "self" : "peer") : undefined}
        aria-label={hold || error ? t("holdTitle") : t("holdScene")}
        isDisabled={paused}
        onPress={() => show(true)}
      >
        {hold ? <LockKeyhole size={14} /> : <LockKeyholeOpen size={14} />}
        <span className="ellipsis">{hold ? who : t(error ? "holdTitle" : "holdScene")}</span>
        {hold && <time>{clock(hold.expires)}</time>}
      </Button>
      {open && (
        <Modal.Backdrop
          isOpen
          isDismissable={!busy}
          isKeyboardDismissDisabled={busy}
          onOpenChange={(v) => {
            if (!v && !busy) close()
          }}
        >
          <Modal.Container placement="center" size="md" scroll="inside">
            <Modal.Dialog className="sr-dialog" aria-label={t("holdTitle")}>
              <Modal.Header className="row">
                <LockKeyhole size={17} />
                <Modal.Heading>{t("holdTitle")}</Modal.Heading>
                <div className="spacer" />
                <Icon
                  label={t("saRefresh")}
                  disabled={busy}
                  run={() => {
                    report(undefined)
                    refresh(attempt + 1)
                  }}
                >
                  <RefreshCw />
                </Icon>
                <Icon label={t("close")} disabled={busy} run={close}>
                  <X />
                </Icon>
              </Modal.Header>
              <Modal.Body>
                <h3 dir="auto">{title}</h3>
                {(error || problem) && <p role="alert">{failure(t, error || problem)}</p>}
                {status ? (
                  <>
                    {hold ? (
                      <div className="sr-owner" role="status">
                        <strong>{who}</strong>
                        <span>
                          <Clock3 size={14} />
                          {t("holdUntil")} {stamp(hold.expires)}
                        </span>
                      </div>
                    ) : (
                      <p>{stale ? t("axStale") : t("holdInfo")}</p>
                    )}
                    {confirm && <p role="alert">{t("holdBreak")}</p>}
                    {!!past.length && (
                      <section className="sr-history">
                        <h4>
                          <History size={14} />
                          {t("holdHistory")}
                        </h4>
                        {past.map((row, i) => (
                          <div key={i}>
                            <span>
                              <b>@{row.holder}</b> · #{row.revision}
                            </span>
                            <time>{stamp(row.started)}</time>
                            {row.reason && row.ended && (
                              <>
                                <span>
                                  {t(reasons[row.reason])}
                                  {row.by && row.by !== row.holder && " · @" + row.by}
                                </span>
                                <time>{stamp(row.ended)}</time>
                              </>
                            )}
                          </div>
                        ))}
                      </section>
                    )}
                  </>
                ) : (
                  !error && <Spinner aria-label={t("loading")} />
                )}
              </Modal.Body>
              <Modal.Footer>
                <Button
                  size="sm"
                  variant="secondary"
                  isDisabled={busy}
                  onPress={() => (confirm ? ask(undefined) : close())}
                >
                  {t("cancel")}
                </Button>
                <span className="spacer" />
                {hold?.mayRelease && (
                  <Button
                    size="sm"
                    variant={hold.mine ? "secondary" : "danger"}
                    isDisabled={busy}
                    onPress={() =>
                      hold.mine || confirm
                        ? void submit({ kind: "release", token: hold.token })
                        : ask(hold.token)
                    }
                  >
                    {t(confirm ? "confirm" : "holdRelease")}
                  </Button>
                )}
                {hold?.mine && (
                  <Button
                    size="sm"
                    isDisabled={busy}
                    onPress={() => void submit({ kind: "extend", token: hold.token })}
                  >
                    {t("holdExtend")}
                  </Button>
                )}
                {status && !hold && !stale && (
                  <Button
                    size="sm"
                    isDisabled={busy}
                    onPress={() => void submit({ kind: "reserve", revision })}
                  >
                    {t("holdConfirm")}
                  </Button>
                )}
              </Modal.Footer>
            </Modal.Dialog>
          </Modal.Container>
        </Modal.Backdrop>
      )}
    </>
  )
}
