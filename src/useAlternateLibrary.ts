import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { useT } from "./i18n"
import { matchTargets, projectLines, reviewLines, sourceAt, targets } from "./alternateTargets"
import type { LineSource } from "./historyModel"
import {
  filterLines,
  lineIndex,
  loadLine,
  type AltFilter,
  type Alternate,
  type AlternateIndex,
  type FetchPage,
  type LineRow,
} from "./alternateModel"

export function useAlternateLibrary(project: LineSource, initial: string, position?: number) {
  const t = useT()
  const { id, revision } = project
  const paged = !!project.paged && position === undefined
  const [snapshot, setIndex] = useState<{
    index: AlternateIndex
    locations?: Awaited<ReturnType<typeof targets>>
  }>()
  const index = snapshot?.index
  const [extra, add] = useState<LineRow>()
  const [scene, setScene] = useState<{ source: LineSource; position: number }>()
  const [focus, select] = useState(initial)
  const [query, search] = useState("")
  const [filter, narrow] = useState<AltFilter>("all")
  const [results, setResults] = useState<{ query: string; index: AlternateIndex; matches: Set<string> }>()
  const [items, setItems] = useState<{ line: string; rows: Alternate[]; index: AlternateIndex }>()
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const serial = useRef(0)
  const locked = useRef(false)
  const local = useMemo(
    () => lineIndex(project, index?.lines ?? [], t, position),
    [project, index, position, t],
  )
  const all = useMemo(
    () => (snapshot?.locations ? projectLines(local, snapshot.locations, t, extra) : local),
    [local, snapshot, t, extra],
  )
  const row = all.get(focus) ?? all.get(initial) ?? all.values().next().value
  const anchor = row?.id ?? ""
  const sceneId = row?.scene?.id
  const sceneIndex = row?.sceneIndex
  const resolved =
    scene && scene.source.scenes[0].id === sceneId && scene.position === sceneIndex ? scene : undefined
  const source = resolved?.source ?? project
  const line = useMemo(() => {
    if (!paged || !sceneId) return local.get(anchor)
    if (!resolved) return
    return lineIndex(resolved.source, index?.lines ?? [], t, resolved.position).get(anchor)
  }, [paged, local, anchor, sceneId, resolved, index, t])
  useEffect(() => {
    if (!paged || !sceneId || sceneIndex === undefined || resolved) return
    let active = true
    sourceAt(call, project, sceneIndex, sceneId)
      .then((source) => {
        if (active) setScene({ source, position: sceneIndex })
      })
      .catch((e) => {
        if (active) warn(e)
      })
    return () => {
      active = false
    }
  }, [paged, project, sceneIndex, sceneId, resolved, index])
  useEffect(() => {
    if (resolved && !line) warn({ code: "conflict" })
  }, [resolved, line])
  const fetchPage = useCallback<FetchPage>((options) => call("alternatePage", { id, ...options }), [id])
  const reload = useCallback(async () => {
    const request = ++serial.current
    warn(undefined)
    try {
      const data = await call<AlternateIndex>("alternateIndex", { id })
      if (serial.current !== request) return
      if (data.head !== revision) throw { code: "conflict" }
      const locations = paged ? await targets(call, id, data, () => serial.current === request) : undefined
      if (serial.current !== request) return
      setIndex({ index: data, locations })
      return data
    } catch (e) {
      if (serial.current === request) warn(e)
    }
  }, [id, revision, paged])
  useEffect(() => {
    void reload()
    return () => {
      ++serial.current
    }
  }, [reload])

  useEffect(() => {
    if (!anchor || !index) return
    let active = true
    if (!row?.summary) {
      setItems({ line: anchor, rows: [], index })
      return
    }
    loadLine(fetchPage, revision, anchor, index.version)
      .then((rows) => {
        if (active) setItems({ line: anchor, rows, index })
      })
      .catch((e) => {
        if (active) warn(e)
      })
    return () => {
      active = false
    }
  }, [index, anchor, fetchPage, revision])
  useEffect(() => {
    if (!index || !query.trim()) {
      setResults(undefined)
      return
    }
    let active = true
    const handle = setTimeout(() => {
      void call<AlternateIndex>("alternateIndex", { id, query })
        .then(async (result) => {
          if (!active) return
          if (result.head !== revision) throw { code: "conflict" }
          if (result.version !== index.version) throw { code: "alternateConflict" }
          const matches = new Set(result.lines.map((l) => l.lineId))
          if (paged) await matchTargets(call, id, index, all, query, () => active, matches)
          if (active) setResults({ query, index, matches })
        })
        .catch((e) => {
          if (active) warn(e)
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(handle)
    }
  }, [index, query, id, revision, paged, all])
  const matches = results?.query === query && results.index === index ? results?.matches : undefined
  const rows = useMemo(
    () => filterLines(all, anchor, filter, query, matches),
    [all, anchor, filter, query, matches],
  )
  async function perform(task: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    wait(true)
    warn(undefined)
    try {
      await task()
    } catch (e) {
      warn(e)
    } finally {
      wait(false)
      locked.current = false
    }
  }
  async function reportRows() {
    if (!paged || !index) return rows
    const exact = await targets(call, id, index, () => true, rows)
    return rows
      .filter((r) => r.summary)
      .map((r) => {
        const current = exact.get(r.id)
        return current ? { ...current, cue: current.speaker || t(current.kind), summary: r.summary } : r
      })
  }
  const options = items && items.index === index && items.line === anchor ? items.rows : undefined
  return {
    index,
    all: local,
    paged,
    source,
    anchor,
    add,
    reportRows,
    prepare: (picks: ReadonlyMap<string, unknown>) =>
      paged ? reviewLines(call, project, all, picks, t) : Promise.resolve({ source: project, lines: local }),
    line,
    rows,
    options,
    fetchPage,
    query,
    search,
    filter,
    narrow,
    select,
    matching: !!query.trim() && !matches,
    busy,
    perform,
    reload,
    error,
  }
}
