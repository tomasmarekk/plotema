import { useEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Spinner } from "@heroui/react"
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowUp,
  ChevronLeft,
  ChevronRight,
  FolderTree,
  List,
  PencilLine,
} from "lucide-react"
import { call } from "./api"
import { SceneGraph, type GroupPreview } from "./Graph"
import { groupLayoutKey } from "./groupMap"
import { useT } from "./i18n"
import { graphLayoutKey, graphSlice } from "./layout"
import { sceneLabel, type GroupKind, type Scene } from "./model"
import type { SceneRow } from "./SceneLookup"
import { Icon, Popup } from "./ui"

export type MapRow = SceneRow & { status: Scene["status"]; choices: number; start: boolean }
export type Level = { scope: string; offset: number; anchor?: string; selected?: string }
type Group = { id: string; title: string; position: number; start: boolean; kind: GroupKind; count: number }
type Paging = { total: number; offset: number; pageSize: number }
type Board = Paging & {
  scope: string
  title: string
  parent: string
  focus: number | null
  external: number[]
  incoming: number
  outgoing: number
  rows: (Group | MapRow)[]
  edges: { source: number; target: number; count: number; label: string }[]
}
type Inspect = { kind: "pair"; source: number; target: number } | { kind: "outside"; tile?: number }
type Routes = Paging & { routes: { source: MapRow; target: MapRow; label: string; id: string }[] }
type Props = {
  id: string
  revision: number
  level: Level
  navigate: (next: Level, via?: string) => void
  up: (parent: string) => void
  select: (key: string) => void
  direct: (sceneId: string, via?: string, choiceId?: string) => void
  edit: (source: MapRow, choiceId: string) => void
  fail: (error: unknown) => void
}

export function PageJump({ data, jump }: { data: Paging; jump: (offset: number) => void }) {
  const t = useT()
  const count = Math.ceil(data.total / data.pageSize)
  const [value, setValue] = useState(String(1 + data.offset / data.pageSize))
  const n = Number(value)
  const valid = /^\d+$/.test(value) && n >= 1 && n <= count
  if (count < 2) return null
  return (
    <form
      className="graph-pages script-map-jump"
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) jump((n - 1) * data.pageSize)
      }}
    >
      <label>
        {t("spPage")}
        <Input
          aria-label={t("spPage")}
          inputMode="numeric"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onFocus={(e) => e.target.select()}
          aria-invalid={!valid}
        />
        / {count}
      </label>
      <Button size="sm" type="submit" variant="secondary" isDisabled={!valid}>
        {t("spOpenPage")}
      </Button>
    </form>
  )
}

// Scene-only levels use the full editor's scene IDs. Folded levels share
// its namespaced tile IDs so a group and a scene can have the same ID.
function boardGraph(id: string, data: Board) {
  const folded = data.rows.some((row) => "kind" in row)
  const key =
    data.total > data.pageSize
      ? "plotema.graph.page/" + JSON.stringify([id, data.scope, data.offset])
      : folded
        ? groupLayoutKey(id, data.scope)
        : graphLayoutKey(id, data.scope)
  const nodes = new Map<string, GroupPreview>()
  const rows = new Map<string, Group | MapRow>()
  const external = new Map<string, number>()
  const scenes: Scene[] = data.rows.map((row, i) => {
    const group = "kind" in row
    const key = group ? "group/" + row.id : (folded ? "scene/" : "") + row.id
    rows.set(key, row)
    if (data.external[i]) external.set(key, data.external[i])
    nodes.set(key, {
      item: group
        ? { type: "group", id: row.id, title: row.title, kind: row.kind, summary: "", children: [] }
        : { type: "scene", id: row.id },
      start: row.position,
      count: group ? row.count : 1,
      links: new Map(),
    })
    return {
      id: key,
      title: row.title,
      heading: "",
      synopsis: "",
      notes: "",
      status: group ? "draft" : row.status,
      productionNumber: group ? undefined : (row.number ?? undefined),
      blocks: [],
      choices: [],
    }
  })
  const pairs = new Map<string, Inspect>()
  for (const { source, target, count, label } of data.edges) {
    const from = scenes[source],
      to = scenes[target]
    const edge = "link/" + from.id + "/" + to.id
    nodes.get(from.id)!.links.set(edge, { count, label })
    pairs.set(edge, { kind: "pair", source, target })
    from.choices.push({ id: edge, target: to.id, label: to.title, condition: "", effect: "" })
  }
  const slice = graphSlice({ scenes })
  slice.start = scenes[data.rows.findIndex((row) => row.start)]?.id ?? ""
  slice.entry = slice.start || scenes[0]?.id
  return { key, rows, nodes, slice, pairs, external, focus: scenes[data.focus ?? 0]?.id }
}

function label(row: MapRow) {
  return sceneLabel({ productionNumber: row.number ?? undefined }, row.position) + " " + row.title
}

export function ScriptMapScope({ id, revision, level, navigate, up, select, direct, edit, fail }: Props) {
  const t = useT()
  const { scope, offset, anchor } = level
  const [data, receive] = useState<Board>()
  const [inspect, inspectRoutes] = useState<Inspect & { offset: number }>()
  const [routes, showRoutes] = useState<Routes>()
  const [jumping, jump] = useState(false)
  const toolbar = useRef<HTMLDivElement>(null)
  const onFailure = useRef(fail)
  useEffect(() => {
    onFailure.current = fail
  }, [fail])
  const graph = useMemo(() => data && boardGraph(id, data), [data, id])
  const active = level.selected && graph?.nodes.has(level.selected) ? level.selected : graph?.focus
  const at = data?.offset
  useEffect(() => {
    // Closing a route list must not reset the viewport or a dragged tile.
    if (!inspect && at !== undefined) return
    let live = true
    let timer: number | undefined
    async function read() {
      try {
        const response = await call<Board | Routes | { pending: true }>("scriptMapScope", {
          id,
          revision,
          scope,
          offset: inspect ? at : offset,
          anchor: inspect ? undefined : anchor,
          inspect,
          background: true,
        })
        if (!live) return
        if ("pending" in response) timer = window.setTimeout(read, 140)
        else if ("routes" in response) showRoutes(response)
        else receive(response)
      } catch (error) {
        if (live) onFailure.current(error)
      }
    }
    void read()
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [id, revision, scope, offset, anchor, inspect, at])
  useEffect(() => {
    if (!data) return
    const frame = requestAnimationFrame(() => {
      const view = toolbar.current?.closest(".story-graph")
      const el = view?.querySelector<HTMLButtonElement>(".graph-node.current [data-grip]") ?? toolbar.current
      el?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [data])
  if (!data || !graph)
    return (
      <div className="graph-empty">
        <Spinner aria-label={t("loading")} />
      </div>
    )
  const last = Math.min(data.offset + data.pageSize, data.total)
  const page = (offset: number) => {
    jump(false)
    if (offset !== data.offset) navigate({ scope, offset })
  }
  const open = (key: string) => {
    const row = graph.rows.get(key)
    if (!row) return
    if ("kind" in row) navigate({ scope: row.id, offset: 0 }, key)
    else direct(row.id, key)
  }
  const view = (filter?: Inspect, offset = 0) => {
    showRoutes(undefined)
    inspectRoutes(filter && { ...filter, offset })
  }
  const nav = (
    <div className="graph-scope script-map-scope" tabIndex={-1} ref={toolbar}>
      {scope && (
        <Icon label={t("outline")} run={() => up(data.parent)}>
          <ArrowUp />
        </Icon>
      )}
      <span className="ellipsis" role="status" title={data.title || t("mapAll")}>
        {data.title || t("mapAll")}
      </span>
      <span className="spacer" />
      {data.incoming + data.outgoing > 0 && (
        <Button
          size="sm"
          variant="ghost"
          className="graph-external"
          onPress={() => view({ kind: "outside" })}
          aria-label={
            t("mapExternal") +
            " · " +
            t("incoming") +
            " " +
            data.incoming +
            " · " +
            t("outgoing") +
            " " +
            data.outgoing
          }
        >
          <span>{t("mapExternal")}</span>
          <ArrowDownLeft />
          {data.incoming}
          <ArrowUpRight />
          {data.outgoing}
        </Button>
      )}
      {data.total > 0 && (
        <span className="graph-pages">
          {data.total > data.pageSize && (
            <Icon
              label={t("pgLocPrev")}
              disabled={!data.offset}
              run={() => page(data.offset - data.pageSize)}
            >
              <ChevronLeft />
            </Icon>
          )}
          <Button size="sm" variant="secondary" onPress={() => jump(true)}>
            <List />
            {t("mapScope")} · {data.offset + 1}–{last} / {data.total}
          </Button>
          {data.total > data.pageSize && (
            <Icon label={t("pgLocNext")} disabled={last >= data.total} run={() => page(last)}>
              <ChevronRight />
            </Icon>
          )}
        </span>
      )}
    </div>
  )
  return (
    <>
      {active ? (
        <SceneGraph
          key={graph.key}
          layoutKey={graph.key}
          folded={graph.nodes}
          external={graph.external}
          slice={graph.slice}
          selected={active}
          select={select}
          open={open}
          nav={nav}
          edit={(_, choice) => view(graph.pairs.get(choice.id))}
          rules={(choice) => choice}
          connect={() => {}}
          reveal={open}
          inspect={(key) => view({ kind: "outside", tile: graph.slice.lookup.get(key)!.index })}
        />
      ) : (
        <section className="story-graph">
          {nav}
          <div className="graph-empty">
            <FolderTree />
            <p>{t("mapEmpty")}</p>
            <Button variant="secondary" onPress={() => navigate({ scope: "", offset: 0 })}>
              {t("mapAll")}
            </Button>
          </div>
        </section>
      )}
      {jumping && (
        <Popup title={t("mapScope")} close={() => jump(false)} wide>
          <PageJump data={data} jump={page} />
          <div className="graph-list">
            {[...graph.rows].map(([key, row]) => (
              <Button
                className="graph-option"
                key={key}
                variant="ghost"
                onPress={() => {
                  jump(false)
                  open(key)
                }}
              >
                {"kind" in row && <FolderTree />}
                <span className="graph-option-text">{"kind" in row ? row.title : label(row)}</span>
                {"kind" in row && (
                  <small>
                    {t("scenes")} {row.count}
                  </small>
                )}
              </Button>
            ))}
          </div>
        </Popup>
      )}
      {inspect && (
        <Popup
          title={t(inspect.kind === "pair" ? "mapConnections" : "mapExternal")}
          close={() => view()}
          wide
        >
          {routes ? (
            <>
              <PageJump key={routes.offset} data={routes} jump={(next) => view(inspect, next)} />
              <div className="graph-list">
                {routes.routes.map(({ source, target, id, label: prompt }) => (
                  <div key={id} className="graph-link-option">
                    <Button
                      className="graph-option"
                      variant="ghost"
                      onPress={() => direct(source.id, undefined, id)}
                    >
                      <span className="graph-option-text">
                        <span>
                          {label(source)} → {label(target)}
                        </span>
                        <small>{prompt || t("continue")}</small>
                      </span>
                    </Button>
                    <Icon
                      label={t("open") + " · " + label(target)}
                      run={() => direct(target.id, undefined, id)}
                    >
                      <ArrowUpRight />
                    </Icon>
                    <Icon
                      label={t("editChoice") + " · " + (prompt || t("continue"))}
                      run={() => {
                        view()
                        edit(source, id)
                      }}
                    >
                      <PencilLine />
                    </Icon>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <Spinner aria-label={t("loading")} />
          )}
        </Popup>
      )}
    </>
  )
}
