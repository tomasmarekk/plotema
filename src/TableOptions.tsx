import { useState } from "react"
import { Button, Input, Select, ListBox } from "@heroui/react"
import { ChevronDown, Plus, X } from "lucide-react"
import { useGridLabels, useT } from "./i18n"
import { Icon, Popup } from "./ui"
import { operators, noInput, type Operator } from "./dialogueView"
import "./dialogueViews.css"

type Selection = {
  label: string
  value: string
  options: ReadonlyMap<string, string>
  set: (id: string) => void
}

export function SelectValue({ label, value, options, set }: Selection) {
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

type Order<K> = { column: K; direction: "ascending" | "descending" }
export function TableSort<K extends string>({
  initial,
  options,
  close,
  apply,
  reset,
}: {
  initial: Order<K>[]
  options: Map<K, string>
  close: () => void
  apply: (sorts: Order<K>[]) => void
  reset: string
}) {
  const t = useT()
  const [sorts, set] = useState(initial)
  function edit(i: number, patch: Partial<Order<K>>) {
    set(sorts.map((s, j) => (i === j ? { ...s, ...patch } : s)))
  }
  const first = [...options.keys()].find((id) => !sorts.some((s) => s.column === id))
  return (
    <Popup
      wide
      title={t("dvSort")}
      close={close}
      disabled={sorts.some((s) => !options.has(s.column))}
      submit={() => apply(sorts)}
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
              set={(v) => edit(i, { column: v as K })}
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
              set={(v) => edit(i, { direction: v as Order<K>["direction"] })}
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
            {reset}
          </Button>
        </div>
      </div>
    </Popup>
  )
}

type Condition<K> = { column: K; op: Operator; value: string }
type Section<K> = { rules: Condition<K>[] }
export function TableConditions<K extends string>({
  groups,
  set,
  options,
  initial,
  choices,
  predicates,
  valid,
  reset,
}: {
  groups: Section<K>[]
  set: (v: Section<K>[]) => void
  options: Map<K, string>
  initial: K
  choices?: (k: K) => Map<string, string> | undefined
  predicates: (k: K) => Operator[]
  valid: (rule: Condition<K>) => boolean
  reset?: () => void
}) {
  const t = useT(),
    l = useGridLabels()
  const create = (column: K): Condition<K> => ({
    column,
    op: predicates(column)[0],
    value: choices?.(column)?.keys().next().value ?? "",
  })
  const start = () => create(initial)
  function update(i: number, rules: Condition<K>[]) {
    set(groups.map((g, j) => (i === j ? { rules } : g)).filter((g) => g.rules.length))
  }
  return (
    <>
      {groups.map(({ rules }, i) => (
        <section className="dv-group" key={i}>
          {i > 0 && <b>{t("dvOr")}</b>}
          {rules.map((r, j) => {
            const values = choices?.(r.column)
            const edit = (patch: Partial<Condition<K>>) =>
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
                  set={(id) => edit(create(id as K))}
                />
                <SelectValue
                  label={t("ruleComparison")}
                  options={new Map(predicates(r.column).map((op) => [op, t(operators[op])]))}
                  value={r.op}
                  set={(id) =>
                    edit({
                      op: id as Operator,
                      value: noInput(id as Operator) ? "" : r.value || values?.keys().next().value || "",
                    })
                  }
                />
                {noInput(r.op) ? (
                  <span />
                ) : values ? (
                  <SelectValue
                    label={label}
                    value={r.value}
                    options={values}
                    set={(value) => edit({ value })}
                  />
                ) : (
                  <Input
                    aria-label={label}
                    placeholder={label}
                    aria-invalid={!valid(r)}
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
            reset?.()
          }}
        >
          {l("clear")}
        </Button>
      </div>
    </>
  )
}
