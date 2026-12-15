import { useEffect, useState } from "react"
import { defaultPanels, parsePanels, type PanelLayout } from "./panelLayout"
import { parseViewSets, viewSetKey, type ViewSets } from "./viewSets"

function read(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const defaults = () => defaultPanels(innerWidth, innerHeight)
const panelKey = (key: string, id: string) => key + "/panels/" + id

function load(key: string) {
  const model = parseViewSets(read(key))
  const prior = parsePanels(read("layout"), defaults())
  return { model, layout: parsePanels(read(panelKey(key, model.active)), prior) }
}

export function useViewSets(username?: string) {
  const key = viewSetKey(username)
  const [{ model, layout }, set] = useState(() => load(key))
  const [unavailable, report] = useState(false)
  const activeKey = panelKey(key, model.active)

  useEffect(() => {
    // Save only geometry and visible tools. Script and reference targets
    // belong to the current project and must never travel with a set.
    try {
      localStorage.setItem(activeKey, JSON.stringify(layout))
      report(false)
    } catch {
      report(true)
    }
  }, [activeKey, layout])

  function activate(next: ViewSets) {
    const raw = read(panelKey(key, next.active))
    // A new set starts with the current panel arrangement. Renaming a set
    // preserves its ID, so no reset or remeasurement is needed.
    set((current) => ({
      model: next,
      layout: next.active === current.model.active ? current.layout : parsePanels(raw, current.layout),
    }))
  }
  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.key === key || event.key === null) activate(parseViewSets(read(key)))
    }
    window.addEventListener("storage", sync)
    return () => window.removeEventListener("storage", sync)
  }, [key])

  function save(next: ViewSets, base = model) {
    try {
      const current = parseViewSets(localStorage.getItem(key))
      if (JSON.stringify(current) !== JSON.stringify(base)) {
        activate(current)
        return "vsStale" as const
      }
      // Other windows react to the selection immediately. Publish a new
      // set's panel sizes first so they inherit the author's arrangement.
      const target = panelKey(key, next.active)
      const fresh = localStorage.getItem(target) === null
      if (fresh) localStorage.setItem(target, JSON.stringify(layout))
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch (error) {
        if (fresh) localStorage.removeItem(target)
        throw error
      }
    } catch {
      return "vsLocal" as const
    }
    activate(next)
    // Only the active custom set can be deleted from the editor.
    if (next.custom.length < base.custom.length) {
      try {
        localStorage.removeItem(panelKey(key, base.active))
      } catch {
        report(true)
      }
    }
  }
  function configure(change: Partial<PanelLayout>) {
    set((current) => ({ ...current, layout: { ...current.layout, ...change } }))
  }
  return { model, save, layout, configure, reset: () => configure(defaults()), unavailable }
}
