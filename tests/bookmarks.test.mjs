import test from "node:test"
import assert from "node:assert/strict"
import {
  allFolders,
  bookmarkFor,
  bookmarkIndex,
  bookmarkProblem,
  exceedsLimit,
  filterBookmarks,
  folderProblem,
  nudge,
  putBookmark,
  putFolder,
  refreshDraft,
  removeFolder,
  unavailable,
} from "../src/bookmarkModel.ts"

const item = (id, folderId = "", kind = "scene", targetId = id) => ({
  id,
  kind,
  targetId,
  folderId,
  label: "",
  note: "Keep the silence\n\n",
})
const data = () => ({
  version: 3,
  revision: 42,
  folders: [
    { id: "red", name: "Rewrites" },
    { id: "blue", name: "Sound" },
  ],
  items: [item("a", "red"), item("b", "blue"), item("c", "red", "block", "a"), item("d"), item("e", "red")],
})
const ids = (rows) => rows.map((r) => r.id)

test("targets are typed, with separate bookmarks for a scene and a block that share an ID", () => {
  const { items } = data()
  assert.equal(bookmarkFor(items, { kind: "scene", targetId: "a" }), items[0])
  assert.equal(bookmarkFor(items, { kind: "block", targetId: "a" }), items[2])
  assert.equal(bookmarkFor(items, { kind: "choice", targetId: "a" }), undefined)
})

test("reloading a conflict retains edits, merges untouched fields and reuses a racing creation's ID", () => {
  const original = item("a")
  const draft = { ...original, label: "Local title" }
  const saved = { ...original, note: "Edited elsewhere", folderId: "blue" }
  assert.deepEqual(refreshDraft(draft, original, saved), { ...saved, label: draft.label })
  const local = { ...draft, note: "My note" }
  assert.equal(refreshDraft(local, original, saved).note, local.note)
  assert.equal(refreshDraft(local, original, undefined), local)
  const created = { ...saved, id: "original-id" }
  assert.deepEqual(refreshDraft({ ...draft, note: "" }, undefined, created), {
    ...created,
    label: draft.label,
  })
})

test("moving an item swaps adjacent siblings, leaving interleaved folders and source data alone", () => {
  const original = data()
  const items = nudge(original.items, "c", 1)
  assert.deepEqual(ids(items), ["a", "b", "e", "d", "c"])
  assert.deepEqual(nudge(items, "c", -1), original.items)
  assert.equal(nudge(items, "c", 1), items)
  assert.equal(nudge(items, "unknown", -1), items)
  const folders = nudge(original.folders, "red", 1)
  assert.deepEqual(ids(folders), ["blue", "red"])
  assert.equal(nudge(folders, "blue", -1), folders)
  assert.deepEqual(original, data())
})

test("folder deletion files bookmarks below existing unfiled notes, without mutating their identities", () => {
  const src = data()
  const next = removeFolder(src, "red")
  assert.equal(removeFolder(src, "missing"), src)
  assert.deepEqual(ids(next.folders), ["blue"])
  assert.deepEqual(ids(next.items), ["b", "d", "a", "c", "e"])
  assert.deepEqual(
    next.items.map((b) => b.folderId),
    ["blue", "", "", "", ""],
  )
  for (const old of src.items) {
    const row = bookmarkFor(next.items, old)
    assert.equal(row.note, old.note)
    assert.equal(row.id, old.id)
  }
  assert.deepEqual(src, data())
})

test("editing preserves current position, a move appends to the destination and an inline folder is atomic", () => {
  const src = data()
  const named = putBookmark(src, { ...src.items[0], label: "   Arrival  ", note: "  A first look.\n\n" })
  assert.deepEqual(ids(named.items), ids(src.items))
  assert.equal(named.items[0].label, "Arrival")
  assert.equal(named.items[0].note, "  A first look.\n\n")
  const moved = putBookmark(named, { ...named.items[0], folderId: "blue" })
  assert.deepEqual(ids(moved.items.filter((b) => b.folderId === "blue")), ["b", "a"])
  const added = putBookmark(putFolder(moved, { id: "new", name: "   Review   " }), item("z", "new"))
  assert.equal(added.folders.at(-1).name, "Review")
  assert.equal(added.items.at(-1).folderId, "new")
  assert.equal(added.revision, src.revision)
  assert.equal(added.version, src.version)
  assert.deepEqual(src, data())
})

test("names, labels, notes and deleted folders follow scalar and control limits", () => {
  const src = data()
  assert.equal(folderProblem(src.folders, { id: "red", name: "REWRITES" }), undefined)
  for (const name of ["", "    ", "   rEwriTes  ", "sound", "b\nook", "山".repeat(65)])
    assert.equal(folderProblem(src.folders, { id: "z", name }), "bmInvalidFolder")
  assert.equal(folderProblem(src.folders, { id: "z", name: "🪶".repeat(64) }), undefined)
  const valid = { ...src.items[1], label: "🪶".repeat(128), note: "\t\r\n" + "🪶".repeat(4093) }
  assert.equal(bookmarkProblem(src, valid), undefined)
  for (const bad of [
    { label: valid.label + "x" },
    { note: valid.note + "x" },
    { note: "a\0b" },
    { label: "a\tb" },
  ])
    assert.equal(bookmarkProblem(src, { ...valid, ...bad }), "bmInvalidBookmark")
  assert.equal(bookmarkProblem(src, { ...valid, folderId: "removed" }), "bmFolderGone")
  const atLimit = {
    ...src,
    items: Array.from({ length: 1000 }, (_, i) => item(String(i))),
    folders: Array.from({ length: 128 }, (_, i) => ({ id: "f" + i, name: "folder " + i })),
  }
  assert.equal(folderProblem(atLimit.folders, { id: "new", name: "Sound" }), "bmFolderCap")
  assert.equal(folderProblem(atLimit.folders, { id: "f2", name: "Sound" }), undefined)
  assert.equal(bookmarkProblem(atLimit, item("new")), "bmItemCap")
  assert.equal(bookmarkProblem(atLimit, atLimit.items[4]), undefined)
  assert.equal(exceedsLimit(atLimit), false)
  for (const b of atLimit.items) b.note = "🪶".repeat(540)
  assert.equal(exceedsLimit(atLimit), true)
})

test("search combines bookmark labels, translated page names, notes, live titles and folder names", () => {
  const src = data()
  src.items[0].label = "Café"
  src.items[2].note = "Only the last whisper."
  const index = bookmarkIndex(src, (b) =>
    b.id === "e"
      ? undefined
      : {
          kind: b.kind,
          targetId: b.targetId,
          title: "An old room",
          detail: "Lighthouse",
          page: "script",
          aliases: "Post house",
        },
  )
  const all = index.get(allFolders)
  assert.deepEqual(ids(all.map((r) => r.item)), ["d", "a", "c", "e", "b"])
  assert.deepEqual(
    index.get(unavailable).map((r) => r.item.id),
    ["e"],
  )
  assert.equal(index.get("red")[0].first, true)
  assert.equal(index.get("red")[2].last, true)
  const matches = (q) => filterBookmarks(all, q, () => "Scénario").map((r) => r.item.id)
  assert.deepEqual(matches("  cafe  LIGHT rewrite   "), ["a"])
  assert.deepEqual(matches("whisper SCENARIO Post"), ["c"])
  assert.deepEqual(matches("room sound"), ["b"])
  assert.deepEqual(matches("rewrite silence"), ["a", "e"])
  assert.equal(
    filterBookmarks(all, "  ", () => "Script"),
    all,
  )
})
