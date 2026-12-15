import test from "node:test"
import assert from "node:assert/strict"
import {
  closeReference,
  emptyReferences,
  liveReference,
  openReference,
  recordTitle,
  referenceNames,
  tabKey,
} from "../src/referenceModel.ts"

const target = (kind, targetId) => ({ kind, targetId })
const read = (project, kind, id) => liveReference(project, target(kind, id))
const scene = (id, title) => ({ id, title, blocks: [], choices: [] })
const image = (id, n) => ({
  id,
  name: "Study.png",
  description: "Plate " + n,
  bytes: 640 + n,
  hash: n.toString(16).padStart(64, "0"),
  mime: "image/png",
})
const link = (kind, target) => ({ kind, target, label: "Related" })
const links = ({ context }, kind) => context.labels.filter((l) => l.kind === kind).map((l) => l.targetId)
function story() {
  const first = scene("pier", "First light")
  first.locationId = "pier"
  first.assetIds = ["map"]
  first.blocks = [{ id: "call", text: "Wait.", speaker: "ash", kind: "dialogue", meta: { listener: "rae" } }]
  first.choices = [
    {
      id: "go",
      label: "Leave",
      target: "bay",
      logic: { mode: "all", tests: [{ variable: "wind", op: "gt", value: 0 }], effects: [] },
    },
  ]
  const last = scene("bay", "Open water")
  last.castIds = ["rae"]
  last.storylineIds = ["race"]
  last.choices = [
    {
      id: "return",
      label: "Return",
      target: "pier",
      logic: { mode: "all", tests: [], effects: [{ variable: "wind", op: "add", value: 1 }] },
    },
  ]
  const event = {
    id: "fog",
    title: "Fog rises",
    characterIds: ["ash"],
    storylineIds: ["race"],
    sceneId: "pier",
    locationId: "pier",
    after: [{ eventId: "bell", delay: 5 }],
  }
  const ship = {
    id: "ship",
    name: "Launch",
    templateId: "craft",
    values: { cabins: 0, sail: false },
    links: [
      link("scene", "pier"),
      link("location", "pier"),
      link("entry", "boat"),
      link("storyline", "race"),
      link("variable", "wind"),
      link("character", "ash"),
    ],
    cover: "study",
    assetIds: ["map", "study"],
  }
  return {
    scenes: [first, last],
    outline: [
      {
        type: "group",
        kind: "act",
        id: "act",
        title: "Crossing",
        children: [
          { type: "scene", id: "pier" },
          {
            type: "group",
            kind: "chapter",
            id: "part",
            title: "Outside",
            children: [{ type: "scene", id: "bay" }],
          },
        ],
      },
    ],
    characters: [
      { id: "ash", name: "Ash", profile: { portrait: "study", assetIds: ["map", "study"] } },
      { id: "rae", name: "Rae" },
    ],
    relationships: [
      {
        id: "pair",
        label: "Crew",
        from: "ash",
        to: "rae",
        turns: [{ id: "doubt", label: "Distrust", sceneId: "bay" }],
      },
    ],
    storylines: [
      { id: "race", title: "Race", beats: [{ id: "start", title: "Departure", sceneId: "pier" }] },
    ],
    events: [{ id: "bell", title: "Bell", characterIds: [], storylineIds: [], after: [] }, event],
    locations: [{ id: "pier", name: "Jetty", mapId: "map", assetIds: ["study", "map"] }],
    variables: [{ id: "wind", name: "Wind", kind: "number", initial: 2 }],
    assets: [image("other", 1), image("map", 2), image("study", 3)],
    world: {
      templates: [
        {
          id: "craft",
          name: "Craft",
          fields: [
            { id: "cabins", kind: "number", name: "Cabins" },
            { id: "sail", kind: "switch", name: "Sail" },
          ],
        },
      ],
      entries: [
        ship,
        { id: "boat", name: "Tender", templateId: "craft", links: [link("entry", "ship")], assetIds: [] },
      ],
    },
    objectives: [
      {
        id: "win",
        title: "Win the race",
        characterId: "ash",
        locationId: "pier",
        storylineId: "race",
        stages: [
          { id: "wait", title: "Stand by", requires: [], trigger: { kind: "scene", target: "pier" } },
          {
            id: "sail",
            title: "Cast off",
            text: "Depart now",
            requires: ["wait"],
            trigger: { kind: "choice", target: "go" },
          },
        ],
      },
    ],
  }
}

function secret() {
  return {
    id: "fog",
    title: "The launch is late",
    notes: "Keep it quiet.",
    initial: ["ash"],
    events: [
      { id: "handoff", kind: "tell", characterId: "ash", recipientId: "rae", blockId: "call" },
      { id: "check", kind: "knows", characterId: "rae", blockId: "call" },
      { id: "offstage", kind: "forget", characterId: "ash" },
    ],
  }
}

function prop() {
  return {
    id: "ship",
    category: "Props",
    name: "Launch model",
    owner: "Art",
    status: "active",
    notes: "Match the paint.",
    entryId: "ship",
  }
}

test("each reference kind resolves its own heading and becomes unavailable when removed", () => {
  const p = story()
  p.facts = [secret()]
  p.elements = [prop()]
  const rows = {
    scene: ["pier", "First light"],
    block: ["call", "Wait."],
    choice: ["go", "Leave"],
    character: ["ash", "Ash"],
    relationship: ["pair", "Crew"],
    turn: ["doubt", "Distrust"],
    group: ["part", "Outside"],
    storyline: ["race", "Race"],
    beat: ["start", "Departure"],
    event: ["fog", "Fog rises"],
    fact: ["fog", "The launch is late"],
    element: ["ship", "Launch model"],
    location: ["pier", "Jetty"],
    entry: ["ship", "Launch"],
    asset: ["study", "Study.png"],
    variable: ["wind", "Wind"],
    objective: ["win", "Win the race"],
    stage: ["sail", "Cast off"],
  }
  assert.deepEqual(Object.keys(rows).sort(), Object.keys(referenceNames).sort())
  for (const [kind, [id, title]] of Object.entries(rows)) {
    const { record } = read(p, kind, id)
    assert.equal(record?.id, id, kind)
    assert.equal(recordTitle(record), title, kind)
    const gone = read({ scenes: [], characters: [] }, kind, id)
    assert.equal(gone.record, null, kind)
    assert.deepEqual(gone.context.labels, [], kind)
    assert.deepEqual(gone.context.assets, [], kind)
  }
})

test("element references preserve tag evidence, resolve moved lines and omit missing navigation targets", () => {
  const p = story()
  p.elements = [prop(), { ...prop(), id: "cable", name: "Cable", entryId: undefined }]
  const sceneTag = {
    id: "wide",
    elementId: "ship",
    anchor: { sceneId: "bay" },
    quantity: 3,
    notes: "Wide shot",
  }
  const spoken = {
    id: "word",
    elementId: "ship",
    anchor: { sceneId: "pier", blockId: "call", start: 0, quote: "Wait" },
    quantity: 1,
    notes: "Close-up",
  }
  p.breakdown = [spoken, { ...sceneTag, id: "other", elementId: "cable" }, sceneTag]
  const data = read(p, "element", "ship")
  assert.deepEqual(data.record, prop())
  assert.deepEqual(data.context.tags, [spoken, sceneTag])
  assert.deepEqual(links(data, "entry"), ["ship"])
  assert.deepEqual(links(data, "block"), ["call"])
  assert.deepEqual(links(data, "scene").sort(), ["bay", "pier"])
  assert.deepEqual(links(read(p, "entry", "ship"), "element"), ["ship"])
  assert.deepEqual(links(read(p, "block", "call"), "element"), ["ship"])
  assert.deepEqual(links(read(p, "scene", "pier"), "element"), ["ship"])
  assert.deepEqual(links(read(p, "scene", "bay"), "element").sort(), ["cable", "ship"])
  assert.deepEqual(links(read(p, "choice", "go"), "element"), [])
  const original = p.scenes[0].blocks.pop()
  p.scenes[1].blocks.push({ ...original, text: "Come back!" })
  const moved = read(p, "element", "ship")
  assert.deepEqual(links(moved, "scene"), ["bay"])
  assert.equal(moved.context.labels.find((l) => l.kind === "block").title, "Come back!")
  assert.equal(moved.context.tags[0].anchor.quote, "Wait")
  assert.deepEqual(links(read(p, "scene", "pier"), "element"), [])
  p.scenes[1].blocks.length = 0
  const absent = read(p, "element", "ship")
  assert.deepEqual(links(absent, "block"), [])
  assert.deepEqual(links(absent, "scene"), ["bay"])
  assert.deepEqual(absent.context.tags, [spoken, sceneTag])
})

test("element references bound the tag list independently of repeated scene and paragraph links", () => {
  const p = story()
  p.elements = [prop()]
  p.scenes[0].blocks[0].text = "a".repeat(300)
  p.breakdown = Array.from({ length: 300 }, (_, i) => ({
    id: "part-" + i,
    elementId: "ship",
    quantity: 1,
    notes: "",
    anchor: { sceneId: "pier", blockId: "call", quote: "a", start: i },
  }))
  const data = read(p, "element", "ship")
  assert.equal(data.context.truncated, true)
  assert.deepEqual(data.context.tags, p.breakdown.slice(0, 256))
  assert.deepEqual(links(data, "block"), ["call"])
  assert.deepEqual(links(data, "scene"), ["pier"])
  assert.deepEqual(links(read(p, "block", "call"), "element"), ["ship"])
  assert.equal(p.breakdown.length, 300)
})

test("knowledge references follow stable paragraph links, retain ordered events and omit detached anchors", () => {
  const p = story()
  const fact = secret()
  p.facts = [fact]
  const data = read(p, "fact", fact.id)
  assert.deepEqual(data.record, fact)
  assert.deepEqual(data.context.labels, [
    { ...target("character", "ash"), title: "Ash" },
    { ...target("character", "rae"), title: "Rae" },
    { ...target("block", "call"), title: "Wait." },
  ])
  for (const [kind, id] of [
    ["character", "ash"],
    ["character", "rae"],
    ["scene", "pier"],
    ["block", "call"],
  ])
    assert.deepEqual(links(read(p, kind, id), "fact"), ["fog"])
  assert.deepEqual(links(read(p, "choice", "go"), "fact"), [])
  const block = p.scenes[0].blocks.pop()
  p.scenes[1].blocks.push({ ...block, text: "Hold on." })
  assert.deepEqual(links(read(p, "scene", "pier"), "fact"), [])
  assert.deepEqual(links(read(p, "scene", "bay"), "fact"), ["fog"])
  assert.equal(read(p, "fact", "fog").context.labels.at(-1).title, "Hold on.")
  assert.equal(data.context.labels.at(-1).title, "Wait.")
  fact.events = [fact.events[0]]
  assert.deepEqual(links(read(p, "character", "rae"), "fact"), ["fog"])
  fact.events = []
  assert.deepEqual(links(read(p, "character", "ash"), "fact"), ["fog"])
  assert.deepEqual(links(read(p, "character", "rae"), "fact"), [])
})

test("a long knowledge reference bounds the label projection and preserves the complete event list", () => {
  const p = story()
  const fact = secret()
  p.facts = [fact]
  for (let i = 0; i < 300; i++) {
    const blockId = "speech-" + i
    p.scenes[0].blocks.push({ id: blockId, kind: "action", text: "A cue " + i })
    fact.events.push({ id: "know-" + i, characterId: "ash", blockId, kind: "knows" })
  }
  const data = read(p, "fact", "fog")
  assert.equal(data.context.labels.length, 256)
  assert.equal(data.context.truncated, true)
  assert.equal(data.record.events.length, 303)
  assert.equal(data.record.events.at(-1).blockId, "speech-299")
  assert.deepEqual(links(read(p, "block", "speech-299"), "fact"), ["fog"])
})

test("live tabs coexist with saved revisions and namesakes in other record types", () => {
  const current = { ...target("scene", "pier"), title: "First light" }
  const tabs = [
    current,
    { ...current, revision: 1 },
    { ...current, revision: 2 },
    { ...current, kind: "location", title: "Jetty" },
  ]
  const all = tabs.reduce(openReference, emptyReferences)
  assert.equal(new Set(all.tabs.map(tabKey)).size, 4)
  assert.equal(all.selected, tabKey(tabs[3]))
  const reopened = openReference({ ...all, shown: false }, { ...current, title: "New title" })
  assert.equal(reopened.shown, true)
  assert.equal(reopened.selected, tabKey(current))
  assert.deepEqual(reopened.tabs.map(tabKey), tabs.map(tabKey))
  assert.deepEqual(emptyReferences, { tabs: [], selected: "", shown: false })
})

test("closing the active reference selects its next neighbor, then the previous one at the end", () => {
  const tabs = ["a", "b", "c", "d"].map((id) => ({ ...target("block", id), title: id }))
  let state = { ...tabs.reduce(openReference, emptyReferences), selected: tabKey(tabs[1]), shown: false }
  assert.equal(closeReference(state, "missing"), state)
  for (const [closed, active] of [
    [0, 1],
    [1, 2],
    [3, 2],
  ]) {
    state = closeReference(state, tabKey(tabs[closed]))
    assert.equal(state.selected, tabKey(tabs[active]))
    assert.equal(state.shown, false)
  }
  assert.deepEqual(closeReference({ ...state, shown: true }, tabKey(tabs[2])), emptyReferences)
  assert.equal(tabs.length, 4)
  const last = closeReference(tabs.reduce(openReference, emptyReferences), tabKey(tabs[3]))
  assert.equal(last.selected, tabKey(tabs[2]))
  assert.equal(last.shown, true)
})

test("a line or choice follows its ID across scenes even if an identical replacement occupies its old slot", () => {
  for (const [kind, key, id, field] of [
    ["block", "blocks", "call", "text"],
    ["choice", "choices", "go", "label"],
  ]) {
    const p = story()
    const [from, to] = p.scenes
    const tab = target(kind, id)
    const initial = liveReference(p, tab)
    assert.equal(initial.context.ordinal, 1)
    assert.equal(initial.context.parent.targetId, from.id)
    const moved = { ...from[key][0], [field]: "  Turn back  " }
    from[key] = [{ ...from[key][0], id: "replacement" }]
    to.title = "Against the tide"
    to[key] = [{ ...moved, id: "decoy" }, moved]
    const next = liveReference(p, tab)
    assert.equal(recordTitle(next.record), "Turn back")
    assert.equal(next.context.ordinal, 2)
    assert.deepEqual(next.context.parent, { ...target("scene", "bay"), title: to.title })
    assert.deepEqual(next.context.scene, to)
    to[key].pop()
    assert.equal(liveReference(p, tab).record, null)
    from[key].unshift(moved)
    assert.equal(liveReference(p, tab).context.parent.targetId, "pier")
  }
})

test("scene and group references use current order, direct children and renamed cast labels", () => {
  const p = story()
  assert.deepEqual(links(read(p, "group", "act"), "scene"), ["pier"])
  assert.deepEqual(links(read(p, "group", "act"), "group"), ["part"])
  assert.deepEqual(links(read(p, "group", "part"), "scene"), ["bay"])
  p.scenes.reverse()
  p.outline[0].children.reverse()
  p.characters[1].name = "Rae Calder"
  const current = read(p, "scene", "pier")
  assert.equal(current.context.ordinal, 2)
  assert.deepEqual(current.context.parent, { ...target("group", "act"), title: "Crossing" })
  assert.deepEqual(read(p, "group", "part").context.parent, current.context.parent)
  assert.equal(read(p, "group", "part").context.ordinal, 1)
  assert.equal(read(p, "scene", "bay").context.parent.targetId, "part")
  assert.equal(
    current.context.labels.find((l) => l.kind === "character" && l.targetId === "rae").title,
    "Rae Calder",
  )
  assert.deepEqual(links(current, "location"), ["pier"])
  assert.deepEqual(links(current, "scene"), ["bay"])
  assert.deepEqual(links(read(p, "character", "rae"), "scene"), ["bay", "pier"])
})

test("legacy sections resolve to distinct groups in reading order without creating a stored outline", () => {
  const p = story()
  delete p.outline
  p.scenes.push(scene("back", "Return"))
  p.scenes[0].section = "  Home  "
  p.scenes[2].section = "Home"
  assert.deepEqual(read(p, "scene", "pier").context.parent, {
    ...target("group", "section-0"),
    title: "Home",
  })
  assert.equal(read(p, "scene", "bay").context.parent, undefined)
  assert.deepEqual(links(read(p, "group", "section-0"), "scene"), ["pier"])
  assert.deepEqual(links(read(p, "group", "section-2"), "scene"), ["back"])
  assert.equal(p.outline, undefined)
})

test("relationship and story beats retain their own parent and only their placed scene", () => {
  const p = story()
  p.relationships[0].turns.push({ id: "reunion", label: "Reunited" })
  const turn = read(p, "turn", "doubt")
  assert.equal(read(p, "turn", "reunion").context.ordinal, 2)
  assert.deepEqual(turn.context.parent, { ...target("relationship", "pair"), title: "Crew" })
  assert.deepEqual(links(turn, "character").sort(), ["ash", "rae"])
  assert.deepEqual(links(turn, "scene"), ["bay"])
  assert.deepEqual(links(read(p, "turn", "reunion"), "scene"), [])
  assert.deepEqual(links(read(p, "relationship", "pair"), "turn"), ["doubt", "reunion"])
  for (const id of ["ash", "rae"]) assert.deepEqual(links(read(p, "character", id), "relationship"), ["pair"])
  const beat = read(p, "beat", "start")
  assert.equal(beat.context.ordinal, 1)
  assert.deepEqual(beat.context.parent, { ...target("storyline", "race"), title: "Race" })
  assert.deepEqual(links(beat, "scene"), ["pier"])
  assert.deepEqual(links(read(p, "storyline", "race"), "scene").sort(), ["bay", "pier"])
})

test("events, conditions and journal stages point to their typed prerequisites and triggers", () => {
  const p = story()
  p.calendarOrigin = "1994-01-17"
  const event = read(p, "event", "fog")
  assert.equal(event.context.calendarOrigin, p.calendarOrigin)
  for (const [kind, id] of Object.entries({
    character: "ash",
    storyline: "race",
    event: "bell",
    scene: "pier",
    location: "pier",
  }))
    assert.deepEqual(links(event, kind), [id])
  assert.deepEqual(links(read(p, "variable", "wind"), "choice").sort(), ["go", "return"])
  assert.deepEqual(links(read(p, "variable", "wind"), "scene"), ["pier", "bay"])
  assert.deepEqual(links(read(p, "objective", "win"), "choice"), ["go"])
  assert.deepEqual(links(read(p, "objective", "win"), "scene"), ["pier"])
  assert.deepEqual(links(read(p, "objective", "win"), "stage"), ["wait", "sail"])
  assert.deepEqual(links(read(p, "stage", "wait"), "scene"), ["pier"])
  const stage = read(p, "stage", "sail")
  assert.equal(stage.context.ordinal, 2)
  assert.deepEqual(stage.context.parent, { ...target("objective", "win"), title: "Win the race" })
  assert.deepEqual(links(stage, "stage"), ["wait"])
  assert.deepEqual(links(stage, "choice"), ["go"])
})

test("live labels and parent names use the saved projection's Unicode limits and blank fallback", () => {
  const p = story()
  const first = p.scenes[0]
  const exact = "a".repeat(255) + "📜"
  first.title = " " + exact + " "
  p.characters[0].name = "  "
  const context = () => read(p, "block", "call").context
  assert.equal(context().parent.title, exact)
  assert.equal(context().truncated, false)
  assert.equal(context().labels.find((l) => l.kind === "character").title, "ash")
  first.title = exact + "!"
  assert.equal(context().parent.title, "a".repeat(255) + "…")
  assert.equal(context().truncated, true)
  first.title = "Daybreak"
  p.characters[0].name = "📜".repeat(257)
  assert.equal(context().labels.find((l) => l.kind === "character").title, "📜".repeat(255) + "…")
  assert.equal(context().truncated, true)
  const long = "x".repeat(99) + "📜"
  assert.equal(recordTitle({ text: long }), long)
  assert.equal(recordTitle({ text: long + "!" }), "x".repeat(99) + "…")
})

test("the focused cue keeps speaker, listener, audio and production fields when the scene overflows", () => {
  const p = story()
  const first = p.scenes[0]
  p.lineFields = [{ id: "check", kind: "switch", name: "In the booth" }]
  const cue = first.blocks[0]
  cue.meta.values = { check: false }
  const audio = Array.from({ length: 300 }, (_, i) => ({
    ...image("read" + i, 10 + i),
    name: "Cue.wav",
    mime: "audio/wav",
  }))
  p.assets.push(...audio)
  first.blocks = audio.map((a, i) => ({
    id: "line" + i,
    kind: "action",
    speaker: "",
    text: "Bell",
    timing: { audioId: a.id },
  }))
  cue.timing = { audioId: audio.at(-1).id }
  first.blocks.push(cue)
  const focused = read(p, "block", "call")
  assert.equal(focused.context.ordinal, 301)
  assert.equal(focused.context.truncated, true)
  assert.deepEqual(focused.context.lineFields, p.lineFields)
  assert.equal(focused.record.meta.values.check, false)
  assert.deepEqual(links(focused, "character"), ["ash", "rae"])
  assert.deepEqual(focused.context.assets, [audio.at(-1), ...audio.slice(0, 63)])
  assert.deepEqual(links(read(p, "asset", cue.timing.audioId), "scene"), ["pier"])
  const choice = read(p, "choice", "go")
  assert.deepEqual(links(choice, "variable"), ["wind"])
  assert.deepEqual(links(choice, "scene"), ["bay"])
  assert.deepEqual(choice.context.lineFields, p.lineFields)
  assert.deepEqual(read(p, "scene", "pier").context.lineFields, p.lineFields)
  assert.deepEqual(links(read(p, "choice", "return"), "variable"), ["wind"])
})

test("world links distinguish equal IDs across kinds, deduplicate reciprocal links and preserve false and zero", () => {
  const p = story()
  const data = read(p, "entry", "ship")
  assert.deepEqual(data.context.template, p.world.templates[0])
  assert.deepEqual(data.record.values, { cabins: 0, sail: false })
  for (const { kind, target } of data.record.links) assert.deepEqual(links(data, kind), [target])
  assert.deepEqual(links(read(p, "character", "ash"), "entry"), ["ship"])
})

test("portrait, map and cover assets precede auxiliary media, even when filenames are identical", () => {
  const p = story()
  const [, map, study] = p.assets
  for (const [kind, id] of [
    ["character", "ash"],
    ["entry", "ship"],
  ])
    assert.deepEqual(read(p, kind, id).context.assets, [study, map])
  assert.deepEqual(read(p, "location", "pier").context.assets, [map, study])
  assert.deepEqual(read(p, "scene", "pier").context.assets, [map])
  const ref = read(p, "asset", "study")
  assert.deepEqual(ref.record, study)
  assert.deepEqual(links(ref, "character"), ["ash"])
  assert.deepEqual(links(ref, "location"), ["pier"])
  assert.deepEqual(links(ref, "entry"), ["ship"])
  assert.deepEqual(links(ref, "scene"), [])
  assert.deepEqual(links(read(p, "asset", "other"), "entry"), [])
  p.assets[2] = { ...image("study", 9), name: "Revised.png" }
  assert.deepEqual(read(p, "character", "ash").context.assets, [p.assets[2], map])
  assert.equal(ref.record.name, "Study.png")
})

test("reference limits flag overflow only when distinct links or media actually exceed capacity", () => {
  const p = { characters: [{ id: "solo", name: "Solo" }], scenes: [] }
  for (let i = 0; i < 256; i++) p.scenes.push({ ...scene(String(i), "Walk"), castIds: ["solo"] })
  const cast = () => read(p, "character", "solo").context
  assert.equal(cast().labels.length, 256)
  assert.equal(cast().truncated, false)
  p.scenes.push({ ...scene("extra", "Walk"), castIds: ["solo"] })
  assert.equal(cast().truncated, true)
  assert.deepEqual(
    cast().labels.map((l) => l.targetId),
    p.scenes.slice(0, 256).map((s) => s.id),
  )
  p.assets = Array.from({ length: 65 }, (_, i) => image("art" + i, i))
  const first = p.scenes[0]
  first.assetIds = p.assets.slice(0, 64).map((a) => a.id)
  assert.equal(read(p, "scene", first.id).context.truncated, false)
  first.assetIds.push("art64")
  const result = read(p, "scene", first.id)
  assert.deepEqual(result.context.assets, p.assets.slice(0, 64))
  assert.equal(result.context.truncated, true)
})

test("picture references link both ways and orphaned IDs never displace a valid image", () => {
  const p = story()
  const bay = p.scenes[1]
  bay.shots = [
    {
      castIds: ["ash"],
      panels: [...Array.from({ length: 300 }, (_, i) => ({ imageId: "lost" + i })), { imageId: "other" }],
    },
  ]
  const board = read(p, "scene", "bay")
  assert.ok(links(board, "character").includes("ash"))
  assert.ok(links(board, "asset").includes("other"))
  assert.ok(links(read(p, "asset", "other"), "scene").includes("bay"))
  assert.ok(links(read(p, "character", "ash"), "scene").includes("bay"))
})
