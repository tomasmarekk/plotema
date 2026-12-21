import { useContext, useEffect, useMemo, useState } from "react"
import { Button, Calendar, DateField, DatePicker, Input, Label, TextField } from "@heroui/react"
import { parseDate } from "@internationalized/date"
import { X } from "lucide-react"
import { Language, useT, type Translate } from "./i18n"
import { call } from "./api"
import { uid } from "./model"
import { Field, Picker, Popup, SelectionMark } from "./ui"
import { Lookup } from "./KnowledgeEditor"
import type { Book, Scope, Plan, Target, Measure } from "./writingTargets"
import { localDate, measures, validPlan } from "./writingTargets"

export function useToday() {
  const [today, set] = useState(() => localDate(new Date()))
  useEffect(() => {
    const refresh = () => set(localDate(new Date()))
    const clock = setInterval(refresh, 30000)
    window.addEventListener("focus", refresh)
    return () => {
      clearInterval(clock)
      window.removeEventListener("focus", refresh)
    }
  }, [])
  return today
}

export function WritingDays({ days, set }: { days: number; set: (value: number) => void }) {
  const t = useT(),
    language = useContext(Language)
  return (
    <div className="wt-days" role="group" aria-label={t("wgtDays")}>
      <span>{t("wgtDays")}</span>
      <div>
        {Array.from({ length: 7 }, (_, i) => {
          const day = new Date(2024, 0, i + 1)
          const label = day.toLocaleDateString(language, { weekday: "long" })
          const mask = 1 << i
          return (
            <Button
              key={i}
              size="sm"
              isIconOnly
              variant="ghost"
              aria-label={label}
              aria-pressed={!!(days & mask)}
              isDisabled={days === mask}
              onPress={() => set(days ^ mask)}
            >
              {day.toLocaleDateString(language, { weekday: "narrow" })}
            </Button>
          )
        })}
      </div>
    </div>
  )
}

export function WritingDeadline({
  value,
  change,
  label,
}: {
  value: string
  change: (s: string) => void
  label?: string
}) {
  const t = useT()
  const name = label ?? t("wgtDeadline")
  return (
    <DatePicker
      className="wt-date"
      value={value ? parseDate(value) : null}
      minValue={parseDate("1000-01-01")}
      onChange={(date) => change(date?.toString() ?? "")}
    >
      <Label>{name}</Label>
      <DateField.Group>
        <DateField.Input>{(segment) => <DateField.Segment segment={segment} />}</DateField.Input>
        <DateField.Suffix>
          {value && (
            <Button
              slot={null}
              size="sm"
              isIconOnly
              variant="ghost"
              aria-label={t("clear") + " · " + name}
              onPress={() => change("")}
            >
              <X />
            </Button>
          )}
          <DatePicker.Trigger>
            <DatePicker.TriggerIndicator />
          </DatePicker.Trigger>
        </DateField.Suffix>
      </DateField.Group>
      <DatePicker.Popover className="wt-calendar">
        <Calendar aria-label={name}>
          <Calendar.Header>
            <Calendar.NavButton slot="previous" />
            <Calendar.Heading />
            <Calendar.NavButton slot="next" />
          </Calendar.Header>
          <Calendar.Grid>
            <Calendar.GridHeader>
              {(day) => <Calendar.HeaderCell>{day}</Calendar.HeaderCell>}
            </Calendar.GridHeader>
            <Calendar.GridBody>{(day) => <Calendar.Cell date={day} />}</Calendar.GridBody>
          </Calendar.Grid>
        </Calendar>
      </DatePicker.Popover>
    </DatePicker>
  )
}

export const units = {
  words: "pcWords",
  characters: "wgtChars",
  spoken: "wgtSpoken",
  lines: "wgtLines",
  choices: "wgtChoices",
} as const
const names = { project: "readAll", group: "ptGroups", story: "arcOne", scene: "scene" } as const
export function scopeTitle(scope: Pick<Scope, "kind" | "name"> | undefined, t: Translate) {
  return !scope ? t("locMissing") : scope.kind === "project" ? t("readAll") : scope.name
}
type ScopeOption = Pick<Scope, "kind" | "name" | "depth"> & { id: string; count: number; position?: number }
export function scopeChoices(book: Book, t: Translate) {
  return scopeOptions(
    Array.from(book.scopes, ([id, { name, kind, depth, ids }]) => ({
      id,
      name,
      kind,
      depth,
      count: ids.length,
      position: ids[0],
    })),
    t,
  )
}
export function scopeOptions(options: ScopeOption[], t: Translate) {
  const path: string[] = []
  return options.map((s) => {
    const label = scopeTitle(s, t)
    if (s.kind === "group") {
      path.length = s.depth
      path.push(label)
    }
    const detail =
      s.kind === "scene" && s.position !== undefined
        ? t("scene") + " " + (s.position + 1)
        : [
            s.kind === "group" && s.depth ? path.slice(0, -1).join(" / ") : t(names[s.kind]),
            s.kind === "project" ? undefined : t("scenes") + " · " + s.count,
          ]
            .filter(Boolean)
            .join(" · ")
    return { id: s.id, label, detail }
  })
}
export function planRange({ min, max }: Plan, format: (value: number) => string) {
  return min && max
    ? min === max
      ? format(min)
      : format(min) + " – " + format(max)
    : min
      ? "≥ " + format(min)
      : "≤ " + format(max)
}

type Props = {
  id: string
  book: Book
  targets: Target[]
  current?: Target
  initial: Plan
  close: () => void
  saved: (target: Target) => void
}

export function TargetForm({ id, book, targets, current, initial, close, saved }: Props) {
  const t = useT(),
    language = useContext(Language)
  const [name, rename] = useState(current?.name ?? "")
  const [shared, share] = useState(!!current?.shared)
  const [draft, set] = useState(initial)
  const [limits, edit] = useState({ min: String(initial.min || ""), max: String(initial.max || "") })
  const [key] = useState(() => current?.viewId ?? uid())
  const choices = useMemo(() => scopeChoices(book, t), [book, t])
  const scope = book.scopes.get(draft.scope)
  const title = name.trim()
  const badName =
    !title ||
    [...title].length > 64 ||
    /\p{Cc}/u.test(title) ||
    targets.some(
      (item) => item.canEdit && item.viewId !== key && item.name.toLowerCase() === title.toLowerCase(),
    )
  const change = (patch: Partial<Plan>) => set({ ...draft, ...patch })
  const invalid = (s: string) => !!s && (!/^\d+$/.test(s) || Number(s) < 1 || Number(s) > 100_000_000)
  const valid = !invalid(limits.min) && !invalid(limits.max) && validPlan(draft)
  const submit = async () => {
    if (!scope || !valid || badName) return
    const savedTarget = await call<Target>("targetSave", {
      id,
      revision: book.snapshot.revision,
      viewId: key,
      version: current?.version ?? 0,
      name: title,
      shared,
      settings: draft,
    })
    saved(savedTarget)
  }
  const limit = (which: "min" | "max") => (
    <TextField
      fullWidth
      value={limits[which]}
      isInvalid={invalid(limits[which])}
      onChange={(v) => {
        edit({ ...limits, [which]: v })
        change({ [which]: Number(v) })
      }}
    >
      <Label>{t(which === "min" ? "varMinimum" : "varMaximum")}</Label>
      <Input inputMode="numeric" placeholder="—" autoComplete="off" />
    </TextField>
  )
  return (
    <Popup
      title={t(current ? "wgtEdit" : "wgtNew")}
      close={close}
      submit={submit}
      button={t("save")}
      disabled={!scope || !valid || badName}
      wide
    >
      <div className="wt-form">
        <Field label={t("name")} value={name} change={rename} focus required />
        {name && badName && <small role="alert">{t("dvViewName")}</small>}
        <Lookup
          rows={choices}
          label={t("wgtScope")}
          selected={scope ? draft.scope : ""}
          choose={(scope) => change({ scope })}
        />
        {!scope && <small role="alert">{t("wgtMissing")}</small>}
        <div className="wt-limits">
          <div className="wt-unit">
            <Picker
              label={t("wgtUnit")}
              options={Object.fromEntries(measures.map((m) => [m, t(units[m])]))}
              value={draft.metric}
              change={(m) => change({ metric: m as Measure })}
            />
          </div>
          {limit("min")}
          {limit("max")}
        </div>
        <small className={!valid && (limits.min || limits.max) ? "danger" : ""}>
          {invalid(limits.min) || invalid(limits.max)
            ? "1 – " + (100_000_000).toLocaleString(language)
            : t("wgtRange")}{" "}
          {scope && (
            <b>
              {t("currentVersion")} · {scope.total[draft.metric].toLocaleString(language)}
            </b>
          )}
        </small>
        <div className="wt-schedule">
          <WritingDeadline value={draft.deadline} change={(deadline) => change({ deadline })} />
          <WritingDays days={draft.days} set={(days) => change({ days })} />
        </div>
        <div className="wt-sharing">
          <SelectionMark label={t("dvShared")} caption checked={shared} set={share} />
          <small>
            {t("vpAgainst")} · #{draft.baseline}
          </small>
        </div>
        <small>{t("wgtRuleDelta")}</small>
      </div>
    </Popup>
  )
}
