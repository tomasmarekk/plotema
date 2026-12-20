import test from "node:test"
import assert from "node:assert/strict"
import { readWorld } from "../src/scriptAtlasModel.ts"
import {
  continuityCall, continuityPatch, paragraphPage, savedContinuity, withParagraph,
} from "../src/scriptContinuityModel.ts"
import { knowledgeIndex } from "../src/knowledgeTrace.ts"
import { trackIndex } from "../src/worldReading.ts"

const id = "book"
const revision = 12
const identity = { id, revision }
const facts = [{ id: "key", initial: [], title: "Where", notes: "", events: [
  { id: "lost", blockId: "last", kind: "forget", characterId: "iris" },
] }]
const worldTracks = [{ id: "home", entryId: "key", states: [], title: "Home", events: [] }]
const empty = { facts: [], tracks: [], removeFacts: [], removeTracks: [] }
const page = {
  ...identity, total: 1, offset: 0,
  rows: [{ id: "door", title: "Door", blocks: [{ id: "last", text: "Later", lineIndex: 83 }], choices: [] }],
  catalog: {
    continuity: { facts, worldTracks, characters: [], locations: [], startSceneId: "door" },
    targets: [], protected: [], references: {}, updatedAt: 33, assets: [],
    world: { entries: [{ id: "key", name: "Key" }], templates: [] },
  },
}

test("time and proof requests carry only the changed declarations, including explicit deletion", async () => {
  const { project } = await readWorld(id, "Book", revision, "continuity", () => page, () => {})
  const base = savedContinuity(project)
  const check = (project) => continuityCall("knowledgeAt", { project, mode: "outline", blockId: "last" })
  const before = check(base)
  assert.deepEqual(before, { action: "scriptContinuityCheck", request: {
    ...identity, kind: "knowledgeAt", query: { project: empty, mode: "outline", blockId: "last" },
  } })
  const edit = { ...base, worldTracks: [], facts: [{ ...facts[0], initial: ["iris"] }] }
  assert.deepEqual(check(edit).request.query.project, {
    ...empty, facts: edit.facts, removeTracks: ["home"],
  })
  assert.deepEqual(check(base), before)
  const saved = savedContinuity({ ...edit, revision: 13 })
  assert.deepEqual(check(saved).request.query.project, empty)
  assert.equal(check(saved).request.revision, 13)
  assert.deepEqual(continuityPatch(saved, { ...saved, facts: [] }), { ...empty, removeFacts: ["key"] })
  assert.equal(check(project).action, "knowledgeAt")
  assert.equal(check(project).request.project, project)
  assert.equal(continuityCall("templateList", {}).action, "templateList")
})

test("sparse anchor indexes retain manuscript numbers and event order across both desks", async () => {
  const { project } = await readWorld(id, "Book", revision, "continuity", () => page, () => {})
  const selected = { scene: "door", block: { id: "first", lineIndex: 13, text: "Before" } }
  const next = withParagraph(project, selected)
  assert.equal(withParagraph(next, selected), next)
  assert.throws(() => withParagraph(next, { ...selected, scene: "gone" }), { code: "conflict" })
  assert.deepEqual(project.scenes[0].blocks.map((b) => b.id), ["last"])
  const events = [...facts[0].events, { id: "discover", blockId: "first", kind: "learn", characterId: "iris" }]
  const draft = { ...next, facts: [{ ...facts[0], events }], worldTracks: [{ ...worldTracks[0], events }] }
  assert.deepEqual(knowledgeIndex(draft).facts[0].entries.map((r) => r.anchor.line), [14, 84])
  assert.deepEqual(trackIndex(draft).tracks[0].rows.map((r) => r.anchor.line), [14, 84])
})

test("continuity pages reject another mode, snapshot or mixed row shape", async () => {
  for (const bad of [{ revision: 11 }, { catalog: { ...page.catalog, atlas: {} } },
    { catalog: { ...page.catalog, continuity: undefined } }, { rows: [{ kind: "scene", target: "door" }] }]) {
    await assert.rejects(readWorld(id, "Book", revision, "continuity", () => ({ ...page, ...bad }), () => {}))
  }
})

test("paragraph search skips empty slices and refuses stale or nonadvancing responses", async () => {
  const step = (rows, next) => ({ ...identity, rows, next })
  const seen = []
  const page = await paragraphPage(identity, (cursor) => {
    seen.push(cursor)
    return cursor ? step(["door"], [128, 65]) : step([], [128, 0])
  })
  assert.deepEqual(seen, [undefined, [128, 0]])
  assert.deepEqual(page.rows, ["door"])
  for (const next of [[1, 0], [1, 3], [0, 100], [3, -1], [1, 1.1]]) {
    await assert.rejects(paragraphPage(identity, () => step([], next), [1, 3]), { code: "invalid" })
  }
  await assert.rejects(paragraphPage(identity, () => ({ ...page, revision: 13 })), { code: "conflict" })
})
