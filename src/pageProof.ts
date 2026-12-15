import type { Emphasis, Project, Scene } from "./model"
import { readingCopy } from "./reading.ts"

export type Paper = "letter" | "a4"
export type ProofLine = {
  width?: number
  x: number
  y: number
  text: string
  kind: string
  bold?: boolean
  highlight?: boolean
  emphasis?: Emphasis[]
  scene?: number
  block?: number
}
export type ProofPage = { label?: string; number: number; lines: ProofLine[] }
export type Layout = { width: number; height: number; pages: ProofPage[] }
export type ProofOptions = { paper: Paper; includeTitle: boolean; contact: boolean; showNumbers: boolean }
export function screenplaySource(project: Project, includeTitle: boolean, contact: boolean) {
  if (!project.titlePage) return project
  const { contact: _contact, ...publicFields } = project.titlePage
  return { ...project, titlePage: includeTitle ? (contact ? project.titlePage : publicFields) : undefined }
}
export function printRequest(
  project: Project,
  order: Scene[],
  start: number,
  visits: boolean,
  options: ProofOptions,
) {
  const script = readingCopy(project, order, visits)
  const { paper, includeTitle, contact, showNumbers } = options
  if (includeTitle && contact && project.titlePage?.contact)
    script.titlePage = { ...script.titlePage, contact: project.titlePage.contact }
  // In a production with partial numbering, a range containing only
  // unassigned scenes must never acquire invented numbers on export.
  const unassigned =
    !visits &&
    project.scenes.some((s) => s.productionNumber) &&
    !script.scenes.some((s) => s.productionNumber)
  return {
    project: screenplaySource(script, includeTitle, contact),
    paper,
    includeTitle,
    showNumbers: showNumbers && !unassigned,
    firstSceneNumber: start + 1,
  }
}
export function pageRange(value: string, count: number) {
  const pages: number[] = []
  if (value.length > 4096 || !Number.isInteger(count) || count <= 0 || count > 2000) return
  for (const item of value.split(",")) {
    const pair = /^\s*(\d{1,4})(?:\s*[-–—]\s*(\d{1,4}))?\s*$/.exec(item)
    if (!pair) return
    const a = Number(pair[1]),
      b = Number(pair[2] ?? pair[1])
    if (a <= (pages.at(-1) ?? 0) || b < a || b > count) return
    for (let i = a; i <= b; i++) pages.push(i)
  }
  return pages
}
export function selectProof(layout: Layout, mode: string, range: string): ProofPage[] {
  const hasTitle = layout.pages[0]?.number === 0
  if (mode === "title") return hasTitle ? [layout.pages[0]] : []
  if (mode === "all") return layout.pages
  const count = layout.pages.length - Number(hasTitle)
  return (pageRange(range, count) ?? []).map((n) => layout.pages[n - 1 + Number(hasTitle)])
}
export function pageScenes(layout: Layout) {
  const scenes = new Map<number, number>()
  for (const page of layout.pages)
    for (const line of page.lines)
      if (line.scene !== undefined && !scenes.has(line.scene)) scenes.set(line.scene, page.number)
  return scenes
}
