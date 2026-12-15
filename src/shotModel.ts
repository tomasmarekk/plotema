import type { Panel, Project, Scene, Shot } from "./model.ts"
import { panelLimit, shotLimit, validSpan, withShots } from "./pictureTrack.ts"
import type { TimingCue } from "./timing.ts"

export type EditMode = "create" | "append" | "edit"
export type ShotFields = Omit<Shot, "panels">
export const castLimit = 64

const encoder = new TextEncoder()
const identifier = (id: string) => /^[a-zA-Z0-9._-]{1,128}$/.test(id)

export function shotText(value: string, multiline = false): boolean {
  const check = multiline ? value.replace(/[\t\n\r]/g, "") : value
  return !/\p{Cc}/u.test(check) && encoder.encode(value).length <= (multiline ? 4096 : 256)
}

export function shotNumber(raw: string): number {
  return /^\d+$/.test(raw) ? Number(raw) : NaN
}

export function setupMinutes(value: number): boolean {
  return Number.isInteger(value) && value >= 0 && value <= 9999
}

export function cueDuration(cue?: TimingCue): number | undefined {
  if (!cue) return
  const ms = cue.endMs - cue.startMs
  return validSpan(ms) ? ms : undefined
}

export function shotRoom(scene: Scene, mode: EditMode): boolean {
  if (mode === "edit") return true
  const shots = scene.shots ?? []
  if (mode === "create" && shots.length >= shotLimit) return false
  return shots.reduce((n, shot) => n + shot.panels.length, 0) < panelLimit
}

export function validShot(project: Project, shot: ShotFields, panel: Panel): boolean {
  const image = panel.imageId && project.assets?.find((a) => a.id === panel.imageId)
  return (
    identifier(shot.id) &&
    identifier(panel.id) &&
    shot.id !== panel.id &&
    [shot.title, shot.framing, shot.movement, shot.lens, shot.setup].every((field) => shotText(field)) &&
    shotText(shot.notes, true) &&
    shotText(panel.action, true) &&
    setupMinutes(shot.minutes) &&
    validSpan(panel.durationMs) &&
    shot.castIds.length <= castLimit &&
    new Set(shot.castIds).size === shot.castIds.length &&
    shot.castIds.every(identifier) &&
    (!panel.lineId || identifier(panel.lineId)) &&
    (!panel.imageId || identifier(panel.imageId)) &&
    (!image || image.mime.startsWith("image/"))
  )
}

// Edit by identity. If the editor has gone stale, never turn an edit into an
// insertion or replace the other panels with the copy from the open dialog.
export function savePanel(
  project: Project,
  sceneId: string,
  mode: EditMode,
  shot: ShotFields,
  panel: Panel,
): Project {
  const scene = project.scenes.find((s) => s.id === sceneId)
  if (!scene || !shotRoom(scene, mode) || !validShot(project, shot, panel)) return project
  const shots = scene.shots ?? []
  const taken = (id: string) => shots.some((s) => s.id === id || s.panels.some((p) => p.id === id))
  if (mode !== "edit" && taken(panel.id)) return project
  if (mode === "create") {
    if (taken(shot.id)) return project
    return withShots(project, scene, [...shots, { ...shot, panels: [panel] }])
  }
  const index = shots.findIndex((s) => s.id === shot.id)
  if (index < 0) return project
  const panels = shots[index].panels.slice()
  if (mode === "edit") {
    const position = panels.findIndex((p) => p.id === panel.id)
    if (position < 0) return project
    panels[position] = panel
  } else panels.push(panel)
  const next = shots.slice()
  next[index] = { ...shot, panels }
  return withShots(project, scene, next)
}
