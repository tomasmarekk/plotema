import test from "node:test"
import assert from "node:assert/strict"
import { makeChoice, makeProject, makeScene, removeScene, sceneDependents } from "../src/model.ts"
import { example } from "../src/example.ts"
import { pathToScene, sceneLimit, outlineTree } from "../src/outline.ts"
import {
  addReturn,
  addTopics,
  allowGroup,
  blankTopic,
  conversationPatch,
  draftIssue,
  incoming,
  removeTopic,
  returns,
  setOnce,
} from "../src/conversations.ts"

const topic = (prompt, reply, speaker = "") => ({ ...blankTopic(speaker), prompt, reply })
function draft() {
  const first = topic("Whose coat?", "The keeper’s.")
  const second = {
    ...topic("Where is she?", "Halfway up the stairs."),
    once: false,
    after: first.id,
    title: "Stairwell",
  }
  return {
    items: [first, second],
    wrap: true,
    group: "At the lock",
    exit: "new",
    exitLabel: "Leave",
    exitTitle: "Dawn",
    returnLabel: "More",
    exitScene: "",
  }
}

test("insert grouped replies beside a nested scene and preserve stable IDs and original exits", () => {
  const p = example()
  const old = structuredClone(p)
  const d = draft()
  d.items[0].speaker = p.characters[0].id
  const next = addTopics(p, p.scenes[0], d)
  assert.notEqual(next, p)
  assert.deepEqual(p, old)
  const [hub, first, second, end] = next.scenes
  assert.deepEqual(next.scenes.slice(4), p.scenes.slice(1))
  assert.deepEqual(hub.choices.slice(2, -1), p.scenes[0].choices)
  assert.equal(hub.choices[0].once, true)
  assert.equal(hub.choices[0].target, first.id)
  assert.equal(hub.choices[1].once, undefined)
  assert.deepEqual(hub.choices[1].prior, { mode: "all", tests: [{ choice: d.items[0].id, taken: true }] })
  assert.equal(first.blocks[0].kind, "dialogue")
  assert.equal(first.blocks[0].speaker, p.characters[0].id)
  assert.equal(first.title, d.items[0].prompt)
  assert.equal(second.blocks[0].kind, "action")
  assert.equal(second.title, "Stairwell")
  assert.equal(end.title, "Dawn")
  assert.equal(hub.choices.at(-1).target, end.id)
  const parents = pathToScene(next.outline, first.id)
  assert.equal(parents.at(-1).kind, "conversation")
  assert.deepEqual(parents.slice(0, -1), pathToScene(next.outline, end.id))
  assert.deepEqual(parents, pathToScene(next.outline, second.id))
  const graph = incoming(next)
  assert.equal(graph.users.get(hub.choices[0].id)[0].choice, hub.choices[1])
  assert.equal(returns(graph, hub).kind(hub.choices[1]), "direct")
})

test("a draft with an existing exit preserves flat sections without introducing extra structure", () => {
  const p = makeProject("Winter", "North")
  const hub = p.scenes[0],
    end = makeScene("South")
  hub.section = "Gate"
  p.scenes.push(end)
  const d = { ...draft(), wrap: false, exit: "existing", exitScene: end.id }
  assert.equal(draftIssue(p, hub, d), undefined)
  const next = addTopics(p, hub, d)
  assert.equal(next.scenes.length, 4)
  assert.equal(next.outline, undefined)
  assert.equal(next.scenes[1].section, "Gate")
  assert.equal(next.scenes[0].choices.at(-1).target, end.id)
  const before = next.scenes[0].choices
  const bulk = setOnce(next, next.scenes[0], new Set([before[1].id]), true)
  assert.equal(bulk.scenes[0].choices[0], before[0])
  assert.equal(bulk.scenes[0].choices[1].once, true)
  assert.equal(bulk.scenes[0].choices[1].prior, before[1].prior)
  assert.equal(bulk.scenes[0].choices[2], before[2])
  assert.equal(setOnce(bulk, bulk.scenes[0], new Set([before[1].id]), true), bulk)
})

test("reject forward or missing references, duplicate questions, bad cast, excessive depth and overlong UTF-8 lines without a partial insertion", () => {
  const p = makeProject("Winter", "North")
  const hub = p.scenes[0],
    d = draft()
  const [a, b] = d.items
  for (const invalid of [
    { ...d, items: [b, a] },
    { ...d, items: [{ ...a, speaker: "missing" }] },
    { ...d, items: [a, { ...b, prompt: "  WHOSE COAT? " }] },
    { ...d, exitLabel: a.prompt },
    { ...d, items: [{ ...a, reply: "🌊".repeat(2049) }] },
    { ...d, returnLabel: "broken\nline" },
    { ...d, exit: "existing", exitScene: hub.id },
    { ...d, items: [a, { ...b, id: a.id }] },
  ]) {
    assert.ok(draftIssue(p, hub, invalid))
    assert.equal(addTopics(p, hub, invalid), p)
  }
  assert.equal(removeTopic(d.items, a.id)[0].after, "")
  let nodes = outlineTree(p)
  for (let i = 0; i < 12; i++)
    nodes = [{ type: "group", kind: "act", title: "Level", id: "a" + i, summary: "", children: nodes }]
  const deep = { ...p, outline: nodes }
  assert.equal(allowGroup(deep, hub), false)
  assert.equal(addTopics(deep, hub, d), deep)
  assert.equal(addTopics(deep, hub, { ...d, wrap: false }).scenes.length, 4)
  assert.equal(draftIssue({ ...p, scenes: Array(sceneLimit).fill(hub) }, hub, d), "chMax")
})

test("cycles and shared replies pick the shortest structural return and never imply an unconditional exit", () => {
  const p = makeProject("Paper", "Door"),
    h = p.scenes[0]
  const one = makeScene("One"),
    two = makeScene("Two"),
    three = makeScene("Three"),
    end = makeScene("End")
  p.scenes.push(one, two, three, end)
  h.choices = [makeChoice(one.id), makeChoice(h.id), { ...makeChoice(end.id), once: true }]
  one.choices = [makeChoice(two.id), makeChoice(three.id)]
  two.choices = [makeChoice(one.id), makeChoice(three.id)]
  three.choices = [makeChoice(h.id, "If allowed", "", "known")]
  const index = incoming(p),
    r = returns(index, h)
  assert.deepEqual(
    r.path(h.choices[0]).map((e) => e.scene),
    [one, three],
  )
  assert.deepEqual(h.choices.map(r.kind), ["route", "self", "leaves"])
  assert.equal(r.hasExit, false)
  assert.equal(index.to.get(three.id).length, 2)
  const next = addReturn(p, one, h, "Direct")
  const chosen = returns(incoming(next), h)
  assert.equal(chosen.kind(h.choices[0]), "direct")
  assert.equal(addReturn(next, next.scenes[1], h, "Again"), next)
  assert.equal(addReturn(p, h, h, "Loop"), p)
  assert.equal(addReturn(p, end, h, "  "), p)
})

test("scene deletion guards prior references to removed incoming and outgoing choices, ignoring owners that are themselves removed", () => {
  const p = makeProject("Paper", "Gate"),
    h = p.scenes[0]
  const a = makeScene("First"),
    b = makeScene("Next")
  p.scenes.push(a, b)
  const enter = makeChoice(a.id),
    leave = makeChoice(h.id)
  const conditioned = (target, c) => ({
    ...makeChoice(target),
    prior: { mode: "all", tests: [{ choice: c.id, taken: false }] },
  })
  h.choices = [enter, conditioned(b.id, leave)]
  a.choices = [leave, conditioned(b.id, enter)]
  b.choices = [conditioned(h.id, enter)]
  assert.deepEqual(
    sceneDependents(p, a.id).map((e) => e.choice),
    [h.choices[1], b.choices[0]],
  )
  assert.equal(removeScene(p, a.id), p)
  b.choices = []
  h.choices = [enter]
  const next = removeScene(p, a.id)
  assert.deepEqual(
    next.scenes.map((s) => s.id),
    [h.id, b.id],
  )
  assert.deepEqual(next.scenes[0].choices, [])
})

test("index a 10,000-scene loop iteratively and materialize only the requested return path", () => {
  const p = makeProject("Paper", "Gate")
  p.scenes = Array.from({ length: sceneLimit }, (_, i) => ({
    id: String(i),
    choices: [{ ...makeChoice(String((i + 1) % sceneLimit)), id: "q" + i }],
  }))
  const hub = p.scenes[0],
    r = returns(incoming(p), hub)
  assert.equal(r.kind(hub.choices[0]), "route")
  assert.equal(r.path(hub.choices[0]).length, sceneLimit - 1)
  assert.equal(r.hasExit, false)
})

test("paged menu writes carry stable IDs and new lines without copying existing scene excerpts", () => {
  const p = makeProject("Night train", "Waiting room")
  p.paged = true
  const existing = makeScene("Arrivals")
  p.scenes.push(existing)
  const hub = p.scenes[0]
  hub.blocks[0].text = "An incomplete excerpt."
  const choice = makeChoice(existing.id, "Leave the station")
  hub.choices = [choice]
  const next = addTopics(p, hub, draft())
  const { conversation } = conversationPatch(p, next)
  assert.deepEqual(conversation.menu[2], { keep: { id: choice.id, once: false } })
  assert.equal(conversation.group.title, "At the lock")
  assert.equal(conversation.replies.length, 3)
  assert.equal(conversation.replies[0].back.label, "More")
  assert.equal(conversation.replies[2].back, undefined)
  assert.equal(JSON.stringify(conversation).includes("An incomplete excerpt."), false)
  const once = setOnce(p, hub, new Set([choice.id]), true)
  assert.deepEqual(conversationPatch(p, once).conversation.menu, [{ keep: { id: choice.id, once: true } }])
  const back = addReturn(p, existing, hub, "Wait")
  assert.equal(conversationPatch(p, back).conversation.sceneId, existing.id)
  assert.throws(() => conversationPatch(p, p))
  hub.sourceBlockCount = 399999
  assert.equal(draftIssue(p, hub, draft()), "chMax")
})
