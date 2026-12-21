import assert from "node:assert/strict"
import test from "node:test"
import { addReady, findEdits, resolveEdits, selection, workbookLines } from "../src/wordReviewModel.ts"

const dialogue = (id, speaker, text) => ({ id, kind: "dialogue", speaker, text })
const project = {
  characters: [
    { id: "m", name: "Mira" },
    { id: "a", name: "Anton" },
  ],
  scenes: [
    {
      id: "s1",
      title: "Platform",
      blocks: [
        { id: "cue", kind: "action", text: "A train arrives." },
        { ...dialogue("early", "m", "At noon."), meta: { direction: "Barely audible." } },
        dialogue("reply", "a", "Of course."),
      ],
    },
    { id: "s2", title: "Gate", omitted: true, blocks: [dialogue("cut", "m", "Wait.")] },
    { id: "s3", title: "Platform", blocks: [dialogue("late", "m", "At three?")] },
  ],
}
test("a review batch preserves grid order, counts only scoped omissions and never repeats a line", () => {
  const batch = { ids: ["late", "removed", "reply", "cut", "early", "cue", "late"] }
  const lines = (mode, index, speaker = "") => {
    const { visible, omitted } = workbookLines(project, batch, mode, index, speaker)
    return [visible.map((row) => row.id), omitted]
  }
  assert.deepEqual(lines("batch", 0), [["late", "reply", "early"], 1])
  assert.deepEqual(lines("batch", 0, "a"), [["reply"], 0])
  assert.deepEqual(lines("batch", 0, "m"), [["late", "early"], 1])
  assert.deepEqual(lines("all", 2), [["early", "reply", "late"], 1])
  assert.deepEqual(lines("current", 1), [[], 1])
  assert.deepEqual(lines("current", 2), [["late"], 0])
  assert.deepEqual(workbookLines(project, { ids: ["reply"] }, "batch", 0, "m"), { visible: [], omitted: 0 })
})

test("independent proposals keep their cell identity across filters but count a line for approval only once", () => {
  const cell = (address, field, state) => ({
    id: "change-" + address,
    sceneId: "s1",
    speaker: "m",
    state,
    recheck: true,
    cell: { address, lineId: "early", field },
  })
  const view = resolveEdits(project, {
    scenes: [["s1", "Pier"]],
    speakers: [["m", "May"]],
    rows: [cell("F32", "text", "ready"), cell("H32", "direction", "context")],
  })
  assert.equal(view[1].current.block.text, "At noon.")
  const match = (q, field) => findEdits(view, "all", q, new Set(), field)
  assert.equal(match("h32").visible[0].id, "change-H32")
  assert.equal(match("early", "direction").counts.wrConflict, 1)
  assert.equal(match("Audible", "text").counts.wrReady, 1)
  assert.equal(match("Pier").counts.all, 2)
  assert.equal(match("Platform").counts.all, 2)
  const choices = addReady(new Set(), view)
  assert.deepEqual([...choices], ["change-F32"])
  choices.add("change-H32")
  assert.deepEqual(selection(view, choices), {
    lineIds: ["change-F32", "change-H32"],
    overrideIds: ["change-H32"],
    recheck: 1,
  })
})

test("paged returns search live context by line ID while keeping the reference and missing rows distinct", () => {
  const block = { ...dialogue("early", "m", "At noon."), meta: { direction: "Barely audible." } }
  const live = { scene: { id: "s1", title: "Platform" }, name: "Mira", block }
  const change = {
    id: "early:7",
    sceneId: "s1",
    speaker: "m",
    state: "context",
    cell: { address: "H2", lineId: "early", field: "direction" },
  }
  const view = resolveEdits(
    { characters: [], scenes: [] },
    {
      scenes: [["s1", "Pier"]],
      speakers: [["m", "May"]],
      live: [live],
      rows: [
        change,
        {
          ...change,
          id: "removed:7",
          state: "gone",
          cell: { ...change.cell, address: "H3", lineId: "removed" },
        },
      ],
    },
  )
  assert.equal(view[0].current, live)
  assert.equal(view[0].name, "May")
  assert.equal(view[1].current, undefined)
  for (const q of ["Platform", "Mira", "AUDIBLE", "noon", "H2"]) {
    assert.deepEqual(findEdits(view, "all", q, new Set(), "direction").visible, [view[0]])
  }
  assert.equal(addReady(new Set(), view).size, 0)
})
