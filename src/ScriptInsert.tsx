import { useEffect, useRef, useState } from "react"
import { Button, Spinner } from "@heroui/react"
import { commitScriptRevision, type Failure } from "./api"
import { failure, useT } from "./i18n"
import { uid, type Project, type Scene } from "./model"
import type { PasteInsert } from "./pasteModel"
import type { UnsentEdits } from "./sceneDraft"
import { PasteScript } from "./PasteScript"
import { Popup } from "./ui"
import { readInsertCast } from "./scriptCastData"

export type Inserted = {
  id: string
  revision: number
  sceneId: string
  blockId: string | null
}

type Props = {
  id: string
  title: string
  revision: number
  scene: Scene
  blockId: string
  unsentEdits?: UnsentEdits
  close: () => void
  done: (sceneId: string, blockId: string, count: number) => void
}

export default function ScriptInsert({ id, title, revision, scene, blockId, unsentEdits, close, done }: Props) {
  const t = useT()
  const [book, present] = useState<Project>()
  const [error, fail] = useState<unknown>()
  const [attempt, retry] = useState(0)
  const guard = useRef<((finish: () => void) => boolean) | null>(null)
  const pending = useRef<{ key: string; requestId: string }>(null)
  useEffect(() => {
    function protect(e: Event) {
      if (guard.current?.(close)) e.preventDefault()
    }
    window.addEventListener("plotema:before-close", protect)
    return () => window.removeEventListener("plotema:before-close", protect)
  }, [close])
  useEffect(() => {
    const task = new AbortController()
    fail(undefined)
    async function load() {
      const cast = await readInsertCast({ id, revision }, task.signal)
      task.signal.throwIfAborted()
      present({ id, title, revision, updatedAt: 0, paged: true, scenes: [scene], ...cast })
    }
    void load().catch((e) => {
      if (!task.signal.aborted) fail(e)
    })
    return () => task.abort()
  }, [id, title, revision, scene, attempt])

  async function apply(base: number, plan: PasteInsert) {
    const key = JSON.stringify([base, plan])
    if (pending.current?.key !== key) pending.current = { key, requestId: uid() }
    const result = await commitScriptRevision<Inserted>("applyScriptInsert", {
      id, revision: base, ...plan, requestId: pending.current.requestId,
    })
    if (result.id !== id || result.revision !== base + 1 || !result.sceneId ||
        (plan.mode === "blocks" && (result.sceneId !== scene.id || !result.blockId))) throw { code: "conflict" }
    return { sceneId: result.sceneId, blockId: result.blockId ?? "" }
  }
  if (!book) return (
    <Popup title={t("pasteScript")} close={close}>
      {error ? (
        <>
          <p role="alert">{(error as Failure)?.code === "conflict" ? t("pgChanged") : failure(t, error)}</p>
          <Button size="sm" onPress={() => retry(attempt + 1)}>{t("retry")}</Button>
        </>
      ) : <Spinner aria-label={t("loading")} />}
    </Popup>
  )
  return (
    <PasteScript project={book} sceneId={scene.id} blockId={blockId} close={close}
      guard={guard} unsentEdits={unsentEdits} apply={apply}
      done={done} />
  )
}
