import { expect } from "@playwright/test"
import { makeScene, type Project } from "../src/model"

export function growCastProject(saved: Project) {
  const notes = []
  let seed = 943
  for (let i = saved.scenes.length; i < 519; i++) {
    const scene = makeScene("Late station " + i)
    scene.blocks[0].text = "Passing place " + i
    const after = scene.notes
    scene.notes = Array.from({ length: 1550 }, () => {
      seed = (seed * 48271) % 2147483647
      return seed.toString(16).padStart(8, "0") + " 港"
    }).join("")
    notes.push({ id: scene.id, before: scene.notes, after })
    saved.scenes.push(scene)
    saved.outline!.push({ type: "scene", id: scene.id })
  }
  expect(Buffer.byteLength(JSON.stringify(saved))).toBeGreaterThan(8 * 1024 * 1024)
  return notes
}
