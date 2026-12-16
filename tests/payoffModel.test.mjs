import test from "node:test"
import assert from "node:assert/strict"
import {
  circularSetups,
  dependentPayoffs,
  payoffCount,
  setPayoff,
  setupLinks,
  setupStories,
} from "../src/payoffModel.ts"
import { removeStoryline, setBeat, setStoryline } from "../src/storylineBoard.ts"

const rule = (...setups) => ({ setups, mode: "all", required: true })
const beat = (id, sceneId) => ({ id, title: id, sceneId, description: "", status: "draft" })
const story = (beats) => ({
  id: "ferry",
  title: "Ferry",
  summary: "",
  color: "#ccab80",
  status: "draft",
  beats,
})

test("setups stay in beat order within one scene, including unplaced and later beats", () => {
  const arc = story([beat("letter"), beat("seal", "cabin"), beat("open", "cabin"), beat("clue", "cabin")])
  const project = { storylines: [arc] }
  const changed = setPayoff(project, arc, "open", {
    setups: ["clue", "letter", "seal"],
    mode: "any",
    required: false,
  })
  assert.deepEqual(changed.beats[2].payoff, {
    setups: ["letter", "seal", "clue"],
    mode: "any",
    required: false,
  })
  assert.equal(arc.beats[2].payoff, undefined)
  assert.strictEqual(changed.beats[1], arc.beats[1])
  assert.deepEqual(setPayoff(project, changed, "open"), arc)
})

test("setup IDs must be distinct, correctly scoped and limited to 16", () => {
  const ids = Array.from({ length: 17 }, (_, i) => "s" + i)
  const arc = story([beat("end"), ...ids.map((id) => beat(id))])
  const project = { storylines: [arc, { ...story([beat("other")]), id: "route" }] }
  for (const setups of [[], ["s0", "s0"], ["other"], ["ghost"], ["s3", "end"], ids]) {
    assert.equal(setPayoff(project, arc, "end", rule(...setups)), undefined)
  }
  assert.equal(setPayoff(project, arc, "missing", rule("s1")), undefined)
  assert.deepEqual(
    setPayoff(project, arc, "end", rule(...ids.slice(0, 16))).beats[0].payoff.setups,
    ids.slice(0, 16),
  )
})

test("dependencies reject direct and transitive cycles, also through any-of branches", () => {
  const arc = story([
    beat("a"),
    { ...beat("b"), payoff: rule("a") },
    { ...beat("c"), payoff: rule("a") },
    { ...beat("d"), payoff: { ...rule("b", "c", "free"), mode: "any" } },
    { ...beat("e"), payoff: rule("d") },
    beat("free"),
  ])
  const project = { storylines: [arc] }
  const blocked = circularSetups([arc], "a")
  assert.deepEqual(blocked, new Set(["a", "b", "c", "d", "e"]))
  for (const id of blocked) assert.equal(setPayoff(project, arc, "a", rule("free", id)), undefined)
  assert.deepEqual(setPayoff(project, arc, "a", rule("free")).beats[0].payoff, rule("free"))
  assert.deepEqual(
    dependentPayoffs(arc, new Set(["a"])).map((b) => b.id),
    ["b", "c"],
  )
})

test("deleting a setup prunes only affected references and clears a rule losing its final setup", () => {
  const arc = story([
    beat("a"),
    beat("b"),
    { ...beat("c"), payoff: rule("a") },
    { ...beat("d"), payoff: { setups: ["b", "a"], mode: "any", required: false } },
    { ...beat("e"), payoff: rule("c") },
  ])
  const other = { ...story([beat("f")]), id: "other" }
  const project = { storylines: [arc, other] }
  const next = setStoryline(project, { ...arc, beats: arc.beats.slice(1) })
  assert.deepEqual(next.storylines[0].beats, [
    beat("b"),
    beat("c"),
    { ...beat("d"), payoff: { setups: ["b"], mode: "any", required: false } },
    arc.beats[4],
  ])
  assert.strictEqual(next.storylines[1], other)
  assert.deepEqual(arc.beats[2].payoff, rule("a"))
  assert.deepEqual(arc.beats[3].payoff.setups, ["b", "a"])
})

test("storyline bindings survive reordering and prevent stale references and cross-story cycles", () => {
  const arc = story([beat("seal"), beat("open")])
  const trail = { ...story([beat("letter"), beat("ink")]), id: "trail" }
  const p = { storylines: [trail, arc] }
  const links = setupLinks(setupStories(p, arc), new Set(["ink", "seal", "letter"]))
  assert.deepEqual(links, { setups: ["seal", "letter", "ink"], origins: { letter: "trail", ink: "trail" } })
  const payoff = { ...rule(), ...links, mode: "any" }
  for (const origins of [
    {},
    { ink: "trail" },
    { ...links.origins, letter: "ferry" },
    { ...links.origins, other: "trail" },
  ])
    assert.equal(setPayoff(p, arc, "open", { ...payoff, origins }), undefined)
  const edited = setPayoff(p, arc, "open", payoff)
  const changed = setStoryline(p, edited)
  assert.deepEqual(edited.beats[1].payoff, payoff)
  assert.deepEqual(circularSetups(changed.storylines, "letter"), new Set(["letter", "open"]))
  assert.equal(
    setPayoff(changed, trail, "letter", { ...rule("open"), origins: { open: "ferry" } }),
    undefined,
  )
  const pruned = setStoryline(changed, { ...trail, beats: trail.beats.slice(1) })
  assert.deepEqual(pruned.storylines[1].beats[1].payoff, {
    ...payoff,
    setups: ["seal", "ink"],
    origins: { ink: "trail" },
  })
  const removed = removeStoryline({ ...changed, scenes: [] }, "trail")
  assert.deepEqual(removed.storylines[0].beats[1].payoff, { ...rule("seal"), mode: "any" })
  assert.deepEqual(changed.storylines[1].beats[1].payoff, payoff)
})

test("moving or detaching a beat preserves its own rule and the rules using it", () => {
  const arc = story([
    beat("a"),
    { ...beat("b", "cabin"), payoff: rule("a") },
    { ...beat("c"), payoff: rule("b") },
  ])
  const moved = setBeat(arc, { ...arc.beats[1], sceneId: undefined }, 1)
  const next = setStoryline({ storylines: [arc] }, moved).storylines[0]
  assert.deepEqual(
    next.beats.map((b) => b.id),
    ["b", "a", "c"],
  )
  assert.deepEqual(next.beats[0].payoff, rule("a"))
  assert.deepEqual(next.beats[2].payoff, rule("b"))
})

test("the project cap blocks new rules while allowing edits and removals on a long dependency chain", () => {
  const chain = story([
    beat("0"),
    ...Array.from({ length: 1000 }, (_, i) => ({ ...beat(String(i + 1)), payoff: rule(String(i)) })),
  ])
  const arc = { ...story([beat("letter"), beat("open")]), id: "other" }
  const project = { storylines: [arc, chain] }
  assert.equal(payoffCount(project), 1000)
  assert.equal(circularSetups([chain], "0").size, 1001)
  assert.equal(setPayoff(project, arc, "open", rule("letter")), undefined)
  assert.deepEqual(setPayoff(project, chain, "1000", rule("0")).beats.at(-1).payoff, rule("0"))
  const reduced = setStoryline(project, setPayoff(project, chain, "1"))
  assert.equal(payoffCount(reduced), 999)
  assert.deepEqual(setPayoff(reduced, arc, "open", rule("letter")).beats[1].payoff, rule("letter"))
})
