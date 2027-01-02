import assert from "node:assert/strict"
import { test } from "node:test"
import { readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { createHash } from "node:crypto"
import { reference } from "plotema-sdk"
import { bridge, fixture, story } from "./fixtures.mjs"

const clip = Buffer.from("RIFF\0\0\0\0WAVE")
const digest = (data) => createHash("sha256").update(data).digest("hex")

test("a multi-chunk transfer restores media bytes in an independent workspace", async (t) => {
  const source = await fixture(t)
  const target = await fixture(t)
  const original = await source.sdk()
  const destination = await target.sdk()
  const data = Buffer.alloc(4 * 1024 * 1024 + 17, 0x41)
  const asset = await original.upload("text/plain", data)
  const head = await original.addAssets(await original.create(story()), [
    { ...asset, id: "reference", name: "reference.txt", description: "Český text" },
  ])
  const archive = Buffer.from((await Array.fromAsync(original.jsonLines(head, true))).join(""))
  assert.ok(archive.length > 4 * 1024 * 1024)
  const preview = await destination.stageImport([archive], archive.length)
  assert.equal(preview.assets, 1)
  assert.deepEqual(await destination.list(), [])
  await assert.rejects(destination.stageImport([archive], archive.length), { code: "conflict" })
  const applied = await destination.finishImport(preview.token, "apply")
  assert.equal(applied.id, preview.id)
  const linked = await destination.media(await destination.summary(applied.id))
  assert.equal(linked.rows[0].hash, digest(data))
  assert.deepEqual(Buffer.from((await destination.download(asset.hash)).data), data)
})

for (const paged of [true, false]) {
  const format = paged ? "Paged" : "Full"
  test(format + " CSV and XLIFF round trips require reviewed conflicts and the same input file", async (t) => {
    const f = await fixture(t)
    const c = await f.sdk()
    const base = await c.create(story())
    const head = paged ? await c.copy(base, "Copy", true) : base
    const selected = [{ kind: "block", id: "greet" }]
    const csv = await c.export(base, "csv", { locale: "cs" })
    const file = { format: "csv", text: csv.replace('"","missing"', '"Přišla jsi.","draft"') }
    const preview = await c.previewTranslations(head, file)
    assert.equal(preview.locale, "cs")
    assert.equal(preview.rows.find((row) => row.id === "greet").status, "ready")
    const decision = { selected, sha256: preview.sha256 }
    await assert.rejects(c.applyTranslations(head, file, { ...decision, overrides: selected }), { code: "invalid" })
    const saved = await c.applyTranslations(head, file, decision)
    assert.equal(saved.revision, head.revision + 1)
    const exchange = await f.mcp(["--workspace", f.workspace, "--bridge", bridge, "--write", "--exchange", f.dir])
    const { tool } = exchange
    const data = await c.xliff(saved, "en", "cs")
    assert.match(data, /<target>Přišla jsi\.<\/target>/)
    const source = { ...reference(saved), locale: "cs", name: "return.xlf", format: "xliff" }
    const returned = data.replace("Přišla jsi.", "Jsi tady.")
    await writeFile(join(f.dir, source.name), returned)
    const incoming = await tool("preview_translations", source)
    assert.equal(incoming.rows.find((row) => row.id === "greet").status, "conflict")
    const review = { ...source, sha256: incoming.sha256, selected }
    assert.equal((await tool("apply_translations", review, true)).code, "invalid")
    const approved = { ...review, overrides: selected }
    await writeFile(join(f.dir, source.name), data)
    assert.equal((await tool("apply_translations", approved, true)).code, "conflict")
    await writeFile(join(f.dir, source.name), returned)
    const receipt = await tool("apply_translations", approved)
    const line = (await c.scene({ ...reference(receipt), sceneId: "harbor" })).scene.blocks[1]
    assert.deepEqual(line.meta.translations.cs, { text: "Jsi tady.", status: "draft" })
    assert.equal(receipt.revision, saved.revision + 1)
  })

  test(format + " print privacy, localization, immutable media and runtime builds", async (t) => {
    const { sdk } = await fixture(t)
    const c = await sdk()
    const base = await c.create(story())
    await assert.rejects(c.pdf(base), { code: "spGlyphs" })
    const title = await c.update(base, (p) => {
      p.title = "Přístav"
      p.titlePage = { authors: "Ida", contact: "Private contact" }
    })
    const head = paged ? await c.copy(title, "Paged", true) : title
    const layout = await c.layout(head)
    assert.ok(layout.pages.length > 0)
    assert.doesNotMatch(JSON.stringify(layout), /Private contact/)
    assert.match(JSON.stringify(await c.layout(head, { contact: true })), /Private contact/)
    const pdf = await c.pdf(head, {}, [layout.pages[0].number])
    assert.equal(Buffer.from(pdf).subarray(0, 5).toString(), "%PDF-")
    assert.match(await c.xliff(head, "en", "cs"), /You came\./)
    const range = { start: 1, end: 2 }
    const visits = [1, 0, 1].map((position) => ({ position, sceneId: position ? "arrival" : "harbor" }))
    const selected = await c.xliff(head, "en", "cs", { range })
    assert.match(selected, /Fog outside\./)
    assert.doesNotMatch(selected, /You came\./)
    const one = await c.xliff(head, "en", "cs", { units: [{ kind: "block", id: "greet" }] })
    assert.match(one, /You came\./)
    assert.doesNotMatch(one, /Fog outside\./)
    for (const kind of ["fountain", "fdx"]) {
      const publicCopy = await c.export(head, kind)
      assert.match(publicCopy, /You came\./)
      assert.doesNotMatch(publicCopy, /Private contact/)
      if (!paged) assert.match(await c.export(head, kind, { contact: true }), /Private contact/)
      const last = await c.export(head, kind, { range })
      assert.match(last, /Fog outside\./)
      assert.doesNotMatch(last, /You came\./)
      const path = await c.export(head, kind, { visits })
      assert.equal(path.match(/Fog outside\./g).length, 2)
    }
    const path = JSON.stringify(await c.layout(head, { visits }))
    assert.equal(path.match(/Fog outside\./g).length, 2)
    assert.doesNotMatch(JSON.stringify(await c.layout(head, { range })), /You came\./)
    await assert.rejects(c.layout(head, { visits: [] }), { code: "invalid" })
    await assert.rejects(c.export(head, "fountain", { range, visits }), { code: "invalid" })
    await assert.rejects(c.xliff(head, "en", "cs", { range: { start: 2, end: 3 } }), { code: "invalid" })
    const audio = await c.upload("audio/wav", clip)
    assert.equal(audio.bytes, clip.length)
    const next = await c.addAssets(head, [{ ...audio, id: "sound", name: "Horn", description: "" }])
    const page = await c.media(next)
    assert.equal(page.total, 1)
    assert.equal(page.rows[0].hash, audio.hash)
    assert.deepEqual(Buffer.from((await c.download(audio.hash)).data), clip)
    const { report } = await c.runtime(next)
    assert.equal(report.blocked, false)
    const { content } = await c.runtime(next, {}, true)
    assert.equal(digest(content), report.sha256)
    assert.equal(JSON.parse(content).format, "plotema-runtime-1")
    const hidden = await c.setArchived(next, true)
    assert.ok(!(await c.list()).some((s) => s.id === next.id))
    assert.equal((await c.list(true))[0].id, hidden.id)
    const visible = await c.setArchived(hidden, false)
    assert.equal(visible.revision, next.revision + 2)
  })

  test(format + " MCP exports a reviewed build, PDF, XLIFF and JSONL with linked audio", async (t) => {
    const f = await fixture(t)
    const { tool } = await f.mcp([
      "--workspace",
      f.workspace,
      "--bridge",
      bridge,
      "--write",
      "--create",
      "--exchange",
      f.dir,
    ])
    const file = (name) => readFile(join(f.dir, name))
    const creation = await tool("create", { ...story(), title: "Přístav", paged })
    assert.equal(!!creation.paged, paged)
    const shot = {
      id: "wide",
      title: "Wide",
      framing: "",
      movement: "",
      lens: "",
      setup: "",
      minutes: 1,
      notes: "",
      castIds: [],
      panels: [{ id: "panel", durationMs: 2000, action: "Track" }],
    }
    const cut = await tool("storyboard", { ...reference(creation), sceneId: "harbor", shots: [shot] })
    await writeFile(join(f.dir, "horn.wav"), clip)
    const saved = await tool("add_asset", { ...reference(cut), name: "horn.wav", mime: "audio/wav" })
    const ref = reference(saved)
    const media = await tool("media", ref)
    assert.equal(media.rows[0].hash, saved.asset.hash)
    const layout = await tool("layout", { ...ref, options: { paper: "a4" } })
    assert.ok(layout.total >= 1)
    await tool("export_pdf", { ...ref, name: "print.pdf", options: { paper: "a4" } })
    assert.equal((await file("print.pdf")).subarray(0, 5).toString(), "%PDF-")
    await tool("export_xliff", { ...ref, source: "en", locale: "cs", name: "text.xlf" })
    assert.match(String(await file("text.xlf")), /<xliff /)
    const { sha256 } = await tool("runtime", ref)
    const request = { ...ref, name: "story.json", sha256 }
    await tool("export_runtime", { ...request, sha256: "0".repeat(64) }, true)
    await tool("export_runtime", request)
    assert.equal(digest(await file("story.json")), sha256)
    await tool("export_jsonl", { ...ref, name: "media.jsonl", includeMedia: true })
    const preview = await tool("stage_jsonl", { name: "media.jsonl" })
    assert.equal(preview.assets, 1)
    const receipt = await tool("finish_jsonl", { token: preview.token, action: "apply" })
    assert.equal((await tool("media", { id: receipt.id, revision: 1 })).rows[0].hash, saved.asset.hash)
    const archived = await tool("archive", { ...ref, archived: true })
    assert.equal((await tool("projects", { archived: true })).rows[0].id, ref.id)
    await tool("archive", { ...reference(archived), archived: false })
  })
}
