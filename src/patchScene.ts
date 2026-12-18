import type { Project, Scene } from "./model.ts"
import { detachBeatTargets } from "./beatAnchors.ts"
import { detachTrackBlocks } from "./worldTrackModel.ts"
import { detachFactBlocks } from "./knowledgeModel.ts"

// Both writing panes must retire exactly the same anchors when a paragraph
// disappears. Keep the scene change and all detachments in one undo step.
export function patchScene(project: Project, scene: Scene, patch: Partial<Scene>) {
  let next = project
  if (
    patch.blocks &&
    (project.facts?.length || project.worldTracks?.length || project.storylines?.length) &&
    (patch.blocks.length < scene.blocks.length ||
      patch.blocks.some((b, i) => scene.blocks[i] && scene.blocks[i].id !== b.id))
  ) {
    const removed = new Set(scene.blocks.map((b) => b.id))
    for (const b of patch.blocks) removed.delete(b.id)
    next = detachBeatTargets(detachTrackBlocks(detachFactBlocks(project, removed), removed), "line", removed)
  }
  return { ...next, scenes: project.scenes.map((s) => (s === scene ? { ...s, ...patch } : s)) }
}
