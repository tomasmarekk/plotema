import { useEffect, useMemo, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call } from "./api"
import { failure, useT } from "./i18n"
import type { Project, Scene } from "./model"
import type { TestRoute } from "./storyTests"
import { readWorld, type WorldPage } from "./scriptAtlasModel"
import { savedContinuity } from "./scriptContinuityModel"
import { Popup } from "./ui"
import KnowledgeLedger from "./KnowledgeLedger"
import WorldAtLine from "./WorldAtLine"

// Playable proof can include unsaved editorial changes. The path itself
// always comes from the same saved graph that produced the evidence.
export default function ScriptReading({
  id, revision, title, scene, route, draft, blockId, world, close, denied,
}: {
  id: string
  revision: number
  title: string
  scene: Scene
  route: TestRoute
  draft?: Project
  blockId?: string
  world: boolean
  close: () => void
  denied: () => void
}) {
  const t = useT()
  const [snapshot, receive] = useState<Project>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  useEffect(() => {
    if (draft) return
    const task = new AbortController()
    const { signal } = task
    void readWorld(id, title, revision, "continuity", (offset) => {
      signal.throwIfAborted()
      return call<WorldPage>("scriptWorld", { id, revision, offset, continuity: true }, signal)
    }, () => {}).then(
      ({ project }) => { if (!signal.aborted) receive(savedContinuity(project)) },
      (reason) => {
        if (signal.aborted) return
        if (reason?.code === "forbidden") denied()
        else fail(reason)
      },
    )
    return () => task.abort()
  }, [id, revision, title, draft, attempt])
  const project = useMemo(() => {
    const source = draft ?? snapshot
    return source && { ...source, scenes: source.scenes.map((s) => s.id === scene.id ? scene : s) }
  }, [draft, snapshot, scene])
  const Ledger = world ? WorldAtLine : KnowledgeLedger
  if (project) return <Ledger project={project} scene={scene} initialBlock={blockId} route={route} close={close} />
  return (
    <Popup close={close} title={t(world ? "wctInspect" : "knInspect")}>
      {error ? (
        <p role="alert">
          {failure(t, error)} <Button size="sm" onPress={() => { fail(undefined); retry(attempt + 1) }}>{t("retry")}</Button>
        </p>
      ) : <Spinner size="sm" aria-label={t("loading")} />}
    </Popup>
  )
}
