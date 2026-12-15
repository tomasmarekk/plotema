import test from "node:test"
import assert from "node:assert/strict"
import { example } from "../src/example.ts"
import { indexCast, actorBrief } from "../src/castModel.ts"
import {
  currentTurn,
  effective,
  castPairs,
  orderedTurns,
  sceneOrder,
  relationshipsCsv,
} from "../src/relationshipModel.ts"
import { removeScene } from "../src/model.ts"
import { projectChanges } from "../src/projectChanges.ts"
import { mergeContext } from "../src/mergeContext.ts"

const t = (key) => key
const trail = (...ids) => new Map(ids.map((id, i) => [id, i]))

test("playback follows last visits on that route, and rewinding restores the initial relationship", () => {
  const link = example().relationships[0]
  const order = trail("watch", "answer", "log", "stairs")
  assert.equal(currentTurn(link, order, 0), undefined)
  assert.equal(currentTurn(link, order, 1).tone, "warm")
  assert.equal(currentTurn(link, order, 3).tone, "tense")
  assert.equal(currentTurn(link, trail("watch", "answer", "stairs")).id, "answer-trust")
  assert.equal(currentTurn(link, trail("answer", "log", "stairs", "answer")).id, "answer-trust")
  const withoutTone = { ...link.turns[1], tone: undefined }
  const updated = effective(link, withoutTone)
  assert.equal(updated.id, link.id)
  assert.equal(updated.tone, undefined)
  assert.equal(updated.description, withoutTone.description)
  assert.equal(effective(link), link)
})

test("removing a scene retains its text as a draft and ordering follows the manuscript", () => {
  const original = example()
  const next = removeScene(original, "answer")
  const link = next.relationships[0]
  const draft = link.turns[0]
  assert.equal(draft.sceneId, undefined)
  assert.equal(draft.description, original.relationships[0].turns[0].description)
  assert.equal(original.relationships[0].turns[0].sceneId, "answer")
  assert.equal(currentTurn(link, trail("watch", "answer")), undefined)
  assert.deepEqual(
    orderedTurns(link, sceneOrder(next.scenes.toReversed())).map((t) => t.sceneId),
    ["dawn", "reef", "log", undefined],
  )
  const changes = projectChanges(original, next, t).filter((r) => r.name.startsWith("relTurn"))
  assert.equal(changes.length, 1)
  assert.match(changes[0].name, /Mara Vale → Eli Ward.*A Familiar Voice → relUnplaced.*Believes him/)
  assert.doesNotMatch(changes[0].name, /bus fare/)
})

test("pair index counts distinct shared scenes including listeners and silent players, plus off-page links", () => {
  const p = example()
  const [watch] = p.scenes
  watch.castIds = ["ida", "eli", "mara"]
  watch.blocks.forEach((b) => {
    if (b.speaker === "mara") b.speaker = "eli"
  })
  p.characters.push({ id: "other", name: "Nia", color: "#989898", description: "" })
  p.relationships = [{ id: "mentor", from: "other", to: "mara", label: "mentor", description: "" }]
  const rows = castPairs(p, indexCast(p.scenes), "mara")
  assert.deepEqual(
    rows.map((x) => x.character.id),
    ["other", "ida", "eli"],
  )
  assert.equal(rows[0].shared, 0)
  assert.equal(rows[0].links[0].id, "mentor")
  assert.equal(rows[2].links.length, 0)
  assert.equal(rows[2].shared, 2)
  assert.equal(rows[2].appearances[0].scene.id, "watch")
})

test("history CSV quotes spreadsheet formulas, includes stable IDs and never adds private profile data", () => {
  const p = example()
  const link = p.relationships[0]
  link.turns[0].label = "  =A1"
  link.turns[0].description = 'Two "short" words\nAnother line'
  p.characters[0].name = "@Mara"
  p.characters[0].profile.notes = "Private note"
  const csv = relationshipsCsv(p, t)
  assert.ok(csv.startsWith("\ufeff"))
  assert.ok(
    csv.includes(
      `"siblings","mara","'@Mara","eli","Eli Ward","answer-trust","answer","2","02 · A Familiar Voice","'  =A1","relWarm","Two ""short"" words\nAnother line"`,
    ),
  )
  assert.ok(!csv.includes("Private note"))
  const brief = actorBrief(p.characters[0], [], new Set(["description", "relationships", "turns"]), t)
  assert.ok(!brief.includes("Another line"))
})

test("merge labels name each relationship turn and resolve colliding placements to readable scenes", () => {
  const p = example()
  const show = mergeContext(p, p, p, t)
  const conflict = (suffix, local) =>
    show({
      id: "change",
      path: ["relationships", "siblings", "turns", ...suffix],
      kind: "value",
      editable: false,
      base: null,
      local,
      latest: null,
    })
  const placed = conflict(["$placement"], [{ id: "log-doubt", sceneId: "stairs" }, { id: "answer-trust" }])
  assert.equal(placed.field, "relPlacement")
  assert.match(placed.local, /Suspects a trap.*Footsteps Below.*Believes him.*relUnplaced/)
  const tone = conflict(["answer-trust", "tone"], "warm")
  assert.equal(tone.field, "relTone")
  assert.equal(tone.local, "relWarm")
  assert.match(tone.title, /Mara Vale.*Eli Ward/)
  assert.match(tone.subtitle, /Believes him/)
})
