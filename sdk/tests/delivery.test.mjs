import assert from "node:assert/strict"
import { test } from "node:test"
import { readFile, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { join } from "node:path"
import { openPlayer, readPlaytest, reference } from "plotema-sdk"
import { bridge, fixture, story } from "./fixtures.mjs"

const local = (f) => ["--workspace", f.workspace, "--bridge", bridge, "--write", "--exchange", f.dir]

test("portable projects verify all media before writing a new library entry", async (t) => {
  const f = await fixture(t)
  const source = await f.sdk()
  const target = await (await fixture(t)).sdk()
  const base = await source.create(story())
  const files = [Buffer.from("one"), Buffer.from("druhý soubor")]
  const assets = await Promise.all(
    files.map(async (data, i) => ({
      ...(await source.upload("text/plain", data)),
      id: "document" + i,
      name: "notes" + i + ".txt",
      description: "",
    })),
  )
  const head = await source.addAssets(base, assets)
  const data = await source.bundle(head)
  const preview = await target.previewBundle(data)
  assert.equal(preview.draft.assets.length, 2)
  assert.equal(preview.sha256, createHash("sha256").update(data).digest("hex"))
  const broken = JSON.parse(data)
  broken.media[assets[1].hash].base64 = Buffer.from("changed").toString("base64")
  const text = JSON.stringify(broken)
  await assert.rejects(target.importBundle(text, preview.sha256), { code: "conflict" })
  await assert.rejects(target.importBundle(text, createHash("sha256").update(text).digest("hex")), { code: "invalid" })
  await assert.rejects(target.download(assets[0].hash))
  assert.deepEqual(await target.list(), [])
  const copy = await target.importBundle(data, preview.sha256)
  assert.notEqual(copy.id, head.id)
  assert.equal(copy.revision, 1)
  assert.deepEqual(copy.scenes, base.scenes)
  assert.deepEqual(Buffer.from((await target.download(assets[1].hash)).data), files[1])
  const { tool } = await f.mcp(local(f))
  const name = "Přístav.plotema"
  await tool("export_bundle", { ...reference(head), name })
  const info = await tool("preview_bundle", { name })
  assert.equal(info.assets, assets.length)
  assert.equal(info.sha256, preview.sha256)
  const cloned = await tool("import_bundle", { name, sha256: info.sha256 })
  assert.deepEqual((await source.get(cloned.id)).assets, assets)
  assert.notEqual(cloned.id, head.id)
  await writeFile(join(f.dir, name), text)
  assert.equal((await tool("import_bundle", { name, sha256: info.sha256 }, true)).code, "conflict")
  assert.equal((await source.list()).length, 2)
})

const note = { kind: "line", target: "greet", tag: "question", body: "Why did Ida expect me?" }

for (const paged of [false, true]) {
  test((paged ? "Paged" : "Full") + " offline HTML, WebAssembly player, handoff and playtest feedback", async (t) => {
    const f = await fixture(t)
    const author = await f.sdk()
    const saved = await (paged ? author.createPaged(story()) : author.create(story()))
    const options = { directions: true }
    const { report, content } = await author.runtime(saved, options, true)
    const sha256 = report.sha256
    assert.ok(content)
    const player = await openPlayer(content, sha256)
    assert.equal(player.view.sceneId, "harbor")
    const liveBuild = await author.player(saved, sha256, options)
    assert.deepEqual(liveBuild.view, player.view)
    assert.equal(player.act({ annotate: note }).notes[0].context.sceneId, "harbor")
    assert.equal(player.act({ choose: "go" }).status, "ending")
    const route = player.save()
    assert.equal(route.notes[0].body, note.body)
    assert.deepEqual(route.path, ["go"])
    assert.throws(() => player.act({ choose: "unknown" }), { code: "invalid" })
    assert.deepEqual(player.save(), route)
    assert.equal(player.act({ visit: 0 }).sceneId, "harbor")
    assert.equal(player.act({ load: route }).sceneId, "arrival")
    assert.equal(player.act({ rewind: 0 }).sceneId, "harbor")
    assert.deepEqual(player.act({ remove: 0 }).notes, [])
    await assert.rejects(readPlaytest(JSON.stringify(route), "0".repeat(64)), { code: "conflict" })
    await assert.rejects(author.reader(saved, sha256, options, "unknown"), { code: "invalid" })

    const { tool } = await f.mcp(local(f))
    const input = { ...reference(saved), options, sha256 }
    const run = await tool("playtest", { ...input, actions: [{ annotate: note }, { choose: "go" }] })
    assert.deepEqual(run.route, route)
    const returned = await tool("playtest", { ...input, route: run.route, actions: [{ visit: 0 }] })
    assert.equal(returned.view.lines[1].text, "You came.")
    const feedback = { ...input, name: "feedback.json", route }
    await tool("export_playtest", feedback)
    assert.deepEqual(await tool("read_playtest", { name: feedback.name, sha256 }), route)
    const name = "čtení.html"
    await tool("export_reader", { ...input, name, language: "cs" })
    const html = await readFile(join(f.dir, name), "utf8")
    assert.ok(html === (await author.reader(saved, sha256, options, "cs")), "SDK and MCP must publish identical HTML")
    const payload = JSON.parse(html.match(/<script id="story"[^>]*>(.*?)<\/script>/s)[1])
    assert.equal(payload.language, "cs")
    assert.ok(payload.words.rdHelp)
    assert.equal(payload.story, content)
    assert.equal(payload.sha256, sha256)
    const script = html.match(/<script>(.*?)<\/script>/s)[1]
    assert.ok(html.includes("'sha256-" + createHash("sha256").update(script).digest("base64") + "'"))
    const wasm = Buffer.from(html.match(/<script id="wasm"[^>]*>(.*?)<\/script>/s)[1], "base64")
    assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(wasm)), [])
    assert.match(html, /connect-src 'none'/)
    assert.equal((await author.summary(saved.id)).revision, 1)
  })
}
