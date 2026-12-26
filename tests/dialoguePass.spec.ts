import { probeWave } from "./wave"
import { expect, type Page } from "@playwright/test"
import { readFile } from "node:fs/promises"
import { makeProject, makeScene, type Asset, type Project } from "../src/model"
import { test, button, users } from "./accountServer"

test.use({
  managed: true,
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1440, height: 910 },
})
const desk = (page: Page) => page.getByRole("dialog", { name: "Dialogue pass", exact: true })
async function request<T = Project>(
  page: Page, action: string, payload: object, username = users.editor.username,
): Promise<T> {
  const { origin } = new URL(page.url())
  const res = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { username, action, payload },
  })
  expect(res.status()).toBe(200)
  return res.json()
}
function wave() {
  const wav = Buffer.alloc(44 + 16000)
  wav.write("RIFF")
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write("WAVEfmt ", 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(16000, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write("data", 36)
  wav.writeUInt32LE(16000, 40)
  return wav
}
async function fixture(page: Page, many: boolean | "echoes" = false, audio = false) {
  page.setDefaultTimeout(7500)
  page.on("pageerror", (err) => {
    throw err
  })
  const project = makeProject("The turntable", "Departure")
  project.characters = [
    {
      id: "l",
      name: "Lee",
      description: "",
      color: "#79aad9",
      profile: { voice: "Keep the count low.", actor: "Not for handoff" },
    },
    { id: "ann", name: "Ann", description: "", color: "#98cb88" },
    { id: "d", name: "Dale", description: "", color: "#99c2ce" },
  ]
  const scene = project.scenes[0]
  const second = makeScene("Last stop")
  project.scenes.push(second)
  scene.blocks = [
    { id: "arrive", kind: "action", speaker: "", text: "A wheel turns." },
    {
      id: "l1",
      kind: "dialogue",
      speaker: "l",
      text: "Wait here. Wait, here!",
      meta: {
        listener: "ann",
        direction: "To the mirror",
        status: "final",
        voice: "recorded",
        translations: { fr: { text: "Attends ici.", status: "final" } },
      },
    },
    { id: "ann1", kind: "dialogue", speaker: "ann", text: "Wait here?" },
    { id: "l2", kind: "dialogue", speaker: "l", text: "Wait here for the bell.", meta: { listener: "ann" } },
    { id: "dale1", kind: "dialogue", speaker: "d", text: "The bell is gone." },
  ]
  scene.choices = [{ id: "again", target: scene.id, condition: "", effect: "", label: "Again" }]
  second.blocks = [{ id: "l3", kind: "dialogue", speaker: "l", text: "The bell is mine." }]
  if (many)
    for (let i = 0; i < 60; i++)
      second.blocks.push({
        id: "row" + i,
        kind: "dialogue",
        speaker: "l",
        text: many === "echoes" ? "Carriage on track " + i : "Carriage" + i + " carriage" + i,
      })
  if (audio) {
    const wav = wave()
    const clip = await request<Pick<Asset, "hash" | "mime" | "bytes">>(page, "putAsset", {
      base64: wav.toString("base64"),
      mime: "audio/wav",
    })
    project.assets = [{ ...clip, id: "source", name: "Reference.wav", description: "" }]
    scene.blocks[1].timing = { audioId: "source", offsetMs: 250, durationMs: 500 }
  }
  const before = await request(page, "save", { project })
  await request(page, "storyTestSave", {
    id: before.id,
    revision: before.revision,
    name: "Two visits",
    notes: "",
    route: { start: scene.id, initial: [], initialValues: {}, path: ["again"] },
  })
  await button(page, "Refresh projects").click()
  await button(page, before.title).click()
  await expect(page.locator("#b-l1")).toHaveValue("Wait here. Wait, here!")
  return { before, read: () => request(page, "get", { id: before.id }) }
}
async function tools(page: Page) {
  await page.locator("#b-l1").focus()
  await button(page, "Tools").click()
  await page.getByRole("menuitem", { name: "Dialogue pass", exact: true }).click()
  const root = desk(page)
  await expect(root.locator(".vp-row").first()).toBeVisible()
  return root
}
async function choose(page: Page, label: string, name: string) {
  await button(desk(page), label).click()
  await page.getByRole("menuitem", { name, exact: true }).click()
}
for (const stage of ["cleared line", "review", "unchanged"]) {
  test("recover only pending dialogue pass edits on access loss · " + stage, async ({ page, browser, signIn }) => {
    const admin = await browser.newPage()
    try {
      await signIn(admin, "admin")
      await page.bringToFront()
      await signIn(page, "editor")
      const { before } = await fixture(page)
      const { id, revision } = before
      const root = await tools(page)
      const rows = root.locator(".vp-row")
      const input = root.getByLabel("Revised line")
      const first = "  Stay here…\nWait for Zoë 🌊  "
      const last = stage === "cleared line" ? "" : "Stay by the bell."
      await rows.first().click()
      await input.fill(first)
      if (stage === "unchanged") {
        await input.fill(before.scenes[0].blocks[1].text)
      } else {
        await rows.last().click()
        await input.fill(last)
        if (stage === "review") {
          await button(root, "Review edits").click()
          await expect(root.locator(".vp-proof article")).toHaveCount(2)
        } else await expect(button(root, "Review edits")).toBeDisabled()
      }
      const owner = users.admin.username
      const { version } = await request<{ version: number }>(admin, "projectAccess", { id }, owner)
      await request(admin, "updateProjectAccess", { id, version, owner, members: [] }, owner)
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      await expect(root).toHaveCount(0, { timeout: 14000 })
      const recover = button(page, "Download draft")
      if (stage !== "unchanged") {
        await expect(recover).toBeVisible()
        const download = page.waitForEvent("download")
        await recover.click()
        expect(JSON.parse(await readFile(await (await download).path(), "utf8"))).toEqual({
          id, revision, characterId: "l", edits: [{ lineId: "l1", text: first }, { lineId: "l3", text: last }],
        })
      }
      await expect(recover).toHaveCount(0)
      expect(await request(admin, "get", { id }, owner)).toEqual(before)
    } finally {
      await admin.close()
    }
  })
}

test("trace a repeated phrase across roles, revise two lines and undo one revision", async ({
  page,
  signIn,
}) => {
  test.setTimeout(46000)
  await signIn(page, "editor")
  const { before, read } = await fixture(page)
  const root = await tools(page)
  const rows = root.locator(".vp-row")
  await expect(rows).toHaveCount(3)
  await choose(page, "Words per phrase", "2")
  const phrase = button(root, "wait here")
  await expect(phrase.locator("b")).toHaveText(["3", "1"])
  await phrase.click()
  await expect(rows).toHaveCount(3)
  await expect(rows.first().locator("mark")).toHaveText(["Wait here", "Wait, here"])
  await rows.nth(1).click()
  await expect(root.locator(".vp-near")).toContainText("Lines by other speakers are read-only")
  const input = root.getByLabel("Revised line")
  await expect(input).toHaveCount(0)
  await rows.first().click()
  await expect(root.locator(".vp-near")).toContainText("To the mirror")
  await input.fill("Stay here until I wave.")
  await rows.nth(2).click()
  await input.fill("Stay by the bell.")
  await button(root, "Review edits").click()
  await expect(root.locator(".vp-proof article")).toHaveCount(2)
  await expect(root.locator(".vp-summary span b")).toHaveText(["2", "2", "1"])
  expect(await read()).toEqual(before)
  await button(root, "Save dialogue pass").click()
  await expect(root).toContainText("Dialogue pass saved")
  const after = await read()
  expect(after.revision).toBe(before.revision + 1)
  expect(after.scenes[0].blocks[1]).toMatchObject({
    text: "Stay here until I wave.",
    meta: {
      voice: "pickup",
      status: "review",
      translations: { fr: { status: "review", text: "Attends ici." } },
    },
  })
  expect(after.scenes[0].blocks[2]).toEqual(before.scenes[0].blocks[2])
  expect(after.scenes[0].blocks[3].text).toBe("Stay by the bell.")
  await button(root, "Undo").click()
  await expect(root).toBeHidden()
  await expect.poll(async () => (await read()).scenes).toEqual(before.scenes)
})
test("separate repeated visits from original lines and preserve edits when changing scope", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, read } = await fixture(page)
  const root = await tools(page)
  await root.locator(".vp-row").last().click()
  await root.getByLabel("Revised line").fill("It belongs to us.")
  await choose(page, "Scene order", "Two visits")
  await expect(root.locator(".vp-row")).toHaveCount(2)
  await expect(root.locator(".vp-row-head").first()).toContainText("×2")
  await expect(button(root, "wait").locator("b")).toHaveText(["3", "1"])
  await expect(root).toContainText("Some edited lines are outside")
  await button(root, "Show edits only").click()
  await expect(root.locator(".vp-row")).toHaveCount(1)
  await expect(root.getByLabel("Revised line")).toHaveValue("It belongs to us.")
  await page.keyboard.press("Escape")
  const leave = page.getByText("Discard the edited lines from this pass?", { exact: true })
  await expect(leave).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(leave).toBeHidden()
  await button(root, "Review edits").click()
  await expect(root.locator(".vp-proof")).toContainText("It belongs to us.")
  await button(root, "Back").click()
  await button(root, "Close").click()
  await expect(leave).toBeVisible()
  await page
    .getByRole("dialog")
    .filter({ hasText: "Discard the edited lines from this pass?" })
    .getByRole("button", { name: "Discard", exact: true })
    .last()
    .click()
  await expect(root).toBeHidden()
  expect(await read()).toEqual(before)
})
test("review on a small screen, page through patterns and return to the source paragraph", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await fixture(page, true)
  await page.locator(".workbench-bar").getByRole("tab", { name: "Characters", exact: true }).click()
  await button(page, "Dialogue pass").click()
  const root = desk(page)
  await expect(root.locator(".vp-row")).toHaveCount(25)
  await page.setViewportSize({ width: 390, height: 790 })
  await root.getByRole("tab", { name: "Phrases" }).click()
  await expect(root.locator(".vp-phrase")).toHaveCount(50)
  await button(root, "Next page of matches").click()
  await expect(root.locator(".vp-phrase").first()).toBeInViewport()
  await root.getByLabel("Filter phrases").fill("carriage59")
  await expect(root.locator(".vp-phrase")).toHaveCount(1)
  await button(root, "carriage59").click()
  await expect(root.locator(".vp-row")).toHaveCount(1)
  await root.locator(".vp-row").click()
  const input = root.getByLabel("Revised line")
  await expect(input).toHaveValue("Carriage59 carriage59")
  await input.fill("  ")
  await expect(root.getByRole("alert")).toContainText("Each edited line needs text")
  await expect(button(root, "Review edits")).toBeDisabled()
  await button(root, "Revert line").click()
  await button(root, "Show in script").click()
  await expect(root).toBeHidden()
  await expect(page.locator("#b-row59")).toHaveValue("Carriage59 carriage59")
})
test("a stale save leaves the pass available as a private text export", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { before, read } = await fixture(page)
  const root = await tools(page)
  await root.getByLabel("Revised line").fill("Follow my lead.")
  await button(root, "Review edits").click()
  await expect(root.locator(".vp-proof")).toContainText("Follow my lead.")
  const other = await request(page, "save", { project: { ...before, title: "Different draft" } })
  await button(root, "Save dialogue pass").click()
  await expect(root.getByRole("alert")).toContainText(/newer revision/i)
  await button(root, "Back").click()
  const download = page.waitForEvent("download")
  await button(root, "Export edits").click()
  const content = await readFile(await (await download).path(), "utf8")
  expect(content).toContain("+ Follow my lead.")
  expect(content).toContain("- Wait here. Wait, here!")
  expect(content).not.toMatch(/Not for handoff|To the mirror|Attends ici/)
  expect(await read()).toEqual(other)
})

test("compare a single peer and listener, then navigate and revert a change via keyboard", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  await fixture(page)
  const root = await tools(page)
  await button(root, "Voice notes").click()
  await expect(page.getByText("Keep the count low.", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  const popup = page.getByRole("dialog", { name: "Dialogue comparison", exact: true })
  const role = async (name: string, text: string) => {
    const input = popup.getByRole("combobox", { name, exact: true })
    await input.fill(text)
    await page.getByRole("option", { name: text, exact: true }).click()
  }
  await button(root, "Dialogue comparison").click()
  await role("Compare with", "Ann")
  await button(popup, "Save").click()
  await choose(page, "Match position", "Line openings")
  await choose(page, "Repeated by this speaker", "Shared with others")
  await expect(button(root, "wait").locator("b")).toHaveText(["2", "1"])
  await expect(button(root, "the")).toHaveCount(0)
  await button(root, "Dialogue comparison").click()
  await role("Addressed to", "Ann")
  await button(popup, "Save").click()
  await expect(root.locator(".vp-row")).toHaveCount(2)
  await expect(root.locator(".vp-phrases")).toContainText("No repeated phrases")
  const line = root.getByLabel("Revised line")
  await line.fill("Wait outside.")
  await line.press("Control+Enter")
  await expect(line).toHaveValue("Wait here for the bell.")
  await line.press("Control+Shift+Enter")
  await expect(line).toHaveValue("Wait outside.")
  await button(root, "Dialogue comparison").click()
  await expect(popup).toContainText("Save or discard this pass")
  await expect(popup.getByRole("combobox", { name: "Character", exact: true })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await button(root, "Revert line").click()
  await expect(line).toHaveValue("Wait here. Wait, here!")
  await expect(button(root, "Review edits")).toBeDisabled()
})
test("audition the linked recording from its cue without altering timing or draft text", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, read } = await fixture(page, false, true)
  const root = await tools(page)
  const field = root.getByLabel("Revised line")
  await field.fill("On my signal.")
  await button(root, "Original recording").click()
  const audio = page.locator("audio.vp-audio")
  const codec = await probeWave(page, wave().toString("base64"))
  if (codec === 4) {
    test.info().annotations.push({
      type: "media",
      description:
        "The browser rejected the independent PCM control. Verified the unavailable state and original audio handoff.",
    })
    await expect(page.getByText("Media unavailable", { exact: true })).toBeVisible()
    await expect(audio).toHaveCount(0)
  } else {
    expect(codec).toBe(0)
    await expect(audio).toHaveAttribute("aria-label", "Reference.wav")
    await expect
      .poll(() => audio.evaluate((player: HTMLAudioElement) => player.currentTime))
      .toBeCloseTo(0.25, 2)
    await expect(audio).toHaveJSProperty("paused", true)
  }
  await expect(
    page.getByText("Original WAV files may include private recording metadata.", { exact: true }),
  ).toBeVisible()
  const file = page.waitForEvent("download")
  await button(page, "Download original WAV").click()
  const result = await file
  expect(result.suggestedFilename()).toBe("Reference.wav")
  expect((await readFile(await result.path())).equals(wave())).toBe(true)
  await expect(button(page, "Download original WAV")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("dialog", { name: "Original recording · Lee", exact: true })).toHaveCount(0)
  await expect(audio).toHaveCount(0)
  await expect(field).toHaveValue("On my signal.")
  expect(await read()).toEqual(before)
})
test("returning from the exchange reveals the active line in a compact pane", async ({ page, signIn }) => {
  test.setTimeout(42000)
  await signIn(page, "editor")
  await fixture(page, true)
  const root = await tools(page)
  await page.setViewportSize({ width: 390, height: 810 })
  await root.locator(".vp-row").first().click()
  const next = button(root, "Next line")
  for (let i = 0; i < 11; i++) await next.click()
  await expect(root.getByLabel("Revised line")).toHaveValue("Carriage8 carriage8")
  await root.getByRole("tab", { name: "Lines", exact: true }).click()
  const active = root.locator(".vp-row[aria-current=true]")
  await expect(active).toContainText("Carriage8 carriage8")
  await expect(active).toBeInViewport({ ratio: 0.9 })
  await page.setViewportSize({ width: 568, height: 320 })
  await active.click()
  await root.getByLabel("Revised line").fill("Change at platform four.")
  await button(root, "Review edits").click()
  await expect(root.locator(".vp-summary h3")).toBeInViewport()
})

test("nearby repeats link both voices and recheck drafts before a single save", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { before, read } = await fixture(page)
  const root = await tools(page)
  await button(root, "Nearby repeats").click()
  const pairs = root.locator(".eh-results article")
  await expect(pairs).toHaveCount(6)
  const first = pairs.first()
  await expect(first.locator("mark")).toHaveText(["Wait here", "Wait here"])
  await first.locator(".eh-side").last().click()
  await expect(root.locator(".vp-near")).toContainText("Lines by other speakers are read-only")
  const edit = root.getByLabel("Revised line")
  await expect(edit).toHaveCount(0)
  const same = root.locator(".eh-kinds").getByRole("button", { name: /Same speaker/ })
  await same.click()
  await expect(pairs).toHaveCount(2)
  await expect(first).toContainText("Lines between · 1")
  await first.locator(".eh-side").first().click()
  await expect(edit).toBeFocused()
  await expect
    .poll(() => edit.evaluate((e: HTMLTextAreaElement) => e.value.slice(e.selectionStart, e.selectionEnd)))
    .toBe("Wait here")
  await edit.fill("Stand by.")
  await expect(root).toContainText("Recheck to include your latest edits")
  await expect(first.locator("mark")).toHaveText(["Wait here", "Wait here"])
  await expect(edit).toHaveValue("Stand by.")
  await button(root, "Recheck").click()
  await expect(pairs).toHaveCount(1)
  await expect(first.locator("mark")).toHaveText(["the bell", "The bell"])
  await expect(await read()).toEqual(before)
  await choose(page, "Max lines between", "0")
  await expect(root).toContainText("No nearby repeats")
  await same.click()
  await expect(pairs).toHaveCount(3)
  await button(root, "Review edits").click()
  await expect(root.locator(".vp-summary span b")).toHaveText(["1", "2", "1"])
  await button(root, "Save dialogue pass").click()
  await expect(root).toContainText("Dialogue pass saved")
  const after = await read()
  expect(after.revision).toBe(before.revision + 1)
  expect(after.scenes[0].blocks[1]).toMatchObject({
    text: "Stand by.",
    meta: { voice: "pickup", translations: { fr: { status: "review" } } },
  })
  expect(after.scenes[0].blocks[2]).toEqual(before.scenes[0].blocks[2])
})

test("the return visit points to one editable source on a narrow screen", async ({ page, signIn }) => {
  await signIn(page, "editor")
  const { before, read } = await fixture(page)
  const root = await tools(page)
  await choose(page, "Scene order", "Two visits")
  await expect(root.locator(".vp-row-head").first()).toContainText("×2")
  await expect(button(root, "wait").locator("b")).toHaveText(["3", "1"])
  await page.setViewportSize({ width: 320, height: 742 })
  await expect(root.getByRole("tab", { name: "Phrases" })).toBeVisible()
  await button(root, "Nearby repeats").click()
  await choose(page, "Repeat type", "Same line revisited")
  const pairs = root.locator(".eh-results article")
  await expect(pairs).toHaveCount(2)
  const first = pairs.first()
  await expect(first).toContainText("Lines between · 3")
  const versions = first.locator(".eh-side")
  await expect(versions.first()).toContainText("Visit 1")
  await expect(versions.last()).toContainText("Visit 2")
  await expect(first.locator("mark")).toHaveText(["Wait here. Wait, here", "Wait here. Wait, here"])
  await expect.poll(() => root.evaluate((e) => e.scrollWidth - e.clientWidth)).toBeLessThanOrEqual(1)
  await versions.last().click()
  await expect(root.locator(".eh-context")).toContainText("Both visits use one source line.")
  const input = root.getByLabel("Revised line")
  await input.fill("Hold the door.")
  await button(root, "Recheck").click()
  await expect(first.locator("mark")).toHaveText(["Hold the door", "Hold the door"])
  await versions.first().click()
  await expect(input).toHaveValue("Hold the door.")
  await button(root, "Edited lines · 1").click()
  await expect(root.locator(".vp-row")).toHaveCount(1)
  await expect(root.locator(".vp-row")).toContainText("Hold the door.")
  expect(await read()).toEqual(before)
})

test("a changed story test invalidates nearby matches and keeps the editor's drafts", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, read } = await fixture(page)
  const root = await tools(page)
  await choose(page, "Scene order", "Two visits")
  await button(root, "Nearby repeats").click()
  const row = root.locator(".eh-side").first()
  await row.click()
  await root.getByLabel("Revised line").fill("Can you hear that?")
  const ref = { id: before.id, revision: before.revision }
  const [test] = await request<{ testId: string; version: number }[]>(page, "storyTestList", ref)
  await request(page, "storyTestUpdate", {
    ...ref,
    testId: test.testId,
    version: test.version,
    name: "Second pass",
    notes: "",
    recapture: false,
  })
  await button(root, "Recheck").click()
  await expect(root.getByRole("alert")).toContainText(/newer revision/i)
  await expect(row).toHaveCount(0)
  await button(root, "Refresh presence").click()
  await expect(root.locator(".vp-order")).toContainText("Second pass")
  await expect(row).toBeVisible()
  await button(root, "Edited lines · 1").click()
  await expect(root.getByLabel("Revised line")).toHaveValue("Can you hear that?")
  expect(await read()).toEqual(before)
})

test("paging through nearby repeats preserves both the checked phrases and the current edits", async ({
  page,
  signIn,
}) => {
  await signIn(page, "editor")
  const { before, read } = await fixture(page, "echoes")
  const root = await tools(page)
  await button(root, "Nearby repeats").click()
  await choose(page, "Minimum words", "3")
  await root
    .locator(".eh-kinds")
    .getByRole("button", { name: /Same speaker/ })
    .click()
  const pairs = root.locator(".eh-results article")
  await expect(pairs).toHaveCount(30)
  await expect(root.locator(".eh-list .vp-bottom")).toContainText("1–30 / 59")
  await button(root, "Next page of matches").click()
  await expect(pairs).toHaveCount(29)
  await expect(pairs.first().locator("mark")).toHaveText(["Carriage on track", "Carriage on track"])
  const input = root.getByLabel("Revised line")
  await expect(input).toHaveValue("Carriage on track 31")
  await input.fill("Platform change.")
  await button(root, "Previous page of matches").click()
  await expect(input).toHaveValue("Carriage on track 1")
  await button(root, "Next page of matches").click()
  await expect(input).toHaveValue("Platform change.")
  await expect(pairs.first()).toContainText("Carriage on track 31")
  await button(root, "Recheck").click()
  await expect(root.locator(".eh-list .vp-bottom")).toContainText("1–30 / 58")
  await choose(page, "Minimum words", "Whole lines")
  await expect(root).toContainText("No nearby repeats")
  await button(root, "Edited lines · 1").click()
  await expect(input).toHaveValue("Platform change.")
  expect(await read()).toEqual(before)
})
