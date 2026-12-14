import { useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Input, Pagination, Tooltip } from "@heroui/react"
import {
  ArrowRight,
  BookOpen,
  Boxes,
  MapPin,
  Pencil,
  Plus,
  Route,
  Search,
  UserRound,
  Variable,
  X,
} from "lucide-react"
import { AssetMedia } from "./Assets"
import { useGridLabels, useT } from "./i18n"
import type { Project, WorldEntry, WorldKind, WorldLink } from "./model"
import { Icon, StatusIcon } from "./ui"
import { worldBacklinks, worldKindKeys, worldTargets, type Incoming, type Target } from "./worldModel"
import "./world-network.css"

type Props = {
  project: Project
  entry: WorldEntry
  open: (kind: WorldKind, id: string) => void
  edit: (source: WorldEntry, edge: WorldLink) => void
  link: () => void
}
const symbols = {
  scene: BookOpen,
  entry: Boxes,
  character: UserRound,
  location: MapPin,
  storyline: Route,
  variable: Variable,
}

// Each wire spans the same height as its stack. Normalize the endpoints to keep
// the arrow on the receiving side when the inspector or roster changes width.
function Wire({ index, count, incoming }: { index: number; count: number; incoming: boolean }) {
  const y = ((index + 0.5) * 1000) / count
  const [start, end] = incoming ? [y, 500] : [500, y]
  return (
    <span
      className="wn-wire"
      aria-hidden="true"
      style={{ height: count * 100 + "%", top: -index * 100 + "%" }}
    >
      <svg viewBox="0 0 1000 1000" preserveAspectRatio="none">
        <path d={`M0 ${start} C495 ${start} 505 ${end} 1000 ${end}`} vectorEffect="non-scaling-stroke" />
      </svg>
      <span className="wn-arrow" style={{ top: end / 10 + "%" }} />
    </span>
  )
}

type WingProps = Pick<Props, "open" | "edit"> & {
  incoming: boolean
  links: Incoming[]
  targets: Map<string, Target>
  query: string
  size: number
}

function Wing({ incoming, links, targets, query, size, open, edit }: WingProps) {
  const t = useT(),
    grid = useGridLabels()
  const [offset, setOffset] = useState(0)
  const direction = t(incoming ? "worldIncoming" : "worldOutgoing")
  const matches = useMemo(() => {
    const result = []
    for (const { source, edge } of links) {
      // An incoming link belongs to its origin, including when a reciprocal link exists.
      const key = incoming ? "entry:" + source.id : edge.kind + ":" + edge.target
      const target = targets.get(key)
      if (!target) continue
      if (
        query &&
        ![target.name, target.detail, target.target, edge.label].some((value) =>
          value.toLowerCase().includes(query),
        )
      )
        continue
      result.push({ key, source, edge, target })
    }
    return result
  }, [links, incoming, query, targets])
  if (!matches.length) return null
  const start = Math.floor(Math.min(offset, matches.length - 1) / size) * size
  const items = matches.slice(start, start + size)
  const end = start + items.length
  return (
    <section className={"wn-wing " + (incoming ? "wn-in" : "wn-out")} aria-label={direction}>
      <div className="wn-caption">
        <span className="ellipsis">{direction}</span>
        <span>{matches.length}</span>
      </div>
      <div className="wn-stack" style={{ maxHeight: items.length * 130 }}>
        {items.map(({ key, target, edge, source }, index) => {
          const Symbol = symbols[target.kind]
          const type = t(worldKindKeys[target.kind])
          const detail =
            target.kind === "entry" && target.detail
              ? target.detail
              : [type, target.detail].filter(Boolean).join(" · ")
          const label = edge.label.trim() || direction
          return (
            <div className="wn-branch" key={key}>
              <Wire count={items.length} index={index} incoming={incoming} />
              <div className="wn-card">
                <Tooltip delay={420}>
                  <Button
                    className="wn-target"
                    variant="ghost"
                    aria-label={[t("open"), target.name, detail].join(" · ")}
                    onPress={(event) => {
                      if (target.kind === "entry" && event.pointerType === "keyboard") {
                        event.target.closest<HTMLElement>(".world-network")?.focus({ preventScroll: true })
                      }
                      open(target.kind, target.target)
                    }}
                  >
                    <span className="wn-kind">
                      <Symbol />
                      <span className="ellipsis">{detail}</span>
                    </span>
                    <strong className="ellipsis" dir="auto">
                      {target.name}
                    </strong>
                  </Button>
                  <Tooltip.Content className="wn-tip">
                    {target.name} · {detail}
                  </Tooltip.Content>
                </Tooltip>
                <Tooltip delay={420}>
                  <Button
                    className="wn-relation"
                    variant="ghost"
                    aria-label={[t("worldEditLink"), direction, target.name, label].join(" · ")}
                    onPress={() => edit(source, edge)}
                  >
                    <ArrowRight />
                    <span className="ellipsis" dir="auto">
                      {label}
                    </span>
                    <Pencil />
                  </Button>
                  <Tooltip.Content className="wn-tip">
                    {t("worldEditLink")} · {label}
                  </Tooltip.Content>
                </Tooltip>
              </div>
            </div>
          )
        })}
      </div>
      <div className="wn-pages">
        {matches.length > size && (
          <Pagination size="sm" aria-label={direction}>
            <Pagination.Summary aria-live="polite">
              {start + 1}–{end}
            </Pagination.Summary>
            <Pagination.Content>
              <Pagination.Item>
                <Pagination.Previous
                  aria-label={direction + " · " + grid("previous")}
                  isDisabled={!start}
                  onPress={() => setOffset(start - size)}
                >
                  <Pagination.PreviousIcon />
                </Pagination.Previous>
              </Pagination.Item>
              <Pagination.Item>
                <Pagination.Next
                  aria-label={direction + " · " + grid("next")}
                  isDisabled={end >= matches.length}
                  onPress={() => setOffset(end)}
                >
                  <Pagination.NextIcon />
                </Pagination.Next>
              </Pagination.Item>
            </Pagination.Content>
          </Pagination>
        )}
      </div>
    </section>
  )
}

export function WorldNetwork(props: Props) {
  const t = useT()
  return (
    <section
      className="world-network"
      tabIndex={-1}
      aria-label={t("worldNetwork") + " · " + props.entry.name}
    >
      <Network key={props.project.id + ":" + props.entry.id} {...props} />
    </section>
  )
}

function Network({ project, entry, edit, open, link }: Props) {
  const t = useT()
  const [text, setText] = useState("")
  const query = text.trim().toLowerCase()
  const [size, setSize] = useState(4)
  const stage = useRef<HTMLDivElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const template = project.world?.templates.find((v) => v.id === entry.templateId)
  const cover = entry.cover ? project.assets?.find((a) => a.id === entry.cover) : undefined
  const targets = useMemo(() => worldTargets(project), [project])
  const incoming = useMemo(
    () => worldBacklinks(project.world?.entries ?? []).get("entry:" + entry.id) ?? [],
    [project.world?.entries, entry.id],
  )
  const outgoing = useMemo(() => entry.links.map((edge) => ({ source: entry, edge })), [entry])
  const shared = { targets, open, edit, query, size }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([row]) => {
      setSize(Math.max(1, Math.min(10, Math.floor((row.contentRect.height - 76) / 94))))
    })
    observer.observe(stage.current!)
    return () => observer.disconnect()
  }, [])
  const clear = () => {
    setText("")
    search.current?.focus()
  }
  return (
    <>
      <div className="wn-actions">
        <div className="search row">
          <Search size={14} />
          <Input
            ref={search}
            aria-label={t("worldFindLink")}
            placeholder={t("worldFindLink")}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (text && e.key === "Escape" && !e.nativeEvent.isComposing) {
                e.stopPropagation()
                clear()
              }
            }}
          />
          {text && (
            <Icon label={t("clear")} run={clear}>
              <X />
            </Icon>
          )}
        </div>
        <Button size="sm" variant="tertiary" onPress={link}>
          <Plus />
          {t("worldAddLink")}
        </Button>
      </div>
      <div className="wn-viewport">
        <div ref={stage} className="wn-stage">
          <Wing key={"in:" + query} incoming links={incoming} {...shared} />
          <div className="wn-center">
            <div className="wn-focus" style={{ borderTopColor: template?.color }}>
              {cover && <AssetMedia asset={cover} className="wn-cover" />}
              <span className="wn-kind">
                <Boxes />
                <span className="ellipsis">{template?.name || t("worldEntry")}</span>
              </span>
              <h2 dir="auto" title={entry.name}>
                {entry.name}
              </h2>
              <span className="wn-state">
                <StatusIcon status={entry.status} />
                {t(entry.status)}
              </span>
            </div>
            <span className="wn-empty" role="status">
              {t(query ? "noResults" : "worldNoLinks")}
            </span>
          </div>
          <Wing key={"out:" + query} incoming={false} links={outgoing} {...shared} />
        </div>
      </div>
    </>
  )
}
