import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Avatar, Button, Checkbox, Disclosure, Label, Tooltip } from "@heroui/react"
import { GitMerge, GitPullRequestArrow, Users, WifiOff } from "lucide-react"
import { call } from "./api"
import { useT } from "./i18n"
import { uid, type Project } from "./model"
import { readCursor, usePeerCursors, useSavedLines, type Person, type CursorSource } from "./SharedCursors"
import "./scene-activity.css"

const ActivityPanel = lazy(() => import("./ActivityPanel"))

type Snapshot = { revision: number; people: Person[] }
export type ActivityProps = {
  project: Project
  source: CursorSource
  sceneId: string
  named: boolean
  saved: boolean
  known: number
  received: ReadonlyMap<string, number>
  markSeen: () => void
  visible: boolean
  open: () => void
  close: () => void
  go: (sceneId: string, targetId?: string, choice?: boolean) => void
  load: (revision: number) => Promise<number>
  merge?: () => void
  refresh: () => Promise<void>
}

const nobody: Person[] = []

// Read without publishing unless this editor has opted in for this project.
// A visit is private to this tab and never stored in project or browser data.
function useSceneActivity({
  project: { id },
  sceneId,
  named,
  visible,
  source,
}: {
  project: Pick<Project, "id">
  sceneId: string
  named: boolean
  visible: boolean
  source: CursorSource
}) {
  const [tab] = useState(uid)
  const sequence = useRef(0)
  const [sharing, setSharing] = useState(false)
  const [pointing, point] = useState(false)
  const [state, setState] = useState<Snapshot>()
  const [offline, disconnect] = useState(false)
  const [nonce, check] = useState(0)
  const selected = sharing && named ? sceneId : ""
  const saved = useSavedLines(source, !!selected)
  const base = useRef(saved)
  const moved = useRef<(() => void) | undefined>(undefined)
  useLayoutEffect(() => {
    base.current = saved
    moved.current?.()
  }, [saved])
  useEffect(() => {
    if (!named) return
    let live = true,
      request = 0,
      timer = 0,
      stale = 0,
      inFlight = false,
      lastSend = -Infinity,
      lastMovement = -Infinity,
      positions = "",
      sent = ""
    const clear = () => {
      window.clearTimeout(timer)
      window.clearTimeout(stale)
      inFlight = false
      request++
    }
    const position = () => (selected && pointing ? readCursor(base.current) : undefined)
    // Sample the latest selection, never queue keystrokes or send a request
    // per event. Native and document selection events can arrive together.
    const changed = () => {
      if (!live || inFlight || document.hidden || JSON.stringify(position()) === sent) return
      window.clearTimeout(timer)
      timer = window.setTimeout(run, Math.max(0, lastSend + 180 - performance.now()))
    }
    const run = async () => {
      if (inFlight || document.hidden || !live) return
      window.clearTimeout(timer)
      const serial = ++request
      const cursor = position()
      const update = selected ? { tab, sequence: ++sequence.current, scene: selected, cursor } : undefined
      sent = JSON.stringify(cursor)
      lastSend = performance.now()
      inFlight = true
      let delay = visible ? 4000 : 8000
      try {
        const next = await call<Snapshot>("sceneActivity", { id, update })
        if (!live || serial !== request) return
        disconnect(false)
        const nearby = selected ? next.people.filter((p) => p.sceneId === selected) : nobody
        if (selected) delay = nearby.length ? 1200 : 3000
        window.clearTimeout(stale)
        if (nearby.some((p) => p.cursor)) {
          // Match active motion at the sender's cadence. A parked caret
          // should not keep every peer at the interactive request rate.
          const current = JSON.stringify(nearby)
          const now = performance.now()
          if (current !== positions) lastMovement = now
          positions = current
          delay = now - lastMovement < 2000 ? 180 : 750
          // A stalled transport must not leave a pointer on screen indefinitely.
          stale = window.setTimeout(() => disconnect(true), 6000)
        } else positions = ""
        setState((prev) =>
          prev && prev.revision === next.revision && JSON.stringify(prev.people) === JSON.stringify(next.people)
            ? prev
            : next,
        )
      } catch {
        if (live && serial === request) disconnect(true)
      } finally {
        if (live && serial === request) {
          inFlight = false
          if (sent !== JSON.stringify(position())) changed()
          else timer = window.setTimeout(run, delay)
        }
      }
    }
    const visibility = () => {
      if (document.hidden) {
        clear()
        setState(undefined)
      } else void run()
    }
    const events = ["selectionchange", "select", "input", "focusin", "focusout"]
    if (selected && pointing) {
      moved.current = changed
      for (const event of events) document.addEventListener(event, changed, true)
    }
    // Coalesce scene navigation when stepping through the outline.
    timer = window.setTimeout(run, selected && !visible ? 240 : 0)
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("online", run)
    return () => {
      live = false
      clear()
      moved.current = undefined
      for (const event of events) document.removeEventListener(event, changed, true)
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("online", run)
    }
  }, [id, tab, selected, named, visible, nonce, pointing])
  useEffect(() => {
    if (!sharing || !named) return
    const leave = () => {
      void call("sceneActivity", { id, update: { tab, sequence: ++sequence.current, scene: null } }).catch(
        () => {},
      )
    }
    const hide = () => {
      if (document.hidden) leave()
    }
    window.addEventListener("pagehide", leave)
    document.addEventListener("visibilitychange", hide)
    return () => {
      window.removeEventListener("pagehide", leave)
      document.removeEventListener("visibilitychange", hide)
      leave()
    }
  }, [id, named, sharing, tab])
  const people = offline ? nobody : (state?.people ?? nobody)
  usePeerCursors(saved, people, sceneId)
  function locate(person: Person) {
    const c = person.cursor
    if (!saved || person.sceneId !== sceneId || !c || c.revision !== saved.revision) return
    const line = saved.lines.get(c.line)
    if (!line) return
    const index =
      source.current[line.index]?.id === c.line ? line.index : source.current.findIndex((b) => b.id === c.line)
    if (index >= 0) return { id: c.line, number: index + 1 }
  }
  return {
    sharing,
    share: (value: boolean) => {
      if (!value) point(false)
      setSharing(value)
    },
    pointing,
    point,
    locate,
    offline,
    ready: !!state,
    check: () => check((n) => n + 1),
    people,
    revision: state?.revision ?? 0,
  }
}

export type SceneActivityState = ReturnType<typeof useSceneActivity>

export function ShareScene({ session, updating }: { session: SceneActivityState; updating: boolean }) {
  const t = useT()
  const { sharing, share } = session
  return (
    <>
      <Checkbox slot={null} isSelected={sharing} onChange={share} isDisabled={updating}>
        <Checkbox.Content>
          <Checkbox.Control>
            <Checkbox.Indicator />
          </Checkbox.Control>
          <Label>{t("saShare")}</Label>
        </Checkbox.Content>
      </Checkbox>
      <p>{t("saPrivacy")}</p>
      {sharing && (
        <div className="sa-cursor-opt">
          <Checkbox slot={null} isSelected={session.pointing} onChange={session.point} isDisabled={updating}>
            <Checkbox.Content>
              <Checkbox.Control>
                <Checkbox.Indicator />
              </Checkbox.Control>
              <Label>{t("saCursor")}</Label>
            </Checkbox.Content>
          </Checkbox>
          <p>{t("saCursorPrivacy")}</p>
        </div>
      )}
    </>
  )
}

// A paged editor owns just the open scene. Closing its inspector ends this
// opt-in session, even if the editor keeps an unsaved draft on screen.
export function ScenePeers({
  id,
  sceneId,
  source,
  go,
}: {
  id: string
  sceneId: string
  source: CursorSource
  go: (line: string) => void
}) {
  const t = useT()
  const [expanded, expand] = useState(false)
  const session = useSceneActivity({ project: { id }, sceneId, named: true, visible: expanded, source })
  const nearby = session.people.filter((p) => p.sceneId === sceneId)
  return (
    <Disclosure className="sa-nearby" isExpanded={expanded} onExpandedChange={expand}>
      <Disclosure.Heading>
        <Disclosure.Trigger aria-label={t("saHere")}>
          {session.offline ? <WifiOff size={14} /> : <Users size={14} />}
          <span className="ellipsis">
            {t("saHere")}
            {session.ready && !session.offline && " · " + nearby.length}
          </span>
          {session.sharing && (
            <small>{t(session.offline ? "saLost" : session.pointing ? "saCursorOn" : "saSharing")}</small>
          )}
          <Disclosure.Indicator />
        </Disclosure.Trigger>
      </Disclosure.Heading>
      <Disclosure.Content>
        <Disclosure.Body className="sa-people">
          <ShareScene session={session} updating={false} />
          <p>{t("saInspector")}</p>
          {session.offline ? (
            <div role="status">{t("saLost")}</div>
          ) : !session.ready ? (
            <div role="status">{t("loading")}</div>
          ) : !nearby.length ? (
            <div role="status">{t("saNobodyHere")}</div>
          ) : (
            <ul aria-label={t("saPeople")}>
              {nearby.map((peer) => {
                const line = session.locate(peer)
                return (
                  <li key={peer.username}>
                    <Avatar size="sm" aria-hidden>
                      <Avatar.Fallback>{Array.from(peer.displayName.trim())[0]}</Avatar.Fallback>
                    </Avatar>
                    <span>
                      <bdi>{peer.displayName}</bdi>
                      <small dir="ltr">@{peer.username}</small>
                    </span>
                    {line && (
                      <Button
                        size="sm"
                        variant="ghost"
                        className="sa-jump"
                        aria-label={peer.displayName + " · " + t("line") + " " + line.number}
                        onPress={() => go(line.id)}
                      >
                        {t("line")} {line.number}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </Disclosure.Body>
      </Disclosure.Content>
    </Disclosure>
  )
}

export function SceneActivity(props: ActivityProps) {
  const t = useT()
  const session = useSceneActivity(props)
  const { known, project, sceneId, visible, named, open } = props
  const latest = Math.max(known, session.revision, project.revision)
  const newer = latest > project.revision
  const same = session.people.filter((p) => p.sceneId === sceneId)
  const count = props.received.size
  if (!named && !newer && !visible && !count) return null
  const Icon = newer ? GitPullRequestArrow : session.offline ? WifiOff : count ? GitMerge : Users
  const label = newer
    ? t("saIncoming") + " · #" + latest
    : session.offline
      ? t("saLost")
      : count
        ? t("saIntegrated") + " · " + count
        : same.length
          ? t("saHere") + " · " + same.map((p) => p.displayName).join(", ")
          : t("saTitle")
  return (
    <>
      <Tooltip delay={350}>
        <Button
          className="sa-trigger"
          size="sm"
          variant="ghost"
          aria-label={t("saTitle")}
          aria-haspopup="dialog"
          data-state={
            newer
              ? "new"
              : session.offline
                ? "offline"
                : count
                  ? "integrated"
                  : same.length
                    ? "here"
                    : session.sharing
                      ? "sharing"
                      : "quiet"
          }
          onPress={open}
        >
          <Icon size={15} />
          {newer ? (
            <span>#{latest}</span>
          ) : count && !session.offline ? (
            <span>{count}</span>
          ) : session.people.length ? (
            <span>{session.people.length}</span>
          ) : null}
          <span className="sr-only" role="status">
            {label}
          </span>
        </Button>
        <Tooltip.Content>{label}</Tooltip.Content>
      </Tooltip>
      {visible && (
        <Suspense fallback={null}>
          <ActivityPanel {...props} session={session} latest={latest} />
        </Suspense>
      )}
    </>
  )
}
