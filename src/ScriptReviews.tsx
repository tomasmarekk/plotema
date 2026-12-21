import { useRef, useState } from "react"
import { call, commitScriptRevision } from "./api"
import { uid, type Summary } from "./model"
import type { UnsentEdits } from "./sceneDraft"
import SceneReviews from "./SceneReviews"

type Props = {
  entry: Summary
  username?: string
  unsentEdits?: UnsentEdits
  close: (revision: number) => void
  inbox?: () => void
  write: (sceneId: string, book: Summary) => void
}

export default function ScriptReviews({ entry, username, unsentEdits, close, inbox, write }: Props) {
  const [book, receive] = useState(entry)
  const guard = useRef<((finish: () => void) => boolean) | null>(null)
  const attempt = useRef<{ key: string; requestId: string } | null>(null)
  const { id } = book
  return (
    <SceneReviews
      project={book}
      current={entry.initialScene ?? ""}
      username={username}
      guard={guard}
      inbox={inbox}
      unsentEdits={unsentEdits}
      close={() => close(book.revision)}
      write={(sceneId) => write(sceneId, book)}
      reload={async () => {
        const latest = await call<Pick<Summary, "title" | "revision">>("scriptPage", { id })
        receive({ ...book, revision: latest.revision, title: latest.title })
        return latest.revision
      }}
      apply={async (revision, change) => {
        const key = JSON.stringify([id, revision, change])
        if (attempt.current?.key !== key) attempt.current = { key, requestId: uid() }
        const result = await commitScriptRevision<Pick<Summary, "id" | "revision" | "updatedAt">>(
          "applyScriptReview",
          {
            id,
            revision,
            ...change,
            requestId: attempt.current.requestId,
          },
        )
        const saved = { ...book, ...result }
        attempt.current = null
        receive(saved)
        return saved
      }}
    />
  )
}
