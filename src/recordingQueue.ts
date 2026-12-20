import { useEffect, useMemo, useState } from "react"
import { call, type Failure } from "./api"
import {
  recordingBatch,
  type RecordingBatch,
  type RecordingIndex,
  type RecordingSelection,
} from "./recordingModel"

export function useRecordingQueue(
  source: string | RecordingIndex,
  revision: number,
  { speaker, locale, sceneId, voice, query, offset, limit }: RecordingSelection,
) {
  const id = typeof source === "string" ? source : undefined
  const request = useMemo(
    () => ({
      id,
      revision,
      selection: { speaker, locale, sceneId, voice, query, offset, limit },
    }),
    [id, revision, speaker, locale, sceneId, voice, query, offset, limit],
  )
  const local = useMemo(
    () => (typeof source === "string" ? undefined : recordingBatch(source, request.selection)),
    [source, request],
  )
  const [result, show] = useState<{ request: typeof request; batch?: RecordingBatch; error?: Failure }>()
  useEffect(() => {
    if (!request.id || !request.selection.speaker) return
    let active = true
    const timer = setTimeout(() => {
      void call<RecordingBatch>("recordingQueue", request).then(
        (batch) => {
          if (active) show({ request, batch })
        },
        (error) => {
          if (active) show({ request, error })
        },
      )
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [request])
  if (local) return { batch: local, error: undefined }
  return result?.request === request ? result : { batch: undefined, error: undefined }
}
