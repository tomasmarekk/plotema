import test from "node:test"
import assert from "node:assert/strict"
import { mergeContext } from "../src/mergeContext.ts"
import { resultChanges } from "../src/mergeModel.ts"
import { makeProject, makeScene, makeChoice, splitScene } from "../src/model.ts"

const t = (key) => key
const conflict = (path, base, local, latest, kind = "value", editable = false) => ({
  id: "case",
  path,
  base,
  local,
  latest,
  kind,
  editable,
})
const line = ["scenes", "dock", "blocks", "reply"]
const choice = ["scenes", "dock", "choices", "go"]
function project() {
  const p = makeProject("The ferry", "Pier")
  const [dock] = p.scenes
  dock.id = "dock"
  dock.blocks = [
    { id: "call", kind: "dialogue", speaker: "actor", text: "Hello." },
    { id: "aside", kind: "parenthetical", speaker: "", text: "quietly" },
    { id: "reply", kind: "dialogue", speaker: "pilot", text: "Hear that?", meta: { listener: "actor" } },
    { id: "horn", kind: "action", speaker: "", text: "A horn sounds." },
  ]
  dock.choices = [
    {
      ...makeChoice("city", "Go ashore"),
      id: "go",
      logic: {
        mode: "all",
        tests: [{ variable: "fare", op: "eq", value: 1 }],
        effects: [{ variable: "lights", op: "toggle", value: 0 }],
      },
    },
  ]
  p.scenes.push({ ...makeScene("City"), id: "city" })
  p.outline = [
    {
      id: "act",
      type: "group",
      title: "Opening",
      kind: "act",
      summary: "",
      children: [
        {
          id: "port",
          type: "group",
          title: "Harbour",
          kind: "chapter",
          summary: "",
          children: [{ id: "dock", type: "scene" }],
        },
        { id: "city", type: "scene" },
      ],
    },
  ]
  p.characters = [
    { id: "actor", name: "Rae" },
    { id: "pilot", name: "Jules" },
  ]
  p.variables = [
    { id: "fare", name: "Fare", kind: "enum", options: ["Free", "Paid"], initial: 0 },
    { id: "lights", name: "Lights", kind: "switch", initial: 0 },
  ]
  return p
}

test("formatted wording stays editable as raw multiline text with side-specific UTF-16 spans", () => {
  const p = project()
  const local = { text: "🌊\nHear that?", emphasis: [{ start: 3, end: 7, italic: true }] }
  const base = { text: "Hear that?", emphasis: [{ start: 0, end: 4, bold: true }] }
  const latest = { text: "A quieter line." }
  const info = mergeContext(p, p, p, t)(conflict([...line, "text"], base, local, latest, "value", true))
  assert.equal(info.field, "text · emphasis")
  assert.equal(info.lineId, "reply")
  assert.equal(info.sceneId, "dock")
  assert.equal(info.base, base.text)
  assert.equal(info.local, local.text)
  assert.equal(info.latest, latest.text)
  assert.deepEqual(info.emphasis, { base: base.emphasis, local: local.emphasis, latest: undefined })
  const plain = mergeContext(p, p, p, t)(conflict([...line, "text"], "A", "B", "C", "value", true))
  assert.equal(plain.local, "B")
  assert.equal(plain.emphasis, undefined)
  const removed = mergeContext(
    p,
    p,
    p,
    t,
  )(conflict(line, base, null, { ...p.scenes[0].blocks[2], ...local }, "delete"))
  assert.equal(removed.latest.slice(0, local.text.length), local.text)
  assert.deepEqual(removed.emphasis.latest, local.emphasis)
  assert.match(removed.latest, /Jules/)
  assert.doesNotMatch(removed.latest, /italic|emphasis|\bstart\b/)
})

test("result review groups marks and wording while preserving independent changes", () => {
  const a = project()
  const b = structuredClone(a)
  const reply = b.scenes[0].blocks[2]
  reply.emphasis = []
  assert.deepEqual(resultChanges(a, b), [])
  reply.emphasis = [{ start: 0, end: 4, bold: true }]
  const [change] = resultChanges(a, b)
  assert.deepEqual(change.path, [...line, "text"])
  const style = mergeContext(a, a, b, t)(change)
  assert.equal(style.local, style.latest)
  assert.deepEqual(style.emphasis.latest, reply.emphasis)
  const c = structuredClone(b)
  c.scenes[0].blocks[2].emphasis = [{ bold: true, end: 4, start: 0, italic: false }]
  assert.deepEqual(resultChanges(b, c), [])
  reply.text = "You heard?"
  reply.meta.assignee = "Sam"
  const rows = resultChanges(a, b)
  assert.deepEqual(rows.map((c) => c.path.slice(4).join("/")).sort(), ["meta/assignee", "text"])
  const words = rows.find((c) => c.path.at(-1) === "text")
  assert.deepEqual(words.local, { text: "Hear that?" })
  assert.deepEqual(words.latest, { text: reply.text, emphasis: reply.emphasis })
})

function boardProject() {
  const p = project()
  p.assets = [
    { id: "frame-a", name: "Harbour light", mime: "image/png" },
    { id: "frame-b", name: "Distant light", mime: "image/png" },
  ]
  p.scenes[0].shots = [
    {
      id: "shot-id",
      title: "Listener",
      framing: "Profile",
      movement: "Track right",
      lens: "40 mm",
      setup: "Jetty",
      minutes: 0,
      notes: "Hold for sound.",
      castIds: ["actor"],
      panels: [
        { id: "panel-id", action: "A glint.", durationMs: 1350, imageId: "frame-a", lineId: "reply" },
        { id: "other-panel", action: "Rae turns.", durationMs: 650 },
      ],
    },
  ]
  return p
}

test("the complete cut is one decision with per-side camera, cue, cast, action and image context", () => {
  const base = boardProject()
  const local = structuredClone(base)
  const latest = structuredClone(base)
  local.scenes[0].shots[0].panels[0].durationMs = 1780
  local.scenes[0].shots[0].castIds.push("pilot")
  latest.scenes[0].shots[0].panels[0].imageId = "frame-b"
  latest.scenes[0].shots[0].panels.reverse()
  const path = ["scenes", "dock", "shots"]
  const changes = resultChanges(local, latest)
  assert.deepEqual(
    changes.map((c) => c.path),
    [path],
  )
  assert.equal(changes[0].editable, false)
  const show = mergeContext(base, local, latest, t)
  const view = show(conflict(path, base.scenes[0].shots, local.scenes[0].shots, latest.scenes[0].shots))
  assert.equal(view.field, "storyboard")
  assert.equal(view.sceneId, "dock")
  assert.match(view.title, /Pier/)
  assert.match(view.base, /Listener.*Profile.*Track right.*40 mm.*Jetty.*seMinutes · 0.*Rae.*Hold for sound/)
  assert.match(view.local, /Rae, Jules/)
  assert.match(view.local, /sePanel 1.*1780 ms.*A glint.*Harbour light.*tmCue 3.*Jules.*Hear that/)
  assert.match(view.latest, /sePanel 1.*Rae turns[\s\S]*sePanel 2.*1350 ms.*Distant light/)
  assert.doesNotMatch(view.local, /shot-id|panel-id|reply|frame-a/)
  assert.equal(view.baseAsset, base.assets[0])
  assert.equal(view.latestAsset, latest.assets[1])
  assert.match(
    show(conflict(["assets", "frame-a", "$references"], base.assets[0], local.assets[0], null, "dependency"))
      .local,
    /Pier.*seShot 1.*Listener.*sePanel 1.*A glint/,
  )
  assert.match(
    show(conflict(["scenes", "dock", "$references"], base.scenes[0], local.scenes[0], null, "dependency"))
      .local,
    /storyboard.*sbPanels 2/,
  )
})

test("splitting a scene retains the original storyboard and flags moved cues, absent cast and lost art", () => {
  const base = boardProject()
  const local = structuredClone(splitScene(base, "dock", "call", "The interruption"))
  assert.deepEqual(local.scenes[0].shots, base.scenes[0].shots)
  assert.equal(local.scenes[1].shots, undefined)
  assert.equal(local.scenes[1].blocks[1].id, "reply")
  local.assets = []
  local.characters = local.characters.filter((c) => c.id !== "actor")
  const view = mergeContext(
    base,
    local,
    base,
    t,
  )(conflict(["scenes", "dock", "shots"], base.scenes[0].shots, local.scenes[0].shots, null))
  for (const key of ["sbMissingImage", "sbMissingLine", "sbMissingCast"])
    assert.match(view.local, new RegExp(key))
  assert.doesNotMatch(view.local, /Hear that|frame-a|actor/)
  assert.equal(view.localAsset, undefined)
  assert.equal(view.latest, "")
})

test("local panel IDs and object key order do not imply moves or edits, empty tracks compare like absent ones", () => {
  const base = boardProject()
  base.scenes[1].shots = structuredClone(base.scenes[0].shots)
  const next = structuredClone(base)
  const shot = next.scenes[0].shots[0]
  shot.panels[0] = Object.fromEntries(Object.entries(shot.panels[0]).reverse())
  assert.deepEqual(resultChanges(base, next), [])
  next.scenes[1].shots = []
  const [change] = resultChanges(base, next)
  assert.deepEqual(change.path, ["scenes", "city", "shots"])
  assert.equal(change.latest, null)
  const empty = structuredClone(next)
  delete empty.scenes[1].shots
  assert.deepEqual(resultChanges(empty, next), [])
})

test("the cut comparison includes late edits in separate shots and bounds unchanged context", () => {
  const base = boardProject()
  const s = base.scenes[0].shots[0]
  s.panels = Array.from({ length: 100 }, (_, i) => ({
    id: "frame-" + i,
    action: "View " + i,
    durationMs: 1500,
  }))
  base.scenes[0].shots.push({
    ...s,
    id: "last",
    title: "Closing",
    panels: [{ id: "end", action: "Horn.", durationMs: 200 }],
  })
  const next = structuredClone(base)
  next.scenes[0].shots[0].panels[91].action = "The key falls."
  next.scenes[0].shots[1].notes = "Let the silence play out."
  const [change] = resultChanges(base, next)
  const view = mergeContext(base, base, next, t)(change)
  assert.match(view.local, /sePanel 92.*View 91/)
  assert.match(view.latest, /sePanel 92.*The key falls/)
  assert.match(view.latest, /seShot 2.*Let the silence play out/)
  assert.match(view.latest, /… \+89/)
  assert.equal((view.latest.match(/sePanel /g) ?? []).length, 12)
})

function knowledgeProject() {
  const p = project()
  p.events = [{ id: "disclosure", title: "Wind changes", characterIds: [], storylineIds: [], after: [] }]
  p.facts = [
    {
      id: "fare",
      title: "The lookout saw the light",
      initial: ["pilot"],
      notes: "Private details",
      events: [
        { id: "disclosure", kind: "tell", characterId: "pilot", recipientId: "actor", blockId: "reply" },
        { id: "check", kind: "knows", characterId: "actor", blockId: "reply" },
        { id: "later", kind: "forget", characterId: "pilot" },
      ],
    },
  ]
  return p
}

function breakdownProject() {
  const p = project()
  p.world = {
    templates: [],
    entries: [{ id: "fare", name: "Original whistle", links: [], assetIds: [], values: {} }],
  }
  p.elements = [
    {
      id: "fare",
      name: "Horn",
      category: "Sound",
      owner: "Mix",
      status: "planned",
      entryId: "fare",
      notes: "",
    },
    { id: "prop", name: "Horn", category: "Props", owner: "Art", status: "active", notes: "" },
  ]
  p.breakdown = [
    {
      id: "reply",
      elementId: "fare",
      quantity: 2,
      anchor: { sceneId: "dock", blockId: "horn", start: 2, quote: "horn" },
      notes: "Two blasts",
    },
    { id: "ship", elementId: "prop", quantity: 1, anchor: { sceneId: "city" }, notes: "" },
  ]
  return p
}

test("production tags describe the actual line after a split and distinguish equal quotations at different offsets", () => {
  const p = breakdownProject()
  const local = structuredClone(p)
  const block = local.scenes[0].blocks.pop()
  local.scenes[1].blocks = [{ ...block, text: "A horn and a horn." }]
  const before = p.breakdown[0].anchor
  const after = { ...before, start: 13 }
  local.breakdown[0].anchor = after
  const deleted = structuredClone(p)
  deleted.scenes[0].blocks.pop()
  const view = mergeContext(p, local, deleted, t)
  const row = view(conflict(["breakdown", "reply", "anchor"], before, after, before))
  assert.equal(row.title, "Horn")
  assert.equal(row.field, "bdSource")
  assert.equal(row.sceneId, "city")
  assert.equal(row.lineId, "horn")
  assert.match(row.subtitle, /beSound.*City.*line 1/)
  assert.match(row.base, /Pier.*line 4.*position 3.*horn/)
  assert.match(row.local, /Pier.*→.*City.*line 1.*position 14.*horn/)
  assert.match(row.latest, /Pier.*bdMissing.*horn/)
  const missing = mergeContext(
    deleted,
    deleted,
    deleted,
    t,
  )(conflict(["breakdown", "reply", "notes"], "a", "b", "c"))
  assert.equal(missing.field, "beTagNotes")
  assert.equal(missing.lineId, undefined)
  assert.equal(missing.sceneId, undefined)
  assert.match(missing.subtitle, /bdMissing.*horn/)
})

test("production anchors stay atomic in the result review and current scene labels resolve on each side", () => {
  const p = breakdownProject()
  const after = structuredClone(p)
  after.breakdown[0].anchor = { sceneId: "city" }
  after.scenes[1].title = "Market"
  const rows = resultChanges(p, after).filter((c) => c.path[0] === "breakdown")
  assert.deepEqual(
    rows.map((c) => c.path),
    [["breakdown", "reply", "anchor"]],
  )
  const result = mergeContext(p, p, after, t)(rows[0])
  assert.match(result.base, /Pier.*line 4.*horn/)
  assert.match(result.latest, /Market.*bdScene/)
  const same = structuredClone(p)
  same.breakdown[0].anchor = { quote: "horn", start: 2, blockId: "horn", sceneId: "dock" }
  assert.deepEqual(resultChanges(p, same), [])
  const changed = structuredClone(p)
  changed.breakdown[0].anchor.start = 7
  assert.deepEqual(
    resultChanges(p, changed).map((c) => c.path),
    [["breakdown", "reply", "anchor"]],
  )
})

test("breakdown merges label production states, categories, IDs and dependencies without exposing IDs", () => {
  const p = breakdownProject()
  const other = structuredClone(p)
  other.world.entries[0].name = "Harbour whistle"
  const view = mergeContext(p, p, other, t)
  const element = ["elements", "fare"],
    tag = ["breakdown", "reply"]
  const field = (path, a, b, c) => view(conflict(path, a, b, c))
  const status = field([...element, "status"], "planned", "active", "ready")
  assert.deepEqual([status.base, status.local, status.latest], ["bePlanned", "beActive", "beReady"])
  assert.equal(field([...element, "owner"], "", "", "").field, "beOwner")
  assert.equal(field([...element, "notes"], "", "", "").field, "beDetails")
  const linked = field([...element, "entryId"], "fare", "", "fare")
  assert.deepEqual([linked.base, linked.local, linked.latest], ["Original whistle", "", "Harbour whistle"])
  const editable = view(conflict([...element, "category"], "Sound", "Foley", "Music", "value", true))
  assert.equal(editable.field, "beCategory")
  assert.deepEqual([editable.base, editable.local, editable.latest], ["Sound", "Foley", "Music"])
  const choice = field([...tag, "elementId"], "fare", "prop", "fare")
  assert.deepEqual([choice.base, choice.local], ["Horn · beSound", "Horn · beProps"])
  const qty = field(["breakdown", "ship", "quantity"], 1, 2, 3)
  assert.equal(qty.field, "beQuantity")
  assert.equal(qty.sceneId, "city")
  assert.equal(qty.lineId, undefined)
  assert.equal(qty.local, "2")
  const deleted = view(
    conflict([...element, "$references"], p.elements[0], null, p.elements[0], "dependency"),
  )
  assert.equal(deleted.local, "")
  assert.match(deleted.base, /beCategory · beSound/)
  assert.match(deleted.latest, /Harbour whistle/)
  assert.match(deleted.latest, /usage\n×2.*Pier.*horn.*Two blasts/)
  const used = field(["world", "entries", "fare", "$references"], p.world.entries[0], null, null)
  assert.match(used.base, /usage\nbeElement.*Horn.*beSound/)
  const order = field(["breakdown", "$order"], ["ship", "reply"], ["reply", "ship"], null)
  assert.match(order.local, /1\. Horn · beSound.*horn\n2\. Horn · beProps.*City.*bdScene/)
  assert.doesNotMatch(order.local, /reply|ship|fare/)
})

test("knowledge actions resolve participants and anchor context independently in each revision", () => {
  const p = knowledgeProject()
  const local = structuredClone(p)
  local.characters[1].name = "Jean"
  local.scenes[1].blocks = local.scenes[0].blocks.splice(1)
  const event = ["facts", "fare", "events", "disclosure"]
  const show = mergeContext(p, local, p, t)
  const result = show(
    conflict(
      [...event, "$action"],
      { kind: "unaware", characterId: "pilot" },
      { kind: "tell", characterId: "pilot", recipientId: "actor" },
      { kind: "learn", characterId: "actor" },
    ),
  )
  assert.equal(result.title, "The lookout saw the light")
  assert.equal(result.field, "storyEvent")
  assert.equal(result.base, "keUnaware · Jules")
  assert.equal(result.local, "keTell · Jean → Rae")
  assert.equal(result.latest, "keLearn · Rae")
  assert.equal(result.lineId, "reply")
  assert.equal(result.sceneId, "city")
  assert.match(result.subtitle, /City.*line 2.*Jean.*Hear that/)
  assert.match(result.previous, /quietly/)
  assert.match(result.next, /A horn sounds/)
  const attach = show(conflict([...event, "blockId"], "call", "reply", null))
  assert.match(attach.base, /Pier.*line 1.*Rae.*Hello/)
  assert.match(attach.local, /City.*line 2.*Jean.*Hear that/)
  assert.equal(attach.latest, "keUnplaced")
  const initial = show(conflict(["facts", "fare", "initial"], [], ["pilot"], ["pilot", "actor"]))
  assert.equal(initial.field, "knAtStart")
  assert.equal(initial.base, "knNoOne")
  assert.equal(initial.local, "Jean")
  assert.equal(initial.latest, "Jules · Rae")
  assert.equal(show(conflict(["variables", "fare", "initial"], 0, 1, 0)).local, "Paid")
  const notes = "  The caller waits.\n\n"
  assert.equal(show(conflict(["facts", "fare", "notes"], "", notes, "", "value", true)).local, notes)
})

test("fact ordering displays nested events, keeps chronology distinct and locates changed rows in a long list", () => {
  const p = knowledgeProject()
  const events = p.facts[0].events
  for (let i = 0; i < 60; i++)
    events.push({ id: "extra-" + i, kind: "learn", characterId: "actor", blockId: "horn" })
  const ids = events.map((e) => e.id)
  const show = mergeContext(p, p, p, t)
  const path = ["facts", "fare", "events", "$order"]
  const short = show(
    conflict(path, ids.slice(0, 3), ["check", "disclosure", "later"], ids.slice(0, 3), "order"),
  )
  assert.equal(short.field, "knEvents · position")
  assert.match(
    short.local,
    /^1\. keKnows · Rae.*Hear that.*\n2\. keTell · Jules → Rae.*Hear that.*\n3\. keForget · Jules · keUnplaced/,
  )
  assert.doesNotMatch(short.local, /Wind changes|pilot|disclosure|reply/)
  const long = show(conflict(path, ids, [...ids.slice(0, -2), ids.at(-1), ids.at(-2)], ids, "order"))
  assert.match(long.local, /… \+43/)
  assert.match(long.local, /63\. keLearn.*A horn sounds/)
  assert.equal(long.local.split("\n").length, 21)
  const global = show(conflict(["events", "$order"], [], ["disclosure"], [], "order"))
  assert.equal(global.local, "1. Wind changes")
  const order = show(conflict(["facts", "$order"], [], ["fare"], [], "order"))
  assert.equal(order.local, "1. The lookout saw the light")
})

test("knowledge dependencies identify initial holders, transfers and affected lines without IDs", () => {
  const p = knowledgeProject()
  const show = mergeContext(p, p, p, t)
  function dependency(path, row) {
    const result = show(conflict([...path, "$references"], row, null, row, "dependency"))
    assert.equal(result.local, "")
    assert.doesNotMatch(result.latest, /disclosure|reply|pilot|actor|fare|\$fact/)
    return result.latest
  }
  const paragraph = dependency(line, { ...p.scenes[0].blocks[2], $scene: "dock" })
  assert.match(paragraph, /The lookout saw the light.*keTell · Jules → Rae/)
  assert.match(paragraph, /keKnows · Rae/)
  assert.match(dependency(["characters", "pilot"], p.characters[1]), /The lookout saw the light · knAtStart/)
  assert.match(dependency(["characters", "actor"], p.characters[0]), /keTell · Jules → Rae/)
  const fact = dependency(["facts", "fare"], { ...p.facts[0], events: [] })
  assert.match(fact, /knAtStart · Jules/)
  assert.match(fact, /keTell · Jules → Rae.*Pier/)
  assert.match(fact, /keForget · Jules · keUnplaced/)
})

test("result review groups transfers atomically and represents moved events without a spurious deletion", () => {
  const before = knowledgeProject()
  const after = structuredClone(before)
  const moved = after.facts[0].events.shift()
  after.facts.push({
    id: "next",
    title: "A second light",
    notes: "",
    initial: [],
    events: [{ ...moved, characterId: "actor", recipientId: "pilot", blockId: "horn" }],
  })
  const rows = resultChanges(before, after)
  const show = mergeContext(before, before, after, t)
  assert.deepEqual(rows.map((x) => x.path.at(-1)).sort(), ["$action", "$fact", "blockId", "next"])
  const byKey = (key) => show(rows.find((c) => c.path.at(-1) === key))
  assert.equal(byKey("$action").local, "keTell · Jules → Rae")
  assert.equal(byKey("$action").latest, "keTell · Rae → Jules")
  assert.equal(byKey("$fact").local, "The lookout saw the light")
  assert.equal(byKey("$fact").latest, "A second light")
  assert.match(byKey("blockId").latest, /A horn sounds/)
  assert.match(byKey("next").latest, /knAtStart · knNoOne/)
  const deleted = structuredClone(after)
  deleted.facts.pop()
  const changes = resultChanges(after, deleted)
  assert.equal(changes.length, 2)
  const detail = mergeContext(after, after, deleted, t)(changes.find((c) => c.path.length === 4))
  assert.equal(detail.title, "A second light")
  assert.match(detail.local, /keTell · Rae → Jules.*A horn sounds/)
  assert.equal(detail.latest, "")
})

test("line review follows a split, keeps cue context and preserves editable text verbatim", () => {
  const base = project(),
    local = structuredClone(base)
  const [dock, city] = local.scenes
  city.blocks = dock.blocks.splice(1)
  local.characters[1].name = "Jean"
  const show = mergeContext(base, local, base, t)
  const words = "  Wait.\r\n" + "rain ".repeat(150) + "\n"
  const result = show(conflict([...line, "text"], "Hear that?", words, "No.", "value", true))
  assert.equal(result.local, words)
  assert.equal(result.sceneId, "city")
  assert.equal(result.lineId, "reply")
  assert.equal(result.title, "02 · City")
  assert.match(result.subtitle, /Opening.*line 2.*Jean/)
  assert.match(result.previous, /quietly/)
  assert.match(result.next, /A horn sounds/)
  assert.ok(result.order > show(conflict(["scenes", "dock", "notes"], "", "left", "right")).order)
  assert.ok(result.order < show(conflict(["scenes", "city", "blocks", "horn", "text"], "a", "b", "c")).order)
  const movement = show(conflict([...line, "$scene"], "dock", "city", "dock"))
  assert.equal(movement.local, "02 · City")
  assert.equal(movement.latest, "01 · Pier")
})

test("metadata, translations and characters keep their own field semantics", () => {
  const p = project(),
    show = mergeContext(p, p, p, t)
  const status = show(
    conflict([...line, "meta", "translations", "es-MX", "status"], "draft", "review", "final"),
  )
  assert.match(status.field, /translation.*es-MX.*status/)
  assert.match(status.subtitle, /Opening › Harbour.*Jules.*Hear that/)
  assert.equal(status.local, "review")
  assert.equal(show(conflict([...line, "meta", "listener"], "actor", "pilot", null)).local, "Jules")
  const voice = show(conflict(["characters", "pilot", "profile", "voice"], null, "recorded", "review"))
  assert.equal(voice.title, "Jules")
  assert.equal(voice.field, "castVoiceDirection")
  assert.equal(voice.base, "")
  assert.equal(
    show(conflict(["characters", "actor", "profile", "goals"], null, "One", "Two")).field,
    "castGoals",
  )
  const word = show(
    conflict(
      [...line, "meta", "translations", "es-MX"],
      null,
      { text: "Listen.", status: "final" },
      null,
      "add",
    ),
  )
  assert.match(word.local, /Listen\./)
  assert.match(word.local, /final/)
  assert.equal(word.latest, "")
  assert.doesNotMatch(word.local, /\{|\[object Object\]/)
})

test("choices, enum meanings and dependent uses resolve against the correct revision", () => {
  const base = project(),
    latest = structuredClone(base)
  latest.scenes[1].title = "Town"
  latest.variables[0].options = ["Paid", "Free"]
  const show = mergeContext(base, base, latest, t)
  const target = show(conflict([...choice, "target"], "city", "dock", "city"))
  assert.equal(target.base, "02 · City")
  assert.equal(target.latest, "02 · Town")
  assert.match(target.subtitle, /Go ashore/)
  assert.match(target.previous, /A horn sounds/)
  const logic = base.scenes[0].choices[0].logic
  const rules = show(conflict([...choice, "logic"], logic, logic, logic))
  assert.match(rules.local, /Fare = Paid.*toggleValue Lights/)
  assert.match(rules.latest, /Fare = Free/)
  const variable = show(
    conflict(["variables", "fare", "$logic"], base.variables[0], null, latest.variables[0], "dependency"),
  )
  assert.match(variable.base, /Go ashore.*Fare = Paid/)
  assert.equal(variable.local, "")
  assert.match(variable.latest, /Go ashore.*Fare = Free/)
  const character = show(
    conflict(
      ["characters", "actor", "$references"],
      base.characters[0],
      null,
      latest.characters[0],
      "dependency",
    ),
  )
  assert.match(character.base, /speakerLabel.*Hello/)
  assert.match(character.base, /listener.*Hear that/)
})

test("order and parent paths distinguish prefixed group and scene tokens, including project root", () => {
  const p = project()
  const show = mergeContext(p, p, p, t)
  const order = show(
    conflict(
      ["outline", "act", "children", "$order"],
      ["group:port", "scene:city"],
      ["scene:city", "group:port"],
      [],
      "order",
    ),
  )
  assert.equal(order.title, "Opening")
  assert.match(order.local, /City[\s\S]*Harbour/)
  assert.doesNotMatch(order.local, /group:|scene:/)
  const placement = show(conflict(["scenes", "dock", "$parent"], "port", "", "act"))
  assert.equal(placement.base, "Harbour")
  assert.equal(placement.local, "groupRoot")
  assert.equal(placement.latest, "Opening")
  const flat = show(
    conflict(["scenes", "$order"], ["dock", "city"], ["scene:city", "scene:dock"], [], "order"),
  )
  assert.match(flat.local, /City[\s\S]*Pier/)
  const newer = structuredClone(p)
  newer.outline[0].children[0].title = "Outer waters"
  const [change] = resultChanges(p, newer)
  assert.equal(mergeContext(p, p, newer, t)(change).title, "Harbour")
})

test("long lists show the disputed section, with a bounded excerpt and no opaque IDs", () => {
  const p = project()
  p.scenes[0].blocks = Array.from({ length: 3000 }, (_, i) => ({
    id: "opaque" + i,
    text: "Word " + i,
    speaker: "",
    kind: "action",
  }))
  const ids = p.scenes[0].blocks.map((b) => b.id)
  const swap = ids.slice()
  ;[swap[2750], swap[2751]] = [swap[2751], swap[2750]]
  const { local } = mergeContext(
    p,
    p,
    p,
    t,
  )(conflict(["scenes", "dock", "blocks", "$order"], ids, swap, ids, "order"))
  assert.match(local, /Word 2751[\s\S]*Word 2750/)
  assert.doesNotMatch(local, /opaque|Word 12\b/)
  assert.ok(local.split("\n").length <= 22)
})

test("a flattened scene deletion reveals changed dialogue and the destination of every displayed choice", () => {
  const base = project()
  const latest = structuredClone(base)
  latest.scenes[0].blocks[2].text = "What happened?"
  const absent = structuredClone(base)
  absent.scenes.shift()
  absent.outline[0].children.shift()
  const header = { id: "dock", title: "Pier", blocks: [], choices: [], $parent: "port" }
  const info = mergeContext(
    base,
    absent,
    latest,
    t,
  )(conflict(["scenes", "dock", "$references"], header, null, header, "dependency"))
  assert.match(info.base, /Jules.*Hear that/)
  assert.match(info.latest, /Jules.*What happened/)
  assert.match(info.latest, /Go ashore.*City/)
  assert.equal(info.local, "")
  assert.doesNotMatch(info.latest, /\$parent|port|dock/)
})

test("world fields use their own template, link namespace, false and zero", () => {
  const p = project()
  p.world = {
    templates: [
      {
        id: "layout",
        name: "Object",
        fields: [
          {
            id: "status",
            kind: "list",
            name: "Surface",
            options: [
              { id: "pilot", name: "Rough" },
              { id: "actor", name: "Smooth" },
            ],
          },
          { id: "age", kind: "number", name: "Years" },
          { id: "alive", kind: "switch", name: "Live" },
        ],
      },
    ],
    entries: [{ id: "dock", name: "Radio", templateId: "layout", links: [], values: {}, assetIds: [] }],
  }
  const show = mergeContext(p, p, p, t)
  const path = ["world", "entries", "dock"]
  const custom = show(conflict([...path, "values", "status"], null, "actor", "pilot"))
  assert.equal(custom.title, "Radio")
  assert.equal(custom.field, "Surface")
  assert.equal(custom.local, "Smooth")
  assert.equal(custom.latest, "Rough")
  const values = show(conflict([...path, "values"], null, { alive: false, age: 0 }, { alive: true }))
  assert.match(values.local, /Live.*offValue/)
  assert.match(values.local, /Years.*0/)
  const links = show(
    conflict(
      [...path, "links"],
      null,
      [{ kind: "scene", target: "dock", label: "Built at" }],
      [{ kind: "character", target: "pilot", label: "Owned by" }],
    ),
  )
  assert.match(links.local, /Built at.*Pier/)
  assert.match(links.latest, /Owned by.*Jules/)
  assert.doesNotMatch(links.local, /dock/)
  const link = show(conflict([...path, "links", "character:actor", "label"], null, "Found", "Lost"))
  assert.match(link.subtitle, /Rae/)
})

test("deleted media, map assignments and character relationships display named references", () => {
  const p = project()
  p.assets = [
    { id: "plan", name: "Deck map" },
    { id: "file", name: "Radio check" },
  ]
  p.locations = [{ id: "quay", name: "Terminal", mapId: "plan" }]
  p.relationships = [{ id: "kin", from: "pilot", to: "actor", label: "Sibling" }]
  const show = mergeContext(p, p, p, t)
  const map = show(conflict(["locations", "quay", "mapId"], "plan", null, "file"))
  assert.equal(map.base, "Deck map")
  assert.equal(map.baseAsset, p.assets[0])
  assert.equal(map.localAsset, undefined)
  assert.equal(map.latestAsset, p.assets[1])
  const deletion = show(
    conflict(["assets", "plan", "$references"], p.assets[0], null, p.assets[0], "dependency"),
  )
  assert.match(deletion.base, /Terminal.*floorplan/)
  assert.equal(deletion.local, "")
  const r = show(conflict(["relationships", "kin", "to"], "actor", "pilot", null))
  assert.match(r.title, /Jules.*Sibling.*Rae/)
  assert.equal(r.local, "Jules")
  const ids = show(conflict(["characters", "pilot", "profile", "assetIds"], [], ["plan", "file"], null))
  assert.equal(ids.local, "Deck map · Radio check")
  const mediaOrder = show(
    conflict(["characters", "pilot", "profile", "assetIds", "$order"], [], ["file", "plan"], [], "order"),
  )
  assert.equal(mediaOrder.local, "1. Radio check\n2. Deck map")
  const castOrder = show(
    conflict(["scenes", "dock", "castIds", "$order"], [], ["pilot", "actor"], [], "order"),
  )
  assert.match(castOrder.local, /Jules\n2\. Rae/)
})

test("map and file conflicts preview the version's own asset and prioritize late pin changes", () => {
  const p = project()
  p.locations = [{ id: "l", name: "Port", mapId: "north" }]
  p.assets = [
    { id: "north", name: "Upper pier", mime: "image/png", hash: "a".repeat(64), bytes: 1550 },
    { id: "south", name: "Lower pier", mime: "image/jpeg", hash: "b".repeat(64), bytes: 2000 },
  ]
  for (let n = 0; n < 40; n++)
    p.scenes.push({ ...makeScene("Berth " + n), id: "spot" + n, locationId: "l", pin: { x: 0, y: 0.25 } })
  const local = structuredClone(p),
    latest = structuredClone(p)
  local.locations[0].mapId = "south"
  latest.scenes.at(-1).pin = { x: 0.5, y: 1 }
  latest.assets[0].bytes = 3000
  latest.assets[0].hash = "c".repeat(64)
  const show = mergeContext(p, local, latest, t)
  const pins = show(
    conflict(
      ["locations", "l", "$pins"],
      p.locations[0],
      local.locations[0],
      latest.locations[0],
      "dependency",
    ),
  )
  assert.match(pins.local, /Lower pier/)
  assert.match(pins.base, /Berth 39.*0% × 25%/)
  assert.match(pins.latest, /Berth 39.*50% × 100%/)
  assert.equal(pins.localAsset, local.assets[1])
  assert.equal(pins.latestAsset, latest.assets[0])
  const file = show(
    conflict(["assets", "north", "$file"], p.assets[0], local.assets[0], latest.assets[0], "dependency"),
  )
  assert.match(file.latest, /Upper pier.*image\/png.*3000 B.*ccc/)
  assert.equal(file.latestAsset, latest.assets[0])
  assert.doesNotMatch(file.latest, /c{64}/)
})

test("a template change shows affected entry names and each version's list meanings", () => {
  const p = project()
  const options = [
    { id: "a", name: "Old" },
    { id: "b", name: "New" },
  ]
  p.world = {
    templates: [
      { id: "layout", name: "Vessel", fields: [{ id: "state", kind: "list", name: "Condition", options }] },
    ],
    entries: [
      { id: "ship", name: "Agnes", templateId: "layout", values: { state: "a" }, assetIds: [], links: [] },
    ],
  }
  const local = structuredClone(p),
    latest = structuredClone(p)
  local.world.templates[0].fields[0].options[0].name = "Overdue"
  latest.world.entries[0].values.state = "b"
  const show = mergeContext(p, local, latest, t)
  const change = show(
    conflict(
      ["world", "templates", "layout", "$values"],
      p.world.templates[0],
      local.world.templates[0],
      latest.world.templates[0],
      "dependency",
    ),
  )
  assert.match(change.base, /Agnes.*Condition.*Old/)
  assert.match(change.local, /Agnes.*Condition.*Overdue/)
  assert.match(change.latest, /Agnes.*Condition.*New/)
  const option = show(
    conflict(
      ["world", "templates", "layout", "fields", "state", "options", "a", "name"],
      "Old",
      "Overdue",
      "New",
    ),
  )
  assert.match(option.subtitle, /Condition.*Overdue/)
  assert.equal(option.title, "Vessel")
})

test("merge and final comparison identify exact title credits separately from script notes", () => {
  const p = project(),
    local = structuredClone(p)
  local.titlePage = {
    credit: "Written by",
    authors: "  A. Knight\nB. Green  ",
    notes: "Read-through",
    source: "Short story",
    contact: "Agency",
    draftDate: "Blue",
  }
  const show = mergeContext(p, local, p, t)
  const names = {
    credit: "spCredit",
    authors: "spAuthors",
    notes: "spNotes",
    source: "spSource",
    contact: "spContact",
    draftDate: "spDraftDate",
  }
  const changes = resultChanges(p, local).map(show)
  assert.equal(changes.length, 6)
  for (const [key, value] of Object.entries(local.titlePage)) {
    const info = show(conflict(["titlePage", key], null, value, "Other", "value", true))
    assert.equal(info.field, names[key])
    assert.equal(info.title, "spTitlePage")
    assert.equal(info.subtitle, p.title)
    assert.equal(info.local, value)
    assert.equal(changes.find((c) => c.field === info.field).latest, value)
  }
  assert.equal(show(conflict(["scenes", "dock", "notes"], "", "left", "right")).field, "notes")
})

test("scene number and omission form a single production decision, separate from manual breaks", () => {
  const p = project(),
    local = structuredClone(p),
    other = structuredClone(p)
  local.scenes[0].productionNumber = "020B"
  local.scenes[0].omitted = true
  local.scenes[0].pageBreakBefore = true
  local.scenes[0].blocks[2].pageBreakBefore = true
  other.scenes[0].productionNumber = "011-a"
  const show = mergeContext(p, local, other, t)
  const info = show(
    conflict(
      ["scenes", "dock", "$production"],
      null,
      { productionNumber: "020B", omitted: true },
      { productionNumber: "011-a", omitted: false },
    ),
  )
  assert.equal(info.title, "#020B · Pier")
  assert.equal(info.field, "spNumber")
  assert.equal(info.base, "spUnassigned")
  assert.equal(info.local, "020B · spOmitted")
  assert.equal(info.latest, "011-a")
  const results = resultChanges(p, local).map(show)
  const details = new Map(results.map((row) => [row.field, [row.local, row.latest]]))
  assert.deepEqual(details.get("spNumber"), ["spUnassigned", "020B"])
  for (const field of ["spOmitted", "spBreak", "spManual"])
    assert.deepEqual(details.get(field), ["offValue", "onValue"])
  assert.equal(results.find((row) => row.field === "spManual").lineId, "reply")
  const moved = show(conflict([...line, "$scene"], "dock", "dock", "dock"))
  assert.equal(moved.latest, "#011-a · Pier")
  assert.equal(moved.local, "#020B · Pier")
})
