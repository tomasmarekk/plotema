import { Emphasized } from "./Emphasized"
import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, ComboBox, Input, Label, ListBox, Pagination, Tabs, TextArea, TextField } from "@heroui/react"
import {
  AlertCircle,
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  CopyPlus,
  CornerDownRight,
  Film,
  Hash,
  LockKeyhole,
  MessageSquareQuote,
  Mic,
  Plus,
  Search,
  Settings2,
  Trash2,
  UserRoundCheck,
  X,
} from "lucide-react"
import { languages, useGridLabels, useT, type Key } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { move, sceneLabel } from "./model"
import {
  addVariant,
  asRead,
  cueMatches,
  frameRates,
  maxReads,
  wording,
  type Draft,
  type Plan,
  type Read,
  type RecordingIndex,
  type Source,
} from "./recordingModel"
import { RecordingLines } from "./RecordingLines"
import { ReadTarget } from "./ReadTarget"
import { missingSpeaker, recoverDraft, replacementSpeakers } from "./sessionRecovery"
import { Icon, Menu, Picker, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import "./session-recovery.css"

type Props = {
  draft: Draft
  index: RecordingIndex
  revision: number
  paged?: { id: string; prepare: (draft: Draft) => Promise<void> }
  limited?: string[]
  initial?: PlanPlace
  remember: (place: PlanPlace | undefined) => void
  change: (d: Draft, copy?: { from: string; to: string }) => void
  locate: (lineId: string) => void
  issues: Map<string, Key>
}
const pageSize = 30
const modes = ["recSource", "recOrder", "details"] as const
const panels = ["recPlan", "recDetails"] as const
export type PlanPlace = {
  readId?: string
  pane: (typeof panels)[number]
  column: (typeof modes)[number]
  query: string
  scene: string
}
const empty: Source[] = []

function Options({
  label,
  value,
  items,
  set,
}: {
  label: string
  value: string
  items: { id: string; name: string }[]
  set: (id: string) => void
}) {
  return (
    <ComboBox
      fullWidth
      defaultItems={items}
      value={value || null}
      onChange={(v) => {
        if (v !== null) set(String(v))
      }}
    >
      <Label>{label}</Label>
      <ComboBox.InputGroup>
        <Input autoComplete="off" />
        <ComboBox.Trigger>
          <ChevronDown size={14} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover>
        <ListBox<{ id: string; name: string }>>
          {(item) => (
            <ListBox.Item id={item.id} textValue={item.name}>
              <span className="ellipsis" title={item.name}>
                {item.name}
              </span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}
function Text({
  label,
  value,
  set,
  max,
  rows,
  hint,
}: {
  label: string
  value: string
  set: (s: string) => void
  max: number
  rows?: number
  hint?: string
}) {
  return (
    <TextField fullWidth value={value} onChange={set}>
      <Label>{label}</Label>
      {rows ? (
        <TextArea dir="auto" rows={rows} maxLength={max} placeholder={hint} />
      ) : (
        <Input dir="auto" autoComplete="off" maxLength={max} placeholder={hint} />
      )}
    </TextField>
  )
}
function Query({ label, value, set }: { label: string; value: string; set: (q: string) => void }) {
  const t = useT()
  return (
    <div className="search row rec-query">
      <Search size={14} />
      <Input aria-label={label} placeholder={label} value={value} onChange={(e) => set(e.target.value)} />
      {value && (
        <Icon label={t("clear")} run={() => set("")}>
          <X />
        </Icon>
      )}
    </div>
  )
}
function SectionTabs<T extends Key>({
  value,
  options,
  set,
  label,
}: {
  value: T
  options: readonly T[]
  set: (v: T) => void
  label: string
}) {
  const t = useT()
  return (
    <Tabs selectedKey={value} onSelectionChange={(key) => set(key as T)}>
      <Tabs.ListContainer>
        <Tabs.List aria-label={label}>
          {options.map((id) => (
            <Tabs.Tab key={id} id={id}>
              {t(id)}
              <Tabs.Indicator />
            </Tabs.Tab>
          ))}
        </Tabs.List>
      </Tabs.ListContainer>
    </Tabs>
  )
}

function RestoreSpeaker({
  draft,
  index,
  reassign,
  inspect,
}: Pick<Props, "draft" | "index"> & { reassign: (d: Draft) => void; inspect: (id: string) => void }) {
  const t = useT()
  const [picked, pick] = useState<string>()
  const { reads } = draft.plan
  const roles = useMemo(() => replacementSpeakers(index, draft), [index, draft])
  const options = useMemo(() => {
    const items = roles.map(({ id, label, count }) => ({
      id,
      label,
      detail: (reads.length ? count + " / " + reads.length + " · " : "") + id,
    }))
    if (!reads.length) items.unshift({ id: "*", label: t("none"), detail: "" })
    return items
  }, [roles, reads.length, t])
  const suggested = !reads.length ? "*" : roles[0]?.count ? roles[0].id : ""
  const candidate = picked && options.some((row) => row.id === picked) ? picked : suggested
  const { matched, usable, first, reason, next } = recoverDraft(
    index,
    draft,
    candidate === "*" ? "" : candidate,
  )
  return (
    <section className="rec-recovery" aria-label={t("recSpeakerMissing")}>
      <strong role="status">
        <AlertCircle size={15} />
        {t("recSpeakerMissing")}
      </strong>
      <Lookup label={t("recReplacement")} rows={options} selected={candidate} choose={pick} />
      {!options.length && <small>{t("noCast")}</small>}
      <div aria-live="polite">
        {!!reads.length && (
          <dl>
            <dt>{t("recMatches")}</dt>
            <dd>
              {matched} / {reads.length}
            </dd>
            <dt>{t("recUsable")}</dt>
            <dd>
              {usable} / {reads.length}
            </dd>
          </dl>
        )}
        {reason ? (
          <p>
            {t(reason)}{" "}
            <Button
              size="sm"
              variant="tertiary"
              aria-label={t("recDetails") + " · " + t("recRead") + " " + (first + 1)}
              onPress={() => inspect(reads[first].readId)}
            >
              {t("recRead")} {first + 1}
              <ArrowUpRight size={13} />
            </Button>
          </p>
        ) : (
          <p>
            {t("recKeep")} {usable < reads.length && t("recRepair")}
          </p>
        )}
      </div>
      <Button size="sm" isDisabled={!next} onPress={() => next && reassign(next)}>
        <UserRoundCheck size={15} />
        <span>{t("recRebind")}</span>
      </Button>
    </section>
  )
}

export function SessionBuilder({
  draft,
  index,
  issues,
  revision,
  change,
  limited,
  paged,
  locate,
  initial,
  remember,
}: Props) {
  const t = useT(),
    l = useGridLabels()
  const { plan, speaker, summary } = draft
  const { reads, locale } = plan
  const order = useRef<HTMLDivElement>(null)
  const focusRow = useRef<"keyboard" | "dialog" | "cancel" | null>(null)
  const [target, setTarget] = useState<"go" | "move">()
  const [active, focus] = useState(initial?.readId ?? reads[0]?.readId)
  const [pane, show] = useState<PlanPlace["pane"]>(initial?.pane ?? "recPlan")
  const [column, reveal] = useState<PlanPlace["column"]>(initial?.column ?? "recSource")
  const [query, search] = useState(initial?.query ?? "")
  const [scene, scope] = useState(initial?.scene ?? "*")
  const [only, restrict] = useState(!!limited)
  const [adding, addMore] = useState(false)
  const [cue, chooseCue] = useState(false)
  const [newRole, switchRole] = useState<string>()
  const i = Math.max(
      0,
      reads.findIndex((r) => r.readId === active),
    ),
    read = reads[i]
  const source = read && index.blocks.get(read.lineId)
  const role = index.characters.get(speaker)
  const recover = missingSpeaker(index, draft)
  const selected = useMemo(() => new Set(reads.map((r) => r.lineId)), [reads])
  const scopeIds = useMemo(() => (limited && only ? new Set(limited) : null), [limited, only])
  const roles = useMemo(
    () =>
      Array.from(index.bySpeaker, ([id, lines]) => ({
        id,
        name: index.characters.get(id)!.name,
        matching: !scopeIds || lines.some((r) => scopeIds.has(r.id)),
      }))
        .filter((c) => c.matching || c.id === speaker)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [index, scopeIds, speaker],
  )
  const rows = useMemo(() => {
    const all = index.bySpeaker.get(speaker) ?? empty
    return scopeIds ? all.filter((row) => scopeIds.has(row.id)) : all
  }, [index, speaker, scopeIds])
  const scenes = useMemo(() => {
    const sceneNames = new Map<string, string>()
    for (const entry of rows)
      sceneNames.set(entry.scene.id, sceneLabel(entry.scene, entry.sceneIndex) + " · " + entry.scene.title)
    return Array.from(sceneNames, ([id, name]) => ({ id, name }))
  }, [rows])
  const filter = scene !== "*" && scenes.some((item) => item.id === scene) ? scene : "*"
  const readId = read?.readId
  useLayoutEffect(() => {
    remember(summary.version ? { readId, pane, column, query, scene: filter } : undefined)
  }, [remember, summary.version, readId, pane, column, query, filter])
  useLayoutEffect(() => {
    if (target) return
    const row = order.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')
    const request = focusRow.current
    focusRow.current = null
    if (!row || request === "cancel") return
    const tall = row.offsetHeight > order.current!.clientHeight
    row.scrollIntoView({ block: tall ? "start" : "nearest" })
    if (!request) return
    if (request === "keyboard") {
      row.focus({ preventScroll: true })
      return
    }
    // Let the modal return focus to its trigger first. A new user action wins.
    const events = new AbortController()
    const cancel = () => events.abort()
    const options = { capture: true, signal: events.signal }
    window.addEventListener("pointerdown", cancel, options)
    window.addEventListener("keydown", cancel, options)
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (events.signal.aborted) return
        cancel()
        row.focus({ preventScroll: true })
      }),
    )
    return cancel
  }, [readId, i, column, target])
  const tags = useMemo(() => {
    const entries = new Map(index.locales)
    if (locale) entries.set(locale.toLowerCase(), locale)
    return Object.fromEntries([...entries.values()].map((id) => [id, languages[id] ?? id]))
  }, [index, locale])
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return rows.filter(
      (r) =>
        (filter === "*" || r.scene.id === filter) &&
        (!q ||
          [r.id, r.scene.title, r.block.text, r.block.meta?.tags, wording(r.block, locale)].some((s) =>
            s?.toLowerCase().includes(q),
          )),
    )
  }, [rows, filter, query, locale])
  const addable = filtered.filter((row) => !selected.has(row.id) && wording(row.block, locale))
  const overflow = reads.length + addable.length > maxReads
  function patch(data: Partial<Plan>) {
    change({ ...draft, plan: { ...plan, ...data } })
  }
  function update(data: Partial<Read>) {
    patch({ reads: reads.map((r) => (r === read ? { ...r, ...data } : r)) })
  }
  function assign(next: Draft) {
    search("")
    scope("*")
    show("recPlan")
    switchRole(undefined)
    change(next)
  }
  function changeSpeaker(id: string) {
    if (id !== speaker) assign({ ...draft, speaker: id, plan: { ...plan, reads: [], role: "", brief: "" } })
  }
  function inspect(id: string) {
    focus(id)
    show("recDetails")
    reveal("details")
  }
  function goTo(index: number) {
    focusRow.current = target ? "dialog" : "keyboard"
    if (target === "move") patch({ reads: move(reads, i, index - i) })
    else focus(reads[index].readId)
    setTarget(undefined)
  }
  function add(lines: Source[]) {
    if (!lines.length || reads.length + lines.length > maxReads) return
    const next = lines.map((r) => asRead(r.id))
    patch({ reads: [...reads, ...next] })
    focus(next[0].readId)
  }
  function remove() {
    const next = reads.filter((r) => r !== read)
    patch({ reads: next })
    focus((next[i] ?? next[i - 1])?.readId ?? "")
  }
  function variant() {
    const next = addVariant(reads, i)
    if (next === reads) return
    change({ ...draft, plan: { ...plan, reads: next } }, { from: reads[i].readId, to: next[i + 1].readId })
    focus(next[i + 1].readId)
    show("recDetails")
    reveal("details")
  }
  const start = Math.floor(i / pageSize) * pageSize
  const attached = read && index.blocks.get(read.cueId)
  const speakerBrief = [role?.profile?.pronunciation, role?.profile?.voice]
    .filter((v) => v?.trim())
    .join("\n")
  const listener = source && index.characters.get(source.block.meta?.listener ?? "")
  function copy(value: string | undefined, set: (text: string) => void) {
    return value ? (
      <Button size="sm" variant="ghost" className="rec-copy" onPress={() => set(value)}>
        <CornerDownRight />
        <span className="ellipsis" title={value}>
          {t("recFrom")} · {value}
        </span>
      </Button>
    ) : null
  }
  return (
    <div className="rec-builder" data-column={column}>
      <div className="rec-compact">
        <SectionTabs label={t("recordings")} value={column} options={modes} set={reveal} />
      </div>
      <aside className="rec-source">
        <div className="rec-select">
          <h2 className="row">
            <LockKeyhole />
            {t("recSource")}
          </h2>
          {!scopeIds && role && (
            <Button
              size="sm"
              variant="secondary"
              isDisabled={reads.length >= maxReads}
              onPress={() => addMore(true)}
            >
              <Plus />
              {t("readAll")}
            </Button>
          )}
          {limited && (
            <div className="row">
              <SelectionMark
                checked={only}
                label={t("recOnly")}
                set={(b) => {
                  restrict(b)
                  scope("*")
                }}
              />
              <small>
                {t("recScope")} · {limited.length}
              </small>
            </div>
          )}
          {recover ? (
            <RestoreSpeaker draft={draft} index={index} reassign={assign} inspect={inspect} />
          ) : (
            <Options
              label={t("speaker")}
              value={speaker}
              items={roles}
              set={(id) => {
                if (id === speaker) return
                if (reads.length || plan.role || plan.brief) switchRole(id)
                else changeSpeaker(id)
              }}
            />
          )}
          {!speaker && <small>{t("recRoleHint")}</small>}
          <Picker
            label={t("language")}
            value={locale || "*"}
            options={{ "*": l("source"), ...tags }}
            change={(id) => patch({ locale: id === "*" ? "" : id })}
          />
          {locale && <small>{t("recSourceHint")}</small>}
          {!!rows.length && (
            <>
              <Options
                label={t("scenes")}
                items={[{ id: "*", name: t("recAll") }, ...scenes]}
                value={filter}
                set={scope}
              />
              <Query label={l("search")} value={query} set={search} />
              <Button
                size="sm"
                variant="secondary"
                isDisabled={!addable.length || overflow}
                aria-label={t("recAddAll")}
                onPress={() => add(addable)}
              >
                <Plus />
                {t("recAddAll")} · {addable.length}
              </Button>
              {overflow && <small role="alert">{t("recLength")}</small>}
            </>
          )}
        </div>
        <div className="rec-lines">
          {role && !filtered.length && <p>{t("noResults")}</p>}
          <Windowed
            key={JSON.stringify([speaker, query, filter, only, locale])}
            items={filtered}
            size={32}
            label={t("recSource")}
          >
            {(entry) => {
              const used = selected.has(entry.id)
              const line = wording(entry.block, locale)
              return (
                <Button
                  key={entry.id}
                  className="rec-line"
                  variant="ghost"
                  size="sm"
                  aria-label={t(used ? "checked" : "recAddLine") + " · " + (line || entry.id)}
                  isDisabled={used || !line || reads.length >= maxReads}
                  onPress={() => add([entry])}
                >
                  <span>
                    <small className="ellipsis">
                      {sceneLabel(entry.scene, entry.sceneIndex)} · {entry.scene.title}
                    </small>
                    <span dir="auto">
                      <Emphasized
                        text={line || l("missing")}
                        emphasis={locale ? undefined : entry.block.emphasis}
                      />
                    </span>
                  </span>
                  {used ? <Check /> : <Plus />}
                </Button>
              )
            }}
          </Windowed>
        </div>
      </aside>
      <section className="rec-order">
        <div className="rec-actions row">
          <h2 className="ellipsis" title={t("recOrder")}>{t("recOrder")}</h2>
          <small>{reads.length}</small>
          <span className="spacer" />
          <Icon label={t("recGo")} disabled={reads.length < 2} run={() => setTarget("go")}>
            <Hash />
          </Icon>
          <Icon label={t("recMove")} disabled={reads.length < 2} run={() => setTarget("move")}>
            <ArrowDownUp />
          </Icon>
          <Icon label={t("up")} disabled={!i} run={() => patch({ reads: move(reads, i, -1) })}>
            <ArrowUp />
          </Icon>
          <Icon
            label={t("down")}
            disabled={i >= reads.length - 1}
            run={() => patch({ reads: move(reads, i, 1) })}
          >
            <ArrowDown />
          </Icon>
          <Icon label={t("recAddVariant")} disabled={!read || reads.length >= maxReads} run={variant}>
            <CopyPlus />
          </Icon>
          <Icon label={t("recRemove")} disabled={!read} run={remove}>
            <Trash2 />
          </Icon>
        </div>
        {!!summary.revision && summary.revision !== revision && (
          <p className="rec-info">{t("recChangedHint")}</p>
        )}
        <div
          ref={order}
          className="rec-scroller"
          onKeyDown={(event) => {
            if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing)
              return
            if (!(event.target instanceof HTMLButtonElement) || !event.target.dataset.readNumber) return
            const at = Number(event.target.dataset.readNumber) - 1
            const keys: Record<string, number> = {
              ArrowUp: at - 1,
              ArrowDown: at + 1,
              PageUp: at - pageSize,
              PageDown: at + pageSize,
              Home: 0,
              End: reads.length - 1,
            }
            if (!Object.hasOwn(keys, event.key)) return
            event.preventDefault()
            event.stopPropagation()
            const next = Math.min(reads.length - 1, Math.max(0, keys[event.key]))
            if (next === i) order.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus()
            else goTo(next)
          }}
        >
          {reads.length === 0 && (
            <div className="rec-intro">
              <Mic size={30} />
              <p>{t("recEmpty")}</p>
            </div>
          )}
          {reads.slice(start, start + pageSize).map((row, idx) => {
            const src = index.blocks.get(row.lineId)
            const problem = issues.get(row.readId)
            const line = src && wording(src.block, locale)
            return (
              <Button
                size="sm"
                key={row.readId}
                variant="ghost"
                className="rec-read"
                data-read-number={start + idx + 1}
                aria-current={row === read}
                aria-label={t("recRead") + " " + (start + idx + 1)}
                onPress={() => inspect(row.readId)}
              >
                <span className="rec-index">{String(start + idx + 1).padStart(3, "0")}</span>
                <span className="rec-read-copy">
                  <small className="row">
                    {src && (
                      <span className="ellipsis">
                        {sceneLabel(src.scene, src.sceneIndex)} · {src.scene.title}
                      </span>
                    )}
                    {row.variant && <b className="ellipsis">{row.variant}</b>}
                    <span className="spacer" />
                    {row.cueId && <MessageSquareQuote />}
                    {row.sync !== "free" && <Film />}
                  </small>
                  <span dir="auto">
                    <Emphasized
                      text={line || row.lineId}
                      emphasis={locale ? undefined : src?.block.emphasis}
                    />
                  </span>
                  {row.direction && <small className="ellipsis">{row.direction}</small>}
                  {problem && (
                    <small className="row rec-invalid">
                      <AlertCircle />
                      {t(problem)}
                    </small>
                  )}
                </span>
              </Button>
            )
          })}
        </div>
        {reads.length > pageSize && (
          <Pagination className="rec-pagination" size="sm" aria-label={t("recOrder")}>
            <Pagination.Summary>
              {start + 1}–{Math.min(start + pageSize, reads.length)} / {reads.length}
            </Pagination.Summary>
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  isDisabled={!start}
                  aria-label={l("previous")}
                  onPress={() => focus(reads[start - pageSize].readId)}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  isDisabled={start + pageSize >= reads.length}
                  aria-label={l("next")}
                  onPress={() => focus(reads[start + pageSize].readId)}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        )}
        <div className="rec-bottom row">
          {issues.size ? (
            <Button
              size="sm"
              variant="ghost"
              className="rec-invalid"
              onPress={() => inspect([...issues.keys()][0])}
            >
              <AlertCircle />
              {issues.size} · {t("issues")}
            </Button>
          ) : (
            <small>
              {!reads.length || !plan.alias.trim() || !plan.role.trim()
                ? t("recMissing")
                : t("revision") + " " + revision}
            </small>
          )}
          <span className="spacer" />
          {source && (
            <Icon label={l("open")} run={() => locate(source.id)}>
              <ArrowUpRight />
            </Icon>
          )}
        </div>
      </section>
      <aside className="rec-inspect">
        <SectionTabs options={panels} value={pane} set={show} label={t("recFields")} />
        {pane === "recPlan" ? (
          <div className="rec-fields">
            <Text
              label={t("recName")}
              max={240}
              value={summary.name}
              set={(name) => change({ ...draft, summary: { ...summary, name } })}
            />
            <h3 className="row">
              <Settings2 />
              {t("recPublic")}
            </h3>
            <Text label={t("recAlias")} max={120} value={plan.alias} set={(alias) => patch({ alias })} />
            <small>{t("recNameHint")}</small>
            <Text label={t("recRole")} max={120} value={plan.role} set={(role) => patch({ role })} />
            {copy(role?.name, (v) => patch({ role: v.slice(0, 120) }))}
            <Text
              label={t("recBrief")}
              max={4000}
              value={plan.brief}
              rows={4}
              set={(brief) => patch({ brief })}
            />
            {copy(speakerBrief, (v) => patch({ brief: v.slice(0, 4000) }))}
            <Text
              label={t("recPicture")}
              max={128}
              value={plan.picture}
              set={(picture) => patch({ picture })}
            />
            <Picker
              label={t("recFps")}
              value={String(plan.fps)}
              change={(s) => patch({ fps: Number(s) })}
              options={Object.fromEntries(frameRates.map((n) => [n, n + " fps"]))}
            />
          </div>
        ) : !read ? (
          <p className="rec-info">{t("recEmpty")}</p>
        ) : (
          <div className="rec-fields" key={read.readId}>
            <div className="row spread">
              <strong>
                {t("recRead")} {i + 1}
              </strong>
              <small className="ellipsis" title={read.lineId}>
                {read.lineId}
              </small>
            </div>
            {issues.has(read.readId) && <small className="rec-invalid">{t(issues.get(read.readId)!)}</small>}
            <Text
              label={t("recVariant")}
              max={128}
              value={read.variant}
              set={(variant) => update({ variant })}
            />
            <div className="row spread">
              <Button size="sm" variant="tertiary" isDisabled={!source} onPress={() => chooseCue(true)}>
                <MessageSquareQuote />
                {t("recAttach")}
              </Button>
              {read.cueId && (
                <Icon label={t("recClear")} run={() => update({ cueId: "" })}>
                  <X />
                </Icon>
              )}
            </div>
            {attached && (
              <p dir="auto" className="rec-quote">
                <Emphasized
                  text={wording(attached.block, locale) || l("missing")}
                  emphasis={locale ? undefined : attached.block.emphasis}
                />
              </p>
            )}
            <Text
              label={t("recListener")}
              value={read.listener}
              set={(listener) => update({ listener })}
              max={128}
            />
            {copy(listener?.name, (v) => update({ listener: v.slice(0, 128) }))}
            <Text
              label={t("recDirection")}
              rows={3}
              value={read.direction}
              set={(direction) => update({ direction })}
              max={2000}
            />
            {copy(source?.block.meta?.direction, (v) => update({ direction: v.slice(0, 2000) }))}
            <Picker
              label={t("recSync")}
              options={{ free: t("recFree"), timed: t("recTimed"), lip: t("recLip") }}
              value={read.sync}
              change={(sync) => update({ sync: sync as Read["sync"] })}
            />
            <div className="row">
              <Text
                label={t("recIn")}
                max={11}
                hint="00:00:00:00"
                value={read.inTime}
                set={(inTime) => update({ inTime })}
              />
              <Text
                label={t("recOut")}
                max={11}
                hint="00:00:00:00"
                value={read.outTime}
                set={(outTime) => update({ outTime })}
              />
            </div>
            <small>
              {plan.fps} fps · {t("recFormat")}
            </small>
          </div>
        )}
      </aside>
      {target && read && (
        <ReadTarget
          current={i}
          count={reads.length}
          moving={target === "move"}
          preview={(at) => {
            const { lineId, variant } = reads[at]
            const entry = index.blocks.get(lineId)
            return { text: (entry && wording(entry.block, locale)) || lineId, variant }
          }}
          apply={goTo}
          close={() => {
            focusRow.current = "cancel"
            setTarget(undefined)
          }}
        />
      )}
      {adding && role && (
        <RecordingLines
          source={paged?.id ?? index}
          revision={revision}
          speaker={speaker}
          name={role.name}
          locale={locale}
          existing={selected}
          count={reads.length}
          close={() => addMore(false)}
          append={async (ids) => {
            const extra = ids.map(asRead)
            const next = { ...draft, plan: { ...plan, reads: [...reads, ...extra] } }
            if (paged) await paged.prepare(next)
            change(next)
            focus(extra[0].readId)
            search("")
            scope("*")
            reveal("recOrder")
            addMore(false)
          }}
        />
      )}
      {cue && source && (
        <CueDialog
          source={source}
          index={index}
          locale={locale}
          close={() => chooseCue(false)}
          set={(cueId) => {
            update({ cueId })
            chooseCue(false)
          }}
        />
      )}
      {newRole && !recover && (
        <Popup
          title={t("speaker")}
          close={() => switchRole(undefined)}
          button={t("confirm")}
          danger
          submit={() => changeSpeaker(newRole)}
        >
          <p>{t("recSwitch")}</p>
        </Popup>
      )}
    </div>
  )
}

function CueDialog({
  source,
  index,
  locale,
  close,
  set,
}: {
  source: Source
  index: RecordingIndex
  locale: string
  close: () => void
  set: (id: string) => void
}) {
  const t = useT()
  const incoming = index.incoming.get(source.scene.id)
  const [scope, select] = useState<"scene" | "incoming" | "all">(
    source.ordinal ? "scene" : incoming?.size ? "incoming" : "all",
  )
  const [query, search] = useState("")
  const results = useMemo(
    () => cueMatches(index, source, locale, query, scope),
    [source, index, locale, query, scope],
  )
  return (
    <Popup title={t("recAttach")} wide close={close}>
      <p>{t("recCueHint")}</p>
      <div className="row wrap">
        <Menu
          label={t("filter")}
          select={(v) => select(v as typeof scope)}
          items={[
            { id: "scene", label: t("scene") },
            { id: "incoming", label: t("incoming"), disabled: !incoming?.size },
            { id: "all", label: t("recAll") },
          ]}
        >
          {t(scope === "all" ? "recAll" : scope)}
          <ChevronDown />
        </Menu>
        <Query label={t("recCueSearch")} value={query} set={search} />
      </div>
      {!results.length && <small>{t("noResults")}</small>}
      <div className="rec-cues">
        <Windowed key={query + scope} items={results} size={12} label={t("recCue")}>
          {(row) => (
            <Button
              size="sm"
              variant="ghost"
              className="rec-cue-item"
              key={row.id}
              onPress={() => set(row.id)}
            >
              <small>
                {sceneLabel(row.scene, row.sceneIndex)} · {row.scene.title} ·{" "}
                {row.speaker?.name ?? t(row.block.kind)}
              </small>
              <span dir="auto">
                <Emphasized
                  text={wording(row.block, locale) ?? ""}
                  emphasis={locale ? undefined : row.block.emphasis}
                />
              </span>
            </Button>
          )}
        </Windowed>
      </div>
    </Popup>
  )
}
