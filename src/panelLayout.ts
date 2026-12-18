const docks = ["map", "dialogue", "issues", "flags"] as const
export type Dock = (typeof docks)[number]

export const scriptTools = [
  "dualTitle",
  "pgSelect",
  "wtTitle",
  "altTitle",
  "cbBeats",
  "bdTagLine",
  "knLine",
  "wctLine",
  "read",
  "focus",
  "shortcuts",
] as const
export type ScriptTool = (typeof scriptTools)[number]

export function defaultPanels(width: number, height: number) {
  return {
    left: width > 740,
    right: width > 1060,
    bottom: height > 725 && width > 1000,
    l: 246,
    r: 270,
    reviewsWidth: 360,
    referenceWidth: 462,
    referenceHeight: 0,
    stacked: false,
    h: Math.min(286, Math.round(height * 0.286)),
    dock: "map" as Dock,
    scriptTools: [...scriptTools],
  }
}
export type PanelLayout = ReturnType<typeof defaultPanels>

// Keep sizes from a larger display. The workspace limits their rendered
// dimensions to the available space without overwriting the stored values.
const sizes = [
  ["l", 195, 440],
  ["r", 215, 490],
  ["reviewsWidth", 306, 570],
  ["referenceWidth", 320, 16384],
  ["referenceHeight", 160, 16384],
  ["h", 1, 16384], // Short windows can start below the manual resize minimum.
] as const

export function parsePanels(raw: string | null, fallback: PanelLayout): PanelLayout {
  if (!raw) return fallback
  let value: unknown
  try {
    value = JSON.parse(raw)
  } catch {
    return fallback
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return fallback
  const saved = value as Record<string, unknown>
  const panels = { ...fallback }
  for (const key of ["left", "right", "bottom", "stacked"] as const) {
    const flag = saved[key]
    if (typeof flag === "boolean") panels[key] = flag
  }
  for (const [key, min, max] of sizes) {
    const size = saved[key]
    if (typeof size === "number" && Number.isInteger(size) && size >= min && size <= max) panels[key] = size
  }
  if (saved.referenceHeight === 0) panels.referenceHeight = 0
  panels.dock = docks.find((id) => saved.dock === id) ?? fallback.dock
  if (Array.isArray(saved.scriptTools)) {
    const allowed = new Set<unknown>(scriptTools)
    const known = saved.scriptTools.filter((id): id is ScriptTool => allowed.has(id))
    // An empty list is deliberate. Ignore a damaged list with no known tools.
    if (!saved.scriptTools.length || known.length) panels.scriptTools = [...new Set(known)]
  }
  return panels
}
