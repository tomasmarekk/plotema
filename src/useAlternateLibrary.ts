import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { call } from "./api"
import { useT } from "./i18n"
import type { LineSource } from "./historyModel"
import {
  filterLines,
  lineIndex,
  loadLine,
  type AltFilter,
  type Alternate,
  type AlternateIndex,
  type FetchPage,
} from "./alternateModel"

export function useAlternateLibrary(project: LineSource, initial: string, position?: number) {
  const t = useT()
  const { id, revision } = project
  const [index, setIndex] = useState<AlternateIndex>()
  const [focus, select] = useState(initial)
  const [query, search] = useState("")
  const [filter, narrow] = useState<AltFilter>("all")
  const [results, setResults] = useState<{ query: string; index: AlternateIndex; matches: Set<string> }>()
  const [items, setItems] = useState<{ line: string; rows: Alternate[]; index: AlternateIndex }>()
  const [error, warn] = useState<unknown>()
  const [busy, wait] = useState(false)
  const serial = useRef(0)
  const locked = useRef(false)
  const all = useMemo(() => lineIndex(project, index?.lines ?? [], t, position), [project, index, position, t])
  const line = all.get(focus) ?? all.get(initial) ?? all.values().next().value
  const anchor = line?.id ?? ""
  const fetchPage = useCallback<FetchPage>((options) => call("alternatePage", { id, ...options }), [id])
  const reload = useCallback(async () => {
    const request = ++serial.current
    warn(undefined)
    try {
      const data = await call<AlternateIndex>("alternateIndex", { id })
      if (serial.current !== request) return
      if (data.head !== revision) throw { code: "conflict" }
      setIndex(data)
      return data
    } catch (e) {
      if (serial.current === request) warn(e)
    }
  }, [id, revision])
  useEffect(() => {
    void reload()
    return () => {
      ++serial.current
    }
  }, [reload])

  useEffect(() => {
    if (!anchor || !index) return
    let active = true
    if (!line?.summary) {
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
        .then((result) => {
          if (!active) return
          if (result.head !== revision) throw { code: "conflict" }
          if (result.version !== index.version) throw { code: "alternateConflict" }
          setResults({ query, index, matches: new Set(result.lines.map((l) => l.lineId)) })
        })
        .catch((e) => {
          if (active) warn(e)
        })
    }, 180)
    return () => {
      active = false
      clearTimeout(handle)
    }
  }, [index, query, id, revision])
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
  const options = items && items.index === index && items.line === anchor ? items.rows : undefined
  return {
    index,
    all,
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
