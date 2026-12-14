import assert from "node:assert/strict"
import test from "node:test"
import { roster, findPeople, transfer, grant, updatedAccess, accessFor } from "../src/projectAccess.ts"

const accounts = ["admin", "editor", "reviewer", "editor"].map((role, i) => ({
  username: "u" + i,
  displayName: ["Head", "Sam Green", "Robin King", "Sam Green"][i],
  role,
}))
const [admin, owner, reader, writer] = accounts
const initial = { accounts, version: 17, owner: owner.username, members: [] }

test("all invites start in review and only editors can be promoted", () => {
  const draft = grant(grant(initial, writer.username), reader.username)
  assert.equal(accessFor(draft, writer), "reviewer")
  assert.equal(accessFor(draft, admin), "owner")
  assert.equal(accessFor(initial, writer), null)
  assert.equal(grant(draft, reader.username, "editor"), draft)
  assert.equal(grant(draft, admin.username), draft)
  assert.equal(grant(draft, owner.username, null), draft)
  const upgraded = grant(draft, writer.username, "editor")
  assert.equal(accessFor(upgraded, writer), "editor")
  assert.equal(upgraded.members.length, 2)
  assert.equal(accessFor(grant(upgraded, writer.username, null), writer), null)
  assert.deepEqual(initial.members, [])
})

test("ownership handoff retains former editors once and never duplicates administrator access", () => {
  const draft = transfer(grant(initial, writer.username), writer.username)
  assert.deepEqual(updatedAccess("x", draft), {
    id: "x",
    owner: "u3",
    version: 17,
    members: [{ username: "u1", access: "editor" }],
  })
  assert.equal(transfer(initial, reader.username), initial)
  assert.equal(transfer(initial, "missing"), initial)
  assert.equal(accessFor(draft, owner), "editor")
  assert.equal(accessFor(draft, writer), "owner")
  assert.deepEqual(transfer(transfer(draft, admin.username), writer.username).members, draft.members)
})

test("removed identities and account downgrades remain discoverable for repair", () => {
  const stale = {
    ...initial,
    owner: "gone",
    members: [
      { username: "x", access: "editor" },
      { username: "u2", access: "editor" },
      { username: "u0", access: "reviewer" },
    ],
  }
  const users = roster(stale)
  assert.equal(users.filter((u) => u.invalid).length, 4)
  assert.equal(accessFor(stale, reader), "reviewer")
  assert.deepEqual(
    findPeople(users, "greeN @U3").map((u) => u.username),
    ["u3"],
  )
  assert.equal(findPeople(users, "@gone")[0].invalid, true)
  const repaired = grant(grant(grant(transfer(stale, writer.username), "x", null), "u0", null), "u2")
  assert.ok(roster(repaired).every((u) => !u.invalid))
  assert.equal(accessFor(repaired, reader), "reviewer")
})
