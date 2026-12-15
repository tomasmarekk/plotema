import assert from "node:assert/strict"
import test from "node:test"
import { followWitness } from "../src/continuityModel.ts"
import { makeScene } from "../src/model.ts"
import { trackIndex, results, problem, resultLabel, summary, continuityCsv } from "../src/worldReading.ts"

const t = (key) => key

function project() {
  const block = (id) => ({ id, kind: "action", speaker: "", text: "PRIVATE action for " + id })
  const choices = ["accept", "refuse"].map((id) => ({
    id,
    label: "Continue",
    target: "port",
    condition: "",
    effect: "",
  }))
  return {
    scenes: [
      {
        ...makeScene("Registry"),
        id: "office",
        productionNumber: "4B",
        blocks: [block("door"), block("take")],
        choices,
      },
      { ...makeScene("Harbor"), id: "port", blocks: [block("open"), block("close")], choices: [] },
    ],
    world: {
      templates: [{ id: "prop", name: "Prop", fields: [] }],
      entries: [
        { id: "bag", name: "Mailbag", templateId: "prop", description: "PRIVATE bag" },
        { id: "ref", name: "Parcel", templateId: "prop" },
      ],
    },
    characters: [{ id: "ref", name: "Jo Lane", profile: { actor: "PRIVATE actor" } }],
    locations: [{ id: "ref", name: "Sorting room" }],
    assets: [{ id: "ref", name: "PRIVATE still", hash: "PRIVATE digest" }],
    worldTracks: [
      {
        id: "keeper",
        entryId: "bag",
        title: "Custody",
        initial: "shelf",
        notes: "PRIVATE track note",
        states: [
          { id: "shelf", label: "At the desk", link: { kind: "location", target: "ref" } },
          { id: "jo", label: "With courier", link: { kind: "character", target: "ref" }, assetId: "ref" },
          { id: "inside", label: "In box", link: { kind: "entry", target: "ref" } },
        ],
        events: [
          { id: "later", next: "shelf", note: "PRIVATE draft" },
          { id: "transfer", blockId: "open", expected: "jo", next: "inside", note: "PRIVATE staging" },
          { id: "end", blockId: "close", expected: "inside", note: "" },
          { id: "picked", blockId: "take", next: "jo", note: "" },
          { id: "verify", blockId: "open", expected: "inside", note: "" },
          { id: "draft", expected: "shelf", note: "" },
        ],
      },
      {
        id: "wear",
        entryId: "bag",
        title: "Condition",
        initial: "dry",
        notes: "",
        states: [
          { id: "dry", label: "Dry" },
          { id: "wet", label: "Wet" },
        ],
        events: [{ id: "rain", blockId: "open", next: "wet", note: "" }],
      },
      {
        id: "light",
        entryId: "ref",
        title: "Visibility",
        initial: "dim",
        notes: "PRIVATE lighting",
        states: [{ id: "dim", label: "Dim" }],
        events: [],
      },
    ],
  }
}

function check(values) {
  return {
    result: { trackId: "keeper", eventId: "transfer", sceneId: "port", complete: true, ...values },
    routes: [null],
  }
}

test("script order is independent of planning order and stable within a paragraph and across unplaced drafts", () => {
  const p = project()
  const original = structuredClone(p)
  const {
    tracks: [keeper, wear],
    anchors,
  } = trackIndex(p)
  assert.deepEqual(
    keeper.rows.map((r) => r.event.id),
    ["picked", "transfer", "verify", "end", "later", "draft"],
  )
  assert.deepEqual(
    keeper.rows.slice(0, 4).map((r) => r.position),
    [1, 1, 2, 1],
  )
  assert.equal(wear.rows[0].position, 1)
  assert.equal(keeper.byId.get("transfer").anchor, keeper.byId.get("verify").anchor)
  assert.equal(anchors.get("take").line, 2)
  assert.equal(anchors.get("take").label, "#4B")
  assert.equal(anchors.get("open").label, "02")
  assert.equal(keeper.byId.get("draft").anchor, undefined)
  assert.deepEqual(p, original)
  p.scenes[1].blocks.push(p.scenes[0].blocks.pop())
  const moved = trackIndex(p).tracks[0]
  assert.deepEqual(
    moved.rows.map((r) => r.event.id),
    ["transfer", "verify", "end", "picked", "later", "draft"],
  )
  assert.equal(moved.byId.get("picked").anchor.scene.id, "port")
  assert.equal(moved.byId.get("picked").anchor.line, 3)
})

test("state labels, typed targets and reference images keep independent identities across renames", () => {
  const p = project()
  const [keeper] = trackIndex(p).tracks
  assert.equal(keeper.entry.name, "Mailbag")
  assert.equal(keeper.states.get("jo").asset, p.assets[0])
  assert.equal(keeper.states.get("jo").target.name, "Jo Lane")
  assert.equal(keeper.states.get("shelf").target.name, "Sorting room")
  assert.equal(keeper.states.get("inside").target.name, "Parcel")
  for (const term of ["mailbag", "prop", "custody", "sorting room", "jo lane", "in box"])
    assert.ok(keeper.search.includes(term), term)
  p.characters[0].name = "Jules Lee"
  const renamed = trackIndex(p).tracks[0]
  assert.ok(renamed.search.includes("jules lee"))
  assert.ok(!renamed.search.includes("jo lane"))
  assert.equal(summary(renamed.track, renamed.byId.get("transfer").event, t), "With courier → In box")
  assert.equal(summary(renamed.track, renamed.byId.get("picked").event, t), "wctAny → With courier")
  assert.equal(summary(renamed.track, renamed.byId.get("verify").event, t), "In box → knNoChange")
})

test("a focused retry replaces only its own findings and retains its own route numbers", () => {
  const p = project()
  const { scenes } = trackIndex(p)
  const all = {
    complete: false,
    routes: [null, { parent: 0, choice: "accept" }],
    results: [
      check({ complete: false, success: 1 }).result,
      check({ trackId: "wear", eventId: "rain", success: 1 }).result,
    ],
  }
  const retry = {
    complete: true,
    routes: [null, { parent: 0, choice: "refuse" }, { parent: 0, choice: "accept" }],
    results: [check({ issue: "mismatch", actual: "shelf", failure: 1, success: 2 }).result],
  }
  const combined = results(all, retry)
  const route = (id, key) => {
    const { result, routes } = combined.get(id)
    return followWitness(p, scenes, routes, result[key], result.sceneId)?.path
  }
  assert.deepEqual(route("transfer", "failure"), ["refuse"])
  assert.deepEqual(route("transfer", "success"), ["accept"])
  assert.deepEqual(route("rain", "success"), ["accept"])
  assert.equal(combined.get("transfer").result.complete, true)
  assert.equal(results(all).get("transfer").result.complete, false)
  assert.equal(results().size, 0)
})

test("attention separates partial findings, unreachable events, omissions and unplaced drafts", () => {
  const p = project()
  const { byId } = trackIndex(p).tracks[0]
  const row = byId.get("transfer")
  assert.equal(problem(row), false)
  for (const [values, label, attention] of [
    [{ success: 0 }, "knMet", false],
    [{ issue: "unreachable" }, "knNoPath", true],
    [{ complete: false }, "ctPartial", true],
    [{ complete: false, success: 0 }, "ctPartial", true],
    [{ complete: false, failure: 0, issue: "mismatch" }, "wctMismatch", true],
    [{ success: 1, failure: 0, issue: "mismatch" }, "wctMismatch", true],
  ]) {
    const c = check(values)
    assert.equal(problem(row, c), attention)
    assert.equal(resultLabel(row, "paths", c), label)
  }
  assert.equal(
    resultLabel(byId.get("picked"), "paths", check({ eventId: "picked", success: 0 })),
    "wctChange",
  )
  assert.equal(problem(byId.get("draft")), true)
  assert.equal(resultLabel(byId.get("draft"), "paths"), "keUnplaced")
  p.scenes[1].omitted = true
  const omitted = trackIndex(p).tracks[0].byId.get("transfer")
  const skipped = check({ issue: "unplaced" })
  assert.equal(problem(omitted, skipped), true)
  assert.equal(resultLabel(omitted, "outline", skipped), "knOmit")
  assert.equal(resultLabel(omitted, "paths", check({ success: 0 })), "knMet")
})

test("scoped CSV exports chronological checks and route evidence flags without private source data", () => {
  const p = project()
  const [keeper] = trackIndex(p).tracks
  const checks = results({
    complete: false,
    routes: [null, { parent: 0, choice: "accept" }],
    results: [
      check({ eventId: "picked", sceneId: "office", success: 0 }).result,
      check({ failure: 0, success: 1, complete: false, issue: "mismatch", actual: "shelf" }).result,
      check({ eventId: "verify", issue: "unreachable" }).result,
      check({ eventId: "later", issue: "unplaced", sceneId: "" }).result,
    ],
  })
  const csv = continuityCsv([keeper], "paths", checks, t)
  assert.ok(csv.startsWith('\uFEFF"Entry ID"'))
  assert.ok(csv.endsWith("\r\n"))
  assert.doesNotMatch(csv, /PRIVATE|Condition|Visibility|Jo Lane|Sorting room|accept|refuse/)
  const [headers, first, transfer, verify, , later] = csv.trim().split("\r\n")
  assert.equal(headers.split(",").length, 19)
  assert.ok(first.endsWith('"picked","office","Registry","take",2,1,"","With courier","wctChange","",0,1,0'))
  assert.ok(
    transfer.endsWith(
      '"transfer","port","Harbor","open",1,1,"With courier","In box","wctMismatch","At the desk",1,1,1',
    ),
  )
  assert.ok(verify.includes('"open",1,2,"In box","","knNoPath","",0,0,0'))
  assert.ok(later.endsWith('"later","","","","","","","At the desk","keUnplaced","",0,0,0'))
})

test("spreadsheet controls and quotes in visible names, scene titles and state labels are escaped", () => {
  const p = project()
  p.world.entries[0].name = '=A1,"Mailbag"'
  p.worldTracks[0].title = " \u200B+SUM(A1)"
  p.worldTracks[0].states[0].label = "＠Harbor"
  p.scenes[0].title = "-10"
  const csv = continuityCsv([trackIndex(p).tracks[0]], "outline", results(), t)
  assert.ok(csv.includes('"\'=A1,""Mailbag"""'))
  assert.ok(csv.includes('"\' \u200B+SUM(A1)"'))
  assert.ok(csv.includes('"\'＠Harbor"'))
  assert.ok(csv.includes('"\'-10"'))
})

test("a track with no events still exports its initial state and a complete row of blank evidence", () => {
  const p = project()
  const idle = trackIndex(p).tracks[2]
  assert.equal(idle.rows.length, 0)
  assert.equal(idle.byId.size, 0)
  const [header, line, tail] = continuityCsv([idle], "outline", results(), t).split("\r\n")
  assert.equal(tail, "")
  assert.equal(header.split(",").length, 19)
  assert.equal(line, '"ref","Parcel","light","Visibility","Dim","ctOutline"' + ',""'.repeat(13))
  delete p.worldTracks
  assert.deepEqual(trackIndex(p).tracks, [])
})
