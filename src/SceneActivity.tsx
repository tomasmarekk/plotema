import { lazy, Suspense, useEffect, useRef, useState } from "react"
import { Avatar, Button, Checkbox, Disclosure, Label, Tooltip } from "@heroui/react"
import { GitMerge, GitPullRequestArrow, Users, WifiOff } from "lucide-react"
import { call } from "./api"
import { useT } from "./i18n"
import { uid, type Project } from "./model"
import "./scene-activity.css"

const ActivityPanel = lazy(() => import("./ActivityPanel"))

type Person = { username: string; displayName: string; sceneId: string }
type Snapshot = { revision: number; people: Person[] }
export type ActivityProps = {
  project: Project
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
}: {
  project: Pick<Project, "id">
  sceneId: string
  named: boolean
  visible: boolean
}) {
  const [tab] = useState(uid)
  const sequence = useRef(0)
  const [sharing, share] = useState(false)
  const [state, setState] = useState<Snapshot>()
  const [offline, disconnect] = useState(false)
  const [nonce, check] = useState(0)
  const selected = sharing ? sceneId : ""
  useEffect(() => {
    if (!named) return
    let live = true,
      request = 0,
      timer = 0
    const clear = () => {
      window.clearTimeout(timer)
      request++
    }
    const run = async () => {
      clear()
      if (document.hidden || !live) return
      const serial = request
      const update = selected ? { tab, sequence: ++sequence.current, scene: selected } : undefined
      try {
        const next = await call<Snapshot>("sceneActivity", { id, update })
        if (!live || serial !== request) return
        disconnect(false)
        setState((prev) =>
          prev &&
          prev.revision === next.revision &&
          JSON.stringify(prev.people) === JSON.stringify(next.people)
            ? prev
            : next,
        )
      } catch {
        if (live && serial === request) disconnect(true)
      } finally {
        if (live && serial === request) timer = window.setTimeout(run, visible ? 4000 : 8000)
      }
    }
    const visibility = () => {
      if (document.hidden) clear()
      else void run()
    }
    // Coalesce scene navigation when stepping through the outline.
    timer = window.setTimeout(run, selected && !visible ? 240 : 0)
    document.addEventListener("visibilitychange", visibility)
    window.addEventListener("online", run)
    return () => {
      live = false
      clear()
      document.removeEventListener("visibilitychange", visibility)
      window.removeEventListener("online", run)
    }
  }, [id, tab, selected, named, visible, nonce])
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
  return {
    sharing,
    share,
    offline,
    ready: !!state,
    check: () => check((n) => n + 1),
    people: offline ? nobody : (state?.people ?? nobody),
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
    </>
  )
}

// A paged editor owns just the open scene. Closing its inspector ends this
// opt-in session, even if the editor keeps an unsaved draft on screen.
export function ScenePeers({ id, sceneId }: { id: string; sceneId: string }) {
  const t = useT()
  const [expanded, expand] = useState(false)
  const session = useSceneActivity({ project: { id }, sceneId, named: true, visible: expanded })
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
          {session.sharing && <small>{t(session.offline ? "saLost" : "saSharing")}</small>}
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
              {nearby.map((peer) => (
                <li key={peer.username}>
                  <Avatar size="sm" aria-hidden>
                    <Avatar.Fallback>{Array.from(peer.displayName.trim())[0]}</Avatar.Fallback>
                  </Avatar>
                  <span>
                    <bdi>{peer.displayName}</bdi>
                    <small dir="ltr">@{peer.username}</small>
                  </span>
                </li>
              ))}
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
