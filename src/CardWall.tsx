import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react"
import { Button, Input, Pagination } from "@heroui/react"
import {
  ArrowRight,
  ArrowUpRight,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clock3,
  Eye,
  Filter,
  Flag,
  GitBranch,
  GripVertical,
  Image,
  Layers3,
  MessageSquare,
  Minus,
  Plus,
  Search,
  Users,
  X,
} from "lucide-react"
import { AssetMedia } from "./Assets"
import { useT } from "./i18n"
import { number, type Project } from "./model"
import { sceneStart } from "./outline"
import { Icon, Menu, SelectionMark, StatusIcon } from "./ui"
import { CardFilters } from "./CardForms"
import {
  cardDuration,
  bundleRange,
  noFilters,
  toggleCards,
  type CardData,
  type CardFilter,
  type Destination,
  type Face,
  type Slot,
  type Stat,
} from "./cardModel"
import "./cardWall.css"

export type WallState = { filters: CardFilter; marked: Set<string>; current: string }
export type WallProps = {
  data: CardData
  project: Project
  rows: Slot[]
  stats: Map<string, Stat>
  trial?: boolean
  value: WallState
  update: (v: WallState) => void
  visit?: (id: string) => void
  move: (ids: Set<string>, to: Destination) => void
}
const faces = ["cbSummaries", "cbPreview", "cbBeats"] as const
const sizes = [210, 270, 334]
const perPage = 36
export function CardWall({ project, data, rows, stats, value, update, visit, move, trial }: WallProps) {
  const t = useT(),
    { filters, marked, current } = value
  const [face, setFace] = useState<Face>("cbSummaries")
  const [images, show] = useState(true),
    [size, resize] = useState(1)
  const [filtering, filter] = useState(false)
  const [page, go] = useState(() =>
    Math.max(0, Math.floor(rows.findIndex((r) => r.id === current) / perPage)),
  )
  const [drag, dragging] = useState<{ ids: Set<string>; to?: Destination }>()
  const anchor = useRef(current),
    shift = useRef(false),
    wall = useRef<HTMLDivElement>(null)
  const request = useRef<string>("")
  const firstId = sceneStart(project)
  const shown = useMemo(() => rows.reduce((n, r) => n + Number(marked.has(r.id)), 0), [rows, marked])
  const offset = Math.min(page, Math.max(0, Math.ceil(rows.length / perPage) - 1)) * perPage
  const entries = rows.slice(offset, offset + perPage)
  const restrict = (p: CardFilter) => {
    go(0)
    update({ ...value, filters: p })
  }
  const active = !!(filters.group || filters.status || filters.story || filters.location || filters.speaker)
  const filtered = active || filters.only || !!filters.text
  const choose = (id: string) => update({ ...value, current: id })
  function mark(id: string, on: boolean, range: boolean) {
    const ids = range ? bundleRange(rows, anchor.current, id) : [id]
    if (!range) anchor.current = id
    shift.current = false
    const next = toggleCards(marked, ids, on)
    update({
      ...value,
      current: id,
      marked: next,
      filters: filters.only && !next.size ? { ...filters, only: false } : filters,
    })
  }
  function focus(id: string, scroll = false) {
    const pos = rows.findIndex((r) => r.id === id)
    if (pos < 0) return
    go(Math.floor(pos / perPage))
    choose(id)
    if (scroll) request.current = id
  }
  useEffect(() => {
    if (wall.current) wall.current.scrollTop = 0
  }, [offset, filters])
  useEffect(() => {
    if (!request.current) return
    const el = wall.current?.querySelector<HTMLButtonElement>('.cb-card[data-current="true"] .cb-main')
    if (el) {
      el.focus({ preventScroll: true })
      el.closest(".cb-card")?.scrollIntoView({ block: "nearest" })
      request.current = ""
    }
  }, [current, offset, rows])
  useEffect(() => {
    const index = rows.findIndex((r) => r.id === current)
    if (index >= 0) go(Math.floor(index / perPage))
  }, [current])
  function keys(event: KeyboardEvent, id: string, pos: number) {
    const { key, shiftKey, ctrlKey, metaKey, altKey } = event
    if (event.nativeEvent.isComposing) return
    if (key === " " && !altKey) {
      event.preventDefault()
      event.stopPropagation()
      mark(id, !marked.has(id), shiftKey)
      return
    }
    if (
      !["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End", "PageUp", "PageDown"].includes(key)
    )
      return
    const columns = Math.max(1, getComputedStyle(wall.current!).gridTemplateColumns.split(" ").length)
    const jump =
      key === "Home"
        ? -rows.length
        : key === "End"
          ? rows.length
          : key === "PageUp"
            ? -perPage
            : key === "PageDown"
              ? perPage
              : key === "ArrowUp"
                ? -columns
                : key === "ArrowDown"
                  ? columns
                  : key === "ArrowLeft"
                    ? -1
                    : 1
    const next = Math.min(rows.length - 1, Math.max(0, pos + jump))
    event.preventDefault()
    event.stopPropagation()
    if (altKey && next !== pos) {
      const ids = marked.has(id) ? marked : new Set([id])
      if (!ids.has(rows[next].id)) move(ids, { id: rows[next].id, where: next < pos ? "before" : "after" })
      return
    }
    if (shiftKey) {
      update({
        ...value,
        current: rows[next].id,
        marked: toggleCards(marked, bundleRange(rows, anchor.current, rows[next].id), true),
      })
      request.current = rows[next].id
      go(Math.floor(next / perPage))
    } else if (!ctrlKey && !metaKey) {
      anchor.current = rows[next].id
      focus(rows[next].id, true)
    }
  }
  const groupLabel = data.paths.get(filters.group)
  const filtersLabel = [
    groupLabel,
    project.characters.find((c) => c.id === filters.speaker)?.name,
    project.locations?.find((l) => l.id === filters.location)?.name,
    project.storylines?.find((s) => s.id === filters.story)?.title,
    filters.status
      ? t(filters.status === "omitted" ? "spOmitted" : (filters.status as "draft" | "review" | "final"))
      : "",
  ]
    .filter(Boolean)
    .join(" · ")
  const summary = useMemo(() => {
    let ms = 0,
      lines = 0,
      final = 0
    for (const r of rows) {
      const c = data.cards.get(r.id)!
      if (c.scene.status === "final") final++
      const st = stats.get(r.id)
      if (!c.scene.omitted && st) {
        ms += st.durationMs
        lines += st.lines
      }
    }
    return { ms, lines, final }
  }, [data, rows, stats])
  return (
    <div className="cb-wall">
      <div className="cb-filters row">
        <div className="cb-search row">
          <Search size={14} />
          <Input
            aria-label={t("cbPattern")}
            placeholder={t("cbPattern")}
            value={filters.text}
            onChange={(e) => restrict({ ...filters, text: e.target.value })}
          />
          {filters.text && (
            <Icon label={t("clear")} run={() => restrict({ ...filters, text: "" })}>
              <X />
            </Icon>
          )}
        </div>
        <Button
          size="sm"
          variant={active ? "secondary" : "ghost"}
          aria-label={t("cbFilters")}
          onPress={() => filter(true)}
        >
          <Filter />
          {t("cbFilters")}
        </Button>
        <Menu
          label={t("cbFace")}
          style="cb-view"
          items={[
            ...faces.map((id) => ({ id, label: t(id), icon: face === id ? <Check /> : undefined })),
            { id: "art", label: t("cbPictures"), icon: images ? <Check /> : <Image /> },
          ]}
          select={(id) => (id === "art" ? show(!images) : setFace(id as Face))}
        >
          {face === "cbPreview" ? <BookOpen /> : face === "cbBeats" ? <Layers3 /> : <Eye />}
          {t(face)}
          <ChevronDown />
        </Menu>
        <span className="spacer" />
        <div className="cb-zoom row">
          <Icon label={t("cbLess")} run={() => resize(size - 1)} disabled={!size}>
            <Minus />
          </Icon>
          <Icon label={t("cbMore")} run={() => resize(size + 1)} disabled={size === sizes.length - 1}>
            <Plus />
          </Icon>
        </div>
      </div>
      <div className="cb-summary row">
        {!!rows.length && (
          <SelectionMark
            label={t("cbSelect")}
            checked={shown === rows.length}
            partial={shown > 0 && shown < rows.length}
            set={(on) =>
              update({
                ...value,
                marked: toggleCards(
                  marked,
                  rows.map((r) => r.id),
                  on,
                ),
                filters: filters.only && !on ? { ...filters, only: false } : filters,
              })
            }
          />
        )}
        <b>
          {rows.length}
          {filtered && " / " + project.scenes.length} {t("scenes")}
        </b>
        {active && (
          <span className="ellipsis" title={filtersLabel}>
            {filtersLabel}
          </span>
        )}
        {filtered && (
          <Button size="sm" variant="ghost" onPress={() => restrict(noFilters)}>
            <X />
            {t("findReset")}
          </Button>
        )}
        {!filtered && (
          <>
            <span className="row">
              <StatusIcon status="final" />
              {summary.final} {t("final")}
            </span>
            {!!stats.size && (
              <>
                <span className="row">
                  <MessageSquare />
                  {summary.lines} {t("lines")}
                </span>
                <span className="row" title={t("cbTime")}>
                  <Clock3 />≈ {cardDuration(summary.ms)}
                </span>
              </>
            )}
          </>
        )}
        <span className="spacer" />
        {rows.length > perPage && (
          <Pagination className="cb-pages" size="sm" aria-label={t("cards")}>
            <Pagination.Summary>
              {offset + 1}–{offset + entries.length} / {rows.length}
            </Pagination.Summary>
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  aria-label={t("readerPrevPage")}
                  isDisabled={!offset}
                  onPress={() => go(offset / perPage - 1)}
                >
                  <ChevronLeft />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  aria-label={t("readerNextPage")}
                  isDisabled={offset + perPage >= rows.length}
                  onPress={() => go(offset / perPage + 1)}
                >
                  <ChevronRight />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        )}
      </div>
      <div
        className="cb-scroll"
        ref={wall}
        data-density={size}
        style={{ "--cb-width": sizes[size] + "px" } as CSSProperties}
      >
        {!entries.length && (
          <div className="cb-empty">
            <Search />
            <b>{t("noResults")}</b>
            <Button size="sm" variant="secondary" onPress={() => restrict(noFilters)}>
              {t("findReset")}
            </Button>
          </div>
        )}
        {entries.map((r, i) => {
          const { id, index, parent } = r
          const card = data.cards.get(id)!,
            { scene, stories, artwork, cast } = card
          const label = number(index) + " · " + scene.title
          const path = data.paths.get(parent)
          const meta = stats.get(id),
            from = data.index.byId.get(id)!
          const beats = stories.flatMap((a) =>
            a.cell.beats.map((b) => ({ title: b.beat.title, color: a.story.color })),
          )
          const changed =
            trial && (from.index !== index || from.parent !== parent || from.position !== r.position)
          const text = face === "cbSummaries" ? scene.synopsis : card.excerpt
          const art = images && artwork && size > 0 && face === "cbSummaries"
          return (
            <article
              className="cb-card"
              key={id}
              data-current={id === current}
              data-selected={marked.has(id)}
              data-changed={!!changed}
              data-drop={drag?.to?.id === id ? drag.to.where : undefined}
              data-drag={drag?.ids.has(id)}
              style={{ "--cb-color": stories[0]?.story.color ?? "var(--muted)" } as CSSProperties}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = "move"
                e.dataTransfer.setData("text/plain", id)
                dragging({ ids: marked.has(id) ? marked : new Set([id]) })
              }}
              onDragEnd={() => dragging(undefined)}
              onDragOver={(e) => {
                if (!drag || drag.ids.has(id)) return
                e.preventDefault()
                e.dataTransfer.dropEffect = "move"
                const rect = e.currentTarget.getBoundingClientRect(),
                  where = e.clientX < rect.left + rect.width / 2 ? "before" : "after"
                if (drag.to?.id !== id || drag.to.where !== where) dragging({ ...drag, to: { id, where } })
              }}
              onDrop={(e) => {
                if (!drag || drag.ids.has(id)) return
                e.preventDefault()
                const rect = e.currentTarget.getBoundingClientRect()
                move(drag.ids, { id, where: e.clientX < rect.left + rect.width / 2 ? "before" : "after" })
                dragging(undefined)
              }}
              onPointerDownCapture={(e) => {
                shift.current = e.shiftKey
              }}
              onKeyDownCapture={(e) => {
                shift.current = e.shiftKey
              }}
            >
              <div className="cb-cap row">
                <SelectionMark
                  label={t("cbMarked") + " · " + label}
                  checked={marked.has(id)}
                  set={(on) => mark(id, on, shift.current)}
                />
                <strong>
                  {changed && from.index !== index && (
                    <>
                      <s>{number(from.index)}</s>
                      <ArrowRight />
                    </>
                  )}
                  {number(index)}
                </strong>
                {scene.productionNumber && <span>#{scene.productionNumber}</span>}
                {firstId === id && <Flag size={12} aria-label={t("start")} />}
                <span className="spacer" />
                {scene.omitted ? (
                  <span>{t("spOmitted")}</span>
                ) : (
                  <>
                    <StatusIcon status={scene.status} />
                    <span>{t(scene.status)}</span>
                  </>
                )}
                <span className="cb-grip" title={t("cbDrag")}>
                  <GripVertical />
                </span>
              </div>
              <Button
                variant="ghost"
                aria-label={label}
                aria-pressed={id === current}
                className="cb-main"
                onKeyDown={(e) => keys(e, id, offset + i)}
                onPress={(e) => {
                  if (e.shiftKey || e.ctrlKey || e.metaKey)
                    mark(id, e.shiftKey || !marked.has(id), e.shiftKey)
                  else {
                    anchor.current = id
                    choose(id)
                  }
                }}
              >
                {art && (
                  <span className="cb-art">
                    <AssetMedia asset={artwork} />
                  </span>
                )}
                <span className="cb-title">{scene.title}</span>
                {scene.heading && (
                  <span className="cb-slug ellipsis" title={scene.heading}>
                    {scene.heading}
                  </span>
                )}
                {face === "cbBeats" ? (
                  <span className="cb-beats">
                    {beats.length ? (
                      beats.slice(0, 3).map((b, j) => (
                        <span className="ellipsis" key={j}>
                          <i style={{ background: b.color }} />
                          {b.title}
                        </span>
                      ))
                    ) : (
                      <em>{t("cbNoBeats")}</em>
                    )}
                  </span>
                ) : (
                  <span className="cb-copy" data-art={!!art} data-script={face === "cbPreview"}>
                    {text || <em>{t(face === "cbPreview" ? "cbNoScript" : "cbNoSynopsis")}</em>}
                  </span>
                )}
                <span className="cb-fill" />
                <span className="cb-track row" title={stories.map((a) => a.story.title).join(" · ")}>
                  {stories.slice(0, 4).map(({ story }) => (
                    <i style={{ background: story.color }} key={story.id} />
                  ))}
                  <span className="ellipsis">{stories[0]?.story.title ?? path ?? "—"}</span>
                  {stories.length > 1 && <small>+{stories.length - 1}</small>}
                </span>
                <span className="cb-foot row">
                  <span className="row" title={cast.join(", ")}>
                    <Users />
                    {cast.length}
                  </span>
                  <span className="row" title={t("choices")}>
                    <GitBranch />
                    {scene.choices.length}
                  </span>
                  <span className="spacer" />
                  {meta && (
                    <span className="row">
                      <Clock3 />
                      {meta.estimated ? "≈ " : ""}
                      {cardDuration(meta.durationMs)}
                    </span>
                  )}
                </span>
              </Button>
              <div className="cb-tail row">
                {path ? (
                  <Button
                    variant="ghost"
                    size="sm"
                    aria-label={t("cbFocus") + " · " + path}
                    onPress={() => restrict({ ...filters, group: filters.group === parent ? "" : parent })}
                  >
                    <span className="ellipsis" title={path}>
                      {path}
                    </span>
                  </Button>
                ) : (
                  <span className="ellipsis">{t("cbRoot")}</span>
                )}
                <span className="spacer" />
                {visit && (
                  <Icon label={t("cbOpen") + " · " + scene.title} run={() => visit(id)}>
                    <ArrowUpRight />
                  </Icon>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {filtering && (
        <CardFilters {...{ project, data, filters }} close={() => filter(false)} update={restrict} />
      )}
    </div>
  )
}
