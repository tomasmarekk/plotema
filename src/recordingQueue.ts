import { useEffect, useMemo, useState } from "react"
import { call, type Failure } from "./api"
import type { Voice } from "./model"

type Selection = {
  speaker?: string
  locale: string
  sceneId?: string
  voice?: string
  query: string
  offset: number
  limit: number
}

export type QueueLine = { scene: number; text: string; voice: Voice }

type Batch = {
  total: number
  lineIds: string[]
  rows: QueueLine[]
  first: number | null
  last: number | null
  unapproved: number
}

export function useRecordingQueue(
  id: string,
  revision: number,
  { speaker, locale, sceneId, voice, query, offset, limit }: Selection,
) {
  const request = useMemo(
    () => ({
      id,
      revision,
      selection: { speaker, locale, sceneId, voice, query, offset, limit },
    }),
    [id, revision, speaker, locale, sceneId, voice, query, offset, limit],
  )
  const [result, show] = useState<{ request: typeof request; batch?: Batch; error?: Failure }>()
  useEffect(() => {
    if (!request.selection.speaker) return
    let active = true
    const timer = setTimeout(() => {
      void call<Batch>("recordingQueue", request).then(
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
  return result?.request === request ? result : { batch: undefined, error: undefined }
}
