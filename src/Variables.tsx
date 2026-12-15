import { useVisibleRecord } from "./useNavigation"
import { WorldReferences } from "./WorldLinks"
import { worldBacklinks } from "./worldModel"
import { useLayoutEffect, useMemo, useRef, useState, type ComponentProps } from "react"
import { Button, Input, Label, Table, Pagination, TextField } from "@heroui/react"
import {
  ArrowUpRight,
  ChevronDown,
  Copy,
  Hash,
  ListFilter,
  ListOrdered,
  Pencil,
  Plus,
  Search,
  ToggleLeft,
  Trash2,
  Variable as SymbolIcon,
  X,
} from "lucide-react"
import { type Choice, type Project, type Variable, number, sceneLabel, uid } from "./model"
import { Field, Icon, Menu, Picker, Popup } from "./ui"
import { useT, type Key } from "./i18n"
import { ChoiceDialog } from "./dialogs"
import { VariableValue } from "./RuleEditor"
import {
  types,
  effectLabel,
  testLabel,
  storeVariable,
  removeVariable,
  variableProblem,
  usageIndex,
  variableLimit,
  valueLabel,
  valueLimit,
  type Usage,
} from "./stateModel"
import "./variables.css"

const symbols = { switch: ToggleLeft, number: Hash, enum: ListOrdered }
const fresh = (id: string, name: string, description: string, kind: Variable["kind"]): Variable => {
  const base = { id, name, description, kind, initial: 0 }
  if (kind === "number") return { ...base, min: 0, max: 100 }
  if (kind === "enum") return { ...base, options: ["", ""] }
  return base
}
function IntegerField({
  label,
  value,
  update,
}: {
  label: string
  value: number
  update: (n: number) => void
}) {
  const [text, set] = useState(String(value))
  return (
    <TextField
      fullWidth
      value={text}
      onChange={(s) => {
        set(s)
        update(/^-?\d+$/.test(s) ? Number(s) : NaN)
      }}
      isInvalid={!Number.isInteger(value) || Math.abs(value) > valueLimit}
    >
      <Label>{label}</Label>
      <Input inputMode="numeric" maxLength={9} />
    </TextField>
  )
}
export function VariableDialog({
  project,
  original,
  copy,
  close,
  save,
}: {
  project: Project
  original?: Variable
  copy?: Variable
  close: () => void
  save: (v: Variable) => void
}) {
  const t = useT()
  const [draft, set] = useState<Variable>(
    () =>
      original ??
      (copy
        ? { ...copy, id: uid(), name: copy.name + " – " + t("copyTitle") }
        : fresh(uid(), "", "", "number")),
  )
  const patch = (p: Partial<Variable>) => set({ ...draft, ...p })
  const refs = useMemo(
    () => (original ? (usageIndex(project).get(original.id) ?? []) : []),
    [project, original],
  )
  const problem = variableProblem(project.variables ?? [], draft, refs)
  const responseCount = refs.filter((ref) => "variant" in ref).length
  const options = draft.options ?? []
  const canChoose = draft.kind !== "enum" || options.every((s) => s.trim())
  const disabled = !!problem || !canChoose
  const editing = !!original
  const atLimit = !editing && (project.variables?.length ?? 0) >= variableLimit
  if (atLimit)
    return (
      <Popup title={t("newVariable")} close={close}>
        {t("varLimit")}
      </Popup>
    )
  return (
    <Popup
      title={t(editing ? "varEdit" : "newVariable")}
      close={close}
      button={t(editing ? "save" : "create")}
      disabled={disabled}
      submit={() => {
        if (!disabled) save(draft)
      }}
    >
      <Field label={t("name")} required focus value={draft.name} change={(name) => patch({ name })} />
      <div className="var-pair">
        {refs.length ? (
          <div className="var-type-readonly">
            <Label>{t("type")}</Label>
            <span>{t(types[draft.kind])}</span>
          </div>
        ) : (
          <Picker
            label={t("type")}
            value={draft.kind}
            options={{ number: t("varNumber"), switch: t("varSwitch"), enum: t("varEnum") }}
            change={(v) => {
              if (v !== draft.kind) set(fresh(draft.id, draft.name, draft.description, v as Variable["kind"]))
            }}
          />
        )}
        {draft.kind !== "enum" && (
          <div className="var-default">
            <Label>{t("initialValue")}</Label>
            <VariableValue
              key={draft.kind}
              variable={draft}
              label={t("initialValue")}
              value={draft.initial}
              change={(initial) => patch({ initial })}
            />
          </div>
        )}
      </div>
      {draft.kind === "number" && (
        <div className="var-pair">
          <IntegerField label={t("varMinimum")} value={draft.min!} update={(min) => patch({ min })} />
          <IntegerField label={t("varMaximum")} value={draft.max!} update={(max) => patch({ max })} />
        </div>
      )}
      {draft.kind === "enum" && (
        <>
          <div className="var-enum">
            <div className="row spread">
              <Label>{t("varOptions")}</Label>
              <Button
                size="sm"
                variant="tertiary"
                isDisabled={options.length >= 64}
                onPress={() => patch({ options: [...options, ""] })}
              >
                <Plus />
                {t("add")}
              </Button>
            </div>
            {options.map((option, i) => (
              <div className="row" key={i}>
                <span>{number(i)}</span>
                <Input
                  aria-label={t("varOption") + " " + (i + 1)}
                  value={option}
                  maxLength={240}
                  onChange={(e) => patch({ options: options.map((s, k) => (k === i ? e.target.value : s)) })}
                />
                <Icon
                  label={t("delete") + " · " + t("varOption") + " " + (i + 1)}
                  disabled={options.length <= 2 || (!!refs.length && i !== options.length - 1)}
                  run={() =>
                    patch({
                      options: options.filter((_, k) => k !== i),
                      initial:
                        draft.initial === i ? 0 : draft.initial > i ? draft.initial - 1 : draft.initial,
                    })
                  }
                >
                  <X />
                </Icon>
              </div>
            ))}
          </div>
          {canChoose && (
            <div className="var-default">
              <Label>{t("initialValue")}</Label>
              <VariableValue
                variable={draft}
                label={t("initialValue")}
                value={draft.initial}
                change={(initial) => patch({ initial })}
              />
            </div>
          )}
        </>
      )}
      {problem && draft.name.trim() && canChoose && <small role="alert">{t(problem)}</small>}
      <Field
        label={t("description")}
        multi
        value={draft.description}
        change={(description) => patch({ description })}
      />
      {!!refs.length && (
        <small>
          {t("varUsage")}
          {refs.length > responseCount &&
            " · " + (refs.length - responseCount) + " " + t("choices").toLocaleLowerCase()}
          {responseCount > 0 && " · " + responseCount + " " + t("rsVariants").toLocaleLowerCase()}
        </small>
      )}
    </Popup>
  )
}

// A variable created inside a choice is part of the same undoable edit.
// Cancelling or deleting the choice discards its uncommitted declarations.
export function ChoiceWithVariables({
  save,
  project,
  ...props
}: Omit<ComponentProps<typeof ChoiceDialog>, "save" | "createVariable" | "originalProject"> & {
  save: (c: Choice | null, created: Project["scenes"][number] | undefined, base: Project) => void
}) {
  const [added, setAdded] = useState<Variable[]>([])
  const [create, show] = useState<{ created: (v: Variable) => void }>()
  const base = added.length ? { ...project, variables: [...(project.variables ?? []), ...added] } : project
  return (
    <>
      <ChoiceDialog
        {...props}
        project={base}
        originalProject={project}
        createVariable={(created) => show({ created })}
        save={(c, scene) => save(c, scene, c ? base : project)}
      />
      {create && (
        <VariableDialog
          project={base}
          close={() => show(undefined)}
          save={(v) => {
            const next = storeVariable(base, v)
            if (next === base) throw { code: "invalid" }
            const normalized = next.variables!.at(-1)!
            setAdded([...added, normalized])
            create.created(normalized)
            show(undefined)
          }}
        />
      )}
    </>
  )
}

type Props = {
  project: Project
  change: (next: Project) => void
  go: (id: string) => void
  edit: (scene: string, c: Choice) => void
  response?: (eventId: string, variantId: string) => void
  selected: string
  select: (id: string) => void
}
type Form = { mode: "new" } | { mode: "edit" | "copy" | "delete"; item: Variable }
const cols = ["name", "type", "initialValue", "varDomain", "tests", "effects"] as const
const filters = [
  "all",
  "varSwitch",
  "varNumber",
  "varEnum",
  "varNoTests",
  "varNoEffects",
  "varUnused",
] as const
type SortKey = (typeof cols)[number]
type Sort = { column: SortKey; direction: "ascending" | "descending" }
const pageSize = 80

function Inspector({
  v,
  refs,
  worldCount,
  go,
  edit,
  response,
  form,
  close,
}: {
  v: Variable
  refs: Usage[]
  worldCount: number
  go: Props["go"]
  edit: Props["edit"]
  response: Props["response"]
  form: (d: Form) => void
  close: () => void
}) {
  const t = useT()
  const [limit, more] = useState(40)
  const [query, filter] = useState("")
  const Symbol = symbols[v.kind]
  const q = query.toLocaleLowerCase()
  const searchLabel = t(refs.some((ref) => "event" in ref) ? "worldFindLink" : "filterScenes")
  const matches = refs.filter((ref) => {
    if (!q) return true
    const labels =
      "choice" in ref
        ? [ref.scene.title, ref.choice.label, ref.choice.id]
        : [ref.event.key, ref.event.id, ref.variant.id, ...ref.variant.lineIds]
    return labels.some((s) => s.toLocaleLowerCase().includes(q))
  })
  return (
    <aside className="variable-inspector">
      <div className="row var-inspector-tools">
        <Symbol size={15} />
        <span>{t(types[v.kind])}</span>
        <span className="spacer" />
        <Icon label={t("varEdit")} run={() => form({ mode: "edit", item: v })}>
          <Pencil />
        </Icon>
        <Icon label={t("duplicate")} run={() => form({ mode: "copy", item: v })}>
          <Copy />
        </Icon>
        <Icon label={t("delete")} run={() => form({ mode: "delete", item: v })}>
          <Trash2 />
        </Icon>
        <Icon label={t("close")} className="var-close" run={close}>
          <X />
        </Icon>
      </div>
      <h2>{v.name}</h2>
      {v.description && <p>{v.description}</p>}
      <section>
        <h3>{t("initialValue")}</h3>
        <strong>{valueLabel(v, v.initial, t)}</strong>
        <h3>{t("varDomain")}</h3>
        {v.kind === "number" ? (
          <span>
            {v.min} … {v.max}
          </span>
        ) : (
          <div className="var-values">
            {(v.options ?? [t("offValue"), t("onValue")]).map((s, i) => (
              <span data-default={i === v.initial} key={i}>
                {s}
              </span>
            ))}
          </div>
        )}
      </section>
      <section>
        <h3>
          {t("varUsage")} · {refs.length + worldCount}
        </h3>
        {!refs.length && !worldCount && <p>{t("varUnused")}</p>}
        {refs.length > 7 && (
          <Input
            aria-label={searchLabel}
            placeholder={searchLabel}
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
        )}
        {matches.slice(0, limit).map((ref) => {
          const label =
            "choice" in ref
              ? ref.choice.label || t("continue")
              : ref.event.key + " · " + t("rsVariant") + " " + (ref.index + 1)
          return (
            <div
              key={"choice" in ref ? "choice:" + ref.choice.id : "response:" + ref.variant.id}
              className="variable-ref"
            >
              {"choice" in ref ? (
                <Button size="sm" variant="ghost" onPress={() => go(ref.scene.id)}>
                  <small>{sceneLabel(ref.scene, ref.index)}</small>
                  <span className="ellipsis">{ref.scene.title}</span>
                  <ArrowUpRight />
                </Button>
              ) : (
                <small>{t("rsTitle")}</small>
              )}
              <Button
                variant="tertiary"
                size="sm"
                aria-label={t("choice" in ref ? "editChoice" : "rsTitle") + " · " + label}
                isDisabled={"variant" in ref && !response}
                onPress={() =>
                  "choice" in ref ? edit(ref.scene.id, ref.choice) : response?.(ref.event.id, ref.variant.id)
                }
              >
                <span className="row">
                  <span className="ellipsis">{label}</span>
                  {"choice" in ref ? <Pencil /> : <ArrowUpRight />}
                </span>
                {ref.tests.map((r, i) => (
                  <small key={"r" + i}>
                    {t("condition")} · {testLabel(v, r, t)}
                  </small>
                ))}
                {ref.effects.map((e, i) => (
                  <small key={"e" + i}>
                    {t("effect")} · {effectLabel(v, e, t)}
                  </small>
                ))}
              </Button>
            </div>
          )
        })}
        {refs.length > 0 && !matches.length && <p>{t("noResults")}</p>}
        {matches.length > limit && (
          <Button size="sm" variant="secondary" onPress={() => more(limit + 40)}>
            + {Math.min(40, matches.length - limit)}
          </Button>
        )}
      </section>
      <WorldReferences kind="variable" id={v.id} key={v.id} />
    </aside>
  )
}

export function Variables({ project, change, go, edit, response, selected, select }: Props) {
  const t = useT()
  const [form, show] = useState<Form>()
  const [query, search] = useState("")
  const [filter, setFilter] = useState<Key>("all")
  const [sort, order] = useState<Sort>({ column: "name", direction: "ascending" })
  const [visible, reveal] = useState(!!selected)
  const table = useRef<HTMLDivElement>(null)
  const refs = useMemo(() => usageIndex(project), [project])
  const linked = useMemo(() => worldBacklinks(project.world?.entries ?? []), [project.world])
  const worldCount = (id: string) => linked.get("variable:" + id)?.length ?? 0
  const all = project.variables ?? []
  const rows = all
    .map((v) => {
      const uses = refs.get(v.id) ?? []
      const domain =
        v.kind === "number"
          ? v.min + " … " + v.max
          : (v.options?.join(" · ") ?? t("offValue") + " · " + t("onValue"))
      return {
        v,
        name: v.name,
        type: t(types[v.kind]),
        initialValue: valueLabel(v, v.initial, t),
        varDomain: domain,
        tests: uses.reduce((n, u) => n + u.tests.length, 0),
        effects: uses.reduce((n, u) => n + u.effects.length, 0),
      }
    })
    .filter((r) => {
      const match =
        filter === "all" ||
        types[r.v.kind] === filter ||
        (filter === "varUnused" && !r.tests && !r.effects && !worldCount(r.v.id)) ||
        (filter === "varNoEffects" && !r.effects) ||
        (filter === "varNoTests" && !r.tests)
      const q = query.toLocaleLowerCase().trim()
      return (
        match &&
        (!q ||
          [r.name, r.v.description, r.varDomain, r.type, r.v.id].some((s) =>
            s.toLocaleLowerCase().includes(q),
          ))
      )
    })
    .sort((a, b) => {
      const x = a[sort.column],
        y = b[sort.column]
      const diff =
        sort.column === "initialValue" && a.v.kind === "number" && b.v.kind === "number"
          ? a.v.initial - b.v.initial
          : String(x).localeCompare(String(y), undefined, { numeric: true, sensitivity: "base" })
      return (sort.direction === "ascending" ? 1 : -1) * diff
    })
  const [page, turn] = useState(() =>
    Math.max(0, Math.floor(rows.findIndex((row) => row.v.id === selected) / pageSize)),
  )
  useLayoutEffect(() => {
    if (selected) table.current?.querySelector("[data-current=true]")?.scrollIntoView({ block: "nearest" })
  }, [selected])
  const last = Math.max(0, Math.ceil(rows.length / pageSize) - 1),
    index = Math.min(page, last),
    start = index * pageSize
  const subset = rows.slice(start, start + pageSize)
  const current = subset.find((r) => r.v.id === selected)?.v ?? subset[0]?.v
  useVisibleRecord("variables", "variable", current?.id)
  const choose = (id: string) => {
    select(id)
    reveal(true)
  }
  const reset = () => {
    turn(0)
    reveal(false)
    table.current?.scrollTo(0, 0)
  }
  const close = () => show(undefined)
  return (
    <section className="variables-view">
      <div className="row variable-bar">
        <Button size="sm" variant="secondary" onPress={() => show({ mode: "new" })}>
          <Plus />
          {t("newVariable")}
        </Button>
        <span className="spacer" />
        <Menu
          style="variable-filter"
          label={t("filter")}
          select={(key) => {
            setFilter(key as Key)
            reset()
          }}
          items={filters.map((id) => ({ id, label: t(id) }))}
        >
          <ListFilter />
          {t(filter)}
          <ChevronDown />
        </Menu>
        <div className="search row">
          <Search size={14} />
          <Input
            placeholder={t("varFind")}
            aria-label={t("varFind")}
            value={query}
            onChange={(e) => {
              search(e.target.value)
              reset()
            }}
          />
          {query && (
            <Icon
              label={t("clear")}
              run={() => {
                search("")
                reset()
              }}
            >
              <X />
            </Icon>
          )}
        </div>
      </div>
      {!all.length ? (
        <div className="variables-empty">
          <SymbolIcon size={34} />
          <h2>{t("variables")}</h2>
          <p>{t("varIntro")}</p>
          <Button size="sm" variant="primary" onPress={() => show({ mode: "new" })}>
            <Plus />
            {t("create")}
          </Button>
        </div>
      ) : (
        <div className="variables-layout">
          <Table variant="secondary" className="variable-table">
            <Table.ScrollContainer ref={table}>
              <Table.Content
                key={start}
                aria-label={t("variables")}
                sortDescriptor={sort}
                onRowAction={(id) => choose(String(id))}
                onSortChange={(s) => {
                  order(s as Sort)
                  reset()
                }}
              >
                <Table.Header>
                  {cols.map((key) => (
                    <Table.Column id={key} key={key} isRowHeader={key === "name"} allowsSorting>
                      {({ sortDirection }) => (
                        <Table.SortableColumnHeader sortDirection={sortDirection}>
                          {t(key)}
                        </Table.SortableColumnHeader>
                      )}
                    </Table.Column>
                  ))}
                </Table.Header>
                <Table.Body renderEmptyState={() => <p className="var-no-match">{t("noResults")}</p>}>
                  {subset.map((r) => {
                    const Symbol = symbols[r.v.kind]
                    return (
                      <Table.Row
                        id={r.v.id}
                        key={r.v.id}
                        textValue={r.name}
                        data-current={current?.id === r.v.id}
                      >
                        <Table.Cell>
                          <Button variant="ghost" size="sm" onPress={() => choose(r.v.id)}>
                            <Symbol />
                            <span className="ellipsis" title={r.name}>
                              {r.name}
                            </span>
                          </Button>
                        </Table.Cell>
                        <Table.Cell>{r.type}</Table.Cell>
                        <Table.Cell>
                          <span className="ellipsis" title={r.initialValue}>
                            {r.initialValue}
                          </span>
                        </Table.Cell>
                        <Table.Cell>
                          <span className="ellipsis" title={r.varDomain}>
                            {r.varDomain}
                          </span>
                        </Table.Cell>
                        <Table.Cell>{r.tests}</Table.Cell>
                        <Table.Cell>{r.effects}</Table.Cell>
                      </Table.Row>
                    )
                  })}
                </Table.Body>
              </Table.Content>
            </Table.ScrollContainer>
            <Table.Footer>
              <span>
                {t("variables")} · {all.length}
              </span>
              <Pagination size="sm" aria-label={t("variables")}>
                <Pagination.Summary>
                  {rows.length ? start + 1 : 0}–{start + subset.length} / {rows.length}
                </Pagination.Summary>
                <Pagination.Content>
                  <Pagination.Item>
                    <Pagination.Previous
                      isDisabled={!index}
                      aria-label={t("previous")}
                      onPress={() => turn(index - 1)}
                    >
                      <Pagination.PreviousIcon />
                    </Pagination.Previous>
                  </Pagination.Item>
                  <Pagination.Item>
                    <Pagination.Next
                      isDisabled={index === last}
                      aria-label={t("next")}
                      onPress={() => turn(index + 1)}
                    >
                      <Pagination.NextIcon />
                    </Pagination.Next>
                  </Pagination.Item>
                </Pagination.Content>
              </Pagination>
            </Table.Footer>
          </Table>
          {current && (
            <div className="variable-side" data-open={visible}>
              <Inspector
                key={current.id}
                v={current}
                refs={refs.get(current.id) ?? []}
                worldCount={worldCount(current.id)}
                go={go}
                edit={edit}
                response={response}
                form={show}
                close={() => reveal(false)}
              />
            </div>
          )}
        </div>
      )}
      {form &&
        (form.mode === "delete" ? (
          refs.has(form.item.id) ? (
            <Popup title={form.item.name} close={close}>
              {t("varInUse")}
            </Popup>
          ) : (
            <Popup
              title={t("varDelete")}
              close={close}
              danger
              button={t("delete")}
              submit={() => {
                change(removeVariable(project, form.item.id))
                close()
                reveal(false)
              }}
            >
              {form.item.name}
              {!!worldCount(form.item.id) && (
                <p>
                  {t("world")} · {t("worldLinks")} ({worldCount(form.item.id)})<br />
                  {t("removeReference")}
                </p>
              )}
            </Popup>
          )
        ) : (
          <VariableDialog
            project={project}
            original={form.mode === "edit" ? form.item : undefined}
            copy={form.mode === "copy" ? form.item : undefined}
            close={close}
            save={(v) => {
              const next = storeVariable(project, v)
              if (next === project) throw { code: "invalid" }
              change(next)
              setFilter("all")
              search("")
              choose(v.id)
              const sorted = [...next.variables!].sort((a, b) =>
                a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
              )
              order({ column: "name", direction: "ascending" })
              turn(Math.floor(sorted.findIndex((o) => o.id === v.id) / pageSize))
              close()
              requestAnimationFrame(() =>
                table.current?.querySelector("[data-current=true]")?.scrollIntoView({ block: "nearest" }),
              )
            }}
          />
        ))}
    </section>
  )
}
