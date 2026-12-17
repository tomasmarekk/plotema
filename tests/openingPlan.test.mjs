import assert from "node:assert/strict"
import test from "node:test"
import catalog from "../src/messages.json" with { type: "json" }
import { starter } from "../src/projectTemplates.ts"
import { assignScenes, copyDraftLinks, draftScenes, populateDraft, sceneCredits } from "../src/openingPlan.ts"

const t = (key) => catalog.ui[key].en
const rows = (key, values = {}, first = "") => draftScenes(starter(key, t, values), "starter:" + key, first)
function profile(id, kind = "character") {
  return { id, kind, name: id, description: "notes", role: "guide", color: "#9ab9fc", links: new Set() }
}

test("resizing starters keeps scenes in the right chapter or path, including a moving hub exit", () => {
  const novel = rows("novel", { perChapter: 2 }, "Draft")
  const longer = rows("novel", { perChapter: 4 }, "Revision")
  assert.equal(novel[0].key, longer[0].key)
  assert.equal(longer[0].title, "Revision")
  assert.equal(novel[2].key, longer[4].key)
  assert.notEqual(novel[2].key, longer[2].key)
  assert.notEqual(novel[0].key, rows("blank")[0].key)
  assert.equal(rows("hub").at(-1).key, rows("hub", { topics: 24 }).at(-1).key)
  assert.equal(rows("fork")[3].key, rows("fork", { routes: 8 })[9].key)
  const full = rows("novel", { chapters: 100, perChapter: 20 })
  assert.equal(new Set(full.map(({ key }) => key)).size, 2000)
})

test("only one setting per scene, independent of silent roles, search pages and inactive drafts", () => {
  const scenes = rows("series", { episodes: 52 })
  const other = rows("film")
  const cast = [profile("jo"), profile("ren"), profile("gate", "location"), profile("loft", "location")]
  const draft = assignScenes(cast, cast[2], [...scenes, ...other], true)
  const moves = assignScenes(draft, draft[3], scenes.slice(1), true)
  const credits = assignScenes(moves, moves[0], scenes, true)
  const cut = assignScenes(credits, credits[0], scenes.slice(-1), false)
  assert.equal(draft[2].links.size, 268)
  assert.equal(cast[2].links.size, 0)
  assert.deepEqual([...sceneCredits(cut, scenes).counts.values()], [259, 0, 1, 259])
  assert.deepEqual([...sceneCredits(cut, other).counts.values()], [0, 0, 8, 0])
  const project = {
    scenes: scenes.map(({ index }) => ({ id: String(index), blocks: [{ kind: "action" }] })),
    characters: [],
  }
  const saved = populateDraft(project, cut, scenes)
  assert.deepEqual(
    saved.characters.map((x) => x.name),
    ["jo", "ren"],
  )
  assert.deepEqual(saved.characters[0].profile, { role: "guide" })
  assert.deepEqual(saved.locations[0], { id: "gate", name: "gate", description: "notes" })
  assert.deepEqual(saved.scenes[0], { ...project.scenes[0], castIds: ["jo"], locationId: "gate" })
  assert.deepEqual(saved.scenes.at(-1), { ...project.scenes.at(-1), locationId: "loft" })
  assert.throws(() => populateDraft(project, cut, other), { code: "invalid" })
  assert.equal(populateDraft(project, [], scenes), project)
})

test("repeated titles, saved copies and later versions stay independent", () => {
  const scene = { type: "scene", title: "Overture" }
  const structure = { outline: [scene, scene] }
  const original = draftScenes(structure, "file:abc", "")
  const copy = draftScenes(structure, "library:abc:1", "")
  const replacement = draftScenes(structure, "library:abc:2", "")
  const jo = profile("jo")
  const draft = assignScenes([jo], jo, [original[1]], true)
  const copied = copyDraftLinks(draft, original, copy)
  assert.deepEqual([...copied[0].links], [original[1].key, copy[1].key])
  assert.equal(sceneCredits(copied, replacement).counts.get("jo"), 0)
  assert.equal(draft[0].links.size, 1)
})
