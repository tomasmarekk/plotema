import assert from "node:assert/strict"
import { test } from "node:test"
import { existsSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import {
  commands,
  connect,
  contract,
  describe,
  desktopWorkspace,
  patchDraft,
  PlotemaError,
  projectDraft,
  reference,
  searchCommands,
  select,
} from "plotema-sdk"
import { fixture, story } from "./fixtures.mjs"

const scene = (ref, sceneId = "harbor") => ({ ...reference(ref), sceneId })

test("desktop workspace discovery respects the platform and explicit overrides without creating files", async (t) => {
  const { dir, workspace } = await fixture(t)
  const env = ["PLOTEMA_WORKSPACE", "APPDATA", "XDG_DATA_HOME"].map((key) => [key, process.env[key]])
  try {
    delete process.env.PLOTEMA_WORKSPACE
    process.env.APPDATA = join(dir, "Roaming")
    process.env.XDG_DATA_HOME = join(dir, "Data")
    const base =
      process.platform === "win32"
        ? process.env.APPDATA
        : process.platform === "darwin"
          ? join(homedir(), "Library", "Application Support")
          : process.env.XDG_DATA_HOME
    assert.equal(desktopWorkspace(), join(base, "com.plotema.studio"))
    process.env.PLOTEMA_WORKSPACE = "relative"
    assert.throws(desktopWorkspace, { code: "invalid" })
    process.env.PLOTEMA_WORKSPACE = workspace
    assert.equal(desktopWorkspace(), workspace)
    assert.equal(existsSync(workspace), false)
  } finally {
    for (const [key, value] of env) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
})

test("explicit workspace creation, read-only by default, isolation, CLI errors and clean shutdown", async (t) => {
  const { sdk, created, local } = await fixture(t)
  for (const options of [local, { ...local, write: true }, { ...local, create: true }, { ...created, timeoutMs: 0 }])
    await assert.rejects(connect(options), PlotemaError)
  assert.equal(existsSync(local.workspace), false)
  const writer = await sdk()
  const head = await writer.create(story())
  const reader = await sdk(local)
  assert.equal(reader.mode, "workspace")
  assert.equal(reader.writable, false)
  assert.deepEqual(await reader.get(head.id), head)
  assert.equal((await reader.analyze(head)).reachable, 2)
  await assert.rejects(reader.editorState(), { code: "unavailable" })
  await assert.rejects(reader.stageImport(["X"], 1), { code: "read_only" })
  await assert.rejects(reader.call("unknown"), { code: "invalid" })
  for (const action of commands) {
    if (action.scope !== "workspace") await assert.rejects(reader.call(action.name), { code: "unavailable" })
    else if (action.mode === "write") await assert.rejects(reader.call(action.name), { code: "read_only" })
    assert.deepEqual(describe(action.name), action)
    assert.ok(action.shape)
  }
  assert.ok(contract("scriptScene").total > 0)
  assert.ok(searchCommands("storyboard").some((c) => c.name === "scriptStoryboard"))
  const promises = Array.from({ length: 10 }, (_, i) =>
    reader.call("get", { id: i % 2 ? head.id : "missing" }).then(
      (p) => p.title,
      (e) => e.code,
    ),
  )
  await Promise.all([reader.close(), reader.close()])
  assert.deepEqual(
    await Promise.all(promises),
    promises.map((_, i) => (i % 2 ? story().title : "not_found")),
  )
  await assert.rejects(reader.list(), { code: "closed" })
  assert.equal((await writer.get(head.id)).revision, 1)
})

test("Full drafts, optimistic concurrency, validated atomic patches and import/export", async (t) => {
  const { sdk, created } = await fixture(t)
  const client = await sdk()
  const draft = projectDraft(story())
  await client.validate(draft)
  assert.equal((await client.list()).length, 0)
  const head = await client.save(draft)
  const changes = [
    { op: "test", path: "/scenes/0/id", value: "harbor" },
    { op: "replace", path: "/title", value: "Crossing" },
    { op: "add", path: "/scenes/0/castIds", value: ["ida"] },
    { op: "add", path: "/scenes/0/blocks/-", value: { id: "c", kind: "action", text: "The sun sets.", speaker: "" } },
    { op: "remove", path: "/scenes/0/blocks/0" },
  ]
  assert.equal((await client.patch(head, changes)).scenes[0].blocks[1].id, "c")
  for (const path of ["/revision", "/id", "/__proto__/x", "/scenes/00", "/characters/length", "/scenes/9"]) {
    assert.throws(() => patchDraft(head, [{ op: "replace", path, value: 1 }]), { code: "invalid" })
  }
  assert.equal(select({ "/": { "~": 3 } }, "/~1/~0"), 3)
  assert.throws(() => select({}, "/constructor"), { code: "invalid" })
  await assert.rejects(client.patch(head, [...changes, { op: "test", path: "/title", value: "X" }], true), {
    code: "conflict",
  })
  await assert.rejects(client.patch(head, [{ op: "remove", path: "/scenes/1" }], true), PlotemaError)
  await assert.rejects(
    client.update(head, (copy) => {
      copy.revision++
    }),
    { code: "invalid" },
  )
  await assert.rejects(
    client.update(head, () => {
      throw Error("cancel")
    }),
    /cancel/,
  )
  assert.deepEqual(await client.get(head.id), head)
  const updated = await client.patch(head, changes, true)
  assert.equal(updated.revision, 2)
  assert.equal(updated.title, "Crossing")
  const other = await sdk(created)
  const edits = await Promise.allSettled(
    [client, other].map((c, i) => c.editLine(scene(updated), "greet", "Take " + i)),
  )
  assert.equal(edits.filter((e) => e.status === "fulfilled").length, 1)
  assert.equal(edits.find((e) => e.status === "rejected").reason.code, "conflict")
  assert.deepEqual(await client.get(head.id, 1), head)
  const saved = await client.get(head.id)
  assert.equal(saved.revision, 3)
  for (const format of ["fountain", "fdx", "json", "csv"]) {
    const text = await client.export(saved, format)
    assert.match(text, /Take [01]/)
    if (format !== "csv") {
      const copy = await client.importDraft(format, text, "Copy")
      assert.notEqual(copy.id, head.id)
      assert.equal(copy.revision, 0)
      assert.ok(copy.scenes.some((s) => s.blocks.some((b) => b.text.startsWith("Take "))))
    }
  }
})

for (const paged of [false, true]) {
  const mode = paged ? "Paged" : "Full"
  async function setup(t, input = story()) {
    const { sdk } = await fixture(t)
    const client = await sdk()
    const base = await client.create(input)
    const head = paged ? await client.copy(base, "Copy", true) : base
    return { client, head }
  }

  test(
    mode + " preserves formatted dialogue, including non-BMP characters, through creation and insertion",
    async (t) => {
      const input = story()
      const line = {
        text: "🌊 Waves.",
        speaker: "ida",
        cueExtension: "(V.O.)",
        emphasis: [{ start: 3, end: 8, italic: true }],
      }
      Object.assign(input.scenes[0].blocks[1], line)
      const { client: c, head } = await setup(t, input)
      const key = scene(head)
      const saved = (await c.scene(key)).scene.blocks[1]
      assert.deepEqual(saved.emphasis, line.emphasis)
      assert.equal(saved.cueExtension, line.cueExtension)
      await assert.rejects(c.editScene(key, { insert: [{ ...line, emphasis: [{ start: 1, end: 2, bold: true }] }] }), {
        code: "invalid",
      })
      const next = await c.editScene(key, { insert: [line], afterId: null })
      assert.deepEqual(next.scene.blocks[0].emphasis, line.emphasis)
      assert.equal(next.scene.blocks[0].cueExtension, line.cueExtension)
    },
  )

  test(
    mode + " edits preserve IDs, invalidate recording and translation status, and keep cues and shots",
    async (t) => {
      const { client: c, head } = await setup(t)
      const key = scene(head)
      const next = await c.editScene(key, {
        title: "Departure",
        notes: "First take",
        update: [{ id: "ferry", text: "A boat approaches." }],
        insert: [{ id: "new", text: "The horn sounds." }],
        afterId: "ferry",
        choiceLabels: [{ id: "go", label: "Board" }],
      })
      assert.equal(next.revision, 2)
      assert.deepEqual(
        next.scene.blocks.map((b) => b.id),
        ["ferry", "new", "greet"],
      )
      assert.equal(next.scene.choices[0].label, "Board")
      await assert.rejects(c.editLine(key, "greet", "Stale"), { code: "conflict" })
      await assert.rejects(c.editScene(scene(next), { remove: ["missing"] }), { code: "not_found" })
      const removed = await c.editScene(scene(next), { remove: ["new"] })
      const translated = await c.translate(scene(removed), "cs", [
        { lineId: "greet", source: "You came.", text: "Přišel jsi.", status: "final" },
      ])
      const recorded = await c.markRecording(scene(translated), "greet", "You came.", "recorded")
      const timed = await c.timing(scene(recorded), [{ lineId: "greet", timing: { durationMs: 1340 } }])
      const shot = {
        id: "wide",
        title: "Pier",
        framing: "Wide",
        movement: "",
        lens: "35",
        setup: "",
        minutes: 5,
        notes: "",
        castIds: ["ida"],
        panels: [],
      }
      await assert.rejects(c.storyboard(scene(timed), [shot]), /panel/)
      shot.panels.push({ id: "opening", action: "Track", durationMs: 2000, lineId: "greet" })
      const cut = await c.storyboard(scene(timed), [shot])
      const edited = await c.editLine(scene(cut), "greet", "You made it!")
      const { scene: read } = await c.scene(scene(edited))
      assert.equal(read.blocks[1].id, "greet")
      assert.equal(read.blocks[1].meta.voice, "pickup")
      assert.notEqual(read.blocks[1].meta.translations.cs.status, "final")
      assert.equal(read.blocks[1].timing.durationMs, 1340)
      assert.equal(read.shots[0].title, "Pier")
    },
  )

  test(mode + " cast, scene order, choice add/update/remove and recorded routes", async (t) => {
    const { client: c, head } = await setup(t)
    assert.equal((await c.cast(head, "Ivy")).rows[0].id, "ida")
    const renamed = await c.saveCharacter(head, { id: "ida", name: "Marie" })
    assert.equal((await c.character(renamed, "ida")).profile.aliases, "Ivy")
    const added = await c.saveCharacter(renamed, { name: "Marc" })
    assert.equal((await c.character(added, added.character.id)).name, "Marc")
    const placed = await c.placeScene(added, { anchorId: "arrival", insert: { title: "On the boat" } })
    assert.equal(placed.position, 2)
    const moved = await c.placeScene(placed, { anchorId: "arrival", move: placed.sceneId, before: true })
    assert.equal(moved.position, 1)
    const result = await c.choice(scene(moved), {
      kind: "add",
      index: 0,
      choice: { target: placed.sceneId, label: "Wait" },
    })
    const changed = await c.choice(scene(result), {
      kind: "update",
      id: result.choiceId,
      choice: { label: "Stay here" },
    })
    assert.equal((await c.scene(scene(changed))).scene.choices[0].label, "Stay here")
    const last = await c.choice(scene(changed), { kind: "remove", id: result.choiceId })
    assert.deepEqual((await c.play(last)).frame.available, ["go"])
    const route = { path: ["go"] }
    assert.equal((await c.play(last, route)).scene.id, "arrival")
    const saved = await c.saveTest(last, "Arrive home", route)
    assert.equal((await c.tests(last))[0].testId, saved.testId)
    assert.equal((await c.runTests(last, [saved])).results.length, 1)
  })

  test(mode + " threaded reviews, version guards, search previews, checkpoints and restore", async (t) => {
    const { client: c, head } = await setup(t)
    const { id } = head
    await c.checkpoint(head, "Opening")
    const note = {
      anchor: { kind: "block", targetId: "greet", sceneId: "harbor" },
      body: "Shorten this",
      requestId: randomUUID(),
    }
    const created = await c.comment(head, note)
    assert.deepEqual(await c.comment(head, note), created)
    const { threadId } = created
    await c.reply(id, threadId, "Done")
    const thread = (await c.reviews(id, "harbor")).threads[0]
    assert.equal(thread.events.length, 2)
    await c.resolve(id, threadId, thread.version, true)
    assert.equal((await c.reviews(id)).threads[0].resolved, true)
    const query = { text: "ferry", areas: ["script"] }
    const selection = { all: true, ordinals: [] }
    assert.equal((await c.find(head, query)).total, 1)
    const change = { ...query, replacement: "ship" }
    const preview = await c.replace(head, change, selection)
    assert.equal(preview.saved, false)
    assert.equal(preview.changed, 1)
    await assert.rejects(c.replace(head, change, selection, 2), { code: "conflict" })
    const saved = await c.replace(head, change, selection, 1)
    assert.equal((await c.scene(scene(saved))).scene.blocks[0].text, "A ship approaches.")
    const restored = await c.restore(saved, head.revision)
    assert.equal(restored.revision, 3)
    assert.equal((await c.scene(scene(restored))).scene.blocks[0].text, "A ferry approaches.")
    assert.equal((await c.history(id)).find((v) => v.revision === 1).checkpoint.name, "Opening")
  })

  test(mode + " revision-bound iteration, line search and staged JSONL transfer", async (t) => {
    const input = story()
    for (let i = 0; i < 80; i++) input.scenes.push({ id: "s" + i, title: "Scene " + i, blocks: [{ text: "Fog" }] })
    const { client: c, head } = await setup(t, input)
    const rows = await Array.fromAsync(c.rows(head))
    assert.deepEqual(
      rows.map((s) => s.id),
      input.scenes.map((s) => s.id),
    )
    assert.equal((await Array.fromAsync(c.rows(head, { query: "fog", text: true }))).length, 81)
    assert.equal((await c.scene(scene(head, "s79"))).position, 81)
    const chunks = await Array.fromAsync(c.jsonLines(head, true))
    const data = Buffer.from(chunks.join(""))
    await assert.rejects(c.stageImport([data], data.length + 1), PlotemaError)
    const stage = () => c.stageImport([data.subarray(0, 5), data.subarray(5)], data.length)
    const first = await stage()
    assert.equal(first.scenes, 82)
    await c.finishImport(first.token, "cancel")
    await assert.rejects(c.finishImport(first.token, "apply"), PlotemaError)
    await assert.rejects(c.summary(first.id), { code: "not_found" })
    const preview = await stage()
    const result = await c.finishImport(preview.token, "apply")
    assert.deepEqual(await c.finishImport(preview.token, "receipt"), result)
    assert.equal(result.id, preview.id)
    assert.equal((await c.summary(result.id)).paged, true)
    const stream = c.rows(head)
    await stream.next()
    await c.editLine(scene(head), "greet", "Changed.")
    await assert.rejects(Array.fromAsync(stream), { code: "conflict" })
  })
}
