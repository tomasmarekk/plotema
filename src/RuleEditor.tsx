import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, ComboBox, Input, ListBox, Select } from "@heroui/react"
import { ChevronDown, Plus, X } from "lucide-react"
import { useT } from "./i18n"
import type { ChoiceLogic, RuleEffect, RuleTest, Variable } from "./model"
import { validValue, variableIndex, variableLimit, valueLimit } from "./stateModel"
import { Icon, LookupInput } from "./ui"
import "./rule-editor.css"

type Option = { id: string; label: string; symbol?: string; detail?: string }
type SelectProps = {
  label: string
  value: string
  options: Option[]
  change: (id: string) => void
  style: string
}

export function RuleSelect({ label, value, options, change, style }: SelectProps) {
  const [open, show] = useState(false)
  const selected = options.find((item) => item.id === value)
  // Avoid mounting thousands of variables in every closed row.
  const items = !open && selected && options.length > 64 ? [selected] : options
  return (
    <Select
      fullWidth
      className={"rule-select " + style}
      aria-label={label}
      isInvalid={!selected}
      isOpen={open}
      onOpenChange={show}
      value={selected?.id ?? null}
      onChange={(id) => {
        if (id !== null && id !== value) change(String(id))
      }}
    >
      <Select.Trigger>
        <Select.Value>
          {() => (
            <span className="ellipsis" title={selected?.label}>
              {selected?.symbol ?? selected?.label ?? "—"}
            </span>
          )}
        </Select.Value>
        <Select.Indicator>
          <ChevronDown />
        </Select.Indicator>
      </Select.Trigger>
      <Select.Popover className="rule-options">
        <ListBox<Option> items={items}>
          {(item) => (
            <ListBox.Item id={item.id} textValue={item.label}>
              {item.symbol && (
                <span className="rule-symbol" aria-hidden>
                  {item.symbol}
                </span>
              )}
              <span>{item.label}</span>
              {item.detail && <small aria-hidden>{item.detail}</small>}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

// A long list is expensive to mount once per rule. Keep the selected value
// visible and progressively load matches as the author browses or types.
function VariableLookup({ label, value, options, change, style }: SelectProps) {
  const t = useT()
  const [query, search] = useState<string | null>(null)
  const [limit, show] = useState(48)
  const [open, toggle] = useState(false)
  const selected = options.find((o) => o.id === value)
  const items = useMemo(() => {
    if (!open) return selected ? [selected] : []
    const term = query?.trim().toLocaleLowerCase() ?? ""
    const create = options.find((o) => o.id === "+")
    const rows = options
      .filter((o) => o.id !== "+" && o.label.toLocaleLowerCase().includes(term))
      .slice(0, limit)
    if (!term && selected && !rows.includes(selected)) rows.unshift(selected)
    if (create) term ? rows.push(create) : rows.unshift(create)
    return rows
  }, [options, selected, limit, query, open])
  return (
    <ComboBox
      aria-label={label}
      className={"rule-lookup " + style}
      fullWidth
      value={value}
      // Changing back to the selected label on Escape must not immediately
      // reopen the popover as if the author had entered a new search.
      menuTrigger={query === null ? "manual" : "input"}
      inputValue={query ?? selected?.label ?? ""}
      onInputChange={(text) => {
        search(text)
        show(48)
      }}
      allowsEmptyCollection
      items={items}
      onChange={(key) => {
        search(null)
        if (key !== null && key !== value) change(String(key))
      }}
      onOpenChange={(next) => {
        toggle(next)
        if (!next) {
          search(null)
          show(48)
        }
      }}
    >
      <ComboBox.InputGroup>
        <LookupInput autoComplete="off" title={selected?.label} />
        <ComboBox.Trigger>
          <ChevronDown size={14} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover
        className="rule-options"
        onScrollCapture={(e) => {
          const node = e.target as HTMLElement
          if (node.scrollTop + node.clientHeight >= node.scrollHeight - 48)
            show((n) => Math.min(options.length, n + 48))
        }}
      >
        <ListBox<Option> renderEmptyState={() => t("noResults")}>
          {(item) => (
            <ListBox.Item id={item.id} textValue={item.label}>
              <span>{item.label}</span>
              {item.detail && <small aria-hidden>{item.detail}</small>}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}

type ValueProps = { variable: Variable; label: string; value: number; change: (value: number) => void }
const integer = (text: string) => (/^[+-]?\d+$/.test(text) ? Number(text) : Number.NaN)
const bounds = (message: string, variable: Variable) =>
  message.replace("{min}", String(variable.min)).replace("{max}", String(variable.max))

function IntegerInput({ variable, label, value, change }: ValueProps) {
  const t = useT()
  const hint = useId()
  // Preserve partial input such as a minus sign. Empty and invalid text
  // must never turn into zero or silently reuse the previous valid value.
  const [raw, setRaw] = useState("")
  const text = Object.is(integer(raw), value) ? raw : Number.isFinite(value) ? String(value) : ""
  const invalid = !validValue(variable, value)
  const range =
    Number.isInteger(variable.min) && Number.isInteger(variable.max) && variable.min! < variable.max!
      ? bounds(t("ruleRange"), variable)
      : t("varBounds")
  return (
    <div className="rule-number">
      <Input
        fullWidth
        className="rule-value"
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={invalid ? hint : undefined}
        title={range}
        inputMode="numeric"
        value={text}
        onChange={(event) => {
          setRaw(event.target.value)
          change(integer(event.target.value))
        }}
      />
      {invalid && <small id={hint}>{range}</small>}
    </div>
  )
}

export function VariableValue(props: ValueProps) {
  const t = useT()
  const { variable, label, value, change } = props
  if (variable.kind === "number") return <IntegerInput key={variable.id} {...props} />
  const values = variable.kind === "switch" ? [t("offValue"), t("onValue")] : (variable.options ?? [])
  return (
    <RuleSelect
      style="rule-value"
      label={label}
      value={String(value)}
      options={values.map((label, index) => ({ id: String(index), label }))}
      change={(id) => change(Number(id))}
    />
  )
}

const limit = 32
const empty: ChoiceLogic = { mode: "all", tests: [], effects: [] }
type RuleEditorProps = {
  variables: Variable[]
  logic?: ChoiceLogic
  hasFlag: boolean
  response?: boolean
  change: (logic?: ChoiceLogic) => void
  createVariable?: (created: (variable: Variable) => void) => void
}

export function RuleEditor({
  variables,
  logic = empty,
  hasFlag,
  response,
  change,
  createVariable,
}: RuleEditorProps) {
  const t = useT()
  const editor = useRef<HTMLDivElement>(null)
  const added = useRef<"tests" | "effects" | undefined>(undefined)
  useLayoutEffect(() => {
    if (!added.current) return
    const selector = added.current === "tests" ? ".rule-test" : ".rule-effect"
    const row = editor.current?.querySelectorAll(selector)
    row?.[row.length - 1]?.scrollIntoView({ block: "nearest" })
    added.current = undefined
  }, [logic])
  const create = variables.length < variableLimit ? createVariable : undefined
  const byId = useMemo(() => variableIndex(variables), [variables])
  const written = new Set(logic.effects.map((effect) => effect.variable))
  const available = variables.find((v) => !written.has(v.id))
  const options: Option[] = variables.map((v) => ({
    id: v.id,
    label: v.name,
    detail: v.kind === "switch" ? t("varSwitch") : v.kind === "enum" ? t("varEnum") : v.min + " … " + v.max,
  }))
  if (create) options.push({ id: "+", label: "+ " + t("newVariable") })
  const comparisons: Option[] = [
    { id: "eq", symbol: "=", label: t("ruleEq") },
    { id: "ne", symbol: "≠", label: t("ruleNe") },
    { id: "gt", symbol: ">", label: t("ruleGt") },
    { id: "ge", symbol: "≥", label: t("ruleGe") },
    { id: "lt", symbol: "<", label: t("ruleLt") },
    { id: "le", symbol: "≤", label: t("ruleLe") },
  ]
  const operations = (variable: Variable) => [
    { id: "set", label: t("setValue") },
    ...(variable.kind === "number" ? [{ id: "add", label: t("addValue") }] : []),
    ...(variable.kind === "switch" ? [{ id: "toggle", label: t("toggleValue") }] : []),
  ]
  function update(next: ChoiceLogic) {
    change(next.tests.length || next.effects.length ? next : undefined)
  }
  function assign(kind: "tests" | "effects", index: number, variable: Variable) {
    if (kind === "tests") {
      const tests = logic.tests.slice()
      tests[index] = { variable: variable.id, op: "eq", value: variable.initial }
      update({ ...logic, tests })
    } else {
      const effects = logic.effects.slice()
      effects[index] = { variable: variable.id, op: "set", value: variable.initial }
      update({ ...logic, effects })
    }
  }
  function add(kind: "tests" | "effects") {
    const first = kind === "tests" ? variables[0] : available
    const append = (variable: Variable) => {
      added.current = kind
      assign(kind, logic[kind].length, variable)
    }
    return (
      <Button
        variant="tertiary"
        size="sm"
        aria-label={t(kind === "tests" ? "addTest" : "addEffect")}
        isDisabled={logic[kind].length >= limit || (!first && !create)}
        onPress={() => (first ? append(first) : create?.(append))}
      >
        <Plus />
        {t(kind === "tests" ? "addTest" : "addEffect")}
        {logic[kind].length >= limit && " · " + limit + "/" + limit}
      </Button>
    )
  }
  function row(kind: "tests" | "effects", rule: RuleTest | RuleEffect, index: number) {
    const test = kind === "tests"
    const variable = byId.get(rule.variable)
    const suffix = " · " + t(kind) + " " + (index + 1)
    const remove = () => update({ ...logic, [kind]: logic[kind].filter((_, i) => i !== index) })
    const patch = (fields: Partial<RuleTest> | Partial<RuleEffect>) =>
      update({ ...logic, [kind]: logic[kind].map((r, i) => (i === index ? { ...r, ...fields } : r)) })
    const delta = rule.op === "add"
    const VariableControl = variables.length > 32 ? VariableLookup : RuleSelect
    return (
      <div key={index} className={"rule-row " + (test ? "rule-test" : "rule-effect")}>
        <VariableControl
          style="rule-variable"
          label={t("ruleVariable") + suffix}
          value={rule.variable}
          options={test ? options : options.filter((o) => o.id === rule.variable || !written.has(o.id))}
          change={(id) => {
            const replace = (v: Variable) => assign(kind, index, v)
            if (id === "+") create?.(replace)
            else replace(byId.get(id)!)
          }}
        />
        {variable && (
          <>
            <RuleSelect
              style="rule-operator"
              label={t(test ? "ruleComparison" : "ruleOperation") + suffix}
              value={rule.op}
              options={
                test
                  ? variable.kind === "number"
                    ? comparisons
                    : comparisons.slice(0, 2)
                  : operations(variable)
              }
              change={(op) => {
                if (test) patch({ op: op as RuleTest["op"] })
                else
                  patch({
                    op: op as RuleEffect["op"],
                    value: op === "toggle" ? 0 : op === "add" ? 1 : variable.initial,
                  })
              }}
            />
            {rule.op !== "toggle" && (
              <VariableValue
                key={rule.variable + "/" + rule.op}
                label={t("castValue") + suffix}
                variable={delta ? { ...variable, min: -valueLimit, max: valueLimit } : variable}
                value={rule.value}
                change={(value) => patch({ value })}
              />
            )}
          </>
        )}
        <Icon label={t("delete") + suffix} run={remove}>
          <X />
        </Icon>
        {variable && delta && <small>{bounds(t("ruleClamp"), variable)}</small>}
      </div>
    )
  }
  if (!variables.length && !logic.tests.length && !logic.effects.length) {
    return (
      create && (
        <div className="rule-editor rule-intro">
          <small>{t("ruleIntro")}</small>
          {add("tests")}
          {add("effects")}
        </div>
      )
    )
  }
  return (
    <div className="rule-editor" ref={editor}>
      <section>
        <div className="rule-head">
          <h3>{t("tests")}</h3>
          {!!logic.tests.length && (
            <RuleSelect
              label={t("ruleMatch")}
              style="rule-mode"
              options={[
                { id: "all", label: t("allTests") },
                { id: "any", label: t("anyTests") },
              ]}
              value={logic.mode}
              change={(mode) => update({ ...logic, mode: mode as ChoiceLogic["mode"] })}
            />
          )}
          {add("tests")}
        </div>
        {logic.tests.map((test, i) => row("tests", test, i))}
        {hasFlag && !!logic.tests.length && <small>{t("ruleBoth")}</small>}
      </section>
      <section>
        <div className="rule-head">
          <h3>{t("effects")}</h3>
          {add("effects")}
        </div>
        {logic.effects.map((effect, i) => row("effects", effect, i))}
        {!available && <small>{t(response ? "rsUnique" : "ruleUnique")}</small>}
      </section>
    </div>
  )
}
