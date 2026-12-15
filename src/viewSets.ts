import type { Page } from "./model.ts"
import { isPage, sectionNames, sections } from "./navigation.ts"

export type ViewSet = { id: string; name: string; tabs: Page[] }
export type ViewSets = { active: string; custom: ViewSet[] }
export const builtins = ["all", ...sectionNames] as const

export function viewSetKey(username?: string) {
  return "viewSets/v1/" + (username ? "user/" + username : "local")
}

function customId(id: unknown): id is string {
  return typeof id === "string" && /^[a-zA-Z0-9._-]+$/.test(id) && !builtins.some((key) => key === id)
}

function cleanName(value: unknown) {
  if (typeof value !== "string") return ""
  const name = value.trim().normalize("NFC")
  return [...name].length <= 48 && !/[\p{Cc}\p{Cs}]/u.test(name) ? name : ""
}

const nameKey = (name: string) => name.trim().toLowerCase().normalize("NFC")

function knownTabs(value: unknown): Page[] {
  return Array.isArray(value) ? [...new Set<Page>(value.filter(isPage))] : []
}

export function validViewName(name: string, model: ViewSets, exceptId?: string): boolean {
  const key = nameKey(cleanName(name))
  return !!key && !model.custom.some((set) => set.id !== exceptId && nameKey(set.name) === key)
}

// Keep valid sets when a release removes a view or just one entry is damaged.
// Only known page IDs survive, never project-specific navigation targets.
export function parseViewSets(raw: string | null): ViewSets {
  const model: ViewSets = { active: "all", custom: [] }
  if (!raw) return model
  let saved
  try {
    saved = JSON.parse(raw)
  } catch {
    return model
  }
  const ids = new Set<string>(builtins)
  const names = new Set<string>()
  if (Array.isArray(saved?.custom)) {
    for (const set of saved.custom) {
      if (!customId(set?.id) || ids.has(set.id)) continue
      const name = cleanName(set.name)
      if (!name || names.has(nameKey(name))) continue
      const tabs = knownTabs(set.tabs)
      if (!tabs.length) continue
      ids.add(set.id)
      names.add(nameKey(name))
      model.custom.push({ id: set.id, name, tabs })
    }
  }
  if (ids.has(saved?.active)) model.active = saved.active
  return model
}

export function tabsFor(model: ViewSets, all: readonly Page[], id = model.active): Page[] {
  const section = sectionNames.find((key) => key === id)
  if (section) {
    const tabs: Page[] = [...sections[section]]
    if (!tabs.includes("script")) tabs.unshift("script")
    return tabs
  }
  return [...(model.custom.find((set) => set.id === id)?.tabs ?? all)]
}

export function visibleTabs(tabs: readonly Page[], page: Page): Page[] {
  return tabs.includes(page) ? [...tabs] : [...tabs, page]
}

export function saveSet(model: ViewSets, id: string, name: string, tabs: readonly Page[]): ViewSets {
  if (!customId(id) || !validViewName(name, model, id)) return model
  const views = knownTabs(tabs)
  if (!views.length || views.length !== tabs.length) return model
  const custom = [...model.custom]
  const index = custom.findIndex((set) => set.id === id)
  custom[index === -1 ? custom.length : index] = { id, name: cleanName(name), tabs: views }
  return { active: id, custom }
}

export function deleteSet(model: ViewSets, id: string): ViewSets {
  const custom = model.custom.filter((set) => set.id !== id)
  if (custom.length === model.custom.length) return model
  return { active: model.active === id ? "all" : model.active, custom }
}

export function reorderTabs(tabs: readonly Page[], from: Page, to: Page): Page[] {
  const result = [...tabs]
  const start = result.indexOf(from)
  const end = result.indexOf(to)
  if (start >= 0 && end >= 0 && start !== end) {
    result.splice(start, 1)
    result.splice(end, 0, from)
  }
  return result
}
