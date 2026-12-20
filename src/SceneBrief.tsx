import { Button } from "@heroui/react"
import {
  CalendarClock,
  ChevronDown,
  ClipboardCheck,
  ClipboardList,
  Flag,
  Pencil,
  RefreshCw,
} from "lucide-react"
import { useContext, useEffect, useRef, useState } from "react"
import { call, type Failure } from "./api"
import type { Assignment } from "./assignments"
import { Language, useT } from "./i18n"
import { SceneReservation } from "./SceneReservation"
import { Icon } from "./ui"
import { localDate } from "./writingTargets"

type Props = {
  id: string
  sceneId: string
  revision: number
  reservationOpen: (open: boolean) => void
  named: boolean
  title: string
  paused: boolean
  final: boolean
  edit: () => void
  reviews?: () => void
}
type Result = { unchanged: true } | { assignment: Assignment | null }

// The parent keys this component by project and scene, not by revision.
// Autosave can advance the manuscript while the same brief stays on screen.
export function SceneBrief(props: Props) {
  return (
    <>
      {props.named && (
        <SceneReservation
          reservationOpen={props.reservationOpen}
          id={props.id}
          sceneId={props.sceneId}
          title={props.title}
          revision={props.revision}
          paused={props.paused}
        />
      )}
      <Brief {...props} />
    </>
  )
}

function Brief({ id, sceneId, revision, paused, final, edit, reviews }: Props) {
  const t = useT()
  const language = useContext(Language)
  const [row, set] = useState<Assignment | null>()
  const version = useRef<number | undefined>(undefined)
  const [issue, fail] = useState<Failure>()
  const [attempt, retry] = useState(0)
  const [today, day] = useState(() => localDate(new Date()))
  const [open, expand] = useState(false)
  const [long, clamp] = useState(false)
  const text = useRef<HTMLParagraphElement>(null)

  useEffect(() => {
    if (paused || !revision) return
    let timer = 0,
      serial = 0
    const stop = () => {
      serial++
      clearTimeout(timer)
    }
    const check = async () => {
      stop()
      if (document.hidden) return
      day(localDate(new Date()))
      const request = serial
      try {
        const res = await call<Result>("sceneBrief", { id, sceneId, revision, knownVersion: version.current })
        if (request !== serial) return
        fail(undefined)
        if ("assignment" in res) {
          version.current = res.assignment?.version ?? 0
          set(res.assignment)
        }
      } catch (error) {
        if (request !== serial) return
        version.current = undefined
        set(undefined)
        fail(error as Failure)
      } finally {
        if (request === serial) timer = window.setTimeout(check, 10000)
      }
    }
    timer = window.setTimeout(check, 180)
    document.addEventListener("visibilitychange", check)
    window.addEventListener("online", check)
    window.addEventListener("focus", check)
    return () => {
      stop()
      document.removeEventListener("visibilitychange", check)
      window.removeEventListener("online", check)
      window.removeEventListener("focus", check)
    }
  }, [id, sceneId, revision, paused, attempt])

  useEffect(() => {
    const node = text.current
    if (!node || open) return
    const observer = new ResizeObserver(() => clamp(node.scrollHeight > node.clientHeight + 1))
    observer.observe(node)
    return () => observer.disconnect()
  }, [open, row?.brief])

  if (issue)
    return (
      <div className="sb-notice">
        <small>{issue.code === "conflict" ? t("axStale") : t("axUnavailable")}</small>
        <Icon label={t("retry") + " · " + t("axBrief")} run={() => retry(attempt + 1)}>
          <RefreshCw />
        </Icon>
      </div>
    )
  if (!row || !(row.writer || row.deadline || row.brief || row.urgent)) {
    return (
      <div className="row spread">
        <Button size="sm" variant="ghost" className="sb-assign" onPress={edit}>
          <ClipboardList />
          {t(row ? "axCleared" : "axAssignOne")}
        </Button>
        {reviews && (
          <Icon label={t("sroTitle")} run={reviews}>
            <ClipboardCheck />
          </Icon>
        )}
      </div>
    )
  }
  const due = !final && row.deadline === today
  const overdue = !final && row.deadline && row.deadline < today
  return (
    <div className="sb-brief" role="group" aria-label={t("axBrief")}>
      <div className="sb-head">
        <ClipboardList size={14} />
        <b dir="auto">{row.writer || t("noteUnassigned")}</b>
        {row.urgent && <Flag size={13} aria-label={t("notePriority")} className="sb-flag" />}
        {reviews && (
          <Icon label={t("sroTitle")} run={reviews}>
            <ClipboardCheck />
          </Icon>
        )}
        <Icon label={t("axEditOne")} run={edit}>
          <Pencil />
        </Icon>
      </div>
      {!!row.deadline && (
        <time dateTime={row.deadline} data-late={!!overdue}>
          <CalendarClock size={12} />
          {overdue && t("axLate") + " · "}
          {due
            ? t("axToday")
            : new Date(row.deadline + "T12:00:00").toLocaleDateString(language, { dateStyle: "medium" })}
        </time>
      )}
      {!!row.brief && (
        <p dir="auto" ref={text} data-open={open}>
          {row.brief}
        </p>
      )}
      <div className="sb-by">
        <small role="status" aria-atomic="true">
          {t("axChanged")} · {row.author} · v{row.version}
        </small>
        {!!row.brief && (long || open) && (
          <Button
            size="sm"
            variant="ghost"
            isIconOnly
            aria-expanded={open}
            aria-label={t(open ? "cbHideInfo" : "cbShowInfo")}
            onPress={() => expand(!open)}
          >
            <ChevronDown size={14} />
          </Button>
        )}
      </div>
    </div>
  )
}
