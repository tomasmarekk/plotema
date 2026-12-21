import { useCallback, useEffect, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { call, commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Choice, type Project } from "./model"
import type { ApplyInsert, InsertPreview } from "./sceneInsert"
import type { ReplyFork } from "./leadInModel"
import InsertScene from "./InsertScene"
import { Popup } from "./ui"

type Props = {
  id: string
  revision: number
  sceneId: string
  choice: Choice
  close: () => void
  variant: boolean
  fork?: ReplyFork
  inserted: (base: number, revision: number, sceneId: string, variant: boolean) => void
}
type Route = InsertPreview & { project: Project; fork?: ReplyFork }
type Receipt = { id: string; revision: number; sceneId: string }

export default function ScriptRouteInsert({ id, revision, sceneId, choice, variant, fork, close, inserted }: Props) {
  const t = useT()
  const [route, show] = useState<Route>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const pending = useRef<{ key: string; requestId: string }>(null)
  useEffect(() => {
    const task = new AbortController()
    fail(undefined)
    async function read() {
      const result = await call<Route>("scriptRoutePreview",
        { id, revision, choiceId: choice.id, targetId: fork?.target ?? choice.target, fork: fork?.pair, variant: variant || undefined }, task.signal)
      task.signal.throwIfAborted()
      const { project } = result
      const source = project.scenes.find((s) => s.id === sceneId)
      if (!!result.variant !== variant || !project.paged || project.id !== id || project.revision !== revision ||
          !source?.choices.some((c) => c.id === choice.id && c.target === choice.target))
        throw { code: "conflict" }
      if (fork) {
        // Lead-ins only need decisions on the compared paths. The original
        // reference list must also include rules referring to side exits.
        const scenes = new Map(project.scenes.map((s) => [s.id, s]))
        const stages = fork.stages.map((step) => {
          const scene = scenes.get(step.scene.id)
          if (!scene?.choices.some((c) => c.id === step.choice.id)) throw { code: "conflict" }
          return { ...step, scene }
        })
        result.fork = { ...fork, stages }
      }
      show(result)
    }
    void read().catch((e) => {
      if (!task.signal.aborted) fail(e)
    })
    return () => task.abort()
  }, [id, revision, sceneId, choice.id, choice.target, variant, fork, attempt])
  const ready = useCallback(async () => {
    if (!route) throw { code: "conflict" }
    return route.project
  }, [route])
  async function apply(base: number, data: Parameters<ApplyInsert>[1]) {
    const key = JSON.stringify([base, data])
    if (pending.current?.key !== key) pending.current = { key, requestId: uid() }
    const result = await commitScriptRevision<Receipt>("applyScriptRoute",
      { id, revision: base, ...data, requestId: pending.current.requestId })
    if (result.id !== id || result.revision !== base + 1 || !result.sceneId) throw { code: "conflict" }
    inserted(base, result.revision, result.sceneId, variant)
  }

  const scene = route?.project.scenes.find((s) => s.id === sceneId)
  if (!route || !scene) return (
    <Popup title={t(fork ? "bfTitle" : variant ? "rvTitle" : "ipTitle")} close={close}>
      {error ? (
        <>
          <p role="alert">{(error as Failure)?.code === "conflict" ? t("pgChanged") : failure(t, error)}</p>
          <Button size="sm" onPress={() => retry(attempt + 1)}>{t("retry")}</Button>
        </>
      ) : <Spinner aria-label={t("loading")} />}
    </Popup>
  )
  return (
    <InsertScene project={route.project} initial={route} scene={scene} choice={choice} variant={variant} fork={route.fork}
      flush={ready} close={close} apply={apply} open={close} />
  )
}
