import { test } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import messages from "../src/messages.json" with { type: "json" }

test("the source catalog does not silently overwrite an earlier translation", () => {
  // JSON.parse keeps only the last value. Inspect the original property lists.
  const source = readFileSync(new URL("../src/messages.json", import.meta.url), "utf8")
  const stack = []
  // Consume each string as a whole so braces and quotes in labels are inert.
  for (const [token] of source.matchAll(/"(?:\\.|[^"\\])*"\s*:?|[{}]/g)) {
    if (token === "{") stack.push(new Set())
    else if (token === "}") stack.pop()
    else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1))
      const names = stack.at(-1)
      assert.ok(!names.has(key), "Repeated translation key " + key)
      names.add(key)
    }
  }
})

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
