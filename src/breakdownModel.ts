import type { Translate } from "./i18n"
import type { ProductionElement, ProductionTag, Project, TagAnchor } from "./model"
import { validTitle } from "./outline.ts"

export const elementLimit = 5000
export const tagLimit = 30000
export const statusLabels = { planned: "bePlanned", active: "beActive", ready: "beReady" } as const
const presets = {
  Props: "beProps",
  Wardrobe: "beWardrobe",
  "Set dressing": "beSet",
  Sound: "beSound",
  Music: "beMusic",
  "Visual effects": "beVfx",
  Animation: "beAnimation",
  Gameplay: "beGameplay",
  Extras: "beExtras",
  Makeup: "beMakeup",
  Lighting: "beLighting",
  Other: "beOther",
} as const
export const categories = Object.keys(presets)
const normalize = (text: string) => text.trim().toLowerCase()
const presetNames = new Map(categories.map((name) => [normalize(name), name as keyof typeof presets]))
const encoder = new TextEncoder()

export function categoryLabel(category: string, t: Translate): string {
  const key = presetNames.get(normalize(category))
  return key ? t(presets[key]) : category
}

export function projectCategories(project: Project): string[] {
  const rows = new Map<string, string>(presetNames)
  for (const { category } of project.elements ?? []) {
    const key = normalize(category)
    if (!rows.has(key)) rows.set(key, category.trim())
  }
  return Array.from(rows.values())
}

export function validBreakdownNotes(value: string) {
  return !/\p{Cc}/u.test(value.replace(/[\t\r\n]/g, "")) && encoder.encode(value).length <= 65536
}

export function validOwner(value: string) {
  return !/\p{Cc}/u.test(value) && encoder.encode(value).length <= 1024
}

export function validTagAnchor(anchor: TagAnchor): boolean {
  if (!anchor.sceneId) return false
  const { blockId, start, quote } = anchor
  if (blockId === undefined) return start === undefined && quote === undefined
  return (
    !!blockId &&
    start !== undefined &&
    Number.isInteger(start) &&
    start >= 0 &&
    start <= 8388608 &&
    !!quote?.trim() &&
    encoder.encode(quote).length <= 4096
  )
}

export function duplicateElement(project: Project, element: ProductionElement): boolean {
  const name = normalize(element.name)
  const category = normalize(element.category)
  return !!project.elements?.some(
    (e) => e.id !== element.id && normalize(e.name) === name && normalize(e.category) === category,
  )
}

export function setElement(project: Project, element: ProductionElement): Project {
  const current = project.elements ?? []
  const i = current.findIndex((e) => e.id === element.id)
  if (
    (i < 0 && current.length >= elementLimit) ||
    !validTitle(element.name) ||
    !validTitle(element.category) ||
    !validOwner(element.owner) ||
    !validBreakdownNotes(element.notes) ||
    (element.entryId && !project.world?.entries.some((e) => e.id === element.entryId)) ||
    duplicateElement(project, element)
  )
    return project
  const elements = current.slice()
  if (i < 0) elements.push(element)
  else elements[i] = element
  return { ...project, elements }
}

export function removeElement(project: Project, id: string): Project {
  if (!project.elements?.some((e) => e.id === id)) return project
  const next = { ...project, elements: project.elements.filter((e) => e.id !== id) }
  if (project.breakdown?.some((tag) => tag.elementId === id)) {
    next.breakdown = project.breakdown.filter((tag) => tag.elementId !== id)
  }
  return next
}

// A scene split changes the parent scene but preserves paragraph IDs. Two matching
// words in one paragraph are still different tags if their source offsets differ.
export function hasTag(
  project: Project,
  elementId: string,
  anchor: TagAnchor,
  exceptTagId?: string,
): boolean {
  return !!project.breakdown?.some((tag) => {
    if (tag.id === exceptTagId || tag.elementId !== elementId) return false
    const a = tag.anchor
    return anchor.blockId
      ? a.blockId === anchor.blockId && a.start === anchor.start && a.quote === anchor.quote
      : !a.blockId && a.sceneId === anchor.sceneId
  })
}

export function setTag(project: Project, tag: ProductionTag): Project {
  const current = project.breakdown ?? []
  const i = current.findIndex((item) => item.id === tag.id)
  if (
    (i < 0 && current.length >= tagLimit) ||
    !project.elements?.some((e) => e.id === tag.elementId) ||
    !Number.isInteger(tag.quantity) ||
    tag.quantity < 1 ||
    tag.quantity > 9999 ||
    !validBreakdownNotes(tag.notes) ||
    !validTagAnchor(tag.anchor) ||
    hasTag(project, tag.elementId, tag.anchor, tag.id)
  )
    return project
  const breakdown = current.slice()
  if (i < 0) breakdown.push(tag)
  else breakdown[i] = tag
  return { ...project, breakdown }
}

export function removeTag(project: Project, id: string): Project {
  if (!project.breakdown?.some((tag) => tag.id === id)) return project
  return { ...project, breakdown: project.breakdown.filter((tag) => tag.id !== id) }
}
