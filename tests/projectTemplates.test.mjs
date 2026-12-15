import assert from "node:assert/strict"
import test from "node:test"
import catalog from "../src/messages.json" with { type: "json" }
import {
  configure,
  defaults,
  maxTemplateBytes,
  preview,
  quantity,
  sizes,
  starter,
  starterIds,
  templateProblem,
} from "../src/projectTemplates.ts"

const translate = (language) => (key) => {
  const value = catalog.ui[key]?.[language]
  assert.ok(value?.trim(), language + " is missing " + key)
  return value
}
const en = translate("en")

test("the full starter catalog produces usable templates in each writing language", () => {
  const counts = { blank: 1, film: 8, series: 20, novel: 16, stage: 6, audio: 5, fork: 6, hub: 5 }
  assert.deepEqual(new Set(starterIds), new Set(Object.keys(counts)))
  assert.equal(maxTemplateBytes, 2 * 1024 * 1024)
  for (const locale of Object.keys(catalog.languages)) {
    const t = translate(locale)
    const names = new Set()
    for (const kind of starterIds) {
      const template = starter(kind, t)
      const context = locale + " " + kind
      assert.equal(template.format, "plotema-template-1")
      assert.equal(templateProblem([], template.name, template.description), undefined, context)
      assert.ok(template.description.trim(), context)
      names.add(template.name)
      const { rows, scenes, reachable } = preview(template)
      assert.equal(scenes.length, counts[kind], context)
      assert.equal(template.start, 0)
      assert.equal(reachable, kind === "fork" || kind === "hub" ? scenes.length : 1, context)
      for (const { node } of rows) {
        assert.ok(node.title.trim() && Buffer.byteLength(node.title) <= 1024, context)
        if (node.type === "scene") assert.deepEqual(Object.keys(node).sort(), ["title", "type"])
      }
      assert.ok(Buffer.byteLength(JSON.stringify(template)) <= maxTemplateBytes)
    }
    assert.equal(names.size, starterIds.length, locale)
    assert.equal(starter("blank", t).outline[0].title, t("scene") + " 1")
    assert.equal(starter("film", t).outline[0].children[1].title, t("ptCatalyst"))
    assert.equal(starter("series", t).storylines[1].title, t("ptArcB"))
    assert.equal(starter("novel", t).outline[1].title, t("chapter") + " 2")
    assert.equal(starter("stage", t).worldTemplates[0].name, t("ptProps"))
    assert.equal(starter("audio", t).lineFields[0].name, t("ptMusic"))
    assert.equal(starter("fork", t).links[0].label, t("ptRoute") + " 1")
    assert.equal(starter("hub", t).links.at(-1).label, t("ptReturn"))
  }
})

test("film beats stay in three acts and each starter is independent", () => {
  const film = starter("film", en)
  assert.deepEqual(
    film.outline.map((group) => [group.kind, group.title, group.children.length]),
    [
      ["act", "Act 1", 3],
      ["act", "Act 2", 3],
      ["act", "Act 3", 2],
    ],
  )
  const { scenes, outgoing } = preview(film)
  assert.deepEqual(scenes, [
    "Opening image",
    "Inciting incident",
    "Turning point",
    "Rising action",
    "Midpoint",
    "Setback",
    "Climax",
    "Resolution",
  ])
  assert.ok(outgoing.every((row) => !row.length))
  film.outline[0].children[0].title = "Exterior platform"
  film.links.push({ from: 0, to: 1, label: "Board the train" })
  const next = starter("film", en)
  assert.equal(next.outline[0].children[0].title, "Opening image")
  assert.deepEqual(next.links, [])
})

test("sequential playback follows every included scene and preserves the branching presets", () => {
  for (const kind of starterIds) {
    const sequenced = starter(kind, en, {}, true)
    const { scenes, reachable, outgoing } = preview(sequenced)
    assert.equal(reachable, scenes.length, kind)
    if (kind === "fork" || kind === "hub") assert.deepEqual(sequenced, starter(kind, en))
    else {
      assert.equal(sequenced.links.length, scenes.length - 1)
      for (let i = 0; i < scenes.length; i++)
        assert.deepEqual(outgoing[i], i === scenes.length - 1 ? [] : [i + 1])
    }
  }
})

test("episode-local A and B beats refer to the correct flattened scenes even at the season limit", () => {
  const series = starter("series", en, { episodes: 1000 })
  assert.equal(series.outline.length, 52)
  assert.deepEqual(
    series.storylines.map((s) => s.title),
    ["Storyline A", "Storyline B"],
  )
  const [a, b] = series.storylines
  assert.notEqual(a.color, b.color)
  assert.equal(a.scenes.length, 52 * 4)
  assert.equal(b.scenes.length, 52 * 2)
  for (const [episode, group] of series.outline.entries()) {
    assert.equal(group.kind, "episode")
    assert.equal(group.title, "Episode " + (episode + 1))
    assert.deepEqual(
      group.children.map((c) => c.title),
      ["Cold open", "Act 1", "Act 2", "Act 3", "Tag"],
    )
    const offset = episode * 5
    assert.deepEqual(a.scenes.slice(episode * 4, episode * 4 + 4), [
      offset,
      offset + 1,
      offset + 3,
      offset + 4,
    ])
    assert.deepEqual(b.scenes.slice(episode * 2, episode * 2 + 2), [offset + 2, offset + 3])
  }
})

test("quantities default on non-finite input, round, and clamp to each allowed interval", () => {
  assert.deepEqual(sizes, {
    series: ["episodes"],
    novel: ["chapters", "perChapter"],
    stage: ["perAct"],
    fork: ["routes"],
    hub: ["topics"],
  })
  for (const [key, min, max, initial] of [
    ["episodes", 1, 52, 4],
    ["chapters", 1, 100, 8],
    ["perChapter", 1, 20, 2],
    ["perAct", 1, 20, 3],
    ["routes", 2, 8, 2],
    ["topics", 1, 24, 3],
  ]) {
    for (const n of [undefined, NaN, Infinity, -Infinity])
      assert.equal(quantity(key, { [key]: n }), initial, key)
    assert.equal(quantity(key, { [key]: min - 100 }), min, key)
    assert.equal(quantity(key, { [key]: max + 100 }), max, key)
    assert.equal(quantity(key, { [key]: min + 0.49 }), min, key)
    assert.equal(quantity(key, { [key]: min + 0.5 }), min + 1, key)
  }
  const novel = starter("novel", en, { chapters: 100, perChapter: 20 })
  const book = preview(novel)
  assert.equal(book.scenes.length, 2000)
  assert.equal(book.scenes.at(-1), "Scene 20")
  assert.equal(book.rows.at(-21).index, 1980)
  assert.equal(book.rows.at(-21).size, 20)
  assert.equal(book.rows.at(-21).node.title, "Chapter 100")
  assert.ok(Buffer.byteLength(JSON.stringify(novel)) < maxTemplateBytes)
})

test("theatre and audio retain different schemas with no field values", () => {
  const play = starter("stage", en, { perAct: 20 })
  assert.deepEqual(
    play.outline.map((n) => [n.kind, n.children.length]),
    [
      ["act", 20],
      ["act", 20],
    ],
  )
  assert.equal(play.worldTemplates.length, 1)
  assert.equal(play.worldTemplates[0].name, "Props")
  assert.deepEqual(play.worldTemplates[0].fields, [
    { name: "Material", kind: "text" },
    { name: "Quantity", kind: "number" },
  ])
  assert.deepEqual(play.lineFields, [])
  const audio = starter("audio", en)
  assert.deepEqual(preview(audio).scenes, ["Intro", "Sequence 1", "Sequence 2", "Sequence 3", "Outro"])
  assert.deepEqual(audio.lineFields, [
    { name: "Music cue", kind: "text" },
    { name: "Microphone direction", kind: "text" },
  ])
  assert.deepEqual(audio.worldTemplates, [])
})

test("every fork route rejoins at one shared scene and can reach either ending", () => {
  for (const routes of [2, 3, 8]) {
    const fork = starter("fork", en, { routes })
    const { scenes, outgoing, levels, reachable } = preview(fork)
    const branches = Array.from({ length: routes }, (_, i) => i + 1)
    const join = routes + 1
    assert.equal(reachable, routes + 4)
    assert.deepEqual(levels, [[0], branches, [join], [join + 1, join + 2]])
    assert.deepEqual(outgoing[0], branches)
    for (const path of branches) {
      assert.deepEqual(outgoing[path], [join])
      assert.ok(fork.links.some((edge) => edge.from === path && edge.to === join && edge.label === ""))
    }
    assert.deepEqual(scenes.slice(join), ["Reunion", "Ending 1", "Ending 2"])
    assert.deepEqual(outgoing.slice(join), [[join + 1, join + 2], [], []])
    for (const { from, to, label } of fork.links)
      if (from === 0 || from === join) assert.equal(label, scenes[to])
  }
})

test("every conversation topic loops to the same hub and the exit has no further choices", () => {
  for (const topics of [1, 3, 24]) {
    const hub = starter("hub", en, { topics })
    const { scenes, outgoing, levels, reachable } = preview(hub)
    const exit = topics + 1
    assert.equal(reachable, topics + 2)
    assert.deepEqual(levels, [[0], Array.from({ length: topics + 1 }, (_, i) => i + 1)])
    assert.equal(scenes[exit], "Leave")
    assert.deepEqual(outgoing[exit], [])
    assert.equal(hub.links.length, 2 * topics + 1)
    assert.deepEqual(
      hub.links.filter((e) => e.from === 0).map((e) => e.label),
      scenes.slice(1),
    )
    for (let topic = 1; topic <= topics; topic++) {
      assert.deepEqual(outgoing[topic], [0])
      assert.ok(hub.links.some((e) => e.from === topic && e.label === "Return to topics"))
    }
  }
})

test("extraction defaults to anonymous structure and never silently re-enables excluded labels", () => {
  assert.deepEqual(defaults, {
    outline: true,
    names: false,
    links: false,
    labels: false,
    storylines: false,
    lineFields: false,
    worldTemplates: false,
  })
  const all = Object.freeze({
    ...defaults,
    names: true,
    links: true,
    labels: true,
    storylines: true,
    lineFields: true,
    worldTemplates: true,
  })
  const noLinks = configure(all, "links", false)
  assert.deepEqual(noLinks, { ...all, links: false, labels: false })
  assert.deepEqual(configure(noLinks, "labels", true), noLinks)
  assert.equal(configure(noLinks, "links", true).labels, false)
  const schema = configure(all, "outline", false)
  assert.deepEqual(schema, { ...all, outline: false, names: false, links: false, labels: false })
  for (const key of ["links", "labels", "names"]) assert.deepEqual(configure(schema, key, true), schema)
  assert.deepEqual(configure(schema, "outline", true), { ...schema, outline: true })
  assert.deepEqual(configure(all, "names", false), { ...all, names: false })
})

test("nested preview keeps script order, empty groups and explicit link order from a later entry", () => {
  const scene = (title) => ({ type: "scene", title })
  const group = (title, children) => ({ type: "group", kind: "sequence", title, children })
  const template = {
    ...starter("blank", en),
    start: 2,
    outline: [
      scene("Unused"),
      group("Station", [
        group("Drafts", []),
        scene("Platform"),
        group("Loop", [scene("Signal"), scene("Tunnel")]),
      ]),
      scene("Platform"),
    ],
    links: [
      { from: 2, to: 4, label: "East" },
      { from: 2, to: 1, label: "West" },
      { from: 2, to: 1, label: "Express" },
      { from: 4, to: 3, label: "Walk" },
      { from: 1, to: 3, label: "Run" },
      { from: 3, to: 2, label: "Repeat" },
    ],
    lineFields: [{ name: "Channel", kind: "list", options: ["Near", "Far"] }],
    storylines: [{ title: "Dispatch", color: "#203040", scenes: [2, 4] }],
  }
  const before = structuredClone(template)
  const { rows, scenes, levels, reachable, outgoing } = preview(template)
  assert.deepEqual(scenes, ["Unused", "Platform", "Signal", "Tunnel", "Platform"])
  assert.deepEqual(
    rows.map(({ node, depth, index, size }) => [node.title, depth, index, size]),
    [
      ["Unused", 0, 0, 1],
      ["Station", 0, 1, 3],
      ["Drafts", 1, 1, 0],
      ["Platform", 1, 1, 1],
      ["Loop", 1, 2, 2],
      ["Signal", 2, 2, 1],
      ["Tunnel", 2, 3, 1],
      ["Platform", 0, 4, 1],
    ],
  )
  assert.deepEqual(outgoing, [[], [3], [4, 1, 1], [2], [3]])
  assert.deepEqual(levels, [[2], [4, 1], [3]])
  assert.equal(reachable, 4)
  assert.deepEqual(template, before)
})

test("template titles and descriptions enforce separate UTF-8 byte and control character limits", () => {
  const name = "🚂".repeat(30)
  const description = "🚂".repeat(1024)
  assert.equal(templateProblem([], "  " + name + "  ", description), undefined)
  assert.equal(templateProblem([], name + "a", ""), "ptNameHint")
  for (const bad of [
    "",
    "   ",
    "Sky\nLine",
    "Sky\tLine",
    "Sky\u0085Line",
    "Sky\u2028Line",
    "Sky\u2029Line",
  ]) {
    assert.equal(templateProblem([], bad, ""), "ptNameHint", JSON.stringify(bad))
  }
  assert.equal(templateProblem([], "Transit", "One\r\nTwo\tThree"), undefined)
  assert.equal(templateProblem([], "Transit", description + "a"), "invalid")
  assert.equal(templateProblem([], "Transit", "One\u0000Two"), "invalid")
})

test("normalized duplicate detection exempts only the updated entry, including at the library limit", () => {
  const library = Array.from({ length: 64 }, (_, i) => ({
    id: String(i),
    version: 1,
    updatedAt: 1,
    description: "",
    name: "Transit " + i,
  }))
  library[0].name = "Café"
  const partial = library.slice(0, 63)
  assert.equal(templateProblem(partial, "  CAFE\u0301 ", ""), "ptUsed")
  assert.equal(templateProblem(partial, "Cafe", ""), undefined)
  assert.equal(templateProblem(library, "Second season", ""), "ptLimit")
  assert.equal(templateProblem(library, "  CAFE\u0301 ", "", "0"), undefined)
  assert.equal(templateProblem(library, "  CAFE\u0301 ", "", "1"), "ptUsed")
  assert.equal(templateProblem(library, "Second season", "", "1"), undefined)
})
