import test from "node:test"
import assert from "node:assert/strict"
import { makeReader, readRoute } from "../src/reader/offline.ts"
import { example } from "../src/example.ts"
import { affectedApprovals, inspectLine } from "../src/lineChanges.ts"
import { currentLine, wording } from "../src/historyModel.ts"
import { trackChanges } from "../src/workflow.ts"
import {
  blocking,
  changeLanguage,
  cueTime,
  deliveryIndex,
  issueContext,
  parseSettings,
  releaseDefaults,
  runtimeInput,
  selectedLocales,
} from "../src/deliveryModel.ts"

test("load a reusable build plan and reject unsupported or stale settings", () => {
  const project = example()
  const read = (part) => parseSettings(JSON.stringify({ ...releaseDefaults, ...part }), project)
  assert.deepEqual(read({}), {
    startSceneId: "",
    reachableOnly: true,
    directions: false,
    audio: false,
    locales: [],
    requireFinal: true,
    allowFallback: false,
  })
  const plan = read({ locales: ["pt-BR", "DE"], startSceneId: "watch" })
  assert.deepEqual(plan.locales, ["de", "pt-br"])
  assert.equal(plan.startSceneId, "watch")
  for (const part of [
    { locales: ["FR", "fr"] },
    { locales: 42 },
    { locales: ["fr_CA"] },
    { locales: [null] },
    { startSceneId: "unknown" },
    { locales: null },
    { privateFields: true },
    { audio: "yes" },
    { allowFallback: undefined },
    { startSceneId: 1 },
  ])
    assert.equal(read(part), undefined)
  assert.equal(parseSettings("{", project), undefined)
  assert.equal(parseSettings(" ".repeat(65536) + JSON.stringify(releaseDefaults), project), undefined)
})

test("audio settings preserve legacy references and make full voice coverage independent of translations", () => {
  const p = example()
  const load = (plan) => parseSettings(JSON.stringify({ ...releaseDefaults, ...plan }), p)
  assert.deepEqual(load({ audio: true }), { ...releaseDefaults, audio: true })
  for (const audioPolicy of ["linked", "recorded", "complete"]) {
    for (const allowFallback of [false, true]) {
      const options = load({ audio: true, audioPolicy, allowFallback })
      assert.equal(options.audioPolicy, audioPolicy)
      for (const code of ["voicePickup", "voicePending", "voiceMissing"])
        assert.equal(blocking({ code }, options), audioPolicy === "complete")
    }
  }
  for (const audioPolicy of ["all", "Complete", true, null, 2, {}])
    assert.equal(load({ audio: true, audioPolicy }), undefined)
  assert.equal(load({ audio: false, audioPolicy: "complete" }), undefined)
  assert.equal(load({ audio: true, audioPolicy: "complete", obsolete: true }), undefined)
})

test("builds cap translation tables at sixteen and keep imported tags available", () => {
  let plan = releaseDefaults
  for (const letter of "abcdefghijklmnopq") plan = changeLanguage(plan, "zz-" + letter, true)
  assert.equal(plan.locales.length, 16)
  assert.equal(plan.locales.at(-1), "zz-p")
  assert.equal(
    parseSettings(JSON.stringify({ ...plan, locales: [...plan.locales, "fr"] }), example()),
    undefined,
  )
  plan = changeLanguage(plan, "ZZ-B", false)
  assert.equal(changeLanguage(plan, "bad?", true).locales.length, 15)
  assert.equal(changeLanguage(plan, "DE", true).locales[0], "de")
  assert.deepEqual(selectedLocales(["pt-BR", "ES"], { ...releaseDefaults, locales: ["fr", "pt-br"] }, "it"), [
    ["es", "ES"],
    ["fr", "fr"],
    ["it", "it"],
    ["pt-br", "pt-BR"],
  ])
  assert.deepEqual(releaseDefaults.locales, [])
})

test("delivery diagnostics resolve stable IDs, report severity and preserve absolute cue time", () => {
  const p = example()
  const index = deliveryIndex(p)
  const { blocks, choices } = p.scenes[0]
  assert.deepEqual(issueContext(index, { lineId: blocks[2].id }), {
    speaker: "Eli Ward",
    text: blocks[2].text,
  })
  assert.equal(issueContext(index, { lineId: choices[0].id }).text, choices[0].label)
  assert.equal(issueContext(index, {}).text, "")
  for (const allowFallback of [false, true]) {
    const options = { ...releaseDefaults, allowFallback }
    for (const code of ["missing", "unapproved"]) assert.equal(blocking({ code }, options), !allowFallback)
    assert.equal(blocking({ code: "flag" }, options), true)
    for (const code of ["omitted", "empty", "speaker"]) assert.equal(blocking({ code }, options), false)
  }
  assert.equal(cueTime(59999), "00:59.999")
  assert.equal(cueTime(3601007), "01:00:01.007")
  assert.equal(cueTime(360000051), "100:00:00.051")
})

test("restoring choice wording previews its approvals and a rewrite keeps all authoring fields", () => {
  const p = example()
  const c = p.scenes[0].choices[0]
  c.translations = { FR: { text: "Recevoir", status: "final" }, de: { text: "Antwort", status: "draft" } }
  const a = p.scenes[0].blocks[0]
  a.meta = { translations: { de: { text: "Nebel", status: "final" } } }
  assert.equal(wording(currentLine(p, c.id), "fr"), "Recevoir")
  assert.deepEqual(
    affectedApprovals(p, c.id, "New label", "").map((item) => item.locales),
    [["FR"]],
  )
  const same = structuredClone(p)
  same.scenes[0].title = "Retitled"
  assert.equal(trackChanges(p, same), same)
  const updated = structuredClone(p)
  updated.scenes[0].choices[0].label = "Listen"
  updated.scenes[0].blocks[0].text = "Fog rolls in"
  const result = trackChanges(p, updated)
  const scene = result.scenes[0]
  assert.equal(scene.choices[0].translations.FR.status, "review")
  assert.equal(scene.choices[0].translations.de.status, "draft")
  assert.equal(scene.blocks[0].meta.translations.de.status, "review")
  assert.equal(c.translations.FR.status, "final")
  assert.equal(a.meta.translations.de.status, "final")
  const changes = inspectLine(p, result, c.id, (s) => s)
  assert.ok(
    changes.some((item) => item.locale === "FR" && item.before === "final" && item.after === "review"),
  )
  assert.ok(changes.some((item) => item.before === c.label && item.after === "Listen"))
})

test("reader payloads preserve exact package bytes without interpreting script text as HTML", () => {
  const data = {
    language: "en",
    words: { choices: "Options </script>" },
    sha256: "f".repeat(64),
    story: JSON.stringify({ title: "</SCRIPT><b>雪 & 🎬</b>", line: "First\r\nsecond" }),
  }
  const html = makeReader({ style: "", script: "", source: "", wasm: "", hash: "" }, data)
  const payload = html.match(/id="story" type="application\/json">([^<]+)<\/script>/)
  assert.deepEqual(JSON.parse(payload[1]), data)
  assert.equal(html.includes("<b>"), false)
  assert.match(html, /connect-src 'none'/)
})

test("route imports accept only the matching package, its languages and a bounded list of IDs", async () => {
  const sha256 = "d".repeat(64)
  const route = { format: "plotema-playtest-1", sha256, locale: "fr", path: ["c.1", "c_2", "c.1"] }
  const read = (patch) => readRoute(new File([JSON.stringify({ ...route, ...patch })], "test.json"), sha256, ["fr"])
  assert.deepEqual(await read({}), route)
  assert.deepEqual((await read({ locale: "", path: [] })).path, [])
  await assert.rejects(read({ sha256: "e".repeat(64) }), /mismatch/)
  for (const patch of [
    { format: "plotema-save-1" }, { locale: "de" }, { flags: ["secret"] }, { path: [""] },
    { path: [3] }, { path: ["bad id"] }, { path: ["a".repeat(129)] }, { path: Array(100001).fill("a") },
  ]) await assert.rejects(read(patch), /invalid/)
  await assert.rejects(readRoute({ size: 16 * 1024 * 1024 + 1 }, sha256, []), /invalid/)
})

test("feedback files preserve alternate visits and reject untrusted fields or excessive work", async () => {
  const sha256 = "a".repeat(64)
  const note = {
    tag: "problem", kind: "line", target: "l1", body: "🎥".repeat(2000), path: ["a"], locale: "fr",
  }
  const route = { format: "plotema-playtest-2", sha256, locale: "", path: ["b"], notes: [note] }
  const read = (changes) => readRoute(new File([JSON.stringify({ ...route, ...changes })], "test.json"), sha256, ["fr"])
  assert.deepEqual(await read({}), route)
  for (const patch of [
    { format: "plotema-playtest-1" }, { notes: null }, { notes: [] }, { notes: [null] },
    { notes: Array(129).fill(note) }, { notes: Array(10).fill({ ...note, path: Array(10001).fill("a") }) },
    { notes: Array(32).fill({ ...note, path: Array(600).fill("a".repeat(128)) }) },
  ]) await assert.rejects(read(patch), /invalid/)
  for (const patch of [
    { target: "a b" }, { locale: "de" }, { path: ["#"] }, { kind: "other" }, { tag: "__proto__" },
    { body: "" }, { body: " " }, { body: "x".repeat(2001) }, { body: "\ud800" }, { context: {} },
    { author: "Impersonation" }, { flags: [] },
  ]) await assert.rejects(read({ notes: [{ ...note, ...patch }] }), /invalid/)
})

test("paged runtime requests send a revision pointer and use only issue samples for line context", () => {
  const full = example()
  assert.deepEqual(runtimeInput(full), { project: full })
  const p = { ...full, paged: true, scenes: full.scenes.map((s) => ({ ...s, blocks: [] })) }
  assert.deepEqual(runtimeInput(p), { id: p.id, revision: p.revision })
  const sample = {
    id: "distant",
    sceneId: p.scenes.at(-1).id,
    text: "A distant station",
    speaker: p.characters[0].id,
  }
  assert.deepEqual(issueContext(deliveryIndex(p, [sample]), { lineId: sample.id }), {
    text: sample.text,
    speaker: p.characters[0].name,
  })
  assert.equal(p.scenes.at(-1).blocks.length, 0)
})
