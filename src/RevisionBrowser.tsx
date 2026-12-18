import { useState, useMemo, useEffect, useContext } from "react"
import { Button, Input, Spinner, Disclosure } from "@heroui/react"
import {
  ArrowDownWideNarrow,
  ArrowUpWideNarrow,
  BookOpen,
  Bookmark,
  BookmarkPlus,
  ChevronDown,
  GitCompare,
  ListFilter,
  RotateCcw,
  Search,
} from "lucide-react"
import { useT, failure, Language } from "./i18n"
import { call } from "./api"
import { Icon, Menu, Popup } from "./ui"
import { type Project, sceneLabel } from "./model"
import { ScriptRevision } from "./ScriptRevision"
import { RevisionImpact } from "./RevisionImpact"
import { Comparison } from "./MergeSummary"
import { Windowed } from "./Windowed"
import { Stamp, RevisionRow, useDates } from "./RevisionParts"
import {
  authorKey,
  filterHistory,
  fullName,
  initialFilter,
  operations,
  type Revision,
  type LineTarget,
} from "./historyModel"
import { projectChanges } from "./projectChanges"

type Props = {
  rows: Revision[]
  project: Project
  inspect: (line: LineTarget) => void
  file: (row: Revision) => void
  restore: (fromRevision: number, reopenPaged?: boolean) => void
  busy: boolean
  blocked: boolean
}

export function RevisionBrowser({ rows, project, inspect, file, restore, busy, blocked }: Props) {
  const t = useT(),
    { date } = useDates()
  const language = useContext(Language)
  const [filter, search] = useState(initialFilter)
  const [filters, expand] = useState(false)
  const [selected, select] = useState(project.revision)
  const [peer, compare] = useState<number>()
  const [choosing, choose] = useState(false)
  const [reading, read] = useState(false)
  const [detail, show] = useState(false)
  const results = useMemo(() => filterHistory(rows, filter, t), [filter, rows, language])
  const counts = useMemo(() => rows.filter((r) => r.checkpoint).length, [rows])
  const { authors, actions } = useMemo(() => {
    const people = new Map<string, string>()
    const ops = new Set<Revision["operation"]>()
    for (const row of rows) {
      const key = authorKey(row.author)
      if (!people.has(key)) people.set(key, fullName(row.author, t))
      ops.add(row.operation)
    }
    return {
      authors: [{ id: "*", label: t("revAnyAuthor") }, ...[...people].map(([id, label]) => ({ id, label }))],
      actions: [
        { id: "*", label: t("revAnyAction") },
        ...[...ops].map((id) => ({ id, label: t(operations[id]) })),
      ],
    }
  }, [rows, language])
  function apply(next: Partial<typeof filter>) {
    search({ ...filter, ...next })
  }
  const row = results.find((r) => r.revision === selected) ?? results[0]
  const current = row?.revision === project.revision
  const other = rows.find((r) => r.revision === peer && peer !== row?.revision) ?? rows[current ? 1 : 0]
  const narrowed = filter.action || filter.author
  const name = (row: Revision) =>
    "#" +
    row.revision +
    " · " +
    (row.checkpoint?.name ??
      (row.revision === project.revision ? t("revHead") : t(operations[row.operation])))
  return (
    <section className="rev-layout" data-detail={detail}>
      <aside className="rev-list">
        <div className="rev-tools">
          <div className="row rev-tabs">
            <Button
              size="sm"
              aria-pressed={!filter.checkpoints}
              variant={!filter.checkpoints ? "secondary" : "ghost"}
              onPress={() => apply({ checkpoints: false })}
            >
              {t("revAll")} <small>{rows.length}</small>
            </Button>
            <Button
              size="sm"
              aria-pressed={filter.checkpoints}
              variant={filter.checkpoints ? "secondary" : "ghost"}
              onPress={() => apply({ checkpoints: true })}
            >
              <Bookmark />
              {t("revCheckpoints")} <small>{counts}</small>
            </Button>
          </div>
          <div className="row">
            <div className="search row">
              <Search size={14} />
              <Input
                aria-label={t("revSearch")}
                placeholder={t("revSearch")}
                value={filter.query}
                onChange={(e) => apply({ query: e.target.value })}
              />
            </div>
            <Icon
              label={t("filter")}
              className={filters || narrowed ? "rev-on" : ""}
              run={() => expand(!filters)}
            >
              <ListFilter />
            </Icon>
            <Icon
              label={t(filter.oldest ? "revNewest" : "revOldest")}
              run={() => apply({ oldest: !filter.oldest })}
            >
              {filter.oldest ? <ArrowUpWideNarrow /> : <ArrowDownWideNarrow />}
            </Icon>
          </div>
          {(filters || !!narrowed) && (
            <div className="rev-filters row">
              <Menu
                label={t("revAnyAuthor")}
                items={authors}
                select={(id) => apply({ author: id === "*" ? "" : id })}
              >
                <span className="ellipsis">
                  {authors.find((a) => a.id === filter.author)?.label ?? t("revAnyAuthor")}
                </span>
                <ChevronDown />
              </Menu>
              <Menu
                label={t("revAnyAction")}
                items={actions}
                select={(id) => apply({ action: id === "*" ? "" : id })}
              >
                <span className="ellipsis">
                  {actions.find((a) => a.id === filter.action)?.label ?? t("revAnyAction")}
                </span>
                <ChevronDown />
              </Menu>
            </div>
          )}
        </div>
        <div className="rev-timeline" key={JSON.stringify(filter)}>
          <Windowed items={results} size={30} label={t("history")}>
            {(r, i) => {
              const day = date(r.updatedAt)
              return (
                <div key={r.revision}>
                  {(i % 30 === 0 || date(results[i - 1].updatedAt) !== day) && <h3>{day}</h3>}
                  <RevisionRow
                    row={r}
                    active={r === row}
                    disabled={busy}
                    label={t(r.revision === project.revision ? "currentVersion" : "compare")}
                    select={() => {
                      select(r.revision)
                      compare(undefined)
                      show(true)
                      read(false)
                    }}
                  />
                </div>
              )
            }}
          </Windowed>
          {!row && (
            <div className="rev-empty">
              {t("revNoMatch")}
              <Button size="sm" variant="tertiary" onPress={() => search(initialFilter)}>
                {t("clear")}
              </Button>
            </div>
          )}
        </div>
      </aside>
      {!row ? (
        <div className="rev-empty">{t("revNoMatch")}</div>
      ) : (
        <section className="rev-content">
          <div className="rev-controls row">
            <Button size="sm" variant="ghost" className="rev-phone" onPress={() => show(false)}>
              {t("back")}
            </Button>
            {other && (
              <Button
                size="sm"
                variant="tertiary"
                className="rev-against"
                onPress={() => choose(true)}
                isDisabled={busy}
              >
                <GitCompare />
                <span className="ellipsis">
                  {t("revCompareTo")} {name(other)}
                </span>
                <ChevronDown />
              </Button>
            )}
            <span className="spacer" />
            {!row.checkpoint && (
              <Button size="sm" variant="secondary" isDisabled={busy} onPress={() => file(row)}>
                <BookmarkPlus />
                {t("revCheckpoint")}
              </Button>
            )}
          </div>
          {project.paged ? (
            <>
              <ScriptRevision
                key={row.revision + "-" + other?.revision}
                row={row}
                other={other}
                project={project}
                inspect={inspect}
                reading={reading || !other}
                read={read}
                preview={Preview}
                structure={Structure}
              />
              {!current && <RestoreBar row={row} disabled={blocked} restore={() => restore(row.revision)} />}
            </>
          ) : (
            <RevisionDetail
              key={row.revision + "-" + other?.revision}
              row={row}
              other={other}
              inspect={inspect}
              project={project}
              reading={reading || !other}
              read={read}
              disabled={blocked || current}
              restore={(paged) => restore(row.revision, paged)}
            />
          )}
          {choosing && (
            <Choose
              rows={rows}
              current={row.revision}
              close={() => choose(false)}
              select={(n) => {
                compare(n)
                read(false)
                choose(false)
              }}
            />
          )}
        </section>
      )}
    </section>
  )
}

function Choose({
  rows,
  current,
  close,
  select,
}: {
  rows: Revision[]
  current: number
  close: () => void
  select: (n: number) => void
}) {
  const t = useT(),
    { date } = useDates()
  const [query, filter] = useState("")
  const [named, toggle] = useState(false)
  const options = filterHistory(rows, { ...initialFilter, query, checkpoints: named }, t).filter(
    (r) => r.revision !== current,
  )
  return (
    <Popup title={t("revCompareTo") + " · #" + current} close={close}>
      <div className="row">
        <Input
          autoFocus
          fullWidth
          aria-label={t("revSearch")}
          placeholder={t("revSearch")}
          value={query}
          onChange={(e) => filter(e.target.value)}
        />
        <Button
          size="sm"
          variant={named ? "secondary" : "ghost"}
          aria-pressed={named}
          onPress={() => toggle(!named)}
        >
          <Bookmark />
          {t("revCheckpoints")}
        </Button>
      </div>
      {!options.length && <p>{t("revNoMatch")}</p>}
      <div className="rev-picker">
        <Windowed items={options} size={15} label={t("history")} key={query + named}>
          {(r) => (
            <RevisionRow
              key={r.revision}
              row={r}
              active={false}
              select={() => select(r.revision)}
              label={date(r.updatedAt)}
              disabled={false}
            />
          )}
        </Windowed>
      </div>
    </Popup>
  )
}
function RevisionDetail({
  row,
  other,
  project,
  inspect,
  disabled,
  restore,
  reading,
  read,
}: Pick<Props, "project" | "inspect"> & {
  row: Revision
  other?: Revision
  disabled: boolean
  restore: (reopenPaged?: boolean) => void
  reading: boolean
  read: (v: boolean) => void
}) {
  const t = useT()
  type Snapshot = Project | { id: string; revision: number; paged: true }
  const [pair, loaded] = useState<[Snapshot, Snapshot | undefined]>()
  const [error, fail] = useState<unknown>()
  const [all, show] = useState(false)
  useEffect(() => {
    let active = true
    const fetch = (n: number) =>
      n === project.revision ? project : call<Snapshot>("get", { id: project.id, revision: n, allowPagedPreview: true })
    Promise.all([fetch(row.revision), other && fetch(other.revision)])
      .then((value) => {
        if (active) loaded(value)
      })
      .catch((e) => {
        if (active) fail(e)
      })
    return () => {
      active = false
    }
  }, [project, row.revision, other?.revision])
  if (error)
    return (
      <p className="rev-alert" role="alert">
        {failure(t, error)}
      </p>
    )
  if (!pair) return <Spinner className="rev-spinner" aria-label={t("loading")} />
  const [snapshot, comparison] = pair
  if (!("scenes" in snapshot) || (comparison && !("scenes" in comparison))) {
    const reopenPaged = !("scenes" in snapshot)
    return (
      <>
        <ScriptRevision row={row} other={other} project={project} inspect={inspect}
          reading={reading} read={read} preview={Preview} structure={Structure} />
        {row.revision !== project.revision && (
          <RestoreBar row={row} disabled={disabled} reopenPaged={reopenPaged} restore={() => restore(reopenPaged)} />
        )}
      </>
    )
  }
  const [a, b] =
    comparison && comparison.revision < snapshot.revision ? [comparison, snapshot] : [snapshot, comparison]
  return (
    <>
      <div className="rev-scroll">
        <div className="rev-page">
          <Stamp row={row} />
          {b && (
            <div className="rev-modes row">
              <Button
                variant={!reading && !all ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={!reading && !all}
                onPress={() => {
                  read(false)
                  show(false)
                }}
              >
                {t("lines")}
              </Button>
              <Button
                variant={!reading && all ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={!reading && all}
                onPress={() => {
                  read(false)
                  show(true)
                }}
              >
                {t("revAnyAction")}
              </Button>
              <Button
                variant={reading ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={reading}
                onPress={() => read(true)}
              >
                <BookOpen />
                {t("script")} · #{snapshot.revision}
              </Button>
            </div>
          )}
          {reading || !b ? (
            <Preview project={snapshot} />
          ) : all ? (
            <Comparison before={a} result={b} label={"#" + a.revision} resultLabel={"#" + b.revision} />
          ) : (
            <>
              <RevisionImpact
                before={a}
                after={b}
                inspect={(lineId) => inspect({ lineId, fromRevision: a.revision })}
              />
              <Structure before={a} after={b} />
            </>
          )}
        </div>
      </div>
      {row.revision !== project.revision && <RestoreBar row={row} disabled={disabled} restore={() => restore()} />}
    </>
  )
}

function RestoreBar({ row, disabled, restore, reopenPaged }: {
  row: Revision
  disabled: boolean
  restore: () => void
  reopenPaged?: boolean
}) {
  const t = useT()
  return (
    <footer className="rev-foot row">
      <div>
        <strong>
          {t("revRestoreProject")} · #{row.revision}{reopenPaged && " · " + t("pgExpand")}
        </strong>
        <p>{t("revRestoreNote")}</p>
      </div>
      <Button size="sm" variant="secondary" isDisabled={disabled} onPress={restore}>
        <RotateCcw />
        {t("restore")}
      </Button>
    </footer>
  )
}

function Structure({ before, after }: { before: Project; after: Project }) {
  const t = useT(),
    language = useContext(Language)
  const summary = useMemo(() => projectChanges(before, after, t), [before, after, language])
  if (!summary.length) return null
  return (
    <Disclosure className="rev-outline">
      <Disclosure.Heading>
        <Disclosure.Trigger>
          {t("structure")} · {summary.length}
          <Disclosure.Indicator />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body>
          <Windowed items={summary} size={20} label={t("structure")}>
            {(c, i) => (
              <p key={i}>
                <small>{t(c.key)}</small> {c.name}
              </p>
            )}
          </Windowed>
        </Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  )
}
function Preview({ project, embedded }: { project: Project; embedded?: boolean }) {
  const t = useT()
  return (
    <section className="rev-preview">
      {!embedded && <h2>{project.title}</h2>}
      <Windowed items={project.scenes} size={8} label={t("scenes")}>
        {(s, i) => (
          <div key={s.id}>
            {!embedded && <strong>{sceneLabel(s, i)} · {s.title}</strong>}
            {s.heading && (!embedded || s.heading.length > 256) && <p>{s.heading}</p>}
            <Windowed items={s.blocks} size={18} label={t("lines")}>
              {(b, index) => {
                const prior = s.blocks[index - 1]
                const paired = index % 18 !== 0 && b.kind === "dialogue" &&
                  prior?.kind === "parenthetical" && prior.speaker === b.speaker
                return (
                  <div key={b.id} className={"rev-paragraph " + b.kind}>
                    {b.speaker && !paired && <b>{project.characters.find((c) => c.id === b.speaker)?.name}</b>}
                    <p dir="auto">{b.text}</p>
                  </div>
                )
              }}
            </Windowed>
            {s.choices.map((c) => (
              <p key={c.id}>→ {c.label || t("continue")}</p>
            ))}
          </div>
        )}
      </Windowed>
    </section>
  )
}
