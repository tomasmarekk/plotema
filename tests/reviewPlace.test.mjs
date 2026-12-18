import test from "node:test"
import assert from "node:assert/strict"
import { overviewFor, reviewFilterFor, threadSearchFor } from "../src/reviewPlace.ts"
import { reviewScopes } from "../src/reviewModel.ts"

test("the project inbox and the manuscript share every filter and preserve the queue offset", () => {
  for (const scope of reviewScopes) {
    for (const status of ["all", "noteOpen", "noteResolved"]) {
      const filter = { status, scope, query: "night shift" }
      const search = threadSearchFor({ filter, offset: 80 })
      assert.equal(search.offset, 80)
      assert.deepEqual(reviewFilterFor(search), filter)
      const request = overviewFor(search, "quay", "Alex", "alex")
      assert.ok(request.scope)
      if (scope === "noteHere") assert.deepEqual(request.scope, { scene: "quay" })
      if (scope === "noteMine") assert.deepEqual(request.scope, { assigned: ["Alex", "alex", "@alex"] })
    }
  }
})

test("legacy high priority means open high priority and long searches preserve code points", () => {
  const filter = { status: "noteOpen", scope: "notePriority", query: "x".repeat(159) + "🌙" }
  const search = threadSearchFor({ filter: { ...filter, query: filter.query + "..." }, offset: 0 })
  assert.equal(search.query, filter.query)
  assert.deepEqual(reviewFilterFor({ ...search, scope: "all", status: "high" }), filter)
  assert.deepEqual(overviewFor({ ...search, scope: "noteMine" }, "s", "Morgan").scope, { assigned: ["Morgan"] })
})
