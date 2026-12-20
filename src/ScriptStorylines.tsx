import { useId, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react"
import { Button, ListBox, Modal, SearchField, Spinner, Tabs } from "@heroui/react"
import {
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  ClipboardPaste,
  Layers3,
  PanelLeft,
  Pencil,
  Plus,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { palette, type Beat } from "./model"
import { fold } from "./navigation"
import type { UnsentEdits } from "./sceneDraft"
import type { SceneRow } from "./SceneLookup"
import {
  ScriptStoryForm,
  type BeatRow,
  type StoryEdit,
  type StoryReceipt,
  type Track,
} from "./ScriptStoryForm"
import { Icon, StatusIcon, renderTab, tabPanel } from "./ui"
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
  saved: (receipt: StoryReceipt) => void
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
  sheet,
  filter,
  current,
  open,
  visit,
}: {
  panelId: string
  sheet: Sheet
  filter: Filter
  current: SceneRow
  open: (row: BeatRow, scene?: SceneRow) => void
  visit: (scene: SceneRow, anchor?: Beat["anchor"]) => void
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const places = new Map(sheet.scenes.map((s) => [s.id, s]))
  useLayoutEffect(() => {
    const el = list.current
    if (!el) return
    el.scrollTop = 0
    el.querySelector("[data-selected=true]")?.scrollIntoView({ block: "nearest" })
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
                  {used && <small>{t("seSetup")}</small>}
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
              <Icon label={t("arcEditBeat") + " · " + beat.title} run={() => open(row, scene)}>
                <Pencil />
              </Icon>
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
  const [edit, open] = useState<StoryEdit>()
  const [error, fail] = useState<unknown>()
  const [listOnly, list] = useState(false)
  const sceneId = current.id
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
  const stale = (error as Failure)?.code === "conflict"
  function exit() {
    if (!edit) close(stale || revision !== initial)
  }
  function select(storylineId: string) {
    list(false)
    if (storylineId !== story?.id) choose({ ...start, storylineId })
  }
  function success(receipt: StoryReceipt) {
    open(undefined)
    list(false)
    if (receipt.revision !== revision) {
      pin(receipt.revision)
      saved(receipt)
    }
    choose({ ...start, storylineId: receipt.storylineId ?? undefined, locate: receipt.beatId ?? undefined })
  }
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
      isKeyboardDismissDisabled={!!edit}
      onOpenChange={(v) => {
        if (!v) exit()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="psl-dialog" aria-label={t("storylines")}>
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
            <small>
              {t("revision")} {revision}
            </small>
            <Icon label={t("close")} run={exit}>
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
            <div className="psl-content" data-list={listOnly}>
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
                    sheet={sheet}
                    filter={filter}
                    current={current}
                    open={(row, scene) => open({ kind: "beat", story, row, scene })}
                    visit={(scene, anchor) => close(true, { scene, anchor })}
                  />
                ) : (
                  <div className="psl-empty" {...tabPanel(panelId, filter.view)}>{spinner}</div>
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
          {edit && sheet && (
            <ScriptStoryForm
              id={id}
              revision={revision}
              current={current}
              summary={sheet.summary}
              references={sheet.references}
              color={palette[sheet.catalog.length % palette.length]}
              edit={edit}
              unsentEdits={unsentEdits}
              saved={success}
              close={(changed) => (changed ? close(true) : open(undefined))}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
