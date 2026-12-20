import type { Analysis, Project, TrackEvent, WorldTrack, Scene, Block } from "./model"
import type { Reading } from "./continuityModel"
import type { Key, Translate } from "./i18n"
import { sceneLabel } from "./model.ts"
import { lineIndex } from "./scriptContinuityModel.ts"
import { worldTargets } from "./worldModel.ts"
import { castCell } from "./castModel.ts"

type Result = {
  trackId: string
  eventId: string
  sceneId: string
  complete: boolean
  success?: number
  failure?: number
  actual?: string
  issue?: "mismatch" | "unreachable" | "unplaced"
}
export type TrackReport = { complete: boolean; results: Result[]; routes: Analysis["routes"] }
export type Check = { result: Result; routes: TrackReport["routes"] }
type Origin = { eventId: string; step: number }
export type ReadingRow = {
  trackId: string
  before: string
  after: string
  origin?: Origin
  events: { eventId: string; before: string; after: string; passed: boolean; origin?: Origin }[]
}

export type Anchor = { scene: Scene; label: string; block: Block; line: number; order: number }
export function trackIndex(project: Project) {
  const targets = worldTargets(project)
  const assets = new Map(project.assets?.map((a) => [a.id, a]))
  const scenes = new Map(project.scenes.map((scene, i) => [scene.id, { scene, label: sceneLabel(scene, i) }]))
  const wanted = new Set(project.worldTracks?.flatMap((tr) => tr.events.map((e) => e.blockId)))
  const anchors = new Map<string, Anchor>()
  for (const { scene, label } of scenes.values())
    scene.blocks.forEach((block, i) => {
      if (wanted.has(block.id))
        anchors.set(block.id, { scene, label, block, line: lineIndex(block, i) + 1, order: anchors.size })
    })
  const tracks = (project.worldTracks ?? []).map((track) => {
    const entry = targets.get("entry:" + track.entryId)!
    const states = new Map(
      track.states.map((s) => [
        s.id,
        {
          ...s,
          target: s.link && targets.get(s.link.kind + ":" + s.link.target),
          asset: assets.get(s.assetId ?? ""),
        },
      ]),
    )
    const search = [
      track.id,
      track.title,
      track.notes,
      entry.name,
      entry.detail,
      ...[...states.values()].flatMap((s) => [s.label, s.target?.name]),
    ]
      .join(" ")
      .toLowerCase()
    const counts = new Map<string, number>()
    const rows = track.events
      .map((event) => {
        const id = event.blockId ?? "",
          position = (counts.get(id) ?? 0) + 1
        counts.set(id, position)
        return { event, position, anchor: anchors.get(id) }
      })
      .sort((a, b) => (a.anchor?.order ?? Infinity) - (b.anchor?.order ?? Infinity))
    return { track, entry, states, search, rows, byId: new Map(rows.map((r) => [r.event.id, r])) }
  })
  return { tracks, scenes, anchors, targets, assets }
}
export type TrackIndex = ReturnType<typeof trackIndex>
export type Item = TrackIndex["tracks"][number]
export type Row = Item["rows"][number]
export type StateView = ReturnType<Item["states"]["get"]>

// A targeted retry can re-use route numbers from the full report. Never
// combine a result with the wrong parent table when reconstructing a visit.
export function results(all?: TrackReport, one?: TrackReport) {
  const byId = new Map<string, Check>()
  for (const report of [all, one])
    if (report) for (const r of report.results) byId.set(r.eventId, { result: r, routes: report.routes })
  return byId
}
export function problem(row: Row, check?: Check) {
  return !row.anchor || (!!check && (!!check.result.issue || !check.result.complete))
}
export function resultLabel(row: Row, mode: Reading, check?: Check): Key {
  if (!row.anchor) return "keUnplaced"
  if (mode === "outline" && row.anchor.scene.omitted) return "knOmit"
  const r = check?.result
  if (r?.issue === "mismatch") return "wctMismatch"
  if (r?.issue === "unreachable") return "knNoPath"
  if (!r?.complete) return "ctPartial"
  return row.event.expected ? "knMet" : "wctChange"
}
export function summary(track: WorldTrack, event: TrackEvent, t: Translate) {
  const label = (id: string) => track.states.find((s) => s.id === id)?.label
  return [
    event.expected ? label(event.expected) : t("wctAny"),
    event.next ? label(event.next) : t("knNoChange"),
  ].join(" → ")
}
export function continuityCsv(items: Item[], mode: Reading, checks: Map<string, Check>, t: Translate) {
  const lines: string[] = []
  const enc = new TextEncoder()
  let bytes = 3
  function write(fields: (number | string | undefined)[]) {
    const line = fields.map((v) => (typeof v === "number" ? String(v) : castCell(v ?? ""))).join(",") + "\r\n"
    bytes += enc.encode(line).length
    if (bytes > 32 * 1024 * 1024) throw { code: "cpLimit" }
    lines.push(line)
  }
  write([
    "Entry ID",
    t("worldEntry"),
    "Track ID",
    t("wctTrack"),
    t("wctInitial"),
    t("view"),
    "Event ID",
    "Scene ID",
    t("scene"),
    "Block ID",
    t("line"),
    t("kePosition"),
    t("wctExpected"),
    t("wctNext"),
    t("ctIssue"),
    t("wctActual"),
    t("knGap"),
    t("knProof"),
    t("ctPartial"),
  ])
  for (const item of items) {
    const { track, states, rows } = item
    const label = (id?: string) => states.get(id ?? "")?.label
    const head = [
      track.entryId,
      item.entry.name,
      track.id,
      track.title,
      label(track.initial),
      t(mode === "paths" ? "ctPaths" : "ctOutline"),
    ]
    if (!rows.length) write([...head, ...Array<string>(13).fill("")])
    for (const row of rows) {
      const { anchor, event, position } = row
      const check = checks.get(event.id),
        r = check?.result
      write([
        ...head,
        event.id,
        anchor?.scene.id,
        anchor?.scene.title,
        event.blockId,
        anchor?.line,
        anchor && position,
        label(event.expected),
        label(event.next),
        t(resultLabel(row, mode, check)),
        label(r?.actual),
        r?.failure !== undefined ? 1 : 0,
        r?.success !== undefined ? 1 : 0,
        r?.complete ? 0 : 1,
      ])
    }
  }
  return "\uFEFF" + lines.join("")
}
