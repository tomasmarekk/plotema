import { useState, useEffect } from "react"
import { Button, Input, Select, ListBox } from "@heroui/react"
import { ArrowDown, ArrowUp, ChevronDown, Pin, PinOff, Plus, X } from "lucide-react"
import { failure, useGridLabels, useT } from "./i18n"
import { Icon, Popup, SelectionMark } from "./ui"
import { call } from "./api"
import type { Revision } from "./historyModel"
import type { LineColumn, LineSort } from "./grid"
import {
  type Catalog,
  type Column,
  type Rule,
  type Operator,
  type Group,
  type ViewSettings,
  defaultColumn,
  freshView,
  pinnedFirst,
  operators,
  noInput,
  predicates,
  validRule,
} from "./dialogueView"

type Props = {
  settings: ViewSettings
  defs: Catalog
  close: () => void
  apply: (patch: Partial<ViewSettings>) => void
}
type Selection = { label: string; value: string; options: Map<string, string>; set: (id: string) => void }

function SelectValue({ label, value, options, set }: Selection) {
  const [open, show] = useState(false)
  const selected = options.get(value)
  const entries = !open && selected && options.size > 50 ? [[value, selected]] : [...options]
  return (
    <Select
      aria-label={label}
      fullWidth
      value={selected == null ? null : value}
      isInvalid={!selected}
      isOpen={open}
      onOpenChange={show}
      onChange={(v) => {
        if (v != null) set(String(v))
      }}
    >
      <Select.Trigger>
        <Select.Value>
          {() => (
            <span className="pg-clip" title={selected}>
              {selected ?? "—"}
            </span>
          )}
        </Select.Value>
        <Select.Indicator>
          <ChevronDown size={14} />
        </Select.Indicator>
      </Select.Trigger>
      <Select.Popover className="dv-options">
        <ListBox>
          {entries.map(([key, name]) => (
            <ListBox.Item key={key} id={key} textValue={name}>
              {name}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  )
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
  const t = useT(),
    l = useGridLabels()
  const [sorts, set] = useState(settings.sorts)
  function edit(i: number, patch: Partial<LineSort>) {
    set(sorts.map((s, j) => (i === j ? { ...s, ...patch } : s)))
  }
  const options = names(defs)
  const first = [...options.keys()].find((id) => !sorts.some((s) => s.column === id))
  return (
    <Popup
      wide
      title={t("dvSort")}
      close={close}
      disabled={sorts.some((s) => !options.has(s.column))}
      submit={() => apply({ sorts })}
    >
      <div className="dv-editor">
        {sorts.map(({ column, direction }, i) => (
          <div className="dv-sort" key={i}>
            <small>{i + 1}</small>
            <SelectValue
              label={t(i ? "dvThen" : "dvColumn")}
              value={column}
              options={
                new Map(
                  [...options].filter(([key]) => key === column || !sorts.some((s) => s.column === key)),
                )
              }
              set={(v) => edit(i, { column: v as LineColumn })}
            />
            <SelectValue
              label={t("dvSort")}
              value={direction}
              options={
                new Map([
                  ["ascending", t("dvAsc")],
                  ["descending", t("dvDesc")],
                ])
              }
              set={(v) => edit(i, { direction: v as LineSort["direction"] })}
            />
            <Icon label={t("delete") + " · " + (i + 1)} run={() => set(sorts.filter((_, j) => i !== j))}>
              <X />
            </Icon>
          </div>
        ))}
        <div className="dv-line">
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={sorts.length >= 4 || !first}
            onPress={() => first && set([...sorts, { column: first, direction: "ascending" }])}
          >
            <Plus />
            {t("dvAddSort")}
          </Button>
          <span className="spacer" />
          <Button size="sm" variant="ghost" onPress={() => set([])}>
            {l("order")}
          </Button>
        </div>
      </div>
    </Popup>
  )
}

function emptyRule(column: LineColumn, defs: Catalog): Rule {
  const def = defs.get(column)!
  return { column, op: predicates(def)[0], value: def.options?.keys().next().value ?? "" }
}
export function FilterLines({ settings, defs, close, apply, id }: Props & { id: string }) {
  const t = useT(),
    l = useGridLabels()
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
  const options = names(defs)
  const start = () => emptyRule("text", defs)
  function update(i: number, rules: Rule[]) {
    set(groups.map((g, j) => (i === j ? { rules } : g)).filter((g) => g.rules.length))
  }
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
        {groups.map(({ rules }, i) => (
          <section className="dv-group" key={i}>
            {i > 0 && <b>{t("dvOr")}</b>}
            {rules.map((r, j) => {
              const def = defs.get(r.column)
              const edit = (patch: Partial<Rule>) =>
                update(
                  i,
                  rules.map((item, k) => (k === j ? { ...item, ...patch } : item)),
                )
              const label = t("castValue")
              return (
                <div className="dv-rule" key={j}>
                  {j > 0 && <small>{t("dvAnd")}</small>}
                  <SelectValue
                    label={t("dvColumn")}
                    options={options}
                    value={r.column}
                    set={(id) => edit(emptyRule(id as LineColumn, defs))}
                  />
                  <SelectValue
                    label={t("ruleComparison")}
                    options={new Map(predicates(def).map((op) => [op, t(operators[op])]))}
                    value={r.op}
                    set={(id) =>
                      edit({
                        op: id as Operator,
                        value: noInput(id as Operator)
                          ? ""
                          : r.value || def?.options?.keys().next().value || "",
                      })
                    }
                  />
                  {noInput(r.op) ? (
                    <span />
                  ) : def?.options ? (
                    <SelectValue
                      label={label}
                      value={r.value}
                      options={def.options}
                      set={(value) => edit({ value })}
                    />
                  ) : (
                    <Input
                      aria-label={label}
                      placeholder={label}
                      aria-invalid={!validRule(r, defs)}
                      value={r.value}
                      maxLength={512}
                      onChange={(e) => edit({ value: e.target.value })}
                    />
                  )}
                  <Icon
                    label={t("delete") + " · " + (j + 1)}
                    run={() =>
                      update(
                        i,
                        rules.filter((_, k) => k !== j),
                      )
                    }
                  >
                    <X />
                  </Icon>
                </div>
              )
            })}
            <Button
              size="sm"
              variant="ghost"
              isDisabled={rules.length >= 8}
              onPress={() => update(i, [...rules, start()])}
            >
              <Plus />
              {t("dvAnd")} · {t("dvRule")}
            </Button>
          </section>
        ))}
        <div className="dv-line">
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={groups.length >= 6}
            onPress={() => set([...groups, { rules: [start()] }])}
          >
            <Plus />
            {groups.length ? t("dvGroup") : t("dvRule")}
          </Button>
          <span className="spacer" />
          <Button
            size="sm"
            variant="ghost"
            onPress={() => {
              set([])
              from(undefined)
            }}
          >
            {l("clear")}
          </Button>
        </div>
        {!valid && <small className="danger">{t("dvInvalid")}</small>}
      </div>
    </Popup>
  )
}
