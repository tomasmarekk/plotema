import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react"
import { Button, Spinner, Tooltip } from "@heroui/react"
import { ArrowRight, GitPullRequestArrow, RefreshCw, Radio, WifiOff, X } from "lucide-react"
import { call } from "./api"
import type { SceneContent } from "./draftJournal"
import { byline, type Revision } from "./historyModel"
import { useT } from "./i18n"
import { incomingChanges, type Difference } from "./sceneDraft"
import { Icon } from "./ui"

export type SavedChange = Omit<SceneContent, "scene" | "speakers"> &
  Partial<Pick<SceneContent, "scene" | "speakers">> & {
    revision: number
    position: number
    review: boolean
    author: Revision["author"]
  }

type Location = { id: string; revision: number; position: number; sceneId: string }
export function checkSavedScene(where: Location) {
  return call<SavedChange | { revision: number }>("scriptSceneChanges", where)
}
type Watch = Location & {
  enabled: boolean
  paused: boolean
  stop: (error: unknown) => void
  receive: (change: SavedChange) => void
}

// Subscribe only on request. Do not send the draft or publish a visit, and
// discard replies that outlive a save, a pause or a change of scene.
export function useSceneFollow({ id, revision, position, sceneId, enabled, paused, stop, receive }: Watch) {
  const [offline, disconnect] = useState(false)
  const [attempt, retry] = useState(0)
  const nextCheck = useRef(0)
  const halt = useEffectEvent((error: unknown) => {
    if (enabled && !paused) stop(error)
  })
  const accept = useEffectEvent((base: number, reply: SavedChange) => {
    if (enabled && !paused && revision === base && reply.revision > base) receive(reply)
  })
  useEffect(() => {
    if (!enabled || paused) {
      nextCheck.current = 0
      return
    }
    let live = true,
      timer = 0,
      pending = false,
      sequence = 0
    async function read() {
      if (!live || document.hidden || pending) return
      clearTimeout(timer)
      pending = true
      const request = ++sequence
      let delay = 1600
      try {
        const result = await checkSavedScene({ id, revision, position, sceneId })
        if (!live || request !== sequence || document.hidden) return
        disconnect(false)
        if ("review" in result) accept(revision, result)
      } catch (error) {
        if (!live || request !== sequence) return
        const code = (error as { code?: string })?.code
        if (code && ["forbidden", "not_found", "conflict", "invalid", "corrupt"].includes(code)) {
          disconnect(false)
          halt(error)
          return
        }
        disconnect(true)
        delay = 5000
      } finally {
        if (live && request === sequence) {
          pending = false
          // Advancing the base revision also restarts this effect. Keep the
          // interval even when other writers save faster than we can read.
          nextCheck.current = performance.now() + delay
          timer = window.setTimeout(read, delay)
        }
      }
    }
    const resume = () => {
      if (document.hidden) {
        ++sequence
        pending = false
        clearTimeout(timer)
      } else void read()
    }
    document.addEventListener("visibilitychange", resume)
    window.addEventListener("online", resume)
    timer = window.setTimeout(read, Math.max(120, nextCheck.current - performance.now()))
    return () => {
      live = false
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", resume)
      window.removeEventListener("online", resume)
    }
  }, [id, revision, position, sceneId, enabled, paused, attempt])
  return {
    offline,
    check() {
      nextCheck.current = 0
      retry((n) => n + 1)
    },
  }
}

export function FollowToggle({ enabled, toggle }: { enabled: boolean; toggle: () => void }) {
  const t = useT()
  return (
    <Tooltip delay={350}>
      <Button
        variant="ghost"
        size="sm"
        className="sw-follow"
        aria-label={t("swFollow")}
        aria-pressed={enabled}
        onPress={toggle}
      >
        <Radio size={16} />
        <span>{t(enabled ? "swFollowing" : "swFollow")}</span>
      </Button>
      <Tooltip.Content>{t("swFollowHint")}</Tooltip.Content>
    </Tooltip>
  )
}

export type Notice = {
  previous: SceneContent
  current: SceneContent
  author: Revision["author"]
  held: boolean
}

export function FollowStatus({
  notice,
  offline,
  reviewing,
  open,
  dismiss,
  retry,
}: {
  notice?: Notice
  offline: boolean
  reviewing: boolean
  open: () => void
  dismiss: () => void
  retry: () => void
}) {
  const t = useT()
  if (offline)
    return (
      <div className="sw-follow-status" role="status">
        <WifiOff size={15} />
        <span>{t("swOffline")}</span>
        <Icon label={t("retry")} run={retry}>
          <RefreshCw />
        </Icon>
      </div>
    )
  if (!notice) return null
  const label = "#" + notice.current.revision + " · " + byline(notice.author, t)
  return (
    <div className="sw-follow-status" data-held={notice.held}>
      <GitPullRequestArrow size={16} />
      <span role="status">
        <strong>{t(notice.held ? "saIncoming" : "swReceived")}</strong>
        <bdi title={label} className="ellipsis">
          {label}
        </bdi>
      </span>
      <Button size="sm" variant={notice.held ? "primary" : "secondary"} isDisabled={reviewing} onPress={open}>
        {reviewing && <Spinner size="sm" />}
        {t(notice.held ? "mergeOpen" : "changes")}
      </Button>
      {!notice.held && (
        <Icon label={t("close")} run={dismiss}>
          <X size={14} />
        </Icon>
      )}
    </div>
  )
}

export function SavedDifferences({
  previous,
  current,
  conflicts,
}: Pick<Notice, "previous" | "current"> & { conflicts?: Difference[] }) {
  const t = useT()
  const [count, show] = useState(30)
  const changes = useMemo(
    () =>
      incomingChanges(previous.scene, current.scene, (line, before) =>
        [t(line.kind), (before ? previous : current).speakers[line.speaker] || line.speaker, line.text]
          .filter(Boolean)
          .join(" · "),
      ),
    [previous, current, t],
  )
  // Conflicts already have a three-way comparison and a choice of wording.
  const separate = new Set(conflicts?.map((c) =>
    c.key === "line" ? "line/" + c.before.id : c.key === "choiceLabel" ? "choices/" + c.id : c.key))
  const rows = separate.size
    ? changes.filter((c) => !separate.has(c.id ? c.key + "/" + c.id : c.key))
    : changes
  if (changes.length && !rows.length) return null
  return (
    <div className="sw-saved-diff">
      <strong>
        #{previous.revision} <ArrowRight size={14} /> #{current.revision}
      </strong>
      {!rows.length && <p>{t("swContext")}</p>}
      {rows.slice(0, count).map((change, i) => (
        <div key={i}>
          <small>
            {t(change.key)} {change.from}
            {change.from && change.to && change.from !== change.to ? " → " : ""}
            {change.from !== change.to && change.to}
          </small>
          {change.before !== undefined && (
            <p>
              <span>{t("spBefore")}</span>
              {change.before || "—"}
            </p>
          )}
          {change.after !== undefined && (
            <p>
              <span>{t("spAfter")}</span>
              {change.after || "—"}
            </p>
          )}
        </div>
      ))}
      {rows.length > count && (
        <Button variant="secondary" size="sm" onPress={() => show(count + 30)}>
          {t("changes")} · {count} / {rows.length} <ArrowRight size={14} />
        </Button>
      )}
    </div>
  )
}
