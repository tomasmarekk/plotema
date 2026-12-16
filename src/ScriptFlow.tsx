import { useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Crosshair,
  FileText,
  FolderOpen,
  ScrollText,
  LibraryBig,
  X,
  GalleryHorizontal,
  Route,
  Waypoints,
  Check,
} from "lucide-react"
import { Button } from "@heroui/react"
import { PathButton } from "./ScriptPath"
import type { PathControls } from "./useScriptPath"
import type { Visit } from "./scriptPathModel"
import { Icon, Menu } from "./ui"
import { useT } from "./i18n"
import { sceneLabel, type Project } from "./model"
import { pageOffsets, visiblePages, type ScriptView } from "./scriptFlowModel"
import type { ReadingControls } from "./collectionModel"
import "./script-flow.css"

type Scope = { start: number; end: number; title?: string }
type Base = {
  project: Project
  index: number
  scope: Scope
  view: ScriptView
}

const labels = { scene: "swSingle", group: "swGroup", all: "swAll" } as const
const icons = { scene: FileText, group: FolderOpen, all: ScrollText }
export function FlowMenu({
  view,
  set,
  open,
  beginPath,
  planPath,
}: {
  view: ScriptView
  set: (view: ScriptView) => void
  open: () => void
  beginPath: () => void
  planPath: () => void
}) {
  const t = useT()
  const Glyph = icons[view]
  return (
    <Menu
      label={t("swLayout")}
      style={view === "scene" ? "tool flow-trigger" : "flow-options"}
      items={[
        ...(Object.keys(labels) as ScriptView[]).map((id) => {
          const Icon = icons[id]
          return { id, label: t(labels[id]), icon: view === id ? <Check /> : <Icon /> }
        }),
        { id: "collections", label: t("clTitle"), icon: <LibraryBig /> },
        { id: "plan", label: t("plPath"), icon: <Waypoints /> },
        { id: "fromScene", label: t("rpBegin"), icon: <Route /> },
      ]}
      select={(id) =>
        id === "collections"
          ? open()
          : id === "fromScene"
            ? beginPath()
            : id === "plan"
              ? planPath()
              : set(id as ScriptView)
      }
    >
      <Glyph size={15} />
      {view !== "scene" && (
        <>
          <span>{t(labels[view])}</span>
          <ChevronDown size={12} />
        </>
      )}
    </Menu>
  )
}

export function FlowBar({
  project,
  index,
  scope,
  view,
  position,
  collections,
  beginPath,
  planPath,
  route,
  set,
  step,
  back,
}: Base & {
  collections: ReadingControls
  beginPath: () => void
  planPath: () => void
  route?: PathControls
  position: number
  set: (view: ScriptView) => void
  step: (by: number) => void
  back: () => void
}) {
  const t = useT(),
    scene = project.scenes[index]
  return (
    <div className="flow-bar row" role="group" aria-label={t(route ? "rpTitle" : "scriptOrder")}>
      {route ? (
        <PathButton controls={route} />
      ) : collections.reading ? (
        <>
          <Button
            variant="ghost"
            size="sm"
            className="flow-collection"
            aria-label={t("clTitle")}
            onPress={collections.open}
          >
            <LibraryBig />
            <span className="ellipsis" title={collections.reading.name}>
              {collections.reading.name}
            </span>
            <ChevronDown />
          </Button>
          <Icon
            label={t(collections.reading.context ? "clHide" : "clShow")}
            className={collections.reading.context ? "chosen" : ""}
            run={collections.context}
          >
            <GalleryHorizontal />
          </Icon>
        </>
      ) : (
        <FlowMenu {...{ view, set, beginPath, planPath }} open={collections.open} />
      )}
      {scope.title && (
        <span className="flow-section ellipsis" title={scope.title}>
          {scope.title}
        </span>
      )}
      <i />
      <Button size="sm" variant="ghost" className="flow-here" aria-label={t("swJump")} onPress={back}>
        <Crosshair size={13} />
        <span className="flow-caption">{t("swNow")}</span>
        <span className="ellipsis" title={scene.title}>
          {sceneLabel(scene, index)} · {scene.title}
        </span>
      </Button>
      <span className="spacer" />
      <span className="flow-index">
        {route ? route.at + 1 : position - scope.start + 1} /{" "}
        {route ? route.visits.length : scope.end - scope.start}
      </span>
      <Icon label={t("previous")} run={() => step(-1)} disabled={position <= scope.start}>
        <ChevronLeft />
      </Icon>
      <Icon label={t("next")} run={() => step(1)} disabled={position + 1 >= scope.end}>
        <ChevronRight />
      </Icon>
      {route && (
        <Icon label={t("rpEnd")} run={route.end}>
          <X />
        </Icon>
      )}
      {collections.reading && (
        <Icon label={t("clEnd")} run={collections.end}>
          <X />
        </Icon>
      )}
    </div>
  )
}

type Window = { from: number; to: number }
type Anchor = { element: HTMLElement; top: number }
export type Activate = (index: number, block?: string, visit?: number) => void
type Props = Base & {
  sequence?: number[]
  visits?: Visit[]
  go: (scene: string, block?: string, visit?: number) => void
  children: (index: number, activate: Activate) => ReactNode
}

// Keep one editing controller and the actual focused textarea mounted. The
// window may move independently when the writer scrolls to read another scene.
export function ScriptFlow({ project, index, view, scope, go, children, sequence, visits }: Props) {
  const pane = useRef<HTMLDivElement>(null)
  const scenes = sequence ? sequence.map((i) => project.scenes[i]) : project.scenes
  const { start, end } = scope
  const continuous = !!sequence || view !== "scene"
  const heights = useRef(new Map<string, number>())
  const cache = useRef<
    { offsets: number[]; start: number; end: number; scenes: typeof scenes; visits?: Visit[] } | undefined
  >(undefined)
  const original = useRef<(Anchor & { scroll: number }) | null>(null)
  const bottom = useRef<number | null>(null)
  const switchAt = useRef<Anchor | null>(null)
  const layout = useRef<
    { scene: string; index: number; view: ScriptView | "collection" | "route" } | undefined
  >(undefined)
  const scheduled = useRef(0)
  const [range, setRange] = useState<Window>({ from: index, to: index + 1 })
  const active = (visits ? visits[index].at + "/" : "") + scenes[index].id
  const offsets = continuous ? pageOffsets(scenes, start, end, heights.current, visits) : [0, 0]
  const jump = layout.current?.scene !== active || layout.current?.index !== index
  const fresh = jump && !switchAt.current
  const recent = useRef<HTMLTextAreaElement | null>(null)
  const open = useRef(go)
  const source = useRef(project.scenes)
  const kind = visits ? "route" : sequence ? "collection" : view
  const activate: Activate = useCallback((next, block = "", visit) => {
    const element = document.activeElement
    switchAt.current =
      element instanceof HTMLElement && pane.current?.contains(element)
        ? { element, top: element.getBoundingClientRect().top }
        : null
    const target = source.current[next]
    if (target) open.current(target.id, block, visit)
  }, [])

  useLayoutEffect(() => {
    const root = pane.current!
    open.current = go
    source.current = project.scenes
    cache.current = { offsets, start, end, scenes, visits }
    const resized = original.current
    const clicked = switchAt.current
    const endAt = bottom.current
    bottom.current = null
    original.current = null
    switchAt.current = null
    if (fresh) {
      // A render between the jump and the first measurement must not revive
      // the previous range and displace the new target by an entire scene.
      if (continuous && (range.from !== index || range.to !== index + 1))
        setRange({ from: index, to: index + 1 })
      const node = root.querySelector<HTMLElement>(".manuscript")
      if (node) root.scrollTop += node.getBoundingClientRect().top - root.getBoundingClientRect().top
    } else if (layout.current?.view !== kind && !jump) {
      // The active scene keeps its keyed fields even when changing scope.
      const field = recent.current
      const target =
        field?.isConnected && field.closest(".manuscript") ? field : root.querySelector(".manuscript")
      if (target)
        root.scrollTop +=
          target.getBoundingClientRect().top -
          root.getBoundingClientRect().top -
          (target === field ? root.clientHeight * 0.35 : 0)
    } else if (clicked?.element.isConnected) {
      root.scrollTop += clicked.element.getBoundingClientRect().top - clicked.top
    } else if (endAt !== null && Math.abs(root.scrollTop - endAt) < 2) {
      root.scrollTop = root.scrollHeight
    } else if (resized?.element.isConnected) {
      const now = root.scrollTop
      const shift = resized.element.getBoundingClientRect().top - resized.top + now - resized.scroll
      // WebKitGTK can clamp the pane to zero while React replaces the
      // spacers on both sides of a scene. Use the last observed position
      // for that transient reset, preserving normal scrolling and jumps.
      const base = now === 0 && resized.scroll > 0 ? resized.scroll : now
      if (base !== now || Math.abs(shift) > 0.5) root.scrollTop = base + shift
    }
    layout.current = { scene: active, index, view: kind }
  })

  useLayoutEffect(() => {
    if (!continuous) return
    const root = pane.current!
    function refresh() {
      scheduled.current = 0
      const { start, end, scenes, visits } = cache.current!
      const top = root.getBoundingClientRect().top
      const parts = root.querySelectorAll<HTMLElement>("[data-flow-index]")
      let anchor: Anchor | null = null
      let resized = false
      for (const element of parts) {
        const position = Number(element.dataset.flowIndex)
        const key = (visits ? visits[position].at + "/" : "") + scenes[position].id
        const rect = element.getBoundingClientRect()
        if (!anchor && rect.bottom > top && rect.top < top + root.clientHeight)
          anchor = { element, top: rect.top }
        if (rect.height > 0 && heights.current.get(key) !== rect.height) {
          heights.current.set(key, rect.height)
          resized = true
        }
      }
      const offsets = resized
        ? pageOffsets(scenes, start, end, heights.current, visits)
        : cache.current!.offsets
      const pad = Math.max(550, root.clientHeight * 0.8)
      const { from, to } = visiblePages(
        offsets,
        root.scrollTop - pad,
        root.scrollTop + root.clientHeight + pad,
      )
      if (!resized && range.from === from + start && range.to === to + start && parts.length >= to - from)
        return
      original.current = anchor ? { ...anchor, scroll: root.scrollTop } : null
      bottom.current =
        root.scrollTop > 0 && root.scrollHeight - root.clientHeight - root.scrollTop <= 1
          ? root.scrollTop
          : null
      setRange({ from: from + start, to: to + start })
    }
    function schedule() {
      if (!scheduled.current) scheduled.current = requestAnimationFrame(refresh)
    }
    function onScroll() {
      // An actual scroll to the start supersedes the old viewport anchor.
      if (!root.scrollTop) original.current = null
      schedule()
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(root)
    for (const node of root.querySelectorAll("[data-flow-index]")) observer.observe(node)
    root.addEventListener("scroll", onScroll, { passive: true })
    schedule()
    return () => {
      root.removeEventListener("scroll", onScroll)
      observer.disconnect()
      cancelAnimationFrame(scheduled.current)
      scheduled.current = 0
    }
  }, [start, end, index, active, continuous, range, scenes.length])

  const pages: ReactNode[] = []
  if (continuous) {
    const indices = new Set<number>()
    indices.add(index)
    // On a direct jump detach the old field before a closing menu or modal
    // can restore focus to it and undo navigation. In-place clicks retain it.
    if (!fresh) for (let i = Math.max(start, range.from); i < Math.min(end, range.to); i++) indices.add(i)
    const gap = (a: number, b: number) => {
      if (a < b)
        pages.push(
          <div
            key={"space/" + a}
            aria-hidden="true"
            style={{ height: offsets[b - start] - offsets[a - start] }}
          />,
        )
    }
    let previous = start
    for (const i of [...indices].sort((a, b) => a - b)) {
      gap(previous, i)
      pages.push(
        <div data-flow-index={i} key={"scene/" + (visits ? visits[i].at + "/" : "") + scenes[i].id}>
          {children(i, activate)}
        </div>,
      )
      previous = i + 1
    }
    gap(previous, end)
  } else pages.push(<div key={"scene/" + active}>{children(index, activate)}</div>)
  return (
    <div
      className="page-scroll"
      data-flow={continuous || undefined}
      ref={pane}
      onFocusCapture={(e) => {
        if (e.target instanceof HTMLTextAreaElement && e.target.closest(".screenplay"))
          recent.current = e.target
      }}
    >
      {pages}
    </div>
  )
}
