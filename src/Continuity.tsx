import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, Input } from "@heroui/react"
import {
  ArrowDown,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Columns2,
  CornerDownRight,
  RefreshCw,
  GitBranch,
  Link2,
  Pencil,
  Play,
  Plus,
  Search,
  Split,
  Waypoints,
  X,
} from "lucide-react"
import { useContinuity, type ContinuityRequest } from "./useContinuity"
import { failure, useT } from "./i18n"
import { setupTiming } from "./beatAnchors"
import { Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import { number, type Project, type Storyline } from "./model"
import {
  checkIndex,
  concerns,
  descriptions,
  exampleRoute,
  filterBeats,
  indexBeats,
  outcomes,
  firstSplit,
  type BeatFilter,
  type Check as Review,
  type Entry,
  type Index,
  type Outcome,
  type Reading,
} from "./continuityModel"
import "./continuity.css"

type Props = {
  project: Project
  selected: string
  initial?: string
  select: (id: string) => void
  go: (scene: string, blockId?: string, choiceId?: string) => void
  edit: (entry: Entry) => void
  add: (story: Storyline) => void
  setup: (entry: Entry, mode: Reading) => void
  replay: (path: string[], name: string) => void
}
const paint = (color: string) => ({ "--ct-ink": color }) as CSSProperties

function Badge({ check }: { check?: Review }) {
  const t = useT()
  if (!check) return <CircleDashed aria-label={t("ctCheck")} />
  const { issues, complete } = check.result
  const label = issues.length ? t(descriptions[issues[0].code]) : complete ? t("ctPass") : t("ctPartial")
  if (issues[0]?.code === "needsPath") return <GitBranch aria-label={label} />
  const Mark = issues.length ? CircleAlert : complete ? CircleCheck : CircleDashed
  return <Mark className={issues.length ? "ct-warning" : complete ? "ct-ok" : ""} aria-label={label} />
}

type DetailProps = Pick<Props, "go" | "edit" | "setup" | "replay" | "project"> & {
  index: Index
  mode: Reading
  entry: Entry
  check?: Review
  busy: boolean
  focus: () => void
  jump: (row: Entry) => void
}
function SceneLink({ row, go }: { row: Entry; go: Props["go"] }) {
  const t = useT()
  const { scene, label } = row
  return scene ? (
    <Button
      size="sm"
      variant="ghost"
      className="ct-scene"
      onPress={() =>
        go(
          scene.id,
          row.beat.anchor?.kind === "line" ? row.beat.anchor.id : undefined,
          row.beat.anchor?.kind === "choice" ? row.beat.anchor.id : undefined,
        )
      }
      aria-label={t("issueScene") + " · " + scene.title}
    >
      <span className="ellipsis" dir="auto">
        {label} · {scene.title}
        {scene.omitted ? " · " + t("spOmitted") : ""}
      </span>
      <ArrowUpRight />
    </Button>
  ) : (
    <span className="ct-unplaced">{t("arcUnplaced")}</span>
  )
}

function beatLabel(row: Entry, owner: Storyline) {
  return row.story.id === owner.id ? row.beat.title : row.beat.title + " · " + row.story.title
}

function BeatCard({
  target,
  row,
  go,
  edit,
  missing,
  jump,
}: { target?: Entry; row: Entry; missing: boolean; jump?: Props["go"] } & Pick<Props, "go" | "edit">) {
  const t = useT()
  const note =
    target &&
    row.scene &&
    row.scene === target.scene &&
    setupTiming(row.scene, target.beat)(row.beat, row.story === target.story, row.index < target.index)
  return (
    <div className="ct-moment" style={paint(row.story.color)} data-missing={missing || undefined}>
      {target && target.story.id !== row.story.id && (
        <small className="ct-origin" dir="auto">
          {row.story.title}
        </small>
      )}
      <div className="ct-beat-top">
        <small>{number(row.index)}</small>
        {jump ? (
          <Button className="ct-link" size="sm" variant="ghost" onPress={() => jump(row.beat.id)}>
            <span dir="auto">{row.beat.title}</span>
          </Button>
        ) : (
          <strong dir="auto">{row.beat.title}</strong>
        )}
        <Icon label={t("arcEditBeat") + " · " + row.beat.title} run={() => edit(row)}>
          <Pencil />
        </Icon>
      </div>
      {row.beat.description && <p dir="auto">{row.beat.description}</p>}
      {row.caption && (
        <p className="ct-quote" dir="auto">
          {row.caption}
        </p>
      )}
      <SceneLink row={row} go={go} />
      {note && <p>{t(note)}</p>}
    </div>
  )
}

function Route({
  project,
  index,
  check,
  issue,
  entry,
  go,
  replay,
  other,
}: Pick<DetailProps, "project" | "index" | "entry" | "go" | "replay"> & {
  check: Review
  issue: Outcome
  other?: Outcome
}) {
  const t = useT()
  const example = useMemo(() => exampleRoute(project, index, check, issue), [project, index, check, issue])
  const split = useMemo(() => {
    if (!other || !example) return
    const alt = exampleRoute(project, index, check, other)
    if (alt) return firstSplit(example.path, alt.path)
  }, [other, project, index, check, example])
  const markers = new Map<string, Entry[]>()
  for (const id of [...(entry.beat.payoff?.setups ?? []), entry.beat.id]) {
    const row = index.byId.get(id)
    if (!row?.beat.sceneId) continue
    const titles = markers.get(row.beat.sceneId) ?? []
    titles.push(row)
    markers.set(row.beat.sceneId, titles)
  }
  if (!example) return null
  const { steps, path } = example
  const label = t(other ? descriptions[issue.code] : "ctRoute")
  return (
    <section className="ct-route" aria-label={label}>
      <div className="ct-route-head">
        <strong>
          {label} · {steps.length}
        </strong>
        <Button
          size="sm"
          variant="secondary"
          onPress={() => replay(path, entry.beat.title + " · " + t(descriptions[issue.code]))}
        >
          <Play />
          {t("ctLaunch")}
        </Button>
      </div>
      <Windowed
        key={JSON.stringify([issue.code, other?.code])}
        label={t("ctStep")}
        items={steps}
        size={20}
        last={!other}
        initialIndex={Math.min(split ?? 0, steps.length - 1)}
      >
        {({ scene, via }, i) => (
          <div className="ct-step" data-split={i === split || undefined} key={i}>
            <span>{number(i)}</span>
            <div>
              <small dir="auto">
                {i === split && <b>{t("qaChanged")} · </b>}
                {i === 0 ? t("ctAtStart") : via || t("continue")}
              </small>
              <Button
                size="sm"
                variant="ghost"
                className="ct-link"
                aria-label={t("qaGo") + " · " + number(i) + " · " + scene.title}
                onPress={() => go(scene.id)}
              >
                <span dir="auto">
                  {index.scenes.get(scene.id)?.label} · {scene.title}
                </span>
                <ArrowUpRight />
              </Button>
              {markers
                .get(scene.id)
                ?.filter(({ beat }) => beat.anchor?.kind !== "choice" || path[i] === beat.anchor.id)
                .map((row) => (
                  <div className="ct-marker" key={row.beat.id}>
                    <CornerDownRight />
                    <span dir="auto">{beatLabel(row, entry.story)}</span>
                  </div>
                ))}
            </div>
          </div>
        )}
      </Windowed>
    </section>
  )
}

function Detail({
  entry,
  check,
  index,
  mode,
  project,
  go,
  replay,
  setup,
  edit,
  jump,
  focus,
  busy,
}: DetailProps) {
  const t = useT()
  const { story, beat } = entry
  const rule = beat.payoff
  const examples = useMemo(
    () => (check ? outcomes(check, entry).filter((x) => mode === "paths" || x.code !== "neverReady") : []),
    [check, entry, mode],
  )
  const [selected, choose] = useState<Outcome["code"]>()
  const [compare, toggle] = useState(false)
  const current = examples.find((x) => x.code === selected) ?? examples[0]
  const other =
    mode === "paths" && current?.witness !== undefined
      ? (examples.find((x) => x !== current && x.code === "good") ??
        examples.find((x) => x !== current && x.witness !== undefined))
      : undefined
  const comparing = compare && !!other
  const missing = new Set(current && "missing" in current ? current.missing : [])
  const related = index.outgoing.get(beat.id)
  const message =
    current?.code === "needsPath"
      ? "baSwitch"
      : current?.code === "early"
        ? "ctMissing"
        : current?.code === "skipped"
          ? "ctEndHint"
          : current?.code === "unplaced"
            ? "ctNeedPlace"
            : current?.code === "unreachable"
              ? "ctNoPath"
              : current?.code === "neverReady"
                ? "ctNoSetup"
                : current?.code === "good"
                  ? mode === "outline"
                    ? "ctInOrder"
                    : check?.result.complete && !check.result.issues.length
                      ? "ctSound"
                      : "ctGood"
                  : undefined
  const canSet = !!rule || index.entries.length > 1
  return (
    <article className="ct-detail" style={paint(story.color)}>
      <header>
        <div>
          <small>
            <i />
            {story.title} · {number(entry.index)}
          </small>
          <h2 dir="auto">{beat.title}</h2>
        </div>
        <div className="ct-actions">
          <Icon label={t("arcEditBeat")} run={() => edit(entry)}>
            <Pencil />
          </Icon>
          {canSet && (
            <Button size="sm" onPress={() => setup(entry, mode)}>
              <Link2 />
              {t(rule ? "ctEdit" : "ctNew")}
            </Button>
          )}
        </div>
      </header>
      {rule && (
        <div className="ct-policy">
          <span>{t(rule.mode === "any" ? "ctAnySet" : "ctAllSet")}</span> ·{" "}
          {t(rule.required ? "ctRequired" : "ctOptional")}
        </div>
      )}
      {!rule ? (
        <div className="ct-intro">
          {entry.caption && (
            <p className="ct-quote" dir="auto">
              {entry.caption}
            </p>
          )}
          <SceneLink row={entry} go={go} />
          {beat.description && <p dir="auto">{beat.description}</p>}
          <strong>{t("ctNoRule")}</strong>
          <p>{t(canSet ? "ctGuide" : "ctCreate")}</p>
        </div>
      ) : (
        <>
          {check && !check.result.complete && (
            <div className="ct-limited">
              <CircleDashed />
              {t("ctLimit")}
              <Button size="sm" variant="secondary" isDisabled={busy} onPress={focus}>
                {t("ctFocus")}
              </Button>
            </div>
          )}
          <div className="ct-columns" data-comparing={comparing || undefined}>
            {!comparing && (
              <section className="ct-chain" aria-label={t("ctSetups")}>
                <h3>
                  <Waypoints />
                  {t("ctSetups")} · {rule.setups.length}
                </h3>
                {rule.setups.map((id) => {
                  const row = index.byId.get(id)
                  return (
                    row && (
                      <BeatCard
                        key={id}
                        row={row}
                        target={entry}
                        go={go}
                        edit={edit}
                        missing={missing.has(id)}
                        jump={() => jump(row)}
                      />
                    )
                  )
                })}
                <h3>
                  <ArrowDown />
                  {t("ctReveal")}
                </h3>
                <BeatCard row={entry} go={go} edit={edit} missing={missing.has(entry.beat.id)} />
              </section>
            )}
            <section className="ct-result" aria-label={t("ctIssue")}>
              <h3>
                {check && <Badge check={check} />}
                {t("ctIssue")}
              </h3>
              {busy && <div role="status">{t("ctCheck")}</div>}
              {check && (
                <>
                  <div className="ct-examples">
                    {examples.map((x) => (
                      <Button
                        size="sm"
                        variant={current === x ? "tertiary" : "ghost"}
                        key={x.code}
                        aria-pressed={x === current}
                        onPress={() => choose(x.code)}
                      >
                        {x.code === "good" ? (
                          <Check className="ct-ok" />
                        ) : x.code === "needsPath" ? (
                          <GitBranch />
                        ) : (
                          <CircleAlert className="ct-warning" />
                        )}
                        {t(descriptions[x.code])}
                      </Button>
                    ))}
                    {other && (
                      <Button
                        size="sm"
                        variant={comparing ? "secondary" : "ghost"}
                        aria-pressed={comparing}
                        onPress={() => toggle(!compare)}
                      >
                        <Columns2 />
                        {t("relCompare")}
                      </Button>
                    )}
                  </div>
                  {message && (
                    <p>
                      {t(message)}
                      {(current.code === "early" || current.code === "unplaced") && missing.size > 0 && (
                        <strong>
                          {" "}
                          · {[...missing].map((id) => beatLabel(index.byId.get(id)!, story)).join(", ")}
                        </strong>
                      )}
                    </p>
                  )}
                  {!current && !busy && <p>{t("ctUnknown")}</p>}
                  {mode === "paths" && current?.witness !== undefined && (
                    <div className="ct-routes">
                      <Route
                        entry={entry}
                        issue={current}
                        other={comparing ? other : undefined}
                        check={check}
                        project={project}
                        index={index}
                        replay={replay}
                        go={go}
                      />
                      {comparing && (
                        <Route
                          entry={entry}
                          issue={other}
                          other={current}
                          check={check}
                          project={project}
                          index={index}
                          replay={replay}
                          go={go}
                        />
                      )}
                    </div>
                  )}
                  {current?.code === "skipped" && mode === "outline" && (
                    <Button variant="secondary" size="sm" onPress={() => go(current.sceneId)}>
                      {index.scenes.get(current.sceneId)?.scene.title}
                      <ArrowUpRight />
                    </Button>
                  )}
                </>
              )}
            </section>
          </div>
        </>
      )}
      {related && (
        <section className="ct-outgoing">
          <h3>
            <Split />
            {t("ctOutgoing")} · {related.length}
          </h3>
          <Windowed items={related} label={t("ctRules")} size={20}>
            {(row) => (
              <Button
                variant="ghost"
                className="ct-link"
                size="sm"
                key={row.beat.id}
                onPress={() => jump(row)}
              >
                <span dir="auto">
                  {number(row.index)} · {beatLabel(row, story)}
                </span>
                <ArrowUpRight />
              </Button>
            )}
          </Windowed>
        </section>
      )}
    </article>
  )
}

export function Continuity(props: Props) {
  const { project, initial, selected, select } = props
  const t = useT()
  const index = useMemo(() => indexBeats(project, t), [project, t])
  const [mode, read] = useState<Reading>(() =>
    project.scenes.some((s) => s.choices.length) ? "paths" : "outline",
  )
  const [revision, refresh] = useState(0)
  const request = useMemo(
    () => (index.rules.length ? { project, mode, revision } : undefined),
    [project, mode, revision, index.rules.length],
  )
  const report = useContinuity(request)
  const [target, setTarget] = useState<ContinuityRequest>()
  const focused =
    target && target.project === project && target.mode === mode && target.revision === revision
      ? target
      : undefined
  const single = useContinuity(focused)
  const checks = useMemo(() => checkIndex(report?.data, single?.data), [report, single])
  const [query, search] = useState("")
  const [only, scope] = useState("")
  const [filter, show] = useState<BeatFilter>(() =>
    initial || !index.rules.length || !index.rules.some((e) => e.story.id === selected) ? "all" : "rules",
  )
  const [picked, pick] = useState<string | undefined>(
    () =>
      initial ??
      (filter === "all" ? index.entries : index.rules).find((row) => row.story.id === selected)?.beat.id,
  )
  const rows = useMemo(
    () => filterBeats(index, checks, filter, query, only),
    [index, checks, filter, query, only],
  )
  const selectedIndex = rows.findIndex((entry) => entry.beat.id === picked)
  const entry = rows[Math.max(selectedIndex, 0)]
  const active =
    project.storylines?.find((s) => s.id === (only || entry?.story.id || selected)) ?? project.storylines![0]
  const issue = single?.error ?? report?.error
  const waiting = !!request && !report
  const checking = waiting || (!!focused && !single)
  const tally = useMemo(() => {
    const matching = filterBeats(index, checks, "all", query, only)
    let fails = 0,
      rules = 0
    for (const row of matching) {
      if (row.beat.payoff) rules++
      if (concerns(checks.get(row.beat.id))) fails++
    }
    return { rules, fails, total: matching.length }
  }, [index, checks, query, only])
  const current = project.storylines?.find((s) => s.id === only)
  const [position, reset] = useState(0)
  const body = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const list = body.current?.querySelector(".ct-list")
    const row = list?.querySelector("[aria-pressed=true]")
    if (list && row && row.getBoundingClientRect().bottom > list.getBoundingClientRect().bottom) {
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top
    }
  }, [position])
  function clear() {
    show("all")
    search("")
    scope("")
    reset((i) => i + 1)
  }
  function choose(row: Entry) {
    pick(row.beat.id)
    select(row.story.id)
    if (window.matchMedia("(max-height: 590px)").matches) {
      requestAnimationFrame(() => {
        const view = body.current
        const detail = view?.querySelector(".ct-detail")
        if (view && detail)
          view.scrollTop += detail.getBoundingClientRect().top - view.getBoundingClientRect().top
      })
    }
  }
  function jump(row: Entry) {
    clear()
    choose(row)
  }
  const filters = [
    { id: "rules", text: t("ctRules"), count: tally.rules },
    { id: "attention", text: t("ctNeeds"), count: tally.fails },
    { id: "all", text: t("ctAll"), count: tally.total },
  ] as const
  return (
    <section className="ct" aria-label={t("ctTitle")}>
      <div className="ct-bar">
        <div className="ct-switch">
          {(["outline", "paths"] as const).map((id) => (
            <Button
              size="sm"
              key={id}
              variant={mode === id ? "tertiary" : "ghost"}
              aria-pressed={mode === id}
              onPress={() => {
                read(id)
                setTarget(undefined)
              }}
            >
              {id === "paths" ? <GitBranch /> : <BookOpen />}
              {t(id === "paths" ? "ctPaths" : "ctOutline")}
            </Button>
          ))}
        </div>
        <p>{t(mode === "paths" ? "ctPathsHint" : "ctOrderHint")}</p>
        {request && (
          <Icon label={t("ctRefresh")} disabled={checking} run={() => refresh((n) => n + 1)}>
            <RefreshCw />
          </Icon>
        )}
      </div>
      {!!issue && (
        <div className="ct-error" role="alert">
          {failure(t, issue)}
          <Button size="sm" variant="secondary" onPress={() => refresh((n) => n + 1)}>
            {t("retry")}
          </Button>
        </div>
      )}
      <div className="ct-body" ref={body}>
        <aside>
          <div className="ct-sidebar">
            <div className="arc-search">
              <Search size={14} />
              <Input
                aria-label={t("ctFind")}
                placeholder={t("ctFind")}
                value={query}
                onChange={(e) => search(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && query) {
                    e.stopPropagation()
                    search("")
                  }
                }}
              />
              {query && (
                <Icon label={t("clear")} run={() => search("")}>
                  <X />
                </Icon>
              )}
            </div>
            <div className="ct-scope">
              <Menu
                style="ct-menu"
                label={t("ctFilter")}
                items={[
                  { id: "+", label: t("ctAllStories") },
                  ...project.storylines!.map((story) => ({
                    id: story.id,
                    label: story.title,
                    icon: <i style={paint(story.color)} />,
                  })),
                ]}
                select={(id) => {
                  scope(id === "+" ? "" : id)
                  if (id !== "+") select(id)
                }}
              >
                <span className="ellipsis">{current?.title ?? t("ctAllStories")}</span>
                <ChevronDown />
              </Menu>
              <Icon label={t("arcAddBeat") + " · " + active.title} run={() => props.add(active)}>
                <Plus />
              </Icon>
            </div>
            <div className="ct-tabs">
              {filters.map((f) => (
                <Button
                  key={f.id}
                  variant="ghost"
                  size="sm"
                  aria-pressed={filter === f.id}
                  aria-label={f.text}
                  isDisabled={f.id === "attention" && waiting}
                  onPress={() => show(f.id)}
                >
                  {f.text} <small>{f.id === "attention" && waiting ? "…" : f.count}</small>
                </Button>
              ))}
            </div>
          </div>
          <div
            className="ct-list"
            key={JSON.stringify([position, only, query, filter])}
            aria-label={t("ctSelect")}
            role="group"
          >
            <Windowed items={rows} label={t("arcBeats")} size={45} initialIndex={Math.max(0, selectedIndex)}>
              {(row) => (
                <Button
                  className="ct-row"
                  key={row.beat.id}
                  variant="ghost"
                  style={paint(row.story.color)}
                  aria-pressed={row === entry}
                  aria-label={row.beat.title + " · " + row.story.title}
                  onPress={() => choose(row)}
                >
                  <i />
                  <div>
                    <span className="ellipsis" dir="auto">
                      {row.story.title}
                    </span>
                    <strong className="ellipsis" dir="auto">
                      {row.beat.title}
                    </strong>
                    <small className="ellipsis">
                      {row.scene ? row.label + " · " + row.scene.title : t("arcUnplaced")}
                    </small>
                  </div>
                  {row.beat.payoff ? (
                    <Badge check={checks.get(row.beat.id)} />
                  ) : index.outgoing.has(row.beat.id) ? (
                    <Split aria-label={t("ctOutgoing")} />
                  ) : null}
                </Button>
              )}
            </Windowed>
            {!entry && (
              <div className="ct-empty">
                <p>{waiting ? t("ctCheck") : t("ctNone")}</p>
                {!!index.entries.length && (
                  <Button size="sm" variant="secondary" onPress={clear}>
                    {t("ctClear")}
                  </Button>
                )}
              </div>
            )}
          </div>
        </aside>
        {entry ? (
          <Detail
            key={entry.beat.id + "|" + mode}
            {...props}
            entry={entry}
            index={index}
            mode={mode}
            check={checks.get(entry.beat.id)}
            busy={checking}
            focus={() => setTarget({ project, mode, revision, beatId: entry.beat.id })}
            jump={jump}
          />
        ) : (
          <div className="ct-empty">
            <Waypoints />
            <strong>{t(index.entries.length ? "ctNone" : "ctNoBeats")}</strong>
            <p>{t("ctGuide")}</p>
            {!index.entries.length && (
              <Button size="sm" onPress={() => props.add(active)}>
                <Plus />
                {t("arcAddBeat")}
              </Button>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
