import { useId, useLayoutEffect, useMemo, useRef, useState } from "react"
import {
  Button,
  ColorField,
  ColorSwatchPicker,
  Input,
  ListBox,
  Select,
  TextArea,
  ToggleButton,
  ToggleButtonGroup,
} from "@heroui/react"
import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, LockKeyhole, Plus, Trash2 } from "lucide-react"
import { useT, type Key, type Translate } from "./i18n"
import {
  move,
  palette,
  uid,
  type Project,
  type WorldEntry,
  type WorldField,
  type WorldTemplate,
} from "./model"
import { Field, Icon, Picker, Popup } from "./ui"
import { templateProblem } from "./worldModel"
import "./world-templates.css"

type Preset = "wtBlank" | "wtOrganization" | "wtObject" | "wtEvent" | "wtConcept"
type Kind = WorldField["kind"]
type Option = { id: string; name: string }
const kinds: Record<Kind, Key> = {
  text: "text",
  paragraph: "wtParagraph",
  number: "varNumber",
  switch: "varSwitch",
  list: "varEnum",
}
const presets: Record<Preset, [Key, Kind][]> = {
  wtBlank: [],
  wtOrganization: [
    ["wtHeadquarters", "text"],
    ["wtLeader", "text"],
    ["wtMission", "paragraph"],
    ["wtAgenda", "paragraph"],
    ["wtActive", "switch"],
  ],
  wtObject: [
    ["wtOwner", "text"],
    ["location", "text"],
    ["wtOrigin", "paragraph"],
    ["wtQuantity", "number"],
    ["wtCondition", "list"],
  ],
  wtEvent: [
    ["wtDate", "text"],
    ["location", "text"],
    ["wtParticipants", "paragraph"],
    ["wtConsequences", "paragraph"],
    ["wtConfirmed", "switch"],
  ],
  wtConcept: [
    ["wtDefinition", "paragraph"],
    ["wtRules", "paragraph"],
    ["wtLimits", "paragraph"],
    ["wtExceptions", "paragraph"],
  ],
}
const option = (name = "") => ({ id: uid(), name })
const normalize = (name: string) => name.trim().toLowerCase()
function presetTemplate(project: Project, preset: Preset, t: Translate): WorldTemplate {
  const templates = project.world?.templates ?? []
  const names = new Set(templates.map((item) => normalize(item.name)))
  let name = preset === "wtBlank" ? "" : t(preset)
  for (let i = 2; name && names.has(normalize(name)); i++) name = t(preset) + " " + i
  const fields = presets[preset].map(([key, kind]) => {
    const field: WorldField = { id: uid(), name: t(key), kind }
    if (kind === "list")
      field.options = [option(t("wtIntact")), option(t("wtDamaged")), option(t("wtDestroyed"))]
    return field
  })
  return { id: uid(), name, color: palette[templates.length % palette.length], fields }
}

function ChoiceField({
  label,
  options,
  value,
  disabled,
  change,
}: {
  label: string
  options: Option[]
  value: string
  disabled?: boolean
  change: (id: string) => void
}) {
  return (
    <Select
      fullWidth
      aria-label={label}
      value={value}
      isDisabled={disabled}
      onChange={(id) => {
        if (id !== null) change(String(id))
      }}
    >
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator>
          <ChevronDown />
        </Select.Indicator>
      </Select.Trigger>
      <Select.Popover className="wt-popover">
        <ListBox<Option> items={options}>
          {(item) => (
            <ListBox.Item id={item.id} textValue={item.name}>
              {item.name}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

function RowTools({
  label,
  index,
  length,
  shift,
  remove,
  locked,
  minimum = 0,
}: {
  label: string
  index: number
  length: number
  shift: (delta: number) => void
  remove: () => void
  locked: boolean
  minimum?: number
}) {
  const t = useT()
  return (
    <div className="wt-tools">
      <Icon label={t("up") + " · " + label} disabled={!index} run={() => shift(-1)}>
        <ArrowUp />
      </Icon>
      <Icon label={t("down") + " · " + label} disabled={index === length - 1} run={() => shift(1)}>
        <ArrowDown />
      </Icon>
      <Icon label={t("delete") + " · " + label} disabled={locked || length <= minimum} run={remove}>
        {locked ? <LockKeyhole /> : <Trash2 />}
      </Icon>
    </div>
  )
}

function duplicates(rows: Option[]) {
  const seen = new Set<string>(),
    repeated = new Set<string>()
  for (const row of rows) {
    const name = normalize(row.name)
    if (seen.has(name)) repeated.add(name)
    seen.add(name)
  }
  return repeated
}

function ListItems({
  field,
  values,
  change,
}: {
  field: WorldField
  values?: Set<unknown>
  change: (options: Option[]) => void
}) {
  const t = useT()
  const items = field.options ?? []
  const repeated = duplicates(items)
  const [focus, setFocus] = useState("")
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    list.current?.scrollIntoView({ block: "nearest" })
  }, [])
  return (
    <div className="wt-items" ref={list}>
      {items.map((item, i) => {
        const label = t("varOption") + " " + (i + 1)
        return (
          <div key={item.id} className="wt-item">
            <Input
              fullWidth
              autoFocus={focus === item.id}
              aria-label={label}
              aria-invalid={!item.name.trim() || repeated.has(normalize(item.name))}
              placeholder={label}
              value={item.name}
              maxLength={240}
              onChange={(e) => change(items.map((o) => (o === item ? { ...o, name: e.target.value } : o)))}
            />
            <RowTools
              label={label}
              index={i}
              length={items.length}
              minimum={2}
              locked={!!values?.has(item.id)}
              shift={(delta) => change(move(items, i, delta))}
              remove={() => change(items.filter((o) => o !== item))}
            />
          </div>
        )
      })}
      <Button
        variant="ghost"
        size="sm"
        isDisabled={items.length >= 64}
        onPress={() => {
          const added = option()
          setFocus(added.id)
          change([...items, added])
        }}
      >
        <Plus />
        {t("wtAddItem")}
      </Button>
    </div>
  )
}

export function WorldTemplateDialog({
  project,
  original,
  close,
  save,
}: {
  project: Project
  original?: WorldTemplate
  close: () => void
  save: (template: WorldTemplate) => void
}) {
  const t = useT()
  // Keep a separate draft for each preset. Exploring another starting
  // point must not discard the author's changes to the first one.
  const [preset, pick] = useState<Preset>("wtBlank")
  const [drafts, setDrafts] = useState<Partial<Record<Preset, WorldTemplate>>>(() => ({
    wtBlank: original ?? presetTemplate(project, "wtBlank", t),
  }))
  const draft = drafts[preset]!
  const patch = (change: Partial<WorldTemplate>) =>
    setDrafts((prev) => ({ ...prev, [preset]: { ...prev[preset]!, ...change } }))
  const [expanded, expand] = useState("")
  const [focus, setFocus] = useState("")
  const savedOptions = useRef(new Map<string, Option[]>())
  const fields = draft.fields
  const changeField = (field: WorldField, next: WorldField) =>
    patch({ fields: fields.map((f) => (f === field ? next : f)) })
  const used = useMemo(() => {
    const result = new Map<string, Set<unknown>>()
    for (const entry of project.world?.entries ?? []) {
      if (entry.templateId !== draft.id) continue
      for (const [id, value] of Object.entries(entry.values)) {
        const values = result.get(id) ?? new Set()
        values.add(value)
        result.set(id, values)
      }
    }
    return result
  }, [project.world?.entries, draft.id])
  const problem = templateProblem(project, draft)
  const repeated = duplicates(fields)
  const types = Object.entries(kinds).map(([id, key]) => ({ id, name: t(key) }))
  return (
    <Popup
      title={t(original ? "wtEdit" : "wtNew")}
      wide
      close={close}
      button={t(original ? "save" : "create")}
      disabled={!!problem}
      submit={() => {
        if (!problem) save(draft)
      }}
    >
      <div className="wt-builder">
        <div className="wt-title">
          {!original && (
            <Picker
              label={t("wtPreset")}
              value={preset}
              options={Object.fromEntries(Object.keys(presets).map((key) => [key, t(key as Preset)]))}
              change={(key) => {
                const next = key as Preset
                if (!drafts[next]) setDrafts({ ...drafts, [next]: presetTemplate(project, next, t) })
                pick(next)
                expand("")
              }}
            />
          )}
          <Field label={t("name")} required focus value={draft.name} change={(name) => patch({ name })} />
        </div>
        <div className="wt-colors">
          <span>{t("color")}</span>
          <ColorSwatchPicker
            aria-label={t("color")}
            value={draft.color}
            onChange={(v) => patch({ color: v.toString("hex") })}
          >
            {[...new Set([...palette, draft.color.toLowerCase()])].map((color) => (
              <ColorSwatchPicker.Item color={color} key={color}>
                <ColorSwatchPicker.Swatch />
                <ColorSwatchPicker.Indicator />
              </ColorSwatchPicker.Item>
            ))}
          </ColorSwatchPicker>
          <ColorField
            aria-label={t("color") + " · HEX"}
            value={draft.color}
            onChange={(v) => {
              if (v) patch({ color: v.toString("hex") })
            }}
          >
            <ColorField.Group>
              <ColorField.Input />
            </ColorField.Group>
          </ColorField>
        </div>
        <div className="wt-head">
          <h3>
            {t("wtFields")} <span>{fields.length} / 64</span>
          </h3>
          <Button
            size="sm"
            variant="tertiary"
            isDisabled={fields.length >= 64}
            onPress={() => {
              const id = uid()
              patch({ fields: [...fields, { id, name: "", kind: "text" }] })
              setFocus(id)
            }}
          >
            <Plus />
            {t("wtAdd")}
          </Button>
        </div>
        {!fields.length && <small>{t("wtNoFields")}</small>}
        {!!used.size && <small>{t("wtProtected")}</small>}
        {fields.map((field, i) => {
          const label = t("wtField") + " " + (i + 1)
          const values = used.get(field.id)
          const open = expanded === field.id
          return (
            <div className="wt-field" key={field.id}>
              <div className="wt-line">
                <Input
                  fullWidth
                  aria-label={label}
                  placeholder={label}
                  maxLength={240}
                  value={field.name}
                  autoFocus={focus === field.id}
                  aria-invalid={!field.name.trim() || repeated.has(normalize(field.name))}
                  onChange={(e) => changeField(field, { ...field, name: e.target.value })}
                />
                <ChoiceField
                  label={t("type") + " " + (i + 1)}
                  options={types}
                  value={field.kind}
                  disabled={!!values}
                  change={(id) => {
                    if (values || id === field.kind) return
                    const kind = id as Kind
                    if (field.options) savedOptions.current.set(field.id, field.options)
                    const next: WorldField = { id: field.id, name: field.name, kind }
                    if (kind === "list") {
                      next.options = savedOptions.current.get(field.id) ?? [option(), option()]
                      expand(field.id)
                    }
                    changeField(field, next)
                  }}
                />
                <RowTools
                  label={label}
                  index={i}
                  length={fields.length}
                  locked={!!values}
                  shift={(delta) => patch({ fields: move(fields, i, delta) })}
                  remove={() => patch({ fields: fields.filter((f) => f !== field) })}
                />
              </div>
              {field.kind === "list" && (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    className="wt-expand"
                    aria-expanded={open}
                    onPress={() => expand(open ? "" : field.id)}
                  >
                    {open ? <ChevronDown /> : <ChevronRight />}
                    {t("varOptions")} · {field.options?.length}
                  </Button>
                  {open && (
                    <ListItems
                      field={field}
                      values={values}
                      change={(options) => changeField(field, { ...field, options })}
                    />
                  )}
                </>
              )}
            </div>
          )
        })}
        {problem && (draft.name.trim() || fields.length > 0 || original) && <p role="alert">{t(problem)}</p>}
      </div>
    </Popup>
  )
}

const numberLimit = 1_000_000_000
function IntegerValue({
  label,
  value,
  commit,
}: {
  label: string
  value?: number
  commit: (value?: number) => void
}) {
  const t = useT()
  const hint = useId()
  const [pending, hold] = useState<string>()
  // Invalid intermediate text is local. A replacement from undo or redo
  // always wins. The containing entry key isolates edits between records.
  useLayoutEffect(() => hold(undefined), [value])
  return (
    <div>
      <Input
        fullWidth
        aria-label={label}
        inputMode="numeric"
        aria-invalid={pending !== undefined}
        aria-describedby={pending !== undefined ? hint : undefined}
        value={pending ?? String(value ?? "")}
        onChange={(event) => {
          const text = event.target.value
          if (!text) {
            hold(undefined)
            commit()
          } else if (/^[+-]?\d+$/.test(text) && Math.abs(Number(text)) <= numberLimit) {
            hold(undefined)
            commit(Number(text))
          } else hold(text)
        }}
        onBlur={() => hold(undefined)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return
          if (event.key === "Escape" && pending !== undefined) {
            event.stopPropagation()
            hold(undefined)
          } else if (event.key === "Enter") {
            event.preventDefault()
            event.currentTarget.blur()
          }
        }}
      />
      {pending !== undefined && (
        <small id={hint}>
          {t("ruleRange").replace("{min}", String(-numberLimit)).replace("{max}", String(numberLimit))}
        </small>
      )}
    </div>
  )
}

export function WorldValues({
  template,
  entry,
  update,
}: {
  template: WorldTemplate
  entry: WorldEntry
  update: (values: WorldEntry["values"]) => void
}) {
  const t = useT()
  if (!template.fields.length) return null
  return (
    <div className="wt-values" key={entry.id}>
      {template.fields.map((field) => {
        const { id, name, kind } = field
        const value = Object.hasOwn(entry.values, id) ? entry.values[id] : undefined
        function commit(next?: string | number | boolean) {
          if (next === value) return
          const values = { ...entry.values, [id]: next ?? "" }
          if (next === undefined) delete values[id]
          update(values)
        }
        return (
          <div className="wt-value" key={id}>
            <span>{name}</span>
            {kind === "number" ? (
              <IntegerValue
                label={name}
                value={typeof value === "number" ? value : undefined}
                commit={commit}
              />
            ) : kind === "switch" ? (
              <ToggleButtonGroup
                aria-label={name}
                selectionMode="single"
                disallowEmptySelection
                selectedKeys={[value === undefined ? "unset" : String(value)]}
                onSelectionChange={(keys) => commit(keys.has("unset") ? undefined : keys.has("true"))}
                size="sm"
              >
                <ToggleButton id="unset">{t("wtUnset")}</ToggleButton>
                <ToggleButton id="true">{t("onValue")}</ToggleButton>
                <ToggleButton id="false">{t("offValue")}</ToggleButton>
              </ToggleButtonGroup>
            ) : kind === "list" ? (
              <ChoiceField
                label={name}
                value={String(value ?? "+")}
                options={[{ id: "+", name: t("wtUnset") }, ...(field.options ?? [])]}
                change={(selected) => commit(selected === "+" ? undefined : selected)}
              />
            ) : kind === "paragraph" ? (
              <TextArea
                rows={3}
                fullWidth
                dir="auto"
                aria-label={name}
                value={String(value ?? "")}
                onChange={(event) => commit(event.target.value || undefined)}
              />
            ) : (
              <Input
                fullWidth
                dir="auto"
                aria-label={name}
                value={String(value ?? "")}
                onChange={(event) => commit(event.target.value || undefined)}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}
