import type { MapPoint } from "./model.ts"
import type { PlanImage, PlanFloor, PlanPacket } from "./planSource.ts"
import { anchor } from "./atlasModel.ts"
import { arrangeLabels, fitDrawing, projectPoint, type Frame } from "./planGeometry.ts"

// Only literal XML elements and numeric geometry are drawn. A drawing never
// contains the editor DOM, identifiers, fonts, URLs or the source SVG.
export const ink = "#142e43",
  steel = "#466175",
  light = "#d3dde2",
  teal = "#096f68"
export const xml = (s: string) =>
  s
    .replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, "�")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;")
const n = (x: number) => Number(x.toFixed(2))
const pair = (p: MapPoint) => n(p.x) + "," + n(p.y)
export const box = (
  x: number,
  y: number,
  width: number,
  height: number,
  fill: string,
  stroke = "none",
  radius = 0,
) =>
  `<rect x="${n(x)}" y="${n(y)}" width="${n(width)}" height="${n(height)}" rx="${radius}" fill="${fill}" stroke="${stroke}"/>`
export const rule = (x: number, y: number, x2: number, y2: number, color = light, width = 1, attr = "") =>
  `<path d="M${n(x)} ${n(y)}L${n(x2)} ${n(y2)}" fill="none" stroke="${color}" stroke-width="${width}" ${attr}/>`
export const text = (
  x: number,
  y: number,
  value: string,
  size = 16,
  weight = 400,
  color = ink,
  align = "start",
  length?: number,
) =>
  `<text x="${n(x)}" y="${n(y)}" font-size="${size}" font-weight="${weight}" fill="${color}" text-anchor="${align}"${length ? ` textLength="${n(length)}" lengthAdjust="spacingAndGlyphs"` : ""}>${xml(value)}</text>`

const validColor = (color: string) => (/^#[0-9a-f]{6}$/i.test(color) ? color : teal)
const tint = (color: string) =>
  "#" +
  (validColor(color).slice(1).match(/../g) ?? [])
    .map((hex) =>
      Math.round(parseInt(hex, 16) * 0.59)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")
export function badge(key: number, point: MapPoint, color?: string) {
  const { x, y } = point
  const width = key < 100 ? 26 : key < 1000 ? 32 : 36
  const radius = color ? 12 : 5
  return (
    box(x - width / 2 - 1, y - 13, width + 2, 26, "#fff", "#ffffff", radius) +
    box(x - width / 2, y - 12, width, 24, color ? tint(color) : ink, "none", radius) +
    text(x, y + 4.8, String(key), key >= 1000 ? 12 : 14, 700, "#fff", "middle")
  )
}

function arrow(a: MapPoint, b: MapPoint, color: string, tip: number) {
  const theta = Math.atan2(b.y - a.y, b.x - a.x)
  const x = b.x - tip * Math.cos(theta),
    y = b.y - tip * Math.sin(theta)
  return `<path d="M0 0L-11 -5L-9 0L-11 5Z" transform="translate(${n(x)} ${n(y)}) rotate(${n((theta * 180) / Math.PI)})" fill="${color}"/>`
}
function coordinateGrid(r: Frame, background: boolean) {
  let out = ""
  const line = background ? "#ffffff" : "#a9bdc7"
  for (let i = 0; i < 8; i++) {
    const x = r.x + (r.width * i) / 8
    if (i) out += rule(x, r.y, x, r.y + r.height, line, 1, 'stroke-dasharray="4 5" opacity=".56"')
    if (r.width > 130)
      out += text(x + r.width / 16, r.y - 10, String.fromCharCode(i + 65), 13, 700, steel, "middle")
  }
  for (let i = 0; i < 6; i++) {
    const y = r.y + (r.height * i) / 6
    if (i) out += rule(r.x, y, r.x + r.width, y, line, 1, 'stroke-dasharray="4 5" opacity=".56"')
    if (r.height > 106) out += text(r.x - 14, y + r.height / 12 + 4, String(i + 1), 13, 700, steel, "middle")
  }
  return out
}

export function drawing(
  frame: Frame,
  floor: PlanFloor,
  choices: PlanPacket["choices"],
  image: PlanImage | undefined,
  grid: boolean,
) {
  const { x, y, width, height } = frame
  const r = fitDrawing(frame, image ? image.width / image.height : 16 / 9)
  const transform = (p: MapPoint) => projectPoint(r, p)
  let out =
    box(x, y, width, height, "#f2f6f7", light, 4) + box(r.x, r.y, r.width, r.height, "white", "#c4d2d8")
  if (image) {
    if (!/^data:image\/(?:png|jpeg);base64,[a-zA-Z0-9+/]+=*$/.test(image.url)) throw { code: "lpImage" }
    out += `<image href="${image.url}" x="${n(r.x)}" y="${n(r.y)}" width="${n(r.width)}" height="${n(r.height)}" preserveAspectRatio="none"/>`
  }
  if (grid) out += coordinateGrid(r, !!image)
  const pins = new Map<number, MapPoint>()
  for (const s of floor.scenes) if (s.pin) pins.set(s.key, transform(s.pin))
  for (const m of floor.marks) {
    if (m.kind !== "zone") continue
    const hue = validColor(m.color)
    out += `<polygon points="${m.points.map(transform).map(pair).join(" ")}" fill="${hue}" fill-opacity=".29" stroke="${image ? hue : tint(hue)}" stroke-linejoin="round" stroke-width="2.4"/>`
  }
  // Choice lines are subordinate to authored movement. Their direction and
  // cross-floor targets are repeated in the numbered key.
  for (const c of choices) {
    const a = pins.get(c.from),
      b = pins.get(c.to)
    if (!a || !b || Math.hypot(a.x - b.x, a.y - b.y) < 28) continue
    const color = image ? "#ecf6ff" : "#5f819d"
    out += rule(a.x, a.y, b.x, b.y, color, 2, c.conditional ? 'stroke-dasharray="5 5"' : "")
    out += arrow(a, b, color, 14)
  }
  for (const m of floor.marks) {
    if (m.kind !== "path") continue
    const pts = m.points.map(transform)
    const hue = image ? validColor(m.color) : tint(m.color)
    const vertices = pts.map(pair).join(" ")
    out += `<polyline points="${vertices}" fill="none" stroke="#fff" stroke-opacity=".86" stroke-width="6" stroke-linejoin="round"/><polyline points="${vertices}" fill="none" stroke="${hue}" stroke-width="3.6" stroke-linejoin="round"/>`
    out += arrow(pts.at(-2)!, pts.at(-1)!, hue, 0)
  }
  const badges: { key: number; point: MapPoint; color?: string }[] = [...pins].map(([key, point]) => ({
    key,
    point,
  }))
  for (const m of floor.marks) badges.push({ key: m.key, point: transform(anchor(m)), color: m.color })
  const positions = arrangeLabels(
    badges.map((m) => m.point),
    frame,
  )
  badges.forEach(({ point: p }, i) => {
    const at = positions[i]
    if (Math.hypot(at.x - p.x, at.y - p.y) < 10) return
    out += rule(p.x, p.y, at.x, at.y, "#fff", 3) + rule(p.x, p.y, at.x, at.y, steel, 1.3)
    out += `<circle cx="${n(p.x)}" cy="${n(p.y)}" r="3" fill="${ink}" stroke="#fff"/>`
  })
  badges.forEach((m, i) => {
    out += badge(m.key, positions[i], m.color)
  })
  return out
}
