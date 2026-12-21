import { useEffect, useEffectEvent, useMemo, useRef, useState, type ComponentProps, type ReactNode } from "react"
import { Button, Modal, Spinner } from "@heroui/react"
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Layers3,
  List,
  PencilLine,
  Plus,
  Search,
  X,
} from "lucide-react"
import { call, type Failure } from "./api"
import type { SceneContent } from "./draftJournal"
import { NodeScript, SceneGraph } from "./Graph"
import { RouteBar } from "./MapDetails"
import { failure, useT } from "./i18n"
import { graphSlice } from "./layout"
import { number, sceneLabel, type Choice, type Scene } from "./model"
import { SceneLookup } from "./SceneLookup"
import { ScriptMapScope, type Level, type MapRow as Row } from "./ScriptMapScope"
import ScriptChoice from "./ScriptChoice"
import { choiceLabels } from "./stateModel"
import { Icon, PageJump, Popup } from "./ui"
import { requestMapPage, type MapPage as Page, type RouteFocus } from "./mapPage"

type Place = { sceneId: string; offset: number; level?: Level; choiceId?: string }

function samePlace(a: Place, b: Place) {
  return (
    a.sceneId === b.sceneId &&
    a.offset === b.offset &&
    a.choiceId === b.choiceId &&
    a.level?.scope === b.level?.scope &&
    a.level?.offset === b.level?.offset &&
    a.level?.anchor === b.level?.anchor
  )
}
type Edit = { source: Row; choiceId?: string; destination?: Row; writing?: { blockId?: string; inline?: boolean } }
type Props = Pick<ComponentProps<typeof ScriptChoice>, "saved" | "unsentEdits" | "inserted"> & {
  id: string
  revision: number
  start: string
  initialGroup?: string
  close: () => void
  open: (id: string, latest?: boolean) => void
  card?: ReactNode
  write: (content: SceneContent, position: number, route: RouteFocus, blockId?: string, inline?: boolean) => void
  focus?: { sceneId: string; blockId: string }
  denied: () => void
}

// Only the drawing layer sees these sparse scenes. The choice editor always
// receives a complete source scene freshly read at the requested revision.
function drawing(data: Page, fallback: string) {
  const rows = new Map(data.rows.map((row) => [row.id, row]))
  const choices = new Map<string, Choice[]>()
  for (const { source, choice } of data.edges) {
    const menu = choices.get(source) ?? []
    menu.push(choice)
    choices.set(source, menu)
  }
  const scenes: Scene[] = data.rows.map((row) => ({
    id: row.id,
    title: row.title,
    productionNumber: row.number ?? undefined,
    status: row.status,
    heading: "",
    notes: "",
    synopsis: "",
    blocks: [],
    choices: choices.get(row.id) ?? [],
  }))
  const slice = graphSlice({ scenes })
  slice.start = data.rows.find((row) => row.start)?.id ?? ""
  slice.entry = data.sceneId
  const vars = new Map(data.variables.map((v) => [v.id, { ...v, description: "", initial: 0 }]))
  const names = new Map(
    Object.entries(data.prior).map(([id, c]) => [id, number(c.position) + " · " + (c.label || fallback)]),
  )
  return { rows, slice, vars, names }
}

function Connections({
  data,
  rows,
  close,
  jump,
  focus,
  edit,
}: {
  data: Page
  rows: Map<string, Row>
  close: () => void
  jump: (offset: number) => void
  focus: (id: string, choiceId: string) => void
  edit: (id: string, choice: Choice) => void
}) {
  const t = useT()
  const label = (id: string) => {
    const row = rows.get(id)!
    return sceneLabel({ productionNumber: row.number ?? undefined }, row.position) + " " + row.title
  }
  return (
    <Popup title={t("mapConnections")} close={close} wide>
      <PageJump data={data} jump={jump} />
      <div className="graph-list">
        {data.edges.map(({ source, choice }) => {
          const other = source === data.sceneId ? choice.target : source
          const prompt = choice.label || t("continue")
          const change = () => edit(source, choice)
          return (
            <div className="graph-link-option" key={choice.id}>
              <Button className="graph-option" variant="ghost" onPress={() => focus(other, choice.id)}>
                <span className="graph-option-text">
                  <span>
                    {label(source)} → {label(choice.target)}
                  </span>
                  <small>{prompt}</small>
                </span>
              </Button>
              <Icon label={t("editChoice") + " · " + prompt} run={change}>
                <PencilLine />
              </Icon>
            </div>
          )
        })}
      </div>
    </Popup>
  )
}

// Mount only for the expanded card. The drawing data intentionally has no script text.
function MapScript({
  id,
  revision,
  row,
  height,
  edit,
  toggleRef,
  cancel,
  focus,
  fail,
}: {
  id: string
  revision: number
  row: Row
  height: number
  edit: (blockId?: string, inline?: boolean) => void
  toggleRef: (button: HTMLButtonElement | null) => void
  cancel?: () => void
  focus?: string
  fail: (error: unknown) => void
}) {
  const t = useT()
  const [content, set] = useState<SceneContent>()
  const reject = useEffectEvent(fail)
  useEffect(() => {
    let live = true
    void call<SceneContent>("scriptScene", { id, revision, sceneId: row.id, position: row.position })
      .then((scene) => {
        if (live) set(scene)
      })
      .catch((cause) => {
        if (live) reject(cause)
      })
    return () => {
      live = false
    }
  }, [id, revision, row.id, row.position])
  const cast = useMemo(
    () => Object.entries(content?.speakers ?? {}).map(([id, name]) => ({ id, name })),
    [content],
  )
  if (!content || content.revision !== revision || content.scene.id !== row.id)
    return (
      <div className="graph-script" style={{ height }}>
        <Spinner aria-label={t("loading")} />
      </div>
    )
  return (
    <NodeScript
      key={focus}
      characters={cast}
      scene={content.scene}
      height={height}
      focus={focus}
      toggleRef={toggleRef}
      cancel={cancel}
      toggle={(blockId) => edit(blockId, true)}
      open={(_, blockId) => edit(blockId)}
    />
  )
}

export default function ScriptMap({
  id,
  revision,
  start,
  initialGroup,
  close,
  open,
  card,
  write,
  focus,
  denied,
  inserted,
  saved,
  unsentEdits,
}: Props) {
  const t = useT()
  const [place, setPlace] = useState<Place>({
    sceneId: start,
    offset: 0,
    level: initialGroup ? { scope: initialGroup, offset: 0 } : undefined,
  })
  const [trail, setTrail] = useState<Place[]>([])
  const [data, receive] = useState<Page>()
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const [finding, find] = useState(false)
  const [listing, list] = useState(false)
  const scope = useRef<HTMLDivElement>(null)
  const focusOnArrival = useRef(false)
  const returnToCard = useRef(false)
  const [edit, setEdit] = useState<Edit>()
  const [source, setSource] = useState<SceneContent>()
  const onWrite = useEffectEvent(write)
  const onDenied = useEffectEvent(denied)
  const { sceneId, offset: requested, level, choiceId } = place
  const offset = data?.offset ?? requested
  const fallback = t("continue")
  const map = useMemo(() => data && drawing(data, fallback), [data, fallback])
  const active = map?.rows.get(sceneId)
  const edge = choiceId && data?.edges.find((item) => item.choice.id === choiceId)
  const route = edge &&
    map && {
      source: map.slice.lookup.get(edge.source)!.scene,
      target: map.slice.lookup.get(edge.choice.target)!.scene,
      choice: edge.choice,
    }
  const stale = (issue as Failure)?.code === "conflict"

  useEffect(() => {
    let live = true
    const controller = new AbortController()
    async function read() {
      try {
        if (edit) {
          const content = await call<SceneContent>("scriptScene", {
            id,
            revision,
            sceneId: edit.source.id,
            position: edit.source.position,
          })
          if (!live) return
          if (edit.choiceId && !content.scene.choices.some((choice) => choice.id === edit.choiceId))
            throw { code: "conflict" }
          if (edit.writing) {
            setEdit(undefined)
            const connected =
              route && (route.source.id === content.scene.id || route.target.id === content.scene.id)
            returnToCard.current = !!edit.writing.inline
            onWrite(
              content,
              edit.source.position,
              {
                offset: content.scene.id === sceneId ? offset : 0,
                choiceId: connected ? choiceId : undefined,
                page: content.scene.id === sceneId ? data : undefined,
              },
              edit.writing.blockId,
              edit.writing.inline,
            )
          } else setSource(content)
          return
        }
        // Navigation and choice changes clear the drawing. A writer can
        // close without changing anything, leaving this exact page current.
        if (level || (data?.revision === revision && data.sceneId === sceneId)) return
        const result = await requestMapPage(
          { id, revision, sceneId, choiceId, offset: requested },
          controller.signal,
        )
        if (live && result) receive(result)
      } catch (error) {
        if (!live) return
        if ((error as Failure)?.code === "forbidden") onDenied()
        else fail(error)
      }
    }
    void read()
    return () => {
      live = false
      controller.abort()
    }
  }, [id, revision, sceneId, requested, choiceId, attempt, edit, level])

  // Clearing a trace keeps the current page and removes the focused toolbar.
  useEffect(() => {
    if (!data || !focusOnArrival.current) return
    const frame = requestAnimationFrame(() => {
      focusOnArrival.current = false
      scope.current
        ?.closest(".story-graph")
        ?.querySelector<HTMLButtonElement>(".graph-node.current .graph-name")
        ?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [data, choiceId])

  // Deleting a route can collapse several visits onto the same page.
  const backIndex = trail.findLastIndex((item) => !samePlace(item, place))
  const previous = trail[backIndex]
  function navigate(next: Place, back = false, via?: string) {
    if (samePlace(place, next)) return
    focusOnArrival.current = true
    const from = via && level ? { ...place, level: { ...level, selected: via } } : place
    setTrail((old) => (back ? old.slice(0, backIndex) : [...old.slice(-99), from]))
    fail(undefined)
    receive(undefined)
    setPlace(next)
  }
  function select(key: string) {
    if (level || key !== sceneId) navigate({ sceneId: key, offset: 0 })
  }
  function change(sourceId: string, choice?: Choice, destination?: string) {
    const row = map?.rows.get(sourceId)
    if (!row) return
    setEdit({
      source: row,
      choiceId: choice?.id,
      destination: destination ? map?.rows.get(destination) : undefined,
    })
  }
  const last = data ? Math.min(offset + data.pageSize, data.total) : 0
  const nested = !!edit || finding || listing || !!card
  const opening = !!edit?.writing?.inline && !issue
  const writing = opening || !!card
  // The dialog can focus its first button while the saved card reloads.
  // An intentional move before the text arrives takes precedence.
  useEffect(() => {
    if (writing || !returnToCard.current) return
    const events = new AbortController()
    const moved = () => {
      returnToCard.current = false
      events.abort()
    }
    window.addEventListener("pointerdown", moved, { capture: true, signal: events.signal })
    window.addEventListener("keydown", moved, { capture: true, signal: events.signal })
    return () => events.abort()
  }, [writing])
  return (
    <Modal.Backdrop
      isOpen
      isDismissable={false}
      isKeyboardDismissDisabled={nested && !opening}
      onOpenChange={(visible) => {
        if (!visible && opening) setEdit(undefined)
        else if (!visible && !nested) close()
      }}
    >
      <Modal.Container size="full" placement="center">
        <Modal.Dialog className="script-map" aria-label={t("map")}>
          <header className="row" inert={writing}>
            <Icon
              label={t("back")}
              disabled={!previous || !!edit}
              run={() => previous && navigate(previous, true)}
            >
              <ArrowLeft />
            </Icon>
            <strong className="ellipsis">{t("map")}</strong>
            <span className="spacer" />
            <Button
              size="sm"
              className="script-map-groups"
              variant={level ? "secondary" : "ghost"}
              aria-label={t("mapGroups")}
              aria-pressed={!!level}
              isDisabled={!!edit}
              onPress={() =>
                navigate({
                  sceneId,
                  offset,
                  level: level ? undefined : { scope: "", offset: 0, anchor: sceneId },
                })
              }
            >
              <Layers3 />
              <span>{t("mapGroups")}</span>
            </Button>
            <Icon label={t("gmFind")} disabled={!!edit} run={() => find(true)}>
              <Search />
            </Icon>
            <Icon label={t("close")} run={close}>
              <X />
            </Icon>
          </header>
          {issue ? (
            <div className="graph-empty">
              <p role="alert">{stale ? t("pgChanged") : failure(t, issue)}</p>
              <Button
                variant="secondary"
                onPress={() => {
                  if (stale) open(edit?.source.id ?? sceneId, true)
                  else {
                    fail(undefined)
                    retry(attempt + 1)
                  }
                }}
              >
                {t(stale ? "latest" : "retry")}
              </Button>
              {edit && (
                <Button
                  variant="ghost"
                  onPress={() => {
                    fail(undefined)
                    setEdit(undefined)
                  }}
                >
                  {t("cancel")}
                </Button>
              )}
            </div>
          ) : level ? (
            <ScriptMapScope
              key={JSON.stringify([revision, level.scope, level.offset, level.anchor])}
              id={id}
              revision={revision}
              level={level}
              navigate={(next, via) => navigate({ sceneId, offset, level: next }, false, via)}
              up={(parent) => {
                const prior = trail.findLast((item) => item.level?.scope === parent)
                navigate(prior ?? { sceneId, offset, level: { scope: parent, offset: 0 } })
              }}
              select={(selected) => setPlace({ sceneId, offset, level: { ...level, selected } })}
              direct={(key, via, choiceId) => navigate({ sceneId: key, offset: 0, choiceId }, false, via)}
              edit={(source, choiceId) => setEdit({ source, choiceId })}
              fail={(error) => {
                if ((error as Failure)?.code === "forbidden") denied()
                else fail(error)
              }}
            />
          ) : !data || !map || !active ? (
            <div className="graph-empty">
              <Spinner aria-label={t("loading")} />
            </div>
          ) : (
            <SceneGraph
              key={sceneId + "/" + offset}
              layoutKey=""
              slice={map.slice}
              selected={sceneId}
              page={{
                writing,
                rows: map.rows,
                trace: route
                  ? {
                      id: route.choice.id,
                      peer: route.source.id === sceneId ? route.target.id : route.source.id,
                    }
                  : undefined,
                trail: route && (
                  <RouteBar
                    route={route}
                    selected={sceneId}
                    describe={(s) => sceneLabel(s, map.rows.get(s.id)!.position) + " · " + s.title}
                    move={(key) => navigate({ sceneId: key, offset: 0, choiceId })}
                    edit={change}
                    close={() => {
                      focusOnArrival.current = true
                      setPlace({ sceneId, offset })
                    }}
                  />
                ),
                write: (key) => setEdit({ source: map.rows.get(key)!, writing: {} }),
                script: (height) => card ? (
                  <div className="graph-script" style={{ height }}>
                    {card}
                  </div>
                ) : (
                  <MapScript
                    id={id}
                    revision={revision}
                    row={active}
                    height={height}
                    focus={focus?.sceneId === sceneId ? focus.blockId : undefined}
                    cancel={opening ? () => setEdit(undefined) : undefined}
                    toggleRef={(button) => {
                      if (!button || !returnToCard.current) return
                      returnToCard.current = false
                      button.focus({ preventScroll: true })
                    }}
                    edit={(blockId, inline) => setEdit({ source: active, writing: { blockId, inline } })}
                    fail={(error) => {
                      if ((error as Failure)?.code === "forbidden") denied()
                      else fail(error)
                    }}
                  />
                ),
                more: (key) =>
                  key === sceneId ? navigate({ sceneId, offset: last < data.total ? last : 0 }) : select(key),
              }}
              rules={(c) => choiceLabels(c, map.vars, t, map.names)}
              select={select}
              open={(key) => open(key)}
              edit={change}
              connect={(from, to) => change(from, undefined, to)}
              reveal={select}
              inspect={select}
              nav={
                <div ref={scope} className="graph-scope script-map-scope">
                  <span className="ellipsis" role="status">
                    {t("gmDirect")} ·{" "}
                    {sceneLabel({ productionNumber: active.number ?? undefined }, active.position)}{" "}
                    {active.title}
                  </span>
                  <span className="spacer" />
                  <span className="graph-pages">
                    {data.total > data.pageSize && (
                      <Icon
                        label={t("pgLocPrev")}
                        disabled={!offset}
                        run={() => navigate({ sceneId, offset: offset - data.pageSize })}
                      >
                        <ChevronLeft />
                      </Icon>
                    )}
                    {data.total ? (
                      <Button variant="secondary" size="sm" onPress={() => list(true)}>
                        <List />
                        {t("mapConnections")} · {offset + 1}–{last} / {data.total}
                      </Button>
                    ) : (
                      <span>{t("mapConnections")} · 0</span>
                    )}
                    {data.total > data.pageSize && (
                      <Icon
                        label={t("pgLocNext")}
                        disabled={last >= data.total}
                        run={() => navigate({ sceneId, offset: last })}
                      >
                        <ChevronRight />
                      </Icon>
                    )}
                  </span>
                  <Icon label={t("newChoice")} run={() => change(sceneId)}>
                    <Plus />
                  </Icon>
                </div>
              }
            />
          )}
          {listing && data && map && (
            <Connections
              data={data}
              rows={map.rows}
              close={() => list(false)}
              jump={(offset) => {
                list(false)
                navigate({ sceneId, offset })
              }}
              focus={(key, choiceId) => {
                list(false)
                navigate({ sceneId: key, offset: 0, choiceId })
              }}
              edit={(key, choice) => {
                list(false)
                change(key, choice)
              }}
            />
          )}
          {finding && (
            <Popup title={t("gmFind")} close={() => find(false)}>
              <div className="pg-order">
                <SceneLookup
                  id={id}
                  revision={revision}
                  start={sceneId}
                  selected={sceneId}
                  skipOmitted
                  showCount
                  pick={(row) => {
                    find(false)
                    select(row.id)
                  }}
                />
              </div>
            </Popup>
          )}
          {edit && !opening && !source && !issue && (
            <Popup title={t("loading")} close={() => setEdit(undefined)}>
              <Spinner aria-label={t("loading")} />
            </Popup>
          )}
          {edit && source && (
            <ScriptChoice
              id={id}
              current={source}
              position={edit.source.position}
              choice={source.scene.choices.find((c) => c.id === edit.choiceId)}
              destination={edit.destination}
              inserted={inserted}
              saved={(receipt) => {
                // A removal or redirect can empty the last page. Stay with
                // the same scene and move back just enough to see its routes.
                const link = receipt.scene.choices.find((c) => c.id === receipt.choiceId)
                const prior = source.scene.choices.find((c) => c.id === edit.choiceId)
                const removed = new Set<string>()
                if (prior && !link) removed.add(edit.source.id)
                if (prior && prior.target !== edit.source.id && prior.target !== link?.target)
                  removed.add(prior.target)
                if (receipt.reconciledFrom) {
                  setPlace({ sceneId, offset: 0 })
                  setTrail([])
                } else if (removed.size) {
                  if (level && removed.has(sceneId)) setPlace({ ...place, offset: 0 })
                  // A deleted or redirected choice no longer connects the two
                  // visited endpoints. Keep unrelated traces anchored by ID.
                  const lost = (item: Place) => !!prior && item.choiceId === prior.id
                  const lastGone = data && removed.has(sceneId) && offset > 0 && data.total === offset + 1
                  if (lost(place) || (!choiceId && lastGone))
                    setPlace({ sceneId, offset: lastGone ? offset - data.pageSize : offset })
                  setTrail((old) =>
                    old.map((item) =>
                      lost(item) || (removed.has(item.sceneId) && item.offset)
                        ? { ...item, offset: 0, choiceId: undefined }
                        : item,
                    ),
                  )
                }
                focusOnArrival.current = true
                setSource(undefined)
                setEdit(undefined)
                receive(undefined)
                saved(receipt)
              }}
              unsentEdits={unsentEdits}
              close={(reload) => {
                if (reload) open(edit.source.id, true)
                else {
                  setSource(undefined)
                  setEdit(undefined)
                }
              }}
            />
          )}
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  )
}
