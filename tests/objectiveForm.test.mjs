import { test } from "node:test"
import assert from "node:assert/strict"
import { objectiveIndex } from "../src/objectiveModel.ts"
import {
  objectiveDraft,
  objectiveProblem,
  saveObjective,
  deleteObjective,
  dependentStages,
  earlierStages,
} from "../src/objectiveForm.ts"

const copies = {
  it: { text: "Traccia", status: "final" },
  en: { text: "Signal", status: "draft" },
  "en-GB": { text: "Track", status: "review" },
}
function stage(id, requires = []) {
  return {
    id,
    title: "Stage " + id,
    text: "Entry " + id,
    notes: "Keep",
    trigger: { kind: "scene", target: "start" },
    translations: copies,
    outcome: "active",
    mode: "all",
    requires,
  }
}
function fixture() {
  return {
    id: "book",
    revision: 5,
    characters: [{ id: "keeper", name: "Keeper" }],
    locations: [{ id: "hall", name: "Hall" }],
    storylines: [{ id: "search", title: "Search" }],
    scenes: [
      { id: "start", title: "Start", choices: [{ id: "go", target: "gate", label: "Travel" }] },
      { id: "gate", title: "Gate", choices: [] },
    ],
    objectives: [
      {
        id: "main",
        title: "Find a way out",
        notes: "Private",
        published: true,
        translations: copies,
        stages: [stage("a"), stage("b", ["a"]), { ...stage("c", ["a", "b"]), mode: "any" }],
      },
      { id: "other", title: "Wait", notes: "", published: false, stages: [stage("z")] },
    ],
  }
}

const modify = (draft, changes) => ({ ...draft, value: { ...draft.value, ...changes } })
const edit = (project, id) => objectiveDraft(project, { kind: "stage", objectiveId: "main", id })
const issue = (project, draft) => objectiveProblem(project, draft, objectiveIndex(project))
const save = (project, draft) => saveObjective(project, draft, objectiveIndex(project))

test("new objectives start private, keep valid links, and reject missing targets", () => {
  const project = fixture()
  const draft = objectiveDraft(project, {
    kind: "objective",
    characterId: "keeper",
    locationId: "hall",
    storylineId: "search",
  })
  assert.equal(draft.value.published, false)
  assert.equal(issue(project, draft), "eventNameHint")
  const ready = modify(draft, { title: "  Reach the hall  " })
  const result = save(project, ready)
  assert.deepEqual(result.objective, { ...draft.value, title: "Reach the hall" })
  assert.equal(result.project.objectives.at(-1), result.objective)
  for (const key of ["characterId", "locationId", "storylineId"]) {
    assert.equal(save(project, modify(ready, { [key]: "gone" })), undefined)
  }
  assert.equal(project.objectives.length, 2)
})

test("a draft can be untriggered or have an empty entry, while selected targets must match their kind", () => {
  const project = fixture()
  const ready = modify(edit(project), { title: "Begin" })
  const result = save(project, ready)
  assert.equal(result.stage.text, "")
  assert.equal(result.stage.trigger, undefined)
  assert.equal(result.stage.outcome, "active")
  assert.deepEqual(result.stage.requires, [])
  assert.equal(result.objective.stages.at(-1), result.stage)
  for (const [kind, target] of [
    ["scene", "go"],
    ["choice", "gate"],
    ["choice", ""],
  ]) {
    assert.equal(issue(project, modify(ready, { trigger: { kind, target } })), "objDetached")
  }
  const trigger = { kind: "choice", target: "go" }
  const linked = objectiveDraft(project, { kind: "stage", objectiveId: "main", trigger })
  assert.deepEqual(save(project, modify(linked, { title: "Go" })).stage.trigger, trigger)
})

test("only changes to the title and public journal wording reset approval, while preserving all locales", () => {
  const project = fixture()
  const prior = structuredClone(project)
  const heading = objectiveDraft(project, { kind: "objective", id: "main" })
  const note = save(project, modify(heading, { notes: "Synopsis", published: false }))
  assert.equal(note.objective.translations, copies)
  const revised = { ...copies, it: { ...copies.it, status: "review" } }
  const renamed = save(project, modify(heading, { title: "Look for an exit" }))
  assert.deepEqual(renamed.objective.translations, revised)
  assert.equal(renamed.objective.stages, heading.original.stages)
  const second = edit(project, "b")
  assert.equal(
    save(project, modify(second, { title: "Another internal title", outcome: "failed" })).stage.translations,
    copies,
  )
  const changed = save(project, modify(second, { text: " Updated\n" }))
  assert.deepEqual(changed.stage.translations, revised)
  assert.equal(changed.stage.text, " Updated\n")
  assert.equal(changed.objective.translations, copies)
  assert.equal(changed.objective.stages[0], heading.original.stages[0])
  assert.deepEqual(project, prior)
})

test("prerequisites must be distinct earlier siblings, including the boundary of 64", () => {
  const project = fixture()
  const middle = edit(project, "b")
  assert.deepEqual(
    earlierStages(middle.parent, middle.value.id).map((s) => s.id),
    ["a"],
  )
  for (const requires of [["b"], ["c"], ["z"], ["a", "a"], ["unknown"]]) {
    assert.equal(issue(project, modify(middle, { requires })), "objOrder")
  }
  assert.ok(save(project, modify(middle, { requires: [], mode: "any" })))
  project.objectives[0].stages = Array.from({ length: 65 }, (_, i) => stage("n" + i))
  const ids = project.objectives[0].stages.map((s) => s.id)
  const ready = modify(edit(project), { title: "Then", requires: ids.slice(0, 64) })
  assert.ok(save(project, ready))
  assert.equal(issue(project, modify(ready, { requires: ids })), "objPrereqHint")
})

test("deleting an in-use stage requires explicit unlinking and leaves other prerequisites and stages intact", () => {
  const project = fixture()
  const prior = structuredClone(project)
  const first = edit(project, "a")
  assert.deepEqual(
    dependentStages(first).map((s) => s.id),
    ["b", "c"],
  )
  assert.equal(deleteObjective(project, first), undefined)
  const result = deleteObjective(project, first, true)
  assert.equal(result.stage, undefined)
  assert.deepEqual(result.objective.stages, [stage("b"), { ...stage("c", ["b"]), mode: "any" }])
  assert.equal(result.project.objectives[1], project.objectives[1])
  const deleted = deleteObjective(project, objectiveDraft(project, { kind: "objective", id: "main" }))
  assert.equal(deleted.objective, undefined)
  assert.deepEqual(deleted.project.objectives, [project.objectives[1]])
  assert.deepEqual(project, prior)
})

test("missing records, stale objectives and ID reuse cannot overwrite existing data", () => {
  const project = fixture()
  assert.equal(edit(project, "missing"), undefined)
  assert.equal(objectiveDraft(project, { kind: "objective", id: "missing" }), undefined)
  const latest = { ...project, objectives: structuredClone(project.objectives) }
  const one = edit(project, "a")
  assert.equal(save(latest, one), undefined)
  assert.equal(deleteObjective(latest, one, true), undefined)
  assert.equal(save({ ...project, id: "copy" }, edit(project, "b")), undefined)
  for (const id of ["other", "z"]) {
    assert.equal(issue(project, modify(edit(project), { title: "New", id })), "staleEdit")
    assert.equal(issue(project, modify(one, { id })), "staleEdit")
  }
  const independent = {
    ...project,
    revision: 6,
    objectives: [...project.objectives, { id: "new", stages: [] }],
  }
  assert.equal(save(independent, one).project.objectives.at(-1), independent.objectives.at(-1))
})

test("UTF-8 byte caps accept exact boundaries and reject overflows and control characters in names", () => {
  const project = fixture()
  const title = "🌕".repeat(256)
  const text = "🌕".repeat(16384)
  const ready = modify(edit(project), { title, text })
  assert.ok(save(project, ready))
  for (const value of [title + "x", " \n ", "A\tB"]) {
    assert.equal(issue(project, modify(ready, { title: value })), "eventNameHint")
  }
  assert.equal(issue(project, modify(ready, { text: text + "x" })), "objLogLimit")
})

test("project-wide objective and stage caps still allow existing records to be edited", () => {
  const project = fixture()
  project.objectives[1].stages = Array.from({ length: 9997 }, (_, i) => stage("s" + i))
  project.objectives.push(...Array.from({ length: 998 }, (_, i) => ({ id: "o" + i, stages: [] })))
  assert.equal(issue(project, modify(edit(project), { title: "Begin" })), "objLimitReached")
  assert.equal(issue(project, objectiveDraft(project, { kind: "objective" })), "objLimitReached")
  assert.ok(save(project, edit(project, "b")))
  assert.ok(save(project, objectiveDraft(project, { kind: "objective", id: "main" })))
})
