import { useState, useEffect } from "react"
import { Button, Input } from "@heroui/react"
import { ArrowDown, ArrowUp, Pin, PinOff, Plus } from "lucide-react"
import { failure, useGridLabels, useT } from "./i18n"
import { Icon, Popup, SelectionMark } from "./ui"
import { call } from "./api"
import type { Revision } from "./historyModel"
import { SelectValue, TableConditions, TableSort } from "./TableOptions"
import {
  type Catalog,
  type Column,
  type Group,
  type ViewSettings,
  defaultColumn,
  freshView,
  pinnedFirst,
  predicates,
  validRule,
} from "./dialogueView"

type Props = {
  settings: ViewSettings
  defs: Catalog
  close: () => void
  apply: (patch: Partial<ViewSettings>) => void
}
export function ArrangeColumns({ settings, defs, apply, close, compact }: Props & { compact: boolean }) {
  const t = useT(),
    l = useGridLabels()
  const [columns, set] = useState(() => pinnedFirst(settings.columns.filter((c) => defs.has(c.id))))
  const pins = columns.filter((c) => c.pinned).length
  const ready =
    !!columns.length && columns.every((c) => Number.isInteger(c.width) && c.width >= 96 && c.width <= 720)
  const hidden = [...defs.values()].filter((d) => !columns.some((c) => c.id === d.id))
  function move(i: number, by: number) {
    const next = columns.slice()
    next.splice(i + by, 0, ...next.splice(i, 1))
    set(next)
  }
  function update(col: Column, patch: Partial<Column>) {
    set(pinnedFirst(columns.map((c) => (c === col ? { ...c, ...patch } : c))))
  }
  return (
    <Popup wide title={t("dvLayout")} close={close} disabled={!ready} submit={() => apply({ columns })}>
      <div className="dv-editor dv-columns">
        <div className="dv-line">
          <strong>
            {l("columns")} · {columns.length}
          </strong>
          <span className="spacer" />
          <Button
            size="sm"
            variant="ghost"
            onPress={() =>
              set(freshView(compact).columns.concat(settings.locale ? [defaultColumn("translation")] : []))
            }
          >
            {t("reset")}
          </Button>
        </div>
        {columns.map((col, i) => {
          const { id, width, pinned } = col,
            name = defs.get(id)!.name
          return (
            <div key={id} className="dv-column" data-pinned={pinned}>
              <SelectionMark label={name} checked set={() => set(columns.filter((c) => c !== col))} />
              <span className="pg-clip" title={name}>
                {name}
              </span>
              <Input
                type="number"
                aria-label={t("dvWidth") + " · " + name}
                min={96}
                max={720}
                step={1}
                value={width || ""}
                onChange={(e) => update(col, { width: Number(e.target.value) })}
              />
              <Icon
                label={t(pinned ? "dvUnpin" : "dvPin") + " · " + name}
                className={pinned ? "dv-active" : ""}
                disabled={!pinned && pins === 3}
                run={() => update(col, { pinned: !pinned })}
              >
                {pinned ? <PinOff /> : <Pin />}
              </Icon>
              <Icon
                label={t("up") + " · " + name}
                disabled={columns[i - 1]?.pinned !== pinned}
                run={() => move(i, -1)}
              >
                <ArrowUp />
              </Icon>
              <Icon
                label={t("down") + " · " + name}
                disabled={columns[i + 1]?.pinned !== pinned}
                run={() => move(i, 1)}
              >
                <ArrowDown />
              </Icon>
            </div>
          )
        })}
        <small>
          {t("dvWidth")} · 96–720 &nbsp; / &nbsp; {t("dvPin")} · {pins}/3
        </small>
        {!!hidden.length && (
          <div className="dv-hidden">
            {hidden.map(({ id, name }) => (
              <Button
                key={id}
                size="sm"
                variant="tertiary"
                onPress={() => set([...columns, defaultColumn(id)])}
              >
                <Plus />
                <span className="pg-clip">{name}</span>
              </Button>
            ))}
          </div>
        )}
      </div>
    </Popup>
  )
}
function names(defs: Catalog) {
  return new Map([...defs].map(([key, d]) => [key, d.name]))
}
export function SortLines({ settings, defs, close, apply }: Props) {
  const l = useGridLabels()
  return (
    <TableSort
      options={names(defs)}
      initial={settings.sorts}
      close={close}
      apply={(sorts) => apply({ sorts })}
      reset={l("order")}
    />
  )
}

export function FilterLines({ settings, defs, close, apply, id }: Props & { id: string }) {
  const t = useT()
  const [groups, set] = useState<Group[]>(settings.groups)
  const [since, from] = useState(settings.since)
  const [pins, load] = useState<Revision[]>()
  const [error, fail] = useState<unknown>()
  useEffect(() => {
    let active = true
    call<Revision[]>("history", { id })
      .then((rows) => {
        if (active) load(rows.filter((r) => r.checkpoint))
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [id])
  const checkpoints = new Map([
    ["*", t("all")],
    ...(pins ?? []).map((r) => [String(r.revision), "#" + r.revision + " · " + r.checkpoint!.name] as const),
  ])
  if (since && !checkpoints.has(String(since))) checkpoints.set(String(since), "#" + since)
  const valid = groups.every((g) => g.rules.every((r) => validRule(r, defs)))
  return (
    <Popup
      wide
      title={t("dvAdvanced")}
      close={close}
      disabled={!valid}
      submit={() => apply({ groups, since })}
    >
      <div className="dv-editor">
        <strong>{t("dvSince")}</strong>
        <SelectValue
          label={t("dvSince")}
          options={checkpoints}
          value={String(since ?? "*")}
          set={(v) => from(v === "*" ? undefined : Number(v))}
        />
        <small>{t("dvSinceHint")}</small>
        {!!error && <p role="alert">{failure(t, error)}</p>}
        <p>{t("dvRulesHint")}</p>
        <TableConditions
          groups={groups}
          set={set}
          options={names(defs)}
          initial="text"
          choices={(k) => defs.get(k)?.options}
          predicates={(k) => predicates(defs.get(k))}
          valid={(r) => validRule(r, defs)}
          reset={() => from(undefined)}
        />
        {!valid && <small className="danger">{t("dvInvalid")}</small>}
      </div>
    </Popup>
  )
}
