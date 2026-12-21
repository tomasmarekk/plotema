import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import { changedDialogue } from "./dialogueView"
import type { Project, Scene } from "./model"

type Request = { id: string; revision: number }
type Preview = Project | (Request & { paged: true })
type Source = { request: Request; full?: Project; cache?: WeakMap<Scene, string[]>; error?: unknown }
type Result = { source: Source; scenes: Scene[]; changed?: Set<string>; error?: unknown }

// Keep IDs in script order for moves, but send only dialogue and its cues.
// No scene notes, choices, asset links or unrelated production records.
function projection({ id, status, blocks }: Scene) {
  return {
    id,
    status,
    title: "",
    heading: "",
    synopsis: "",
    notes: "",
    choices: [],
    blocks: blocks.map((b) =>
      b.kind === "dialogue"
        ? b
        : {
            id: b.id,
            kind: b.kind,
            speaker: "",
            text: b.kind === "parenthetical" ? b.text : "",
          },
    ),
  }
}

export function useDialogueCheckpoint(project: Project, since?: number) {
  const { id, scenes } = project
  const [attempt, retry] = useState(0)
  const request = useMemo(() => (since ? { id, revision: since } : undefined), [id, since, attempt])
  const [preview, setPreview] = useState<Source>()
  const [result, setResult] = useState<Result>()
  useEffect(() => {
    setPreview(undefined)
    setResult(undefined)
    if (!request) return
    const controller = new AbortController()
    const { signal } = controller
    call<Preview>("get", { ...request, allowPagedPreview: true }, signal)
      .then((snapshot) => {
        if (signal.aborted) return
        if (snapshot.id !== request.id || snapshot.revision !== request.revision) throw { code: "conflict" }
        setPreview("paged" in snapshot ? { request, cache: new WeakMap() } : { request, full: snapshot })
      })
      .catch((error) => {
        if (!signal.aborted) setPreview({ request, error })
      })
    return () => controller.abort()
  }, [request])

  const source = preview?.request === request ? preview : undefined
  const local = useMemo(() => source?.full && changedDialogue(source.full, project), [source, project])
  useEffect(() => {
    if (!source?.cache) return
    const { cache, request } = source
    const controller = new AbortController()
    const { signal } = controller
    // Scene updates are immutable. Recheck only new drafts, including edits
    // that have not been saved. An undo can reuse the previous comparison.
    const compare = async () => {
      const missing = scenes.filter((s) => !cache.has(s) && s.blocks.some((b) => b.kind === "dialogue"))
      if (missing.length) {
        const changes = await call<string[][]>(
          "dialogueCheckpoint",
          {
            ...request,
            scenes: missing.map(projection),
          },
          signal,
        )
        if (signal.aborted) return
        if (changes.length !== missing.length || !changes.every(Array.isArray)) throw { code: "invalid" }
        missing.forEach((s, i) => cache.set(s, changes[i]))
      }
      const changed = new Set<string>()
      for (const scene of scenes) for (const line of cache.get(scene) ?? []) changed.add(line)
      setResult({ source, scenes, changed })
    }
    void compare().catch((error) => {
      if (signal.aborted) return
      setResult((previous) => ({
        source,
        scenes,
        error,
        changed: previous?.source === source ? previous.changed : undefined,
      }))
    })
    return () => controller.abort()
  }, [source, scenes])

  // Leave the next cell mounted while Tab commits the preceding line.
  // Reports and batch operations must wait for the exact draft to resolve.
  const current = result?.source === source ? result : undefined
  const settled = current?.scenes === scenes
  return {
    changed: local ?? current?.changed,
    ready: !since || !!local || (settled && !!current?.changed && !current.error),
    error: source?.error ?? (settled ? current?.error : undefined),
    reload: () => retry((n) => n + 1),
  }
}
