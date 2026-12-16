import type { Character, Emphasis, Kind, Project } from "./model"
import type { Key } from "./i18n"
import { reword } from "./emphasis.ts"
import { fold } from "./navigation.ts"

export type PasteFormat = "fountain" | "fdx" | "plain"
export type InputFormat = PasteFormat | "auto"
export type Placement = "before" | "after" | "append" | "scenes"
export type Assignment =
  { mode: "existing"; characterId: string } | { mode: "new"; name: string } | { mode: "none" }
export type Speaker = {
  cue: number
  name: string
  count: number
  candidates: string[]
  selected?: Assignment | null
}
export type Paragraph = {
  kind: Kind
  text: string
  emphasis?: Emphasis[]
  cue?: number | null
  characterId?: string | null
  pageBreakBefore?: boolean
  dualDialogue?: boolean
  cueExtension?: string
}
export type Correction = {
  scene: number
  block: number
  kind: Kind
  text: string
  cue?: number
  characterId?: string
}
export type PasteRequest = {
  sceneId: string
  blockId?: string
  position: "before" | "after" | "append"
  mode?: "blocks" | "scenes"
  format: PasteFormat
  text: string
  cast?: ({ cue: number } & Assignment)[]
  edits?: Correction[]
  stripNumbers?: boolean
  keepCueExtensions?: boolean
}
export type PasteInsert = PasteRequest & Required<Pick<PasteRequest, "mode" | "cast">>
export type IncomingScene = {
  title: string
  heading: string
  productionNumber?: string
  omitted: boolean
  pageBreakBefore: boolean
  notes: string
  synopsis: string
  choices: number
  blocks: Paragraph[]
}
export const issueLabels = {
  ambiguous: "psAmbiguous",
  number: "psNumber",
  headed: "psHeaded",
  empty: "psEmpty",
  omittedTarget: "psOmitted",
  limit: "psLimit",
  detached: "psDetached",
  titlePage: "psTitlePage",
  metadata: "psMetadata",
  approvals: "psApprovals",
  unassigned: "psUnassigned",
  stripped: "psStripped",
} as const satisfies Record<string, Key>
export type Issue = { code: keyof typeof issueLabels; cue?: number; scene?: number }
export type PastePreview = {
  head: number
  mode: "blocks" | "scenes"
  scenes: IncomingScene[]
  cast: Speaker[]
  issues: Issue[]
  affectedIds: string[]
  canApply: boolean
}
export type Checked = { request: PasteRequest; preview: PastePreview; original: IncomingScene[] }

export const sourceLimit = 1024 * 1024
export function byteLength(text: string) {
  return new TextEncoder().encode(text).length
}

export function detectFormat(text: string): PasteFormat {
  const start = text.trimStart()
  if (/^<\?xml\s/i.test(start) || /^<FinalDraft[\s>]/i.test(start)) return "fdx"
  // This only recommends a reader. The authoritative parser runs in Rust.
  const lines = start.split(/\r\n?|\n/)
  let structure = false,
    transcript = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue
    if (/^(?:[!@>=#]|\.[^.]|\[\[|\/\*|title\s*:)/i.test(line)) return "fountain"
    if (/^(?:INT\.?\/EXT|INT|EXT|I\/E|EST)[. ]/i.test(line) || line.endsWith("TO:")) {
      if (/#[^#]+#$/.test(line) || line.endsWith("TO:") || !lines[i + 1]?.trim()) structure = true
      continue
    }
    if (/^[^:：\n]{1,120}[:：]\s*\S/u.test(line)) transcript = true
    if (!i || !lines[i - 1].trim()) {
      const name = line.split("(")[0].trim()
      if (!/[:：]/.test(line) && lines[i + 1]?.trim() && /\p{Lu}/u.test(name) && !/\p{Ll}/u.test(name))
        return "fountain"
    }
  }
  return structure && !transcript ? "fountain" : "plain"
}
export function fromFile(name: string): InputFormat {
  const ext = name.split(".").pop()?.toLowerCase()
  return ext === "fdx" ? "fdx" : ext === "fountain" ? "fountain" : "auto"
}

export function destination(
  sceneId: string,
  blockId: string,
  placement: Placement,
): Pick<PasteInsert, "sceneId" | "blockId" | "mode" | "position"> {
  if (placement === "scenes") return { sceneId, mode: "scenes", position: "append" }
  if (!blockId || placement === "append") return { sceneId, mode: "blocks", position: "append" }
  return { sceneId, mode: "blocks", position: placement, blockId }
}

export function place(request: PasteRequest, preview: PastePreview): Placement {
  return preview.mode === "scenes" ? "scenes" : request.position
}

export function replaceCorrection(
  edits: Correction[] = [],
  scene: number,
  block: number,
  replacement?: Correction,
) {
  const kept = edits.filter((e) => e.scene !== scene || e.block !== block)
  return replacement ? [...kept, replacement] : kept
}

export function explicitCast(rows: Speaker[]) {
  const cast: NonNullable<PasteRequest["cast"]> = []
  for (const { cue, selected } of rows) {
    if (!selected) continue
    if (selected.mode === "existing") cast.push({ cue, mode: "existing", characterId: selected.characterId })
    else if (selected.mode === "new") cast.push({ cue, mode: "new", name: selected.name })
    else if (selected.mode === "none") cast.push({ cue, mode: "none" })
  }
  return cast
}
export function prepare(preview: PastePreview, request: PasteRequest, previous?: Checked): Checked {
  // Preserve deliberate mappings if a correction temporarily removes the last
  // use of a cue. The final request contains only cues visible in the preview.
  const active = new Set(preview.cast.map((c) => c.cue))
  const kept = request.cast?.filter((c) => !active.has(c.cue)) ?? []
  // Rust reparses the original source for every correction. A second edit
  // must start from those spans, even if the first edit removed all styling.
  const sameSource =
    previous?.request.text === request.text &&
    previous.request.format === request.format &&
    !!previous.request.keepCueExtensions === !!request.keepCueExtensions
  return {
    preview,
    original: sameSource && request.edits?.length ? previous.original : preview.scenes,
    request: { ...request, mode: preview.mode, cast: [...kept, ...explicitCast(preview.cast)] },
  }
}
export function correctionEmphasis(original: Paragraph, text: string) {
  return text === original.text ? original.emphasis : reword(original, text).emphasis
}
export function insertion({ preview, request }: Checked, revision: number): PasteInsert | undefined {
  if (!preview.canApply || preview.head !== revision || preview.mode !== request.mode) return
  const cast = explicitCast(preview.cast)
  if (cast.length !== preview.cast.length) return
  return { ...request, mode: preview.mode, cast }
}
export function assignCue(request: PasteRequest, cue: number, choice: Assignment): PasteRequest {
  return { ...request, cast: [...(request.cast ?? []).filter((c) => c.cue !== cue), { ...choice, cue }] }
}

export function characterOptions(people: Character[], candidates: string[], query: string) {
  const key = fold(query)
  const ids = new Set(candidates)
  const matched: Character[] = [],
    other: Character[] = []
  for (const p of people) {
    if (key && !fold([p.name, p.profile?.aliases, p.id].join(" ")).includes(key)) continue
    if (ids.has(p.id)) matched.push(p)
    else other.push(p)
  }
  return matched.concat(other)
}

export function findInsertion(before: Project, after: Project, sceneId: string, mode: PasteInsert["mode"]) {
  if (mode === "scenes") {
    const prior = new Set(before.scenes.map((s) => s.id))
    const first = after.scenes.find((s) => !prior.has(s.id))
    return { sceneId: first?.id ?? sceneId, blockId: first?.blocks[0]?.id ?? "" }
  }
  const original = new Set(before.scenes.find((s) => s.id === sceneId)?.blocks.map((b) => b.id))
  const inserted = after.scenes.find((s) => s.id === sceneId)?.blocks.find((b) => !original.has(b.id))
  return { sceneId, blockId: inserted?.id ?? "" }
}
