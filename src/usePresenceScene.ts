import { useEffect, useState } from "react"
import { call } from "./api"
import type { Project, Scene } from "./model"

export function usePresenceScene(project: Project, position: number) {
  const { id, revision, paged } = project
  const scene = project.scenes[position]
  const sceneId = scene?.id
  const [attempt, retry] = useState(0)
  const [loaded, show] = useState<{
    id: string
    revision: number
    sceneId: string
    scene?: Scene
    error?: unknown
  }>()
  useEffect(() => {
    if (!paged || !sceneId) return
    const task = new AbortController()
    const ref = { id, revision, sceneId, position }
    // Avoid loading a trail of large scenes during arrow-key navigation.
    const timer = setTimeout(() => {
      void call<{ scene: Scene; revision: number }>("scriptScene", ref, task.signal)
        .then((result) => {
          if (task.signal.aborted) return
          if (result.revision !== revision || result.scene.id !== sceneId) throw { code: "conflict" }
          show({ ...ref, scene: result.scene })
        })
        .catch((error) => {
          if (!task.signal.aborted) show({ ...ref, error })
        })
    }, 90)
    return () => {
      clearTimeout(timer)
      task.abort()
    }
  }, [paged, id, revision, sceneId, position, attempt])
  const active =
    loaded?.id === id && loaded.revision === revision && loaded.sceneId === sceneId ? loaded : undefined
  return {
    scene: paged ? active?.scene : scene,
    error: paged ? active?.error : undefined,
    reload: () => {
      show(undefined)
      retry((n) => n + 1)
    },
  }
}
