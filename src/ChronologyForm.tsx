import { useMemo, useState } from "react"
import {
  Button,
  ColorSwatchPicker,
  ComboBox,
  Input,
  Label,
  ListBox,
  Modal,
  TextArea,
  TextField,
} from "@heroui/react"
import { ArrowRight, CalendarClock, ChevronDown, Clock3, Link2, X } from "lucide-react"
import { useT, type Translate } from "./i18n"
import { palette, sceneLabel, type Project, type StoryEvent, type Status } from "./model"
import { validTitle } from "./outline"
import {
  eventLimit,
  formatStoryTime,
  storyDate,
  storyMinute,
  successorIds,
  withinEventLimits,
} from "./chronologyModel"
import { Icon, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./chronologyForm.css"

type Props = {
  project: Project
  initial: StoryEvent
  isNew: boolean
  save: (event: StoryEvent) => void
  close: () => void
}
type Option = { id: string; name: string; detail?: string }
type Link = { eventId: string; parts: string[] }
const units = ["storyDays", "eventHours", "eventMinutes"] as const
const parts = (minutes: number) =>
  [Math.floor(minutes / 1440), Math.floor(minutes / 60) % 24, minutes % 60].map(String)
function lengthOf(parts: string[]) {
  const [days, hours, minutes] = parts.map(Number)
  const length = days * 1440 + hours * 60 + minutes
  return parts.every((p) => /^\d{0,10}$/.test(p)) && hours < 24 && minutes < 60 && length <= eventLimit
    ? length
    : undefined
}

function defaults(event: StoryEvent, origin?: string) {
  const minute = event.start ?? 0
  return {
    unscheduled: event.start === undefined,
    day: String(Math.floor(minute / 1440) + 1),
    date: storyDate(minute, origin),
    clock: formatStoryTime(minute, undefined, "").slice(-5),
    duration: parts(event.duration),
  }
}
function midnight(day: string) {
  return /^-?\d{1,10}$/.test(day) ? (Number(day) - 1) * 1440 : NaN
}
function startOf(data: ReturnType<typeof defaults>, origin?: string) {
  if (data.unscheduled) return {}
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(data.clock)) return { error: "eventClockHint" as const }
  const base = midnight(data.day)
  if (origin && data.date && storyMinute(data.date, origin) !== base)
    return { error: "edInvalidDate" as const }
  const [h, m] = data.clock.split(":").map(Number)
  const start = base + h * 60 + m
  return Number.isSafeInteger(start) && Math.abs(start) <= eventLimit
    ? { start }
    : { error: "eventRange" as const }
}

function Duration({
  values,
  label,
  update,
}: {
  values: string[]
  label: string
  update: (v: string[]) => void
}) {
  const t = useT()
  return (
    <div role="group" aria-label={label} className="story-form-units">
      {units.map((unit, i) => (
        <TextField
          fullWidth
          key={unit}
          value={values[i]}
          isInvalid={!/^\d{0,10}$/.test(values[i]) || Number(values[i]) > [5000000, 23, 59][i]}
          onChange={(v) => update(values.map((p, j) => (j === i ? v : p)))}
        >
          <Label>{t(unit)}</Label>
          <Input inputMode="numeric" placeholder="0" />
        </TextField>
      ))}
    </div>
  )
}

function Lookup({
  label,
  items,
  selected,
  branch,
  invalid,
  change,
}: {
  label: string
  items: Option[]
  selected?: string
  branch?: string
  invalid?: boolean
  change: (id: string) => void
}) {
  const t = useT()
  const [search, find] = useState("")
  const [count, expand] = useState(80)
  const matches = useMemo(() => {
    const term = (branch ?? search).trim().toLocaleLowerCase()
    const rows = term
      ? items.filter(
          (i) => i.name.toLocaleLowerCase().includes(term) || i.detail?.toLocaleLowerCase().includes(term),
        )
      : items
    const visible = rows.slice(0, count)
    const choice = selected && items.find((i) => i.id === selected)
    if (choice && !term && !visible.includes(choice)) visible.unshift(choice)
    return visible
  }, [items, search, branch, count, selected])
  return (
    <div className="story-form-lookup">
      <ComboBox
        fullWidth
        items={matches}
        allowsCustomValue={branch !== undefined}
        allowsEmptyCollection={branch === undefined}
        value={branch === undefined ? (selected ?? null) : undefined}
        inputValue={branch}
        onInputChange={branch === undefined ? undefined : change}
        isInvalid={invalid}
        isDisabled={branch === undefined && !items.length}
        onOpenChange={(open) => {
          if (!open) {
            find("")
            expand(80)
          }
        }}
        onChange={(v) => {
          if (v) change(String(v))
        }}
      >
        <Label>{label}</Label>
        <ComboBox.InputGroup>
          <Input
            placeholder={t(branch === undefined ? "none" : "allBranches")}
            onFocus={(e) => e.target.select()}
            onInput={(e) => {
              find(e.currentTarget.value)
              expand(80)
            }}
          />
          <ComboBox.Trigger>
            <ChevronDown size={16} />
          </ComboBox.Trigger>
        </ComboBox.InputGroup>
        <ComboBox.Popover
          className="story-form-options"
          onScrollCapture={(e) => {
            const el = e.target as HTMLElement
            if (el.scrollHeight - el.scrollTop - el.clientHeight < 60)
              expand((n) => Math.min(items.length, n + 80))
          }}
        >
          <ListBox<Option> renderEmptyState={() => t("noResults")}>
            {(o) => (
              <ListBox.Item id={o.id} textValue={o.name}>
                <div className="story-form-option">
                  <span dir="auto" title={o.name}>
                    {o.name}
                  </span>
                  {o.detail && <small>{o.detail}</small>}
                </div>
                <ListBox.ItemIndicator />
              </ListBox.Item>
            )}
          </ListBox>
        </ComboBox.Popover>
      </ComboBox>
      {selected && (
        <Icon label={t("clear") + " · " + label} run={() => change("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}

function Linked({
  label,
  items,
  ids,
  change,
}: {
  label: string
  items: Option[]
  ids: string[]
  change: (ids: string[]) => void
}) {
  const t = useT()
  const names = useMemo(() => new Map(items.map((item) => [item.id, item.name])), [items])
  const available = useMemo(() => {
    const chosen = new Set(ids)
    return items.filter((o) => !chosen.has(o.id))
  }, [ids, items])
  return (
    <div>
      <Lookup
        key={ids.length}
        label={label}
        items={available}
        change={(id) => {
          if (!ids.includes(id)) change([...ids, id])
        }}
      />
      {!!ids.length && (
        <div className="story-form-chips">
          <Windowed key={ids.length} label={label} items={ids} last size={8}>
            {(id) => (
              <Button
                key={id}
                size="sm"
                variant="tertiary"
                aria-label={t("detach") + " · " + names.get(id)}
                onPress={() => change(ids.filter((i) => i !== id))}
              >
                <span className="ellipsis" dir="auto" title={names.get(id)}>
                  {names.get(id)}
                </span>
                <X />
              </Button>
            )}
          </Windowed>
        </div>
      )}
    </div>
  )
}

function candidates(project: Project, id: string, t: Translate) {
  const events = project.events ?? []
  const excluded = successorIds(events, id)
  excluded.add(id)
  return {
    scenes: project.scenes.map((s, i) => ({
      id: s.id,
      name: sceneLabel(s, i) + " · " + s.title,
      detail: s.heading,
    })),
    locations: project.locations?.map((l) => ({ id: l.id, name: l.name })) ?? [],
    cast: project.characters.map((c) => ({ id: c.id, name: c.name })),
    stories: project.storylines?.map((a) => ({ id: a.id, name: a.title })) ?? [],
    branches: [...new Set(events.map((e) => e.branch).filter(Boolean))]
      .sort()
      .map((name) => ({ id: name, name })),
    events: new Map(events.map((e) => [e.id, e])),
    before: events
      .filter((e) => !excluded.has(e.id))
      .map((e) => ({
        id: e.id,
        name: e.title,
        detail: [
          e.branch,
          e.start === undefined
            ? t("unscheduled")
            : formatStoryTime(e.start, project.calendarOrigin, t("storyDay")),
        ]
          .filter(Boolean)
          .join(" · "),
      })),
  }
}

export function ChronologyForm({ project, initial, isNew, save, close }: Props) {
  const t = useT()
  const [base] = useState(() => ({ initial, project, when: defaults(initial, project.calendarOrigin) }))
  const [event, setEvent] = useState(initial)
  const [when, setWhen] = useState(base.when)
  const [links, setLinks] = useState<Link[]>(() =>
    initial.after.map((a) => ({ eventId: a.eventId, parts: parts(a.delay) })),
  )
  const [confirm, ask] = useState(false)
  const origin = base.project.calendarOrigin
  const label = t(isNew ? "newEvent" : "editEvent")
  const language = t("storyDay")
  const data = useMemo(() => candidates(base.project, base.initial.id, t), [base, language])
  const earlier = useMemo(() => {
    const selected = new Set(links.map((l) => l.eventId))
    return data.before.filter((e) => !selected.has(e.id))
  }, [data, links])
  const update = (patch: Partial<StoryEvent>) => setEvent((prior) => ({ ...prior, ...patch }))
  const schedule = (patch: Partial<typeof when>) => setWhen((prior) => ({ ...prior, ...patch }))
  const { start, error } = startOf(when, origin)
  const duration = lengthOf(when.duration)
  const after = useMemo(
    () => links.map((l) => ({ eventId: l.eventId, delay: lengthOf(l.parts) ?? -1 })),
    [links],
  )
  const badLength = duration === undefined || after.some((l) => l.delay < 0)
  const invalidName = !validTitle(event.title.trim())
  const invalidBranch = [...event.branch.trim()].length > 128 || /\p{Cc}/u.test(event.branch)
  const withinLimits = useMemo(
    () =>
      withinEventLimits([
        ...(base.project.events ?? []).filter((e) => e.id !== event.id),
        { ...event, after },
      ]),
    [base, event.id, event.characterIds, event.storylineIds, links.length],
  )
  const stale =
    project.id !== base.project.id ||
    origin !== project.calendarOrigin ||
    project.events !== base.project.events ||
    project.characters !== base.project.characters ||
    project.storylines !== base.project.storylines ||
    project.scenes !== base.project.scenes ||
    project.locations !== base.project.locations
  const issue = stale
    ? "staleEdit"
    : !withinLimits
      ? "eventTooMany"
      : (error ??
        (badLength
          ? "eventRange"
          : invalidBranch
            ? "eventBranchLimit"
            : invalidName && event.title
              ? "eventNameHint"
              : undefined))
  function leave() {
    if (confirm) return
    const dirty =
      JSON.stringify(event) !== JSON.stringify(base.initial) ||
      JSON.stringify(when) !== JSON.stringify(base.when) ||
      after.length !== base.initial.after.length ||
      after.some(
        (a, i) => a.eventId !== base.initial.after[i].eventId || a.delay !== base.initial.after[i].delay,
      )
    if (dirty) ask(true)
    else close()
  }
  function submit() {
    if (issue || invalidName || duration === undefined) return
    save({ ...event, title: event.title.trim(), branch: event.branch.trim(), duration, start, after })
  }
  const stamp = (m: number) => formatStoryTime(m, origin, language)
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={confirm}
      onOpenChange={(v) => {
        if (!v) leave()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="story-form" aria-label={label}>
          <div className="story-form-head">
            <CalendarClock size={17} />
            <Modal.Heading>{label}</Modal.Heading>
            <span>{t("chronology")}</span>
            <Icon label={t("close")} run={leave}>
              <X />
            </Icon>
          </div>
          <div className="story-form-work">
            <div className="story-form-col">
              <TextField
                autoFocus
                fullWidth
                value={event.title}
                onChange={(title) => update({ title })}
                isInvalid={invalidName && !!event.title}
              >
                <Label>{t("name")}</Label>
                <Input dir="auto" />
              </TextField>
              <TextField
                fullWidth
                value={event.description}
                onChange={(description) => update({ description })}
              >
                <Label>{t("description")}</Label>
                <TextArea rows={3} dir="auto" />
              </TextField>
              <div className="story-form-state">
                <Picker
                  label={t("status")}
                  value={event.status}
                  options={{ draft: t("draft"), review: t("review"), final: t("final") }}
                  change={(v) => update({ status: v as Status })}
                />
                <div className="story-form-color">
                  <strong>{t("color")}</strong>
                  <ColorSwatchPicker
                    aria-label={t("color")}
                    value={event.color}
                    onChange={(c) => update({ color: c.toString("hex") })}
                  >
                    {[...new Set([...palette, event.color.toLowerCase()])].map((c) => (
                      <ColorSwatchPicker.Item color={c} key={c}>
                        <ColorSwatchPicker.Swatch />
                        <ColorSwatchPicker.Indicator />
                      </ColorSwatchPicker.Item>
                    ))}
                  </ColorSwatchPicker>
                </div>
              </div>
              <div>
                <Lookup
                  label={t("eventBranch")}
                  items={data.branches}
                  branch={event.branch}
                  invalid={invalidBranch}
                  change={(branch) => update({ branch })}
                />
                <small>{t("eventBranchHint")}</small>
              </div>
              <div className="story-form-section">
                <Link2 size={15} />
                <h3>{t("worldLinks")}</h3>
              </div>
              <div className="story-form-pair">
                <Lookup
                  label={t("scene")}
                  selected={event.sceneId || undefined}
                  items={data.scenes}
                  change={(id) => update({ sceneId: id || undefined })}
                />
                <Lookup
                  label={t("location")}
                  selected={event.locationId || undefined}
                  items={data.locations}
                  change={(id) => update({ locationId: id || undefined })}
                />
              </div>
              <Linked
                label={t("characters")}
                items={data.cast}
                ids={event.characterIds}
                change={(characterIds) => update({ characterIds })}
              />
              <Linked
                label={t("storylines")}
                items={data.stories}
                ids={event.storylineIds}
                change={(storylineIds) => update({ storylineIds })}
              />
            </div>
            <div className="story-form-col">
              <div className="story-form-section">
                <Clock3 size={15} />
                <h3>{t("tmStart")}</h3>
                <SelectionMark
                  label={t("unscheduled")}
                  checked={when.unscheduled}
                  set={(unscheduled) => schedule({ unscheduled })}
                  caption
                />
              </div>
              <div className={origin ? "story-form-date" : "story-form-pair"}>
                <TextField
                  fullWidth
                  isDisabled={when.unscheduled}
                  value={when.day}
                  isInvalid={error === "eventRange"}
                  onChange={(day) => schedule({ day, date: storyDate(midnight(day), origin) })}
                >
                  <Label>{language}</Label>
                  <Input dir="ltr" />
                </TextField>
                {origin && (
                  <TextField
                    fullWidth
                    isDisabled={when.unscheduled}
                    value={when.date}
                    isInvalid={error === "edInvalidDate"}
                    onChange={(date) => {
                      const n = storyMinute(date, origin)
                      schedule({ date, ...(n !== undefined ? { day: String(n / 1440 + 1) } : {}) })
                    }}
                  >
                    <Label>{t("eventDate")}</Label>
                    <Input dir="ltr" placeholder="YYYY-MM-DD" />
                  </TextField>
                )}
                <TextField
                  fullWidth
                  isDisabled={when.unscheduled}
                  value={when.clock}
                  onChange={(clock) => schedule({ clock })}
                  isInvalid={error === "eventClockHint"}
                >
                  <Label>{t("eventTime")}</Label>
                  <Input dir="ltr" placeholder="HH:MM" />
                </TextField>
              </div>
              <div className="story-form-duration">
                <h3>{t("eventDuration")}</h3>
                <Duration
                  label={t("eventDuration")}
                  values={when.duration}
                  update={(duration) => schedule({ duration })}
                />
                <small>{t("eventInstant")}</small>
              </div>
              <div className="story-form-section">
                <ArrowRight size={15} />
                <h3>{t("eventAfter")}</h3>
                <span>{links.length}</span>
              </div>
              <Lookup
                key={links.length}
                label={t("eventBefore")}
                items={earlier}
                change={(eventId) => {
                  if (earlier.some((o) => o.id === eventId))
                    setLinks([...links, { eventId, parts: parts(0) }])
                }}
              />
              <small>{t("eventAfterHint")}</small>
              <Windowed key={"pages" + links.length} items={links} last size={4} label={t("eventAfter")}>
                {(l, i) => {
                  const prev = data.events.get(l.eventId)!
                  const end = prev.start === undefined ? undefined : prev.start + prev.duration
                  const first = end === undefined ? undefined : end + after[i].delay
                  return (
                    <div key={l.eventId} className="story-form-rule">
                      <div>
                        <strong dir="auto">{prev.title}</strong>
                        <Icon
                          label={t("detach") + " · " + prev.title}
                          run={() => setLinks(links.filter((k) => k !== l))}
                        >
                          <X />
                        </Icon>
                      </div>
                      <small>
                        {t("tmEnd")} · {end === undefined ? t("unscheduled") : stamp(end)}
                      </small>
                      <strong>{t("eventDelay")}</strong>
                      <Duration
                        label={t("eventDelay") + " · " + prev.title}
                        values={l.parts}
                        update={(values) =>
                          setLinks(links.map((row) => (row === l ? { ...row, parts: values } : row)))
                        }
                      />
                      {first !== undefined && start !== undefined && first > start && (
                        <small className="story-form-order">
                          {t("eventOrder")} · {stamp(first)}
                        </small>
                      )}
                    </div>
                  )
                }}
              </Windowed>
            </div>
          </div>
          <div className="story-form-foot">
            {issue ? (
              <span role="alert">{t(issue)}</span>
            ) : (
              <div className="story-form-time" aria-live="polite">
                <span style={{ background: event.color }} />
                {start === undefined ? t("unscheduled") : stamp(start)}
                {start !== undefined && !!duration && (
                  <>
                    <ArrowRight size={14} />
                    {stamp(start + duration)}
                  </>
                )}
              </div>
            )}
            <div>
              <Button size="sm" variant="ghost" onPress={leave}>
                {t("cancel")}
              </Button>
              <Button size="sm" isDisabled={!!issue || invalidName} onPress={submit}>
                {t("save")}
              </Button>
            </div>
          </div>
          {confirm && (
            <Popup title={t("unsaved")} close={() => ask(false)} submit={close} button={t("recDrop")} danger>
              <p>{t("eventDrop")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
