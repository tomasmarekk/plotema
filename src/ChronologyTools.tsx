import { useEffect, useMemo, useState } from "react"
import { Button, Input, Label, TextField } from "@heroui/react"
import { Check, ChevronRight, Clock3 } from "lucide-react"
import { eventCall } from "./chronologyApi"
import { failure, useT, type Key } from "./i18n"
import { sceneLabel, type Project } from "./model"
import { Field, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { WorldSearch } from "./WorldLinks"
import {
  formatStoryTime,
  storyMinute,
  applyMoves,
  clearLens,
  eventLimit,
  type ChronologyIndex,
  type Lens,
  type Move,
  type Continuity,
} from "./chronologyModel"

type Editor = { project: Project; close: () => void; change: (p: Project) => void }
export function CalendarDialog({ project, change, close }: Editor) {
  const t = useT(),
    [date, set] = useState(project.calendarOrigin ?? "")
  const origin = date.trim()
  const valid = !origin || storyMinute(origin, origin) === 0
  return (
    <Popup
      title={t("eventCalendar")}
      close={close}
      disabled={!valid}
      submit={() => {
        change({ ...project, calendarOrigin: origin || undefined })
        close()
      }}
    >
      <Field label={t("calendarOrigin")} value={date} hint="YYYY-MM-DD" focus change={set} />
      <small>{t("eventCalendarHint")}</small>
      {!valid && <p role="alert">{t("edInvalidDate")}</p>}
    </Popup>
  )
}
type Proposal = { ids: string[]; delta: number }
export function ShiftDialog({
  project,
  change,
  close,
  request,
  index,
}: Editor & { request: Proposal; index: ChronologyIndex }) {
  const t = useT(),
    [cascade, setCascade] = useState(true),
    [earlier, setEarlier] = useState(request.delta < 0)
  const initial = Math.abs(request.delta)
  const [parts, setParts] = useState(
    [Math.floor(initial / 1440), Math.floor(initial / 60) % 24, initial % 60].map(String),
  )
  const [days, hours, minutes] = parts.map(Number)
  const delta = (earlier ? -1 : 1) * (days * 1440 + hours * 60 + minutes)
  const valid =
    parts.every((n) => /^\d{0,11}$/.test(n)) &&
    Math.abs(delta) <= 2 * eventLimit &&
    hours < 24 &&
    minutes < 60
  const [result, set] = useState<{
    key: string
    project: Project
    moves?: Move[]
    continuity?: Continuity
    error?: unknown
  }>()
  const key = delta + "/" + cascade
  const data = result?.project === project && result.key === key ? result : undefined
  useEffect(() => {
    if (!valid || !delta) return
    let active = true
    const timer = setTimeout(
      () =>
        eventCall<{ moves: Move[] }>("eventShift", { project, ids: request.ids, delta, cascade })
          .then(async ({ moves }) => {
            if (!active) return
            const continuity = await eventCall<Continuity>("chronology", { project: applyMoves(project, moves) })
            if (active) set({ key, project, moves, continuity })
          })
          .catch((error) => {
            if (active) set({ key, project, error })
          }),
      125,
    )
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [project, request, delta, cascade, key, valid])
  const format = (n: number) => formatStoryTime(n, project.calendarOrigin, t("storyDay"))
  return (
    <Popup
      title={t("eventShift") + " · " + request.ids.length}
      close={close}
      wide
      button={t("confirm")}
      disabled={!valid || !delta || !data?.moves?.length}
      submit={() => {
        if (data?.moves?.length) {
          change(applyMoves(project, data.moves))
          close()
        }
      }}
    >
      <Picker
        label={t("eventDelta")}
        value={earlier ? "earlier" : "later"}
        options={{ earlier: t("eventEarlier"), later: t("eventLater") }}
        change={(id) => setEarlier(id === "earlier")}
      />
      <div className="ce-units">
        {(["storyDays", "eventHours", "eventMinutes"] as const).map((field, i) => (
          <TextField
            key={field}
            value={parts[i]}
            onChange={(v) => setParts(parts.map((n, j) => (j === i ? v : n)))}
          >
            <Label>{t(field)}</Label>
            <Input inputMode="numeric" />
          </TextField>
        ))}
      </div>
      <SelectionMark label={t("eventCascade")} checked={cascade} set={setCascade} caption />
      <small>{t("eventCascadeHint")}</small>
      {!valid ? (
        <p role="alert">{t("eventRange")}</p>
      ) : data?.error ? (
        <p role="alert">{failure(t, data.error)}</p>
      ) : (
        !!delta && (
          <div className="ce-preview" aria-live="polite">
            <strong>
              <Clock3 size={15} />
              {t("eventMoves")} · {data?.moves?.length ?? t("loading")}
            </strong>
            {data?.continuity && (
              <small>
                {t("continuity")} · {data.continuity.issues.length}
                {data.continuity.truncated ? "+" : ""}
              </small>
            )}
            {data?.moves && (
              <Windowed key={key} items={data.moves} size={12} label={t("eventMoves")}>
                {(m) => {
                  const event = index.events.get(m.id)!
                  return (
                    <div key={m.id}>
                      <b>{event.title}</b>
                      <span>
                        {format(event.start!)} → {format(m.start)}
                      </span>
                    </div>
                  )
                }}
              </Windowed>
            )}
          </div>
        )
      )}
    </Popup>
  )
}

const keys = {
  scene: "scene",
  location: "location",
  character: "character",
  arc: "arcOne",
  branch: "eventBranch",
  status: "status",
} as const
type Target = keyof typeof keys
export function lensNames(index: ChronologyIndex, lens: Lens, t: (k: Key) => string) {
  const names = {
    scene: index.scenes.get(lens.scene)?.title,
    location: index.locations.get(lens.location),
    character: index.cast.get(lens.character),
    arc: index.arcs.get(lens.arc),
    branch: lens.branch,
    status: lens.status ? t(lens.status as Key) : "",
  }
  return names
}
export function FilterDialog({
  initial,
  index,
  apply,
  close,
}: {
  initial: Lens
  index: ChronologyIndex
  apply: (value: Lens) => void
  close: () => void
}) {
  const t = useT(),
    [lens, set] = useState(initial),
    [field, pick] = useState<Target>("character"),
    [q, query] = useState("")
  const names = lensNames(index, lens, t)
  const options = useMemo(() => {
    switch (field) {
      case "scene":
        return [...index.scenes.values()].map((s) => [s.id, sceneLabel(s, s.index) + " · " + s.title])
      case "location":
        return [...index.locations]
      case "character":
        return [...index.cast]
      case "arc":
        return [...index.arcs]
      case "branch":
        return index.branches.map((b) => [b, b])
      case "status":
        return (["draft", "review", "final"] as const).map((s) => [s, t(s)])
    }
  }, [field, index, t])
  const visible = q
    ? options.filter(([, name]) => name.toLocaleLowerCase().includes(q.trim().toLocaleLowerCase()))
    : options
  const select = (value: string) => set({ ...lens, [field]: value })
  return (
    <Popup title={t("filter")} wide close={close} button={t("confirm")} submit={() => apply(lens)}>
      <div className="ce-filter">
        <div>
          {(Object.keys(keys) as Target[]).map((k) => (
            <Button
              size="sm"
              key={k}
              variant={field === k ? "secondary" : "ghost"}
              onPress={() => {
                pick(k)
                query("")
              }}
            >
              <span>
                {t(keys[k])}
                <small className="ellipsis">{names[k] || t("all")}</small>
              </span>
              <ChevronRight size={14} />
            </Button>
          ))}
        </div>
        <section>
          <WorldSearch label={t("search")} value={q} update={query} />
          <Button size="sm" variant="ghost" onPress={() => select("")}>
            {!lens[field] && <Check size={14} />}
            {t(field === "branch" ? "allBranches" : "all")}
          </Button>
          <Windowed key={field + ":" + q} items={visible} size={15} label={t(keys[field])}>
            {([id, name]) => (
              <Button
                size="sm"
                key={id}
                variant={lens[field] === id ? "secondary" : "ghost"}
                onPress={() => select(id)}
              >
                {lens[field] === id && <Check size={14} />}
                <span title={name} className="ellipsis">
                  {name}
                </span>
              </Button>
            )}
          </Windowed>
          {!visible.length && <p>{t("noResults")}</p>}
        </section>
      </div>
      <Button
        size="sm"
        variant="tertiary"
        onPress={() => {
          set(clearLens)
          query("")
        }}
      >
        {t("reset")}
      </Button>
    </Popup>
  )
}
