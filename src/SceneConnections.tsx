import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import {
  ArrowDownLeft,
  ArrowUpRight,
  ChevronLeft,
  ChevronRight,
  PencilLine,
  RotateCcw,
  X,
} from "lucide-react"
import type { Failure } from "./api"
import { failure, useT } from "./i18n"
import { requestMapPage, type MapPage, type RouteFocus } from "./mapPage"
import { sceneLabel, type Scene } from "./model"
import type { MapRow } from "./ScriptMapScope"
import { Icon, PageJump, Popup } from "./ui"
import "./scene-connections.css"

type Props = {
  id: string
  revision: number
  scene: Scene
  route: RouteFocus
  jump: (route: RouteFocus) => void
  modal: boolean
  close: () => void
  denied?: () => void
  alongside: (row: MapRow) => void
  showChoice: (choiceId: string) => void
}

// The page comes from the saved graph. Outgoing prompts follow local typing,
// including unpublished edits, without repeatedly reading the directory.
export default function SceneConnections({
  id,
  revision,
  scene,
  route,
  jump,
  modal,
  close,
  denied,
  alongside,
  showChoice,
}: Props) {
  const t = useT()
  const { offset, choiceId, page: initial } = route
  const sceneId = scene.id
  const [page, set] = useState<MapPage | undefined>(initial)
  const [issue, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const list = useRef<HTMLDivElement>(null)
  const pending = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => pending.current?.abort(), [])
  function navigate(next: number) {
    if (next === offset && !choiceId) return
    // Paging replaces its trigger. Restore a keyboard target unless the
    // writer has already gone back to typing while the response was in flight.
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    const cancel = () => controller.abort()
    const options = { capture: true, signal: controller.signal }
    window.addEventListener("keydown", cancel, options)
    window.addEventListener("pointerdown", cancel, options)
    jump({ offset: next })
  }
  const reject = useEffectEvent((error: unknown) => {
    if ((error as Failure)?.code === "forbidden") denied?.()
    fail(error)
  })
  useEffect(() => {
    // Only the retained page from the same project visit can be reused.
    // The full scene is independently fetched and revision-checked on entry.
    if (initial?.sceneId === sceneId && initial.revision === revision) {
      set(initial)
      fail(undefined)
      return
    }
    const controller = new AbortController()
    set(undefined)
    fail(undefined)
    void requestMapPage({ id, sceneId, revision, offset, choiceId }, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) set(result)
      })
      .catch((error) => {
        if (!controller.signal.aborted) reject(error)
      })
    return () => controller.abort()
  }, [id, sceneId, revision, offset, choiceId, attempt, initial])
  useLayoutEffect(() => {
    const panel = list.current
    if (!panel) return
    const current = panel.querySelector<HTMLElement>('[aria-current="true"]')
    // Keep the focus ring inside the scrollable area on a restored route too.
    panel.scrollTop = current ? current.offsetTop - parseFloat(getComputedStyle(panel).paddingTop) : 0
    if (pending.current && !pending.current.signal.aborted) {
      pending.current.abort()
      panel.querySelector<HTMLButtonElement>(".sw-route-open")?.focus({ preventScroll: true })
    }
  }, [page])
  const labels = useMemo(() => {
    const wanted = new Set(
      page?.edges.filter((edge) => edge.source === sceneId).map((edge) => edge.choice.id),
    )
    const result = new Map<string, string>()
    if (wanted.size) {
      for (const choice of scene.choices) {
        if (wanted.has(choice.id)) result.set(choice.id, choice.label)
        if (result.size === wanted.size) break
      }
    }
    return result
  }, [page, sceneId, scene.choices])
  const rows = new Map(page?.rows.map((row) => [row.id, row]))
  const count = page && Math.min(page.offset + page.pageSize, page.total)
  const content = (
    <section className="sw-routes" aria-label={t("gmDirect")}>
      {!modal && (
        <header className="row">
          <strong>{t("gmDirect")}</strong>
          <div className="spacer" />
          <Icon label={t("close") + " · " + t("gmDirect")} run={close}>
            <X />
          </Icon>
        </header>
      )}
      {issue ? (
        <div className="sw-routes-message">
          <p role="alert">{(issue as Failure).code === "conflict" ? t("pgChanged") : failure(t, issue)}</p>
          <Button size="sm" variant="secondary" onPress={() => retry(attempt + 1)}>
            {t("retry")}
          </Button>
        </div>
      ) : !page || page.sceneId !== sceneId || page.revision !== revision ? (
        <Spinner size="sm" aria-label={t("loading")} />
      ) : !page.total ? (
        <p className="sw-routes-message">{t("mapConnections")} · 0</p>
      ) : (
        <>
          <div className="row sw-routes-count">
            <span role="status">
              {page.offset + 1}–{count} / {page.total}
            </span>
            <div className="spacer" />
            {page.total > page.pageSize && (
              <>
                <Icon
                  label={t("pgLocPrev")}
                  disabled={!page.offset}
                  run={() => navigate(page.offset - page.pageSize)}
                >
                  <ChevronLeft />
                </Icon>
                <Icon
                  label={t("pgLocNext")}
                  disabled={count === page.total}
                  run={() => navigate(page.offset + page.pageSize)}
                >
                  <ChevronRight />
                </Icon>
              </>
            )}
          </div>
          <div className="sw-route-list" ref={list}>
            {page.edges.map(({ source, choice }) => {
              const outgoing = source === sceneId
              const peer = rows.get(outgoing ? choice.target : source)!
              const loop = peer.id === sceneId
              const Mark = loop ? RotateCcw : outgoing ? ArrowUpRight : ArrowDownLeft
              const number = sceneLabel({ productionNumber: peer.number ?? undefined }, peer.position)
              const label = (labels.get(choice.id) ?? choice.label) || t("continue")
              const action = t(loop ? "editChoice" : "refAlongside")
              return (
                <div key={choice.id} className="sw-route-item">
                  <Button
                    className="sw-route-open"
                    size="sm"
                    variant="ghost"
                    aria-current={choice.id === choiceId ? "true" : undefined}
                    onPress={() => (loop ? showChoice(choice.id) : alongside(peer))}
                  >
                    <span className="sr-only">{action} · </span>
                    <span className="sw-route-direction">
                      <Mark size={14} />
                      {t(outgoing ? "outgoing" : "incoming")} · {number}{" "}
                    </span>
                    <strong className="ellipsis" dir="auto" title={loop ? scene.title : peer.title}>
                      {loop ? scene.title : peer.title}{" "}
                    </strong>
                    <span className="sw-route-prompt" dir="auto" title={label}>
                      {label}
                    </span>
                  </Button>
                  {outgoing && !loop && (
                    <Icon label={t("editChoice") + " · " + label} run={() => showChoice(choice.id)}>
                      <PencilLine />
                    </Icon>
                  )}
                </div>
              )
            })}
          </div>
          <PageJump key={page.offset} data={page} jump={navigate} />
        </>
      )}
    </section>
  )
  return modal ? (
    <Popup title={t("gmDirect")} close={close}>
      {content}
    </Popup>
  ) : (
    content
  )
}
