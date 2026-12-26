import { number, sceneLabel, type Asset, type Project } from "./model.ts"
import type { Key } from "./i18n"
import { assetKind } from "./assetType.ts"

export const linkKinds = {
  character: "character",
  scene: "scene",
  location: "location",
  entry: "world",
  floor: "atFloor",
  state: "wctTitle",
  panel: "storyboard",
  cue: "timing",
} as const satisfies Record<string, Key>
export type LinkKind = keyof typeof linkKinds
type RecordKind = "character" | "scene" | "location" | "entry"
export type MediaRef = { kind: LinkKind; id: string; owner?: string; locale?: string }
export type MediaUse = {
  ref: MediaRef
  label: string
  detail?: string
  primary?: "cmPortrait" | "arMap" | "arCover"
  context?: string
  offset?: number
  duration?: number
}
export const refKey = ({ kind, id, owner, locale }: MediaRef) => [kind, owner, id, locale].join(":")
export const isImage = (a: Pick<Asset, "mime">) => a.mime.startsWith("image/")
export const compatible = (a: Pick<Asset, "id" | "mime">, b: Asset) => a.id !== b.id && assetKind(a.mime) === assetKind(b.mime)
export const mediaSize = (n: number) =>
  n < 1024 ? n + " B" : n >= 1048576 ? (n / 1048576).toFixed(1) + " MiB" : (n / 1024).toFixed(1) + " KiB"
const normalized = (s: string) => s.normalize("NFC").toLowerCase()
export const usesText = (use: MediaUse) =>
  normalized([use.label, use.detail, use.ref.id, use.ref.owner].filter(Boolean).join(" "))

// A character's portrait and gallery can share one image. A repeating cue
// or storyboard panel, however, is always individually addressable.
export function assetIndex(project: Project) {
  const uses = new Map<string, MediaUse[]>()
  const records: MediaUse[] = []
  function add(asset: string | undefined, use: MediaUse) {
    if (!asset) return
    const list = uses.get(asset)
    if (list) list.push(use)
    else uses.set(asset, [use])
  }
  function record(
    kind: RecordKind,
    id: string,
    label: string,
    ids?: string[],
    detail?: string,
    cover?: string,
  ) {
    const row: MediaUse = { ref: { kind, id }, label, detail }
    records.push(row)
    for (const asset of ids ?? []) if (asset !== cover) add(asset, row)
    if (cover)
      add(cover, {
        ...row,
        primary: kind === "character" ? "cmPortrait" : kind === "entry" ? "arCover" : "arMap",
      })
  }
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  for (const c of project.characters)
    record("character", c.id, c.name, c.profile?.assetIds, c.profile?.role, c.profile?.portrait)
  const places = new Map(project.locations?.map((l) => [l.id, l.name]))
  for (const l of project.locations ?? []) record("location", l.id, l.name, l.assetIds, undefined, l.mapId)
  for (const floor of project.floors ?? [])
    add(floor.assetId, {
      ref: { kind: "floor", id: floor.id },
      label: [places.get(floor.locationId), floor.name].join(" · "),
      context: floor.locationId,
    })
  const templates = new Map(project.world?.templates.map((t) => [t.id, t.name]))
  const entries = new Map(project.world?.entries.map((e) => [e.id, e.name]))
  for (const e of project.world?.entries ?? [])
    record("entry", e.id, e.name, e.assetIds, templates.get(e.templateId), e.cover)
  for (const track of project.worldTracks ?? [])
    for (const state of track.states)
      add(state.assetId, {
        ref: { kind: "state", owner: track.id, id: state.id },
        label: [track.title, state.label].join(" · "),
        detail: entries.get(track.entryId),
        context: track.entryId,
      })
  project.scenes.forEach((scene, i) => {
    const owner = scene.id
    record(
      "scene",
      owner,
      scene.title,
      scene.assetIds,
      [sceneLabel(scene, i), scene.heading].filter(Boolean).join(" · "),
    )
    scene.blocks.forEach((block, j) => {
      for (const [locale, track] of Object.entries(block.meta?.voiceTracks ?? {})) {
        if (track.audioId)
          add(track.audioId, {
            ref: { kind: "cue", owner, id: block.id, locale },
            label: [scene.title, number(j), cast.get(block.speaker), locale].filter(Boolean).join(" · "),
            offset: 0,
          })
      }
      if (!block.timing?.audioId) return
      add(block.timing.audioId, {
        ref: { kind: "cue", owner, id: block.id },
        label: [scene.title, number(j), cast.get(block.speaker)].filter(Boolean).join(" · "),
        detail: block.text,
        offset: block.timing.offsetMs ?? 0,
        duration: block.timing.durationMs,
      })
    })
    scene.shots?.forEach((shot, j) =>
      shot.panels.forEach((panel, k) =>
        add(panel.imageId, {
          ref: { kind: "panel", owner, id: panel.id },
          context: shot.id,
          label: [number(j) + "." + number(k), sceneLabel(scene, i), scene.title, shot.title]
            .filter(Boolean)
            .join(" · "),
          detail: panel.action,
        }),
      ),
    )
  })
  return { uses, records }
}
export type AssetIndex = ReturnType<typeof assetIndex>
export function unlinked(index: AssetIndex, id: string) {
  const existing = new Set(index.uses.get(id)?.map((row) => refKey(row.ref)))
  return index.records.filter((row) => !existing.has(refKey(row.ref)))
}

export type AssetFilter = "all" | "image" | "audio" | "document" | "unused" | LinkKind
// Session-only location. File IDs remain distinct even when the bytes match.
// Resolve the page again after switching editors or changing revisions.
export type UsagePage = { assetId: string; query: string; offset: number }
export type AssetPlace = {
  focus: string
  query: string
  filter: AssetFilter
  detail: boolean
  outsideFilter?: boolean
  usage?: UsagePage
}

// A link edit, undo or other writer can shorten the list between visits.
export function usageOffset(offset: number, matches: number, step: number) {
  return Math.floor(Math.min(offset, Math.max(0, matches - 1)) / step) * step
}
export type AssetLocation = { current: AssetPlace | undefined }

export function filterAssets<T extends Asset>(
  assets: T[],
  index: AssetIndex | undefined,
  filter: AssetFilter,
  query: string,
) {
  const term = normalized(query.trim())
  return assets.filter((a) => {
    const uses = index?.uses.get(a.id) ?? []
    if ((filter === "image" || filter === "audio" || filter === "document") && assetKind(a.mime) !== filter) return false
    if (filter === "unused" && uses.length) return false
    if (filter in linkKinds && !uses.some((row) => row.ref.kind === filter)) return false
    return (
      !term ||
      [a.name, a.description, a.mime, a.id, a.hash].some((v) => normalized(v).includes(term)) ||
      uses.some((row) => usesText(row).includes(term))
    )
  })
}
