import assert from "node:assert/strict"
import test from "node:test"
import {
  assetKey,
  batchFields,
  batchUpdate,
  blankFields,
  catalog,
  conflicts,
  copyMediaLimit,
  copyPlan,
  eligibleLinks,
  extraFields,
  focusAfterCopy,
  hasChanges,
  mediaBytes,
  newChoice,
  sameMedia,
  selected,
} from "../src/castCopyModel.ts"

const portrait = {
  id: "file-1",
  mime: "image/png",
  name: "Robin.png",
  description: "North pier",
  hash: "aa",
  bytes: 4096,
}
const alternate = { ...portrait, id: "file-2", description: "Alternate caption" }
const clip = {
  id: "take-1",
  mime: "audio/wav",
  name: "Bell.wav",
  description: "Night",
  hash: "bb",
  bytes: 128000,
}
const robin = {
  id: "one",
  name: "Robin",
  description: "Night dispatcher",
  color: "#828182",
  profile: {
    age: "30",
    actor: "Robin Jones",
    role: "Guide",
    occupation: "  ",
    notes: "Studio only",
    voice: "Even",
    aliases: "R.",
    portrait: portrait.id,
    assetIds: [portrait.id, clip.id],
    fields: [{ name: "Office", value: "Platform six" }],
  },
}
const ida = { ...robin, id: "two", name: "Ida", profile: { age: "41", portrait: alternate.id } }
const counterpart = {
  ...robin,
  id: "two",
  name: "Local Robin",
  profile: { age: "45", voice: "Very fast", notes: "This episode only" },
}
const source = { id: "book", revision: 4, characters: [robin, ida], assets: [portrait, alternate, clip] }
const local = { characters: [counterpart] }
const toChoices = (...items) => new Map(items.map((item) => [item.sourceId, item]))
test("recurring roles start as independent copies with production details and files off", () => {
  const c = newChoice(robin)
  assert.deepEqual(c, {
    sourceId: "one",
    targetId: "",
    name: "Robin",
    allowDuplicateName: false,
    fields: ["role", "description", "aliases", "age", "voice"],
    custom: [],
    assetIds: [],
  })
  const plan = copyPlan(source, toChoices(c), [])
  assert.deepEqual(plan, { sourceId: "book", sourceRevision: 4, characters: [c], relationshipIds: [] })
  assert(!JSON.stringify(plan).includes("Studio only"))
  assert.deepEqual(selected(c.fields, "age", true), c.fields)
  assert.equal(hasChanges(c), true)
})
test("manual identity mapping neither renames the local speaker nor replaces their voice", () => {
  const c = newChoice(robin, counterpart)
  assert.equal(c.name, "")
  assert.equal(c.targetId, "two")
  assert.equal(hasChanges(c), false)
  assert.deepEqual(blankFields(robin, counterpart), ["role", "aliases"])
  assert.equal(focusAfterCopy(c, local, { characters: [counterpart, { ...robin, id: "fresh" }] }), "two")
  assert.equal(
    focusAfterCopy(newChoice(ida), local, { characters: [counterpart, { ...ida, id: "fresh" }] }),
    "fresh",
  )
})
test("duplicate warnings follow ordered new names and normalized destination names, never local IDs", () => {
  const first = newChoice({ ...robin, name: "RÉNEE " })
  const second = newChoice({ ...ida, name: " re\u0301nee" })
  const picks = toChoices(first, second)
  assert.deepEqual([...conflicts(picks, local.characters).invalid], ["two"])
  assert.deepEqual([...conflicts(picks, [{ name: "Rénee" }]).invalid], ["one", "two"])
  const consent = toChoices(first, { ...second, allowDuplicateName: true })
  assert.equal(conflicts(consent, local.characters).invalid.size, 0)
  assert.deepEqual(
    [...conflicts(toChoices({ ...first, name: "  " }, { ...second, name: "界".repeat(342) }), []).invalid],
    ["one", "two"],
  )
})
test("bulk updates include blank destination slots and leave explicit replacements and sensitive data alone", () => {
  const c = { ...newChoice(robin, counterpart), fields: ["age", "notes"], custom: [0], assetIds: [clip.id] }
  const next = newChoice(ida)
  const choices = toChoices(c, next)
  const group = batchFields(choices, catalog(source), catalog(local))
  const age = group.find((g) => g.field === "age")
  assert.deepEqual(age.items, [next])
  assert.equal(age.count, 1)
  assert(!group.some((g) => ["actor", "notes", "voice"].includes(g.field)))
  const deselected = batchUpdate(choices, age, false)
  assert.deepEqual(deselected.get("one"), c)
  assert.deepEqual(deselected.get("two").fields, ["description"])
  assert.deepEqual(next.fields, ["description", "age"])
  const images = batchUpdate(
    choices,
    group.find((g) => g.field === "portrait"),
    true,
  )
  assert.deepEqual(images.get("one").fields, ["age", "notes", "portrait"])
  assert.deepEqual(images.get("two").fields, ["description", "age", "portrait"])
  assert.equal(mediaBytes(images, catalog(source)), portrait.bytes + clip.bytes)
})
test("custom fields compare by normalized label, guard duplicates on both sides and preserve original indices", () => {
  const incoming = {
    profile: {
      fields: [
        { name: "Cafe\u0301", value: "A" },
        { name: "Badge", value: "9" },
        { name: "badge ", value: "7" },
        { name: "Number", value: "3" },
      ],
    },
  }
  const other = {
    profile: {
      fields: [
        { name: "CAFÉ", value: "B" },
        { name: "number", value: "2" },
        { name: "Number", value: "1" },
      ],
    },
  }
  const fields = extraFields(incoming, other)
  assert.deepEqual(
    fields.map((f) => [f.index, f.old, f.ambiguous]),
    [
      [0, "B", false],
      [1, "", true],
      [2, "", true],
      [3, "", true],
    ],
  )
})
test("two identical files with different captions stay distinct but share one media budget", () => {
  assert.notEqual(assetKey(portrait), assetKey(alternate))
  assert(!sameMedia(alternate, portrait))
  assert(sameMedia(portrait, { ...portrait, id: "independent" }))
  const choices = toChoices(
    { ...newChoice(robin), fields: ["portrait"], assetIds: [portrait.id, clip.id] },
    { ...newChoice(ida), fields: ["portrait"] },
  )
  assert.equal(mediaBytes(choices, catalog(source)), portrait.bytes + clip.bytes)
  assert.equal(copyMediaLimit, 134217728)
})
test("only complete directed relationships can be copied and normalized collisions are identified", () => {
  const pair = { id: "link", from: "one", to: "two", label: "Guide" }
  const links = [
    pair,
    { ...pair, id: "echo", label: " guide " },
    { ...pair, id: "other", from: "two", to: "one" },
  ]
  const a = newChoice(robin, counterpart),
    b = newChoice(ida, { id: "three" })
  assert.equal(eligibleLinks(links, [], toChoices(a), []).length, 0)
  const chosen = toChoices(a, b)
  assert.deepEqual(
    eligibleLinks(links, [], chosen, ["link"]).map((row) => row.disabled),
    [false, true, false],
  )
  assert.deepEqual(
    eligibleLinks(links, [{ ...pair, from: "two", to: "three" }], chosen, []).map((row) => row.disabled),
    [true, true, false],
  )
})
