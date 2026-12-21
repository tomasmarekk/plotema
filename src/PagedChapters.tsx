import {
  memo,
  useEffect,
  useEffectEvent,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react"
import type { Ref } from "react"
import { Button, Spinner } from "@heroui/react"
import { call, type Failure } from "./api"
import type { SceneContent } from "./draftJournal"
import { failure, useT } from "./i18n"
import type { Scene } from "./model"
import type { SavedVisit } from "./reading"
import { Chapter } from "./ReadingChapter"

type Source = {
  id: string
  revision: number
  denied: () => void
  refresh: () => void
}

const LoadedChapter = memo(function LoadedChapter({
  id,
  revision,
  scene,
  position,
  visit,
  numbered,
  denied,
  refresh,
}: Source & { scene: Scene; position: number; visit?: number; numbered: boolean }) {
  const t = useT()
  const [page, show] = useState<SceneContent>()
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const lost = useEffectEvent(denied)
  const sceneId = scene.id
  useEffect(() => {
    if (scene.omitted) return
    const task = new AbortController()
    const { signal } = task
    void call<SceneContent>("scriptScene", { id, revision, sceneId, position }, signal)
      .then((result) => {
        if (signal.aborted) return
        if (result.revision !== revision || result.scene.id !== sceneId) throw { code: "conflict" }
        show(result)
      })
      .catch((e) => {
        if (signal.aborted) return
        if ((e as Failure)?.code === "forbidden") lost()
        else fail(e)
      })
    return () => task.abort()
  }, [id, revision, sceneId, position, scene.omitted, attempt])
  const stale = (issue as Failure)?.code === "conflict"
  if (!page && !scene.omitted)
    return (
      <div className="read-wait">
        {issue ? (
          <>
            <p role="alert">{stale ? t("pgChanged") : failure(t, issue)}</p>
            <Button
              size="sm"
              variant="secondary"
              onPress={() => {
                if (stale) refresh()
                else {
                  fail(undefined)
                  retry(attempt + 1)
                }
              }}
            >
              {t(stale ? "latest" : "retry")}
            </Button>
          </>
        ) : (
          <Spinner size="sm" aria-label={t("loading")} />
        )}
      </div>
    )
  return (
    <Chapter
      scene={page?.scene ?? scene}
      index={visit ?? position}
      cast={new Map(Object.entries(page?.speakers ?? {}))}
      numbered={numbered}
      visits={visit !== undefined}
    />
  )
})

export type ReadingNavigation = { go: (index: number) => void }
type Props = Source & {
  order: Scene[]
  path?: SavedVisit[]
  start: number
  production: boolean
  scoped: boolean
  select: (index: number) => void
  ref: Ref<ReadingNavigation>
}

// Reserve space for unopened chapters. Track the first visible chapter by
// its actual offset so a late reply above it cannot displace the reading line.
const estimate = 260
export function PagedChapters({ order, start, production, scoped, select, ref, path, ...source }: Props) {
  const t = useT()
  const viewport = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [center, move] = useState(0)
  const anchor = useRef({ index: 0, inset: 0 })
  const aligned = useRef({ top: 0, width: 0, height: 0 })
  const from = Math.max(0, center - 4)
  const to = Math.min(order.length, center + 9)

  function align() {
    const scroll = viewport.current
    const { index, inset } = anchor.current
    const item = list.current?.children[index - from] as HTMLElement | undefined
    if (!scroll || !item) return
    const top = item.offsetTop
    aligned.current = { top, width: scroll.clientWidth, height: scroll.clientHeight }
    scroll.scrollTop = top + Math.min(inset, Math.max(0, item.offsetHeight - 2))
  }
  function focus(index: number, inset: number) {
    anchor.current = { index, inset }
    if (index !== center) {
      move(index)
      select(index)
    } else if (inset === 0) align()
  }
  useImperativeHandle(ref, () => ({ go: (index) => focus(index, 0) }))
  useLayoutEffect(() => {
    align()
    let frame = 0
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(align)
    })
    observer.observe(viewport.current!)
    for (const child of list.current!.children) observer.observe(child)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [from, to, center])
  function onScroll() {
    const scroll = viewport.current!
    const nodes = list.current!.children
    // A resize can emit a scroll before ResizeObserver runs. Treat a
    // displaced anchor as reflow, not a request to change the current scene.
    const { width, height, top: previous } = aligned.current
    const item = nodes[anchor.current.index - from] as HTMLElement | undefined
    if (
      item &&
      (item.offsetTop !== previous || width !== scroll.clientWidth || height !== scroll.clientHeight)
    ) {
      align()
      return
    }
    const top = scroll.scrollTop
    const first = (nodes[0] as HTMLElement).offsetTop
    const last = nodes[nodes.length - 1] as HTMLElement
    const end = last.offsetTop + last.offsetHeight
    // A scrollbar drag or Home/End can jump beyond the rendered window.
    if (top < first && from > 0) {
      focus(Math.max(0, from - Math.ceil((first - top) / estimate)), 0)
      return
    }
    if (top >= end && to < order.length) {
      focus(Math.min(order.length - 1, to + Math.floor((top - end) / estimate)), 0)
      return
    }
    let i = nodes.length - 1
    while (i > 0 && (nodes[i] as HTMLElement).offsetTop > top + 1) i--
    focus(from + i, top - (nodes[i] as HTMLElement).offsetTop)
  }
  return (
    <div
      className="read-scroll read-window"
      role="region"
      aria-label={t("script")}
      ref={viewport}
      onScroll={onScroll}
      tabIndex={0}
    >
      <p className="read-print-help">
        {t("spPages")} → {t("spSavePdf")}
      </p>
      <article className="read-page">
        <div aria-hidden style={{ height: from * estimate }} />
        <div ref={list}>
          {order.slice(from, to).map((scene, i) => (
            <div className="read-slot" key={from + i}>
              <LoadedChapter
                {...source}
                scene={scene}
                position={path ? path[from + i].position : start + from + i}
                visit={path ? from + i : undefined}
                numbered={production ? !!scene.productionNumber : scoped}
              />
            </div>
          ))}
        </div>
        <div aria-hidden style={{ height: (order.length - to) * estimate }} />
      </article>
    </div>
  )
}
