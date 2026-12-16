import assert from "node:assert/strict"
import test from "node:test"
import { extendVisits } from "../src/reconnect.ts"

const sample = {
  name: "Arrival",
  scenes: ["port", "port", "home"],
  route: { start: "port", initial: ["late"], initialValues: { a: 2 }, path: ["again", "back"] },
}
const index = {
  choices: new Map([
    ["up", { scene: { id: "port" }, choice: { target: "a" } }],
    ["out", { scene: { id: "a" }, choice: { target: "b" } }],
    ["leave", { scene: { id: "home" }, choice: { target: "c" } }],
  ]),
}
const links = [0, 1]
  .flatMap((at) => [
    { at, link: "up" },
    { at, link: "out" },
  ])
  .concat({ at: 2, link: "leave" })
const proposal = { links, result: { steps: 7 }, stamp: "ok" }

test("replay inserts the exact sequence at every visit while retaining starting state", () => {
  const { visits, play } = extendVisits(sample, proposal, index)
  assert.deepEqual(
    visits.map((v) => v.scene),
    ["port", "a", "b", "port", "a", "b", "home", "c"],
  )
  assert.deepEqual(
    visits.map((v) => v.at),
    [0, 0, 0, 1, 1, 1, 2, 2],
  )
  assert.deepEqual(play.route, {
    ...sample.route,
    path: ["up", "out", "again", "up", "out", "back", "leave"],
  })
  assert.deepEqual(
    visits.slice(1).map((v) => v.via),
    play.route.path,
  )
  assert.deepEqual(sample.route.path, ["again", "back"])
})
test("failed, incomplete, or unavailable suggestions cannot launch a replay", () => {
  for (const patch of [
    { stamp: null },
    { links: null },
    { links: links.slice(2) },
    { links: [...links, { at: 3, link: "up" }] },
  ])
    assert.equal(extendVisits(sample, { ...proposal, ...patch }, index).play, undefined)
  assert.equal(extendVisits(sample, proposal, { choices: new Map() }).play, undefined)
})

test("a choice can cross several inserted scenes before the old arrival, then a split", () => {
  const local = {
    choices: new Map([
      ...index.choices,
      ["back", { scene: { id: "port" }, choice: { target: "shore" } }],
      ["dock", { scene: { id: "shore" }, choice: { target: "pier" } }],
      ["land", { scene: { id: "pier" }, choice: { target: "home" } }],
    ]),
  }
  const combined = {
    ...proposal,
    result: { steps: 5 },
    links: [
      { at: 2, before: "shore", link: "dock" },
      { at: 2, before: "pier", link: "land" },
      { at: 2, link: "leave" },
    ],
  }
  const { visits, play } = extendVisits(sample, combined, local)
  assert.deepEqual(
    visits.map((v) => v.scene),
    ["port", "port", "shore", "pier", "home", "c"],
  )
  assert.deepEqual(
    visits.map((v) => v.inserted),
    [false, false, true, true, false, true],
  )
  assert.deepEqual(play.route.path, ["again", "back", "dock", "land", "leave"])
  assert.deepEqual(
    visits.slice(1).map((v) => v.via),
    play.route.path,
  )
  for (const id of ["back", "dock", "land"]) {
    const choices = new Map(local.choices)
    choices.set(id, { ...choices.get(id), choice: { target: "somewhere" } })
    assert.equal(extendVisits(sample, combined, { choices }).play, undefined)
  }
})
