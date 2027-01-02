import type { Block, Emphasis, Project, Scene } from "./project.js"
import { dualLayout } from "./dualDialogue.ts"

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
// Project only the fields needed by the Rust screenplay encoders. Structural
// IDs belong to this export and must be unique even for visits to the same scene.
export function readingCopy(project: Project, order: readonly Scene[], visits = false): Project {
  const speakers = new Set<string>()
  function copyBlocks(blocks: Block[], visit: number) {
    const prefix = "b" + visit + "-"
    const { paired } = dualLayout(blocks)
    return blocks.map(({ kind, speaker, text, emphasis, pageBreakBefore, cueExtension }, j) => {
      if (speaker) speakers.add(speaker)
      const pair = paired[j]
      return {
        id: prefix + j,
        kind,
        speaker,
        text,
        ...(cueExtension ? { cueExtension } : {}),
        ...(emphasis?.length ? { emphasis } : {}),
        ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
        ...(pair?.right === j ? { dualWith: prefix + pair.left } : {}),
      }
    })
  }
  const scenes = order.map(
    ({ title, heading, blocks, productionNumber, omitted, pageBreakBefore }, i): Scene => ({
      id: "s" + i,
      title: omitted ? "OMITTED" : title,
      heading: omitted ? "OMITTED" : heading,
      // A replay can visit the same scene twice. Only a script range carries
      // production numbers. A route uses its own visit order throughout.
      ...(!visits && productionNumber ? { productionNumber, ...(omitted ? { omitted: true } : {}) } : {}),
      ...(pageBreakBefore ? { pageBreakBefore: true } : {}),
      status: "draft",
      notes: "",
      synopsis: "",
      choices: [],
      blocks: omitted
        ? [{ id: "b" + i + "-0", kind: "action", speaker: "", text: "" }]
        : copyBlocks(blocks, i),
    }),
  )
  const characters = project.characters
    .filter((c) => speakers.has(c.id))
    .map(({ id, name, color }) => ({ id, name, color, description: "" }))
  const { contact: _contact, ...titlePage } = project.titlePage ?? {}
  return {
    id: project.id,
    title: project.title,
    revision: 0,
    updatedAt: 0,
    scenes,
    characters,
    ...(Object.keys(titlePage).length ? { titlePage } : {}),
  }
}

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
