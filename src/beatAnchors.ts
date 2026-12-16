import type { Translate } from "./i18n"
import type { Beat, Project, Scene } from "./model"
import { dualLayout } from "./dualDialogue.ts"

type Anchor = NonNullable<Beat["anchor"]>

export function anchoredNames(project: Project, kind: Anchor["kind"], ids: ReadonlySet<string>) {
  return (project.storylines ?? []).flatMap((story) =>
    story.beats
      .filter((b) => b.anchor?.kind === kind && ids.has(b.anchor.id))
      .map((b) => b.title + " · " + story.title),
  )
}

export function unplaceBeat(beat: Beat): Beat {
  const next = { ...beat, sceneId: undefined }
  delete next.anchor
  return next
}

export function detachBeatTargets(project: Project, kind: Anchor["kind"], ids: ReadonlySet<string>): Project {
  if (!project.storylines?.length || !ids.size) return project
  const affected = (b: Beat) => b.anchor?.kind === kind && ids.has(b.anchor.id)
  let changed = false
  const storylines = project.storylines.map((s) => {
    if (!s.beats.some(affected)) return s
    changed = true
    return {
      ...s,
      beats: s.beats.map((b) => (affected(b) ? unplaceBeat(b) : b)),
    }
  })
  return changed ? { ...project, storylines } : project
}

export function incomingChoices(project: Project, scene: string) {
  const ids = new Set<string>()
  for (const s of project.scenes) for (const c of s.choices) if (c.target === scene) ids.add(c.id)
  return ids
}

export function lostBeatNames(project: Project, scene: string) {
  const incoming = incomingChoices(project, scene)
  return (project.storylines ?? []).flatMap((story) =>
    story.beats
      .filter((b) => b.sceneId === scene || (b.anchor?.kind === "choice" && incoming.has(b.anchor.id)))
      .map((b) => b.title + " · " + story.title),
  )
}

export function beatOptions(scene: Scene, cast: Map<string, string>, t: Translate) {
  return [
    ...scene.blocks.map((b, i) => ({
      anchor: { kind: "line" as const, id: b.id },
      label: [t("line") + " " + (i + 1), cast.get(b.speaker)].filter(Boolean).join(" · "),
      detail: b.text.trim().slice(0, 200),
    })),
    ...scene.choices.map((c, i) => ({
      anchor: { kind: "choice" as const, id: c.id },
      label: t("objChoice") + " " + (i + 1),
      detail: c.label.trim().slice(0, 200) || t("continue"),
    })),
  ]
}

export function beatCaptions(project: Project, t: Translate) {
  const wanted = new Set<string>()
  for (const s of project.storylines ?? [])
    for (const b of s.beats) if (b.anchor && b.sceneId) wanted.add(b.sceneId)
  const captions = new Map<string, string>()
  if (!wanted.size) return captions
  const cast = new Map(project.characters.map((c) => [c.id, c.name]))
  for (const s of project.scenes) {
    if (!wanted.has(s.id)) continue
    for (const { anchor, label, detail } of beatOptions(s, cast, t))
      captions.set(anchorKey(anchor), [label, detail].filter(Boolean).join(" · "))
  }
  return captions
}

export function anchorKey(a?: Anchor) {
  return a ? a.kind + ":" + a.id : "+"
}

// Rank only moments on the same visit. An exit never predates a paragraph.
// Across storylines, a paragraph position can supply an otherwise missing order.
export function setupTiming(scene: Scene, target: Beat) {
  const lines = new Map(scene.blocks.map((b, i) => [b.id, i]))
  const dual = scene.blocks.some((b) => b.dualWith) ? dualLayout(scene.blocks).paired : []
  return (source: Beat, same: boolean, ordered: boolean) => {
    if (source.sceneId !== scene.id || target.sceneId !== scene.id) return
    const a = source.anchor,
      b = target.anchor
    if (a?.kind === "choice" && (b?.kind !== "choice" || a.id !== b.id)) return "baReturn" as const
    if (b?.kind === "choice" && a?.kind !== "choice") return
    if (a?.kind === "line" && b?.kind === "line" && a.id !== b.id) {
      const left = lines.get(a.id),
        right = lines.get(b.id)
      if (left === undefined || right === undefined) return
      const pair = dual[left]
      if (pair && pair === dual[right] && left < pair.mid !== right < pair.mid) return "baParallel" as const
      if (left > right) return "peLater" as const
      return
    }
    if (!same) return "peShared" as const
    if (!ordered) return "peLater" as const
  }
}
