import type { Translate, Key } from "./i18n.ts"
import type { PlanFloor, PlanSource, PlanPacket } from "./planSource.ts"
import { anchor, markTypes } from "./atlasModel.ts"
import { gridSquare } from "./planGeometry.ts"
import { badge, box, drawing, ink, rule, steel, teal, text, xml } from "./planDrawing.ts"

export type Paper = "a4" | "letter"
export type Sheet = {
  svg: string
  floor: number
  name: string
  width: number
  height: number
  continuation: boolean
}
type Measure = (value: string, size: number, bold: boolean) => number
type Line = { label: string; size: number; bold: boolean; fill: string }
type Row = { key: number; color?: string; lines: Line[] }
const linkTypes = {
  entry: "worldEntry",
  location: "location",
  character: "character",
  scene: "scene",
} as const satisfies Record<string, Key>
const width = 1240,
  left = 44,
  top = 108,
  column = 344
const maxText = column - 52
const maxOutput = 32 * 1024 * 1024
const encoder = new TextEncoder()
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" })

export function browserMeasure(): Measure {
  const ctx = document.createElement("canvas").getContext("2d")!
  return (value, size, bold) => {
    ctx.font = (bold ? "700 " : "400 ") + size + "px Arial, sans-serif"
    return ctx.measureText(value).width
  }
}

// Wrap a key at spaces first, falling back to whole graphemes for long codes
// and languages written without spaces. Keep intentional breaks in notes.
function wrapped(value: string, measure: Measure, size = 15, bold = false, fill = steel): Line[] {
  const lines: Line[] = []
  const emit = (label: string) => lines.push({ label, size, bold, fill })
  for (const paragraph of value.split(/\r\n?|\n|\u2028|\u2029/)) {
    let line = ""
    const words = paragraph.trim().split(/\s+/u)
    for (const word of words) {
      const test = (line ? line + " " : "") + word
      if (measure(test, size, bold) <= maxText) {
        line = test
        continue
      }
      if (line) emit(line)
      line = word
      if (measure(word, size, bold) <= maxText) continue
      line = ""
      for (const { segment } of graphemes.segment(word)) {
        if (line && measure(line + segment, size, bold) > maxText) {
          emit(line)
          line = ""
        }
        line += segment
      }
    }
    emit(line)
  }
  return lines
}

function legend(
  f: PlanFloor,
  edges: Map<number, string[]>,
  grid: boolean,
  t: Translate,
  measure: Measure,
): Row[] {
  const name = (v: string) => wrapped(v, measure, 17, true, ink)
  const info = (v: string) => wrapped(v, measure, 14, false, steel)
  return [
    ...f.scenes.map((s) => {
      const outgoing = edges.get(s.key)
      const position = s.pin ? (grid ? gridSquare(s.pin) : "") : t("relUnplaced")
      const ref = [t("scene") + " " + s.number, position].filter(Boolean).join("  ·  ")
      return {
        key: s.key,
        lines: [
          ...name(s.title),
          ...info(ref),
          ...(outgoing ? wrapped("→ " + outgoing.join(", "), measure, 14, true, teal) : []),
        ],
      }
    }),
    ...f.marks.map((m) => {
      const meta = [t(markTypes[m.kind]), grid ? gridSquare(anchor(m)) : ""].filter(Boolean).join("  ·  ")
      return {
        key: m.key,
        color: m.color,
        lines: [
          ...name(m.label),
          ...info(meta),
          ...(m.link
            ? wrapped(t(linkTypes[m.link.kind]) + " · " + m.link.name, measure, 14, true, teal)
            : []),
          ...(m.notes ? wrapped(m.notes, measure) : []),
        ],
      }
    }),
  ]
}

function keyPages(rows: Row[], bottom: number, t: Translate, measure: Measure, fullPage: boolean) {
  // The first key sits beside the drawing. Long entries continue in reading
  // order on three-column sheets with the same numbered badge.
  const pages = [""]
  const lineHeight = 19
  let x = 852,
    y = top + 35,
    col = 2
  const opening = () =>
    text(x, top + 15, t("lpKey"), 17, 700) + rule(x, top + 28, x + column, top + 28, ink, 1.3)
  if (fullPage) {
    if (rows.length) next()
  } else pages[0] = opening()
  if (!fullPage && !rows.length) pages[0] += text(x, top + 64, t("lpBlank"), 15, 400, steel)
  function next() {
    if (col === 2) {
      if (pages.length >= 512) throw { code: "lpBig" }
      pages.push("")
      col = 0
    } else col++
    x = left + col * 404
    y = top + 35
    pages[pages.length - 1] += opening()
  }
  for (const row of rows) {
    const lines = row.lines
    let index = 0
    while (index < lines.length) {
      const total = lines.length - index
      const capacity = Math.floor((bottom - y - 13) / lineHeight)
      const full = Math.floor((bottom - top - 48) / lineHeight)
      if (capacity < Math.min(3, total) || (total > capacity && total <= full)) {
        next()
        continue
      }
      const count = Math.min(total, capacity)
      let block = badge(row.key, { x: x + 18, y: y + 21 }, row.color)
      for (const l of lines.slice(index, index + count)) {
        const w = measure(l.label, l.size, l.bold)
        block += text(
          x + 46,
          y + 18,
          l.label,
          l.size,
          l.bold ? 700 : 400,
          l.fill,
          "start",
          w ? Math.min(maxText, w) : undefined,
        )
        y += lineHeight
      }
      index += count
      y += 13
      pages[pages.length - 1] += block + rule(x, y - 5, x + column, y - 5)
      if (index < lines.length) next()
    }
  }
  return pages
}

function headerLabel(label: string, max: number, measure: Measure) {
  const line = label.replace(/\s+/gu, " ").trim()
  if (measure(line, 28, true) <= max) return line
  let short = ""
  for (const { segment } of graphemes.segment(line)) {
    if (measure(short + segment + "…", 28, true) > max) break
    short += segment
  }
  return short + "…"
}

function edgesFor(choices: PlanPacket["choices"]) {
  const edges = new Map<number, string[]>()
  for (const c of choices) {
    const out = edges.get(c.from) ?? []
    out.push(String(c.to) + (c.conditional ? "*" : ""))
    edges.set(c.from, out)
  }
  return edges
}
export function composePlans(
  source: PlanSource,
  paper: Paper,
  grid: boolean,
  t: Translate,
  measure: Measure,
  fullPage = false,
): Sheet[] {
  const { packet, images } = source,
    height = paper === "a4" ? 877 : 958,
    bottom = height - 76
  const rows: Sheet[] = []
  const edges = edgesFor(packet.choices)
  let bytes = 0
  for (const [floor, f] of packet.floors.entries()) {
    const name = f.name || t("atMain")
    const keys = keyPages(legend(f, edges, grid, t, measure), bottom, t, measure, fullPage)
    const frame = { x: left, y: top, width: fullPage ? width - left * 2 : 776, height: bottom - top }
    const chart = drawing(frame, f, packet.choices, images[floor], grid)
    const condition = f.scenes.some((s) => edges.get(s.key)?.some((end) => end.endsWith("*")))
    for (const [p, key] of keys.entries()) {
      if (rows.length >= 512) throw { code: "lpBig" }
      const subtitle =
        t("lpTitle") + "   /   " + String(floor + 1).padStart(2, "0") + (p ? "    ·    " + t("lpMore") : "")
      const header = packet.location + "   /   " + name
      const label =
        measure(header, 28, true) <= 905
          ? header
          : headerLabel(packet.location, Math.max(430, 850 - measure(name, 28, true)), measure) +
            "   /   " +
            headerLabel(name, Math.max(420, 850 - measure(packet.location, 28, true)), measure)
      const topLine =
        text(left, 43, subtitle, 15, 700, teal) +
        text(left, 80, label, 28, 700, ink, "start", Math.min(measure(label, 28, true), 905)) +
        text(1196, 43, t("revision") + " " + packet.revision, 16, 700, ink, "end") +
        text(1196, 77, t("lpScale"), 15, 400, steel, "end")
      const foot =
        rule(left, bottom + 17, 1196, bottom + 17, ink, 1.2) +
        text(left, height - 30, "Plotema", 15, 700) +
        (condition ? text(156, height - 30, t("lpCondition"), 14, 400, steel) : "")
      const svg = topLine + (p ? "" : chart) + key + foot
      bytes += encoder.encode(svg).length
      if (bytes > maxOutput) throw { code: "lpBig" }
      rows.push({ floor, name, width, height, continuation: p > 0, svg })
    }
  }
  return rows.map((row, i) => {
    const page = t("spPage") + " " + (i + 1) + " / " + rows.length
    const label = packet.location + " · " + row.name + " · " + page
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="${xml(label)}" font-family="Arial, sans-serif"><title>${xml(label)}</title>` +
      box(0, 0, width, height, "#fff") +
      row.svg +
      text(1196, height - 30, page, 15, 700, ink, "end") +
      "</svg>"
    return { ...row, svg }
  })
}

export function planHtml(pages: Sheet[], paper: Paper, title: string, language: string) {
  // Only the same generated SVG sheets seen in preview are included. No
  // workspace state, source JSON, third-party fonts or executable content.
  const html = `<!doctype html><html lang="${xml(language)}"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${xml(title)}</title>
<style>body{background:#e8edf0;margin:0}article{max-width:1240px;margin:18px auto;box-shadow:0 2px 6px #0001}svg{display:block;width:100%;height:auto}
@page{size:${paper === "a4" ? "A4" : "letter"} landscape;margin:0}
@media print{body{background:white}article{margin:0;box-shadow:none;max-width:none;break-inside:avoid}article+article{break-before:page}svg{max-height:99.8vh}}</style></head>
<body>${pages.map((p) => "<article>" + p.svg + "</article>").join("\n")}</body></html>`
  if (encoder.encode(html).length > maxOutput) throw { code: "lpBig" }
  return html
}
