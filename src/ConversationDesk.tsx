import { useContext, useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import {
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  BookOpen,
  Check,
  CornerDownLeft,
  GitMerge,
  GitFork,
  List,
  LockKeyhole,
  MessagesSquare,
  MoveRight,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Search,
  Split,
  TriangleAlert,
  Undo2,
  Workflow,
  X,
} from "lucide-react"
import { call } from "./api"
import { Language, failure, useT, type Key } from "./i18n"
import { move, number, sceneLabel, type Project, type Scene, type Choice } from "./model"
import { choiceNames, choiceLabels, variableIndex } from "./stateModel"
import { fold } from "./navigation"
import { Field, Icon, Popup, SelectionMark } from "./ui"
import { Windowed } from "./Windowed"
import { Lookup } from "./KnowledgeEditor"
import type { Frame } from "./PlayState"
import { TopicDraft } from "./TopicDraft"
import { useStructureSearch } from "./useStructureSearch"
import { addReturn, incoming, returns, setOnce, type Edge } from "./conversations"
import "./conversations.css"

type Props = {
  project: Project
  scene: Scene
  choose: (id: string) => void
  go: (scene: string, block?: string) => void
  edit: (scene: string, value?: Choice) => void
  map: () => void
  change: (next: Project) => void
  commit?: (next: Project) => Promise<Project>
  failed?: (error: unknown) => void
  launch: (path: string[]) => void
}
type Context = ReturnType<typeof useIndex>
function useIndex(project: Project) {
  const t = useT(),
    language = useContext(Language)
  return useMemo(
    () => ({
      ...incoming(project),
      speakers: new Map(project.characters.map((c) => [c.id, c.name])),
      names: choiceNames(project, t),
      variables: variableIndex(project.variables),
      rows: project.scenes.map((s, i) => ({
        id: s.id,
        label: s.title,
        detail: sceneLabel(s, i) + " · " + t("choices") + " " + s.choices.length,
      })),
    }),
    [project, language],
  )
}
const kinds = { self: "chLoop", direct: "chDirect", route: "chRoute", leaves: "chLeaves" } as const
function Lines({ scene, index }: { scene: Scene; index: Context }) {
  const t = useT()
  return (
    <div key={scene.id} className="ch-lines">
      <Windowed items={scene.blocks} size={20} label={t("script")}>
        {(b) => (
          <div key={b.id} className={"ch-line " + b.kind}>
            {b.speaker && <strong>{index.speakers.get(b.speaker)}</strong>}
            <p>{b.text}</p>
          </div>
        )}
      </Windowed>
    </div>
  )
}
function Reply({
  scene,
  project,
  index,
  failed,
}: Pick<Props, "scene" | "project" | "failed"> & { index: Context }) {
  const t = useT()
  const [detail, receive] = useState<{ project: Project; scene: Scene; full?: Scene; error?: unknown }>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (!project.paged) return
    const task = new AbortController()
    const position = project.scenes.indexOf(scene)
    call<{ scene: Scene }>(
      "scriptScene",
      {
        id: project.id,
        revision: project.revision,
        position,
        sceneId: scene.id,
      },
      task.signal,
    )
      .then(({ scene: full }) => {
        if (!task.signal.aborted) receive({ project, scene, full })
      })
      .catch((error) => {
        if (task.signal.aborted) return
        receive({ project, scene, error })
        failed?.(error)
      })
    return () => task.abort()
  }, [project, scene, attempt])
  if (!project.paged) return <Lines scene={scene} index={index} />
  const current = detail?.project === project && detail.scene === scene ? detail : undefined
  if (current?.error)
    return (
      <div role="alert">
        {failure(t, current.error)}
        <Button size="sm" variant="secondary" onPress={() => retry(attempt + 1)}>
          {t("retry")}
        </Button>
      </div>
    )
  return current?.full ? (
    <Lines scene={current.full} index={index} />
  ) : (
    <Spinner size="sm" aria-label={t("loading")} />
  )
}

function Links({
  items,
  index,
  label,
  edit,
}: {
  items: Edge[]
  index: Context
  label: Key
  edit: Props["edit"]
}) {
  const t = useT()
  if (!items.length) return null
  return (
    <div className="ch-links">
      <h3>
        {t(label)} <small>{items.length}</small>
      </h3>
      <Windowed items={items} size={8} label={t(label)}>
        {(e) => (
          <Button variant="ghost" size="sm" key={e.choice.id} onPress={() => edit(e.scene.id, e.choice)}>
            <GitFork />
            <span>{index.names.get(e.choice.id)}</span>
            <ArrowUpRight />
          </Button>
        )}
      </Windowed>
    </div>
  )
}
type PathProps = Pick<Props, "launch" | "project" | "failed"> & { index: Context; start: Scene }
function Rehearse({ index, start, launch, project, failed }: PathProps) {
  const t = useT()
  const [path, follow] = useState<string[]>([])
  const [result, receive] = useState<{
    project: Project
    path: string[]
    frame?: Frame
    scene?: Scene
    error?: unknown
  }>()
  useEffect(() => {
    const task = new AbortController()
    const request = { path, start: start.id, initial: [] }
    async function run() {
      if (project.paged) {
        const { id, revision } = project
        return call<{ frame: Frame; scene: Scene }>(
          "scriptPlay",
          {
            id,
            revision,
            route: { ...request, initialValues: {} },
          },
          task.signal,
        )
      }
      return { frame: await call<Frame>("play", { project, ...request }, task.signal) }
    }
    run()
      .then((value) => {
        if (!task.signal.aborted) receive({ project, path, ...value })
      })
      .catch((error) => {
        if (task.signal.aborted) return
        receive({ project, path, error })
        if (project.paged) failed?.(error)
      })
    return () => task.abort()
  }, [project, path, start.id])
  const valid = result?.project === project && result.path === path
  const frame = valid ? result.frame : undefined
  const here = frame && (result?.scene ?? index.scenes.get(frame.sceneId))
  const available = new Set(frame?.available),
    blocked = new Map(frame?.blocked.map((row) => [row.id, row]))
  const steps = path.map((id, i) => ({ id, i }))
  return (
    <div className="ch-split ch-rehearse">
      <section className="ch-stage" key={path.length}>
        {frame && here ? (
          <div>
            <div className="ch-row">
              <MessagesSquare />
              <h2>{here.title}</h2>
              <span className="spacer" />
              <small>
                {t("chReady")} · {available.size} / {here.choices.length}
              </small>
            </div>
            {!path.length && <p className="ch-note">{t("chPractice")}</p>}
            <Lines scene={here} index={index} />
            <div className="ch-answers">
              <Windowed items={here.choices} size={25} label={t("choices")}>
                {(c, i) => {
                  const enabled = available.has(c.id)
                  const reason = blocked.get(c.id)
                  const used = reason?.consumed
                  const rule = choiceLabels(
                    {
                      ...c,
                      once: false,
                      condition: reason?.flagBlocked === false ? "" : c.condition,
                      prior:
                        c.prior && reason?.priorFailed?.length
                          ? {
                              ...c.prior,
                              tests: c.prior.tests.filter((_, i) => reason.priorFailed?.includes(i)),
                            }
                          : undefined,
                      logic:
                        c.logic &&
                        reason?.failed?.length &&
                        (c.logic.mode === "all" || reason.failed.length === c.logic.tests.length)
                          ? { ...c.logic, tests: c.logic.tests.filter((_, i) => reason.failed?.includes(i)) }
                          : undefined,
                    },
                    index.variables,
                    t,
                    index.names,
                  )
                  return (
                    <Button
                      key={c.id}
                      variant={enabled ? "secondary" : "ghost"}
                      isDisabled={!enabled}
                      onPress={() => follow([...path, c.id])}
                    >
                      <span className="ch-order">
                        {enabled ? number(i) : used ? <Check /> : <LockKeyhole />}
                      </span>
                      <span>
                        <strong>{c.label || t("continue")}</strong>
                        {!enabled && (
                          <small>{used ? t("chSpent") : t("chLocked") + " · " + rule.condition}</small>
                        )}
                      </span>
                      {enabled && <MoveRight />}
                    </Button>
                  )
                }}
              </Windowed>
            </div>
            {!available.size && (
              <p className={here.choices.length ? "ch-warning" : "ch-note"} role="status">
                {t(here.choices.length ? "chNoWay" : "chEnd")}
              </p>
            )}
          </div>
        ) : valid && result.error ? (
          <p role="alert">
            {t("chLost")} {failure(t, result.error)}
          </p>
        ) : (
          <Spinner size="sm" />
        )}
      </section>
      <aside className="ch-inspector">
        <div className="ch-row">
          <h2>
            {t("chTrail")} <small>{path.length}</small>
          </h2>
          <span className="spacer" />
          <Icon disabled={!path.length} label={t("chBack")} run={() => follow(path.slice(0, -1))}>
            <Undo2 />
          </Icon>
          <Icon disabled={!path.length && !result?.error} label={t("chRestart")} run={() => follow([])}>
            <RotateCcw />
          </Icon>
        </div>
        <Button variant="tertiary" size="sm" isDisabled={!frame} onPress={() => launch(path)}>
          <Play />
          {t("chGoPlay")}
        </Button>
        <div className="ch-path">
          <h3>{start.title}</h3>
          <Windowed items={steps} size={24} last label={t("chTrail")}>
            {({ id, i }) => {
              const c = index.byId.get(id)?.choice
              return (
                <Button
                  variant="ghost"
                  size="sm"
                  key={i}
                  aria-label={t("chRollback") + " · " + number(i) + " · " + (c?.label || t("continue"))}
                  onPress={() => follow(path.slice(0, i))}
                >
                  <span className="ch-order">{number(i)}</span>
                  <span>
                    {c?.label || t("continue")}
                    <small>{index.scenes.get(c?.target ?? "")?.title}</small>
                  </span>
                  <Undo2 />
                </Button>
              )
            }}
          </Windowed>
        </div>
      </aside>
    </div>
  )
}

export default function ConversationDesk(props: Props) {
  const { project, scene, choose, go, map } = props
  const t = useT()
  const index = useIndex(project)
  const [test, rehearse] = useState(false)
  return (
    <div className="ch" aria-label={t("chTitle")}>
      <div className="ch-head">
        <div className="ch-row">
          <MessagesSquare />
          <h2>{t("conversations")}</h2>
        </div>
        <div className="ch-select">
          <Lookup label={t("chHub")} selected={scene.id} choose={choose} rows={index.rows} />
        </div>
        <div className="ch-row">
          <Icon label={t("script")} run={() => go(scene.id)}>
            <BookOpen />
          </Icon>
          <Icon label={t("map")} run={map}>
            <Workflow />
          </Icon>
        </div>
        <span className="spacer" />
        <div className="ch-mode">
          <Button size="sm" variant="ghost" aria-pressed={!test} onPress={() => rehearse(false)}>
            <List />
            {t("chTopics")}
          </Button>
          <Button size="sm" variant="ghost" aria-pressed={test} onPress={() => rehearse(true)}>
            <Play />
            {t("chTest")}
          </Button>
        </div>
      </div>
      {test ? (
        <Rehearse
          key={scene.id}
          start={scene}
          {...{ project, index, launch: props.launch, failed: props.failed }}
        />
      ) : (
        <Topics key={scene.id} {...props} index={index} />
      )}
    </div>
  )
}
function Topics({
  project,
  scene,
  index,
  go,
  choose,
  edit,
  change,
  commit,
  failed,
}: Props & { index: Context }) {
  const t = useT()
  const [selected, select] = useState(""),
    [query, search] = useState(""),
    [filter, pick] = useState("all")
  const [marked, mark] = useState<Set<string>>(new Set())
  const [adding, create] = useState(false),
    [back, returnTo] = useState(""),
    [label, rename] = useState(t("chReturn"))
  const [busy, wait] = useState(false),
    [error, fail] = useState<unknown>()
  const current = useRef(project)
  current.current = project
  const routes = useMemo(() => returns(index, scene), [index, scene])
  const all = scene.choices
  const searchResult = useStructureSearch(project.paged ? project : undefined, query, failed, true)
  const matches = useMemo(() => {
    const q = fold(query).trim()
    const hit = new Map<string, boolean>()
    return all.filter((c) => {
      if (
        filter === "return" ? routes.kind(c) === "leaves" : filter === "exit" && routes.kind(c) !== "leaves"
      )
        return false
      if (!q || fold(c.label + " " + c.id).includes(q)) return true
      if (searchResult.ids?.has(c.target)) return true
      if (!hit.has(c.target)) {
        const s = index.scenes.get(c.target)
        hit.set(
          c.target,
          !!s &&
            (fold(s.title).includes(q) ||
              s.blocks.some((b) => fold((index.speakers.get(b.speaker) ?? "") + " " + b.text).includes(q))),
        )
      }
      return hit.get(c.target)
    })
  }, [all, query, filter, routes, index, searchResult.ids])
  const incomplete = searchResult.pending || !!searchResult.error
  const checked = matches.filter((c) => marked.has(c.id))
  const choice = matches.find((c) => c.id === selected) ?? matches[0]
  const list = useRef<HTMLDivElement>(null)
  const position = matches.indexOf(choice)
  useEffect(() => {
    const box = list.current
    const row = box?.querySelector<HTMLElement>('.ch-item[data-active="true"]')
    if (!box || !row) return
    if (position % 40 === 0) box.scrollTop = 0
    else {
      const area = box.getBoundingClientRect(),
        item = row.getBoundingClientRect()
      if (item.top < area.top) box.scrollTop += item.top - area.top
      else if (item.bottom > area.bottom) box.scrollTop += item.bottom - area.bottom
    }
  }, [choice?.id, position])
  const dest = choice && index.scenes.get(choice.target)
  const rule = choice && choiceLabels(choice, index.variables, t, index.names)
  const inbound = ((dest && index.to.get(dest.id)) || []).filter((e) => e.choice !== choice)
  const prior = choice?.prior?.tests.flatMap((r) => index.byId.get(r.choice) ?? []) ?? []
  const slot = all.indexOf(choice)
  const target = index.scenes.get(back)
  const next = target && addReturn(project, target, scene, label)
  async function apply(next: Project, id?: string) {
    if (next === project) throw { code: "chCheck" }
    if (commit) next = await commit(next)
    else await call("validate", { project: next })
    if (current.current !== project) throw { code: "chLost" }
    change(next)
    if (id) {
      select(id)
      search("")
      pick("all")
      create(false)
    }
    returnTo("")
    mark(new Set())
  }
  function update(next: Project) {
    if (busy || next === project) return
    fail(undefined)
    wait(true)
    void apply(next)
      .catch(fail)
      .finally(() => wait(false))
  }
  function shift(delta: number) {
    const choices = move(all, slot, delta)
    select(choice.id)
    update({ ...project, scenes: project.scenes.map((s) => (s === scene ? { ...s, choices } : s)) })
  }
  const bulk = (once: boolean) => update(setOnce(project, scene, new Set(checked.map((c) => c.id)), once))
  const route = choice ? routes.path(choice) : []
  return (
    <>
      <div className="ch-tools">
        <div className="row search ch-find">
          <Search />
          <Input
            placeholder={t("chFilter")}
            aria-label={t("chFilter")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          {query && (
            <Icon label={t("clear")} run={() => search("")}>
              <X />
            </Icon>
          )}
        </div>
        <div className="ch-mode">
          {(
            [
              ["all", "chAll"],
              ["return", "chLoop"],
              ["exit", "chLeaves"],
            ] as const
          ).map(([v, k]) => (
            <Button variant="ghost" size="sm" key={v} aria-pressed={filter === v} onPress={() => pick(v)}>
              {t(k)}
            </Button>
          ))}
        </div>
        <span className="spacer" />
        <Button size="sm" variant="tertiary" onPress={() => edit(scene.id)}>
          <Split />
          {t("newChoice")}
        </Button>
        <Button size="sm" onPress={() => create(true)}>
          <Plus />
          {t("chAdd")}
        </Button>
      </div>
      {searchResult.pending && <Spinner size="sm" aria-label={t("loading")} />}
      {!!searchResult.error && (
        <div role="alert">
          {failure(t, searchResult.error)}
          <Button size="sm" variant="secondary" onPress={searchResult.retry}>
            {t("retry")}
          </Button>
        </div>
      )}
      {!!error && <p role="alert">{failure(t, error)}</p>}
      {!!all.length && !routes.hasExit && (
        <div className="ch-warning">
          <TriangleAlert />
          {t("chNoExit")}
        </div>
      )}
      {!all.length ? (
        <div className="ch-empty">
          <MessagesSquare />
          <h2>{t("chNone")}</h2>
          <p>{t("chStart")}</p>
        </div>
      ) : (
        <div className="ch-split">
          <section className="ch-topics" aria-label={t("chTopics")}>
            <div className="ch-bulk ch-row" inert={incomplete} aria-busy={searchResult.pending}>
              <SelectionMark
                label={t("chAll")}
                checked={!!matches.length && checked.length === matches.length}
                partial={!!checked.length && checked.length < matches.length}
                set={(v) => mark(new Set(v ? matches.map((c) => c.id) : []))}
              />
              <small>
                {checked.length || matches.length} / {all.length}
              </small>
              {checked.length ? (
                <>
                  <Button
                    variant="tertiary"
                    size="sm"
                    isDisabled={busy || checked.every((c) => c.once)}
                    onPress={() => bulk(true)}
                  >
                    {t("chOnce")}
                  </Button>
                  <Button
                    size="sm"
                    variant="tertiary"
                    isDisabled={busy || checked.every((c) => !c.once)}
                    onPress={() => bulk(false)}
                  >
                    {t("chReusable")}
                  </Button>
                </>
              ) : (
                <>
                  <h3>{t("chTopics")}</h3>
                  <span className="spacer" />
                  <small>{t("chStatus")}</small>
                </>
              )}
            </div>
            <div className="ch-list" ref={list}>
              {!incomplete && !matches.length && <p className="ch-empty">{t("noResults")}</p>}
              <Windowed
                items={matches}
                size={40}
                cursor={{ index: position, select: (c) => select(c.id) }}
                label={t("chTopics")}
              >
                {(c, i) => {
                  const reply = index.scenes.get(c.target)
                  const first = reply?.blocks.find((b) => b.text.trim())
                  const speaker = first && index.speakers.get(first.speaker)
                  const kind = routes.kind(c)
                  const name = c.label || t("continue")
                  return (
                    <div key={c.id} className="ch-item" data-active={choice === c}>
                      <SelectionMark
                        label={name}
                        checked={marked.has(c.id)}
                        set={(v) => {
                          const ids = new Set(marked)
                          if (v) ids.add(c.id)
                          else ids.delete(c.id)
                          mark(ids)
                        }}
                      />
                      <Button
                        size="sm"
                        variant="ghost"
                        onPress={() => select(c.id)}
                        aria-pressed={choice === c}
                      >
                        <span className="ch-order">{number(i)}</span>
                        <span className="ch-sample">
                          <strong>{name}</strong>
                          <small>
                            {speaker && <b>{speaker} · </b>}
                            {first?.text || reply?.title}
                          </small>
                          <span className="ch-badges">
                            <span>{t(c.once ? "chOnce" : "chReusable")}</span>
                            {(c.prior || c.condition || !!c.logic?.tests.length) && (
                              <span>
                                <LockKeyhole />
                                {t("chGuard")}
                              </span>
                            )}
                            {(index.to.get(c.target)?.length ?? 0) > 1 && (
                              <span>
                                <GitMerge />
                                {t("chShared")}
                              </span>
                            )}
                          </span>
                        </span>
                        <span className={"ch-kind " + kind}>
                          {kind === "leaves" ? <MoveRight /> : <CornerDownLeft />}
                          {t(kinds[kind])}
                        </span>
                      </Button>
                    </div>
                  )
                }}
              </Windowed>
            </div>
          </section>
          <aside className="ch-inspector" aria-label={t("chSide")} key={choice?.id}>
            {choice && dest && (
              <>
                <div className="ch-row">
                  <h3>{t("chSide")}</h3>
                  <span className="spacer" />
                  <Icon label={t("up")} disabled={busy || slot <= 0} run={() => shift(-1)}>
                    <ArrowUp />
                  </Icon>
                  <Icon label={t("down")} disabled={busy || slot + 1 >= all.length} run={() => shift(1)}>
                    <ArrowDown />
                  </Icon>
                  <Button variant="tertiary" size="sm" onPress={() => edit(scene.id, choice)}>
                    <Pencil />
                    {t("chEdit")}
                  </Button>
                </div>
                <h2>{choice.label || t("continue")}</h2>
                {(rule.condition || rule.effect) && (
                  <div className="ch-rule">
                    {rule.condition && (
                      <p>
                        <b>{t("condition")}</b> {rule.condition}
                      </p>
                    )}
                    {rule.effect && (
                      <p>
                        <b>{t("effect")}</b> {rule.effect}
                      </p>
                    )}
                  </div>
                )}
                <div className="ch-reply">
                  <div className="ch-row">
                    <small>{t("chScene")}</small>
                    <span className="spacer" />
                    <Icon label={t("chOpen")} run={() => go(dest.id)}>
                      <BookOpen />
                    </Icon>
                    <Icon label={t("chJump")} disabled={dest.id === scene.id} run={() => choose(dest.id)}>
                      <ArrowUpRight />
                    </Icon>
                  </div>
                  <h3>{dest.title}</h3>
                  <Reply scene={dest} project={project} index={index} failed={failed} />
                </div>
                {inbound.length > 0 && <p className="ch-note">{t("chMultiple")}</p>}
                <Links items={prior} label="chDepends" {...{ index, edit }} />
                <Links items={index.users.get(choice.id) ?? []} label="chOpens" {...{ index, edit }} />
                <Links items={inbound} label="chIncoming" {...{ index, edit }} />
                {!!route.length && (
                  <>
                    <Links items={route} label="chPath" {...{ index, edit }} />
                    <small>{t("chGraph")}</small>
                  </>
                )}
                {routes.kind(choice) === "leaves" && <small>{t("chUnreachable")}</small>}
                {scene !== dest && !dest.choices.some((c) => c.target === scene.id) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => {
                      rename(t("chReturn"))
                      returnTo(dest.id)
                    }}
                  >
                    <CornerDownLeft />
                    {t("chAddReturn")}
                  </Button>
                )}
              </>
            )}
          </aside>
        </div>
      )}
      {adding && (
        <TopicDraft
          project={project}
          scene={scene}
          exit={routes.hasExit}
          close={() => create(false)}
          apply={apply}
        />
      )}
      {target && next && (
        <Popup
          title={t("chAddReturn")}
          button={t("chAddReturn")}
          close={() => returnTo("")}
          disabled={next === project}
          submit={() => apply(next)}
        >
          <p>
            {target.title} → {scene.title}
          </p>
          <Field label={t("chReturnLabel")} value={label} change={rename} focus required />
          <small>{t("chReturnHelp")}</small>
        </Popup>
      )}
    </>
  )
}
