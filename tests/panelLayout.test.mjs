import test from "node:test"
import assert from "node:assert/strict"
import { defaultPanels, parsePanels, scriptTools } from "../src/panelLayout.ts"

const desktop = Object.freeze(defaultPanels(1450, 930))
const read = (value, fallback = desktop) => parsePanels(JSON.stringify(value), fallback)

test("initial panel sizes and visibility retain the original viewport breakpoints", () => {
  assert.deepEqual(desktop, {
    left: true,
    right: true,
    bottom: true,
    l: 246,
    r: 270,
    reviewsWidth: 360,
    referenceWidth: 462,
    referenceHeight: 0,
    stacked: false,
    h: 266,
    dock: "map",
    scriptTools: [...scriptTools],
  })
  assert.equal(defaultPanels(740, 800).left, false)
  assert.equal(defaultPanels(741, 800).left, true)
  assert.equal(defaultPanels(1060, 800).right, false)
  assert.equal(defaultPanels(1061, 800).right, true)
  assert.equal(defaultPanels(1000, 726).bottom, false)
  assert.equal(defaultPanels(1001, 725).bottom, false)
  assert.equal(defaultPanels(1001, 726).bottom, true)
  assert.equal(defaultPanels(1800, 1600).h, 286)
})

test("each layout preserves a personal tool order, including a deliberately empty bar", () => {
  assert.deepEqual(read({ scriptTools: ["read", null, "pgSelect", "read", "unknown"] }).scriptTools, [
    "read",
    "pgSelect",
  ])
  assert.deepEqual(read({ scriptTools: [] }).scriptTools, [])
  for (const scriptTools of [false, {}, "read", [null, "bad", "__proto__"]])
    assert.deepEqual(read({ scriptTools }), desktop)
})

test("old layouts retain saved choices, fill missing fields and discard unrelated state", () => {
  const original = { left: false, r: 386, h: 212, dock: "dialogue", bottom: false }
  const saved = { ...original, projectId: "private", unknown: {}, constructor: "ignored" }
  assert.deepEqual(read(saved), { ...desktop, ...original })
  for (const dock of ["map", "dialogue", "issues", "flags"]) {
    const complete = { ...desktop, dock, stacked: true, referenceHeight: 375, reviewsWidth: 465 }
    assert.deepEqual(read(complete, defaultPanels(390, 844)), complete)
  }
})

test("malformed storage returns the supplied fallback and invalid fields do not erase good ones", () => {
  for (const raw of [null, "", "{", "null", "true", "42", '"flags"', "[]"])
    assert.equal(parsePanels(raw, desktop), desktop)
  const fallback = Object.freeze({ ...desktop, dock: "flags", referenceHeight: 410 })
  assert.deepEqual(
    read(
      {
        left: "false",
        right: 0,
        bottom: false,
        stacked: [],
        l: "240",
        r: 278.5,
        reviewsWidth: null,
        referenceWidth: true,
        referenceHeight: -1,
        dock: "script",
        h: 272,
      },
      fallback,
    ),
    { ...fallback, bottom: false, h: 272 },
  )
  assert.deepEqual(parsePanels('{"referenceWidth":1e999,"dock":["map"]}', fallback), fallback)
})

test("stored dimensions respect fixed resize limits independently of the current screen", () => {
  const small = defaultPanels(320, 480)
  const minimum = { l: 195, r: 215, reviewsWidth: 306, referenceWidth: 320, referenceHeight: 160, h: 155 }
  const large = { l: 440, r: 490, reviewsWidth: 570, referenceWidth: 3200, referenceHeight: 1700, h: 1200 }
  assert.deepEqual(read(minimum, small), { ...small, ...minimum })
  assert.deepEqual(read(large, small), { ...small, ...large })
  for (const [key, values] of Object.entries({
    l: [194, 441],
    r: [214, 491],
    reviewsWidth: [305, 571],
    referenceWidth: [319, 1e9],
    referenceHeight: [159, 1e9],
    h: [0, -1, 1e9],
  })) {
    for (const value of values) assert.deepEqual(read({ [key]: value }), desktop, key)
  }
})

test("automatic reference height and a short window's initial dock height survive migration", () => {
  const short = defaultPanels(720, 390)
  assert.equal(short.h, 112)
  const fallback = { ...desktop, referenceHeight: 420 }
  assert.deepEqual(read(short, fallback), short)
})
