import assert from "node:assert/strict"
import { test } from "node:test"
import { readFile, readdir, writeFile, link } from "node:fs/promises"
import { join } from "node:path"
import { commands, describe, reference } from "plotema-sdk"
import { fixture, story, bridge } from "./fixtures.mjs"

const local = (f) => ["--workspace", f.workspace, "--bridge", bridge, "--write", "--create"]

test("stdio discovery, read-only schemas and permissions agree with every workspace command", async (t) => {
  const f = await fixture(t)
  const writer = await f.sdk()
  const head = await writer.create(story())
  const { client, tool } = await f.mcp()
  const { tools } = await client.listTools()
  assert.ok(tools.every((s) => s.inputSchema.type === "object" && s.annotations.readOnlyHint))
  assert.ok(!tools.some((s) => /execute|editor|native|export_file|patch$/.test(s.name.replace("preview_patch", ""))))
  const reads = commands.filter((c) => c.mode === "read" && c.scope === "workspace").map((c) => c.name)
  const schema = tools.find((s) => s.name === "plotema_query").inputSchema.properties
  assert.deepEqual(schema.action.enum, reads)
  assert.equal(schema.input, undefined)
  const actual = []
  do {
    const page = await tool("commands", { offset: actual.length, limit: 100 })
    assert.equal(page.total, reads.length)
    assert.equal(page.write, false)
    assert.ok(page.rows.length)
    assert.ok(page.rows.every((row) => row.result.length > 0))
    actual.push(...page.rows.map((r) => r.name))
  } while (actual.length < reads.length)
  assert.deepEqual(actual, reads)
  const guide = await tool("help", { action: "scriptScene" })
  assert.match(guide.command.shape, /sceneId/)
  assert.ok(guide.contract.total)
  const { resources } = await client.listResources()
  assert.deepEqual(resources.map((r) => r.uri).sort(), ["plotema://commands", "plotema://guide", "plotema://model"])
  for (const { uri } of resources) assert.ok((await client.readResource({ uri })).contents[0].text.length > 50)
  await tool("query", { action: "archive", payload: { id: head.id } }, true)
  await tool(
    "query",
    { action: "get", payload: { id: head.id }, input: { field: "id", name: "data", encoding: "text" } },
    true,
  )
  assert.equal(await tool("query", { action: "get", payload: { id: head.id }, pointer: "/scenes/1/title" }), "Home")
  assert.equal((await tool("query", { action: "analyze", project: reference(head) })).reachable, 2)
  assert.equal((await tool("projects")).rows[0].revision, 1)
})

test("an MCP writing session creates, edits, casts, plays, tests, reviews, translates, compares and restores", async (t) => {
  const f = await fixture(t)
  const { client, tool } = await f.mcp(local(f))
  const { tools } = await client.listTools()
  const writes = commands.filter((c) => c.mode === "write" && c.scope === "workspace").map((c) => c.name)
  assert.deepEqual(tools.find((s) => s.name === "plotema_execute").inputSchema.properties.action.enum, writes)
  assert.ok(!tools.some((s) => s.name === "plotema_native"))
  assert.equal(tools.find((t) => t.name === "plotema_edit_line").annotations.destructiveHint, true)
  const first = await tool("create", story())
  const ref = reference(first)
  const { id } = ref
  assert.equal((await tool("scenes", ref)).matches, 2)
  const scene = (head) => ({ ...reference(head), sceneId: "harbor" })
  const line = { ...scene(first), lineId: "greet", text: "Welcome!" }
  assert.equal((await tool("scene", scene(first))).blocks.rows[1].id, "greet")
  assert.equal((await tool("analyze", ref)).reachable, 2)
  assert.equal((await tool("cast", { ...ref, characterId: "ida" })).name, "Ida")
  assert.equal((await tool("play", { ...ref, route: { path: ["go"] } })).title, "Home")
  const saved = await tool("save_test", { ...ref, name: "Return", route: { path: ["go"] } })
  const tests = await tool("story_tests", ref)
  assert.equal(tests[0].testId, saved.testId)
  assert.equal(
    (await tool("story_tests", { ...ref, tests: [{ testId: saved.testId, version: saved.version }] })).results.length,
    1,
  )
  await tool("checkpoint", { ...ref, name: "Original" })
  const { threadId } = await tool("comment", {
    ...ref,
    anchor: { kind: "block", targetId: "greet", sceneId: "harbor" },
    body: "Retake",
  })
  await tool("reply", { id, threadId, body: "Sure." })
  const thread = (await tool("reviews", { id })).rows[0]
  await tool("resolve", { id, threadId, version: thread.version, resolved: true })
  const change = await tool("edit_line", line)
  assert.equal(change.revision, 2)
  assert.equal((await tool("edit_line", line, true)).code, "conflict")
  assert.equal((await tool("query", { action: "analyze", project: ref }, true)).code, "conflict")
  const spoken = await tool("mark_recording", { ...line, revision: 2, recording: "recorded" })
  const timing = await tool("timing", {
    ...scene(spoken),
    changes: [{ lineId: "greet", timing: { durationMs: 1500 } }],
  })
  const translated = await tool("translate", {
    ...scene(timing),
    locale: "cs",
    changes: [{ lineId: "greet", source: line.text, text: "Vítej!", status: "final" }],
  })
  const next = await tool("edit_scene", {
    ...scene(translated),
    heading: "EXT. PIER - DAY",
    insert: [{ text: "A pause.", emphasis: [{ start: 2, end: 7, bold: true }] }],
  })
  const inserted = (await tool("scene", scene(next))).blocks.rows.at(-1)
  assert.deepEqual(inserted.emphasis, [{ start: 2, end: 7, bold: true }])
  const actor = await tool("save_character", { ...reference(next), character: { name: "Anna" } })
  const placed = await tool("place_scene", {
    ...reference(actor),
    anchorId: "arrival",
    change: { insert: { title: "Closing" } },
  })
  const linked = await tool("choice", {
    ...scene(placed),
    change: { kind: "add", choice: { target: placed.sceneId, label: "Wait" } },
  })
  const query = { text: "ferry", areas: ["script"] }
  assert.equal((await tool("find", { ...reference(linked), query })).total, 1)
  const replace = {
    ...reference(linked),
    query: { ...query, replacement: "ship" },
    selection: { all: true, ordinals: [] },
  }
  const { changed } = await tool("preview_replace", replace)
  const replaced = await tool("apply_replace", { ...replace, expected: changed })
  const patch = { ...reference(replaced), changes: [{ op: "replace", path: "/title", value: "Into the fog" }] }
  assert.equal((await tool("preview_patch", patch)).title, "Into the fog")
  const patched = await tool("patch", patch)
  const copy = await tool("copy", { ...reference(patched), title: "Reading", paged: true })
  assert.equal((await tool("scene", scene(copy))).blocks.rows[0].text, "A ship approaches.")
  const data = await tool("export", { ...reference(patched), format: "json" })
  const draft = await tool("preview_import", data)
  assert.equal(draft.revision, 0)
  assert.notEqual((await tool("import", data)).id, id)
  const restored = await tool("restore", { ...reference(patched), fromRevision: 1 })
  assert.equal((await tool("history", { id })).total, restored.revision)
  const reader = await f.sdk(f.local)
  assert.equal((await reader.get(id)).title, story().title)
})

test("long reads paginate without replaying writes and file exchange publishes complete, new files only", async (t) => {
  const f = await fixture(t)
  const { tool } = await f.mcp([...local(f), "--exchange", f.dir])
  const input = story()
  input.scenes.push(...Array.from({ length: 300 }, (_, i) => ({ title: "Another scene " + i })))
  const head = await tool("create", input)
  const ref = reference(head)
  const request = { action: "get", payload: { id: head.id } }
  let json = ""
  for (;;) {
    const chunk = await tool("query", { ...request, jsonOffset: json.length })
    assert.ok(chunk.partial)
    assert.equal(chunk.offset, json.length)
    json += chunk.fragment
    if (chunk.next === null) break
    assert.equal(chunk.next, json.length)
  }
  assert.equal(JSON.parse(json).scenes.length, input.scenes.length)
  const output = { name: "Čtení.json", encoding: "json" }
  const result = await tool("export_file", { ...request, output })
  const file = await readFile(join(f.dir, output.name))
  assert.equal(file.byteLength, result.bytes)
  assert.deepEqual(JSON.parse(file), JSON.parse(json))
  await tool("export_file", { ...request, output }, true)
  for (const name of ["../out", "..\\out", "a:stream", ".private", "/tmp/out", "NUL", "a."])
    await tool("export_file", { ...request, output: { ...output, name } }, true)
  assert.deepEqual(await readFile(join(f.dir, output.name)), file)
  await link(join(f.dir, output.name), join(f.dir, "hardlink"))
  await tool("query", { action: "validate", input: { ...output, field: "project" } }, true)
  const bytes = Buffer.from("RIFF\0\0\0\0WAVE")
  await writeFile(join(f.dir, "clip.wav"), bytes)
  const uploaded = await tool("execute", {
    action: "putAsset",
    payload: { mime: "audio/wav" },
    input: { name: "clip.wav", encoding: "base64", field: "base64" },
  })
  assert.equal(uploaded.bytes, bytes.length)
  await tool("export_file", {
    action: "getAsset",
    payload: { hash: uploaded.hash },
    pointer: "/base64",
    output: { name: "copy.wav", encoding: "base64" },
  })
  assert.deepEqual(await readFile(join(f.dir, "copy.wav")), bytes)
  const name = "story.jsonl"
  await tool("export_jsonl", { ...ref, name, includeMedia: true })
  const preview = await tool("stage_jsonl", { name })
  assert.equal(preview.scenes, input.scenes.length)
  const receipt = await tool("finish_jsonl", { token: preview.token, action: "apply" })
  assert.equal(receipt.id, preview.id)
  assert.equal((await tool("projects")).total, 2)
  assert.ok(!(await readdir(f.dir)).some((name) => name.startsWith(".plotema-")))

  // A large write must be readable in full without sending another save.
  const project = JSON.parse(json)
  project.title = "Updated once"
  const first = await tool("execute", { action: "save", payload: { project } })
  assert.ok(first.partial)
  assert.equal(first.receipt.id, ref.id)
  assert.equal(first.receipt.revision, 2)
  const other = await tool("query", request)
  assert.notEqual(other.token, first.token)
  let written = first.fragment
  let next = first.next
  while (next !== null) {
    const page = await tool("result", { token: first.token, offset: next })
    written += page.fragment
    next = page.next
  }
  assert.equal(JSON.parse(written).title, "Updated once")
  assert.equal((await tool("history", { id: ref.id })).total, 2)
  // The ninth large response evicts the oldest one without invalidating the rest.
  for (let i = 0; i < 7; i++) await tool("query", request)
  assert.equal((await tool("result", { token: first.token, offset: 0 }, true)).code, "invalid")
  assert.equal((await tool("result", { token: other.token, offset: 0 })).fragment, other.fragment)
})

for (const mode of ["sdk", "mcp"]) {
  test(
    mode + " advanced commands cover wording merges, transfers, cast views, collections and writing targets",
    async (t) => {
      const f = await fixture(t)
      const client = await f.sdk()
      const head = await client.create(story())
      const { id, revision } = head
      const mcp = mode === "mcp" && (await f.mcp(local(f)))
      const call = (action, payload) =>
        mcp
          ? mcp.tool(describe(action).mode === "write" ? "execute" : "query", { action, payload })
          : client.call(action, payload)
      assert.ok(
        (await call("mergeWording", { id, base: "Old text", local: "New text", latest: "Old line" })).parts.length,
      )
      assert.equal((await call("scriptTransfer", { id, revision, offset: 0 })).id, id)
      for (const [family, settings] of [
        ["castView", { columns: ["actor"], query: "", story: "", missing: "", sorts: [], groups: [] }],
        ["collection", { mode: "list", ids: ["harbor", "arrival"] }],
        [
          "target",
          { baseline: 1, days: 31, deadline: "2028-02-29", max: 3000, metric: "words", min: 2500, scope: "project" },
        ],
      ]) {
        const row = await call(family + "Save", {
          id,
          viewId: family,
          name: "Morning",
          settings,
          shared: false,
          version: 0,
          ...(family === "target" && { revision }),
        })
        assert.equal(row.version, 1)
        assert.equal((await call(family + "List", { id })).length, 1)
        await call(family + "Delete", { id, viewId: family, version: row.version })
        assert.deepEqual(await call(family + "List", { id }), [])
      }
    },
  )
}
