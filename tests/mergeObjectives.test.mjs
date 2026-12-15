import { test } from "node:test"
import assert from "node:assert/strict"
import { mergeContext } from "../src/mergeContext.ts"
import { approvalChanges, resultChanges } from "../src/mergeModel.ts"
import { makeProject, makeScene, makeChoice } from "../src/model.ts"
import { projectChanges } from "../src/projectChanges.ts"
import catalog from "../src/messages.json" with { type: "json" }

const t = (key) => catalog.ui[key].en
const goal = ["objectives", "first"]
const stage = [...goal, "stages", "go"]
const item = (path, local, latest) => ({ path, local, latest, base: local, kind: "value", editable: false })

function project() {
  const p = makeProject("Southbound", "Pier")
  p.scenes[0].id = "dock"
  p.scenes[0].blocks = [{ id: "first", kind: "action", speaker: "", text: "A bell rings." }]
  p.scenes[0].choices = [{ ...makeChoice("city", "Go ashore"), id: "go" }]
  p.scenes.push({ ...makeScene("City"), id: "city" })
  p.objectives = [
    {
      id: "first",
      title: "Find the port",
      notes: "Keep the ending secret",
      published: false,
      stages: [
        {
          id: "enter",
          title: "Arrival",
          text: "Find the ferry.",
          notes: "",
          trigger: { kind: "scene", target: "dock" },
          outcome: "active",
          mode: "all",
          requires: [],
        },
        {
          id: "go",
          title: "Landing",
          text: "Reach the port.",
          notes: "",
          trigger: { kind: "choice", target: "go" },
          outcome: "completed",
          mode: "all",
          requires: ["enter"],
        },
      ],
    },
  ]
  return p
}

test("the merge review resolves trigger choices, scene numbers, prerequisites and stage wordings", () => {
  const p = project()
  const describe = mergeContext(p, p, p, t)
  const trigger = describe(
    item([...stage, "trigger"], { kind: "choice", target: "go" }, { kind: "scene", target: "city" }),
  )
  assert.equal(trigger.title, "Find the port")
  assert.match(trigger.subtitle, /Landing/)
  assert.match(trigger.local, /Take choice.*Pier.*Go ashore.*City/)
  assert.match(trigger.latest, /Enter scene.*City/)
  const rule = describe(
    item([...stage, "$requires"], { mode: "all", requires: ["enter"] }, { mode: "any", requires: [] }),
  )
  assert.equal(rule.field, t("objPrereqs"))
  assert.match(rule.local, /All of.*Arrival/)
  assert.equal(rule.latest, t("none"))
  const translated = describe(item([...stage, "translations", "pt-BR", "text"], "A", "B"))
  assert.match(translated.field, /Journal translation.*pt-BR/)
  assert.equal(translated.latest, "B")
  const order = describe(item([...goal, "stages", "$order"], ["enter", "go"], ["go", "enter"]))
  assert.match(order.latest, /1\. Landing\n2\. Arrival/)
  const reference = describe(
    item(["scenes", "dock", "choices", "go", "$references"], null, p.scenes[0].choices[0]),
  )
  assert.match(reference.latest, /Find the port.*Landing.*Reach the port/)
  const dependency = describe(
    item([...goal, "stages", "enter", "$references"], p.objectives[0].stages[0], null),
  )
  assert.match(dependency.local, /Landing/)
})

test("publication decisions identify the actual private text that would become visible", () => {
  const a = project(),
    b = structuredClone(a)
  b.objectives[0].published = true
  a.objectives[0].stages[1].translations = { de: { text: "Draft version", status: "draft" } }
  const info = mergeContext(a, a, b, t)(item([...goal, "$published"], false, true))
  assert.equal(info.field, t("objReview"))
  assert.match(info.local, /^Private\nLanding.*de.*Draft version/)
  assert.match(info.latest, /^Player journal/)
  assert.doesNotMatch(info.local, /Keep the ending secret/)
})

test("stage moves use one owner change, atomic trigger changes and a separate wording diff", () => {
  const a = project(),
    b = structuredClone(a)
  const moved = b.objectives[0].stages.pop()
  b.objectives.push({ id: "next", title: "Follow the path", notes: "", published: true, stages: [moved] })
  moved.requires = []
  moved.trigger = { kind: "scene", target: "city" }
  moved.text = "Walk to the square."
  const changes = resultChanges(a, b)
  const describe = mergeContext(a, a, b, t)
  const rows = changes.filter((c) => c.path[2] === "stages")
  assert.deepEqual(rows.map((c) => c.path.at(-1)).sort(), ["$objective", "requires", "text", "trigger"])
  const transfer = describe(rows.find((c) => c.path.at(-1) === "$objective"))
  assert.equal(transfer.local, "Find the port · Private")
  assert.equal(transfer.latest, "Follow the path · Player journal")
  const trigger = describe(rows.find((c) => c.path.at(-1) === "trigger"))
  assert.match(trigger.local, /Go ashore/)
  assert.match(trigger.latest, /Enter scene.*City/)
  const wording = describe(rows.find((c) => c.path.at(-1) === "text"))
  assert.equal(wording.field, t("objLog"))
  assert.equal(wording.latest, "Walk to the square.")
})

test("journal and script approval notices retain distinct contexts for coincident IDs", () => {
  const p = project()
  const notice = { status: false, pickup: false, locales: ["de"] }
  const rows = approvalChanges(p, [
    { ...notice, lineId: "go", objectiveId: "first" },
    { ...notice, lineId: "first", objectiveId: "first" },
    { ...notice, lineId: "go" },
    { ...notice, lineId: "first" },
  ])
  assert.equal(new Set(rows.map((r) => r.key)).size, 4)
  assert.deepEqual(
    rows.map((r) => r.text),
    ["A bell rings.", "Go ashore", "", "Reach the port."],
  )
  assert.equal(rows[2].title, "Find the port")
  assert.equal(rows[3].title, "Find the port · Landing")
})

test("history summarizes renamed, moved and deleted stages without private notes", () => {
  const a = project(),
    b = structuredClone(a)
  b.objectives[0].published = true
  b.objectives[0].stages.shift()
  b.objectives[0].stages[0].requires = []
  b.objectives[0].stages[0].title = "At the gate"
  const changes = projectChanges(a, b, t)
  assert.ok(changes.some((c) => c.key === "edited" && c.name.includes("Player journal")))
  assert.ok(changes.some((c) => c.key === "edited" && c.name.includes("1 · At the gate · Completed")))
  assert.ok(changes.some((c) => c.key === "removed" && c.name.includes("Arrival")))
  assert.doesNotMatch(JSON.stringify(changes), /Keep the ending secret/)
})
