import { useLayoutEffect, useMemo, useRef, useState, type RefObject, type ReactNode } from "react"
import { Button, Disclosure, Input, Modal, Spinner, TextArea, Tooltip } from "@heroui/react"
import {
  ArrowLeft,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileDiff,
  ListPlus,
  GitMerge,
  Link2,
  ListFilter,
  Pencil,
  Search,
  Save,
  TriangleAlert,
  X,
} from "lucide-react"
import { useT, type Translate } from "./i18n"
import { Lookup } from "./KnowledgeEditor"
import { Icon, Menu, Popup } from "./ui"
import { PlacePassage, PassagePreview } from "./DraftPlacement"
import { emptyQueue, queuedLines, type Queue, type Additions } from "./draftAdditions"
import { Windowed } from "./Windowed"
import { CombineWording } from "./CombineWording"
import { wordChanges } from "./mergeModel"
import { sceneLabel } from "./model"
import {
  accepts,
  decision,
  filters,
  linkScenes,
  matchRows,
  methods,
  pair,
  readyRows,
  selectReady,
  validWording,
  states,
  versions,
  visible,
  type Book,
  type Books,
  type Filter,
  type Line,
  type Links,
  type Pick,
  type Plan,
  type Row,
} from "./draftModel"

type Props = {
  title: string
  saved?: string
  dirty: boolean
  save: () => void
  cursor: RefObject<number | undefined>
  books: Books
  plan: Plan
  links: Links
  earlier: Map<number, string>
  remember: (i: number, text: string) => void
  options: Additions
  queue: Queue
  updateQueue: (q: Queue) => void
  picks: Map<number, Pick>
  set: (next: Map<number, Pick>) => void
  assign: (next: Links) => Promise<void>
  back: () => void
  close: () => void
  check: () => Promise<void>
  busy: boolean
  disabled: boolean
  modal: boolean
  notice: (reveal: (index: number) => void) => ReactNode
}
function name(doc: Book, i: number) {
  const s = doc.p.scenes[i]
  return sceneLabel(s, i) + " · " + (s.heading || s.title)
}
function caption(t: Translate, l: Line) {
  if (l.kind === "choice") return t("choices") + " → " + l.cue
  return l.cue || t(l.kind)
}
function alignLabel(t: Translate, book: Book, i: number) {
  const l = book.lines[i]
  return { id: String(i), label: String(l.index + 1) + " · " + caption(t, l) + " · " + l.text.slice(0, 150) }
}
function Match({
  books,
  plan,
  links,
  assign,
  close,
  row,
  scene,
  mode,
}: {
  books: Books
  plan: Plan
  links: Links
  assign: Props["assign"]
  close: () => void
  row?: Row
  scene: string
  mode: "scenes" | "lines"
}) {
  const t = useT()
  const isScene = mode === "scenes"
  const { base, incoming } = books
  const n = row?.incoming ?? null
  const sceneIndex = scene.startsWith("n") ? Number(scene.slice(1)) : n === null ? 0 : incoming.lines[n].scene
  const [source, select] = useState(isScene ? String(sceneIndex) : String(n))
  const i = Number(source)
  const [choice, pick] = useState<string>()
  const original = isScene ? plan.scenes[i]?.[0] : row?.base
  const value = choice ?? String(original ?? "")
  const manual = links[mode].some(([k]) => k === i)
  const scenes = (b: Book) =>
    b.p.scenes.map((s, index) => ({
      id: String(index),
      label: name(b, index),
      detail: s.heading ? s.title : undefined,
    }))
  const dest = isScene
    ? scenes(base)
    : base.groups[plan.scenes[incoming.lines[i].scene]![0]]
        .filter((k) => base.lines[k].kind === incoming.lines[i].kind)
        .map((k) => alignLabel(t, base, k))
  const title = t(isScene ? "cdScenes" : "cdLines")
  return (
    <Popup
      title={title}
      close={close}
      wide
      disabled={!value || choice === undefined}
      submit={async () => {
        const target = choice === "auto" ? null : Number(value)
        const next = isScene
          ? linkScenes(links, books, i, target)
          : { ...links, lines: pair(links.lines, i, target) }
        await assign(next)
        close()
      }}
    >
      {isScene ? (
        <Lookup
          label={t("incoming")}
          rows={scenes(incoming)}
          selected={source}
          choose={(s) => {
            select(s)
            pick(undefined)
          }}
        />
      ) : (
        <p dir="auto" className="cd-wrap">
          {incoming.lines[i].text}
        </p>
      )}
      <Lookup
        key={i}
        label={t("mergeBase")}
        selected={value}
        rows={manual ? [{ id: "auto", label: t("cdAuto") }, ...dest] : dest}
        choose={pick}
      />
      {!dest.length && <small>{t("noResults")}</small>}
      <small>{t("cdPairHint")}</small>
      <small>{t("daChange")}</small>
    </Popup>
  )
}
function Version({
  doc,
  line,
  label,
  from,
  tone,
}: {
  doc: Book
  line?: Line
  label: string
  from?: string
  tone: string
}) {
  const t = useT()
  const chunks = useMemo(() => (line ? wordChanges(from ?? line.text, line.text) : []), [from, line])
  return (
    <section className={"cd-version " + tone}>
      <header>
        <strong>{label}</strong>
        {line && (
          <small className="ellipsis" dir="auto">
            {name(doc, line.scene)} · {caption(t, line)}
          </small>
        )}
      </header>
      <p dir="auto">
        {chunks.length
          ? chunks.map((chunk, i) => (chunk.changed ? <mark key={i}>{chunk.text}</mark> : chunk.text))
          : line?.kind === "choice"
            ? t("continue") + " → " + line.cue
            : "—"}
      </p>
    </section>
  )
}
function LineReview({
  books,
  plan,
  row,
  pick,
  earlier,
  set,
  disabled,
  align,
  add,
  queued,
  context,
  mappedName,
}: {
  books: Books
  plan: Plan
  row: Row
  pick?: Pick
  earlier?: string
  set: (choice?: Pick) => void
  disabled: boolean
  align: () => void
  add?: () => void
  queued: boolean
  context?: ReactNode
  mappedName?: string
}) {
  const t = useT()
  const [dialog, open] = useState<"custom" | "combine">()
  const [text, write] = useState("")
  const { base, current, incoming } = versions(row, books)
  const l = incoming ?? base!
  const invalid = !validWording(text) || text === current?.text
  const route = incoming && plan.scenes[incoming.scene]
  const canTake = accepts(row)
  function custom(value: string) {
    write(value)
    open("custom")
  }
  return (
    <div className="cd-detail">
      <div className="cd-line-head">
        <b>
          {caption(t, l)}
          {mappedName && mappedName !== l.cue ? " → " + mappedName : ""}
        </b>
        <span>{t(states[row.state])}</span>
      </div>
      {row.state === "conflict" && (
        <p className="cd-warning">
          <TriangleAlert size={14} />
          {t("cdConflict")}
        </p>
      )}
      {row.state === "check" && (
        <p className="cd-warning">
          <TriangleAlert size={14} />
          {t("cdCheck")}
        </p>
      )}
      {row.state === "context" && (
        <p className="cd-warning">
          <TriangleAlert size={14} />
          {t("cdContext")}
        </p>
      )}
      {add && (
        <div className="cd-decisions">
          <Button size="sm" variant={queued ? "secondary" : "primary"} onPress={add} isDisabled={disabled}>
            <ListPlus size={15} />
            {t(queued ? "daView" : "daPlace")}
          </Button>
        </div>
      )}
      {context ?? (
        <div className="cd-versions">
          {base && (
            <Version
              tone="original"
              label={t("mergeBase") + " #" + books.base.p.revision}
              doc={books.base}
              line={base}
            />
          )}
          {current && (
            <Version
              tone="current"
              label={t("currentVersion") + " #" + books.current.p.revision}
              doc={books.current}
              line={current}
              from={base?.text}
            />
          )}
          {incoming && (
            <Version
              tone="incoming"
              label={t("incoming")}
              doc={books.incoming}
              line={incoming}
              from={base?.text}
            />
          )}
        </div>
      )}
      {pick?.text !== undefined && (
        <div className="cd-custom">
          <small>{t("mergeCustom")}</small>
          <p dir="auto">{pick.text}</p>
        </div>
      )}
      {canTake && incoming && current && base && (
        <div className="cd-decisions">
          <Button
            size="sm"
            variant={pick && !pick.text ? "primary" : "secondary"}
            isDisabled={disabled || !validWording(incoming.text)}
            aria-pressed={!!pick && !pick.text}
            onPress={() => set(decision(row))}
          >
            {pick && !pick.text && <Check size={14} />}
            {t("cdUse")}
          </Button>
          <Button
            size="sm"
            variant={pick?.text ? "primary" : "secondary"}
            isDisabled={disabled}
            onPress={() => custom(pick?.text ?? incoming.text)}
          >
            <Pencil size={13} />
            {t("mergeCustom")}
          </Button>
          {row.state === "conflict" && (
            <Button size="sm" variant="secondary" isDisabled={disabled} onPress={() => open("combine")}>
              <GitMerge size={14} />
              {t("mwCombine")}
            </Button>
          )}
          {pick && (
            <Button size="sm" variant="ghost" isDisabled={disabled} onPress={() => set()}>
              {t("wlibKeep")}
            </Button>
          )}
        </div>
      )}
      {earlier && earlier !== pick?.text && (
        <Disclosure className="cd-recovery">
          <Disclosure.Heading>
            <Disclosure.Trigger>
              <Disclosure.Indicator />
              <span>{t("mergeDrafts")}</span>
            </Disclosure.Trigger>
          </Disclosure.Heading>
          <Disclosure.Content>
            <Disclosure.Body>
              <p className="cd-wrap" dir="auto">
                {earlier}
              </p>
              {canTake && earlier !== current?.text && (
                <Button variant="secondary" size="sm" isDisabled={disabled} onPress={() => custom(earlier)}>
                  {t("revUse")}
                </Button>
              )}
            </Disclosure.Body>
          </Disclosure.Content>
        </Disclosure>
      )}
      {(route || row.method) && (
        <div className="cd-pair-info">
          <div>
            {route && (
              <small>
                {t("scene")} · {route[1] === "id" ? "ID" : t(methods[route[1]])}
              </small>
            )}
            {row.method && (
              <small>
                {t("line")} · {row.method === "id" ? "ID" : t(methods[row.method])}
              </small>
            )}
          </div>
          {route && (
            <Button variant="ghost" size="sm" isDisabled={disabled} onPress={align}>
              <Link2 size={14} />
              {t("cdLines")}
            </Button>
          )}
        </div>
      )}
      {base && <code className="cd-id">{base.id}</code>}
      {!canTake && row.state !== "same" && <small>{t(row.state === "local" ? "cdKeep" : "cdHint")}</small>}
      {dialog === "custom" && (
        <Popup
          title={t("mergeCustom")}
          wide
          close={() => open(undefined)}
          disabled={invalid}
          submit={() => {
            set(decision(row, text))
            open(undefined)
          }}
        >
          <p className="cd-wrap" dir="auto">
            {current?.text}
          </p>
          <TextArea
            rows={6}
            autoFocus
            value={text}
            aria-label={t("mergeCustom")}
            onChange={(e) => write(e.target.value)}
          />
          {text === current?.text && <small>{t("edSame")}</small>}
        </Popup>
      )}
      {dialog === "combine" && base && current && incoming && (
        <CombineWording
          incomingDraft
          projectId={books.current.p.id}
          input={{ base: base.text, local: current.text, latest: incoming.text }}
          replace={!!pick?.text}
          close={() => open(undefined)}
          apply={custom}
        />
      )}
    </div>
  )
}

export function DraftDesk({
  title,
  saved,
  dirty,
  save,
  cursor,
  books,
  plan,
  links,
  picks,
  queue,
  updateQueue,
  options: passages,
  earlier,
  remember,
  set,
  assign,
  close,
  back,
  check,
  busy,
  modal,
  disabled,
  notice,
}: Props) {
  const t = useT()
  const start = cursor.current === undefined ? undefined : plan.rows[cursor.current]
  const [mode, filter] = useState<Filter>(start?.state === "same" ? "all" : "changes")
  const [query, search] = useState("")
  const [scene, scope] = useState("")
  const [selected, select] = useState<Row | undefined>(start)
  const [dialog, open] = useState<"scenes" | "lines">()
  const [reading, read] = useState(false)
  const [placing, place] = useState<string>()
  const queued = useMemo(() => queuedLines(queue, books), [queue, books])
  const total = picks.size + queue.items.size
  const list = useRef<HTMLDivElement>(null)
  const scenes = useMemo(() => {
    const used = new Set(plan.scenes.flatMap((p) => (p ? [p[0]] : [])))
    return [
      { id: "all", label: t("recAll") },
      ...plan.scenes.map((pair, i) => ({
        id: "n" + i,
        label: name(books.incoming, i),
        detail: pair ? name(books.base, pair[0]) : t("added"),
      })),
      ...books.base.p.scenes.flatMap((_, i) =>
        used.has(i) ? [] : [{ id: "b" + i, label: name(books.base, i), detail: t("removed") }],
      ),
    ]
  }, [books, plan, t])
  const scoped = scenes.some((s) => s.id === scene) ? scene : ""
  const matching = useMemo(() => matchRows(books, plan, query, scoped), [books, plan, query, scoped])
  const options = useMemo(
    () =>
      (Object.keys(filters) as Filter[]).map((id) => ({
        id,
        label:
          t(filters[id]) +
          " · " +
          matching.filter((r) => visible(r, id, picks.has(r.incoming ?? -1) || queued.has(r.incoming ?? -1)))
            .length,
      })),
    [matching, picks, t, queued],
  )
  const rows = useMemo(
    () =>
      matching.filter((r) => visible(r, mode, picks.has(r.incoming ?? -1) || queued.has(r.incoming ?? -1))),
    [matching, picks, mode, queued],
  )
  const active = selected && rows.includes(selected) ? selected : rows[0]
  const at = rows.indexOf(active)
  const index = active?.incoming ?? -1
  const ready = useMemo(
    () => readyRows(rows, books.incoming, picks, earlier),
    [rows, books.incoming, picks, earlier],
  )
  const addition = passages.byLine.get(index)
  const incoming = books.incoming.lines[index]
  const binding = addition
    ? queue.cast.get(books.incoming.p.scenes[addition.source].blocks[incoming.index].speaker)
    : undefined
  const mappedName = binding?.existing
    ? books.current.p.characters.find((c) => c.id === binding.existing)?.name
    : binding?.name
  const available = ready.length
  const matched = plan.scenes.filter(Boolean).length
  const navigate = (row: Row) => {
    select(row)
    read(true)
  }
  useLayoutEffect(() => {
    if (active) cursor.current = plan.rows.indexOf(active)
    const panel = list.current
    const current = panel?.querySelector("[aria-current]")
    if (panel && panel.clientHeight) current?.scrollIntoView({ block: "nearest" })
  }, [active, reading, query, mode, cursor, plan])
  function change(pick?: Pick) {
    const next = new Map(picks)
    if (pick?.text) remember(index, pick.text)
    if (pick) next.set(index, pick)
    else next.delete(index)
    set(next)
  }
  return (
    <>
      <Modal.Backdrop
        isOpen
        isDismissable={false}
        isKeyboardDismissDisabled={busy || modal || !!dialog || !!placing}
        onOpenChange={(v) => {
          if (!v && !busy && !modal && !dialog && !placing) close()
        }}
      >
        <Modal.Container placement="center" size="full">
          <Modal.Dialog className="cd-desk" aria-label={t("cdTitle")}>
            <header className="cd-top">
              <Icon label={t("back")} run={back} disabled={busy}>
                <ArrowLeft />
              </Icon>
              <FileDiff size={17} />
              <strong className="ellipsis" title={saved}>
                {saved ?? t("cdTitle")}
              </strong>
              <span className="ellipsis">
                {title} · #{books.base.p.revision} → #{books.current.p.revision} · {books.incoming.p.title}
              </span>
              <Tooltip delay={500}>
                <Button
                  size="sm"
                  variant="ghost"
                  aria-label={t("dsSave")}
                  onPress={save}
                  isDisabled={busy}
                  className={"ds-save" + (dirty ? " is-dirty" : "")}
                >
                  {saved && !dirty ? <Check size={15} /> : <Save size={15} />}
                  <span>{t(saved && !dirty ? "saved" : "dsSave")}</span>
                </Button>
                <Tooltip.Content>{t("dsSave")}</Tooltip.Content>
              </Tooltip>
              <Button
                size="sm"
                className="ds-check"
                isDisabled={disabled || !total}
                onPress={() => void check()}
              >
                {busy && <Spinner size="sm" />}
                <span className="ellipsis">
                  {t("mergeCompare")} · {total}
                </span>
              </Button>
              <Icon label={t("close")} run={close} disabled={busy}>
                <X />
              </Icon>
            </header>
            {notice((index) => {
              const row = plan.rows[index]
              if (!row) return
              filter(row.state === "same" ? "all" : "changes")
              scope("")
              search("")
              navigate(row)
            })}
            <div className="cd-layout" data-reading={reading}>
              <aside>
                <div className="cd-row cd-matches">
                  <b>
                    {t("scenes")} · {matched} / {plan.scenes.length}
                  </b>
                  <Button size="sm" variant="ghost" onPress={() => open("scenes")} isDisabled={disabled}>
                    <Link2 size={13} />
                    {t("cdScenes")}
                  </Button>
                </div>
                <Lookup
                  label={t("bdFilter")}
                  selected={scoped || "all"}
                  choose={(v) => scope(v === "all" ? "" : v)}
                  rows={scenes}
                />
                {passages.groups.length > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    className="cd-add"
                    isDisabled={disabled}
                    onPress={() => place(addition?.id ?? passages.groups[0].id)}
                  >
                    <ListPlus size={15} />
                    <span className="ellipsis">{t("daTitle")}</span>
                    <span>
                      {queue.items.size} / {passages.groups.length}
                    </span>
                  </Button>
                )}
                <label className="cd-search">
                  <Search size={15} aria-hidden="true" />
                  <Input
                    type="search"
                    aria-label={t("wlLineSearch")}
                    placeholder={t("wlLineSearch")}
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                </label>
                <div className="cd-row cd-actions">
                  <Menu label={t("filter")} items={options} select={(k) => filter(k as Filter)}>
                    <ListFilter size={14} />
                    <span className="ellipsis">
                      {t(filters[mode])} · {rows.length}
                    </span>
                    <ChevronDown size={13} />
                  </Menu>
                  <Icon
                    label={t("cdSelect") + " · " + available}
                    disabled={disabled || !available}
                    run={() => set(selectReady(ready, picks))}
                  >
                    <CheckCheck />
                  </Icon>
                  <Icon
                    label={t("lkReset")}
                    disabled={disabled || !total}
                    run={() => {
                      set(new Map())
                      updateQueue(emptyQueue())
                    }}
                  >
                    <X />
                  </Icon>
                </div>
                <div className="cd-results" ref={list}>
                  {!rows.length && <small>{t("noResults")}</small>}
                  <Windowed size={18} items={rows} label={t("lines")} cursor={{ index: at, select }}>
                    {(row) => {
                      const { base, current, incoming } = versions(row, books)
                      const l = incoming ?? base!
                      const picked = picks.get(row.incoming ?? -1)
                      const wording =
                        picked?.text ?? (row.state === "local" && current ? current.text : l.text)
                      return (
                        <Button
                          key={row.incoming ?? "b" + row.base}
                          variant="ghost"
                          className="cd-item"
                          data-state={row.state}
                          aria-current={row === active ? "true" : undefined}
                          onPress={() => navigate(row)}
                        >
                          <span className="cd-item-meta">
                            <small className="ellipsis">
                              {name(incoming ? books.incoming : books.base, l.scene)}
                            </small>
                            <small>
                              {picked || queued.has(row.incoming ?? -1) ? <Check size={14} /> : null}
                              {!picked && earlier.has(row.incoming ?? -1)
                                ? t("mergeDrafts")
                                : t(states[row.state])}
                            </small>
                          </span>
                          <span className="ellipsis" dir="auto">
                            {wording || (l.kind === "choice" ? t("continue") + " → " + l.cue : "—")}
                          </span>
                        </Button>
                      )
                    }}
                  </Windowed>
                </div>
              </aside>
              <section className="cd-content">
                <nav className="cd-row">
                  <Button size="sm" className="cd-return" variant="ghost" onPress={() => read(false)}>
                    <ArrowLeft size={13} />
                    {t("changes")}
                  </Button>
                  <b>
                    {active ? at + 1 : 0} / {rows.length}
                  </b>
                  <Icon label={t("mwPrev")} disabled={at <= 0} run={() => select(rows[at - 1])}>
                    <ChevronLeft />
                  </Icon>
                  <Icon
                    label={t("mwNext")}
                    disabled={at < 0 || at + 1 >= rows.length}
                    run={() => select(rows[at + 1])}
                  >
                    <ChevronRight />
                  </Icon>
                </nav>
                {active ? (
                  <LineReview
                    key={index + "-" + active.base}
                    books={books}
                    plan={plan}
                    row={active}
                    pick={picks.get(index)}
                    earlier={earlier.get(index)}
                    set={change}
                    disabled={disabled}
                    add={addition ? () => place(addition.id) : undefined}
                    mappedName={mappedName}
                    queued={!!addition && queue.items.has(addition.id)}
                    context={
                      addition ? (
                        <PassagePreview
                          books={books}
                          plan={plan}
                          queue={queue}
                          group={addition}
                          index={books.incoming.lines[index].index}
                        />
                      ) : undefined
                    }
                    align={() => open("lines")}
                  />
                ) : (
                  <div className="cd-empty">
                    <FileDiff size={26} />
                    <strong>{t("noResults")}</strong>
                    <small>{t("cdHint")}</small>
                  </div>
                )}
              </section>
            </div>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
      {placing && (
        <PlacePassage
          options={passages}
          queue={queue}
          update={updateQueue}
          books={books}
          plan={plan}
          active={placing}
          close={() => place(undefined)}
        />
      )}
      {dialog && (
        <Match
          mode={dialog}
          books={books}
          plan={plan}
          links={links}
          row={active}
          scene={scoped}
          assign={assign}
          close={() => open(undefined)}
        />
      )}
    </>
  )
}
