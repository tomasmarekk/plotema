import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react"
import { Button, Checkbox, Input, Label, ListBox, Modal, Select, TextArea, TextField } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  CircleAlert,
  Eraser,
  Hash,
  ListFilter,
  LockKeyhole,
  Plus,
  ToggleLeft,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react"
import { type Key, useT } from "./i18n"
import { type Project, type LineField, type LineValue, move, uid } from "./model"
import { Icon, Popup } from "./ui"
import {
  fieldLimit,
  invalidNames,
  invalidOptions,
  itemLimit,
  lineFieldUsage,
  lineKinds,
  lineValueLabel,
  parseLineValue,
  saveLineFields,
  saveLineValues,
  schemaIssue,
  type FieldUse,
} from "./lineFields.ts"
import "./lineFields.css"

type Props = { project: Project; change: (next: Project) => void; close: () => void }
type Option = { id: string; name: string }
const typeIcons = { text: Type, number: Hash, switch: ToggleLeft, list: ListFilter }
const makeOption = (): Option => ({ id: uid(), name: "" })

function Choose({
  label,
  options,
  value,
  placeholder,
  disabled,
  change,
}: {
  label: string
  options: Option[]
  value?: string
  placeholder?: string
  disabled?: boolean
  change: (id: string) => void
}) {
  return (
    <Select
      fullWidth
      value={value ?? null}
      isDisabled={disabled}
      placeholder={placeholder}
      onChange={(v) => {
        if (v !== null) change(String(v))
      }}
    >
      <Label>{label}</Label>
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator>
          <ChevronDown size={15} />
        </Select.Indicator>
      </Select.Trigger>
      <Select.Popover className="lf-options">
        <ListBox<Option> items={options}>
          {(o) => (
            <ListBox.Item id={o.id} textValue={o.name}>
              {o.name}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </Select.Popover>
    </Select>
  )
}

type Remote = {
  stale: boolean
  busy: boolean
  error?: string
  keep: (value: unknown) => () => void
}

function Sheet({
  remote,
  title,
  fields,
  active,
  select,
  note,
  detail,
  dirty,
  close,
  submit,
  button,
  problem,
  disabled,
  children,
  tools,
  consent,
}: {
  remote?: Remote
  title: string
  fields: LineField[]
  active?: LineField
  select: (id: string) => void
  note: string
  detail: (f: LineField) => { value: string; edited?: boolean; invalid?: boolean }
  dirty: boolean
  close: () => void
  submit: () => void
  button: string
  problem?: Key
  disabled?: boolean
  children: ReactNode
  tools?: ReactNode
  consent?: ReactNode
}) {
  const t = useT(),
    [discard, ask] = useState(false)
  const leave = () => {
    if (remote?.busy) return
    if (dirty) ask(true)
    else close()
  }
  const current = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    current.current?.scrollIntoView({ block: "nearest" })
  }, [active?.id, fields.length])
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={remote?.busy}
      onOpenChange={(v) => {
        if (!v && !discard) leave()
      }}
    >
      <Modal.Container size="lg" placement="center" scroll="inside">
        <Modal.Dialog className="lf-sheet" aria-label={title}>
          <div className="lf-head">
            <Modal.Heading>{title}</Modal.Heading>
            <span>{note}</span>
            <Icon label={t("close")} run={leave} disabled={remote?.busy}>
              <X />
            </Icon>
          </div>
          <div className="lf-panes" inert={remote?.busy}>
            <div className="lf-side">
              {tools}
              <div className="lf-list" role="group" aria-label={t("wtFields")}>
                {fields.map((f, i) => {
                  const TypeIcon = typeIcons[f.kind],
                    row = detail(f)
                  return (
                    <Button
                      key={f.id}
                      variant="ghost"
                      size="sm"
                      ref={f === active ? current : null}
                      aria-pressed={f === active}
                      onPress={() => select(f.id)}
                    >
                      <TypeIcon />
                      <span>
                        <strong className="ellipsis">{f.name.trim() || t("lfField") + " " + (i + 1)}</strong>
                        <small className="ellipsis">{row.value}</small>
                      </span>
                      {row.invalid ? (
                        <CircleAlert aria-label={t("invalid")} />
                      ) : row.edited ? (
                        <i aria-label={t("unsaved")} />
                      ) : null}
                    </Button>
                  )
                })}
              </div>
            </div>
            <section key={active?.id} className="lf-detail">
              {children}
            </section>
          </div>
          <div className="lf-bottom">
            {(problem || remote?.error) && (
              <div role="alert">{problem && !remote?.stale ? t(problem) : remote?.error}</div>
            )}
            {!remote?.stale && consent}
            <div className="lf-actions">
              {remote?.stale ? (
                <Button size="sm" onPress={leave}>
                  {t("latest")}
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="tertiary" onPress={leave} isDisabled={remote?.busy}>
                    {t("cancel")}
                  </Button>
                  <Button
                    size="sm"
                    isDisabled={disabled || !!problem || !dirty || remote?.busy}
                    onPress={submit}
                  >
                    {remote?.busy ? t("saving") : button}
                  </Button>
                </>
              )}
            </div>
          </div>
          {discard && (
            <Popup title={t("unsaved")} close={() => ask(false)} submit={close} button={t("recDrop")} danger>
              <p>{t("lfDiscard")}</p>
            </Popup>
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}

function Tools({
  label,
  index,
  total,
  used,
  shift,
  remove,
  minimum = 0,
}: {
  label: string
  index: number
  total: number
  used: number
  shift: (d: number) => void
  remove: () => void
  minimum?: number
}) {
  const t = useT()
  return (
    <div className="lf-tools">
      {used > 0 && (
        <span aria-label={t("usage") + " " + used} title={t("usage")}>
          {used}
        </span>
      )}
      <Icon label={t("up") + " · " + label} run={() => shift(-1)} disabled={index === 0}>
        <ArrowUp />
      </Icon>
      <Icon label={t("down") + " · " + label} run={() => shift(1)} disabled={index === total - 1}>
        <ArrowDown />
      </Icon>
      <Icon label={t("delete") + " · " + label} run={remove} disabled={used > 0 || total <= minimum}>
        {used ? <LockKeyhole /> : <Trash2 />}
      </Icon>
    </div>
  )
}

export function LineFields({ project, change, close }: Props) {
  const counts = useMemo(() => lineFieldUsage(project).counts, [project])
  return (
    <FieldSchema
      source={project.lineFields}
      counts={counts}
      close={close}
      save={(fields) => {
        const next = saveLineFields(project, fields)
        if (next !== project) {
          change(next)
          close()
        }
      }}
    />
  )
}

export function FieldSchema({
  source,
  counts,
  close,
  save,
  remote,
}: {
  source?: LineField[]
  counts: Map<string, FieldUse>
  close: () => void
  save: (fields: LineField[]) => void
  remote?: Remote
}) {
  const t = useT()
  const [base] = useState(source),
    [fields, edit] = useState(() => base ?? [])
  const [selected, select] = useState(fields[0]?.id),
    [focus, focusItem] = useState("")
  const kept = useRef(new Map<string, Option[]>())
  const dirty = JSON.stringify(fields) !== JSON.stringify(base ?? [])
  const keep = remote?.keep
  useEffect(() => (dirty ? keep?.({ fields }) : undefined), [dirty, fields, keep])
  const active = fields.find((f) => f.id === selected) ?? fields[0],
    index = fields.indexOf(active)
  const use = counts.get(active?.id)
  const options = active?.options ?? [],
    invalid = invalidNames(fields),
    badItems = invalidNames(options)
  const problem = base !== source ? "staleEdit" : schemaIssue(source, fields, counts)
  const update = (patch: Partial<LineField>) =>
    edit(fields.map((f) => (f === active ? { ...f, ...patch } : f)))
  function add() {
    const field: LineField = { id: uid(), kind: "text", name: "" }
    edit([...fields, field])
    select(field.id)
    focusItem(field.id)
  }
  function changeKind(kind: LineField["kind"]) {
    if (use || active.kind === kind) return
    if (active.options) kept.current.set(active.id, active.options)
    update({
      kind,
      options: kind === "list" ? (kept.current.get(active.id) ?? [makeOption(), makeOption()]) : undefined,
    })
  }
  function remove() {
    if (use) return
    edit(fields.filter((f) => f !== active))
    select((fields[index + 1] ?? fields[index - 1])?.id)
  }
  return (
    <Sheet
      title={t("lfManage")}
      note={fields.length + " / " + fieldLimit}
      fields={fields}
      active={active}
      select={select}
      dirty={dirty}
      remote={remote}
      problem={problem}
      close={close}
      button={t("lfSave")}
      submit={() => {
        if (!problem) save(fields)
      }}
      tools={
        <Button
          className="lf-add"
          size="sm"
          variant="secondary"
          onPress={add}
          isDisabled={fields.length >= fieldLimit}
        >
          <Plus />
          {t("wtAdd")}
        </Button>
      }
      detail={(f) => {
        const filled = counts.get(f.id)?.filled
        return {
          value: t(lineKinds[f.kind]) + " · " + (filled ? t("lines") + " " + filled : t("varUnused")),
          invalid: invalid.has(f.id) || invalidOptions(f),
        }
      }}
    >
      {!active ? (
        <div className="lf-empty">
          <ListFilter />
          <p>{t("lfIntro")}</p>
        </div>
      ) : (
        <>
          <div className="lf-row">
            <strong>{t("lfField") + " " + (index + 1)}</strong>
            <Tools
              label={active.name.trim() || t("wtField")}
              index={index}
              total={fields.length}
              used={use?.filled ?? 0}
              shift={(d) => edit(move(fields, index, d))}
              remove={remove}
            />
          </div>
          <TextField
            fullWidth
            autoFocus={focus === active.id}
            value={active.name}
            onChange={(name) => update({ name })}
            isInvalid={invalid.has(active.id)}
          >
            <Label>{t("wtField")}</Label>
            <Input autoComplete="off" />
          </TextField>
          <Choose
            label={t("type")}
            value={active.kind}
            disabled={!!use}
            options={Object.entries(lineKinds).map(([id, key]) => ({ id, name: t(key) }))}
            change={(id) => changeKind(id as LineField["kind"])}
          />
          {use && (
            <p className="lf-hint">
              <LockKeyhole />
              {t("wtProtected")}
            </p>
          )}
          {active.kind === "list" && (
            <>
              <div className="lf-row lf-divider">
                <strong>{t("varOptions")}</strong>
                <small>{options.length + " / " + itemLimit}</small>
              </div>
              {options.map((o, i) => {
                const label = t("varOption") + " " + (i + 1)
                return (
                  <div key={o.id} className="lf-item">
                    <Input
                      fullWidth
                      value={o.name}
                      autoFocus={focus === o.id}
                      placeholder={label}
                      aria-label={label}
                      aria-invalid={badItems.has(o.id)}
                      onChange={(e) =>
                        update({
                          options: options.map((a) => (a === o ? { ...a, name: e.target.value } : a)),
                        })
                      }
                    />
                    <Tools
                      label={label}
                      index={i}
                      total={options.length}
                      minimum={2}
                      used={use?.options.get(o.id) ?? 0}
                      shift={(d) => update({ options: move(options, i, d) })}
                      remove={() => update({ options: options.filter((a) => a !== o) })}
                    />
                  </div>
                )
              })}
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={options.length >= itemLimit}
                onPress={() => {
                  const option = makeOption()
                  focusItem(option.id)
                  update({ options: [...options, option] })
                }}
              >
                <Plus />
                {t("wtAddItem")}
              </Button>
            </>
          )}
        </>
      )}
    </Sheet>
  )
}
type EditProps = Props & { ids: Set<string>; initial?: string; scope?: "dialogue" | "paragraph" }
export function EditLineValues({ project, change, close, ids, initial, scope }: EditProps) {
  const [base] = useState(() => ({ ids: new Set(ids), scenes: project.scenes, fields: project.lineFields }))
  const { counts, total } = useMemo(() => lineFieldUsage(project, base.ids, scope), [project, base, scope])
  const stale =
    base.scenes !== project.scenes ||
    base.fields !== project.lineFields ||
    !total ||
    total !== base.ids.size ||
    ids.size !== total ||
    [...ids].some((id) => !base.ids.has(id))
  return (
    <FieldValues
      fields={project.lineFields ?? []}
      counts={counts}
      total={total}
      initial={initial}
      stale={stale}
      close={close}
      save={(edits) => {
        const next = saveLineValues(project, base.ids, edits, scope)
        if (next !== project) {
          change(next)
          close()
        }
      }}
    />
  )
}

export function FieldValues({
  fields,
  counts,
  total,
  initial,
  stale,
  close,
  save,
  remote,
}: {
  fields: LineField[]
  counts: Map<string, FieldUse>
  total: number
  initial?: string
  stale?: boolean
  close: () => void
  save: (edits: Map<string, LineValue | null>) => void
  remote?: Remote
}) {
  const t = useT()
  const [selected, select] = useState(initial)
  const [drafts, setDrafts] = useState(new Map<string, string | null>()),
    [approved, approve] = useState(false)
  const active = fields.find((f) => f.id === selected) ?? fields[0]
  const edits = new Map<string, LineValue | null>(),
    invalid = new Set<string>()
  let confirm = false
  for (const field of fields) {
    const raw = drafts.get(field.id)
    if (raw === undefined) continue
    const next = parseLineValue(field, raw),
      use = counts.get(field.id)
    if (next === undefined) {
      invalid.add(field.id)
      continue
    }
    if (!use?.mixed && (use?.value ?? null) === next) continue
    edits.set(field.id, next)
    if (total > 1 && use) confirm = true
  }
  const keep = remote?.keep
  useEffect(() => (drafts.size ? keep?.({ drafts: Object.fromEntries(drafts) }) : undefined), [drafts, keep])
  const invalidField = fields.find((f) => invalid.has(f.id))
  const problem = stale
    ? "staleEdit"
    : invalidField?.kind === "number"
      ? "lfInteger"
      : invalidField
        ? "lfTextLimit"
        : undefined
  const label = (field: LineField, value?: LineValue) =>
    value === undefined
      ? t("mergeNone")
      : field.kind === "text" && value === ""
        ? t("lfEmptyText")
        : lineValueLabel(field, value, t)
  function current(field: LineField) {
    const use = counts.get(field.id)
    return use?.mixed ? t("lfMixed") : label(field, use?.value)
  }
  const use = counts.get(active?.id)
  const draft = drafts.get(active?.id)
  const raw = draft !== undefined ? draft : use?.value !== undefined ? String(use.value) : undefined
  function write(value?: string | null) {
    const next = new Map(drafts)
    if (value === undefined) next.delete(active.id)
    else next.set(active.id, value)
    approve(false)
    setDrafts(next)
  }
  return (
    <Sheet
      title={t("lfEdit")}
      remote={remote}
      fields={fields}
      active={active}
      select={select}
      note={t("lines") + " " + total}
      dirty={!!edits.size || !!invalid.size}
      disabled={confirm && !approved}
      problem={problem}
      close={close}
      button={t(total > 1 ? "lfApply" : "save")}
      submit={() => {
        if (!problem && (!confirm || approved)) save(edits)
      }}
      detail={(f) => ({
        value: edits.has(f.id) ? label(f, edits.get(f.id) ?? undefined) : current(f),
        edited: edits.has(f.id),
        invalid: invalid.has(f.id),
      })}
      consent={
        confirm && (
          <Checkbox isSelected={approved} onChange={approve} isDisabled={remote?.busy}>
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <Label>{t("lfOverwrite")}</Label>
            </Checkbox.Content>
          </Checkbox>
        )
      }
    >
      {active && (
        <>
          <div className="lf-row">
            <strong dir="auto">{active.name}</strong>
            <small>{t(lineKinds[active.kind])}</small>
          </div>
          <div className="lf-existing">
            <small>
              {t("lfSaved")} · {use?.filled ?? 0} / {total}
            </small>
            <p dir="auto">{current(active)}</p>
          </div>
          {raw === null ? (
            <p className="lf-hint">
              <Eraser />
              {t("lfClearHint")}
            </p>
          ) : active.kind === "text" || active.kind === "number" ? (
            <TextField fullWidth value={raw ?? ""} onChange={write} isInvalid={invalid.has(active.id)}>
              <Label>{t("castValue")}</Label>
              {active.kind === "text" ? (
                <TextArea dir="auto" rows={4} placeholder={current(active)} />
              ) : (
                <Input placeholder={current(active)} inputMode="numeric" autoComplete="off" />
              )}
            </TextField>
          ) : (
            <Choose
              label={t("castValue")}
              placeholder={current(active)}
              value={raw}
              change={write}
              options={
                active.kind === "list"
                  ? (active.options ?? [])
                  : [
                      { id: "true", name: t("onValue") },
                      { id: "false", name: t("offValue") },
                    ]
              }
            />
          )}
          <div className="lf-row lf-edit-tools">
            <Button size="sm" variant="tertiary" isDisabled={draft === undefined} onPress={() => write()}>
              <Undo2 />
              {t("undo")}
            </Button>
            <Button size="sm" variant="ghost" isDisabled={!use || raw === null} onPress={() => write(null)}>
              <Eraser />
              {t("lfClear")}
            </Button>
          </div>
        </>
      )}
    </Sheet>
  )
}
