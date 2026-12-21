import { useCallback, useMemo, useRef, useState } from "react"
import { call, commitScriptRevision, type Failure } from "./api"
import { uid, type Project, type Summary } from "./model"
import type { SavedRevision } from "./ScriptRewrite"
import type { ScopeReader, WorkbookPage } from "./WorkbookScope"
import { WordReview } from "./WordReview"

type Props = {
  id: string
  title: string
  revision: number
  sceneId?: string
  request: object
  selected: Set<string>
  close: () => void
  refresh: () => void
  saved: (receipt: SavedRevision, target: string) => void
  denied: () => void
}

export default function ScriptWorkbook({
  id,
  title,
  revision,
  sceneId,
  request,
  selected,
  close,
  refresh,
  saved,
  denied,
}: Props) {
  const [book, receive] = useState({ title, revision })
  const project = useMemo<Project>(
    () => ({ id, ...book, paged: true, updatedAt: 0, characters: [], scenes: [] }),
    [id, book],
  )
  const attempt = useRef<{ data: string; key: string; requestId: string } | null>(null)
  const read = useCallback<ScopeReader>(
    async (mode, speaker, signal) => {
      const page = await call<WorkbookPage & { revision: number }>(
        "scriptDialogue",
        {
          ...(mode === "batch" ? request : { omitted: true }),
          id,
          revision: book.revision,
          workbookScope: {
            sceneId: mode === "current" ? sceneId : undefined,
            lineIds: mode === "batch" && selected.size ? [...selected] : undefined,
            speaker: speaker || undefined,
          },
        },
        signal,
      )
      signal.throwIfAborted()
      const { count, lineIds, sample, people, omitted, scenes } = page
      if (
        page.revision !== book.revision ||
        ![count, omitted, scenes].every((n) => Number.isSafeInteger(n) && n >= 0) ||
        scenes > count ||
        !Array.isArray(lineIds) ||
        lineIds.length !== (count <= 20000 ? count : 0) ||
        new Set(lineIds).size !== lineIds.length ||
        !Array.isArray(people) ||
        !Array.isArray(sample) ||
        sample.length !== Math.min(count, 3) ||
        sample.some((row, i) => lineIds.length && row.id !== lineIds[i])
      )
        throw { code: "invalid" }
      return page
    },
    [request, id, book.revision, sceneId, selected],
  )
  return (
    <WordReview
      project={project}
      index={0}
      paged={{ read, hasScene: !!sceneId }}
      workbook={{ selected: !!selected.size }}
      close={() => {
        close()
        if (book.revision !== revision) refresh()
      }}
      reload={async () => {
        const latest = await call<Pick<Summary, "title" | "revision">>("scriptPage", { id })
        receive({ revision: latest.revision, title: latest.title })
        return latest.revision
      }}
      apply={async (current, { data, lineIds: cells, overrideIds: overrides }, target) => {
        if (current !== book.revision) throw { code: "conflict" }
        const key = JSON.stringify([current, cells, overrides])
        if (attempt.current?.key !== key || attempt.current.data !== data)
          attempt.current = { key, data, requestId: uid() }
        try {
          const result = await commitScriptRevision<SavedRevision>("applyScriptWorkbook", {
            id,
            revision: current,
            data,
            cells,
            overrides,
            requestId: attempt.current.requestId,
          })
          if (result.id !== id || result.revision !== current + 1) throw { code: "invalid" }
          attempt.current = null
          saved(result, target)
        } catch (error) {
          if ((error as Failure)?.code === "forbidden") denied()
          throw error
        }
      }}
    />
  )
}
