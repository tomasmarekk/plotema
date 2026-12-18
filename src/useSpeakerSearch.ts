import { useEffect, useMemo, useState } from "react"
import { call } from "./api"
import type { Character } from "./model"
import type { SpeakerGroup } from "./speakerModel"

export type SpeakerSource = { id: string; revision: number }
type Row = { person: Character; group: SpeakerGroup; duplicate: boolean }
type Page = {
  matches: number
  rows: (Pick<Character, "id" | "name" | "color"> & { aliases: string; duplicate: boolean })[]
}

export function useSpeakerSearch(source: SpeakerSource | undefined, roster: Row[], query: string) {
  // Only the order of suggested, recent and present speakers affects a tie.
  // Extra names retained for undo must keep their original project order.
  const enabled = !!source
  const groups = useMemo(() => {
    const map = new Map<string, SpeakerGroup>()
    if (enabled)
      for (const row of roster) {
        if (row.group !== "spkOther") map.set(row.person.id, row.group)
      }
    return map
  }, [roster, enabled])
  const key =
    source && JSON.stringify({ ...source, view: { kind: "speakers", query, priority: [...groups.keys()] } })
  const [request, load] = useState<{ key: string; prefix: Row[] }>()
  const [result, show] = useState<{
    key: string
    rows: Row[]
    matches: number
    error?: unknown
  }>()
  const prefix = request?.key === key ? request?.prefix : undefined
  useEffect(() => {
    if (!key) return
    let live = true
    const timer = window.setTimeout(
      () => {
        const payload = JSON.parse(key)
        payload.view.offset = prefix?.length ?? 0
        void call<Page>("scriptCharacters", payload)
          .then((page) => {
            if (!live) return
            const rows = [
              ...(prefix ?? []),
              ...page.rows.map(({ duplicate, aliases, ...person }) => ({
                person: { ...person, description: "", profile: { aliases } },
                group: groups.get(person.id) ?? ("spkOther" as const),
                duplicate,
              })),
            ]
            show({ key, rows, matches: page.matches })
          })
          .catch((error) => {
            if (live) show({ key, rows: prefix ?? [], matches: 0, error })
          })
      },
      !prefix && query ? 85 : 0,
    )
    return () => {
      live = false
      window.clearTimeout(timer)
    }
  }, [key, groups, prefix, query])
  if (!key) return
  const current = result?.key === key ? result : undefined
  return {
    rows: current?.rows ?? prefix ?? [],
    matches: current?.matches,
    loading: !current,
    error: current?.error,
    reset() {
      load(undefined)
      show(undefined)
    },
    load() {
      load({ key, prefix: current?.rows ?? [] })
      show(undefined)
    },
  }
}
