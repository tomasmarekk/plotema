import assert from "node:assert/strict"
import { test } from "node:test"
import { join } from "node:path"
import { writeFile } from "node:fs/promises"
import { randomUUID } from "node:crypto"
import { pages, reference } from "plotema-sdk"
import { desktop, fixture, story, until } from "./fixtures.mjs"

function profile(dir) {
  return {
    WEBVIEW2_USER_DATA_FOLDER: join(dir, "webview"),
    XDG_DATA_HOME: join(dir, "user-data"),
    XDG_CONFIG_HOME: join(dir, "config"),
    XDG_CACHE_HOME: join(dir, "cache"),
  }
}

async function visitPages(editor, head, paged) {
  for (const page of pages) {
    const current = await editor.show({ ...reference(head), sceneId: "harbor", page })
    assert.equal(current.page, page)
    assert.equal(current.id, head.id)
    assert.equal(!!current.paged, paged)
    assert.equal(current.revision, head.revision)
    if (!paged) {
      assert.ok((await editor.controls({ limit: 1 })).total > 0)
      continue
    }
    if (page === "dialogue")
      await until(
        () => editor.controls({}),
        (v) => v.text.includes("Ida") || v.text.includes("You came."),
      )
    const panel = await until(
      () => editor.controls({ limit: 100 }),
      (v) => v.controls.some((el) => el.role === "button" && !el.disabled),
    )
    if (page !== "script") {
      const close = panel.controls.find((el) => el.label === "Close" && el.role === "button" && !el.disabled)
      const first = panel.controls.find((el) => el.role === "button" && !el.disabled)
      const event = close ? { kind: "click", ref: close.ref } : { kind: "key", key: "Escape", ref: first.ref }
      await editor.act(event)
      if (page === "storyTests") {
        // Return from the suite to playback and then from playback to the reader.
        const back = (view) => view.controls.find((el) => el.label === "Back" && el.role === "button" && !el.disabled)
        const playback = await until(() => editor.controls({ query: "Back" }), back)
        await editor.act({ kind: "click", ref: back(playback).ref })
      }
      await until(
        () => editor.editorState(),
        (s) => !s.busy,
      )
    }
  }
}

test("SDK controls the desktop, reads native status and respects live edits", async (t) => {
  const f = await fixture(t)
  const env = profile(f.dir)
  const old = { ...process.env }
  Object.assign(process.env, env)
  const c = await f.sdk({ workspace: f.workspace, desktop, write: true, create: true })
  for (const key of Object.keys(env)) {
    if (key in old) process.env[key] = old[key]
    else delete process.env[key]
  }
  try {
    assert.equal(c.mode, "desktop")
    const first = await c.create(story())
    const ref = reference(first)
    const page = await c.copy(first, "Reader", true)
    const backups = await c.native("workspace_backup", { request: { kind: "status" } })
    assert.equal(backups.available, true)
    const drafts = await c.native("draft_recovery", { request: { kind: "list" } })
    assert.equal(drafts.damaged, 0)
    const journal = (request) => c.native("draft_recovery", { request })
    const token = randomUUID()
    const project = { ...first, title: "Recovered title" }
    const draft = { ...ref, updatedAt: first.updatedAt, title: project.title, change: { project } }
    await journal({ kind: "write", token, draft })
    await journal({ kind: "release", token })
    const row = (await journal({ kind: "list" })).entries.find((entry) => entry.token === token)
    assert.ok(row)
    const view = await journal({ kind: "inspect", token, digest: row.digest })
    assert.equal(view.project.title, project.title)
    assert.equal(view.saved, false)
    await journal({ kind: "discard", token, digest: row.digest })
    assert.deepEqual((await journal({ kind: "list" })).entries, [])
    assert.equal((await c.get(first.id)).title, first.title)
    await c.native("media_library", { request: { kind: "status", id: ref.id } })
    await assert.rejects(c.native("download", { filename: "../invalid", content: "" }))
    await assert.rejects(c.native("unregistered", {}))
    const key = { ...ref, sceneId: "harbor", lineId: "greet" }
    await c.show(key)
    const line = await until(
      () => c.controls({ query: "You came." }),
      (view) => view.controls.some((el) => el.value === "You came."),
    )
    const oldRef = line.controls.find((el) => el.value === "You came.").ref
    const visible = await c.controls({ query: "You came." })
    await assert.rejects(c.act({ kind: "focus", ref: oldRef }))
    const field = visible.controls.find((el) => el.value === "You came.")
    assert.deepEqual(await c.act({ kind: "fill", ref: field.ref, value: "We made it." }), { dispatched: true })
    await assert.rejects(c.show({ ...ref, page: "map" }))
    const ready = await until(
      () => c.editorState(),
      (s) => !s.busy && s.revision === 2,
    )
    assert.equal(ready.sceneId, "harbor")
    assert.equal((await c.scene({ ...reference(ready), sceneId: "harbor" })).scene.blocks[1].text, "We made it.")
    await assert.rejects(c.show(ref), { code: "conflict" })
    const saved = await c.editLine({ ...reference(ready), sceneId: "harbor" }, "greet", "The harbor is clear.")
    await visitPages(c, saved, false)
    await visitPages(c, page, true)
    const reader = await c.show({ ...reference(page), sceneId: "arrival" })
    assert.equal(reader.paged, true)
    assert.equal(reader.sceneId, "arrival")
    const controls = await until(
      () => c.controls({ limit: 100 }),
      (v) => v.total > 5,
    )
    assert.ok(controls.controls.some((b) => b.role === "button"))
    const another = await c.show({ ...reference(page), sceneId: "harbor", lineId: "greet" })
    assert.equal(another.lineId, "greet")
    await until(
      () => c.controls({ query: "You came." }),
      (v) => v.controls.some((x) => x.value === "You came."),
    )
  } finally {
    await c.requestClose()
    await c.close()
  }
})

test("MCP opens the actual desktop and uses live controls and native handlers", async (t) => {
  const f = await fixture(t)
  const env = profile(f.dir)
  for (const key of ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"])
    if (process.env[key]) env[key] = process.env[key]
  const seed = await f.sdk()
  const paged = await seed.createPaged(story())
  await seed.close()
  const { tool } = await f.mcp(["--desktop", desktop, "--workspace", f.workspace, "--write", "--exchange", f.dir], env)
  try {
    const file = { name: "Arrival.fountain", mime: "text/plain" }
    await writeFile(join(f.dir, file.name), "Title: Arrival\n\nEXT. PIER - DAY\n\nA boat.\n")
    const button = (view) => view.controls.find((el) => el.role === "button" && el.label === "Import" && !el.disabled)
    async function clickImport() {
      const current = await until(() => tool("controls", { query: "Import" }), button)
      await tool("interact", { event: { kind: "click", ref: button(current).ref } })
    }
    await clickImport()
    const form = await until(
      () => tool("controls", { query: ".fountain" }),
      (v) => v.controls.some((el) => el.role === "file"),
    )
    const chooser = form.controls.find((el) => el.role === "file")
    assert.equal(chooser.multiple, false)
    await tool("choose_files", { ref: chooser.ref, files: [file] })
    await clickImport()
    const imported = await until(
      () => tool("editor"),
      (s) => s.available && !s.busy && s.title === "Arrival",
    )
    assert.equal(
      (await tool("scene", { ...reference(imported), sceneId: imported.sceneId })).blocks.rows[0].text,
      "A boat.",
    )
    const editor = {
      show: (destination) => tool("show", destination),
      controls: (query) => tool("controls", query),
      act: (event) => tool("interact", { event }),
      editorState: () => tool("editor"),
    }
    await visitPages(editor, paged, true)
    const p = await tool("create", story())
    await visitPages(editor, p, false)
    const key = { ...reference(p), sceneId: "harbor", lineId: "greet" }
    await tool("show", key)
    assert.equal((await tool("editor")).id, p.id)
    const status = await tool("native", { command: "workspace_backup", args: { request: { kind: "status" } } })
    assert.equal(status.available, true)
    const current = await until(
      () => tool("controls", { query: "You came." }),
      (v) => v.controls.some((x) => x.value === "You came."),
    )
    const input = current.controls.find((v) => v.value === "You came.")
    assert.ok((await tool("interact", { event: { kind: "selectText", ref: input.ref, start: 0, end: 3 } })).dispatched)
    await tool("interact", { event: { kind: "click", ref: input.ref } }, true)
    const copy = await tool("copy", { ...reference(p), title: "Test", paged: true })
    const result = await tool("show", { ...reference(copy), page: "characters" })
    assert.equal(result.page, "characters")
    assert.equal(result.paged, true)
    await until(
      () => tool("controls", {}),
      (v) => v.text.includes("Ida"),
    )
  } finally {
    await tool("request_close")
  }
})
