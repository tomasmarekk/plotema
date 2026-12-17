import { useMemo, useRef, useState } from "react"
import { Button, ComboBox, Input, ListBox, Slider } from "@heroui/react"
import {
  ArrowLeft,
  ArrowUpRight,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Download,
  GitMerge,
  ListFilter,
  Maximize2,
  Minimize2,
  Network,
  Plus,
  Search,
  X,
} from "lucide-react"
import { download } from "./api"
import { failure, useT, type Key } from "./i18n"
import { type Asset, type Character, type Project, type Relationship, type RelationshipTurn } from "./model"
import type { Credits } from "./castModel"
import { castPairs, currentTurn, effective, relationshipsCsv, sceneOrder } from "./relationshipModel"
import { RelationshipMap } from "./RelationshipMap"
import { RelationshipEditor, type RelationshipEdit } from "./RelationshipEditor"
import { RelationshipHistory } from "./RelationshipHistory"
import { PathsView } from "./RelationshipPaths"
import { LookupInput, Icon, Menu } from "./ui"
import { Windowed } from "./Windowed"
import { Portrait } from "./CastPortrait"
import "./relationships.css"

type Props = {
  project: Project
  change: (next: Project) => void
  focus: Character
  assets: Map<string, Asset>
  credits: Map<string, Credits>
  sceneId: string
  initialEdit?: RelationshipEdit
  initialPeer?: string
  select: (id: string) => void
  close: () => void
  open: (id: string) => void
  launch: (path: string[], name: string) => void
  go: (sceneId: string, blockId?: string) => void
}
type Option = { id: string; name: string }

function Find({
  label,
  items,
  id,
  choose,
}: {
  label: string
  items: Option[]
  id: string
  choose: (id: string) => void
}) {
  const t = useT()
  const [query, search] = useState("")
  const [size, limit] = useState(60)
  const options = useMemo(() => {
    const term = query.trim().toLocaleLowerCase()
    const found = term ? items.filter((v) => v.name.toLocaleLowerCase().includes(term)) : items
    const rows = found.slice(0, size)
    const selected = items.find((i) => i.id === id)
    if (!term && selected && !rows.includes(selected)) rows.unshift(selected)
    return rows
  }, [items, id, query, size])
  return (
    <ComboBox
      aria-label={label}
      items={options}
      allowsEmptyCollection
      value={id}
      onChange={(v) => {
        if (v !== null) choose(String(v))
      }}
      onOpenChange={(open) => {
        if (!open) {
          search("")
          limit(60)
        }
      }}
    >
      <ComboBox.InputGroup>
        <LookupInput
          onInput={(e) => {
            search(e.currentTarget.value)
            limit(60)
          }}
        />
        <ComboBox.Trigger>
          <ChevronDown size={14} />
        </ComboBox.Trigger>
      </ComboBox.InputGroup>
      <ComboBox.Popover
        className="rel-options"
        onScrollCapture={(e) => {
          const node = e.target as HTMLElement
          if (node.scrollHeight - node.clientHeight - node.scrollTop < 60)
            limit((n) => Math.min(items.length, n + 60))
        }}
      >
        <ListBox<Option> renderEmptyState={() => t("noResults")}>
          {(item) => (
            <ListBox.Item id={item.id} textValue={item.name}>
              <span dir="auto">{item.name}</span>
              <ListBox.ItemIndicator />
            </ListBox.Item>
          )}
        </ListBox>
      </ComboBox.Popover>
    </ComboBox>
  )
}
const filters = ["relAll", "relLinked", "relShared", "relBoth"] as const
const beginning = ":before"

export function RelationshipDesk({
  project,
  change,
  focus,
  assets,
  credits,
  select,
  open,
  go,
  close,
  launch,
  sceneId,
  initialEdit,
  initialPeer,
}: Props) {
  const t = useT()
  const [peer, pick] = useState(initialPeer)
  const body = useRef<HTMLDivElement>(null)
  const inspector = useRef<HTMLElement>(null)
  const [position, seek] = useState(sceneId)
  const [query, search] = useState("")
  const [scope, filter] = useState<Key>("relAll")
  const [edit, write] = useState<RelationshipEdit | undefined>(initialEdit)
  const [paths, compare] = useState(false)
  const [previewRoute, trace] = useState<{ project: Project; trail: string[]; step: number }>()
  const route = paths && previewRoute?.project === project ? previewRoute : undefined
  const [full, expand] = useState(false)
  const [error, fail] = useState<unknown>()
  const [saving, busy] = useState(false)
  const order = useMemo(() => sceneOrder(project.scenes), [project.scenes])
  const ranks = useMemo(() => new Map(Array.from(order, ([id, m]) => [id, m.index])), [order])
  const at = order.get(position)
  const step = route?.step ?? (at ? at.index + 1 : 0)
  const showing = route ? order.get(route.trail[step - 1]) : at
  const snapshot = useMemo(
    () => (route ? new Map(route.trail.slice(0, step).map((id, i) => [id, i])) : ranks),
    [route, ranks, step],
  )
  const length = route?.trail.length ?? order.size
  function move(n: number) {
    if (route) trace({ ...route, step: n })
    else seek(options[n - 1]?.id ?? "")
  }
  function toggle(value: boolean) {
    trace(undefined)
    compare(value)
  }
  function highlight(link: Relationship) {
    if (![link.from, link.to].includes(focus.id)) select(link.from)
    pick(link.to === focus.id ? link.from : link.to)
    filter("relAll")
    search("")
  }
  function preview(link: Relationship, trail: string[]) {
    body.current?.scrollTo(0, 0)
    highlight(link)
    trace(route?.trail === trail ? undefined : { project, trail, step: trail.length - 1 })
  }
  const options = useMemo(() => Array.from(order, ([id, m]) => ({ id, name: m.title })), [order])
  const cast = useMemo(
    () => project.characters.map((c) => ({ id: c.id, name: c.name })),
    [project.characters],
  )
  const all = useMemo(
    () => castPairs(project, credits, focus.id),
    [focus.id, project.characters, project.relationships, credits],
  )
  const matches = useMemo(() => {
    const q = query.trim().toLocaleLowerCase()
    return all.filter(({ character, links, shared, appearances }) => {
      if (
        (scope === "relLinked" && !links.length) ||
        (scope === "relShared" && !shared) ||
        (scope === "relBoth" && (!showing || !appearances.some((a) => a.scene === showing.scene)))
      )
        return false
      return (
        !q ||
        [character.name, character.profile?.aliases, character.profile?.role].some((v) =>
          v?.toLocaleLowerCase().includes(q),
        ) ||
        links.some(
          (l) =>
            l.label.toLocaleLowerCase().includes(q) ||
            l.turns?.some((v) => v.label.toLocaleLowerCase().includes(q)),
        )
      )
    })
  }, [all, query, scope, scope === "relBoth" ? showing : undefined])
  const peers = useMemo(
    () =>
      matches.map(({ character, shared, links }) => ({
        character,
        shared,
        links: links.map((link) => effective(link, currentTurn(link, snapshot, step - 1))),
      })),
    [matches, snapshot, step],
  )
  const selected = matches.find((row) => row.character.id === peer) ?? matches[0]
  const selectedId = selected?.character.id
  const markers = useMemo(() => {
    const ids = new Set<number>()
    if (route) {
      const placements = new Set(
        selected?.links.flatMap((link) => link.turns?.map((turn) => turn.sceneId) ?? []),
      )
      return route.trail.flatMap((id, i) => (placements.has(id) ? [i + 1] : []))
    }
    for (const link of selected?.links ?? [])
      for (const turn of link.turns ?? []) {
        const idx = ranks.get(turn.sceneId ?? "")
        if (idx !== undefined) ids.add(idx + 1)
      }
    return [...ids]
  }, [selected, ranks, route?.trail])
  function reset() {
    filter("relAll")
    search("")
    toggle(false)
  }
  function focusOn(id: string) {
    pick(id === focus.id ? selectedId : focus.id)
    select(id)
    reset()
  }
  function show(link: Relationship) {
    highlight(link)
    toggle(false)
    expand(false)
  }
  function save(next: Project, link?: Relationship, turn?: RelationshipTurn) {
    change(next)
    if (link) show(link)
    if (turn?.sceneId) seek(turn.sceneId)
    write(undefined)
  }
  async function exportCsv() {
    busy(true)
    fail(undefined)
    try {
      await download(t("relHistory"), "csv", relationshipsCsv(project, t))
    } catch (e) {
      fail(e)
    } finally {
      busy(false)
    }
  }
  function choose(id: string) {
    pick(id)
    toggle(false)
  }
  const searchBox = (
    <div className="row search cast-search">
      <Search size={14} />
      <Input
        aria-label={t("relSearch")}
        placeholder={t("relSearch")}
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      {query && (
        <Icon label={t("clear")} run={() => search("")}>
          <X />
        </Icon>
      )}
    </div>
  )
  const controls = (
    <div className="rel-controls row">
      <div className="rel-focus row">
        <Portrait character={focus} assets={assets} />
        <Find label={t("relSelect")} items={cast} id={focus.id} choose={focusOn} />
      </div>
      {searchBox}
      <Menu
        label={t("filter")}
        style={"rel-scope" + (scope === "relAll" ? "" : " chosen")}
        select={(id) => filter(id as Key)}
        items={filters.map((id) => ({ id, label: t(id) }))}
      >
        <ListFilter />
        <span className="ellipsis">{t(scope)}</span>
        <ChevronDown />
      </Menu>
      <span className="spacer" />
      <Icon label={t(full ? "relInspect" : "relFull")} run={() => expand(!full)}>
        {full ? <Minimize2 /> : <Maximize2 />}
      </Icon>
    </div>
  )
  return (
    <section className={"rel-desk" + (full ? " rel-expanded" : "")} aria-label={t("relMap")}>
      <header className="rel-head row">
        <Icon label={t("back")} run={close}>
          <ArrowLeft />
        </Icon>
        <h2 className="ellipsis">{t("relMap")}</h2>
        <span className="spacer" />
        <Icon
          label={t("relExport")}
          disabled={saving || !project.relationships?.length}
          run={() => void exportCsv()}
        >
          <Download />
        </Icon>
        <Button
          size="sm"
          variant={paths ? "secondary" : "ghost"}
          aria-label={t("relCompare")}
          aria-pressed={paths}
          isDisabled={!at}
          onPress={() => {
            expand(false)
            toggle(!paths)
          }}
        >
          <GitMerge />
          <span>{t("relCompare")}</span>
        </Button>
        <Button
          size="sm"
          aria-label={t("relNew")}
          isDisabled={cast.length < 2}
          onPress={() => write({ kind: "relationship", from: focus.id, to: selectedId })}
        >
          <Plus />
          <span>{t("relNew")}</span>
        </Button>
      </header>
      {!!error && <p role="alert">{failure(t, error)}</p>}
      <div className="rel-body" ref={body}>
        {!full && (
          <aside className="rel-pairs">
            <h3 className="row">
              {t("relPeers")}
              <span className="ordinal">{peers.length}</span>
            </h3>
            {searchBox}
            <div className="rel-pair-list">
              <Windowed
                key={
                  focus.id +
                  "-" +
                  scope +
                  "-" +
                  query +
                  "-" +
                  Math.floor(peers.findIndex((p) => p.character.id === selectedId) / 24)
                }
                items={peers}
                label={t("relPeers")}
                size={24}
                initialIndex={peers.findIndex((p) => p.character.id === selectedId)}
              >
                {({ character, links, shared }) => (
                  <Button
                    variant="ghost"
                    key={character.id}
                    aria-current={character.id === selectedId || undefined}
                    onPress={() => choose(character.id)}
                  >
                    <Portrait character={character} assets={assets} />
                    <div className="rel-identity">
                      <strong className="ellipsis">{character.name}</strong>
                      <small className="ellipsis" data-tone={links[0]?.tone}>
                        {links[0]?.label ?? t("relMapShared")}
                      </small>
                    </div>
                    <span className="ordinal" title={t("relMapShared")}>
                      {shared}
                    </span>
                  </Button>
                )}
              </Windowed>
              {!peers.length && <p>{t("noResults")}</p>}
            </div>
          </aside>
        )}
        <div className="rel-center">
          {controls}
          <div className="rel-canvas">
            {!peers.length ? (
              <div className="rel-empty">
                <Network size={32} />
                <h3>{t("relMapEmpty")}</h3>
                {query || scope !== "relAll" ? (
                  <Button size="sm" variant="tertiary" onPress={reset}>
                    {t("clear")}
                  </Button>
                ) : cast.length < 2 ? (
                  <p>{t("castRelationHint")}</p>
                ) : (
                  <Button
                    size="sm"
                    variant="secondary"
                    onPress={() => write({ kind: "relationship", from: focus.id })}
                  >
                    <Plus />
                    {t("relNew")}
                  </Button>
                )}
              </div>
            ) : (
              <RelationshipMap
                focus={focus}
                assets={assets}
                peers={peers}
                selected={selectedId}
                select={choose}
              />
            )}
          </div>
          <div className="rel-scrub">
            <div className="row">
              <strong>{t(route ? "relPlayed" : "relOrder")}</strong>
              {route && (
                <Button
                  size="sm"
                  variant="tertiary"
                  aria-label={t("relOrder")}
                  onPress={() => trace(undefined)}
                >
                  <X />
                  <span className="ellipsis">{t("relOrder")}</span>
                </Button>
              )}
              <span className="spacer" />
              <small>
                {step} / {length}
              </small>
              <Icon label={t("previous")} run={() => move(step - 1)} disabled={!step}>
                <ChevronLeft />
              </Icon>
              <Icon label={t("next")} run={() => move(step + 1)} disabled={step >= length}>
                <ChevronRight />
              </Icon>
            </div>
            <Slider
              aria-label={t(route ? "relPlayed" : "relOrder")}
              minValue={0}
              maxValue={length}
              step={1}
              value={step}
              onChange={(n) => move(Number(n))}
            >
              <Slider.Track>
                <Slider.Fill />
                {markers.length <= 300 &&
                  markers.map((value) => (
                    <span
                      aria-hidden
                      key={value}
                      className="rel-tick"
                      style={{ left: (value / length) * 100 + "%" }}
                    />
                  ))}
                <Slider.Thumb aria-valuetext={showing?.title ?? t("relBefore")} />
              </Slider.Track>
            </Slider>
            <div className="rel-position row">
              {showing && <small>{t("relAfter")}</small>}
              {route ? (
                <strong className="ellipsis">{showing?.title ?? t("relBefore")}</strong>
              ) : (
                <Find
                  label={t("relChooseScene")}
                  id={at?.scene.id ?? beginning}
                  items={[{ id: beginning, name: t("relBefore") }, ...options]}
                  choose={(id) => seek(id === beginning ? "" : id)}
                />
              )}
              <Icon
                label={t("open") + " · " + t("scene")}
                run={() => showing && go(showing.scene.id)}
                disabled={!showing}
              >
                <ArrowUpRight />
              </Icon>
            </div>
            <small>{route ? t("relArrival") + " · " + at?.title : t("relSceneHelp")}</small>
          </div>
        </div>
        {!full && (
          <aside
            ref={inspector}
            className="rel-inspector"
            aria-label={t(paths && at ? "relCompare" : "relHistory")}
          >
            {paths && at ? (
              <>
                <div className="rel-pinned row">
                  <Button size="sm" variant="ghost" onPress={() => toggle(false)}>
                    <ArrowLeft />
                    {t("relReturn")}
                  </Button>
                </div>
                <PathsView
                  {...{ project, at, order, go, launch, show, preview }}
                  active={route?.trail}
                  focusLink={(link) => {
                    trace(undefined)
                    if (link) highlight(link)
                  }}
                  onReady={() => {
                    const scroller = body.current,
                      panel = inspector.current
                    if (scroller && panel && scroller.clientWidth <= 760)
                      scroller.scrollTop +=
                        panel.getBoundingClientRect().top - scroller.getBoundingClientRect().top
                  }}
                />
              </>
            ) : selected ? (
              <RelationshipHistory
                key={focus.id + "-" + selectedId}
                pair={selected}
                {...{ focus, assets, at, order, ranks, seek, open, go, focusOn }}
                edit={write}
              />
            ) : (
              <p className="rel-empty">{t("relNoPair")}</p>
            )}
          </aside>
        )}
      </div>
      {edit && <RelationshipEditor {...{ edit, project, save }} close={() => write(undefined)} />}
    </section>
  )
}
