import {
  useId,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react"
import { Button, ListBox, Modal, SearchField, Spinner, Tabs } from "@heroui/react"
import {
  Activity,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  Redo2,
  Undo2,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Route,
  Layers3,
  PanelLeft,
  Pencil,
  Plus,
  Waypoints,
  X,
} from "lucide-react"
import { call, commitScriptRevision, type Failure } from "./api"
import { labels, type Report, type Status } from "./beatCoverageModel"
import { failure, useT } from "./i18n"
import { palette, uid, type Beat } from "./model"
import { fold } from "./navigation"
import { PayoffEditor } from "./PayoffEditor"
import type { UnsentEdits } from "./sceneDraft"
import type { SceneRow } from "./SceneLookup"
import { ScriptPacing } from "./ScriptPacing"
import {
  ScriptStoryForm,
  type BeatRow,
  type StoryEdit,
  type StoryReceipt,
  type Track,
} from "./ScriptStoryForm"
import { Icon, StatusIcon, renderTab, tabPanel } from "./ui"
import { useStoryPage } from "./useStoryPage"
import { Windowed } from "./Windowed"
import "./script-storylines.css"

type Place = SceneRow & { count: number }
type Sheet = {
  revision: number
  catalog: Track[]
  storylineId?: string
  summary: string
  references: number
  sceneCount: number
  beats: BeatRow[]
  scenes: Place[]
  offset: number
  matches: number
  pageSize: number
}
const views = {
  beats: "arcOrder",
  script: "scriptOrder",
  current: "saScene",
  unplaced: "keUnplaced",
  scenes: "connected",
} as const
type Filter = {
  storylineId?: string
  view: keyof typeof views
  offset: number
  query: string
  locate?: string
}
const start: Filter = { view: "beats", query: "", offset: 0 }
type Props = {
  id: string
  revision: number
  current: SceneRow
  title: string
  unsentEdits?: UnsentEdits
  saved: (receipt: Pick<StoryReceipt, "id" | "revision" | "updatedAt">) => void
  close: (reload: boolean, target?: { scene: SceneRow; anchor?: Beat["anchor"] }) => void
}
function Search({ label, value, update }: { label: string; value: string; update: (s: string) => void }) {
  const t = useT()
  return (
    <SearchField value={value} onChange={update} aria-label={label}>
      <SearchField.Group>
        <SearchField.SearchIcon />
        <SearchField.Input placeholder={label} />
        <SearchField.ClearButton aria-label={t("clear")} />
      </SearchField.Group>
    </SearchField>
  )
}
function Catalog({
  items,
  selected,
  choose,
}: {
  items: Track[]
  selected?: string
  choose: (key: string) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const tracks = useMemo(() => {
    const q = fold(query.trim())
    return q ? items.filter((s) => fold(s.title + " " + s.id).includes(q)) : items
  }, [items, query])
  return (
    <>
      <Search label={t("filter") + " · " + t("storylines")} value={query} update={search} />
      <div className="psl-catalog">
        {!tracks.length && <small>{t("noResults")}</small>}
        <Windowed
          items={tracks}
          size={40}
          label={t("storylines")}
          key={query + ":" + selected}
          initialIndex={tracks.findIndex((s) => s.id === selected)}
        >
          {(story) => (
            <Button
              key={story.id}
              className="psl-track"
              aria-pressed={story.id === selected}
              variant={story.id === selected ? "secondary" : "ghost"}
              onPress={() => choose(story.id)}
            >
              <i style={{ background: story.color }} />
              <span className="psl-track-name">
                <strong className="ellipsis" title={story.title} dir="auto">
                  {story.title}
                </strong>
                <small>
                  {t(story.status)}
                  {story.here && " · " + t("noteHere")}
                </small>
              </span>
              <small>{story.count}</small>
            </Button>
          )}
        </Windowed>
      </div>
    </>
  )
}

function Sequence({
  panelId,
  coverage,
  sheet,
  filter,
  current,
  open,
  setups,
  visit,
  move,
  focus,
}: {
  panelId: string
  coverage?: Map<string, Status>
  sheet: Sheet
  filter: Filter
  current: SceneRow
  open: (row: BeatRow, scene?: SceneRow) => void
  setups: (row: BeatRow, scene?: SceneRow) => void
  move: (row: BeatRow, delta: number) => void
  focus: { current: number | "payoff" }
  visit: (scene: SceneRow, anchor?: Beat["anchor"]) => void
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const places = new Map(sheet.scenes.map((s) => [s.id, s]))
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    el.scrollTop = 0
    const selected = el.querySelector("[data-selected=true]")
    selected?.scrollIntoView({ block: "nearest" })
    if (focus.current === "payoff") {
      selected?.querySelector<HTMLButtonElement>(".psl-payoff")?.focus({ preventScroll: true })
      focus.current = 0
    } else if (focus.current) {
      const arrows = selected?.querySelectorAll<HTMLButtonElement>(".psl-sort button")
      const button = arrows?.[focus.current < 0 ? 0 : 1]
      const target = button?.disabled
        ? selected?.querySelector<HTMLButtonElement>(".psl-sort button:enabled")
        : button
      target?.focus({ preventScroll: true })
      focus.current = 0
    }
  }, [sheet])
  const label = (s: SceneRow) => (s.number || s.position + 1) + " · " + s.title
  return (
    <div ref={list} className="psl-list" {...tabPanel(panelId, filter.view)}>
      {!sheet.matches ? (
        <p className="psl-empty">{t(filter.view === "scenes" ? "noResults" : "ctNone")}</p>
      ) : filter.view === "scenes" ? (
        <ListBox
          aria-label={t("connected")}
          onAction={(key) => {
            const scene = places.get(String(key))
            if (scene) visit(scene)
          }}
        >
          {sheet.scenes.map((s) => (
            <ListBox.Item id={s.id} key={s.id} textValue={label(s)}>
              <strong className="ellipsis">{label(s)}</strong>
              <small>{s.omitted ? t("spOmitted") : t("arcBeats") + " · " + s.count}</small>
              <ArrowUpRight size={15} />
            </ListBox.Item>
          ))}
        </ListBox>
      ) : (
        sheet.beats.map((row) => {
          const { beat, index, used } = row
          const scene = places.get(beat.sceneId ?? "")
          const status = coverage?.get(beat.id)
          return (
            <article
              key={beat.id}
              data-selected={filter.locate === beat.id}
              data-here={current.id === scene?.id}
              className="psl-beat"
            >
              <span className="psl-number">{String(index + 1).padStart(2, "0")}</span>
              <div>
                <div className="psl-caption">
                  <strong dir="auto">{beat.title}</strong>
                  <small>
                    <StatusIcon status={beat.status} />
                    {t(beat.status)}
                  </small>
                  {status && (
                    <small className="psl-coverage">
                      <Route size={14} />
                      {t("btcAll")} · {t(labels[status])}
                    </small>
                  )}
                  {used && <small>{t("peSetup")}</small>}
                  {beat.payoff && (
                    <small>
                      {t("pePayoff")} · {beat.payoff.setups.length}
                    </small>
                  )}
                </div>
                {beat.description && <p dir="auto">{beat.description}</p>}
                {scene ? (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="psl-location"
                    onPress={() => visit(scene, beat.anchor)}
                  >
                    <span className="ellipsis">{label(scene)}</span>
                    {beat.anchor && <small>{t(beat.anchor.kind === "line" ? "line" : "objChoice")}</small>}
                    {scene.omitted && <small>{t("spOmitted")}</small>}
                    <ArrowUpRight size={14} />
                  </Button>
                ) : (
                  <small>{t("arcUnplaced")}</small>
                )}
              </div>
              <div className="psl-controls">
                {filter.view === "beats" && !filter.query.trim() && (
                  <div className="psl-sort">
                    <Icon label={t("up") + " · " + beat.title} disabled={!index} run={() => move(row, -1)}>
                      <ArrowUp />
                    </Icon>
                    <Icon
                      label={t("down") + " · " + beat.title}
                      disabled={index + 1 === sheet.matches}
                      run={() => move(row, 1)}
                    >
                      <ArrowDown />
                    </Icon>
                  </div>
                )}
                <Icon
                  className="psl-payoff"
                  label={t(beat.payoff ? "ctEdit" : "ctNew") + " · " + beat.title}
                  run={() => setups(row, scene)}
                >
                  <Waypoints style={beat.payoff ? { color: "var(--track)" } : undefined} />
                </Icon>
                <Icon label={t("arcEditBeat") + " · " + beat.title} run={() => open(row, scene)}>
                  <Pencil />
                </Icon>
              </div>
            </article>
          )
        })
      )}
    </div>
  )
}

export default function ScriptStorylines({
  id,
  revision: initial,
  current,
  title,
  unsentEdits,
  saved,
  close,
}: Props) {
  const t = useT()
  const panelId = useId()
  const [revision, pin] = useState(initial)
  const [filter, choose] = useState<Filter>(start)
  const [result, show] = useState<{ sheet: Sheet; filter: Filter }>()
  const [edit, open] = useState<
    | StoryEdit
    | { kind: "payoff"; story: Track; row: BeatRow; scene?: SceneRow }
    | { kind: "pacing"; story: Track }
  >()
  const [error, fail] = useState<unknown>()
  const [listOnly, list] = useState(false)
  const [undo, remember] = useState<{ revision: number; filter: Filter }[]>([])
  const [redo, forward] = useState<typeof undo>([])
  const [busy, wait] = useState(false)
  const writing = useRef(false)
  const request = useRef<{ key: string; requestId: string } | undefined>(undefined)
  const focus = useRef<number | "payoff">(0)
  const undoButton = useRef<HTMLButtonElement>(null)
  const redoButton = useRef<HTMLButtonElement>(null)
  const historyFocus = useRef<"undo" | "redo" | undefined>(undefined)
  const sceneId = current.id
  const [covering, cover] = useState(false)
  const analysis = useStoryPage<Report>(
    useMemo(() => (covering ? { id, revision } : undefined), [id, revision, covering]),
    "scriptBeatCoverage",
  )
  const coverage = useMemo(
    () => analysis.data && new Map(analysis.data.results.map((row) => [row.beatId, row.cells[0]])),
    [analysis.data],
  )
  useEffect(() => {
    function guard(e: Event) {
      if (writing.current) e.preventDefault()
    }
    window.addEventListener("beforeunload", guard)
    window.addEventListener("plotema:before-close", guard)
    return () => {
      window.removeEventListener("beforeunload", guard)
      window.removeEventListener("plotema:before-close", guard)
    }
  }, [])
  useEffect(() => {
    let live = true
    let timer: number
    async function read(attempt: number) {
      try {
        const sheet = await call<Sheet | { pending: true }>("scriptStorylines", {
          id,
          revision,
          sceneId,
          ...filter,
          background: attempt < 20,
        })
        if (!live) return
        if ("pending" in sheet) {
          timer = window.setTimeout(() => void read(attempt + 1), Math.min(250, 80 + 40 * attempt))
        } else show({ sheet, filter })
      } catch (e) {
        if (live) fail(e)
      }
    }
    timer = window.setTimeout(() => void read(0), filter.query ? 125 : 0)
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [id, revision, sceneId, filter])
  const sheet = result?.sheet
  const ready = !!sheet && result.filter === filter && sheet.revision === revision
  const story = sheet?.catalog.find((c) => c.id === sheet.storylineId)
  const stale = ((error || analysis.error) as Failure)?.code === "conflict"
  useLayoutEffect(() => {
    if (!ready || busy || !historyFocus.current) return
    const action = historyFocus.current === "undo" ? undoButton : redoButton
    action.current?.focus({ preventScroll: true })
    historyFocus.current = undefined
  }, [ready, busy])
  function exit() {
    if (!edit && !writing.current) close(stale || !!request.current || revision !== initial)
  }
  function select(storylineId: string) {
    list(false)
    if (storylineId !== story?.id) choose({ ...start, storylineId })
  }
  function begin(data: object) {
    if (writing.current || !ready || error) throw { code: "conflict" }
    const key = JSON.stringify([revision, data])
    if (request.current?.key !== key) request.current = { key, requestId: uid() }
    writing.current = true
    wait(true)
    return { id, revision, requestId: request.current.requestId }
  }
  function finish() {
    writing.current = false
    wait(false)
  }
  async function save(storylineId: string | undefined, change: { kind: string }, moved?: string) {
    const data = { storylineId, change }
    const token = begin(data)
    try {
      const receipt = await commitScriptRevision<StoryReceipt>("saveScriptStoryline", { ...token, ...data })
      if (receipt.id !== id || (receipt.revision !== revision && receipt.revision !== revision + 1))
        throw { code: "conflict" }
      request.current = undefined
      if (edit?.kind === "payoff") focus.current = "payoff"
      open(undefined)
      list(false)
      if (receipt.revision !== revision) {
        const locate = moved ?? (edit && "row" in edit ? edit.row?.beat.id : undefined)
        const previous = { ...filter, storylineId: story?.id, locate: locate ?? filter.locate }
        remember([...undo.slice(-39), { revision, filter: previous }])
        forward([])
        pin(receipt.revision)
        saved(receipt)
      }
      choose({ ...start, storylineId: receipt.storylineId ?? undefined, locate: receipt.beatId ?? undefined })
    } finally {
      finish()
    }
  }
  function move({ beat, index }: BeatRow, delta: number) {
    if (!story || writing.current || filter.query.trim() || filter.view !== "beats") return
    const change = { kind: "moveBeat", beatId: beat.id, index: index + delta }
    focus.current = delta
    void save(story.id, change, beat.id).catch((e) => {
      focus.current = 0
      fail(e)
    })
  }
  async function travel(future: boolean) {
    const target = (future ? redo : undo).at(-1)
    if (!target || writing.current || !ready || edit || error) return
    const data = { fromRevision: target.revision }
    const token = begin(data)
    try {
      const receipt = await commitScriptRevision<Pick<StoryReceipt, "id" | "revision" | "updatedAt">>(
        "restoreScriptRevision",
        { ...token, ...data },
      )
      if (receipt.id !== id || receipt.revision !== revision + 1) throw { code: "conflict" }
      request.current = undefined
      const step = { revision, filter }
      historyFocus.current = (future ? redo.length > 1 : undo.length === 1) ? "redo" : "undo"
      remember(future ? [...undo, step] : undo.slice(0, -1))
      forward(future ? redo.slice(0, -1) : [...redo, step])
      pin(receipt.revision)
      saved(receipt)
      list(false)
      choose(target.filter)
    } catch (e) {
      fail(e)
    } finally {
      finish()
    }
  }
  const shortcut = useEffectEvent((e: KeyboardEvent) => {
    if (
      edit ||
      !(e.ctrlKey || e.metaKey) ||
      e.isComposing ||
      e.defaultPrevented ||
      !(e.target instanceof HTMLElement) ||
      !e.target.closest(".psl-dialog") ||
      e.target.closest("input,textarea,[contenteditable=true]")
    )
      return
    const key = e.key.toLowerCase()
    if (key !== "z" && key !== "y") return
    e.preventDefault()
    e.stopPropagation()
    void travel(e.shiftKey || key === "y")
  })
  useEffect(() => {
    function handle(e: KeyboardEvent) {
      shortcut(e)
    }
    window.addEventListener("keydown", handle, true)
    return () => window.removeEventListener("keydown", handle, true)
  }, [])
  const spinner = <Spinner size="sm" aria-label={t("loading")} />
  const add = (
    <Button
      size="sm"
      variant={story ? "secondary" : "primary"}
      isDisabled={!ready}
      onPress={() => open({ kind: "storyline" })}
    >
      <Plus size={15} />
      {t("arcNew")}
    </Button>
  )
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={!!edit || busy}
      onOpenChange={(v) => {
        if (!v) exit()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="psl-dialog" aria-label={t("storylines")} aria-busy={busy}>
          <div className="psl-head">
            {story ? (
              <Icon className="psl-toggle" label={t("ctAllStories")} run={() => list(!listOnly)}>
                <PanelLeft />
              </Icon>
            ) : null}
            <Layers3 size={16} />
            <Modal.Heading>{t("storylines")}</Modal.Heading>
            <small className="ellipsis">{title}</small>
            <span className="spacer" />
            <small className="psl-revision" role="status">
              {t("revision")} {revision}
            </small>
            {busy && spinner}
            <Icon
              ref={undoButton}
              label={t("undo")}
              disabled={busy || !ready || !!error || !undo.length}
              run={() => void travel(false)}
            >
              <Undo2 />
            </Icon>
            <Icon
              ref={redoButton}
              label={t("redo")}
              disabled={busy || !ready || !!error || !redo.length}
              run={() => void travel(true)}
            >
              <Redo2 />
            </Icon>
            <Icon label={t("close")} disabled={busy} run={exit}>
              <X />
            </Icon>
          </div>
          {!!error ? (
            <div className="psl-empty">
              <p role="alert">{stale ? t("pgChanged") : failure(t, error)}</p>
              <Button
                size="sm"
                onPress={() => {
                  if (stale) exit()
                  else {
                    fail(undefined)
                    choose({ ...filter })
                  }
                }}
              >
                {t(stale ? "latest" : "retry")}
              </Button>
            </div>
          ) : !sheet ? (
            <div className="psl-empty">{spinner}</div>
          ) : !story ? (
            <div className="psl-empty">
              <Layers3 size={32} />
              <p>{t("arcIntro")}</p>
              {add}
            </div>
          ) : (
            <div className="psl-content" inert={busy} data-list={listOnly}>
              <aside>
                {add}
                <Catalog items={sheet.catalog} selected={story.id} choose={select} />
              </aside>
              <section className="psl-detail" style={{ "--track": story.color } as CSSProperties}>
                <div className="psl-top">
                  <div className="psl-title">
                    <i />
                    <strong className="ellipsis" title={story.title} dir="auto">
                      {story.title}
                    </strong>
                    <Icon
                      label={t("arcEdit")}
                      disabled={!ready}
                      run={() => open({ kind: "storyline", story })}
                    >
                      <Pencil />
                    </Icon>
                  </div>
                  {sheet.summary && <p dir="auto">{sheet.summary}</p>}
                  <div className="psl-actions">
                    <small>
                      {t("arcBeats")} {story.count} · {t("scenes")} {sheet.sceneCount} · {t("keUnplaced")}{" "}
                      {story.count - story.placed}
                    </small>
                    <Button
                      size="sm"
                      variant={covering ? "secondary" : "ghost"}
                      aria-pressed={covering}
                      isDisabled={!ready}
                      onPress={() => {
                        if (!covering && filter.view === "scenes") choose({ ...start, storylineId: story.id })
                        cover(!covering)
                      }}
                    >
                      {covering && !coverage && !analysis.error ? spinner : <Route size={15} />}
                      {t("btcTitle")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={!ready}
                      onPress={() => open({ kind: "pacing", story })}
                    >
                      <Activity size={15} />
                      {t("pcTitle")}
                    </Button>
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={!ready}
                      onPress={() => open({ kind: "outline", story })}
                    >
                      <ClipboardPaste size={15} />
                      {t("bsPaste")}
                    </Button>
                    <Button
                      size="sm"
                      isDisabled={!ready}
                      onPress={() =>
                        open({ kind: "beat", story, scene: filter.view === "current" ? current : undefined })
                      }
                    >
                      <Plus size={15} />
                      {t("arcAddBeat")}
                    </Button>
                  </div>
                </div>
                {analysis.error ? (
                  <div className="psl-warning" role="alert">
                    {stale ? t("pgChanged") : failure(t, analysis.error)}
                    <Button size="sm" onPress={stale ? exit : analysis.reload}>
                      {t(stale ? "latest" : "retry")}
                    </Button>
                  </div>
                ) : (
                  analysis.data &&
                  !analysis.data.complete && (
                    <div className="psl-warning" role="alert">
                      {t("btcTitle")} · {t("cxPartial")}
                    </div>
                  )
                )}
                <div className="psl-tools">
                  <Tabs
                    selectedKey={filter.view}
                    onSelectionChange={(v) =>
                      choose({ ...start, storylineId: story.id, view: v as Filter["view"] })
                    }
                  >
                    <Tabs.ListContainer>
                      <Tabs.List aria-label={t("storylines")}>
                        {Object.entries(views).map(([key, label]) => (
                          <Tabs.Tab id={key} key={key} render={renderTab(panelId, key)}>
                            {t(label)}
                            <Tabs.Indicator />
                          </Tabs.Tab>
                        ))}
                      </Tabs.List>
                    </Tabs.ListContainer>
                  </Tabs>
                  {filter.view !== "scenes" && (
                    <Search
                      label={t("ctFilter")}
                      value={filter.query}
                      update={(query) =>
                        choose({ view: filter.view, storylineId: story.id, query, offset: 0 })
                      }
                    />
                  )}
                </div>
                {ready ? (
                  <Sequence
                    panelId={panelId}
                    coverage={coverage}
                    sheet={sheet}
                    filter={filter}
                    current={current}
                    move={move}
                    focus={focus}
                    open={(row, scene) => open({ kind: "beat", story, row, scene })}
                    setups={(row, scene) => open({ kind: "payoff", story, row, scene })}
                    visit={(scene, anchor) => close(true, { scene, anchor })}
                  />
                ) : (
                  <div className="psl-empty" {...tabPanel(panelId, filter.view)}>
                    {spinner}
                  </div>
                )}
                <div className="psl-foot">
                  <small role="status">
                    {sheet.matches
                      ? sheet.offset +
                        1 +
                        "–" +
                        Math.min(sheet.matches, sheet.offset + sheet.pageSize) +
                        " / " +
                        sheet.matches
                      : "0"}
                  </small>
                  <span className="spacer" />
                  {sheet.matches > sheet.pageSize && (
                    <>
                      <Icon
                        label={t("findPrevPage")}
                        disabled={!ready || sheet.offset === 0}
                        run={() =>
                          choose({ ...filter, offset: sheet.offset - sheet.pageSize, locate: undefined })
                        }
                      >
                        <ChevronLeft />
                      </Icon>
                      <Icon
                        label={t("findNextPage")}
                        disabled={!ready || sheet.offset + sheet.pageSize >= sheet.matches}
                        run={() =>
                          choose({ ...filter, offset: sheet.offset + sheet.pageSize, locate: undefined })
                        }
                      >
                        <ChevronRight />
                      </Icon>
                    </>
                  )}
                  <Button size="sm" variant="ghost" onPress={exit}>
                    {t("close")}
                  </Button>
                </div>
              </section>
            </div>
          )}
          {edit?.kind === "payoff" && sheet && (
            <PayoffEditor
              story={edit.story}
              beat={edit.row.beat}
              reading="paths"
              paged={{
                id,
                revision,
                sceneId,
                catalog: sheet.catalog,
                index: edit.row.index,
                scene: edit.scene,
                unsentEdits,
              }}
              save={(payoff) => {
                const beatId = edit.row.beat.id
                const change = payoff ? { kind: "payoff", beatId, payoff } : { kind: "removePayoff", beatId }
                return save(edit.story.id, change)
              }}
              close={(stale) => (stale ? close(true) : open(undefined))}
            />
          )}
          {edit?.kind === "pacing" && (
            <ScriptPacing
              id={id}
              revision={revision}
              story={edit.story}
              close={(stale) => (stale ? close(true) : open(undefined))}
              visit={(scene, anchor) => close(true, { scene, anchor })}
            />
          )}
          {edit && edit.kind !== "payoff" && edit.kind !== "pacing" && sheet && (
            <ScriptStoryForm
              id={id}
              revision={revision}
              current={current}
              summary={sheet.summary}
              references={sheet.references}
              color={palette[sheet.catalog.length % palette.length]}
              edit={edit}
              unsentEdits={unsentEdits}
              save={save}
              close={(changed) => (changed ? close(true) : open(undefined))}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
