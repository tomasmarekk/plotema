import { test } from "node:test"
import assert from "node:assert/strict"
import messages from "../src/messages.json" with { type: "json" }

test("every supported language has a nonempty label for every editor command", () => {
  const expected = Object.keys(messages.languages).sort()
  assert.ok(expected.includes("en"))
  for (const category of [messages.ui, messages.grid, messages.graph]) {
    for (const [key, labels] of Object.entries(category)) {
      assert.deepEqual(Object.keys(labels).sort(), expected, key)
      for (const [language, label] of Object.entries(labels)) assert.ok(label.trim(), key + " " + language)
    }
  }
})
