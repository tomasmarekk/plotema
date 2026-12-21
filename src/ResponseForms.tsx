import { useMemo, useState } from "react"
import { Button, Input, Label, TextField } from "@heroui/react"
import { ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Plus, Search, X } from "lucide-react"
import { failure, useT } from "./i18n"
import { useLinePage } from "./scriptResponseLines"
import { Field, Picker, Icon, Popup, SelectionMark } from "./ui"
import { move, uid, type Project, type ResponseEvent, type ResponseVariant, type Variable } from "./model"
import { Windowed } from "./Windowed"
import { RuleEditor } from "./RuleEditor"
import { VariableDialog } from "./VariableDialog"
import { storeVariable } from "./stateModel"
import {
  eventIssue,
  extendResponseIndex,
  type LinkedLine,
  lineProblem,
  ms,
  policies,
  replaceVariants,
  searchLines,
  validTime,
  variantIssue,
  withEvent,
  type Index,
} from "./responseDeskModel"

export function Seconds({
  value,
  change,
  label,
}: {
  value: string
  change: (s: string) => void
  label: string
}) {
  const valid = validTime(ms(value))
  return (
    <TextField fullWidth isInvalid={!valid} value={value} onChange={change}>
      <Label>{label}</Label>
      <Input inputMode="decimal" maxLength={9} />
      {!valid && <small>0 – 86 400 s</small>}
    </TextField>
  )
}
export function EventForm({
  events,
  original,
  commit,
  close,
}: {
  events: ResponseEvent[]
  original?: ResponseEvent
  commit: (event: ResponseEvent) => void
  close: () => void
}) {
  const t = useT()
  const [draft, set] = useState<ResponseEvent>(
    () => original ?? { id: uid(), key: "", policy: "rotate", description: "", cooldownMs: 0, variants: [] },
  )
  const [delay, wait] = useState(String(draft.cooldownMs / 1000))
  const next = { ...draft, key: draft.key.trim(), cooldownMs: ms(delay) }
  const issue = eventIssue(events, next)
  return (
    <Popup
      title={t(original ? "rsEditEvent" : "rsNewEvent")}
      button={t(original ? "save" : "create")}
      disabled={!!issue}
      close={close}
      submit={() => {
        if (!issue) commit(next)
      }}
    >
      <Field
        label={t("rsEventKey")}
        value={draft.key}
        change={(key) => set({ ...draft, key })}
        hint="station.arrival"
        focus
        required
      />
      <small className={issue && draft.key ? "rs-danger" : ""}>{t(issue ?? "rsKeyHelp")}</small>
      <Picker
        label={t("rsPolicy")}
        value={draft.policy}
        options={{ ordered: t(policies.ordered), rotate: t(policies.rotate), shuffle: t(policies.shuffle) }}
        change={(v) => set({ ...draft, policy: v as ResponseEvent["policy"] })}
      />
      <small>{t("rsPolicyHelp")}</small>
      <Seconds label={t("rsSpacing")} value={delay} change={wait} />
      <Field
        label={t("rsPrivate")}
        value={draft.description}
        change={(description) => set({ ...draft, description })}
        multi
      />
    </Popup>
  )
}
type Props = {
  project: Project
  event: ResponseEvent
  original?: ResponseVariant
  seed: string[]
  index: Index
  rememberRows?: (rows: LinkedLine[]) => void
  failed?: (error: unknown) => void
  close: () => void
  save: (p: Project, id: string) => void
}
export function ResponseForm({ project, event, original, seed, index: linked, close, save, rememberRows, failed }: Props) {
  const t = useT()
  const [draft, set] = useState<ResponseVariant>(
    () => original ?? { id: uid(), lineIds: seed, priority: 0, once: false, cooldownMs: 0 },
  )
  const [priority, rank] = useState(String(draft.priority))
  const [delay, wait] = useState(String(draft.cooldownMs / 1000))
  const [single, split] = useState(!original && seed.length > 1)
  const [query, search] = useState("")
  const [added, stage] = useState<Variable[]>([])
  const [create, newVariable] = useState<{ created: (v: Variable) => void }>()
  const base = useMemo(
    () => (added.length ? { ...project, variables: [...(project.variables ?? []), ...added] } : project),
    [added, project],
  )
  const page = useLinePage(project, query, failed)
  const [picked, keep] = useState(new Map<string, LinkedLine>())
  const index = useMemo(() => picked.size ? extendResponseIndex(picked.values(), linked) : linked, [linked, picked])
  const local = useMemo(() => project.paged ? [] : searchLines(index, query), [index, query, project.paged])
  const pool = project.paged ? page.rows : local
  const chosen = new Set(draft.lineIds)
  const patch = (lineIds: string[]) => set({ ...draft, lineIds })
  const toggle = (id: string) =>
    patch(chosen.has(id) ? draft.lineIds.filter((k) => k !== id) : [...draft.lineIds, id])
  const next = { ...draft, priority: /^\d+$/.test(priority) ? Number(priority) : NaN, cooldownMs: ms(delay) }
  const issue = variantIssue(base, event, next, single, index)
  const max = single ? 500 : 16
  const pickLabel = original ? "rsEdit" : "rsAddResponse"
  function commit() {
    if (issue) return
    rememberRows?.([...picked.values()].filter((row) => chosen.has(row.block.id)))
    save(withEvent(base, replaceVariants(event, next, single, uid)), next.id)
  }
  return (
    <>
      <Popup
        title={t(pickLabel)}
        button={t(original ? "save" : "add") + (single ? " · " + chosen.size : "")}
        wide
        close={close}
        submit={commit}
        disabled={!!issue}
      >
        <section className="rs-builder">
          {!original && (
            <div className="rs-split">
              <SelectionMark label={t("rsSingle")} checked={single} set={split} caption />
              <small>{t(single ? "rsMultiHelp" : "rsLineHelp")}</small>
            </div>
          )}
          <div className="rs-pick-list">
            <div className="rs-find">
              <Search />
              <Input
                value={query}
                aria-label={t("rsPick")}
                placeholder={t("rsPick")}
                onChange={(e) => {
                  page.reset()
                  search(e.target.value)
                }}
              />
            </div>
            <div className="rs-options">
              <Windowed items={pool} key={page.key} size={24} label={t("rsSource")}>
                {({ block, name, scene, color }) => (
                  <Button
                    key={block.id}
                    size="sm"
                    variant="ghost"
                    aria-pressed={chosen.has(block.id)}
                    isDisabled={!chosen.has(block.id) && chosen.size >= max}
                    onPress={() => {
                      if (project.paged && !linked.byId.has(block.id)) {
                        const rows = new Map(picked)
                        if (chosen.has(block.id)) rows.delete(block.id)
                        else rows.set(block.id, { block, name, scene, color })
                        keep(rows)
                      }
                      toggle(block.id)
                    }}
                  >
                    {chosen.has(block.id) ? <Check /> : <Plus />}
                    <b title={name}>{name}</b>
                    <span title={block.text}>{block.text}</span>
                    <small title={scene.title}>{scene.title}</small>
                  </Button>
                )}
              </Windowed>
              {page.loading ? <small role="status">{t("loading")}</small> : page.error ? (
                <div className="row" role="alert">
                  {failure(t, page.error)}
                  <Button size="sm" variant="secondary" onPress={page.retry}>{t("retry")}</Button>
                </div>
              ) : !pool.length && <small>{t("noResults")}</small>}
            </div>
            {page.total > pool.length && (
              <div className="row">
                <small aria-live="polite">{page.offset + 1}–{page.end} / {page.total}</small>
                <span className="spacer" />
                <Icon label={t("findPrevPage")} disabled={!page.offset} run={page.previous}><ChevronLeft /></Icon>
                <Icon label={t("findNextPage")} disabled={page.end >= page.total} run={page.next}><ChevronRight /></Icon>
              </div>
            )}
          </div>
          <div className="rs-bar">
            <b>
              {t(single ? "rsSource" : "rsJoin")} · {chosen.size}/{max}
            </b>
            <span className="spacer" />
            {!!chosen.size && (
              <Button size="sm" variant="ghost" onPress={() => patch([])}>
                {t("clear")}
              </Button>
            )}
          </div>
          {!!chosen.size && (
            <div className="rs-ordered">
              <Windowed items={draft.lineIds} size={16} label={t("rsJoin")}>
                {(id, i) => {
                  const item = index.byId.get(id)
                  const issue = lineProblem(index, id)
                  const suffix = " · " + (i + 1)
                  return (
                    <div key={id} className="rs-bar">
                      <small>{i + 1}</small>
                      <div className="rs-chosen">
                        {issue ? <b className="rs-danger">{t(issue)}</b> : <b>{item?.name}</b>}
                        <span>{item?.block.text || id}</span>
                      </div>
                      <Icon
                        label={t("up") + suffix}
                        disabled={!i}
                        run={() => patch(move(draft.lineIds, i, -1))}
                      >
                        <ArrowUp />
                      </Icon>
                      <Icon
                        label={t("down") + suffix}
                        disabled={i === chosen.size - 1}
                        run={() => patch(move(draft.lineIds, i, 1))}
                      >
                        <ArrowDown />
                      </Icon>
                      <Icon label={t("delete") + suffix} run={() => toggle(id)}>
                        <X />
                      </Icon>
                    </div>
                  )
                }}
              </Windowed>
            </div>
          )}
          {issue && chosen.size > 0 && (
            <small role="alert" className="rs-danger">
              {t(issue)}
            </small>
          )}
          <div className="rs-row-input">
            <TextField
              fullWidth
              value={priority}
              onChange={rank}
              isInvalid={!Number.isInteger(next.priority) || next.priority > 999}
            >
              <Label>{t("rsPriority")}</Label>
              <Input inputMode="numeric" maxLength={3} />
            </TextField>
            <Seconds value={delay} change={wait} label={t("rsCooldown")} />
            <SelectionMark
              checked={draft.once}
              label={t("rsOnce")}
              set={(once) => set({ ...draft, once })}
              caption
            />
          </div>
          <small>{t("rsVariantsHint")}</small>
          <RuleEditor
            variables={base.variables ?? []}
            logic={draft.logic}
            hasFlag={false}
            response
            change={(logic) => set({ ...draft, logic })}
            createVariable={(created) => newVariable({ created })}
          />
        </section>
      </Popup>
      {create && (
        <VariableDialog
          variables={base.variables}
          close={() => newVariable(undefined)}
          save={(v) => {
            const updated = storeVariable(base, v)
            if (updated === base) throw { code: "invalid" }
            const variable = updated.variables!.at(-1)!
            stage([...added, variable])
            create.created(variable)
            newVariable(undefined)
          }}
        />
      )}
    </>
  )
}
