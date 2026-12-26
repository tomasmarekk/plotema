import type { LineSource } from "./historyModel"
import type { Block } from "./model"

// Preview the affected current approvals. Rust repeats the check against the
// exact saved head inside the write transaction.
export function affectedApprovals(
  project: LineSource,
  id: string,
  replacement: string,
  locale: string,
  kind?: "block" | "choice",
) {
  const changes: {
    id: string
    status: boolean
    pickup: boolean
    locales: string[]
    kind: Block["kind"] | "choices"
    speaker: string
  }[] = []
  for (const scene of project.scenes) {
    const i = kind === "choice" ? -1 : scene.blocks.findIndex((b) => b.id === id)
    if (i < 0) {
      if (kind === "block") continue
      const choice = scene.choices.find((c) => c.id === id)
      if (!choice) continue
      const locales = locale
        ? [locale]
        : Object.entries(choice.translations ?? {})
            .filter(([, v]) => v.status === "final")
            .map(([tag]) => tag)
      if (locales.length)
        changes.push({ id, kind: "choices", speaker: "", status: false, pickup: false, locales })
      break
    }
    const line = scene.blocks[i]
    if (!locale && line.text === replacement) break
    const affected = [line]
    if (
      !locale &&
      line.kind === "parenthetical" &&
      line.text.trim() !== replacement.trim() &&
      scene.blocks[i + 1]?.kind === "dialogue"
    )
      affected.push(scene.blocks[i + 1])
    for (const b of affected) {
      const status = !locale && (b.meta?.status ?? scene.status) === "final"
      const pickup = locale
        ? b.meta?.voiceTracks?.[locale.toLowerCase()]?.voice === "recorded"
        : b.meta?.voice === "recorded" || Object.values(b.meta?.voiceTracks ?? {}).some((t) => t.voice === "recorded")
      const targets = b.meta?.translations ?? {}
      const locales = locale ? [locale] : Object.keys(targets).filter((l) => targets[l].status === "final")
      if (status || pickup || locales.length)
        changes.push({
          id: b.id,
          kind: b.kind,
          speaker: project.characters.find((c) => c.id === b.speaker)?.name ?? "",
          status,
          pickup,
          locales,
        })
    }
    break
  }
  return changes
}
