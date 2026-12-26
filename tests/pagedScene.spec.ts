import { readFile } from "node:fs/promises"
import { expect, type Page } from "@playwright/test"
import { button, test, users } from "./accountServer"
import { probeWave, wave } from "./wave"

const script = [
  {
    format: "plotema-script/1",
    sceneCount: 2,
    project: {
      id: "salt",
      revision: 0,
      updatedAt: 0,
      title: "Salt Line",
      scenes: [],
      characters: [
        { id: "dan", name: "Daniel", description: "", color: "#22aa88" },
        {
          id: "mara",
          name: "Mara",
          description: "",
          color: "#926dcc",
          profile: { aliases: "Captain, Reed" },
        },
      ],
    },
  },
  {
    id: "quay",
    title: "A borrowed signal",
    status: "review",
    heading: "EXT. HARBOUR – NIGHT",
    synopsis: "A signal from a ship missing for seventeen years interrupts the watch.",
    notes: "Keep the radio off camera.",
    blocks: [
      {
        id: "start",
        kind: "action",
        speaker: "",
        text: "Across the empty harbour, three lights flicker on the breakwater. Daniel checks his watch.",
      },
      {
        id: "radio",
        kind: "dialogue",
        speaker: "dan",
        text: "Is anyone still out there?",
        meta: { voice: "recorded", translations: { de: { text: "Ist da noch jemand?", status: "final" } } },
      },
      { id: "end", kind: "action", speaker: "", text: "A voice answers through the static." },
    ],
    choices: [{ id: "board", label: "Take the ferry", target: "deck", condition: "", effect: "" }],
  },
  {
    id: "deck",
    title: "On deck",
    status: "draft",
    heading: "",
    synopsis: "",
    notes: "",
    blocks: [],
    choices: [],
  },
]
  .map((item) => JSON.stringify(item))
  .join("\n")

test.use({ pagedScript: script, managed: true, trace: "off", video: "off", screenshot: "off" })
const saveKey = (page: Page) =>
  page.evaluate(() => (/^(Mac|iPhone|iPad|iPod)/.test(navigator.platform) ? "Meta+S" : "Control+S"))
const writer = (page: Page) => page.getByRole("dialog", { name: "Edit scene", exact: true })
async function open(page: Page) {
  await button(page, "Salt Line").click()
  await button(page, "Edit scene").click()
  await expect(writer(page).getByLabel("Action 1", { exact: true })).toBeVisible()
}
async function api(page: Page, action: string, payload: unknown) {
  const origin = new URL(page.url()).origin
  const response = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: { action, payload, username: users.admin.username },
  })
  expect(response.status()).toBe(200)
  return response.json()
}
const location = { id: "salt", position: 0, sceneId: "quay" }
const read = (page: Page, revision: number) => api(page, "scriptScene", { ...location, revision })

test.describe("inline emphasis in a paged scene", () => {
  const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
  const original = {
    ...quay.blocks[0], text: "A red light", emphasis: [{ start: 2, end: 5, bold: true }],
  }
  quay.blocks[0] = original
  test.use({ pagedScript: [header, quay, deck].map((row) => JSON.stringify(row)).join("\n") })

  test("recover the emphasized word between two unsaved edits after access is restored", async ({
    page, browser, signIn,
  }) => {
    await signIn(page, "admin")
    await setEditorAccess(page, true)
    const editor = await browser.newPage()
    try {
      await signIn(editor, "editor")
      await open(editor)
      const dialog = writer(editor)
      const line = dialog.locator("#scene-write-start")
      const styled = dialog.locator(".emphasis-text span")
      const text = "🌊 " + original.text + "."
      await line.press("Home")
      await editor.keyboard.insertText("🌊 ")
      await line.press("End")
      await editor.keyboard.insertText(".")
      await expect(line).toHaveValue(text)
      await expect(styled).toHaveText("red")

      await setEditorAccess(page, false)
      const denied = editor.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === "saveScriptScene",
      )
      await line.press("Control+s")
      expect((await denied).status()).toBe(403)
      await expect(dialog).toHaveCount(0)
      await expect(button(editor, "Download draft")).toBeVisible()
      await button(editor, "Edit scene").click()
      await expect(editor.getByRole("alert")).toContainText("You no longer have permission")
      await expect(dialog).toHaveCount(0)
      expect((await read(page, 1)).scene.blocks[0]).toEqual(original)

      await setEditorAccess(page, true)
      await button(editor, "Edit scene").click()
      await expect(line).toHaveValue(text)
      await expect(dialog.locator(".sw-state")).toHaveText("Unsaved changes")
      await expect(styled).toHaveText("red")
      await line.press("Control+s")
      await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
      expect((await read(page, 2)).scene.blocks[0]).toEqual({
        ...original, text, emphasis: [{ start: 5, end: 8, bold: true }],
      })
      await button(dialog, "Read script").click()
      const word = editor.locator(".read-chapter .read-block p").first().locator("span")
      await expect(word).toHaveText("red")
      await expect(word).toHaveCSS("font-weight", "700")
    } finally {
      await editor.close()
    }
  })

  test("revocation during a restored paragraph read keeps only the local draft and never checks an unsent save", async ({
    page, browser, signIn,
  }) => {
    await signIn(page, "admin")
    await setEditorAccess(page, true)
    const editor = await browser.newPage()
    try {
      await signIn(editor, "editor")
      await open(editor)
      const dialog = writer(editor)
      const line = dialog.locator("#scene-write-start")
      const styled = dialog.locator(".emphasis-text span")
      await line.focus()
      await button(dialog, "Delete").click()
      await button(dialog, "Save").click()
      await button(editor, "Save changes").click()
      await expect(dialog.locator(".sw-head")).toContainText("Revision 2")
      const cut = (await read(page, 2)).scene
      expect(cut.blocks.map((block: { id: string }) => block.id)).toEqual(["radio", "end"])
      await button(dialog, "Undo").click()
      await line.press("Home")
      await editor.keyboard.insertText("🌊 ")
      await line.press("End")
      await editor.keyboard.insertText(".")
      const text = "🌊 " + original.text + "."
      await expect(line).toHaveValue(text)
      await expect(styled).toHaveText("red")

      const writes: string[] = []
      let revoke = true
      await editor.route("**/api/call", async (route) => {
        const { action, payload } = route.request().postDataJSON()
        if (action === "saveScriptScene" || action === "checkScriptSceneSave") writes.push(action)
        if (revoke && action === "referenceRead" && payload.revision === 1) {
          revoke = false
          await setEditorAccess(page, false)
        }
        await route.continue()
      })
      const denied = editor.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === "referenceRead",
      )
      await line.press("Control+s")
      expect((await denied).status()).toBe(403)
      await expect(dialog).toHaveCount(0)
      const download = editor.waitForEvent("download")
      await button(editor, "Download draft").click()
      const contents = await readFile(await (await download).path(), "utf8")
      const draft = JSON.parse(contents)
      expect(draft.changes).toHaveLength(1)
      expect(draft.changes[0]).toMatchObject({
        id: "start", text, emphasis: [{ start: 5, end: 8, bold: true }],
      })
      expect(contents).not.toMatch(/Is anyone still|Ist da noch|radio off camera|translations|recorded|A voice answers/)
      expect((await read(page, 2)).scene).toEqual(cut)

      await setEditorAccess(page, true)
      await button(editor, "Edit scene").click()
      await expect(line).toHaveValue(text)
      await expect(styled).toHaveText("red")
      await expect(dialog.locator(".sw-state")).toHaveText("Unsaved changes")
      expect(writes).toEqual([])
      await line.press("Control+s")
      await expect(dialog.locator(".sw-head")).toContainText("Revision 3")
      expect(writes).toEqual(["saveScriptScene"])
      expect((await read(page, 3)).scene.blocks).toEqual([
        { ...original, text, emphasis: [{ start: 5, end: 8, bold: true }] }, ...cut.blocks,
      ])
    } finally {
      await editor.close()
    }
  })

  test("keep an emphasized word between two edits in one save, undo, redo and reopen", async ({
    page, signIn,
  }) => {
    await signIn(page, "admin")
    await open(page)
    const dialog = writer(page)
    const line = dialog.locator("#scene-write-start")
    const styled = dialog.locator(".emphasis-text span")
    const prefix = "🌊 "
    const changed = {
      ...original, text: prefix + original.text + ".", emphasis: [{ start: 5, end: 8, bold: true }],
    }
    async function saveAndCheck(revision: number, expected: typeof original) {
      await expect(line).toHaveValue(expected.text)
      await expect(styled).toHaveText("red")
      await line.press("Control+s")
      await expect(dialog.getByText("Revision " + revision, { exact: true })).toBeVisible()
      expect((await read(page, revision)).scene.blocks[0]).toEqual(expected)
      await expect(styled).toHaveText("red")
    }

    await line.press("Home")
    await page.keyboard.insertText(prefix)
    await expect(line).toHaveValue(prefix + original.text)
    // Visit another paragraph to separate undo steps without a timing dependency.
    await dialog.locator("#scene-write-radio").focus()
    await line.press("End")
    await page.keyboard.insertText(".")
    await saveAndCheck(2, changed)
    await line.press("Control+z")
    await expect(line).toHaveValue(prefix + original.text)
    await line.press("Control+z")
    await saveAndCheck(3, original)
    await line.press("Control+y")
    await expect(line).toHaveValue(prefix + original.text)
    await line.press("Control+y")
    await saveAndCheck(4, changed)

    await page.reload()
    await button(page, "Salt Line").click()
    const first = page.locator(".read-chapter .read-block p").first()
    await expect(first).toHaveText(changed.text)
    await expect(first.locator("span")).toHaveText("red")
    await expect(first.locator("span")).toHaveCSS("font-weight", "700")
    await button(page, "Edit scene").click()
    await expect(line).toHaveValue(changed.text)
    await expect(styled).toHaveText("red")
    await button(dialog, "Read script").click()
    await expect(dialog).toHaveCount(0)

    // The exported text should keep the same emphasis after returning to Full.
    const check = async (format: string, text: string) => {
      const copy = await api(page, "import", { title: "Proof", format, text })
      const line = copy.scenes[0].blocks[0]
      expect(line.text).toBe(changed.text)
      expect(line.emphasis).toEqual(changed.emphasis)
    }
    const formats = ["fdx", "fountain"]
    for (const format of formats) {
      const text = await api(page, "scriptReadingCopy", { id: "salt", revision: 4, start: 0, end: 1, format })
      expect(text).not.toContain(quay.notes)
      await check(format, text)
    }
    const project = await api(page, "compactScript", { id: "salt", revision: 4 })
    expect(project.scenes[0].blocks[0]).toEqual(changed)
    for (const format of formats) await check(format, await api(page, "export", { project, format }))
  })
})

test.describe("overlapping emphasis", () => {
  const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
  const original = {
    ...quay.blocks[0], text: "A crimson light",
    emphasis: [
      { start: 2, end: 4, bold: true, italic: true },
      { start: 4, end: 7, bold: true, italic: true, underline: true },
      { start: 7, end: 9, bold: true, underline: true },
    ],
  }
  quay.blocks[0] = original
  test.use({ pagedScript: [header, quay, deck].map((row) => JSON.stringify(row)).join("\n") })

  test("keep a shared style typed at the new join after replacing part of a word", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await open(page)
    const dialog = writer(page)
    const line = dialog.locator("#scene-write-start")
    await line.focus()
    await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 7))
    await page.keyboard.insertText("n")
    await expect(line).toHaveValue("A non light")
    await page.keyboard.insertText("e")
    await expect(line).toHaveValue("A neon light")
    await expect(dialog.locator(".emphasis-text span")).toHaveText(["n", "e", "on"])
    await line.press("Control+s")
    await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
    expect((await read(page, 2)).scene.blocks[0]).toEqual({
      ...original, text: "A neon light",
      emphasis: [
        { start: 2, end: 3, bold: true, italic: true },
        { start: 3, end: 4, bold: true },
        { start: 4, end: 6, bold: true, underline: true },
      ],
    })
  })

  test("keep shared formatting across adjacent styles when editing the surrounding sentence", async ({
    page, signIn,
  }) => {
    await signIn(page, "admin")
    await open(page)
    const dialog = writer(page)
    const line = dialog.locator("#scene-write-start")
    await line.focus()
    await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 8))
    await page.keyboard.insertText("ya")
    await line.press("Home")
    await page.keyboard.insertText("Now ")
    await line.press("End")
    await page.keyboard.insertText(".")
    await expect(line).toHaveValue("Now A cyan light.")
    await expect(dialog.locator(".emphasis-text span")).toHaveText(["c", "ya", "n"])
    await line.press("Control+s")
    await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
    expect((await read(page, 2)).scene.blocks[0]).toEqual({
      ...original, text: "Now A cyan light.",
      emphasis: [
        { start: 6, end: 7, bold: true, italic: true },
        { start: 7, end: 9, bold: true },
        { start: 9, end: 10, bold: true, underline: true },
      ],
    })
  })
})

test("write, recast by alias, reorder and reopen a paged scene", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await expect(button(dialog, "Daniel")).toBeEnabled()
  if (process.env.PLOTEMA_PAGE_SHOTS) {
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/writer.png", animations: "disabled" })
  }
  await button(dialog, "Daniel · Lines 1").click()
  await expect(line).toBeFocused()
  await line.press("F2")
  const search = page.getByLabel("Find a speaker by name, alias or ID")
  await search.fill("Reed")
  await search.press("Enter")
  await expect(button(dialog, "Mara")).toBeVisible()
  await expect(dialog.locator(".sw-stats")).toContainText("Pickup1")
  await expect(dialog.locator(".sw-stats")).toContainText("Translations1")
  await line.press("End")
  await page.keyboard.press("Enter")
  const reply = dialog.getByLabel("Dialogue 3", { exact: true })
  await expect(reply).toBeFocused()
  await page.keyboard.type("The channel is open.")
  await page.keyboard.press("Alt+ArrowDown")
  await expect(dialog.getByLabel("Dialogue 4", { exact: true })).toHaveValue("The channel is open.")
  await page.keyboard.press("Control+z")
  await expect(reply).toHaveValue("The channel is open.")
  await dialog.getByLabel("Scene title").fill("The answering light")
  await dialog.getByLabel("Synopsis").fill("An old ship calls back.")
  await dialog.getByLabel("Notes").fill("Hold for the bell.")
  await page.keyboard.press("Control+s")
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  const { scene } = await read(page, 2)
  expect(scene.title).toBe("The answering light")
  expect(scene.notes).toBe("Hold for the bell.")
  expect(scene.synopsis).toBe("An old ship calls back.")
  expect(scene.blocks[1]).toMatchObject({
    id: "radio",
    speaker: "mara",
    meta: { voice: "pickup", translations: { de: { status: "review" } } },
  })
  expect(scene.blocks[2].text).toBe("The channel is open.")
  expect(scene.choices[0].target).toBe("deck")
  await button(dialog, "Read script").click()
  await expect(page.locator(".read-chapter")).toContainText("The channel is open.")
  await button(page, "Take the ferry").click()
  await expect(page.locator(".pg-tools")).toContainText("On deck")
  await button(page, "Edit scene").click()
  await button(dialog, "New paragraph").click()
  await page.keyboard.type("A bell rings.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await page.reload()
  await button(page, "Salt Line").click()
  await button(page, "Take the ferry").click()
  await expect(page.locator(".read-chapter")).toContainText("A bell rings.")
})

test("the scene writer names the current paragraph type and keeps the dialogue controls usable on a phone", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const editor = writer(page)
  const toolbar = editor.getByRole("toolbar", { name: "Script toolbar" })
  const speech = editor.getByLabel("Dialogue 2", { exact: true })
  await speech.focus()
  await expect(button(toolbar, "Paragraph type · Dialogue")).toBeVisible()
  await button(toolbar, "Paragraph type · Dialogue").press("Enter")
  const menu = page.getByRole("menu", { name: "Paragraph type · Dialogue", exact: true })
  await expect(menu).toBeVisible()
  await menu.getByRole("menuitem", { name: "Action", exact: true }).click()
  await expect(menu).toHaveCount(0)
  await expect(button(toolbar, "Paragraph type · Action")).toBeVisible()
  await editor.getByLabel("Action 2", { exact: true }).press("Control+z")
  await expect(button(toolbar, "Paragraph type · Dialogue")).toBeVisible()
  await expect(speech).toHaveValue("Is anyone still out there?")
  await expect(button(editor, "Save")).toHaveAttribute("aria-keyshortcuts", await saveKey(page))
  await expect(button(editor, "Daniel · Lines 1")).toHaveText(/Daniel\s*· Lines 1/)
  await expect(button(editor, "In your scene · 0")).toBeVisible()
  await page.setViewportSize({ width: 320, height: 620 })
  await page.evaluate(() => document.fonts.ready)
  for (const control of [button(editor, "Daniel"), speech]) {
    await expect(control).toBeVisible()
    const size = await control.boundingBox()
    expect(size!.height).toBeGreaterThanOrEqual(24)
  }
  expect((await read(page, 1)).scene.blocks[1].speaker).toBe("dan")
})

test("typing through a delayed save and cancelling a removal both preserve the draft", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  let release!: () => void, received!: () => void
  const waiting = new Promise<void>((resolve) => {
    release = resolve
  })
  const pending = new Promise<void>((resolve) => {
    received = resolve
  })
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "saveScriptScene") return route.continue()
    const response = await route.fetch()
    received()
    await waiting
    await route.fulfill({ response })
  })
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("A first transmission.")
  await line.press("Control+s")
  await pending
  await line.fill("A second transmission.")
  release()
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  await expect(line).toHaveValue("A second transmission.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await line.focus()
  await button(dialog, "Delete").click()
  await button(dialog, "Save").click()
  await button(page, "Keep editing").click()
  await button(dialog, "Undo").click()
  await expect(line).toHaveValue("A second transmission.")
  await button(dialog, "Delete").click()
  await button(dialog, "Save").click()
  await button(page, "Save changes").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  expect((await read(page, 4)).scene.blocks.map((b: { id: string }) => b.id)).toEqual(["start", "end"])
  await dialog.getByLabel("Action 1", { exact: true }).fill("Not yet.")
  await page.keyboard.press("Escape")
  await button(page, "Keep editing").click()
  await expect(dialog.getByLabel("Action 1", { exact: true })).toHaveValue("Not yet.")
})

test("undo after a committed save with a lost response stays unsaved until the original is restored", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  const initial = await line.inputValue()
  let release!: () => void
  const waiting = new Promise<void>((resolve) => (release = resolve))
  let committed!: () => void
  const saved = new Promise<void>((resolve) => (committed = resolve))
  let writes = 0
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "saveScriptScene" || ++writes > 1) return route.continue()
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    committed()
    await waiting
    await route.abort("failed")
  })
  await line.fill("A call from the shore.")
  await line.press("Control+s")
  await saved
  await line.press("Control+z")
  await expect(line).toHaveValue(initial)
  release()
  await expect(dialog.locator(".sw-state")).not.toContainText("Saving")
  expect((await read(page, 2)).scene.blocks[1].text).toBe("A call from the shore.")
  await expect(dialog.locator(".sw-state")).toHaveText("Unsaved changes")
  await expect(button(dialog, "Save")).toBeEnabled()
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await expect(dialog.locator(".sw-state")).toHaveText("Saved")
  expect((await read(page, 3)).scene.blocks[1].text).toBe(initial)
  expect(writes).toBe(2)
})

test("check an interrupted scene save without resending newer words or replacing a peer edit", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  let writes = 0
  let checks = 0
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptScene" && ++writes === 1) {
      expect((await route.fetch()).ok()).toBe(true)
      return route.abort()
    }
    if (action === "checkScriptSceneSave") {
      expect(payload).not.toHaveProperty("blocks")
      if (++checks === 1) return route.abort()
    }
    return route.continue()
  })
  await line.fill("First light.")
  await line.press("Control+s")
  await expect(dialog.locator(".sw-state")).toHaveText("Unconfirmed")
  await expect(button(dialog, "Save")).toBeDisabled()
  await line.fill("New wording while offline.")
  await page.keyboard.press("Escape")
  await button(page, "Keep editing").click()
  await api(page, "saveParagraph", {
    ...location,
    revision: 2,
    lineId: "radio",
    text: "From the other writer.",
  })
  await button(dialog, "Check save").click()
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  await expect(dialog.locator(".sw-state")).toHaveText("Unsaved changes")
  await expect(line).toHaveValue("New wording while offline.")
  expect(writes).toBe(1)
  expect(checks).toBe(2)
  await button(dialog, "Save").click()
  const merge = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(merge).toBeVisible()
  await expect(merge).toContainText("From the other writer.")
  await expect(merge).toContainText("New wording while offline.")
  expect((await read(page, 3)).scene.blocks[1].text).toBe("From the other writer.")
})

test("re-authentication keeps the pending scene save and checks it without a second write", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  let writes = 0
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "saveScriptScene") return route.continue()
    writes++
    expect((await route.fetch()).ok()).toBe(true)
    await page.context().clearCookies()
    return route.abort()
  })
  await line.fill("More lights on the quay.")
  await line.press("Control+s")
  await expect(page.getByRole("dialog", { name: "Plotema" })).toBeVisible()
  await expect(dialog).toBeHidden()
  await signIn(page, "admin", true)
  await expect(line).toHaveValue("More lights on the quay.")
  await expect(dialog.locator(".sw-state")).toHaveText("Unconfirmed")
  await button(dialog, "Check save").click()
  await expect(dialog.locator(".sw-state")).toHaveText("Saved")
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  expect((await read(page, 2)).scene.blocks[1].text).toBe("More lights on the quay.")
  expect(writes).toBe(1)
})

test("checking an undelivered scene blocks its late arrival and lets the author retry explicitly", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  let delayed: unknown
  await page.route("**/api/call", async (route) => {
    const request = route.request().postDataJSON()
    if (request.action !== "saveScriptScene" || delayed) return route.continue()
    delayed = request
    return route.abort()
  })
  await line.fill("Never received.")
  await button(dialog, "Save").click()
  await expect(dialog.getByRole("alert")).toContainText("This save didn’t reach the project")
  const origin = new URL(page.url()).origin
  const late = await page.request.post(origin + "/api/call", {
    headers: { Origin: origin },
    data: delayed,
  })
  expect(late.status()).toBe(409)
  expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
  await line.fill("The latest choice.")
  await line.press("Control+s")
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  expect((await read(page, 2)).scene.blocks[1].text).toBe("The latest choice.")
})

test("an unconfirmed paragraph removal keeps later typing and blocks undo of deleted metadata", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  let blocked = true
  await page.route("**/api/call", async (route) => {
    const { action } = route.request().postDataJSON()
    if (blocked && action === "saveScriptScene") {
      expect((await route.fetch()).ok()).toBe(true)
      return route.abort()
    }
    if (blocked && action === "checkScriptSceneSave") return route.abort()
    return route.continue()
  })
  await dialog.getByLabel("Dialogue 2", { exact: true }).focus()
  await button(dialog, "Delete").click()
  await button(dialog, "Save").click()
  await button(page, "Save changes").click()
  await expect(dialog.locator(".sw-state")).toHaveText("Unconfirmed")
  await expect(button(dialog, "Undo")).toBeDisabled()
  const line = dialog.getByLabel("Action 1", { exact: true })
  await line.fill("Down at the quay.")
  blocked = false
  await line.press("Control+s")
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  await expect(line).toHaveValue("Down at the quay.")
  await expect(dialog.locator(".sw-state")).toHaveText("Unsaved changes")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  const { scene } = await read(page, 3)
  expect(scene.blocks.map((b: { id: string }) => b.id)).toEqual(["start", "end"])
  expect(scene.blocks[0].text).toBe("Down at the quay.")
})

function editDeck(page: Page, revision: number, title: string) {
  return api(page, "saveScriptScene", {
    id: "salt",
    position: 1,
    sceneId: "deck",
    revision,
    title,
    heading: "",
    synopsis: "",
    notes: "",
    removed: [],
    blocks: [{ id: "bell", kind: "action", insert: revision === 1, speaker: "", text: title + "." }],
  })
}

test("writing across independent updates keeps the peer's scene and refreshes the reader", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("Who is on watch?")
  await editDeck(page, 1, "The tide turns")
  await line.press("Control+s")
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await expect(dialog.getByText("Other scenes updated")).toBeVisible()
  await expect(line).toHaveValue("Who is on watch?")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/synced.png", animations: "disabled" })
  await page.setViewportSize({ width: 390, height: 780 })
  await expect(dialog.getByRole("status", { name: "Other scenes updated" })).toBeVisible()
  expect(
    await dialog.locator(".sw-head").evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  await page.setViewportSize({ width: 1440, height: 960 })
  await line.fill("Are you still on watch?")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  // A peer can also save after our receipt but before we return to the reader.
  await editDeck(page, 4, "High water")
  await button(dialog, "Read script").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 5")
  await expect(page.locator(".pg-list")).toContainText("High water")
  await expect(page.locator(".read-chapter")).toContainText("Are you still on watch?")
  await button(page, "Take the ferry").click()
  await expect(page.locator(".read-chapter")).toContainText("High water.")
})

test("a quick correction keeps its focus and updates the directory after an independent save", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  const chapter = page.locator(".read-chapter")
  await button(chapter, "Edit paragraph · 2").click()
  const correction = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  await correction.getByRole("textbox").fill("Who sent the signal?")
  await editDeck(page, 1, "The bell rings")
  await button(correction, "Save changes").click()
  await expect(correction).not.toBeVisible()
  await expect(page.locator(".pg-head")).toContainText("Other scenes updated")
  await expect(page.locator(".pg-list")).toContainText("The bell rings")
  await expect(chapter.locator('[data-current-line="true"]')).toContainText("Who sent the signal?")
  const { scene } = await read(page, 3)
  expect(scene.blocks[1].meta).toMatchObject({ voice: "pickup", translations: { de: { status: "review" } } })
  await button(page, "Take the ferry").click()
  await expect(chapter).toContainText("The bell rings.")
})

async function setEditorAccess(page: Page, allow: boolean) {
  const { version } = await api(page, "projectAccess", { id: "salt" })
  await api(page, "updateProjectAccess", {
    id: "salt",
    owner: users.admin.username,
    version,
    members: allow ? [{ username: users.editor.username, access: "editor" }] : [],
  })
}

test("a lost scene reply requires current access to check after rejoining", async ({
  page,
  signIn,
  browser,
}) => {
  await signIn(page, "admin")
  await setEditorAccess(page, true)
  const editor = await browser.newPage()
  try {
    await signIn(editor, "editor")
    await open(editor)
    const dialog = writer(editor)
    const line = dialog.getByLabel("Dialogue 2", { exact: true })
    let writes = 0
    await editor.route("**/api/call", async (route) => {
      if (route.request().postDataJSON().action !== "saveScriptScene") return route.continue()
      writes++
      expect((await route.fetch()).ok()).toBe(true)
      await setEditorAccess(page, false)
      return route.abort()
    })
    await line.fill("An incoming boat.")
    const check = editor.waitForResponse((response) =>
      response.url().endsWith("/api/call") && response.request().postDataJSON().action === "checkScriptSceneSave")
    await line.press("Control+s")
    expect((await check).status()).toBe(403)
    await expect(dialog).toHaveCount(0)
    await expect(button(editor, "Download draft")).toBeVisible()
    await button(editor, "Edit scene").click()
    await expect(editor.getByRole("alert")).toContainText("You no longer have permission")
    await expect(dialog).toHaveCount(0)
    await setEditorAccess(page, true)
    await button(editor, "Edit scene").click()
    await expect(dialog.locator(".sw-state")).toHaveText("Unconfirmed")
    await expect(line).toHaveValue("An incoming boat.")
    await line.fill("An incoming boat in the fog.")
    await button(dialog, "Check save").click()
    await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
    await expect(dialog.getByRole("alert")).toHaveCount(0)
    await expect(dialog.locator(".sw-state")).toHaveText("Unsaved changes")
    await expect(line).toHaveValue("An incoming boat in the fog.")
    expect((await read(page, 2)).scene.blocks[1].text).toBe("An incoming boat.")
    expect(writes).toBe(1)
  } finally {
    await editor.close()
  }
})

test("two signed-in writers keep their drafts through revocation and rejoin", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  await setEditorAccess(page, true)
  const editor = await browser.newPage()
  try {
    await signIn(editor, "editor")
    await open(page)
    const first = writer(page)
    const question = first.getByLabel("Dialogue 2", { exact: true })
    await question.fill("Can you hear the bell?")
    await button(editor, "Salt Line").click()
    await button(editor, "Take the ferry").click()
    await expect(editor.locator(".pg-tools")).toContainText("On deck")
    await button(editor, "Edit scene").click()
    const second = writer(editor)
    await button(second, "New paragraph").click()
    const action = second.getByLabel("Action 1", { exact: true })
    await action.fill("A bell sounds.")
    await button(second, "Save").click()
    await expect(second.getByText("Revision 2", { exact: true })).toBeVisible()
    await button(first, "Save").click()
    await expect(first.getByText("Revision 3", { exact: true })).toBeVisible()
    await expect(first.getByText("Other scenes updated")).toBeVisible()

    await action.fill("A bell sounds twice.")
    await setEditorAccess(page, false)
    await button(second, "Save").click()
    await expect(second).toHaveCount(0)
    await expect(editor.locator(".script-browser")).toHaveCount(0)
    await button(editor, "Cancel").click()
    await expect(button(editor, "Discard")).toBeVisible()
    await button(editor, "Cancel").click()
    await expect(button(editor, "Download draft")).toBeVisible()
    await button(editor, "Edit scene").click()
    await expect(editor.getByRole("alert")).toContainText("You no longer have permission")
    await expect(second).toHaveCount(0)
    const deck = { id: "salt", sceneId: "deck", position: 1 }
    const denied = await api(page, "scriptScene", { ...deck, revision: 3 })
    expect(denied.scene.blocks[0].text).toBe("A bell sounds.")
    await setEditorAccess(page, true)
    await button(editor, "Edit scene").click()
    await expect(action).toHaveValue("A bell sounds twice.")
    await button(second, "Save").click()
    await expect(second.getByText("Revision 4", { exact: true })).toBeVisible()
    await expect(second.getByText("Other scenes updated")).toBeVisible()
    await expect(second.getByRole("alert")).toHaveCount(0)
    await button(second, "Read script").click()
    await expect(editor.locator(".read-chapter")).toContainText("A bell sounds twice.")
    await button(editor, "Edit scene").click()
    await expect(second.locator(".sw-state")).toHaveText("Saved")
    await expect(action).toHaveValue("A bell sounds twice.")
    await button(first, "Read script").click()
    await expect(page.locator(".read-chapter")).toContainText("Can you hear the bell?")
    await button(page, "Take the ferry").click()
    await expect(page.locator(".read-chapter")).toContainText("A bell sounds twice.")
  } finally {
    await editor.close()
  }
})

test("compare concurrent wording without overwriting a different paragraph", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("My new question")
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "Their new question" })
  await api(page, "saveParagraph", { ...location, revision: 2, lineId: "end", text: "Their new action" })
  await button(dialog, "Save").click()
  const comparison = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(comparison).toContainText("My new question")
  await expect(comparison).toContainText("Their new question")
  await expect(button(comparison, "Keep editing")).toBeDisabled()
  await button(comparison, "Keep mine").click()
  await button(comparison, "Keep editing").click()
  await expect(line).toHaveValue("My new question")
  await expect(dialog.getByLabel("Action 3", { exact: true })).toHaveValue("Their new action")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  const { scene } = await read(page, 4)
  expect(scene.blocks[1].text).toBe("My new question")
  expect(scene.blocks[2].text).toBe("Their new action")
})

test("compact light layout preserves text through a failed request, retry and split", async ({
  page,
  signIn,
}) => {
  await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
  await page.setViewportSize({ width: 680, height: 640 })
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light")
  await expect(dialog.locator("aside")).toHaveCount(0)
  const text = dialog.getByLabel("Action 1", { exact: true })
  await text.fill("A bell. Silence.")
  await text.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(7, 8))
  await text.press("Alt+F10")
  const bar = dialog.getByRole("toolbar", { name: "Script toolbar" })
  await expect(button(bar, "Paragraph type · Action")).toBeFocused()
  await page.keyboard.press("ArrowRight")
  await expect(button(bar, "Paragraph type · Action")).not.toBeFocused()
  await page.keyboard.press("Escape")
  await expect(text).toBeFocused()
  await page.keyboard.press("Enter")
  const next = dialog.getByLabel("Action 2", { exact: true })
  await expect(next).toHaveValue("Silence.")
  await next.press("Tab")
  const speech = dialog.getByLabel("Dialogue 2", { exact: true })
  await expect(speech).toHaveValue("Silence.")
  await speech.press("End")
  await speech.press("Shift+Enter")
  await page.keyboard.insertText("静かな夜")
  const expected = "Silence.\n静かな夜"
  await expect(speech).toHaveValue(expected)
  await page.route("**/api/call", (route) => route.abort(), { times: 1 })
  await button(dialog, "Save").click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  await expect(speech).toHaveValue(expected)
  await button(dialog, "Save").click()
  await expect(dialog.getByRole("alert")).toHaveCount(0)
  await expect(button(dialog, "Save")).toBeDisabled()
  await expect.poll(async () => (await api(page, "list", {}))[0].revision).toBe(2)
  const { scene } = await read(page, 2)
  expect(scene.blocks[0].text).toBe("A bell.")
  expect(scene.blocks[1].text).toBe(expected)
  await page.setViewportSize({ width: 390, height: 700 })
  const tools = dialog.locator(".sw-tools")
  const actions = [
    "Paragraph type · Dialogue",
    "Add paragraph",
    "Write together",
    "Direct connections",
    "Use in reactive dialogue",
    "Tag passage",
    "Search project",
    "Move up",
    "Move down",
    "Delete",
  ]
  await expect(tools.getByRole("button")).toHaveCount(actions.length)
  for (const [index, name] of actions.entries()) {
    await expect(tools.getByRole("button").nth(index)).toHaveAccessibleName(name)
  }
  await expect
    .poll(() =>
      tools.evaluate((el, count) => {
        const buttons = Array.from(el.querySelectorAll("button"))
        const centers = buttons.map((button) => {
          const { top, height } = button.getBoundingClientRect()
          return top + height / 2
        })
        return (
          buttons.length === count &&
          buttons.every((button) => {
            const rect = button.getBoundingClientRect()
            return rect.width > 0 && rect.height > 0 && rect.left >= -1 && rect.right <= innerWidth + 1
          }) &&
          el.scrollWidth <= el.clientWidth + 1 &&
          Math.max(...centers) - Math.min(...centers) < 1
        )
      }, actions.length),
    )
    .toBe(true)
  await button(dialog, "Scene details").click()
  await expect(dialog.getByLabel("Scene title")).toBeVisible()
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
})

test("preparing an edit is optional and only starts when writing", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const requests: unknown[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "prepareScriptEdit") return route.continue()
    requests.push(payload)
    return route.fulfill({ status: 503, json: { code: "busy", message: "Try later" } })
  })
  await button(page, "Salt Line").click()
  const chapter = page.locator(".read-chapter")
  await expect(chapter).toContainText("Is anyone still out there?")
  expect(requests).toHaveLength(0)
  await button(chapter, "Edit paragraph · 2").click()
  const correction = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  await expect.poll(() => requests).toEqual([{ id: "salt", revision: 1 }])
  await correction.getByRole("textbox").fill("Where is the ferry?")
  await button(correction, "Save changes").click()
  await expect(chapter).toContainText("Where is the ferry?")
  await button(page, "Edit scene").click()
  await expect
    .poll(() => requests)
    .toEqual([
      { id: "salt", revision: 1 },
      { id: "salt", revision: 2 },
    ])
  const dialog = writer(page)
  await dialog.getByLabel("Action 1", { exact: true }).fill("The signal returns.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  const { scene } = await read(page, 3)
  expect(scene.blocks[0].text).toBe("The signal returns.")
  expect(scene.blocks[1].text).toBe("Where is the ferry?")
})

test("reviewers discuss a paged line with its editor without gaining write access", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  const { version } = await api(page, "projectAccess", { id: "salt" })
  await api(page, "updateProjectAccess", {
    id: "salt",
    owner: users.admin.username,
    version,
    members: [{ username: users.reviewer.username, access: "reviewer" }],
  })
  const reader = await browser.newPage()
  try {
    await signIn(reader, "reviewer")
    await button(reader, "Salt Line").click()
    await expect(reader.locator(".read-chapter")).toContainText("Is anyone still out there?")
    await expect(button(reader, "Edit scene")).toHaveCount(0)
    await expect(button(reader, "Characters")).toHaveCount(0)
    await expect(button(reader, "Storylines")).toHaveCount(0)
    await expect(button(reader, "Script order")).toHaveCount(0)
    await expect(button(reader, "Add choice")).toHaveCount(0)
    await expect(button(reader, "Edit choice · Take the ferry")).toHaveCount(0)
    await expect(reader.locator(".pg-edit-paragraph")).toHaveCount(0)
    await button(reader, "Comments").click()
    const panel = reader.locator(".review-panel")
    await button(reader, "Comment on line 2").click()
    const draft = reader.getByRole("dialog", { name: "Add comment" })
    await expect(draft.locator(".note-excerpt")).toContainText("Daniel · Is anyone still out there?")
    await expect(draft.locator(".note-actor")).toContainText("@sam")
    await expect(button(draft, "Suggest an edit")).toBeEnabled()
    await draft.getByLabel("Comment", { exact: true }).fill("Does Daniel know who is listening?")
    await button(draft, "Add comment").click()
    await expect(panel.locator(".note-message")).toContainText("Does Daniel know")
    await expect(button(panel, "Resolve")).toHaveCount(0)
    await button(page, "Salt Line").click()
    await button(page, "Comments").click()
    const editing = page.locator(".review-panel")
    await editing.locator(".note-card").filter({ hasText: "Does Daniel know" }).click()
    await editing.getByRole("textbox", { name: "Reply", exact: true }).fill("No. The voice surprises him.")
    await button(editing, "Reply").click()
    await expect(editing.locator(".note-message")).toHaveCount(2)
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/paged-discussion.png",
        animations: "disabled",
      })
    await button(editing, "Resolve").click()
    await expect(button(editing, "Reopen")).toBeVisible()
    await button(panel, "Refresh comments").click()
    await expect(panel.locator(".note-event")).toContainText("@kit · Resolved")
    await expect(button(panel, "Reopen")).toHaveCount(0)
    await button(reader, "Read script").click()
    await button(reader, "Take the ferry").click()
    await expect(reader.locator(".pg-tools")).toContainText("On deck")
    await button(reader, "Comments").click()
    await expect(panel.locator(".note-card")).toHaveCount(0)
    await button(panel, "Comment on scene").click()
    await expect(draft.locator(".note-excerpt")).toContainText("On deck")
    await draft.getByLabel("Comment", { exact: true }).fill("How much time has passed?")
    await button(draft, "Add comment").click()
    await expect(panel.locator(".note-message")).toContainText("How much time")
    const reviews = await api(page, "reviewList", { id: "salt" })
    expect(reviews.revision).toBe(1)
    expect(reviews.threads.map((t: { anchor: { position: number } }) => t.anchor.position)).toEqual([1, 0])
  } finally {
    await reader.close()
  }
})

test("keyboard users can follow each reader tab to its search results and return to the selected scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  const reader = page.locator(".script-browser")
  const scenes = reader.getByRole("tab", { name: "Scenes" })
  await expect(reader.locator(".read-chapter")).toHaveAccessibleName("A borrowed signal")
  await expect(reader.getByRole("region", { name: "A borrowed signal" })).toHaveCount(1)
  await scenes.focus()
  for (const [tabName, field] of [
    ["Scenes", "Find a scene, heading or number"],
    ["Script text", "Search text"],
    ["Comments", "Search comments or authors"],
  ]) {
    if (tabName !== "Scenes") await page.keyboard.press("ArrowRight")
    const tab = reader.getByRole("tab", { name: tabName, exact: true })
    const panel = reader.getByRole("tabpanel", { name: tabName, exact: true })
    await expect(tab).toBeFocused()
    await expect(tab).toHaveAttribute("aria-selected", "true")
    await expect(panel).toBeVisible()
    await expect(tab).toHaveAttribute("aria-controls", (await panel.getAttribute("id"))!)
    await expect(panel.getByRole("searchbox", { name: field, exact: true })).toBeVisible()
  }
  await page.keyboard.press("Home")
  await expect(scenes).toBeFocused()
  await expect(reader.getByRole("tabpanel", { name: "Scenes" }).getByRole("option", { selected: true }))
    .toContainText("A borrowed signal")
})

test("find a reply across scenes, open its thread and return to the same search on a narrow screen", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  const notes = [
    ["quay", "radio", "Does Daniel recognize the voice?"],
    ["deck", "deck", "Keep the crossing off camera."],
    ["quay", "start", "Can we see the lighthouse from the harbour?"],
  ]
  const requests: { action: string; payload: Record<string, unknown> }[] = []
  for (const [sceneId, targetId, body] of notes) {
    await api(page, "reviewCreate", {
      id: "salt",
      body,
      author: "Kit",
      requestId: crypto.randomUUID(),
      priority: sceneId === "deck" ? "high" : "normal",
      anchor: {
        revision: 1,
        sceneId,
        targetId,
        position: sceneId === "deck" ? 1 : 0,
        kind: sceneId === targetId ? "scene" : "block",
      },
    })
  }
  await api(page, "reviewReply", {
    id: "salt",
    threadId: 2,
    author: "Kit",
    requestId: crypto.randomUUID(),
    body: "Wait until the fog clears.",
  })
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) requests.push(r.postDataJSON())
  })
  await button(page, "Salt Line").click()
  await expect(page.locator(".pg-tools")).toContainText("A borrowed signal")
  await page.getByRole("tab", { name: "Comments" }).click()
  const rows = page.locator(".pg-threads").getByRole("option")
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText("On deck")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/threads.png", animations: "disabled" })
  await button(page, "Status · Open").click()
  await page.getByRole("menuitem", { name: "High priority" }).click()
  await expect(rows).toHaveCount(1)
  await page.setViewportSize({ width: 390, height: 844 })
  await button(page, "Scenes").click()
  const field = page.getByRole("searchbox", { name: "Search comments or authors" })
  await field.fill("FOG")
  await expect(rows.first()).toContainText("Wait until the fog clears.")
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow-threads.png",
      animations: "disabled",
    })
  // A peer can move the scene after the overview was rendered.
  await api(page, "placeScriptScene", {
    id: "salt", revision: 1, anchorId: "quay", before: true, change: { move: "deck" },
  })
  await rows.first().press("Enter")
  const panel = page.locator(".review-panel")
  await expect(panel.locator(".note-message")).toHaveCount(2)
  await expect(panel).toContainText("Keep the crossing off camera.")
  await expect(panel).toContainText("On deck")
  await button(page, "Read script").click()
  await expect(field).toHaveValue("FOG")
  await expect(rows).toHaveCount(1)
  await button(page, "Scenes").click()
  await expect(page.locator(".pg-tools")).toContainText("On deck")
  expect(requests.filter((r) => ["get", "openProject"].includes(r.action))).toEqual([])
  const reviews = requests.filter((r) => r.action === "reviewList")
  expect(reviews.some((r) => r.payload.sceneId === "deck")).toBe(true)
  expect(reviews.every((r) => r.payload.overview || r.payload.sceneId)).toBe(true)
})

test.describe("workspace-wide reviewer", () => {
  test.use({ managed: false })
  test("quote a few words in a paged paragraph with the keyboard shortcut", async ({ page, signIn }) => {
    await signIn(page, "reviewer")
    await expect(page.locator(".read-chapter")).toContainText("Is anyone still out there?")
    await expect(button(page, "Edit scene")).toHaveCount(0)
    await button(page, "Comments").click()
    await page.locator(".reviewer-page").focus()
    await page.locator('[data-review-text="radio"]').evaluate((el) => {
      const range = document.createRange()
      range.setStart(el.firstChild!, 3)
      range.setEnd(el.firstChild!, 9)
      window.getSelection()!.removeAllRanges()
      window.getSelection()!.addRange(range)
    })
    await page.keyboard.press("Control+Alt+m")
    const draft = page.getByRole("dialog", { name: "Add comment" })
    await expect(draft).toBeVisible()
    await draft.getByLabel("Comment", { exact: true }).fill("Who is he expecting?")
    await button(draft, "Add comment").click()
    await expect(page.locator(".note-message")).toContainText("Who is he expecting?")
    await expect(page.locator('[data-review-text="radio"] mark')).toHaveText("anyone")
    await expect(button(page, "Resolve")).toHaveCount(0)
  })
})

async function grant(page: Page, actor: "reviewer" | "editor", enabled = true) {
  const { version } = await api(page, "projectAccess", { id: "salt" })
  await api(page, "updateProjectAccess", {
    id: "salt",
    owner: users.admin.username,
    version,
    members: enabled ? [{ username: users[actor].username, access: actor }] : [],
  })
}

test("a paged review keeps the unsent comment when the quote changes and access is later revoked", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  await grant(page, "reviewer")
  const reader = await browser.newPage()
  try {
    await signIn(reader, "reviewer")
    await button(reader, "Salt Line").click()
    await button(reader, "Comments").click()
    await button(reader, "Comment on line 2").click()
    const draft = reader.getByRole("dialog", { name: "Add comment" })
    const text = draft.getByLabel("Comment", { exact: true })
    const mine = "Was this meant as a question?"
    await text.fill(mine)
    await api(page, "saveParagraph", {
      ...location,
      revision: 1,
      lineId: "radio",
      text: "Stay on this channel.",
    })
    const submit = button(draft, "Add comment")
    if (await submit.isEnabled()) await submit.click()
    await button(draft, "Refresh script").click()
    await expect(text).toHaveValue(mine)
    await expect(draft).toContainText("Stay on this channel.")
    await expect(submit).toBeDisabled()
    await button(draft, "Reattach").click()
    await expect(submit).toBeEnabled()
    await grant(page, "reviewer", false)
    await reader.bringToFront()
    // An already visible tab gets no visibilitychange. Trigger the foreground
    // check explicitly so the five-second polling interval cannot race the assertion.
    await reader.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
    const keep = button(reader, "Download unsent comments")
    await expect(keep).toBeVisible()
    const download = reader.waitForEvent("download")
    await keep.click()
    expect(await readFile(await (await download).path(), "utf8")).toBe("Comment\n" + mine)
    await expect(button(reader, "Salt Line")).toHaveCount(0)
    await expect(reader.locator(".reviewer-page")).toHaveCount(0)
    expect((await api(page, "reviewList", { id: "salt" })).threads).toHaveLength(0)
  } finally {
    await reader.close()
  }
})

for (const mode of ["scene", "paragraph", "choice", "new speaker", "assignment"]) {
  test(
    "revocation preserves unsent text from the " + mode + " editor",
    async ({ page, browser, signIn }) => {
      await signIn(page, "admin")
      await grant(page, "editor")
      const writerPage = await browser.newPage()
      try {
        await signIn(writerPage, "editor")
        await button(writerPage, "Salt Line").click()
        const mine = "The captain will hear you."
        if (mode === "choice") {
          await button(writerPage, "Edit choice · Take the ferry").click()
          await writerPage.getByLabel("Choice text").fill(mine)
        } else if (mode === "scene" || mode === "new speaker" || mode === "assignment") {
          await button(writerPage, "Edit scene").click()
          const line = writer(writerPage).getByLabel("Dialogue 2", { exact: true })
          await line.fill(mine)
          if (mode === "assignment") {
            await button(writer(writerPage), "Assign scene").click()
            await writerPage.getByRole("textbox", { name: "Writing brief" }).fill("Leave them waiting.")
          }
          if (mode === "new speaker") {
            await line.press("F2")
            const search = writerPage.getByLabel("Find a speaker by name, alias or ID")
            await search.fill("The other captain")
            await search.press("Enter")
            await writerPage.locator(".sk-catalog").getByLabel("Story role").fill("Relief skipper")
          }
        } else {
          await button(writerPage.locator(".read-chapter"), "Edit paragraph · 2").click()
          await writerPage
            .getByRole("dialog", { name: "Edit paragraph", exact: true })
            .getByRole("textbox")
            .fill(mine)
        }
        await grant(page, "editor", false)
        await writerPage.bringToFront()
        // Wake the library membership check without waiting for its 30 s poll.
        await writerPage.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
        const keep = button(writerPage, "Download draft")
        await expect(keep).toBeVisible()
        const download = writerPage.waitForEvent("download")
        await keep.click()
        const local = await readFile(await (await download).path(), "utf8")
        const saved = JSON.parse(local)
        const patch = mode === "new speaker" || mode === "assignment" ? saved.scene : saved
        if (mode === "assignment") {
          expect(saved.assignment).toEqual({
            id: "salt",
            revision: 1,
            edit: { scenes: [{ id: "quay", version: 0 }], brief: "Leave them waiting." },
          })
          expect((await api(page, "sceneBrief", { id: "salt", revision: 1, sceneId: "quay" })).assignment).toBeNull()
        }
        if (mode === "new speaker") {
          expect(saved.character).toMatchObject({
            id: "salt",
            revision: 1,
            fields: { name: "The other captain", profile: { role: "Relief skipper" } },
          })
        }
        expect(patch).toMatchObject({ ...location, revision: 1 })
        if (mode === "choice") {
          expect(patch.change).toEqual({ kind: "update", id: "board", fields: { label: mine } })
        } else {
          expect(patch.changes).toEqual([{ id: "radio", text: mine, ...(mode === "paragraph" ? {} : { line: 2 }) }])
        }
        expect(local).not.toMatch(/Daniel|Is anyone|static|harbour|recorded|translations|camera|Take the ferry|deck/)
        await expect(button(writerPage, "Salt Line")).toHaveCount(0)
        await expect(writerPage.locator(".read-chapter")).toHaveCount(0)
        const { scene } = await read(page, 1)
        expect(scene.blocks[1].text).toBe("Is anyone still out there?")
        expect(scene.choices[0]).toMatchObject({ id: "board", label: "Take the ferry", target: "deck" })
      } finally {
        await writerPage.close()
      }
    },
  )
}

const rejected = {
  status: 503,
  headers: { "Retry-After": "1", "Plotema-Admission": "rejected" },
  json: { code: "storage", message: "Workspace busy. Retry shortly" },
}

test("retry only a refused admission and keep typing separate from the pending scene save", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const bodies: string[] = []
  await page.route("**/api/call", async (route) => {
    const request = route.request()
    if (request.postDataJSON().action !== "saveScriptScene") return route.continue()
    bodies.push(request.postData()!)
    if (bodies.length === 1) return route.fulfill(rejected)
    return route.continue()
  })
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("First transmission.")
  await button(dialog, "Save").click()
  await expect.poll(() => bodies.length).toBeGreaterThan(0)
  await line.fill("Second transmission.")
  await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toBe(bodies[0])
  await expect(line).toHaveValue("Second transmission.")
  expect((await read(page, 2)).scene.blocks[1].text).toBe("First transmission.")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  expect((await read(page, 3)).scene.blocks[1].text).toBe("Second transmission.")
  expect(bodies).toHaveLength(3)
})

test("stop after one queue retry and never repeat a paragraph save on an ambiguous 503", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await button(page.locator(".read-chapter"), "Edit paragraph · 2").click()
  const dialog = page.getByRole("dialog", { name: "Edit paragraph", exact: true })
  const line = dialog.getByRole("textbox")
  const bodies: string[] = []
  await page.route("**/api/call", async (route) => {
    const request = route.request()
    if (request.postDataJSON().action !== "saveParagraph") return route.continue()
    bodies.push(request.postData()!)
    if (bodies.length <= 2) return route.fulfill(rejected)
    // The proxy reports an error after the upstream write succeeded.
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.fulfill({ ...rejected, headers: { "Retry-After": "1" } })
  })
  await line.fill("A change in the wind.")
  const submit = button(dialog, "Save changes")
  await submit.click()
  await expect(dialog.getByRole("alert")).toBeVisible()
  expect(bodies).toHaveLength(2)
  expect(bodies[1]).toBe(bodies[0])
  expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
  await line.fill("Hold your fire.")
  await submit.click()
  await expect.poll(() => bodies.length).toBeGreaterThanOrEqual(3)
  await expect(submit).toBeEnabled()
  await expect(dialog.getByRole("alert")).toBeVisible()
  expect(bodies).toHaveLength(3)
  await expect(line).toHaveValue("Hold your fire.")
  expect((await read(page, 2)).scene.blocks[1].text).toBe("Hold your fire.")
})

test("fit long translated tabs and keep the search icon out of the input at narrow widths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await page.evaluate(() =>
    localStorage.setItem("preferences", JSON.stringify({ language: "fr", theme: "light" })),
  )
  await page.setViewportSize({ width: 960, height: 640 })
  await page.reload()
  await button(page, "Salt Line").click()
  const tab = page.getByRole("tab", { name: "Commentaires" })
  await tab.click()
  await page.evaluate(() => document.fonts.ready)
  for (const width of [960, 320]) {
    if (width === 320) {
      await page.setViewportSize({ width, height: 680 })
      await page.locator(".pg-toggle").click()
    }
    await expect(tab).toBeVisible()
    const box = await page.locator(".pg-body aside").evaluate((el) => {
      const icon = el.querySelector(".search-field__group svg")!.getBoundingClientRect()
      const input = el.querySelector(".search-field__group input")!.getBoundingClientRect()
      const tabs = [...el.querySelectorAll('[role="tab"],[role="tablist"]')]
      return {
        width: icon.width,
        gap: input.left - icon.right,
        clipped: tabs.filter((t) => t.scrollWidth > t.clientWidth + 1).length,
      }
    })
    expect(box.width).toBeGreaterThanOrEqual(12)
    expect(box.gap).toBeGreaterThanOrEqual(-1)
    expect(box.clipped).toBe(0)
  }
})

async function arrange(page: Page, name: string) {
  await button(page, "Script order").click()
  await page.getByRole("menuitem", { name, exact: true }).click()
  return page.getByRole("dialog", { name, exact: true })
}

test("insert and move a scene while preserving its number, text and existing paths", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await expect(page.locator(".read-chapter")).toContainText("Daniel")
  const add = await arrange(page, "Insert scene")
  await add.getByLabel("Scene title", { exact: true }).fill("Low tide")
  await add.getByLabel("Scene heading", { exact: true }).fill("EXT. BAY - DAWN")
  const number = add.getByLabel("Scene number", { exact: true })
  await number.fill("1 A")
  await expect(add.getByRole("alert")).toContainText("Use 1–16 characters")
  await expect(button(add, "Insert")).toBeDisabled()
  await number.fill("1A")
  await expect(add.getByRole("alert")).toHaveCount(0)
  await expect(add.locator(".pg-sequence li")).toHaveText(["1A borrowed signal", "2Low tide1A"])
  await page.evaluate(() => document.fonts.ready)
  for (const width of [320, 960, 1440]) {
    await page.setViewportSize({ width, height: width === 320 ? 680 : 960 })
    const layout = await add.evaluate((dialog) => {
      const tabs = [...dialog.querySelectorAll('[role="tab"]')]
      return {
        overflow: dialog.scrollWidth - dialog.clientWidth,
        clipped: tabs.filter((tab) => {
          const range = document.createRange()
          range.selectNodeContents(tab.firstChild!)
          const text = range.getBoundingClientRect()
          const box = tab.getBoundingClientRect()
          return text.height > box.height || text.left < box.left || text.right > box.right
        }).length,
      }
    })
    expect(layout.overflow).toBeLessThanOrEqual(1)
    expect(layout.clipped).toBe(0)
  }
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/insert.png",
      animations: "disabled",
    })
  await button(add, "Insert").click()
  const editor = writer(page)
  await editor.getByLabel("Action 1", { exact: true }).fill("The tide is out.")
  await button(editor, "Save").click()
  await expect(editor.getByText("Revision 3", { exact: true })).toBeVisible()
  await button(editor, "Read script").click()
  await expect(page.locator(".read-chapter")).toContainText("The tide is out.")
  const duplicate = await arrange(page, "Insert scene")
  await duplicate.getByLabel("Scene title", { exact: true }).fill("Spring tide")
  await duplicate.getByLabel("Scene number", { exact: true }).fill("1a")
  await button(duplicate, "Insert").click()
  await expect(duplicate.getByRole("alert")).toContainText("Scene numbers must be unique")
  await expect(button(duplicate, "Insert")).toBeDisabled()
  await button(duplicate, "Cancel").click()
  const move = await arrange(page, "Move scene")
  await move.getByRole("searchbox").fill("harbour")
  const option = move.getByRole("option", { name: /A borrowed signal/ })
  await expect(option).toBeVisible()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/move.png",
      animations: "disabled",
    })
  await option.click()
  await expect(move.locator(".pg-sequence li")).toHaveText(["1Low tide1A", "2A borrowed signal"])
  await move.getByRole("tab", { name: "After" }).click()
  await expect(button(move, "Move")).toBeDisabled()
  await move.getByRole("tab", { name: "Before" }).click()
  await button(move, "Move").click()
  await expect(page.locator(".pg-head")).toContainText("Revision 4")
  await expect(page.locator(".read-chapter")).toContainText("The tide is out.")
  const current = await api(page, "scriptPage", { id: "salt" })
  expect(current.rows.map((r: { title: string }) => r.title)).toEqual([
    "Low tide",
    "A borrowed signal",
    "On deck",
  ])
  expect(current.rows[0].number).toBe("1A")
  await page.getByRole("option", { name: "A borrowed signal" }).click()
  await button(page, "Take the ferry").click()
  await expect(page.locator(".read-chapter")).toContainText("On deck")
})

test("a stale insertion keeps the typed title and requires a fresh preview", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await expect(page.locator(".read-chapter")).toContainText("Daniel")
  const add = await arrange(page, "Insert scene")
  const title = add.getByLabel("Scene title", { exact: true })
  await title.fill("The fog lifts")
  await api(page, "placeScriptScene", {
    id: "salt",
    revision: 1,
    anchorId: "deck",
    before: false,
    change: { move: "quay" },
  })
  await button(add, "Insert").click()
  await expect(button(add, "Load latest")).toBeVisible()
  await expect(button(add, "Insert")).toBeDisabled()
  await button(add, "Load latest").click()
  await expect(title).toHaveValue("The fog lifts")
  await expect(add.locator(".pg-sequence li")).toHaveText(["2A borrowed signal", "3The fog lifts"])
  await button(add, "Insert").click()
  await expect(writer(page).getByText("Revision 3", { exact: true })).toBeVisible()
})

test("a draft follows its scene through a move and compares a second move with concurrent wording", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const line = dialog.getByLabel("Dialogue 2", { exact: true })
  await line.fill("A signal?")
  const move = (revision: number, before: boolean) =>
    api(page, "placeScriptScene", {
      id: "salt",
      revision,
      anchorId: "deck",
      before,
      change: { move: "quay" },
    })
  await move(1, false)
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
  await expect(dialog.locator(".sw-number")).toHaveText("2")
  await line.fill("A second signal?")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 4", { exact: true })).toBeVisible()
  await line.fill("A third signal?")
  await move(4, true)
  await api(page, "saveParagraph", {
    ...location,
    revision: 5,
    lineId: "radio",
    text: "A ship?",
  })
  await button(dialog, "Save").click()
  const comparison = page.getByRole("dialog", {
    name: "Merge changes",
    exact: true,
  })
  await expect(comparison).toContainText("A ship?")
  await button(comparison, "Keep mine").click()
  await button(comparison, "Keep editing").click()
  await expect(dialog.locator(".sw-number")).toHaveText("1")
  await button(dialog, "Save").click()
  await expect(dialog.getByText("Revision 7", { exact: true })).toBeVisible()
  expect((await read(page, 7)).scene.blocks[1].text).toBe("A third signal?")
})

test("follow incoming links and edit the original choice from the paged story map", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  const original = await read(page, 1)
  await button(page, "Story map").click()
  const map = page.getByRole("dialog", { name: "Story map", exact: true })
  const scope = map.locator(".script-map-scope")
  await expect(scope).toContainText("01 A borrowed signal")
  await button(map, "02 On deck").press("Enter")
  await expect(scope).toContainText("02 On deck")
  await expect(map.locator(".graph-node.current")).toHaveAttribute("data-scene", "deck")
  await button(map, "Back").click()
  await expect(scope).toContainText("01 A borrowed signal")
  await button(map, "02 On deck").click()
  await expect(scope).toContainText("02 On deck")
  await map.locator(".graph-choice").filter({ hasText: "Take the ferry" }).click()
  const edit = page.getByRole("dialog", { name: "Edit choice", exact: true })
  await expect(button(edit, "Destination scene")).toContainText("2 · On deck")
  await edit.getByLabel("Choice text").fill("Board at dawn")
  await button(edit, "Save").click()
  await expect(map.locator(".graph-choice")).toContainText("Board at dawn")
  await expect(button(map, "02 On deck")).toBeFocused()
  await button(map, "Close").click()
  await expect(button(page, "Edit choice · Board at dawn")).toBeVisible()
  original.scene.choices[0].label = "Board at dawn"
  expect((await read(page, 2)).scene).toEqual(original.scene)
})

test("connect map scenes in a paged script and reopen the destination for writing", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await button(page, "Story map").click()
  const map = page.locator(".script-map")
  await button(map, "Link scenes · On deck").click()
  await button(map, "01 A borrowed signal").click()
  const editor = page.locator(".pc-dialog")
  await expect(button(editor, "Destination scene")).toContainText("1 · A borrowed signal")
  await editor.getByLabel("Choice text").fill("Return to port")
  await button(editor, "Save").click()
  await expect(map.locator(".graph-choice")).toHaveCount(2)
  await expect(button(map, "01 A borrowed signal")).toBeFocused()
  const updated = await api(page, "scriptScene", { id: "salt", sceneId: "deck", position: 1, revision: 2 })
  expect(updated.scene.choices).toEqual([
    expect.objectContaining({ label: "Return to port", target: "quay" }),
  ])
  await map.locator(".graph-choice").filter({ hasText: "Return to port" }).click()
  await editor.getByLabel("Choice text").fill("Return before dawn")
  await button(editor, "Save").click()
  await expect(map.locator(".graph-choice").filter({ hasText: "Return before dawn" })).toHaveCount(1)
  await button(map, "Edit · A borrowed signal").click()
  await expect(writer(page).getByLabel("Action 1", { exact: true })).toHaveValue(/Across the empty harbour/)
})

test("read and revise a dialogue line from a map card without losing the map trail", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  const original = (await read(page, 1)).scene
  await expect(page.locator(".read-chapter")).toContainText(original.blocks[1].text)
  const actions: string[] = []
  page.on("request", (r) => {
    if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
  })
  await button(page, "Story map").click()
  const map = page.getByRole("dialog", { name: "Story map", exact: true })
  const panel = map.locator(".graph-node.current .graph-script")
  await button(map, "02 On deck").click()
  await expect(map.locator(".script-map-scope")).toContainText("02 On deck")
  await button(map, "01 A borrowed signal").click()
  await expect(map.locator(".script-map-scope")).toContainText("01 A borrowed signal")
  expect(actions).not.toContain("scriptScene")
  await button(map, "Script · A borrowed signal").press("Enter")
  await expect(panel).toBeInViewport({ ratio: 0.96 })
  await expect(panel).toContainText("Daniel")
  await expect(panel).toContainText(original.blocks[1].text)
  expect(actions.filter((action) => action === "scriptScene")).toHaveLength(1)
  const mapReads = actions.filter((action) => action === "scriptMap").length
  await button(panel, "Open · Dialogue 2").click()
  const editor = writer(page)
  const line = editor.getByLabel("Dialogue 2", { exact: true })
  await expect(line).toBeFocused()
  await expect(editor.locator(".sw-routes")).toContainText("Take the ferry")
  expect(actions.filter((action) => action === "scriptMap")).toHaveLength(mapReads)
  await line.fill("Three lights. Who else is listening?")
  await line.press("Control+s")
  await expect(editor.getByText("Revision 2", { exact: true })).toBeVisible()
  await button(editor, "Back · Story map").click()
  await expect(panel).toContainText("Three lights. Who else is listening?")
  await expect(panel.locator("[data-current-line]")).toContainText("Three lights.")
  await expect(panel).toBeInViewport({ ratio: 0.96 })
  await button(panel, "Open · Dialogue 2").click()
  await expect(line).toBeFocused()
  await line.press("Control+z")
  await expect(line).toHaveValue(original.blocks[1].text)
  await line.press("Control+y")
  await expect(line).toHaveValue("Three lights. Who else is listening?")
  await button(editor, "Back · Story map").click()
  await button(map, "Back").click()
  await expect(map.locator(".script-map-scope")).toContainText("02 On deck")
  await button(map, "Script · On deck").click()
  await expect(panel.locator(".graph-script-lines > small")).toBeVisible()
  await button(map, "Close · On deck").click()
  await expect(panel).toHaveCount(0)
  await button(map, "Close").click()
  await expect(page.locator(".read-chapter")).toContainText("Three lights. Who else is listening?")
  expect(actions).not.toContain("get")
  const saved = (await read(page, 2)).scene
  expect(saved.choices).toEqual(original.choices)
  expect(saved.blocks[1]).toMatchObject({
    id: "radio",
    speaker: "dan",
    text: "Three lights. Who else is listening?",
    meta: { voice: "pickup", translations: { de: { status: "review" } } },
  })
})

async function writeOnMap(page: Page) {
  await button(page, "Salt Line").click()
  await button(page, "Story map").click()
  const map = page.locator(".script-map")
  await button(map, "Script · A borrowed signal").click()
  const panel = map.locator(".graph-node.current .graph-script")
  await button(panel, "Edit").click()
  const card = panel.locator(".sw-card")
  await expect(card).toBeVisible()
  await expect(writer(page)).toHaveCount(0)
  return card
}

test("inline map writing recasts a line and keeps unsaved changes and undo through expansion", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  const actions: string[] = []
  page.on("request", (req) => {
    if (req.url().endsWith("/api/call")) actions.push(req.postDataJSON().action)
  })
  const card = await writeOnMap(page)
  const line = card.getByLabel("Dialogue 2", { exact: true })
  await expect(button(card, "Choose speaker 2 · Daniel")).toBeEnabled()
  await line.press("F2")
  const lookup = page.getByLabel("Find a speaker by name, alias or ID")
  await lookup.fill("Reed")
  await lookup.press("Enter")
  await expect(button(card, "Choose speaker 2 · Mara")).toContainText("Mara")
  await line.fill("I can see the shore.")
  await expect(button(card, "Save")).toHaveAttribute("aria-keyshortcuts", await saveKey(page))
  await line.press("Control+s")
  await expect(card.getByText("Revision 2", { exact: true })).toBeVisible()
  const { scene } = await read(page, 2)
  expect(scene.blocks[1]).toMatchObject({
    id: "radio",
    speaker: "mara",
    text: "I can see the shore.",
    meta: { voice: "pickup", translations: { de: { status: "review" } } },
  })
  await button(card, "Add · Action").click()
  const added = card.getByLabel("Action 4", { exact: true })
  await expect(added).toBeFocused()
  await added.fill("A floodlight sweeps the deck.")
  await added.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(2, 12, "backward"))
  await button(card, "Open · Action 4").click()
  const full = writer(page)
  const draft = full.getByLabel("Action 4", { exact: true })
  await expect(draft).toBeFocused()
  await expect(draft).toHaveValue("A floodlight sweeps the deck.")
  expect(
    await draft.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
  ).toEqual([2, 12, "backward"])
  await draft.press("Control+z")
  await expect(draft).toHaveValue("")
  await draft.press("Control+y")
  await expect(draft).toHaveValue("A floodlight sweeps the deck.")
  expect(actions.filter((action) => action === "saveScriptScene")).toHaveLength(1)
  await draft.press("Control+s")
  await expect(full.getByText("Revision 3", { exact: true })).toBeVisible()
  await button(full, "Back · Story map").click()
  await expect(page.locator(".graph-block[data-current-line]")).toContainText("A floodlight sweeps the deck.")
  expect((await read(page, 3)).scene.choices).toEqual(scene.choices)
  expect(actions).not.toContain("get")
})

test("inline map writing keeps a draft through resize and guards Escape and discard", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const card = await writeOnMap(page)
  const line = card.getByLabel("Dialogue 2", { exact: true })
  await line.fill("We need a second boat.")
  await page.setViewportSize({ width: 360, height: 640 })
  await expect(line).toHaveValue("We need a second boat.")
  await expect(button(card, "Save")).toBeInViewport({ ratio: 0.96 })
  await line.press("Escape")
  const prompt = page.getByRole("dialog", { name: "Unsaved changes", exact: true })
  await button(prompt, "Keep editing").click()
  await expect(line).toHaveValue("We need a second boat.")
  await button(card, "Read").press("Enter")
  await button(prompt, "Discard").click()
  await expect(card).toHaveCount(0)
  await expect(page.locator(".graph-script")).toContainText("Is anyone still out there?")
  await expect(button(page.locator(".graph-script"), "Edit")).toBeFocused()
  expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
})

test("inline map writing keeps the French save status and controls readable at 320 pixels", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await page.evaluate(() =>
    localStorage.setItem("preferences", JSON.stringify({ language: "fr", theme: "light" })),
  )
  await page.setViewportSize({ width: 320, height: 620 })
  await page.reload()
  await button(page, "Salt Line").click()
  await button(page, "Carte du récit").click()
  const map = page.locator(".script-map")
  await button(map, "Scénario · A borrowed signal").click()
  await button(map, "Édition").press("Enter")
  const card = map.locator(".sw-card")
  await card.locator("#scene-write-radio").fill("Two lights.")
  const status = card.getByText("Modifications non enregistrées", { exact: true })
  await expect(status).toBeVisible()
  await page.evaluate(() => document.fonts.ready)
  await expect(button(card, "Enregistrer")).toBeInViewport({ ratio: 0.99 })
  const sizes = await card.locator("button, textarea").evaluateAll((controls) =>
    controls.map((control) => {
      const { width, height } = control.getBoundingClientRect()
      return Math.min(width, height)
    }),
  )
  expect(Math.min(...sizes)).toBeGreaterThanOrEqual(24)
  expect(await status.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
})

test("inline map writing cancels a late open and rejects a stale card on retry", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await button(page, "Story map").click()
  const map = page.locator(".script-map")
  await button(map, "Script · A borrowed signal").click()
  const panel = map.locator(".graph-node.current .graph-script")
  await expect(panel).toContainText("Is anyone still out there?")
  const ready = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  const delivered = Promise.withResolvers<void>()
  let reads = 0
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "scriptScene" || ++reads > 1) return route.continue()
    const response = await route.fetch()
    ready.resolve()
    await release.promise
    await route.fulfill({ response })
    delivered.resolve()
  })
  try {
    await button(panel, "Edit").press("Enter")
    await ready.promise
    await button(panel, "Cancel").press("Escape")
    await expect(button(panel, "Edit")).toBeFocused()
    await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "Wait until dawn." })
  } finally {
    release.resolve()
  }
  await delivered.promise
  await button(panel, "Edit").click()
  await expect(map.getByRole("alert")).toContainText("The script changed")
  await expect(map.locator(".sw-card")).toHaveCount(0)
  await button(map, "Load latest").click()
  await expect(page.locator(".read-chapter")).toContainText("Wait until dawn.")
})

test("inline map writing starts an empty scene and returns to the saved paragraph with the keyboard", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await button(page, "Take the ferry").click()
  await button(page, "Story map").click()
  const map = page.locator(".script-map")
  await button(map, "Script · On deck").press("Enter")
  const panel = map.locator(".graph-node.current .graph-script")
  await button(panel, "Edit").press("Enter")
  const add = button(panel, "Add · Action")
  await expect(add).toBeFocused()
  await add.press("Enter")
  const line = panel.getByLabel("Action 1", { exact: true })
  await expect(line).toBeFocused()
  await page.keyboard.type("An empty deck.")
  await line.press("Control+s")
  await expect(panel.getByText("Revision 2", { exact: true })).toBeVisible()
  await line.press("Escape")
  await expect(button(panel, "Edit")).toBeFocused()
  await expect(panel.locator("[data-current-line]")).toContainText("An empty deck.")
  await button(map, "Close").click()
  await expect(page.locator(".read-chapter")).toContainText("An empty deck.")
  expect((await read(page, 2)).scene.choices[0].target).toBe("deck")
})

test("inline map writing recovers an interrupted save while preserving newer words", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const card = await writeOnMap(page)
  const line = card.getByLabel("Dialogue 2", { exact: true })
  let writes = 0, checks = 0
  let release!: () => void, committed!: () => void
  const waiting = new Promise<void>((resolve) => (release = resolve))
  const saved = new Promise<void>((resolve) => (committed = resolve))
  await page.route("**/api/call", async (route) => {
    const { action } = route.request().postDataJSON()
    if (action === "saveScriptScene" && ++writes === 1) {
      expect((await route.fetch()).ok()).toBe(true)
      committed()
      await waiting
      return route.abort()
    }
    if (action === "checkScriptSceneSave" && ++checks === 1) return route.abort()
    return route.continue()
  })
  await line.fill("Wait for the light.")
  await line.press("Control+s")
  await saved
  try {
    await expect(button(card, "Read")).toBeDisabled()
    await line.fill("Wait for two lights.")
    await line.press("Escape")
    await expect(line).toHaveValue("Wait for two lights.")
  } finally {
    release()
  }
  const full = writer(page)
  await expect(full.locator(".sw-state")).toHaveText("Unconfirmed")
  await expect(full.getByLabel("Dialogue 2", { exact: true })).toHaveValue("Wait for two lights.")
  await button(full, "Check save").click()
  await expect(full.getByText("Revision 2", { exact: true })).toBeVisible()
  await expect(full.locator(".sw-state")).toHaveText("Unsaved changes")
  expect((await read(page, 2)).scene.blocks[1].text).toBe("Wait for the light.")
  expect(writes).toBe(1)
  await button(full, "Save").click()
  await expect(full.getByText("Revision 3", { exact: true })).toBeVisible()
  await button(full, "Back · Story map").click()
  await expect(page.locator(".graph-block[data-current-line]")).toContainText("Wait for two lights.")
  expect((await read(page, 3)).scene.blocks[1].text).toBe("Wait for two lights.")
  expect(writes).toBe(2)
})

test("inline map writing can merge a concurrent change without losing the other paragraph", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const card = await writeOnMap(page)
  const line = card.getByLabel("Dialogue 2", { exact: true })
  await line.fill("We saw your light.")
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "We heard you." })
  await api(page, "saveParagraph", { ...location, revision: 2, lineId: "end", text: "A bell rings twice." })
  await button(card, "Save").click()
  const comparison = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(comparison).toContainText("We heard you.")
  await expect(comparison).toContainText("We saw your light.")
  await button(comparison, "Keep mine").click()
  await button(comparison, "Keep editing").click()
  await expect(card.getByLabel("Action 3", { exact: true })).toHaveValue("A bell rings twice.")
  await line.press("Control+s")
  await expect(card.getByText("Revision 4", { exact: true })).toBeVisible()
  const result = await read(page, 4)
  expect(result.scene.blocks[1].text).toBe("We saw your light.")
  expect(result.scene.blocks[2].text).toBe("A bell rings twice.")
})

test("revoking access during inline map writing offers the exact unsaved text on return", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  await setEditorAccess(page, true)
  const editor = await browser.newPage({ viewport: { width: 1280, height: 780 } })
  try {
    await signIn(editor, "editor")
    const card = await writeOnMap(editor)
    const draft = "Hold at the mouth of the river."
    await card.getByLabel("Dialogue 2", { exact: true }).fill(draft)
    await setEditorAccess(page, false)
    await button(card, "Save").click()
    await expect(editor.locator(".script-map")).toHaveCount(0)
    await expect(editor.locator(".script-browser")).toHaveCount(0)
    await expect(button(editor, "Download draft")).toBeVisible()
    expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
    await setEditorAccess(page, true)
    await button(editor, "Edit scene").click()
    const full = writer(editor)
    await expect(full.getByLabel("Dialogue 2", { exact: true })).toHaveValue(draft)
    await button(full, "Save").click()
    await expect(full.getByText("Revision 2", { exact: true })).toBeVisible()
    expect((await read(page, 2)).scene.blocks[1].text).toBe(draft)
  } finally {
    await editor.close()
  }
})

test("revoking access while writing from the map closes both surfaces and retains the unsaved scene", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  await setEditorAccess(page, true)
  const editor = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    await signIn(editor, "editor")
    await button(editor, "Salt Line").click()
    await button(editor, "Story map").click()
    const map = editor.locator(".script-map")
    await button(map, "Edit · A borrowed signal").click()
    const desk = writer(editor)
    const line = desk.getByLabel("Dialogue 2", { exact: true })
    await expect(desk.locator(".sw-routes")).toContainText("Take the ferry")
    await line.fill("Wait until the sky clears.")
    await setEditorAccess(page, false)
    await button(desk, "Save").click()
    await expect(desk).toHaveCount(0)
    await expect(map).toHaveCount(0)
    await expect(editor.locator(".script-browser")).toHaveCount(0)
    await expect(button(editor, "Download draft")).toBeVisible()
    await button(editor, "Edit scene").click()
    await expect(editor.getByRole("alert")).toContainText("You no longer have permission")
    expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
    await setEditorAccess(page, true)
    await button(editor, "Edit scene").click()
    await expect(line).toHaveValue("Wait until the sky clears.")
    await button(desk, "Save").click()
    await expect(desk.getByText("Revision 2", { exact: true })).toBeVisible()
    expect((await read(page, 2)).scene.blocks[1].text).toBe("Wait until the sky clears.")
  } finally {
    await editor.close()
  }
})

test("a stale card cannot open a newer scene as the displayed version", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await button(page, "Story map").click()
  const map = page.locator(".script-map")
  await button(map, "Script · A borrowed signal").click()
  await expect(map.locator(".graph-script")).toContainText("Is anyone still out there?")
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "The channel is busy." })
  await button(map, "Open · Dialogue 2").click()
  await expect(map.getByRole("alert")).toContainText("The script changed")
  await expect(writer(page)).toHaveCount(0)
  await button(map, "Load latest").click()
  await expect(page.locator(".read-chapter")).toContainText("The channel is busy.")
})

test("a stale map cannot open a choice from a different revision", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await button(page, "Salt Line").click()
  await button(page, "Story map").click()
  const map = page.locator(".script-map")
  const link = map.locator(".graph-choice").filter({ hasText: "Take the ferry" })
  await expect(link).toBeVisible()
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "Still there?" })
  await link.click()
  await expect(map.getByRole("alert")).toContainText("The script changed")
  await expect(page.locator(".pc-dialog")).toHaveCount(0)
  await button(map, "Load latest").click()
  await expect(page.locator(".read-chapter")).toContainText("Still there?")
  await button(page, "Story map").click()
  await expect(link).toBeVisible()
  await button(map, "Close").click()
  await expect(map).toHaveCount(0)
  expect((await read(page, 2)).scene.choices[0].label).toBe("Take the ferry")
})

test.describe("long scripts in a map card", () => {
  const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
  quay.blocks = Array.from({ length: 68 }, (_, i) => ({
    ...quay.blocks[0],
    id: "beat" + i,
    text: "Beat " + (i + 1) + " · " + "A pair of ships. ".repeat(1 + i % 9),
  }))
  quay.choices.push({ ...quay.choices[0], id: "loop", label: "Wait here", target: quay.id })
  test.use({ pagedScript: [header, quay, deck].map((row) => JSON.stringify(row)).join("\n") })

  test("inline map writing starts on the visible page and undoes an insertion across pages", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await button(map, "Script · A borrowed signal").click()
    const panel = map.locator(".graph-node.current .graph-script")
    await button(panel, "Lines · 33–64").press("Enter")
    await button(panel, "Edit").press("Enter")
    const card = panel.locator(".sw-card")
    const first = card.getByLabel("Action 33", { exact: true })
    await expect(first).toBeFocused()
    await expect(card.locator("textarea")).toHaveCount(32)
    await first.fill("The gangway rattles.")
    await button(card, "Add · Dialogue").click()
    const added = card.getByLabel("Dialogue 69", { exact: true })
    await expect(added).toBeFocused()
    await expect(added).toBeInViewport({ ratio: 0.9 })
    await added.press("Control+z")
    await expect(first).toBeFocused()
    await expect(first).toHaveValue("The gangway rattles.")
    await first.press("Control+y")
    await expect(added).toBeFocused()
    await added.fill("Clear to board.")
    await added.press("Control+s")
    await expect(card.getByText("Revision 2", { exact: true })).toBeVisible()
    await added.press("Escape")
    await expect(panel).toContainText("65–69 / 69")
    await expect(button(panel, "Edit")).toBeFocused()
    await expect(panel.locator("[data-current-line]")).toContainText("Clear to board.")
    const saved = (await read(page, 2)).scene
    expect(saved.blocks[32].text).toBe("The gangway rattles.")
    expect(saved.blocks.slice(33, 68)).toEqual(quay.blocks.slice(33))
    expect(saved.choices).toEqual(quay.choices)
  })

  test("return to the exact line on a later card page and edit a loop without opening a second copy", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await button(map, "Script · A borrowed signal").click()
    const card = map.locator(".graph-node.current .graph-script")
    await expect(card.locator(".graph-block")).toHaveCount(32)
    await button(card, "Lines · 33–64").press("Enter")
    await button(card, "Lines · 65–68").press("Enter")
    await expect(card.locator(".graph-block")).toHaveCount(4)
    await button(card, "Open · Action 68").click()
    const editor = writer(page)
    const line = editor.getByLabel("Action 68", { exact: true })
    await expect(line).toBeFocused()
    await line.fill("Daylight on the horizon.")
    const loop = editor.locator(".sw-route-open").filter({ hasText: "Wait here" })
    await loop.press("Enter")
    const wording = editor.locator("#scene-choice-loop")
    await expect(wording).toBeFocused()
    await expect(editor.locator(".reference-pane")).toHaveCount(0)
    await wording.fill("Hold position")
    await expect(editor.locator(".sw-routes")).toContainText("Hold position")
    await line.press("Control+s")
    await expect(editor.getByText("Revision 2", { exact: true })).toBeVisible()
    await button(editor, "Back · Story map").click()
    await expect(card).toContainText("65–68 / 68")
    const current = card.locator("[data-current-line]")
    await expect(current).toContainText("Daylight on the horizon.")
    await expect(current).toBeInViewport({ ratio: 0.9 })
    const saved = (await read(page, 2)).scene
    expect(saved.blocks.slice(0, 67)).toEqual(quay.blocks.slice(0, 67))
    expect(saved.choices[1]).toEqual({ ...quay.choices[1], label: "Hold position" })
  })
})

test.describe("paged map with many choices", () => {
  const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
  const long = "Wait for the harbour lights. ".repeat(9)
  const scenes = Array.from({ length: 96 }, (_, i) => ({
    ...deck,
    id: "deck" + i,
    title: "Berth " + (i + 1),
    productionNumber: i === 95 ? "96B" : undefined,
  }))
  header.sceneCount = scenes.length + 1
  quay.choices = Array.from({ length: 21 }, (_, i) => ({
    id: "sail" + i,
    target: scenes[i].id,
    label: i === 20 ? long : "Route " + (i + 1),
    condition: "",
    effect: "",
  }))
  scenes[95].choices = [{ id: "return", target: "deck20", label: "Back to port", condition: "", effect: "" }]
  test.use({ pagedScript: [header, quay, ...scenes].map((row) => JSON.stringify(row)).join("\n") })

  test("jump between connection pages on a narrow map and follow the exact route by keyboard", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await page.setViewportSize({ width: 320, height: 760 })
    const scope = map.locator(".script-map-scope")
    const connections = page.getByRole("dialog", { name: "Connections", exact: true })
    await button(scope, "Connections · 1–16 / 21").press("Enter")
    const field = connections.getByRole("textbox", { name: "Page" })
    await field.fill("3")
    await expect(button(connections, "Go to page")).toBeDisabled()
    await field.fill("2")
    await field.press("Enter")
    await expect(connections).toHaveCount(0)
    await expect(scope).toContainText("17–21 / 21")
    await expect(button(map, "01 A borrowed signal")).toBeFocused()
    expect(await scope.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await button(scope, "Connections · 17–21 / 21").press("Enter")
    await connections.locator(".graph-option").filter({ hasText: "22 Berth 21" }).press("Enter")
    await expect(scope).toContainText("22 Berth 21")
    await expect(button(map, "22 Berth 21")).toBeFocused()
    await button(map, "Back").press("Enter")
    await expect(scope).toContainText("17–21 / 21")
    await button(map, "Close").click()
    expect((await read(page, 1)).scene.choices).toEqual(quay.choices)
  })

  test("page direct routes, search distant scenes and edit an unabridged prompt", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await expect(button(page, "Story map")).toBeEnabled()
    const actions: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/api/call")) actions.push(r.postDataJSON().action)
    })
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    const scope = map.locator(".script-map-scope")
    await expect(scope).toContainText("1–16 / 21")
    const center = map.locator(".graph-node.current")
    await expect(center.locator(".graph-more")).toContainText("5")
    await button(map, "Next page").click()
    await expect(scope).toContainText("17–21 / 21")
    await expect(center.locator(".graph-choice")).toHaveCount(5)
    await expect(center.locator(".graph-more")).toContainText("16")
    await expect(center.locator(".graph-end")).toHaveCount(0)
    await button(map, "Find scene on map").click()
    const find = page.getByRole("dialog", { name: "Find scene on map" })
    await find.getByRole("searchbox", { name: "Find a scene, heading or number" }).fill("96B")
    await find.getByRole("option").filter({ hasText: "Berth 96" }).click()
    await expect(scope).toContainText("#96B Berth 96")
    await expect(button(map, "22 Berth 21")).toBeVisible()
    await button(map, "Back").click()
    await expect(scope).toContainText("17–21 / 21")
    expect(actions).toContain("scriptMap")
    expect(actions).not.toContain("scriptScene")
    expect(actions).not.toContain("get")
    await center.locator(".graph-choice").last().click()
    const edit = page.locator(".pc-dialog")
    await expect(edit.getByLabel("Choice text")).toHaveValue(long)
    await edit.getByLabel("Choice text").fill(long + "Go.")
    await button(edit, "Save").click()
    await expect(edit).toHaveCount(0)
    await expect(scope).toContainText("17–21 / 21")
    await expect(center.locator(".graph-choice")).toHaveCount(5)
    await button(map, "Close").click()
    const result = await read(page, 2)
    expect(result.scene.choices[20]).toEqual({ ...quay.choices[20], label: long + "Go." })
    expect(result.scene.choices.slice(0, 20)).toEqual(quay.choices.slice(0, 20))
  })
})

test.describe("last page of a scene map", () => {
  const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
  quay.choices = Array.from({ length: 17 }, (_, index) => ({
    ...quay.choices[0],
    id: "route" + index,
    label: "Route " + (index + 1),
  }))
  test.use({ pagedScript: [header, quay, deck].map((row) => JSON.stringify(row)).join("\n") })

  test("Back skips a connection page removed in both visited scenes", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    const scope = map.locator(".script-map-scope")
    const list = page.getByRole("dialog", { name: "Connections", exact: true })
    await button(map, "Next page").click()
    await button(map, "Connections · 17–17 / 17").click()
    await list.locator(".graph-option").click()
    await expect(scope).toContainText("02 On deck")
    await expect(scope).toContainText("17–17 / 17")
    await expect(map.locator(".graph-trace")).toContainText("Route 17")
    await button(map, "Previous page").click()
    await button(map, "Next page").click()
    await button(map, "Connections · 17–17 / 17").click()
    await button(list, "Edit choice · Route 17").click()
    await button(page.locator(".pc-dialog"), "Delete").click()
    await button(page.getByRole("dialog", { name: "Delete", exact: true }), "Delete").click()
    await expect(scope).toContainText("1–16 / 16")
    await expect(scope).toContainText("02 On deck")
    await button(map, "Back").press("Enter")
    await expect(scope).toContainText("01 A borrowed signal")
    await expect(button(map, "01 A borrowed signal")).toBeFocused()
    await expect(button(map, "Back")).toBeDisabled()
  })

  test("deleting the last route on a page returns to the preceding connections", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await button(map, "Next page").click()
    await button(map, "Connections · 17–17 / 17").click()
    const list = page.getByRole("dialog", { name: "Connections", exact: true })
    await button(list, "Edit choice · Route 17").click()
    await button(page.locator(".pc-dialog"), "Delete").click()
    await button(page.getByRole("dialog", { name: "Delete", exact: true }), "Delete").click()
    await expect(map.locator(".script-map-scope")).toContainText("1–16 / 16")
    await expect(button(map, "Next page")).toHaveCount(0)
    await expect(button(map, "Back")).toBeDisabled()
    await expect(map.locator(".graph-node.current .graph-choice")).toHaveCount(16)
    await expect(map.locator(".graph-node.current .graph-name")).toBeFocused()
    await button(map, "Close").click()
    expect((await read(page, 2)).scene.choices).toEqual(quay.choices.slice(0, 16))
  })
})

test.describe("paged choice variables", () => {
  const dialog = (page: Page, name = "Edit choice") => page.getByRole("dialog", { name, exact: true })
  const form = (page: Page) => dialog(page, "New variable")
  const create = async (page: Page, name: string) => {
    await form(page).getByLabel("Name", { exact: true }).fill(name)
    await button(form(page), "Create").click()
    await expect(form(page)).toHaveCount(0)
  }
  async function rules(page: Page) {
    await button(page, "Salt Line").click()
    await button(page, "Edit choice · Take the ferry").click()
    await dialog(page).getByRole("tab", { name: "Rules" }).click()
    return dialog(page)
  }

  test("save declarations and rules together, edit a pending variable and skip unused ones", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const requests: string[] = []
    page.on("request", (r) => {
      if (r.url().endsWith("/api/call")) requests.push(r.postDataJSON().action)
    })
    const edit = await rules(page)
    await button(edit, "Add condition").click()
    await form(page).getByLabel("Initial value").fill("3")
    await create(page, "Signal")
    await edit.getByRole("textbox", { name: "Value · Conditions 1" }).fill("7")
    await button(edit, "Edit variable · Signal").click()
    const update = dialog(page, "Edit variable")
    await update.getByLabel("Maximum").fill("5")
    await expect(button(update, "Save")).toBeDisabled()
    await update.getByLabel("Maximum").fill("10")
    await update.getByLabel("Name", { exact: true }).fill("Signal strength")
    await button(update, "Save").click()
    await expect(edit.locator(".rule-test")).toContainText("Signal strength")
    await button(edit, "Add effect").click()
    await button(edit, "Add effect").click()
    await create(page, "Extra")
    await button(edit, "Delete · Effects 2").click()
    await expect(edit.locator(".pc-variables")).toContainText("Unused")
    await expect(button(edit, "Save")).toBeEnabled()
    expect(requests).not.toContain("saveScriptChoice")
    await button(edit, "Save").click()
    await expect(edit).toHaveCount(0)
    const { variables } = await api(page, "scriptChoiceContext", {
      ...location,
      choiceId: "board",
      revision: 2,
    })
    expect(variables).toEqual([
      {
        id: expect.any(String),
        name: "Signal strength",
        description: "",
        kind: "number",
        min: 0,
        max: 10,
        initial: 3,
      },
    ])
    const record = await read(page, 2)
    expect(record.scene.choices[0].logic).toEqual({
      mode: "all",
      tests: [{ variable: variables[0].id, op: "eq", value: 7 }],
      effects: [{ variable: variables[0].id, op: "set", value: 3 }],
    })
    expect(requests.filter((action) => action === "saveScriptChoice")).toHaveLength(1)
    expect(requests).not.toContain("get")
    await page.reload()
    const reopened = await rules(page)
    await expect(reopened.locator(".rule-test")).toContainText("Signal strength")
    await expect(reopened.locator(".rule-effect")).toContainText("Signal strength")
    await expect(reopened.locator(".pc-variables")).toHaveCount(0)
    // Use a full-editor copy to exercise the same rules in the Rust player.
    const copy = await api(page, "copyScript", {
      id: "salt",
      revision: 2,
      title: "Radio check",
      paged: false,
    })
    const project = await api(page, "get", { id: copy.id })
    const key = variables[0].id
    expect((await api(page, "play", { project, path: [] })).available).not.toContain("board")
    const played = await api(page, "play", { project, path: ["board"], initialValues: { [key]: 7 } })
    expect(played.sceneId).toBe("deck")
    expect(played.values[key]).toBe(3)
    expect(played.lastChanges).toEqual([{ variable: key, before: 7, after: 3 }])
  })

  test("cancel a nested draft or the whole choice without leaving any variables behind", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const edit = await rules(page)
    await button(edit, "Add effect").click()
    await form(page).getByLabel("Name", { exact: true }).fill("Private score")
    expect(
      await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
    ).toBe(false)
    await page.keyboard.press("Escape")
    await button(dialog(page, "Unsaved changes"), "Cancel").click()
    await expect(form(page).getByLabel("Name", { exact: true })).toHaveValue("Private score")
    await button(form(page), "Cancel").click()
    await button(dialog(page, "Unsaved changes"), "Discard").click()
    await expect(form(page)).toHaveCount(0)
    await expect(edit).toBeVisible()
    await button(edit, "Add effect").click()
    await create(page, "Private score")
    await button(edit, "Cancel").click()
    await button(dialog(page, "Unsaved changes"), "Discard").click()
    await expect(edit).toHaveCount(0)
    const info = await api(page, "scriptChoiceContext", { ...location, choiceId: "board", revision: 1 })
    expect(info.variables).toEqual([])
    expect((await read(page, 1)).scene.choices[0].logic).toBeUndefined()
  })

  test("find the last variable by name, then create one more and enforce the project limit", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const project = script.split("\n").map((row) => JSON.parse(row))
    // Use a separate paged project so that the ordinary empty-variable case remains covered.
    const [header, ...scenes] = project
    await api(page, "createPagedScript", {
      project: {
        ...header.project,
        id: "states",
        title: "Watch variables",
        scenes,
        variables: Array.from({ length: 999 }, (_, i) => ({
          id: "v" + (i + 1),
          name: "Station " + (i + 1),
          description: "",
          kind: "switch",
          initial: 0,
        })),
      },
    })
    await button(page, "Refresh projects").click()
    await button(page, "Watch variables").click()
    await button(page, "Edit choice · Take the ferry").click()
    const edit = dialog(page)
    await edit.getByRole("tab", { name: "Rules" }).click()
    await button(edit, "Add condition").click()
    const lookup = edit.getByRole("combobox", { name: "Variable · Conditions 1" })
    await lookup.fill("station 999")
    await expect(lookup).toHaveValue("station 999")
    await expect(page.getByRole("option", { name: "Station 999", exact: true })).toBeVisible()
    await lookup.press("ArrowDown")
    await lookup.press("Enter")
    await expect(lookup).toHaveValue("Station 999")
    await button(edit, "Add effect").click()
    const effect = edit.getByRole("combobox", { name: "Variable · Effects 1" })
    await effect.fill("not in the list")
    await page.getByRole("option", { name: "+ New variable", exact: true }).click()
    await form(page).getByLabel("Name", { exact: true }).fill(" STATION 999 ")
    await expect(button(form(page), "Create")).toBeDisabled()
    await create(page, "Keeper on duty")
    await expect(effect).toHaveValue("Keeper on duty")
    await effect.fill("Missing")
    await expect(page.getByRole("option", { name: "+ New variable", exact: true })).toHaveCount(0)
    await effect.press("Escape")
    await expect(effect).toHaveAttribute("aria-expanded", "false")
    await expect(effect).toHaveValue("Keeper on duty")
    await expect(edit).toBeVisible()
    await button(edit, "Save").click()
    await expect(edit).toHaveCount(0)
    const info = await api(page, "scriptChoiceContext", {
      ...location,
      id: "states",
      revision: 2,
      choiceId: "board",
    })
    expect(info.variables).toHaveLength(1000)
    const { scene } = await api(page, "scriptScene", { ...location, id: "states", revision: 2 })
    expect(scene.choices[0].logic.tests[0].variable).toBe("v999")
    expect(scene.choices[0].logic.effects[0].variable).toBe(info.variables[999].id)
  })

  for (const action of ["rename the draft", "reuse the saved variable"]) {
    test("resolve a simultaneous name collision and " + action, async ({ page, signIn }) => {
      await signIn(page, "admin")
      const edit = await rules(page)
      await button(edit, "Add effect").click()
      await create(page, "Daylight")
      const first = await api(page, "saveScriptChoice", {
        id: "salt",
        revision: 1,
        position: 1,
        sceneId: "deck",
        newVariables: [
          { id: "time", name: "Daylight", description: "Peer flag", kind: "switch", initial: 1 },
        ],
        change: {
          kind: "add",
          index: 0,
          fields: {
            label: "Disembark",
            target: "quay",
            condition: "",
            effect: "",
            logic: { mode: "all", tests: [{ variable: "time", op: "eq", value: 1 }], effects: [] },
          },
        },
      })
      expect(first.revision).toBe(2)
      await edit.getByRole("tab", { name: "Choice", exact: true }).click()
      await button(edit, "Save").click()
      await expect(edit.getByRole("alert")).toContainText("Another author used this name")
      await expect(button(edit, "Save")).toBeDisabled()
      const rename = action === "rename the draft"
      if (rename) {
        await button(edit, "Edit variable · Daylight").click()
        const change = dialog(page, "Edit variable")
        await expect(button(change, "Save")).toBeDisabled()
        await change.getByLabel("Name", { exact: true }).fill("Minutes remaining")
        await button(change, "Save").click()
        await expect(edit.locator(".rule-effect")).toContainText("Minutes remaining")
      } else {
        await edit.getByRole("button", { name: /Variable · Effects 1$/ }).click()
        await expect(page.getByRole("option", { name: "Daylight · Draft", exact: true })).toBeVisible()
        await page.getByRole("option", { name: "Daylight", exact: true }).click()
        await expect(edit.getByRole("alert")).toHaveCount(0)
        await expect(edit.locator(".pc-variable")).toContainText("Unused")
      }
      await button(edit, "Save").click()
      await expect(edit).toHaveCount(0)
      const info = await api(page, "scriptChoiceContext", { ...location, revision: 3, choiceId: "board" })
      expect(info.variables).toEqual([
        { id: "time", name: "Daylight", description: "Peer flag", kind: "switch", initial: 1 },
        ...(rename ? [expect.objectContaining({ name: "Minutes remaining", kind: "number" })] : []),
      ])
      const effect = (await read(page, 3)).scene.choices[0].logic.effects[0]
      expect(effect).toEqual({
        variable: info.variables[rename ? 1 : 0].id,
        op: "set",
        value: rename ? 0 : 1,
      })
      const peer = await api(page, "scriptScene", { id: "salt", revision: 3, position: 1, sceneId: "deck" })
      expect(peer.scene).toEqual(first.scene)
    })
  }

  test("recover only local declarations and unfinished fields when an editor loses access", async ({
    page,
    browser,
    signIn,
  }) => {
    await signIn(page, "admin")
    await grant(page, "editor")
    const author = await browser.newPage()
    try {
      await signIn(author, "editor")
      const edit = await rules(author)
      await button(edit, "Add effect").click()
      await create(author, "Signal strength")
      await button(edit, "Add effect").click()
      await form(author).getByLabel("Name", { exact: true }).fill("Unfinished variable")
      await grant(page, "editor", false)
      await author.bringToFront()
      await author.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      const download = author.waitForEvent("download")
      await button(author, "Download draft").click()
      const raw = await readFile(await (await download).path(), "utf8")
      const patch = JSON.parse(raw)
      expect(patch.newVariables).toEqual([expect.objectContaining({ name: "Signal strength" })])
      expect(patch.change.fields.logic.effects[0].variable).toBe(patch.newVariables[0].id)
      expect(patch.variableDraft.name).toBe("Unfinished variable")
      expect(raw).not.toContain("Take the ferry")
      expect(raw).not.toContain("Across the empty harbour")
      expect((await read(page, 1)).scene.choices[0].logic).toBeUndefined()
    } finally {
      await author.close()
    }
  })
})

test.describe("paged choices", () => {
  const rows = script.split("\n").map((line) => JSON.parse(line))
  rows[0].project.variables = [{ id: "lamp", name: "Light", description: "", kind: "switch", initial: 0 }]
  rows[1].choices[0].translations = { de: { text: "Die Fähre nehmen", status: "final" } }
  test.use({ pagedScript: rows.map((row) => JSON.stringify(row)).join("\n") })
  const dialog = (page: Page, name = "Edit choice") => page.getByRole("dialog", { name, exact: true })
  async function destination(page: Page, scene: string) {
    await button(page, "Destination scene").click()
    const picker = dialog(page, "Destination scene")
    await picker.getByRole("searchbox").fill(scene)
    await picker.getByRole("option").filter({ hasText: scene }).click()
    await expect(picker).toHaveCount(0)
  }
  async function shot(page: Page, file: string) {
    if (!process.env.PLOTEMA_PAGE_SHOTS) return
    await page.mouse.move(1, 1)
    await page.evaluate(() => document.fonts.ready)
    await page.screenshot({
      path: process.env.PLOTEMA_PAGE_SHOTS + "/" + file + ".png",
      animations: "disabled",
    })
  }
  test("connect scenes, set rules and protect a previous choice across a loop", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Take the ferry").click()
    await expect(page.locator(".read-chapter")).toContainText("On deck")
    await button(page, "Add choice").click()
    const add = dialog(page, "Add choice")
    await add.getByLabel("Choice text").fill("Signal the quay")
    await expect(button(add, "Save")).toBeDisabled()
    await destination(page, "borrowed")
    await add.getByText("Use once per playthrough").click()
    await add.getByRole("tab", { name: "Rules" }).click()
    await add.getByLabel("Requires", { exact: true }).fill("bad flag")
    await expect(button(add, "Save")).toBeDisabled()
    await add.getByLabel("Requires", { exact: true }).fill("radio")
    await add.getByLabel("Sets", { exact: true }).fill("!fog")
    await button(add, "Add condition").click()
    await button(add, "Add effect").click()
    await shot(page, "choice-rules")
    await add.getByRole("tab", { name: "Previous choices" }).click()
    await button(add, "Add previous choice").click()
    const prior = dialog(page, "Add previous choice")
    await prior.getByRole("option").filter({ hasText: "A borrowed signal" }).click()
    await prior.getByRole("option").filter({ hasText: "Take the ferry" }).click()
    await expect(add.locator(".pc-test")).toContainText("Take the ferry")
    await shot(page, "choice-previous")
    await button(add, "Save").click()
    await button(page, "Signal the quay").click()
    const scene = (await api(page, "scriptScene", { ...location, position: 1, sceneId: "deck", revision: 2 }))
      .scene
    expect(scene.choices[0]).toMatchObject({
      target: "quay",
      label: "Signal the quay",
      once: true,
      condition: "radio",
      effect: "!fog",
      prior: { mode: "all", tests: [{ choice: "board", taken: true }] },
      logic: { tests: [{ variable: "lamp" }], effects: [{ variable: "lamp" }] },
    })
    await button(page, "Edit choice · Take the ferry").click()
    const edit = dialog(page)
    await expect(edit.locator(".pc-impact")).toContainText("Signal the quay")
    await expect(button(edit, "Delete")).toBeDisabled()
    await shot(page, "choice-guard")
    await button(edit, "Cancel").click()
    await button(page, "Take the ferry").click()
    await button(page, "Edit choice · Signal the quay").click()
    await button(edit, "Delete").click()
    await button(dialog(page, "Delete"), "Delete").click()
    await expect(dialog(page, "Delete")).toHaveCount(0)
    await expect(edit).toHaveCount(0)
    expect(
      (await api(page, "scriptScene", { ...location, position: 1, sceneId: "deck", revision: 3 })).scene
        .choices,
    ).toEqual([])
  })

  test("retarget and sort a translated choice in a narrow light workspace", async ({ page, signIn }) => {
    await page.addInitScript(() => localStorage.setItem("preferences", JSON.stringify({ theme: "light" })))
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Add choice").click()
    const add = dialog(page, "Add choice")
    await page.setViewportSize({ width: 390, height: 720 })
    await add.getByLabel("Choice text").fill("Stay here")
    await destination(page, "borrowed")
    await button(add, "Move up").click()
    await expect(add.locator(".pc-order")).toContainText("1 / 2")
    const tabs = add.locator(".tabs__list-container__scroller")
    expect(await tabs.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await shot(page, "choice-narrow")
    await button(add, "Save").click()
    await expect(page.locator(".pg-follow")).toHaveText(["Stay here", "Take the ferry"])
    await button(page, "Edit choice · Take the ferry").click()
    const edit = dialog(page)
    await expect(button(edit, "Destination scene")).toContainText("On deck")
    await destination(page, "borrowed")
    await expect(edit.getByRole("status")).toContainText("approved translations")
    await button(edit, "Move up").click()
    await edit.getByLabel("Choice text").fill("Find the captain")
    for (const name of ["Choice", "Previous choices", "Rules"]) {
      await edit.getByRole("tab", { name, exact: true }).click()
      const overflow = await edit.evaluate((el) =>
        [el, ...el.querySelectorAll(".modal__body,.pc-body,.modal__header,.modal__footer")].map(
          (n) => n.scrollWidth - n.clientWidth,
        ),
      )
      expect(Math.max(...overflow)).toBeLessThanOrEqual(1)
    }
    await button(edit, "Save").click()
    await expect(page.locator(".pg-follow")).toHaveText(["Find the captain", "Stay here"])
    expect((await read(page, 3)).scene.choices[0]).toMatchObject({
      id: "board",
      target: "quay",
      translations: { de: { text: "Die Fähre nehmen", status: "review" } },
    })
  })

  test("keep translated branch tabs and actions readable at 320 pixels", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await page.evaluate(() =>
      localStorage.setItem("preferences", JSON.stringify({ language: "de", theme: "light" })),
    )
    await page.reload()
    await button(page, "Salt Line").click()
    await button(page, "Option bearbeiten · Take the ferry").click()
    const edit = dialog(page, "Option bearbeiten")
    await page.setViewportSize({ width: 320, height: 700 })
    await edit.getByRole("tab", { name: "Frühere Entscheidungen" }).click()
    await expect(button(edit, "Frühere Entscheidung hinzufügen")).toBeEnabled()
    await page.evaluate(() => document.fonts.ready)
    const layout = await edit.evaluate((el) => {
      const fields = el.querySelectorAll(".pc-body, .pc-previous, .modal__body, .tabs__list-container__scroller")
      const lines = Array.from(el.querySelectorAll("[role=tab]")).map((tab) => {
        const range = document.createRange()
        range.selectNodeContents(tab.firstChild!)
        return range.getClientRects().length
      })
      return { overflow: Math.max(...Array.from(fields, (node) => node.scrollWidth - node.clientWidth)), lines }
    })
    expect(layout.overflow).toBeLessThanOrEqual(1)
    expect(layout.lines.slice(0, 2)).toEqual([1, 1])
    expect(layout.lines[2]).toBeLessThanOrEqual(2)
    await shot(page, "choice-german")
  })

  test("keep typing while dependencies load and stop checking when the choice closes", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    let deferred = true
    let polls = 0
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action !== "scriptChoiceContext") return route.continue()
      expect(payload).toMatchObject({ ...location, revision: 1, choiceId: "board" })
      polls++
      if (deferred && payload.background) return route.fulfill({ json: { pending: true } })
      return route.continue()
    })
    const edit = dialog(page)
    await button(page, "Edit choice · Take the ferry").click()
    await expect.poll(() => polls).toBeGreaterThan(1)
    await expect(button(edit, "Delete")).toBeDisabled()
    await button(edit, "Cancel").click()
    await expect(edit).toHaveCount(0)
    const stopped = polls
    await page.waitForTimeout(420)
    expect(polls).toBe(stopped)
    await button(page, "Edit choice · Take the ferry").click()
    const text = edit.getByLabel("Choice text")
    const words = "Follow the signal.\n" + "The shoreline is almost hidden in the rain. ".repeat(7).trim()
    await text.fill(words)
    await expect(button(edit, "Save")).toBeDisabled()
    deferred = false
    await expect(button(edit, "Save")).toBeEnabled()
    await expect(text).toHaveValue(words)
    await text.press("Control+Enter")
    await expect(edit).toHaveCount(0)
    expect((await read(page, 2)).scene.choices[0].label).toBe(words)
  })

  test("keep a conflicting branch draft for export and leave the peer edit intact", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Edit choice · Take the ferry").click()
    const edit = dialog(page)
    await edit.getByLabel("Choice text").fill("Follow the signal")
    expect(await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true })))).toBe(false)
    await page.keyboard.press("Escape")
    await button(dialog(page, "Unsaved changes"), "Cancel").click()
    await expect(edit.getByLabel("Choice text")).toHaveValue("Follow the signal")
    await expect(button(edit, "Save")).toBeEnabled()
    await api(page, "saveParagraph", {
      ...location,
      revision: 1,
      lineId: "start",
      text: "The ferry has left.",
    })
    await edit.getByLabel("Choice text").press("Control+s")
    await expect(edit.getByRole("alert")).toContainText("Export your draft")
    await expect(button(edit, "Save")).toBeDisabled()
    const download = page.waitForEvent("download")
    await button(edit, "Export").click()
    const copy = JSON.parse(await readFile(await (await download).path(), "utf8"))
    expect(copy.change).toMatchObject({ kind: "update", id: "board", fields: { label: "Follow the signal" } })
    await button(edit, "Load latest").click()
    await button(dialog(page, "Unsaved changes"), "Discard").click()
    await expect(page.locator(".read-chapter")).toContainText("The ferry has left.")
    await expect(button(page, "Take the ferry")).toBeVisible()
    expect((await read(page, 2)).scene.choices[0].translations.de.status).toBe("final")
  })
})

test.describe("paged storylines", () => {
  const desk = (page: Page) => page.getByRole("dialog", { name: "Storylines", exact: true })
  const form = (page: Page, name: string) => page.getByRole("dialog", { name, exact: true })
  const tab = (page: Page, name: string) => desk(page).getByRole("tab", { name, exact: true })
  async function enter(page: Page) {
    await button(page, "Salt Line").click()
    await button(page, "Storylines").click()
    return desk(page)
  }
  async function create(page: Page) {
    await button(desk(page), "New storyline").click()
    const editor = form(page, "New storyline")
    await editor.getByLabel("Title", { exact: true }).fill("The missing captain")
    await editor.getByLabel("Synopsis").fill("A warning from the lost ferry.")
    await button(editor, "Create").click()
    await expect(desk(page).locator(".psl-title")).toContainText("The missing captain")
  }
  test("plan beats from a spreadsheet and follow an anchored decision without changing playback", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const panel = await enter(page)
    await create(page)
    await button(panel, "Paste outline").click()
    const paste = form(page, "Paste outline")
    await paste.getByLabel("Beats").fill("Watch\nAn extra\tcell\there")
    await expect(button(paste, "Add")).toBeDisabled()
    await expect(paste.getByRole("alert")).toContainText("2")
    await paste.getByLabel("Beats").fill("Watch\tWait for the call.\nBoard\tClimb aboard.")
    await button(paste, "Add").click()
    await expect(panel.locator(".psl-beat")).toHaveCount(2)
    await button(panel, "Edit beat · Board").click()
    const editor = form(page, "Edit beat")
    await button(editor, "Current scene").click()
    const moment = editor.getByRole("combobox", { name: "When this beat happens" })
    await moment.fill("Take the ferry")
    await page.getByRole("option", { name: /Take the ferry/ }).click()
    const position = editor.getByRole("textbox", { name: "Position" })
    await position.fill("1")
    await position.press("Tab")
    await button(editor, "Save").click()
    await expect(panel.locator(".psl-beat").first()).toContainText("Board")
    await tab(page, "Unplaced").click()
    await expect(panel.locator(".psl-beat")).toHaveCount(1)
    await expect(panel.locator(".psl-beat")).toContainText("Watch")
    await tab(page, "Linked scenes").click()
    await expect(panel.getByRole("option", { name: /A borrowed signal/ })).toBeVisible()
    await tab(page, "Current scene").click()
    await panel.getByRole("button", { name: /A borrowed signal/ }).click()
    await expect(page.locator('[data-selected-choice="true"]')).toContainText("Take the ferry")
    const current = await read(page, 4)
    expect(current.scene.choices).toHaveLength(1)
    expect(current.scene.choices[0].target).toBe("deck")
    expect(current.scene.blocks[1].meta.translations.de.status).toBe("final")
    const sheet = await api(page, "scriptStorylines", { id: "salt", revision: 4, sceneId: "quay" })
    expect(sheet.beats[0].beat).toMatchObject({
      title: "Board",
      sceneId: "quay",
      anchor: { kind: "choice", id: "board" },
    })
    await button(page, "Characters").click()
    await page.getByRole("tab", { name: "Character arcs" }).click()
    const arcs = await api(page, "scriptCharacterArcs", { id: "salt", revision: 4, characterId: "dan" })
    expect(arcs.storylines[0].title).toBe("The missing captain")
  })
  test("link a distant beat, remove it and delete only the empty storyline", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const panel = await enter(page)
    await create(page)
    await button(panel, "Add beat").click()
    const editor = form(page, "Add beat")
    await editor.getByLabel("Title", { exact: true }).fill("Confrontation")
    await button(editor, "Link scene").click()
    const finder = form(page, "Link scene")
    await finder.getByLabel("Find a scene, heading or number").fill("deck")
    await finder.getByRole("option", { name: /On deck/ }).click()
    await button(editor, "Create").click()
    await panel.getByRole("button", { name: /On deck/ }).click()
    await expect(page.locator(".read-chapter")).toContainText("On deck")
    await button(page, "Storylines").click()
    await page.setViewportSize({ width: 320, height: 660 })
    await button(panel, "Edit storyline").click()
    await expect(button(form(page, "Edit storyline"), "Delete")).toHaveCount(0)
    await button(form(page, "Edit storyline"), "Cancel").click()
    await button(panel, "Edit beat · Confrontation").click()
    await button(form(page, "Edit beat"), "Delete").click()
    await button(form(page, "Confrontation"), "Delete").click()
    await expect(panel.locator(".psl-beat")).toHaveCount(0)
    await button(panel, "Edit storyline").click()
    await button(form(page, "Edit storyline"), "Delete").click()
    await button(form(page, "The missing captain"), "Delete").click()
    await expect(panel.getByText(/Create a storyline to plan/)).toBeVisible()
    const after = await api(page, "scriptStorylines", { id: "salt", revision: 5, sceneId: "deck" })
    expect(after.catalog).toEqual([])
  })
  test("retain a local beat after losing access inside the scene picker", async ({
    page,
    browser,
    signIn,
  }) => {
    await signIn(page, "admin")
    await enter(page)
    await create(page)
    await grant(page, "editor")
    const editor = await browser.newPage()
    try {
      await signIn(editor, "editor")
      const panel = await enter(editor)
      await button(panel, "Add beat").click()
      const draft = form(editor, "Add beat")
      await draft.getByLabel("Title", { exact: true }).fill("The locked trunk")
      await button(draft, "Link scene").click()
      await expect(form(editor, "Link scene").getByRole("option").first()).toBeVisible()
      await grant(page, "editor", false)
      await editor.bringToFront()
      await editor.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      const download = editor.waitForEvent("download")
      await button(editor, "Download draft").click()
      const data = JSON.parse(await readFile(await (await download).path(), "utf8"))
      expect(data).toEqual({
        id: "salt",
        revision: 2,
        kind: "beat",
        storylineId: expect.any(String),
        fields: { title: "The locked trunk" },
      })
      await expect(panel).toHaveCount(0)
      const original = await api(page, "scriptStorylines", { id: "salt", revision: 2, sceneId: "quay" })
      expect(original.beats).toEqual([])
    } finally {
      await editor.close()
    }
  })

  test("protect a revised storyline and recover only the local synopsis", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const panel = await enter(page)
    await create(page)
    await button(panel, "Edit storyline").click()
    const editor = form(page, "Edit storyline")
    await editor.getByLabel("Synopsis").fill("Find the manifest.")
    expect(
      await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
    ).toBe(false)
    await page.keyboard.press("Escape")
    await button(form(page, "Unsaved changes"), "Cancel").click()
    await api(page, "saveParagraph", { ...location, revision: 2, lineId: "start", text: "The ferry leaves." })
    await button(editor, "Save").click()
    await expect(editor.getByRole("alert")).toBeVisible()
    await expect(button(editor, "Save")).toBeDisabled()
    const download = page.waitForEvent("download")
    await button(editor, "Export").click()
    const data = JSON.parse(await readFile(await (await download).path(), "utf8"))
    expect(data.fields).toEqual({ summary: "Find the manifest." })
    await button(editor, "Cancel").click()
    await button(form(page, "Unsaved changes"), "Discard").click()
    await expect(page.locator(".read-chapter")).toContainText("The ferry leaves.")
    const original = await api(page, "scriptStorylines", { id: "salt", revision: 3, sceneId: "quay" })
    expect(original.summary).toBe("A warning from the lost ferry.")
  })
})

test.describe("paged cast", () => {
  const catalog = (page: Page) => page.locator(".sk-catalog")
  const tab = (page: Page, name: string) => catalog(page).getByRole("tab", { name, exact: true })
  async function profile(page: Page) {
    await button(page, "Salt Line").click()
    await button(page, "Characters").click()
    const panel = catalog(page)
    await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("Daniel")
    return panel
  }
  test.describe("shared scenes", () => {
    const [header, quay, deck] = script.split("\n").map((line) => JSON.parse(line))
    quay.blocks[1].meta.listener = "mara"
    deck.castIds = ["dan", "mara"]
    test.use({ pagedScript: [header, quay, deck].map((item) => JSON.stringify(item)).join("\n") })

    test("find a listener and visit a silent appearance before defining a relationship", async ({
      page,
      signIn,
    }) => {
      await signIn(page, "admin")
      const panel = await profile(page)
      await tab(page, "Relationships").click()
      const shared = panel.getByRole("listbox", { name: "Shared scenes" })
      await expect(shared.getByRole("option")).toHaveCount(2)
      await expect(shared.getByRole("option").first()).toContainText("A borrowed signal")
      await shared.getByRole("option", { name: /On deck/ }).click()
      await expect(page.locator(".read-chapter")).toContainText("On deck")
      const data = await api(page, "scriptRelationships", { id: "salt", revision: 1, characterId: "mara" })
      expect(data.peers).toEqual([{ id: "dan", shared: 2, links: 0 }])
      expect(data.relationships).toEqual([])
    })
  })

  test("place relationship changes from either profile and preserve unsaved cast notes", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const panel = await profile(page)
    const dialog = (name: string) => page.getByRole("dialog", { name, exact: true })
    await panel.getByLabel("Story role").fill("Harbour master")
    await tab(page, "Relationships").click()
    await button(panel, "New relationship").click()
    const link = dialog("New relationship")
    await button(link, "Reverse direction").click()
    await link.getByLabel("Relationship", { exact: true }).fill("Protects")
    await link.getByLabel("Description").fill("A promise to his father.")
    await link.getByRole("radio", { name: "Warm" }).click()
    await button(link, "Save").click()
    await expect(panel.getByText("Revision 2", { exact: true })).toBeVisible()
    await expect(panel.locator(".sr-person").first()).toHaveText(/Mara/)
    await button(panel, "Add turning point").click()
    const turn = dialog("Add turning point")
    await turn.getByLabel("Turning point", { exact: true }).fill("Suspects a lie")
    await turn.getByRole("radio", { name: "Tense" }).click()
    await button(turn, "Save").click()
    await expect(panel.locator(".sr-state")).toContainText("Suspects a lie")
    await button(panel, "Add turning point").click()
    await button(turn, "Unplaced").click()
    const picker = dialog("Turning point placement")
    await expect(picker.getByRole("option", { name: /A borrowed signal/ })).toBeDisabled()
    await picker.getByLabel("Find a scene, heading or number").fill("deck")
    await picker.getByRole("option", { name: /On deck/ }).click()
    await turn.getByLabel("Turning point", { exact: true }).fill("Reconciles")
    await button(turn, "Save").click()
    await expect(panel.getByText("Revision 4", { exact: true })).toBeVisible()
    await expect(panel.locator(".sr-state")).toContainText("Suspects a lie")
    const data = await api(page, "scriptRelationships", {
      id: "salt",
      revision: 4,
      characterId: "mara",
      peerId: "dan",
    })
    expect(data.relationships).toMatchObject([
      {
        from: "mara",
        to: "dan",
        tone: "warm",
        turns: [
          { sceneId: "quay", label: "Suspects a lie", tone: "tense" },
          { sceneId: "deck", label: "Reconciles" },
        ],
      },
    ])
    await tab(page, "Profile").click()
    await expect(panel.getByLabel("Story role")).toHaveValue("Harbour master")
    await button(panel, "Save").click()
    await expect(panel.getByText("Revision 5", { exact: true })).toBeVisible()
    await tab(page, "Relationships").click()
    await panel.getByRole("button", { name: /On deck/ }).click()
    await expect(page.locator(".read-chapter")).toContainText("On deck")
    await button(page, "Characters").click()
    await tab(page, "Relationships").click()
    await expect(panel.locator(".sr-state")).toContainText("Reconciles")
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 690 })
      await expect
        .poll(() => panel.locator(".sk-details").evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBe(0)
    }
    await button(panel, "Edit turning point · Reconciles").click()
    const edit = dialog("Edit turning point")
    await button(edit, "Clear · Scene").click()
    await button(edit, "Save").click()
    await expect(panel.locator(".sr-timeline")).toContainText("Unplaced")
    await expect(panel.locator(".sr-state")).toContainText("Suspects a lie")
    await button(panel, "Edit turning point · Reconciles").click()
    await button(edit, "Delete turning point").click()
    await button(dialog("Delete turning point"), "Delete").click()
    await expect(panel.locator(".sr-timeline")).not.toContainText("Reconciles")
    await button(panel, "Edit relationship").click()
    await button(dialog("Edit relationship"), "Delete relationship").click()
    await button(dialog("Delete relationship"), "Delete").click()
    await expect(panel.getByText("Revision 8", { exact: true })).toBeVisible()
    expect(
      (await api(page, "scriptRelationships", { id: "salt", revision: 8, characterId: "dan" })).relationships,
    ).toEqual([])
    expect((await read(page, 8)).scene.blocks[1].meta.translations.de.status).toBe("final")
  })

  test("keep a relationship draft through a failed save and a competing revision", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const panel = await profile(page)
    await tab(page, "Relationships").click()
    await button(panel, "New relationship").click()
    const edit = page.getByRole("dialog", { name: "New relationship", exact: true })
    await edit.getByLabel("Relationship", { exact: true }).fill("Protects")
    const description = edit.getByLabel("Description")
    await description.fill("An unsigned agreement.")
    expect(
      await page.evaluate(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))),
    ).toBe(false)
    await page.keyboard.press("Escape")
    await button(page.getByRole("dialog", { name: "Unsaved changes" }), "Cancel").click()
    let release!: () => void
    const pending = new Promise<void>((done) => {
      release = done
    })
    let held = false
    await page.route("**/api/call", async (route) => {
      if (held || route.request().postDataJSON()?.action !== "saveScriptRelationship") return route.continue()
      held = true
      await pending
      await route.abort("failed")
    })
    try {
      await button(edit, "Save").click()
      await expect.poll(() => held).toBe(true)
      await page.keyboard.press("Escape")
      await expect(edit).toBeVisible()
      await expect(button(edit, "Saving…")).toBeDisabled()
    } finally {
      release()
    }
    await expect(edit.getByRole("alert")).toBeVisible()
    await expect(description).toHaveValue("An unsigned agreement.")
    await api(page, "saveParagraph", {
      ...location,
      revision: 1,
      lineId: "start",
      text: "The ship leaves the port.",
    })
    await button(edit, "Save").click()
    await expect(button(edit, "Save")).toBeDisabled()
    const download = page.waitForEvent("download")
    await button(edit, "Export").click()
    const raw = await readFile(await (await download).path(), "utf8")
    expect(JSON.parse(raw).fields).toEqual({ label: "Protects", description: "An unsigned agreement." })
    expect(raw).not.toContain("Captain, Reed")
    expect(
      (await api(page, "scriptRelationships", { id: "salt", revision: 2, characterId: "dan" })).relationships,
    ).toEqual([])
    expect((await read(page, 2)).scene.blocks[0].text).toBe("The ship leaves the port.")
  })

  test("recover a local relationship edit after access is withdrawn while choosing a scene", async ({
    page,
    browser,
    signIn,
  }) => {
    await signIn(page, "admin")
    const pair = { id: "salt", characterId: "dan", peerId: "mara" }
    const { relationshipId } = await api(page, "saveScriptRelationship", {
      ...pair,
      revision: 1,
      change: { kind: "relationship", reverse: false, label: "Shipmates", description: "A secret pact." },
    })
    const { turnId } = await api(page, "saveScriptRelationship", {
      ...pair,
      revision: 2,
      change: { kind: "turn", relationshipId, sceneId: "quay", label: "Trust", description: "Old notes" },
    })
    await grant(page, "editor")
    const author = await browser.newPage()
    try {
      await signIn(author, "editor")
      const panel = await profile(author)
      await panel.getByLabel("Story role").fill("Officer")
      await tab(author, "Relationships").click()
      await button(panel, "Edit turning point · Trust").click()
      const turn = author.getByRole("dialog", { name: "Edit turning point", exact: true })
      await turn.getByLabel("Description").fill("He returns the keys.")
      await turn.getByRole("button", { name: /A borrowed signal/ }).click()
      await expect(author.getByRole("dialog", { name: "Turning point placement" })).toBeVisible()
      await grant(page, "editor", false)
      await author.bringToFront()
      await author.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      const download = author.waitForEvent("download")
      await button(author, "Download draft").click()
      const draft = JSON.parse(await readFile(await (await download).path(), "utf8"))
      expect(draft).toEqual({
        character: { id: "salt", revision: 3, characterId: "dan", fields: { profile: { role: "Officer" } } },
        relationship: {
          id: "salt",
          revision: 3,
          edit: { kind: "turn", relationshipId, id: turnId },
          fields: { description: "He returns the keys." },
        },
      })
      await expect(panel).toHaveCount(0)
      const stored = await api(page, "scriptRelationships", { ...pair, revision: 3 })
      expect(stored.relationships[0].turns[0].description).toBe("Old notes")
    } finally {
      await author.close()
    }
  })

  test("write a character arc across scenes without losing the profile draft", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const panel = await profile(page)
    const dialog = (name: string) => page.getByRole("dialog", { name, exact: true })
    await panel.getByLabel("Story role").fill("Watch officer")
    await tab(page, "Character arcs").click()
    await button(panel, "New character arc").click()
    const arc = dialog("New character arc")
    await arc.getByLabel("Arc name").fill("Trust in the crew")
    await arc.getByLabel("Low end").fill("Suspicion")
    await arc.getByLabel("High end").fill("Loyalty")
    await arc.getByRole("slider").press("Home")
    await button(arc, "Create").click()

    const turn = dialog("Add turning point")
    await button(panel, "Add turning point").click()
    await turn.getByLabel("Title", { exact: true }).fill("Answers the radio")
    await turn.getByRole("slider").press("End")
    await turn.getByRole("checkbox").press("Space")
    await button(turn, "Create").click()
    const timeline = panel.getByRole("group", { name: "Arc timeline" })
    await expect(timeline.getByRole("button")).toHaveAccessibleName(/Answers the radio · -5 → \+5/)
    await button(panel, "Add turning point").click()
    await turn.getByLabel("Title", { exact: true }).fill("Hands over the key")
    await turn.getByLabel("Motivation").fill("The last crossing")
    await button(turn, "Unplaced").click()
    const picker = dialog("Turning point placement")
    await picker.getByRole("option", { name: /A borrowed signal/ }).click()
    await expect(button(turn, "Create")).toBeDisabled()
    await expect(turn.getByRole("alert")).toContainText("already has a turning point")
    await turn.getByRole("button", { name: /A borrowed signal/ }).click()
    await picker.getByLabel("Find a scene, heading or number").fill("deck")
    await picker.getByRole("option", { name: /On deck/ }).click()
    await expect(turn.getByRole("slider")).toHaveValue("5")
    await turn.getByRole("slider").press("Home")
    await turn.getByRole("checkbox").press("Space")
    await button(turn, "Create").click()
    await expect(timeline.getByRole("button")).toHaveCount(2)
    const data = await api(page, "scriptCharacterArcs", { id: "salt", revision: 4, characterId: "dan" })
    expect(data.arcs[0].points).toMatchObject([
      { sceneId: "quay", value: 5, expected: -5 },
      { sceneId: "deck", motivation: "The last crossing", value: -5, expected: 5 },
    ])
    const roster = await api(page, "scriptCharacters", { id: "salt", revision: 4 })
    expect(roster.characters[0].profile).toBeUndefined()
    await tab(page, "Profile").click()
    await expect(panel.getByLabel("Story role")).toHaveValue("Watch officer")
    await button(panel, "Save").click()
    await expect(panel.getByText("Revision 5", { exact: true })).toBeVisible()
    await tab(page, "Character arcs").click()
    await expect(timeline.getByRole("button")).toHaveCount(2)
    await timeline.getByRole("button").last().click()
    await expect(panel.locator(".sk-turn-notes")).toContainText("The last crossing")
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/arcs.png", animations: "disabled" })
    await timeline.getByRole("button").last().press("Enter")
    const edit = dialog("Edit turning point")
    await edit.getByLabel("Title", { exact: true }).fill("Keeps the key")
    await edit.getByRole("slider").first().press("ArrowRight")
    await button(edit, "Save").click()
    await expect(panel.getByText("Revision 6", { exact: true })).toBeVisible()

    await page.reload()
    await profile(page)
    await tab(page, "Character arcs").click()
    await expect(timeline.getByRole("button").last()).toHaveAccessibleName(/Keeps the key · \+5 → -4/)
    await panel.getByRole("button", { name: /Open scene · .*On deck/ }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator(".read-chapter")).toContainText("On deck")

    await button(page, "Play from here").click()
    const view = dialog("Playback")
    await button(view, "Play from start").click()
    await button(view, "Take the ferry").click()
    await expect(view.getByRole("region", { name: "Playback · On deck" })).toBeVisible()
    await button(view, "Story tests").click()
    const suite = dialog("Story tests")
    await button(suite, "Save as test").click()
    const capture = dialog("Save as test")
    await capture.getByLabel("Test name").fill("Trust on deck")
    await button(capture, "Check a turning point").click()
    await capture.getByRole("button", { name: /Trust in the crew · Keeps the key/ }).click()
    await button(capture, "Save test").click()
    await expect(suite.locator(".st-turn")).toContainText("Passed")
    const [saved] = await api(page, "storyTestList", { id: "salt", revision: 6 })
    expect(saved.route.path).toEqual(["board"])
    expect(saved.turn).toMatchObject({
      step: 1, arcId: data.arcs[0].id, pointId: data.arcs[0].points[1].id, arrival: 5, after: -4,
    })
  })

  async function seedArc(page: Page) {
    const change = (revision: number, change: object) =>
      api(page, "saveScriptArc", { id: "salt", revision, characterId: "dan", change })
    const { arcId } = await change(1, {
      kind: "arc",
      title: "Trust",
      description: "Private purpose",
      low: "",
      high: "",
      initial: -1,
    })
    const { pointId } = await change(2, {
      kind: "point",
      arcId,
      sceneId: "deck",
      title: "Testimony",
      motivation: "Private motivation",
      action: "Take the key",
      outcome: "Reconciliation",
      expected: 1,
      value: 4,
    })
    await page.reload()
    const panel = await profile(page)
    await tab(page, "Character arcs").click()
    return { arcId, pointId, panel }
  }

  test("preview a new failure and a repair before writing an earlier unchecked point", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const { panel, arcId, pointId } = await seedArc(page)
    const record = async (name: string, useExpected: boolean) =>
      api(page, "storyTestSave", {
        id: "salt",
        revision: 3,
        route: { start: "quay", initial: [], initialValues: {}, path: ["board"] },
        name,
        notes: "Private test note",
        turns: [{ step: 1, arcId, pointId, useExpected }],
      })
    const a = await record("Observed at the landing", false)
    const b = await record("Planned at the landing", true)
    const tests = [a, b].map(({ testId, version }) => ({ testId, version }))
    const run = async (revision: number) =>
      (await api(page, "storyTestRun", { id: "salt", revision, tests })).results.map(
        (v: { passed: boolean }) => v.passed,
      )
    expect(await run(3)).toEqual([true, false])
    const requests: string[] = []
    page.on("request", (request) => {
      if (request.url().endsWith("/api/call") && request.postDataJSON()?.action === "storyTestArcVisits")
        requests.push(request.postData()!)
    })
    await button(panel, "Add turning point").click()
    const turn = page.getByRole("dialog", { name: "Add turning point" })
    await turn.getByLabel("Title", { exact: true }).fill("Notice the warning")
    const slider = turn.getByRole("slider")
    await slider.press("ArrowRight")
    await slider.press("ArrowRight")
    await expect(slider).toHaveValue("1")
    await button(turn, "Story test impact · New failures · 1").click()
    const report = page.getByRole("dialog", { name: "Story test impact" })
    const broken = report.locator('[data-effect="ixNew"]')
    const fixed = report.locator('[data-effect="ixFixed"]')
    await expect(broken).toContainText("Observed at the landing")
    await expect(fixed).toContainText("Planned at the landing")
    await expect(broken.locator(".ai-levels strong")).toHaveText(["-1 → +4", "-1 → +4", "+1 → +4"])
    await expect(fixed.locator(".ai-levels strong")).toHaveText(["+1 → +4", "-1 → +4", "+1 → +4"])
    await expect(broken).toContainText("Last change · Visit 1")
    await expect(report).not.toContainText("Private test note")
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/impact.png", animations: "disabled" })
    expect(requests).toHaveLength(1)
    expect(JSON.parse(requests[0]).payload).toEqual({ id: "salt", revision: 3, arcId })
    expect(await run(3)).toEqual([true, false])
    await button(report, "Back").click()
    await expect(turn.getByLabel("Title", { exact: true })).toHaveValue("Notice the warning")
    await expect(slider).toHaveValue("1")
    await button(turn, "Create").click()
    await expect(panel.getByText("Revision 4", { exact: true })).toBeVisible()
    expect(await run(4)).toEqual([false, true])
    await button(panel, "Edit character arc").click()
    await button(page.getByRole("dialog", { name: "Edit character arc" }), "Delete character arc").click()
    const remove = page.getByRole("dialog", { name: "Delete character arc" })
    await button(remove, "Story test impact · New failures · 1").click()
    await expect(fixed).toHaveCount(0)
    await expect(broken).toContainText("Planned at the landing")
    await expect(broken.locator(".ai-levels strong").last()).toHaveText("Missing")
    await page.keyboard.press("Escape")
    await expect(remove).toBeVisible()
    await button(remove, "Cancel").click()
    expect(await run(4)).toEqual([false, true])
  })

  test("refresh saved checkpoints and clear a narrow impact search without dismissing the draft", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const { panel, arcId, pointId } = await seedArc(page)
    const record = async (name: string) =>
      api(page, "storyTestSave", {
        id: "salt",
        revision: 3,
        route: { start: "quay", initial: [], initialValues: {}, path: ["board"] },
        name,
        notes: "",
        turns: [{ step: 1, arcId, pointId, useExpected: false }],
      })
    await record("North crew")
    await button(panel, "Edit turning point · Testimony").click()
    const turn = page.getByRole("dialog", { name: "Edit turning point" })
    await turn.getByRole("slider").first().press("Home")
    await button(turn, "Story test impact · New failures · 1").click()
    const report = page.getByRole("dialog", { name: "Story test impact" })
    await expect(report.locator(".ai-check")).toHaveCount(1)
    for (const name of ["East crew", "South crew", "West crew"]) await record(name)
    await button(report, "Refresh tests").click()
    await expect(report.locator(".ai-check")).toHaveCount(4)
    await page.setViewportSize({ width: 320, height: 660 })
    const search = report.getByRole("searchbox")
    await search.fill("South")
    await expect(report.locator(".ai-check")).toHaveCount(1)
    await expect(report.locator(".ai-check")).toContainText("South crew")
    const clear = button(report, "Clear")
    await expect
      .poll(() =>
        clear.evaluate((button) => {
          const r = button.getBoundingClientRect(),
            field = button.parentElement!.getBoundingClientRect()
          return r.left >= field.left && r.right <= field.right && r.width >= 14
        }),
      )
      .toBe(true)
    await clear.click()
    await expect(search).toHaveValue("")
    await expect(report.locator(".ai-check")).toHaveCount(4)
    await button(report, "Back").click()
    await expect(turn.getByRole("slider").first()).toHaveValue("-5")
    await expect(button(turn, "Story test impact · New failures · 4")).toBeVisible()
  })

  test("keep the impact preview closed through a slow save and preserve an interrupted turn", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const { panel, arcId, pointId } = await seedArc(page)
    await api(page, "storyTestSave", {
      id: "salt",
      revision: 3,
      route: { start: "quay", initial: [], initialValues: {}, path: ["board"] },
      name: "Watch",
      notes: "",
      turns: [{ step: 1, arcId, pointId, useExpected: false }],
    })
    await button(panel, "Edit turning point · Testimony").click()
    const turn = page.getByRole("dialog", { name: "Edit turning point" })
    await turn.getByLabel("Motivation").fill("Listen to the first officer")
    await turn.getByRole("slider").first().press("Home")
    const impact = button(turn, "Story test impact · New failures · 1")
    await expect(impact).toBeEnabled()
    let release!: () => void
    const pending = new Promise<void>((resolve) => {
      release = resolve
    })
    let held = false
    await page.route("**/api/call", async (route) => {
      if (held || route.request().postDataJSON()?.action !== "saveScriptArc") return route.continue()
      held = true
      await pending
      await route.abort("failed")
    })
    try {
      await button(turn, "Save").click()
      await expect.poll(() => held).toBe(true)
      await expect(impact).toBeDisabled()
    } finally {
      release()
    }
    await expect(turn.getByRole("alert")).toBeVisible()
    await expect(impact).toBeEnabled()
    await expect(turn.getByLabel("Motivation")).toHaveValue("Listen to the first officer")
    await impact.click()
    await button(page.getByRole("dialog", { name: "Story test impact" }), "Back").click()
    await button(turn, "Save").click()
    await expect(panel.getByText("Revision 4", { exact: true })).toBeVisible()
    const saved = await api(page, "scriptCharacterArcs", { id: "salt", revision: 4, characterId: "dan" })
    expect(saved.arcs[0].points[0]).toMatchObject({ motivation: "Listen to the first officer", value: -5 })
  })

  test("edit, unlink and remove a turn and its arc on a narrow screen", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const { panel, pointId } = await seedArc(page)
    await expect(panel.getByLabel("Unexpected arrival", { exact: true })).toBeVisible()
    for (const width of [768, 390, 320]) {
      await page.setViewportSize({ width, height: 690 })
      await expect
        .poll(() => panel.locator(".sk-details").evaluate((el) => el.scrollWidth - el.clientWidth))
        .toBe(0)
    }
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/arc-narrow.png",
        animations: "disabled",
      })
    await button(panel, "Edit turning point · Testimony").click()
    const turn = page.getByRole("dialog", { name: "Edit turning point" })
    await button(turn, "Unlink scene").click()
    await turn.getByLabel("Title", { exact: true }).fill("Private confession")
    await button(turn, "Save").click()
    await expect(panel.locator(".sk-turn")).toContainText("Unplaced")
    const request = { id: "salt", revision: 4, characterId: "dan" }
    const result = await api(page, "scriptCharacterArcs", request)
    expect(result.arcs[0].points[0]).toMatchObject({
      id: pointId,
      motivation: "Private motivation",
      expected: 1,
    })
    expect(result.scenes).toEqual([])
    await button(panel, "Edit turning point · Private confession").click()
    await button(turn, "Delete turning point").click()
    await button(page.getByRole("dialog", { name: "Delete turning point" }), "Delete").click()
    await expect(panel.locator(".sk-turn")).toHaveCount(0)
    await button(panel, "Edit character arc").click()
    await button(page.getByRole("dialog", { name: "Edit character arc" }), "Delete character arc").click()
    await button(page.getByRole("dialog", { name: "Delete character arc" }), "Delete").click()
    await expect(panel.locator(".sk-arc-empty")).toBeVisible()
    expect((await api(page, "scriptCharacterArcs", { ...request, revision: 6 })).arcs).toEqual([])
  })

  test("retain only the author's changed turn fields after a revision conflict", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const { panel, arcId, pointId } = await seedArc(page)
    await button(panel, "Edit turning point · Testimony").click()
    const turn = page.getByRole("dialog", { name: "Edit turning point" })
    await turn.getByLabel("Consequence").fill("A new account of the night")
    await api(page, "saveParagraph", { ...location, revision: 3, lineId: "start", text: "New opening." })
    await button(turn, "Save").click()
    await expect(button(turn, "Save")).toBeDisabled()
    await expect(turn.getByLabel("Consequence")).toHaveValue("A new account of the night")
    const download = page.waitForEvent("download")
    await button(turn, "Export").click()
    const copy = JSON.parse(await readFile(await (await download).path(), "utf8"))
    expect(copy).toEqual({
      id: "salt",
      revision: 3,
      characterId: "dan",
      kind: "point",
      arcId,
      pointId,
      fields: { outcome: "A new account of the night" },
    })
    await button(turn, "Cancel").click()
    await button(page.getByRole("dialog", { name: "Discard unsaved field changes?" }), "Discard").click()
    await button(panel, "Load latest").click()
    await expect(page.locator(".read-chapter")).toContainText("New opening.")
  })

  test("recover both local drafts without copying unchanged character notes after access is withdrawn", async ({
    page,
    browser,
    signIn,
  }) => {
    await signIn(page, "admin")
    const { arcId, pointId } = await seedArc(page)
    await grant(page, "editor")
    const author = await browser.newPage()
    try {
      await signIn(author, "editor")
      const panel = await profile(author)
      await panel.getByLabel("Story role").fill("Officer")
      await tab(author, "Character arcs").click()
      await button(panel, "Edit turning point · Testimony").click()
      const turn = author.getByRole("dialog", { name: "Edit turning point" })
      await turn.getByLabel("Decision or action").fill("Tell the captain")
      const closing = await author.evaluate(() =>
        window.dispatchEvent(new Event("plotema:before-close", { cancelable: true })),
      )
      expect(closing).toBe(false)
      await button(author.getByRole("dialog", { name: "Discard unsaved field changes?" }), "Cancel").click()
      await expect(turn.getByLabel("Decision or action")).toHaveValue("Tell the captain")
      await grant(page, "editor", false)
      await author.bringToFront()
      await author.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      const download = author.waitForEvent("download")
      await button(author, "Download draft").click()
      const patch = JSON.parse(await readFile(await (await download).path(), "utf8"))
      const base = { id: "salt", revision: 3, characterId: "dan" }
      expect(patch).toEqual({
        character: { ...base, fields: { profile: { role: "Officer" } } },
        arc: { ...base, kind: "point", arcId, pointId, fields: { action: "Tell the captain" } },
      })
      await expect(panel).toHaveCount(0)
      expect((await api(page, "scriptCharacterArcs", base)).arcs[0].points[0].action).toBe("Take the key")
    } finally {
      await author.close()
    }
  })

  test("attach a portrait, direct an actor and find the original dialogue after reopening", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const panel = await profile(page)
    await panel.getByLabel("Name", { exact: true }).fill("Daniel West")
    await panel.getByLabel("Story role").fill("Lighthouse keeper")
    await panel.getByLabel("Aliases").fill("Dan, Keeper")
    await button(panel, "Add").click()
    await panel.getByLabel("Name 1").fill("Call sign")
    await panel.getByLabel("Value 1").fill("Delta")
    await tab(page, "Biography").click()
    await panel.getByLabel("Backstory").fill("He trained the last crew to sail.")
    await tab(page, "Voice").click()
    await panel.getByLabel("Voice actor").fill("Alex West")
    await panel.getByLabel("Voice and delivery").fill("Low and clipped.")
    await tab(page, "Assets").click()
    await button(panel, "Add files").click()
    const add = page.getByRole("dialog", { name: "Add files" })
    await add.getByLabel("Choose file").setInputFiles({
      name: "keeper.png",
      mimeType: "image/png",
      buffer: Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    })
    await button(add, "Add · 1").click()
    await expect(panel.locator(".asset-entry")).toContainText("keeper.png")
    await button(panel, "Save").click()
    await expect(panel.getByText("Revision 2", { exact: true })).toBeVisible()
    const book = await api(page, "scriptCharacters", { id: "salt", revision: 2 })
    expect(book.assets).toHaveLength(1)
    expect(book.characters[0]).toMatchObject({
      id: "dan",
      name: "Daniel West",
      profile: {
        aliases: "Dan, Keeper",
        role: "Lighthouse keeper",
        fields: [{ name: "Call sign", value: "Delta" }],
        backstory: "He trained the last crew to sail.",
        actor: "Alex West",
        voice: "Low and clipped.",
        portrait: book.assets[0].id,
        assetIds: [book.assets[0].id],
      },
    })
    await page.reload()
    await button(page, "Salt Line").click()
    await button(page, "Characters").click()
    await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("Daniel West")
    await expect
      .poll(() => panel.locator(".sk-identity img").evaluate((img: HTMLImageElement) => img.naturalWidth))
      .toBe(1)
    if (process.env.PLOTEMA_PAGE_SHOTS) {
      await page.mouse.move(1, 1)
      await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/cast.png", animations: "disabled" })
    }
    await tab(page, "Appearances").click()
    await panel.getByRole("option").filter({ hasText: "A borrowed signal" }).click()
    await expect(panel).toHaveCount(0)
    await expect(page.locator(".read-chapter")).toContainText(/Daniel West/i)
  })

  test("create a speaker from F2 and undo the assignment independently of the scene text", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await open(page)
    const dialog = writer(page)
    const line = dialog.getByLabel("Dialogue 2", { exact: true })
    await line.fill("Did you hear the bell?")
    await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(4, 8, "backward"))
    await line.press("F2")
    const search = page.getByLabel("Find a speaker by name, alias or ID")
    await search.fill("Beatrice")
    await search.press("Enter")
    const panel = catalog(page)
    await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("Beatrice")
    await panel.getByLabel("Aliases").fill("Bea")
    await button(panel, "Save and assign").click()
    await expect(button(dialog, "Beatrice")).toBeVisible()
    await expect(line).toBeFocused()
    expect(
      await line.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd, el.selectionDirection]),
    ).toEqual([4, 8, "backward"])
    await expect(line).toHaveValue("Did you hear the bell?")
    expect((await read(page, 2)).scene.blocks[1]).toMatchObject({
      speaker: "dan",
      text: "Is anyone still out there?",
    })
    const { characters } = await api(page, "scriptCharacters", { id: "salt", revision: 2 })
    expect(characters[2]).toMatchObject({ name: "Beatrice", profile: { aliases: "Bea" } })
    await line.press("Control+z")
    await expect(button(dialog, "Daniel")).toBeVisible()
    await expect(line).toHaveValue("Did you hear the bell?")
    await line.press("Control+y")
    await expect(button(dialog, "Beatrice")).toBeVisible()
    await line.press("Control+s")
    await expect(dialog.getByText("Revision 3", { exact: true })).toBeVisible()
    expect((await read(page, 3)).scene.blocks[1]).toMatchObject({
      speaker: characters[2].id,
      text: "Did you hear the bell?",
      meta: { voice: "pickup" },
    })
  })

  test("keep profile actions, search and the last tab reachable on narrow screens", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const panel = await profile(page)
    async function fits() {
      await expect
        .poll(() =>
          panel.evaluate((dialog) => {
            const area = dialog.getBoundingClientRect()
            const actions = dialog.querySelector(".sk-footer")!.getBoundingClientRect()
            return (
              area.left >= 0 &&
              area.right <= innerWidth + 1 &&
              area.top >= -1 &&
              area.bottom <= innerHeight + 1 &&
              actions.height > 0 &&
              Array.from(dialog.querySelectorAll(".sk-top button")).every((element) => {
                const b = element.getBoundingClientRect()
                return !b.width || (b.left >= area.left && b.right <= area.right && b.top >= area.top)
              }) &&
              Array.from(dialog.querySelectorAll(".sk-footer button")).every((element) => {
                const button = element.getBoundingClientRect()
                return (
                  button.bottom <= actions.bottom && button.left >= area.left && button.right <= area.right
                )
              }) &&
              actions.bottom <= area.bottom + 1 &&
              actions.right <= area.right + 1 &&
              dialog.scrollWidth <= dialog.clientWidth + 1 &&
              dialog.scrollHeight <= dialog.clientHeight + 1
            )
          }),
        )
        .toBe(true)
    }
    await fits()
    for (const width of [1024, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 640 })
      await fits()
    }
    await button(panel, "Toggle character list").click()
    const search = panel.getByRole("searchbox")
    await search.fill("Reed")
    const icon = panel.locator(".search-field__group > svg").first()
    await expect(icon).toBeVisible()
    expect(
      await icon.evaluate((i) => {
        const r = i.getBoundingClientRect(),
          area = i.parentElement!.getBoundingClientRect()
        return (
          r.left > area.left &&
          r.right < area.right &&
          r.top > area.top &&
          r.bottom < area.bottom &&
          r.width >= 12
        )
      }),
    ).toBe(true)
    await panel.getByRole("option").filter({ hasText: "Mara" }).click()
    await expect(panel.getByLabel("Name", { exact: true })).toHaveValue("Mara")
    await tab(page, "Appearances").click()
    await expect(panel.locator(".sk-details .sk-empty")).toBeVisible()
    await fits()
    await expect
      .poll(() =>
        panel.locator(".tabs__list-container").evaluate((container) => {
          const strip = container.querySelector(".tabs__list-container__scroller")!.getBoundingClientRect()
          return Array.from(container.querySelectorAll("button"))
            .filter((button) => button.className.includes("__scroll-") && button.offsetWidth)
            .every((button) => {
              const rect = button.getBoundingClientRect()
              return rect.right <= strip.left + 1 || rect.left >= strip.right - 1
            })
        }),
      )
      .toBe(true)
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow.png", animations: "disabled" })
  })

  test("preserve a conflicting profile edit as an isolated draft", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const panel = await profile(page)
    await panel.getByLabel("Story role").fill("Keeper")
    await api(page, "saveParagraph", {
      ...location,
      revision: 1,
      lineId: "start",
      text: "A different opening.",
    })
    await panel.getByLabel("Story role").press("Control+s")
    await expect(panel.getByRole("alert")).toContainText("Export your edits")
    await expect(button(panel, "Save")).toBeDisabled()
    const download = page.waitForEvent("download")
    await button(panel, "Export").click()
    const copy = JSON.parse(await readFile(await (await download).path(), "utf8"))
    expect(copy).toEqual({
      id: "salt",
      revision: 1,
      characterId: "dan",
      fields: { profile: { role: "Keeper" } },
    })
    await button(panel, "Load latest").click()
    await button(page.getByRole("dialog", { name: "Unsaved changes" }), "Discard").click()
    await expect(page.locator(".read-chapter")).toContainText("A different opening.")
  })
})

test.describe("paged cast directory", () => {
  const [header, quay, deck] = script.split("\n").map((line) => JSON.parse(line))
  const characters = [
    ...header.project.characters,
    ...Array.from({ length: 86 }, (_, n) => ({
      id: "artist" + n,
      name: "Performer " + n,
      color: "#229944",
      description: "Unrelated biography. ".repeat(250),
      profile: n === 83 ? { actor: "Léa West", aliases: "Bluebell", role: "Captain" } : undefined,
    })),
  ]
  quay.castIds = ["artist81"]
  test.use({
    pagedScript: [{ ...header, project: { ...header.project, characters } }, quay, deck]
      .map((value) => JSON.stringify(value))
      .join("\n"),
  })

  test.describe("keyboard navigation", () => {
    const focus = {
      ...quay,
      blocks: quay.blocks.map((b: { speaker: string }) => (b.speaker ? { ...b, speaker: "artist33" } : b)),
    }
    test.use({
      pagedScript: [{ ...header, project: { ...header.project, characters } }, focus, deck]
        .map((value) => JSON.stringify(value))
        .join("\n"),
    })
    test("reveal a speaker below the fold and accept a pending search with Enter", async ({ page, signIn }) => {
      await signIn(page, "admin")
      await button(page, "Salt Line").click()
      await button(page, "Characters").click()
      const panel = page.locator(".sk-catalog")
      const active = panel.locator(".sk-list [data-current=true]")
      await expect(active).toContainText("Performer 33")
      await expect(active).toBeInViewport({ ratio: 0.99 })
      const search = panel.getByRole("searchbox")
      const name = panel.getByLabel("Name", { exact: true })
      const list = panel.locator(".sk-list")
      const holdSearch = async (term: string) => {
        let release!: () => void
        const pending = new Promise<void>((resolve) => {
          release = resolve
        })
        const sent = page.waitForRequest((req) => {
          if (!req.url().endsWith("/api/call")) return false
          const { action, payload } = req.postDataJSON()
          return action === "scriptCharacters" && payload.view?.query === term
        })
        await page.route("**/api/call", async (route) => {
          if (route.request().postDataJSON().payload?.view?.query !== term) return route.fallback()
          await pending
          await route.continue()
        })
        await search.fill(term)
        const request = await sent
        await search.press("Enter")
        return async () => {
          release()
          const response = await request.response()
          expect(response?.ok()).toBe(true)
          await response?.finished()
        }
      }
      const match = await holdSearch("bluebell")
      await match()
      await expect(name).toHaveValue("Performer 83")
      const delayed = await holdSearch("Performer 70")
      await search.fill("Performer 71")
      await expect(list).toContainText("Performer 71")
      await delayed()
      await expect(list).toContainText("Performer 71")
      await expect(name).toHaveValue("Performer 83")
    })
  })

  test("find roles on other pages without downloading other biographies or losing the active draft", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const views: string[] = []
    const sizes: number[] = []
    page.on("response", async (r) => {
      if (!r.url().endsWith("/api/call")) return
      const { action, payload } = r.request().postDataJSON()
      if (action !== "scriptCharacters") return
      views.push(payload.view?.kind ?? "full")
      sizes.push((await r.body()).length)
    })
    await button(page, "Salt Line").click()
    await button(page, "Characters").click()
    const panel = page.locator(".sk-catalog")
    const search = panel.getByRole("searchbox", { name: "Find a character" })
    const list = panel.locator(".sk-list")
    const filter = async (current: string, name: string) => {
      await button(panel, "Filter characters · " + current).click()
      await page.getByRole("menuitem", { name, exact: true }).click()
      await expect(button(panel, "Filter characters · " + name)).toBeVisible()
    }
    await expect(list.getByRole("option")).toHaveCount(40)
    await filter("All characters", "In this scene")
    await expect(list).toContainText("Performer 81")
    await expect(list).not.toContainText("Performer 82")
    await filter("In this scene", "No actor assigned")
    await expect(panel.locator(".sk-filter small")).toHaveText("87")
    await filter("No actor assigned", "No portrait")
    await expect(panel.locator(".sk-filter small")).toHaveText("88")
    await search.fill("lea bluebell")
    await expect(list.getByRole("option")).toHaveCount(1)
    await expect(list).toContainText("Performer 83")
    const name = panel.getByLabel("Name", { exact: true })
    await name.fill("Performer 76")
    await expect(panel.getByText(/already uses this name/)).toBeVisible()
    await list.getByRole("option").click()
    const discard = page.getByRole("dialog", { name: "Unsaved changes" })
    await button(discard, "Cancel").click()
    await expect(name).toHaveValue("Performer 76")
    await list.getByRole("option").click()
    await button(discard, "Discard").click()
    await expect(name).toHaveValue("Performer 83")
    await panel.getByLabel("Story role").fill("Relief skipper")
    await button(panel, "Save").click()
    await expect(list).toContainText("Relief skipper")
    await panel.getByRole("tab", { name: "Relationships" }).click()
    const combo = panel.getByRole("combobox", { name: "Connections" })
    await combo.fill("Performer 72")
    await page.getByRole("option", { name: /Performer 72/ }).click()
    await expect(panel.locator(".sr-pair")).toContainText("Performer 72")
    expect(views).toEqual(expect.arrayContaining(["name", "page", "profile"]))
    expect(views).not.toContain("full")
    expect(Math.max(...sizes)).toBeLessThan(12_000)
  })

  test("reuse an existing project portrait by library search and by file hash", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const upload = async (panel: ReturnType<Page["locator"]>, name: string) => {
      await button(panel, "Add files").click()
      const add = page.getByRole("dialog", { name: "Add files" })
      await add.getByLabel("Choose file").setInputFiles({
        name,
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
          "base64",
        ),
      })
      await button(add, "Add · 1").click()
      await expect(panel.locator(".asset-entry")).toContainText("keeper.png")
    }
    await button(page, "Salt Line").click()
    await button(page, "Characters").click()
    const panel = page.locator(".sk-catalog")
    const tab = panel.getByRole("tab", { name: "Assets" })
    await tab.click()
    await upload(panel, "keeper.png")
    await button(panel, "Save").click()
    await expect(panel.locator(".sk-identity")).toContainText("Revision 2")
    await panel.locator(".sk-list").getByText("Mara", { exact: true }).click()
    await expect(panel.locator(".sk-identity")).toContainText("Mara")
    await tab.click()
    await button(panel, "Choose from library").click()
    const library = page.getByRole("dialog", { name: "Choose from library" })
    await library.getByRole("searchbox").fill("keeper")
    await library.getByRole("button", { name: /keeper.png/ }).click()
    await expect(panel.locator(".asset-entry")).toContainText("keeper.png")
    await button(panel, "Save").click()
    await expect(panel.locator(".sk-identity")).toContainText("Revision 3")
    await panel.locator(".sk-list").getByText("Performer 4", { exact: true }).click()
    await expect(panel.locator(".sk-identity")).toContainText("Performer 4")
    await tab.click()
    await upload(panel, "renamed.png")
    await button(panel, "Save").click()
    await expect(panel.locator(".sk-identity")).toContainText("Revision 4")
    const roster = await api(page, "scriptCharacters", { id: "salt", revision: 4 })
    expect(roster.assets).toHaveLength(1)
    for (const i of [0, 1, 6]) expect(roster.characters[i].profile.portrait).toBe(roster.assets[0].id)
  })
})

test.describe("paged cast navigation", () => {
  const [header, quay] = script.split("\n").map((line) => JSON.parse(line))
  const people = Array.from({ length: 86 }, (_, i) => ({
    id: "actor" + i,
    name: "Actor " + i,
    description: "",
    color: "#22aa88",
  }))
  const scenes = people.map((person, index) => ({
    ...quay,
    id: "scene" + index,
    title: "At the quay " + index,
    choices: [],
    blocks: [
      { id: "block" + index, kind: "dialogue", speaker: people[85].id, text: person.name + " arrived." },
    ],
  }))
  test.use({
    pagedScript: [
      { ...header, sceneCount: scenes.length, project: { ...header.project, characters: people } },
      ...scenes,
    ]
      .map((line) => JSON.stringify(line))
      .join("\n"),
  })
  test.describe("sparse development across three scene pages", () => {
    const placed = [0, 8, 16, 24, 32, 40, 45, 48, 56, 85]
    const points = placed.map((index) => ({
      id: "turn" + index,
      sceneId: "scene" + index,
      title: "Watch " + index,
      value: index === 45 ? -5 : 1,
      expected: index === 0 ? 0 : 1,
      motivation: index === 85 ? "Look for the red lantern" : "",
      action: "",
      outcome: "",
    }))
    const arc = {
      id: "patience",
      characterId: "actor85",
      title: "Patience",
      low: "",
      high: "",
      initial: 0,
      description: "",
      points: [...points, { ...points[0], id: "later", title: "Later watch", sceneId: undefined }].reverse(),
    }
    test.use({
      pagedScript: [
        {
          ...header,
          sceneCount: scenes.length,
          project: { ...header.project, characters: people, characterArcs: [arc] },
        },
        ...scenes.map((scene, i) =>
          i === 45 ? { ...scene, productionNumber: "46B", omitted: true } : scene,
        ),
      ]
        .map((line) => JSON.stringify(line))
        .join("\n"),
    })
    test("keep absolute scene numbers, skip omitted turns and follow a filtered note", async ({
      page,
      signIn,
    }) => {
      await signIn(page, "admin")
      await button(page, "Salt Line").click()
      await button(page, "Characters").click()
      const panel = page.locator(".sk-catalog")
      await panel.getByRole("tab", { name: "Character arcs" }).click()
      const sheet = panel.locator(".sk-arcs")
      await expect(sheet.locator(".sk-turn-name").first()).toContainText("Watch 0")
      await expect(sheet.getByRole("button", { name: /At the quay 48 · Watch 48/ })).toHaveAccessibleName(
        /49 · At the quay 48 · Watch 48 · \+1 → \+1$/,
      )
      await button(sheet, "Turning points · 9–11").click()
      await expect(sheet.locator(".sk-turn-name")).toHaveCount(3)
      await expect(sheet.locator(".sk-turn-name").first()).toContainText("86 · At the quay 85")
      await expect(sheet.getByText("Unplaced", { exact: true })).toBeVisible()
      await expect(sheet.getByText("Omitted · #46B · At the quay 45")).toBeVisible()
      await sheet.getByRole("searchbox").fill("red lantern")
      await expect(sheet.locator(".sk-turn-name")).toHaveCount(1)
      await button(sheet, "Open scene · 86 · At the quay 85").click()
      await expect(page.locator(".read-chapter")).toContainText("Actor 85 arrived.")
    })
  })

  test("keep the current speaker in view and jump to a later page of appearances", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Characters").click()
    const panel = page.locator(".sk-catalog")
    await expect(panel.locator(".sk-list [data-current=true]")).toContainText("Actor 85")
    await button(panel, "Previous page of matches").click()
    await expect(panel.locator(".sk-list [role=option]")).toHaveCount(40)
    await panel.getByRole("tab", { name: "Appearances" }).click()
    await expect(panel.locator(".sk-credits [role=option]")).toHaveCount(40)
    await button(panel, "Next page of scenes").click()
    await expect(panel.locator(".sk-details .sk-page")).toContainText("41–80 / 86")
    await button(panel, "Next page of scenes").click()
    await expect(panel.locator(".sk-credits [role=option]")).toHaveCount(6)
    await panel.locator(".sk-credits").getByText("At the quay 85").click()
    await expect(page.locator(".read-chapter")).toContainText("Actor 85 arrived.")
  })
})

test.describe("play a paged script", () => {
  const [header, pier, deck] = script.split("\n").map((line) => JSON.parse(line))
  header.project.variables = [
    {
      id: "charge",
      name: "Radio batteries",
      description: "",
      kind: "number",
      min: 0,
      max: 6,
      initial: 3,
    },
  ]
  const trust = {
    id: "trust",
    characterId: "dan",
    title: "A reluctant ally",
    description: "",
    initial: 0,
    low: "",
    high: "",
    points: [
      {
        id: "crossing",
        sceneId: "deck",
        title: "Hands over the radio",
        expected: -1,
        motivation: "",
        action: "",
        outcome: "",
        value: 2,
      },
    ],
  }
  header.project.characterArcs = [trust]
  const board = pier.choices[0]
  board.once = true
  board.effect = "aboard"
  board.logic = {
    mode: "all",
    tests: [{ variable: "charge", op: "ge", value: 2 }],
    effects: [{ variable: "charge", op: "add", value: -2 }],
  }
  pier.choices.push({
    id: "call",
    label: "Call for help",
    condition: "aboard",
    effect: "",
    target: "deck",
    prior: { mode: "all", tests: [{ choice: "board", taken: true }] },
  })
  deck.choices = [
    {
      id: "return",
      label: "Return to shore",
      condition: "",
      effect: "",
      target: "quay",
    },
  ]
  test.use({
    pagedScript: [header, pier, deck].map((row) => JSON.stringify(row)).join("\n"),
  })
  const player = (page: Page) => page.getByRole("dialog", { name: "Playback", exact: true })
  async function preview(page: Page) {
    await button(page, "Salt Line").click()
    await button(page, "Play from here").click()
    const view = player(page)
    await expect(button(view, "Take the ferry")).toBeEnabled()
    return view
  }

  test("replay repeated visits, inspect a lock, rewind, then open the active scene in the script", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const calls: string[] = []
    page.on("request", (request) => {
      if (request.url().endsWith("/api/call")) calls.push(request.postDataJSON().action)
    })
    const view = await preview(page)
    const lock = (id: string) => view.locator('.play-blocked[data-choice="' + id + '"]')
    await expect(lock("call")).toContainText("Take the ferry")
    await expect(lock("call")).toContainText("aboard")
    await expect(view.locator(".pp-action")).toContainText("Radio batteries")
    await button(view, "Take the ferry").click()
    await expect(view.locator(".play-change")).toContainText(/Radio batteries\s*3\s*1/)
    await expect(view.locator(".play-current-flags")).toContainText("aboard")
    await button(view, "Return to shore").click()
    await expect(button(view, "Call for help")).toBeEnabled()
    await expect(lock("board")).toContainText("Once per playthrough")
    await expect(lock("board")).toContainText("Actual value · 1")
    await button(view, "Undo").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await view.locator(".play-trace button").first().click()
    await expect(button(view, "Take the ferry")).toBeEnabled()
    await expect(lock("call")).toBeVisible()
    await expect(view.locator(".play-variable strong")).toHaveText("3")
    await button(view, "Take the ferry").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await button(view, "Open scene in script").click()
    await expect(view).toHaveCount(0)
    await expect(page.locator(".pg-scroll .read-chapter")).toHaveAccessibleName("On deck")
    await button(page, "Play from here").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await expect(view.locator(".play-variable strong")).toHaveText("3")
    await button(view, "Play from start").click()
    await expect(button(view, "Take the ferry")).toBeEnabled()
    await page.keyboard.press("Escape")
    await expect(view).toHaveCount(0)
    await expect(page.locator(".pg-scroll .read-chapter")).toHaveAccessibleName("On deck")
    expect(calls).toContain("scriptPlay")
    expect(
      calls.filter((a) =>
        ["play", "openProject", "get", "saveScriptChoice", "save", "copyScript"].includes(a),
      ),
    ).toEqual([])
    expect((await read(page, 1)).scene).toEqual(pier)
  })

  test("apply initial values without changing project defaults, including in a narrow window", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await page.setViewportSize({ width: 390, height: 780 })
    const view = await preview(page)
    await button(view, "Inspect path").click()
    await button(view, "Initial values").click()
    const form = page.getByRole("dialog", {
      name: "Initial values",
      exact: true,
    })
    await form.getByLabel("Radio batteries", { exact: true }).fill("1")
    await button(form, "Apply and restart").click()
    await expect(view.locator('.play-blocked[data-choice="board"]')).toContainText("Actual value · 1")
    await expect(button(view, "Take the ferry")).toHaveCount(0)
    await expect(view.locator(".pp-menu")).toContainText("No available choices")
    await button(view, "Back").click()
    await button(page, "Play from here").click()
    await expect(button(view, "Take the ferry")).toBeEnabled()
    await expect(view.locator(".pp-menu")).not.toContainText("No available choices")
  })

  const suite = (page: Page) => page.getByRole("dialog", { name: "Story tests", exact: true })
  async function record(page: Page, name: string) {
    await button(player(page), "Story tests").click()
    await button(suite(page), "Save as test").click()
    const dialog = page.getByRole("dialog", { name: "Save as test", exact: true })
    await dialog.getByLabel("Test name").fill(name)
    await dialog.getByLabel("Test notes").fill("Watch the radio")
    await button(dialog, "Save test").click()
    await expect(suite(page).locator(".st-detail")).toContainText("Passed")
  }

  test("capture two visits to a character turn and compare planned and observed arrivals", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const view = await preview(page)
    for (const choice of ["Take the ferry", "Return to shore", "Call for help", "Return to shore"])
      await button(view, choice).click()
    await button(view, "Story tests").click()
    await button(suite(page), "Save as test").click()
    const form = page.getByRole("dialog", { name: "Save as test", exact: true })
    await form.getByLabel("Test name").fill("The radio changes hands twice")
    await button(form, "Recorded path").click()
    await expect(form.locator(".capture-step")).toHaveCount(5)
    await expect(form.locator(".capture-step").nth(3)).toContainText("Call for help")
    await button(form, "Recorded path").click()
    await page.setViewportSize({ width: 390, height: 760 })
    await button(form, "Check a turning point").click()
    await expect(button(form, "Save test")).toBeDisabled()
    await form.getByLabel("Find a character, arc, scene or turn").fill("Daniel")
    await form.getByRole("button", { name: /A reluctant ally · Hands over the radio/ }).click()
    await expect(button(form, "Visit 2 · 0 → +2")).toBeEnabled()
    await expect(button(form, "Visit 4 · +2 → +2")).toBeEnabled()
    await button(form, "Check all visits · 2").click()
    const checks = form.locator(".turn-entry")
    await expect(checks).toHaveCount(2)
    await checks.first().getByRole("radio", { name: /Keep this path/ }).press("Space")
    await expect(checks.first().getByRole("radio", { name: /Keep this path/ })).toBeChecked()
    await expect(checks.last().getByRole("radio", { name: /Use the planned arrival/ })).toBeChecked()
    await expect(form).toContainText("This path will fail the test")
    expect(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await button(form, "Save test").click()
    const tests = suite(page)
    await expect(tests.locator(".st-diff")).toContainText("Step 04")
    await expect(tests.locator(".st-diff dd")).toHaveText(["-1", "+2"])
    const [recorded] = await api(page, "storyTestList", { id: "salt", revision: 1 })
    expect(recorded.route.path).toEqual(["board", "return", "call", "return"])
    expect(recorded.turns).toMatchObject([
      { step: 1, arcId: "trust", pointId: "crossing", arrival: 0, after: 2 },
      { step: 3, arcId: "trust", pointId: "crossing", arrival: -1, after: 2 },
    ])
    await button(tests, "Replay to this step 04").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await button(view, "Undo").click()
    await expect(button(view, "Call for help")).toBeEnabled()
  })

  test("filter a long checkpoint list without dropping hidden visits from the saved path", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const view = await preview(page)
    for (let visit = 0; visit < 4; visit++) {
      await button(view, visit ? "Call for help" : "Take the ferry").click()
      await button(view, "Return to shore").click()
    }
    await button(view, "Story tests").click()
    await button(suite(page), "Save as test").click()
    const form = page.locator(".capture-test")
    await form.getByLabel("Test name").fill("Four meetings")
    await button(form, "Check a turning point").click()
    await button(form, "Check all turning points · 4").click()
    await expect(form.locator(".turn-entry")).toHaveCount(3)
    await page.setViewportSize({ width: 320, height: 740 })
    const heading = form.locator(".capture-turn > .row > strong")
    await expect
      .poll(() => heading.evaluate((el) => el.clientHeight / parseFloat(getComputedStyle(el).lineHeight)))
      .toBeLessThan(1.2)
    const trace = form.locator(".capture-record")
    await button(form, "Recorded path").click()
    await trace.locator(".pagination__link").last().click()
    await expect(trace.locator(".capture-step")).toHaveCount(2)
    await expect(trace.locator(".capture-step").last()).toContainText("Step 09")
    expect(await trace.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await button(form, "Recorded path").click()
    const query = form.locator(".checkpoint-tools input")
    await query.fill("Visit 8")
    await query.press("Enter")
    await expect(form.locator(".turn-entry")).toHaveCount(1)
    await expect(form.locator(".turn-entry")).toContainText("Visit 8 · On deck")
    await form.getByRole("radio", { name: /Keep this path/ }).press("Space")
    await expect(form.getByRole("radio", { name: /Keep this path/ })).toBeChecked()
    await button(form, "Save test").click()
    const list = suite(page).locator(".st-turns")
    await expect(list).toContainText("Turning points · 4")
    const search = list.locator(".checkpoint-tools input")
    await search.fill("On deck")
    await button(list, "Differences only · 3").click()
    await expect(list.locator(".st-turn")).toHaveCount(3)
    await search.fill("Step 08")
    await expect(list.getByRole("status")).toHaveText("No matches")
    await button(list, "Differences only · 0").click()
    await expect(list.locator(".st-turn")).toHaveCount(1)
    await expect(list.locator(".st-turn")).toContainText("Passed")
    await expect(list.locator(".st-turn")).toContainText("On deck")
    expect(await list.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    const [saved] = await api(page, "storyTestList", { id: "salt", revision: 1 })
    expect(saved.turns.map((turn: { arrival: number }) => turn.arrival)).toEqual([-1, -1, -1, 2])
    await button(list, "Replay to this step 08").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await expect(view.locator("header small")).toHaveText("Step 08")
  })

  test("retry a capture preview, then preserve the form if the script changes before saving", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const view = await preview(page)
    await button(view, "Take the ferry").click()
    await button(view, "Story tests").click()
    const tests = suite(page)
    await expect(button(tests, "Save as test")).toBeEnabled()
    await page.route("**/api/call", (route) => route.abort(), { times: 1 })
    await button(tests, "Save as test").click()
    const form = page.getByRole("dialog", { name: "Save as test", exact: true })
    await button(form, "Try again").click()
    await form.getByLabel("Test name").fill("A promise on deck")
    await button(form, "Check a turning point").click()
    await form.getByRole("button", { name: /Hands over the radio/ }).click()
    const { id, ...fields } = board
    await api(page, "saveScriptChoice", {
      ...location,
      revision: 1,
      change: { kind: "update", id, index: 0, fields: { ...fields, label: "Cross the water" } },
    })
    await button(form, "Save test").click()
    await expect(form.getByRole("alert")).toContainText("The script changed")
    await expect(button(form, "Save test")).toBeDisabled()
    await expect(form.getByLabel("Test name")).toHaveValue("A promise on deck")
    await expect(form.locator(".turn-entry")).toContainText("Hands over the radio")
    expect(await api(page, "storyTestList", { id: "salt", revision: 2 })).toEqual([])
  })

  test("save a loop, revisit the first changed state, accept it and remove the shared test", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const view = await preview(page)
    await button(view, "Take the ferry").click()
    await button(view, "Return to shore").click()
    await expect(button(view, "Call for help")).toBeEnabled()
    await record(page, "Radio check")
    const tests = suite(page)
    await expect(tests.locator(".st-counts")).toContainText(/Visited scenes\s*2 \/ 2/)
    await expect(tests.locator(".st-counts")).toContainText(/Choices taken\s*2 \/ 3/)
    await button(tests, "Edit test").click()
    const form = page.getByRole("dialog", { name: "Edit test", exact: true })
    await form.getByLabel("Test name").fill("Round trip")
    await button(form, "Save").click()
    await expect(tests.locator("article")).toHaveAccessibleName("Round trip")
    await tests.getByLabel("Search tests").fill("Radio check")
    await expect(tests.getByText("Round trip")).toHaveCount(0)
    await tests.getByLabel("Search tests").fill("Watch")
    await button(tests, "Play recorded path").click()
    await expect(button(view, "Call for help")).toBeEnabled()
    await expect(view.locator(".play-trace")).toContainText("Return to shore")
    await button(view, "Undo").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await button(view, "Back").click()
    const { id, ...fields } = board
    fields.logic = { ...board.logic, effects: [{ variable: "charge", op: "add", value: -1 }] }
    await api(page, "saveScriptChoice", {
      ...location,
      revision: 1,
      change: { kind: "update", id, index: 0, fields },
    })
    await page.reload()
    await preview(page)
    await button(view, "Story tests").click()
    const difference = tests.locator(".st-diff")
    await expect(difference).toContainText(/First difference.*Step 02/)
    await expect(difference).toContainText("Radio batteries")
    await expect(difference.locator("dd")).toHaveText(["1", "2"])
    await button(tests, "Replay to this step").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await expect(view.locator(".play-variable strong")).toHaveText("2")
    await button(view, "Story tests").click()
    await button(tests, "Accept new result").click()
    const confirm = page.getByRole("dialog", { name: "Accept new result" })
    await expect(confirm).toContainText("Revision 1")
    await button(confirm, "Accept new result").click()
    await expect(tests.locator("article")).toContainText("Passed")
    await button(tests, "Delete test").click()
    await button(page.getByRole("dialog", { name: "Delete test" }), "Delete test").click()
    await expect(tests).toContainText("No saved tests")
    await page.keyboard.press("Escape")
    await expect(tests).toHaveCount(0)
    await expect(button(view, "Return to shore")).toBeEnabled()
    expect((await read(page, 2)).scene.choices[0].logic).toEqual(fields.logic)
  })

  test("keep blocked expectations intact and return to the last playable scene on a small screen", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await page.setViewportSize({ width: 320, height: 700 })
    const view = await preview(page)
    await button(view, "Take the ferry").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await record(page, "Board with a ticket")
    const tests = suite(page)
    const { id, ...fields } = board
    await api(page, "saveScriptChoice", {
      ...location,
      revision: 1,
      change: { kind: "update", id, index: 0, fields: { ...fields, condition: "ticket" } },
    })
    await button(tests, "Run all").click()
    await button(tests, "Load latest").click()
    await expect(view).toHaveCount(0)
    await button(page, "Play from here").click()
    await button(view, "Story tests").click()
    await expect(tests.locator(".st-diff")).toContainText("Choice locked")
    await expect(tests.locator(".st-diff")).toContainText("Take the ferry")
    await expect(button(tests, "Accept new result")).toHaveCount(0)
    expect(await tests.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true)
    await button(tests, "Replay to this step").click()
    await expect(view.locator('.play-blocked[data-choice="board"]')).toContainText("ticket")
  })

  test("export the saved starting values and reject a concurrent rename without overwriting it", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const view = await preview(page)
    await button(view, "Initial values").click()
    const initial = page.getByRole("dialog", { name: "Initial values", exact: true })
    await initial.getByLabel("Radio batteries", { exact: true }).fill("4")
    await button(initial, "Apply and restart").click()
    await expect(view.locator(".play-variable strong")).toHaveText("4")
    await button(view, "Take the ferry").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await record(page, "Extra battery")
    const tests = suite(page)
    await expect(tests.locator("article")).toContainText("Overrides 1")
    await button(tests, "Export suite").click()
    const pending = page.waitForEvent("download")
    await button(page.getByRole("dialog", { name: "Export suite" }), "Export suite").click()
    const data = await readFile(await (await pending).path(), "utf8")
    expect(data).not.toContain("Watch the radio")
    expect(JSON.parse(data).tests[0].baseline.route.initialValues).toEqual({ charge: 4 })
    await button(tests, "Edit test").click()
    const form = page.getByRole("dialog", { name: "Edit test" })
    await form.getByLabel("Test name").fill("Alternative name")
    const reference = { id: "salt", revision: 1 }
    const [saved] = await api(page, "storyTestList", reference)
    await api(page, "storyTestUpdate", {
      ...reference,
      testId: saved.testId,
      version: saved.version,
      name: "Battery reserve",
      notes: saved.notes,
      recapture: false,
    })
    await button(form, "Save").click()
    await expect(form.getByRole("alert")).toBeVisible()
    await expect(form.getByLabel("Test name")).toHaveValue("Alternative name")
    await button(form, "Cancel").click()
    await button(tests, "Run all").click()
    await expect(tests.locator("article")).toHaveAccessibleName("Battery reserve")
    await button(tests, "Close").click()
    await button(view, "Back").click()
    await button(page, "Play from here").click()
    await expect(view.locator(".play-variable strong")).toHaveText("3")
    await button(view, "Story tests").click()
    await button(tests, "Play recorded path").click()
    await expect(view.locator(".play-variable strong")).toHaveText("2")
    await button(view, "Undo").click()
    await expect(view.locator(".play-variable strong")).toHaveText("4")
  })

  async function previousDraft(page: Page) {
    const id = "earlier"
    const arc = { ...trust, points: [{ ...trust.points[0], value: -3 }] }
    await api(page, "save", {
      project: { ...header.project, id, title: "Previous draft", characterArcs: [arc], scenes: [pier, deck] },
    })
    const reference = { id, revision: 1 }
    const tests = []
    for (const [name, path] of [["Return ticket", ["board", "return"]], ["Opening", []]] as const) {
      const { testId, version } = await api(page, "storyTestSave", {
        ...reference,
        name,
        notes: "Only in the original",
        route: { start: "quay", initial: [], initialValues: {}, path },
        ...(path.length ? { turn: { step: 1, arcId: "trust", pointId: "crossing", useExpected: false } } : {}),
      })
      tests.push({ testId, version })
    }
    return api(page, "storyTestExport", { ...reference, tests })
  }

  async function reviewSuite(page: Page, text: string) {
    await button(suite(page), "Import test suite").click()
    const modal = page.getByRole("dialog", { name: "Import test suite" })
    await modal.locator('input[type="file"]').setInputFiles({
      name: "Previous draft.tests.json",
      mimeType: "application/json",
      buffer: Buffer.from(text),
    })
    await expect(modal.locator(".qs-row")).toHaveCount(2)
    return modal
  }

  test("import a previous draft, inspect the changed character turn and reopen the right visit", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const text = await previousDraft(page)
    const view = await preview(page)
    await button(view, "Story tests").click()
    const tests = suite(page)
    const modal = await reviewSuite(page, text)
    const first = modal.locator(".qs-row").first()
    await expect(first).toContainText("A borrowed signal")
    await expect(first).toContainText("Daniel · A reluctant ally · Hands over the radio")
    await expect(first).toContainText("Step 02")
    await expect(first).toContainText("Level after the scene differs")
    await expect(first.getByRole("checkbox")).not.toBeChecked()
    await first.getByRole("checkbox").press("Space")
    await expect(button(modal, "Import · 2")).toBeDisabled()
    await modal.getByRole("checkbox", { name: /The project IDs differ/ }).press("Space")
    await button(modal, "Import · 2").click()
    await expect(tests.locator("article")).toHaveAccessibleName("Return ticket")
    await expect(tests.locator("article")).toContainText("Source revision 1")
    await expect(tests.locator(".st-turn")).toContainText("Hands over the radio")
    await expect(tests.locator(".st-diff")).toContainText("Step 02")
    await expect(tests).not.toContainText("Only in the original")
    await button(tests, "Replay to this step 02").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await button(view, "Story tests").click()
    await tests.getByLabel("Search tests").fill("Return ticket")
    const duplicate = await reviewSuite(page, text)
    await expect(duplicate.getByText("Already saved")).toHaveCount(2)
    await button(duplicate, "Cancel").click()
    await button(tests, "Accept new result").click()
    const confirmation = page.getByRole("dialog", { name: "Accept new result" })
    await expect(confirmation).toContainText("Hands over the radio")
    await button(confirmation, "Accept new result").click()
    await expect(tests.locator(".st-turn")).toContainText("Passed")
    await expect(tests.locator(".st-diff")).toHaveCount(0)
    expect((await read(page, 1)).scene).toEqual(pier)
  })

  test("refresh a stale transfer without losing local tests on a narrow screen", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const text = await previousDraft(page)
    await page.setViewportSize({ width: 320, height: 720 })
    const view = await preview(page)
    await button(view, "Story tests").click()
    const modal = await reviewSuite(page, text)
    const consent = modal.getByRole("checkbox", { name: /The project IDs differ/ })
    await consent.press("Space")
    const ref = { id: "salt", revision: 1 }
    await api(page, "storyTestSave", {
      ...ref,
      name: "Opening",
      notes: "Keep this test",
      route: { start: "deck", path: [], initial: [], initialValues: {} },
    })
    await button(modal, "Import · 1").click()
    await expect(modal.getByRole("alert")).toContainText("The project or its tests changed")
    expect(await api(page, "storyTestList", ref)).toHaveLength(1)
    await button(modal, "Refresh tests").click()
    await expect(modal).toContainText("Opening (2)")
    await expect(consent).not.toBeChecked()
    await consent.press("Space")
    await button(modal, "Import · 1").click()
    const tests = suite(page)
    await expect(tests.locator("article")).toHaveAccessibleName("Opening (2)")
    await expect(tests.locator(".st-counts")).toContainText(/Passed\s*2 \/ 2/)
    expect(await api(page, "storyTestList", ref)).toHaveLength(2)
  })

  test("close a transfer without writing after an editor loses access during review", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    const text = await previousDraft(page)
    await grant(page, "editor")
    const writer = await browser.newPage()
    try {
      await signIn(writer, "editor")
      const view = await preview(writer)
      await button(view, "Story tests").click()
      const dialog = await reviewSuite(writer, text)
      await dialog.getByRole("checkbox", { name: /The project IDs differ/ }).press("Space")
      await grant(page, "editor", false)
      const denied = writer.waitForResponse(
        (r) => r.url().endsWith("/api/test-import") && r.request().postDataJSON().action === "storyTestImport",
      )
      await button(dialog, "Import · 1").click()
      expect((await denied).status()).toBe(403)
      await expect(dialog).toHaveCount(0)
      await expect(suite(writer)).toHaveCount(0)
      await expect(player(writer)).toHaveCount(0)
      await expect(writer.locator(".read-chapter")).toHaveCount(0)
      expect(await api(page, "storyTestList", { id: "salt", revision: 1 })).toEqual([])
    } finally {
      await writer.close()
    }
  })

  for (const stage of ["preview", "save"] as const) {
    test("discard a character checkpoint on revoked access during " + stage, async ({
      page,
      signIn,
      browser,
    }) => {
      await signIn(page, "admin")
      await grant(page, "editor")
      const author = await browser.newPage()
      try {
        await signIn(author, "editor")
        const view = await preview(author)
        await button(view, "Take the ferry").click()
        await button(view, "Story tests").click()
        const capture = button(suite(author), "Save as test")
        await expect(capture).toBeEnabled()
        const form = author.getByRole("dialog", { name: "Save as test", exact: true })
        if (stage === "save") {
          await capture.click()
          await form.getByLabel("Test name").fill("A promise")
          await button(form, "Check a turning point").click()
          await form.getByRole("button", { name: /Hands over the radio/ }).click()
        }
        await grant(page, "editor", false)
        const action = stage === "preview" ? "storyTestCapturePreview" : "storyTestSave"
        const denied = author.waitForResponse(
          (r) => r.url().endsWith("/api/call") && r.request().postDataJSON().action === action,
        )
        await (stage === "preview" ? capture : button(form, "Save test")).click()
        expect((await denied).status()).toBe(403)
        await expect(form).toHaveCount(0)
        await expect(suite(author)).toHaveCount(0)
        await expect(view).toHaveCount(0)
        await expect(author.locator(".read-chapter")).toHaveCount(0)
        expect(await api(page, "storyTestList", { id: "salt", revision: 1 })).toEqual([])
      } finally {
        await author.close()
      }
    })
  }

  test("clear saved test details when an editor loses access", async ({ page, signIn, browser }) => {
    await signIn(page, "admin")
    await grant(page, "editor")
    const author = await browser.newPage()
    try {
      await signIn(author, "editor")
      await preview(author)
      await record(author, "First frame")
      await grant(page, "editor", false)
      await button(suite(author), "Run all").click()
      await expect(suite(author)).toHaveCount(0)
      await expect(player(author)).toHaveCount(0)
      await expect(author.locator(".read-chapter")).toHaveCount(0)
    } finally {
      await author.close()
    }
  })

  test("retry the same path after a lost reply without applying the effect twice", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const view = await preview(page)
    const paths: string[][] = []
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action !== "scriptPlay") return route.continue()
      paths.push(payload.route.path)
      if (paths.length > 1) return route.continue()
      const response = await route.fetch()
      expect(response.ok()).toBe(true)
      return route.abort()
    })
    await button(view, "Take the ferry").click()
    await button(view, "Try again").click()
    await expect(button(view, "Return to shore")).toBeEnabled()
    await expect(view.locator(".play-variable strong")).toHaveText("1")
    expect(paths).toEqual([["board"], ["board"]])
  })

  test("remove the player and scene text when an author loses access mid-run", async ({
    page,
    signIn,
    browser,
  }) => {
    await signIn(page, "admin")
    await grant(page, "editor")
    const author = await browser.newPage()
    try {
      await signIn(author, "editor")
      const view = await preview(author)
      await grant(page, "editor", false)
      const denied = author.waitForResponse(
        (r) => r.url().endsWith("/api/call") && r.request().postDataJSON().action === "scriptPlay",
      )
      await button(view, "Take the ferry").click()
      expect((await denied).status()).toBe(403)
      await expect(view).toHaveCount(0)
      await expect(author.locator(".read-chapter")).toHaveCount(0)
    } finally {
      await author.close()
    }
  })

  test("refuse an intervening revision and reopen the latest script without mixing decisions", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const view = await preview(page)
    await api(page, "saveParagraph", {
      ...location,
      lineId: "start",
      revision: 1,
      text: "A second ship appears.",
    })
    await button(view, "Take the ferry").click()
    await expect(view.getByRole("alert")).toContainText("The script changed")
    await button(view, "Load latest").click()
    await expect(view).toHaveCount(0)
    await expect(page.locator(".pg-scroll .read-chapter")).toContainText("A second ship appears.")
  })
})

test.describe("paged speaker picker", () => {
  const [header, quay, deck] = script.split("\n").map((line) => JSON.parse(line))
  const cast = Array.from({ length: 94 }, (_, index) => ({
    id: "pilot" + index,
    name: index === 93 ? "Dániel" : "Pilot " + index,
    color: "#926dcc",
    description: "Long biography. ".repeat(160),
    profile: { aliases: index === 93 ? "Chief|Zoë Noël、North Star" : "Alternate " + index },
  }))
  header.project.characters.push(...cast)
  quay.blocks[1].meta.listener = "pilot81"
  quay.castIds = ["pilot77"]
  test.use({ pagedScript: [header, quay, deck].map((row) => JSON.stringify(row)).join("\n") })

  const picker = (page: Page) => page.getByRole("dialog", { name: "Change speaker" })
  const search = (page: Page) => picker(page).getByRole("textbox")
  const dialogue = (page: Page) => writer(page).getByLabel("Dialogue 2", { exact: true })
  const range = (page: Page) =>
    dialogue(page).evaluate((e: HTMLTextAreaElement) => [
      e.selectionStart,
      e.selectionEnd,
      e.selectionDirection,
    ])

  test("narrow the editor without covering dialogue or interrupting scene notes", async ({
    page,
    signIn,
  }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await signIn(page, "admin")
    await open(page)
    const dialog = writer(page)
    const line = dialogue(page)
    const notes = dialog.getByLabel("Notes", { exact: true })
    const details = button(dialog, "Scene details")
    await notes.fill("Wait for the coast guard")
    await line.focus()
    await page.setViewportSize({ width: 320, height: 640 })
    await expect(details).toHaveAttribute("aria-pressed", "false")
    await button(dialog, "Daniel").click()
    await expect(search(page)).toBeFocused()
    await search(page).press("Escape")
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(notes).toHaveValue("Wait for the coast guard")
    await notes.focus()
    await page.setViewportSize({ width: 320, height: 640 })
    await expect(notes).toBeFocused()
    await notes.press("End")
    await notes.press("!")
    await expect(notes).toHaveValue("Wait for the coast guard!")
    await details.click()
    await expect(notes).not.toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(notes).toHaveValue("Wait for the coast guard!")
    await details.click()
    await page.setViewportSize({ width: 720, height: 640 })
    await details.click()
    await expect(notes).toBeVisible()
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect(notes).not.toBeVisible()
  })

  test("return to dialogue before the scene dialog restores the previous paragraph", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await open(page)
    const previous = writer(page).getByLabel("Action 1", { exact: true })
    await previous.focus()
    const line = dialogue(page)
    await line.focus()
    await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(1, 6, "backward"))
    await line.press("F2")
    await search(page).fill("Pilot 84")
    await expect(picker(page).locator(".speaker-match strong")).toHaveText("Pilot 84")

    // WebKit can run the enclosing focus scope's fallback before the
    // picker's next frame. Reproduce that ordering without a timer.
    await previous.evaluate((paragraph: HTMLTextAreaElement) => {
      window.addEventListener("keydown", () => {
        requestAnimationFrame(() => {
          if (document.activeElement === document.body) paragraph.focus()
        })
      }, { capture: true, once: true })
    })
    await search(page).press("Enter")
    await expect(button(writer(page), "Pilot 84")).toBeVisible()
    await expect(line).toBeFocused()
    expect(await range(page)).toEqual([1, 6, "backward"])
  })

  test("page suggestions, keep same-name cues distinct and restore the backward selection", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    const views: string[] = []
    page.on("request", (r) => {
      if (!r.url().endsWith("/api/call")) return
      const { action, payload } = r.postDataJSON()
      if (action === "scriptCast") views.push("full")
      if (action === "scriptCharacters") views.push(payload.view?.kind ?? "full")
    })
    await open(page)
    const dialog = writer(page)
    const line = dialogue(page)
    await expect(button(dialog, "Daniel")).toBeEnabled()
    await line.focus()
    await line.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 9, "backward"))
    await line.press("F2")
    const panel = picker(page)
    const rows = panel.locator(".speaker-match")
    await expect(rows).toHaveCount(40)
    await expect(rows.nth(0)).toHaveAccessibleName("Daniel · dan · Current speaker")
    await expect(panel.getByRole("group", { name: "Current speaker" })).toBeVisible()
    await expect(rows.nth(0).locator("svg")).toBeVisible()
    await expect(panel.locator(".speaker-count")).toHaveText("40 / 96")
    await expect(rows.nth(1)).toContainText("Pilot 77")
    await expect(rows.nth(2)).toContainText("Pilot 81")
    await panel.getByRole("menuitem", { name: "Show more characters" }).click()
    await expect(rows).toHaveCount(80)
    await expect(search(page)).toBeFocused()
    await search(page).press("Escape")
    await expect(line).toBeFocused()
    expect(await range(page)).toEqual([3, 9, "backward"])
    await line.press("F2")
    await search(page).fill("zoe noel")
    await search(page).press("Enter")
    await expect(button(dialog, "Dániel")).toBeVisible()
    await expect(line).toBeFocused()
    expect(await range(page)).toEqual([3, 9, "backward"])
    await line.press("Control+z")
    await expect(button(dialog, "Daniel")).toBeVisible()
    await line.press("Control+y")
    await expect(button(dialog, "Dániel")).toBeVisible()
    await line.press("Control+s")
    await expect(dialog.getByText("Revision 2", { exact: true })).toBeVisible()
    expect((await read(page, 2)).scene.blocks[1].speaker).toBe("pilot93")
    await line.press("F2")
    await expect(rows.first()).toHaveAccessibleName("Dániel · pilot93 · Current speaker")
    await search(page).fill("Pilot 81")
    await search(page).press("Enter")
    await expect(button(dialog, "Pilot 81")).toBeVisible()
    expect(views).toContain("cues")
    expect(views).toContain("speakers")
    expect(views).not.toContain("full")
  })

  test("a late search, a failed search and retry never auto-create or replace the wrong cue", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await open(page)
    const dialog = writer(page)
    await expect(button(dialog, "Daniel")).toBeEnabled()
    const line = dialogue(page)
    await line.fill("A signal just came through.")
    let resume!: () => void
    const held = new Promise<void>((resolve) => {
      resume = resolve
    })
    let fail = true
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action === "scriptCharacters" && payload.view?.kind === "speakers") {
        if (payload.view.query === "pilot90") await held
        if (payload.view.query === "pilot91" && fail) {
          fail = false
          return route.abort()
        }
      }
      await route.continue()
    })
    await line.press("F2")
    const sent = page.waitForRequest(
      (r) => r.url().endsWith("/api/call") && r.postDataJSON().payload?.view?.query === "pilot90",
    )
    const field = search(page)
    await field.fill("pilot90")
    await sent
    await field.press("Enter")
    await field.fill("pilot91")
    await field.press("Enter")
    const retry = button(picker(page), "Try again")
    await expect(retry).toBeVisible()
    resume()
    const late = await (await sent).response()
    expect(late?.ok()).toBe(true)
    await late?.finished()
    await expect(retry).toBeVisible()
    await retry.click()
    await expect(picker(page).locator(".speaker-match").first()).toContainText("Pilot 91")
    await expect(field).toBeFocused()
    await field.press("Enter")
    await expect(button(dialog, "Pilot 91")).toBeVisible()
    await expect(line).toHaveValue("A signal just came through.")
    await line.press("End")
    await line.press("Enter")
    await expect(dialog.getByLabel("Dialogue 3", { exact: true })).toBeFocused()
    await expect(button(dialog, "Pilot 81")).toBeVisible()
  })
})

test.describe("paged assignments", () => {
  const [head, first, second] = script.split("\n").map((s) => JSON.parse(s))
  const extra = Array.from({ length: 94 }, (_, i) => ({
    ...second,
    id: "scene" + (i + 3),
    title: "Signal " + (i + 3),
    blocks: [{ id: "line" + (i + 3), kind: "dialogue", speaker: "dan", text: "Still out there?" }],
  }))
  test.use({
    pagedScript: [{ ...head, sceneCount: 96 }, first, second, ...extra]
      .map((v) => JSON.stringify(v))
      .join("\n"),
  })
  const desk = (page: Page) => page.getByRole("dialog", { name: "Scene assignments", exact: true })
  const ref = { id: "salt", revision: 1 }
  const assign = (page: Page, version: number, writer: string) =>
    api(page, "assignScenes", {
      ...ref,
      edit: { scenes: [{ id: "scene96", version }], writer, brief: "Keep the radio off camera." },
    })

  const due = (page: Page, ids: string[], writer: string, deadline: string) =>
    api(page, "assignScenes", {
      ...ref,
      edit: {
        scenes: ids.map((id) => ({ id, version: 0 })),
        writer,
        deadline,
        brief: "Private instructions",
      },
    })

  test("write checked scenes across pages and return to the same selection, scroll and manuscript", async ({
    page, signIn, browserName,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await expect(page.locator(".read-chapter")).toContainText("Is anyone still out there?")
    await button(page, "Scene assignments").click()
    const ui = desk(page)
    const launch = button(ui, "Write these scenes")
    const pick = (n: number) => ui.getByRole("checkbox", { name: "Selection · Signal " + n, exact: true })
    await ui.getByRole("searchbox").fill("Signal")
    await expect(ui.locator(".sk-page")).toContainText("1–40 / 95")
    await pick(3).press("Space")
    await button(ui, "Next page of matches").click()
    await pick(62).press("Space")
    await expect(ui.locator(".sa-selection")).toContainText("Outside this page 1")
    const list = ui.locator(".ax-rows")
    const y = await list.evaluate((el) => { el.scrollTop = 850; return el.scrollTop })
    expect(y).toBeGreaterThan(0)
    const reads: string[] = []
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/call")) return
      const { action, payload } = req.postDataJSON()
      if (["get", "openProject", "scriptScene"].includes(action)) reads.push(payload.sceneId ?? action)
    })
    await launch.click()
    const panel = writer(page)
    const bar = panel.locator(".sw-schedule")
    const line = panel.getByLabel("Dialogue 1", { exact: true })
    await expect(bar).toContainText("1 / 2")
    await expect(panel.locator(".sw-head")).toContainText("Signal 3")
    await expect(button(bar, "Previous scene")).toBeDisabled()
    expect(reads).toEqual(["scene3"])
    await line.fill("Come in, 東京. Are you there?")
    await line.press("Home")
    await line.press("Shift+ArrowRight")
    await line.press("Alt+PageDown")
    const prompt = page.getByRole("dialog", { name: "Unsaved changes", exact: true })
    await expect(prompt).toContainText("Signal 62")
    await button(prompt, "Keep editing").click()
    await expect(line).toHaveValue("Come in, 東京. Are you there?")
    await button(bar, "Next scene").click()
    await button(prompt, "Save changes").click()
    await expect(bar).toContainText("2 / 2")
    await expect(panel.locator(".sw-head")).toContainText("Signal 62")
    await expect(button(bar, "Next scene")).toBeDisabled()
    await expect(line).toHaveValue("Still out there?")
    expect(reads).toEqual(["scene3", "scene62"])
    if (process.env.PLOTEMA_PAGE_SHOTS) {
      await page.mouse.move(1, 1)
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/writing-" + browserName + ".png",
        animations: "disabled",
      })
    }
    await line.press("Alt+PageUp")
    await expect(bar).toContainText("1 / 2")
    await expect(line).toHaveValue("Come in, 東京. Are you there?")
    await expect(line).toBeFocused()
    await expect.poll(() => line.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 1])
    await button(panel, "Back · Scene assignments").click()
    await expect(ui.locator(".sk-page")).toContainText("41–80 / 95")
    await expect(ui.getByRole("searchbox")).toHaveValue("Signal")
    await expect(pick(62)).toBeChecked()
    await expect(ui.locator(".sa-selection")).toContainText("Outside this page 1")
    await expect(launch).toBeFocused()
    expect(Math.abs((await list.evaluate((el) => el.scrollTop)) - y)).toBeLessThan(2)
    await button(ui, "Close").click()
    await expect(page.locator(".read-chapter")).toContainText("Is anyone still out there?")
    expect((await api(page, "scriptScene", { ...ref, revision: 2, position: 2, sceneId: "scene3" }))
      .scene.blocks[0].text).toBe("Come in, 東京. Are you there?")
    await button(page, "Scene assignments").click()
    await expect(ui).toContainText("Salt Line · #2")
  })

  test("narrow calendar writing includes hidden matches and searches only the selected writing set", async ({
    page, signIn, browserName,
  }) => {
    await signIn(page, "admin")
    await due(page, Array.from({ length: 60 }, (_, i) => "scene" + (i + 3)), "Jamie", "2032-05-09")
    await due(page, ["scene71"], "River", "2032-05-10")
    await button(page, "Salt Line").click()
    await button(page, "Scene assignments").click()
    const ui = desk(page)
    await button(ui, "Open scenes by writer").click()
    await button(ui.locator(".ax-team"), "Jamie").click()
    await ui.getByRole("radio", { name: "Calendar" }).click()
    await expect(ui.locator(".sk-page")).toContainText("1–40 / 60")
    await ui.locator('[data-date="2032-05-09"]').click()
    await button(ui, "Next page of matches").click()
    await expect(ui.locator(".sk-page")).toContainText("41–60 / 60")
    await button(ui, "Write these scenes").click()
    const panel = writer(page)
    const bar = panel.locator(".sw-schedule")
    await expect(bar).toContainText("1 / 60")
    await expect(bar).toContainText("Jamie")
    await page.setViewportSize({ width: 390, height: 780 })
    await button(bar, "Selected scenes").click()
    const find = page.getByRole("dialog", { name: "Selected scenes · 60" })
    const filter = find.getByLabel("Filter scenes")
    await filter.fill("Signal 71")
    await expect(find.locator(".sw-set-list button")).toHaveCount(0)
    await filter.fill("Signal 62")
    await find.getByRole("button", { name: /Signal 62/ }).click()
    await expect(bar).toContainText("60 / 60")
    await expect(panel.locator(".sw-head")).toContainText("Signal 62")
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    if (process.env.PLOTEMA_PAGE_SHOTS) {
      await page.mouse.move(1, 1)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow-writing-" + browserName + ".png",
        animations: "disabled",
      })
    }
    await button(panel, "Back · Scene assignments").click()
    await expect(ui.locator(".sk-page")).toContainText("41–60 / 60")
    await expect(ui.locator(".adl-calendar")).toBeVisible()
    await expect(ui.locator(".ax-task").last()).toContainText("Signal 62")
    expect(await ui.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
  })

  test("changed assignments block both launching and stepping into an outdated scene", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Scene assignments").click()
    const ui = desk(page)
    await ui.getByRole("searchbox").fill("Signal 9")
    await expect(ui.locator(".ax-task")).toHaveCount(8)
    const pick = (n: number) => ui.getByRole("checkbox", { name: "Selection · Signal " + n, exact: true })
    await pick(96).press("Space")
    await pick(9).press("Space")
    const launch = button(ui, "Write these scenes")
    await assign(page, 0, "Jamie")
    await launch.click()
    await expect(ui.getByRole("alert")).toContainText("The schedule changed")
    await expect(launch).toBeDisabled()
    await button(ui, "Refresh").click()
    await expect(pick(96)).toBeChecked()
    await expect(ui.locator(".ax-task").last()).toContainText("Jamie")
    await launch.click()
    const panel = writer(page)
    await expect(panel.locator(".sw-head")).toContainText("Signal 9")
    await assign(page, 1, "River")
    await button(panel.locator(".sw-schedule"), "Next scene").click()
    const stale = page.getByRole("dialog", { name: "Write these scenes", exact: true })
    await expect(stale.getByRole("alert")).toContainText("The schedule changed")
    await button(stale, "Back · Scene assignments").click()
    await expect(ui.locator(".ax-task").last()).toContainText("River")
    await expect(pick(96)).toBeChecked()
    await launch.click()
    await button(writer(page).locator(".sw-schedule"), "Next scene").click()
    await expect(panel.locator(".sw-head")).toContainText("Signal 96")
    await expect(panel.locator(".sb-brief")).toContainText("Keep the radio off camera.")
  })

  test("calendar counts, writer totals and a filtered CSV cover more than the displayed page", async ({
    page,
    signIn,
    browserName,
  }) => {
    await signIn(page, "admin")
    await due(
      page,
      Array.from({ length: 60 }, (_, i) => "scene" + (i + 3)),
      "Jamie",
      "2032-05-09",
    )
    await due(page, ["scene96"], "JAMIE", "2032-08-14")
    await due(page, ["scene71"], "River", "2032-05-10")
    await button(page, "Salt Line").click()
    await expect(page.locator(".read-chapter")).toContainText("Is anyone still out there?")
    const requests: string[] = []
    page.on("request", (req) => {
      if (req.url().endsWith("/api/call")) requests.push(req.postDataJSON().action)
    })
    await button(page, "Scene assignments").click()
    const ui = desk(page)
    await ui.getByRole("searchbox").fill("Signal")
    // The opening scene is also named "A borrowed signal".
    await expect(ui.locator(".sk-page")).toContainText("1–40 / 95")
    await button(ui, "Open scenes by writer").click()
    const member = button(ui.locator(".ax-team"), "Jamie")
    await expect(member).toContainText("183 words")
    await expect(member.locator("strong")).toHaveText("61")
    await member.click()
    await expect(ui.locator(".sk-page")).toContainText("1–40 / 61")
    await ui.getByRole("radio", { name: "Calendar" }).click()
    await expect(ui.locator('[data-date="2032-05-09"] b')).toHaveText("60")
    await expect(ui.locator(".sk-page")).toContainText("1–40 / 60")
    if (process.env.PLOTEMA_PAGE_SHOTS) {
      await page.mouse.move(1, 1)
      await page.evaluate(() => document.fonts.ready)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/schedule-" + browserName + ".png",
        animations: "disabled",
      })
    }
    const csv = async () => {
      const file = page.waitForEvent("download")
      await button(ui, "Export schedule as CSV").click()
      return readFile(await (await file).path(), "utf8")
    }
    const month = await csv()
    expect(month.trim().split(/\r?\n/)).toHaveLength(61)
    expect(month).toContain("Signal 62")
    for (const hidden of ["Signal 71", "Signal 96", "Private instructions", "Still out there?"])
      expect(month).not.toContain(hidden)
    const pick = (n: number) =>
      ui.getByRole("checkbox", { name: "Selection · Signal " + n, exact: true }).press("Space")
    await pick(3)
    await button(ui, "Next page of matches").click()
    await pick(62)
    await button(ui, "Next deadline").click()
    await expect(ui.locator(".ax-task")).toHaveCount(1)
    await expect(ui.locator(".ax-task")).toContainText("Signal 96")
    await expect(ui.locator(".sa-selection")).toContainText("Outside this page 2")
    const checked = await csv()
    expect(checked.trim().split(/\r?\n/)).toHaveLength(3)
    expect(checked).toContain("Signal 3")
    expect(checked).toContain("Signal 62")
    expect(checked).not.toContain("Signal 96")
    await button(ui, "Set deadline").click()
    await button(ui, "Save changes").click()
    await expect(ui.locator('[data-date="2032-08-14"] b')).toHaveText("3")
    await expect(ui.locator(".ax-task")).toHaveCount(3)
    await button(ui.locator(".ax-rail"), "Back").click()
    await page.setViewportSize({ width: 390, height: 780 })
    await expect(ui.locator(".adl-calendar")).toBeVisible()
    await expect(ui.locator(".ax-task")).toHaveCount(3)
    expect(await ui.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await button(ui, "Previous deadline").click()
    await expect(ui.locator('[data-date="2032-05-09"] b')).toHaveText("58")
    await expect(ui.locator(".sk-page")).toContainText("1–40 / 58")
    expect(requests).not.toContain("get")
    expect(requests).not.toContain("openProject")
    expect(requests).not.toContain("scriptScene")
  })

  test("plan every filtered scene and recheck hidden capacity before confirming new dates", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await due(page, ["scene90", "scene91"], "Alex", "2028-02-25")
    await due(page, ["scene3"], "alex", "2028-02-25")
    await button(page, "Salt Line").click()
    await button(page, "Scene assignments").click()
    const ui = desk(page)
    await ui.getByRole("searchbox").fill("Signal 9")
    await expect(ui.locator(".ax-task")).toHaveCount(8)
    await ui.getByRole("radio", { name: "Calendar" }).click()
    await ui.locator('[data-date="2028-02-25"]').click()
    await expect(ui.locator(".ax-task")).toHaveCount(2)
    await button(ui, "Plan deadlines").click()
    const plan = page.getByRole("dialog", { name: "Plan deadlines", exact: true })
    const date = (key: string) => plan.locator('[data-scene="' + key + '"] time')
    await expect(date("scene90")).toHaveAttribute("datetime", "2028-02-28")
    await expect(date("scene91")).toHaveAttribute("datetime", "2028-02-29")
    await due(page, ["scene78"], "ALEX", "2028-02-28")
    await button(plan, "Save changes").click()
    await expect(plan.getByRole("alert")).toContainText("Another editor")
    await expect(button(plan, "Save changes")).toBeDisabled()
    const current = async () => (await api(page, "sceneBrief", { ...ref, sceneId: "scene90" })).assignment
    expect((await current()).deadline).toBe("2028-02-25")
    await button(plan, "Refresh").click()
    await expect(date("scene90")).toHaveAttribute("datetime", "2028-02-29")
    await expect(date("scene91")).toHaveAttribute("datetime", "2028-03-01")
    expect((await current()).version).toBe(1)
    await button(plan, "Save changes").click()
    await expect(ui.locator(".ax-saved")).toContainText("Assignments saved · 2")
    await expect(ui.locator('[data-date="2028-02-29"] b')).toHaveText("1")
    expect(await current()).toMatchObject({
      deadline: "2028-02-29",
      version: 2,
      brief: "Private instructions",
    })
    await button(ui, "Next deadline").click()
    await expect(ui.locator(".ax-task")).toContainText("Signal 91")
    await button(ui, "No deadline").click()
    await expect(ui.locator(".ax-task")).toHaveCount(6)
  })

  test("review concurrent edits before changing a selection across pages", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Scene assignments").click()
    const ui = desk(page)
    await expect(button(ui, "Filter · All scenes")).toBeVisible()
    await ui.getByRole("checkbox", { name: "Select this page" }).press("Space")
    await button(ui, "Next page of matches").click()
    await expect(ui.locator(".sk-page")).toContainText("41–80")
    await ui.getByRole("searchbox").fill("Signal 96")
    await ui.getByRole("checkbox", { name: "Selection · Signal 96" }).press("Space")
    await expect(ui.locator(".sa-selection")).toContainText("Outside this page 40")
    await button(ui, "Edit assignments").click()
    const field = ui.getByRole("textbox", { name: "Writing brief" })
    await field.fill("End on static.")
    await button(ui, "Assign to me").click()
    await assign(page, 0, "@alex")
    await button(ui, "Save changes").click()
    await expect(ui.getByRole("alert")).toContainText("Another editor changed")
    await expect(ui.locator(".ax-preview article").first()).toContainText("Signal 96")
    await expect(ui.locator(".ax-preview article").first()).toContainText("@alex")
    await expect(field).toHaveValue("End on static.")
    const { assignment } = await api(page, "sceneBrief", { ...ref, sceneId: "quay" })
    expect(assignment).toBeNull()
    await button(ui, "Save changes").click()
    await expect(ui.locator(".ax-saved")).toContainText("41")
    const task = ui.getByRole("button", { name: /Signal 96 End on static\. @kit/ })
    await expect(task).toContainText("@kit")
    await task.click()
    await button(ui, "Assignment history").click()
    const history = page.getByRole("dialog", { name: "Assignment history", exact: true })
    await expect(history.locator(".ah-compare")).toContainText("@alex")
    await expect(history.locator(".ah-item")).toBeVisible()
    await history.locator(".ah-item").focus()
    await expect(history.locator(".ah-item")).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(history).toHaveCount(0)
    await button(ui, "Cancel").click()
    await page.setViewportSize({ width: 390, height: 780 })
    await expect(task).toBeVisible()
    const dimensions = await ui.evaluate((node) => {
      const group = node.querySelector(".search-field__group")!
      const icon = group.querySelector("svg")!.getBoundingClientRect()
      const input = group.querySelector("input")!.getBoundingClientRect()
      return { overflow: node.scrollWidth - node.clientWidth, size: icon.width, gap: input.left - icon.right }
    })
    expect(dimensions.overflow).toBeLessThanOrEqual(1)
    expect(dimensions.size).toBeGreaterThanOrEqual(12)
    expect(dimensions.gap).toBeGreaterThanOrEqual(-1)
  })

  test("open a late scene by ID and edit its brief without losing unsaved dialogue", async ({
    page, browser, signIn,
  }) => {
    await signIn(page, "admin")
    await grant(page, "editor")
    await assign(page, 0, "@alex")
    const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
    try {
      await signIn(peer, "editor")
      await button(peer, "Writing inbox").click()
      await expect(peer.locator(".ib-entry")).toContainText("Signal 96")
      await button(peer, "Open in script").click()
      await button(peer, "Edit scene").click()
      const panel = writer(peer)
      const line = panel.getByLabel("Dialogue 1", { exact: true })
      await expect(line).toHaveValue("Still out there?")
      await line.fill("I hear you.")
      await expect(panel.locator(".sb-brief")).toContainText("Keep the radio off camera.")
      await button(panel, "Edit assignment").click()
      const ui = desk(peer)
      const brief = ui.getByRole("textbox", { name: "Writing brief" })
      await brief.fill("Leave room for an answer.")
      await button(ui, "Cancel").click()
      await expect(ui.getByRole("alert")).toContainText("Discard unsaved assignments?")
      await button(ui, "Keep editing").click()
      await button(ui, "Save changes").click()
      await expect(panel.locator(".sb-brief")).toContainText("Leave room for an answer.")
      await expect(line).toHaveValue("I hear you.")
      const { assignment } = await api(page, "sceneBrief", { ...ref, sceneId: "scene96" })
      expect(assignment).toMatchObject({ version: 2, writer: "@alex", brief: "Leave room for an answer." })
    } finally {
      await peer.close()
    }
  })
})

test("scene reservations protect an unsaved paged edit until a confirmed release", async ({
  page, browser, signIn,
}) => {
  await signIn(page, "admin")
  await grant(page, "editor")
  await open(page)
  const peer = await browser.newPage({ viewport: { width: 1360, height: 860 } })
  const owner = writer(page)
  const line = owner.getByLabel("Action 1", { exact: true })
  const dialog = (target: Page) => target.getByRole("dialog", { name: "Scene reservation", exact: true })
  try {
    await signIn(peer, "editor")
    await open(peer)
    await line.fill("Keep this change in the draft.")
    await button(writer(peer), "Reserve scene").click()
    await expect(dialog(peer)).toContainText("only you can save")
    await button(dialog(peer), "Reserve for 30 min").click()
    await expect(writer(peer).locator(".sr-hold")).toContainText("Reserved by you")
    await button(writer(peer), "Scene reservation").click()
    await button(dialog(peer), "Restart 30 min").click()
    await expect(dialog(peer)).toHaveCount(0)
    await page.bringToFront()
    await button(owner, "Save").click()
    await expect(owner.getByRole("alert")).toContainText("Another writer has reserved")
    await expect(line).toHaveValue("Keep this change in the draft.")
    const info = await api(page, "sceneReservation", { id: "salt", sceneId: "quay" })
    expect(info).toMatchObject({ revision: 1, current: { holder: "alex", mine: false, mayRelease: true } })
    await page.evaluate(() => window.dispatchEvent(new Event("focus")))
    await expect(owner.locator(".sr-hold")).toContainText("@alex")
    await button(owner, "Scene reservation").click()
    await expect(dialog(page).locator(".sr-history")).toContainText("Renewed")
    await button(dialog(page), "Release scene").click()
    await expect(dialog(page).getByRole("alert")).toContainText("unsaved edits")
    await button(dialog(page), "Cancel").click()
    await expect(button(dialog(page), "Release scene")).toBeVisible()
    await button(dialog(page), "Release scene").click()
    await page.setViewportSize({ width: 390, height: 780 })
    await expect(button(dialog(page), "Confirm")).toBeVisible()
    await expect(dialog(page)).toContainText("@alex")
    await expect.poll(() => dialog(page).evaluate((node) => node.scrollWidth - node.clientWidth)).toBeLessThanOrEqual(1)
    await page.setViewportSize({ width: 1440, height: 960 })
    await button(dialog(page), "Confirm").click()
    await expect(dialog(page)).toHaveCount(0)
    await expect(line).toHaveValue("Keep this change in the draft.")
    await button(owner, "Save").click()
    await expect(owner.getByText("Revision 2", { exact: true })).toBeVisible()
    const { scene } = await read(page, 2)
    expect(scene.blocks[0].text).toBe("Keep this change in the draft.")
    await button(owner, "Reserve scene").click()
    await expect(dialog(page).locator(".sr-history")).toContainText("Released · @kit")
  } finally {
    await peer.close()
  }
})

test("paged presence is opt-in, publishes no draft and leaves with the inspector", async ({
  page, signIn, browser,
}) => {
  await signIn(page, "admin")
  await grant(page, "editor")
  await open(page)
  const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  const updates: object[] = []
  peer.on("request", (request) => {
    if (!request.url().endsWith("/api/call") || request.method() !== "POST") return
    const { action, payload } = request.postDataJSON()
    if (action === "sceneActivity" && payload.update) updates.push(payload.update)
  })
  try {
    await signIn(peer, "editor")
    await open(peer)
    const view = writer(page)
    const editor = writer(peer)
    const share = editor.getByRole("checkbox", { name: "Share my current scene" })
    await view.getByRole("button", { name: /^In your scene(?: · \d+)?$/ }).click()
    await editor.getByRole("button", { name: /^In your scene(?: · \d+)?$/ }).click()
    await expect(share).not.toBeChecked()
    const draft = "Do not publish these notes."
    const line = editor.getByLabel("Action 1", { exact: true })
    await line.fill(draft)
    await expect(editor.locator(".sa-nearby")).toContainText("No other editors")
    await expect(view.locator(".sa-nearby")).toContainText("No other editors")
    expect(updates).toEqual([])
    await editor.getByText("Share my current scene", { exact: true }).click()
    await expect(share).toBeChecked()
    await expect(view.locator(".sa-nearby li")).toContainText("Alex Martin")
    await expect(view.locator(".sa-nearby li")).toContainText("@alex")
    expect(updates.length).toBeGreaterThan(0)
    for (const update of updates) {
      expect(update).toEqual({ tab: expect.any(String), sequence: expect.any(Number), scene: "quay" })
    }
    const status = await api(page, "sceneReservation", { id: "salt", sceneId: "quay" })
    expect(status.current).toBeNull()
    await button(editor, "Scene details").click()
    await expect(view.locator(".sa-nearby")).toContainText("No other editors")
    expect(updates.at(-1)).toMatchObject({ scene: null })
    await button(editor, "Scene details").click()
    await editor.getByRole("button", { name: /^In your scene(?: · \d+)?$/ }).click()
    await expect(share).not.toBeChecked()
    await expect(line).toHaveValue(draft)
    const { scene } = await read(page, 1)
    expect(scene.blocks[0].text).not.toBe(draft)
  } finally {
    await peer.close()
  }
})

test("shared paged cursors follow wrapping, hide draft offsets and never move a reader's selection", async ({
  page, browser, signIn,
}) => {
  await signIn(page, "admin")
  await grant(page, "editor")
  await open(page)
  const peer = await browser.newPage({ viewport: { width: 1360, height: 850 } })
  const updates: Record<string, unknown>[] = []
  peer.on("request", request => {
    if (!request.url().endsWith("/api/call") || request.method() !== "POST") return
    const { action, payload } = request.postDataJSON()
    if (action === "sceneActivity" && payload.update) updates.push(payload.update)
  })
  try {
    await signIn(peer, "editor")
    await open(peer)
    const view = writer(page)
    const editor = writer(peer)
    for (const pane of [view, editor]) {
      await pane.getByRole("button", { name: /^In your scene(?: · \d+)?$/ }).click()
      await pane.getByText("Share my current scene", { exact: true }).click()
      await expect(pane.getByRole("checkbox", { name: "Share my cursor" })).not.toBeChecked()
    }
    await editor.getByText("Share my cursor", { exact: true }).click()
    const target = view.locator("#scene-write-start")
    const line = editor.locator("#scene-write-start")
    const observer = view.locator("#scene-write-end")
    const move = (offset: number) => line.evaluate((el: HTMLTextAreaElement, at) => {
      el.focus()
      el.setSelectionRange(at, at)
    }, offset)
    await observer.evaluate((el: HTMLTextAreaElement) => {
      el.focus()
      el.setSelectionRange(1, 4)
    })
    await move(4)
    const marker = view.locator(".sa-caret")
    const tag = view.locator(".sa-tags")
    await expect(tag).toHaveText("@alex")
    await expect(marker).toBeVisible()
    const first = (await marker.boundingBox())!
    expect(first.x).toBeGreaterThan((await target.boundingBox())!.x)
    await move(84)
    await expect.poll(() => marker.evaluate(el => el.getBoundingClientRect().top)).toBeGreaterThan(first.y + 10)
    expect(updates.at(-1)?.cursor).toEqual({ revision: 1, line: "start", offset: 84 })
    await expect(observer).toBeFocused()
    expect(await observer.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([1,4])
    const jump = button(view, "Alex Martin · Line 1")
    await expect(jump).toBeVisible()
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/shared.png", animations: "disabled" })
    await page.setViewportSize({width: 1030, height: 810})
    await expect.poll(async () => {
      const area = (await target.boundingBox())!
      const mark = (await marker.boundingBox())!
      return mark.x >= area.x && mark.x <= area.x + area.width && mark.y > area.y &&
        mark.y + mark.height <= area.y + area.height + 1
    }).toBe(true)
    await jump.click()
    await expect(target).toBeFocused()
    const draft = "An unsaved private revision."
    await line.fill(draft)
    await expect(marker).toHaveCount(0)
    await expect(tag).toHaveText("@alex")
    expect(updates.at(-1)?.cursor).toEqual({revision: 1, line: "start"})
    expect(JSON.stringify(updates)).not.toContain(draft)
    await line.press("End")
    await line.press("Enter")
    await expect(tag).toHaveCount(0)
    expect(updates.at(-1)).not.toHaveProperty("cursor")
    await editor.locator("#scene-write-radio").focus()
    await expect(marker).toBeVisible()
    await editor.getByText("Share my current scene", { exact: true }).click()
    await expect(tag).toHaveCount(0)
    await editor.getByText("Share my current scene", { exact: true }).click()
    await expect(editor.getByRole("checkbox", { name: "Share my cursor" })).not.toBeChecked()
    await expect(line).toHaveValue(draft)
    await editor.getByText("Share my cursor", {exact: true}).click()
    await editor.locator("#scene-write-radio").focus()
    const next = button(view, "Alex Martin · Line 2")
    await next.focus()
    await page.setViewportSize({width: 390, height: 780})
    await expect(next).toBeVisible()
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/narrow.png", animations: "disabled" })
    await next.click()
    await expect(view.locator(".sa-nearby")).toHaveCount(0)
    await expect(view.locator("#scene-write-radio")).toBeFocused()
    await expect(view.locator("#scene-write-radio")).toBeInViewport()
    expect((await read(page, 1)).scene.blocks).toHaveLength(3)
  } finally {
    await peer.close()
  }
})

test.describe("paged cursors across virtual rows", () => {
  const [header, quay, deck] = script.split("\n").map(row => JSON.parse(row))
  quay.blocks = Array.from({length: 512}, (_,i) => ({
    id: "beat" + i, kind: "action", speaker: "", text: "Watch " + (i+1) + ". Rain rattles the window."
  }))
  test.use({ pagedScript: [header, quay, deck].map(row => JSON.stringify(row)).join("\n") })

  test("jump to a shared offscreen paragraph and remove its marker on revocation", async ({
    page, browser, signIn,
  }) => {
    await signIn(page, "admin")
    await grant(page, "editor")
    const peer = await browser.newPage({ viewport: {width: 1360, height: 850} })
    try {
      await signIn(peer, "editor")
      await open(peer)
      const editor = writer(peer)
      const start = editor.locator("#scene-write-beat0")
      const end = editor.locator("#scene-write-beat511")
      const draft = "An earlier, unsent line."
      await start.fill(draft)
      await expect(end).toHaveCount(0)
      await editor.getByRole("button", { name: /^In your scene(?: · \d+)?$/ }).click()
      await api(page, "sceneActivity", {
        id: "salt", update: {
          scene: "quay", tab: "other", sequence: 1,
          cursor: {revision: 1, line: "beat511", offset: 7}
        }
      })
      await editor.getByText("Share my current scene", {exact:true}).click()
      await button(editor, "Kit Allen · Line 512").click()
      await expect(end).toBeFocused()
      await expect(end).toBeInViewport()
      await expect(editor.locator(".sa-caret")).toBeInViewport()
      await expect(editor.locator(".sa-tags")).toHaveText("@kit")
      await grant(page, "editor", false)
      await expect(editor.locator(".sa-tags")).toHaveCount(0)
      await expect(editor.locator(".sa-nearby li")).toHaveCount(0)
      await expect(end).toBeFocused()
      await peer.keyboard.press("Control+z")
      await expect(start).toHaveValue("Watch 1. Rain rattles the window.")
      await button(editor, "Redo").click()
      // Redo restores the position held just before Undo. Scroll the virtual
      // first row back into view to inspect the restored text.
      await expect(editor.locator(".sw-foot")).toContainText("Line 512 / 512")
      await editor.locator(".page-scroll").evaluate(el => el.scrollTo(0, 0))
      await expect(start).toHaveValue(draft)
    } finally {
      await peer.close()
    }
  })
})

test("following a saved scene integrates separate lines, preserves undo and never publishes a draft", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  await grant(page, "editor")
  await open(page)
  const peer = await browser.newPage()
  const calls: { action: string; payload: Record<string, unknown> }[] = []
  page.on("request", (request) => {
    if (request.url().endsWith("/api/call") && request.method() === "POST") calls.push(request.postDataJSON())
  })
  try {
    await signIn(peer, "editor")
    await open(peer)
    const view = writer(page)
    const toggle = button(view, "Follow saved changes")
    await expect(toggle).toHaveAttribute("aria-pressed", "false")
    expect(calls.some((call) => call.action === "scriptSceneChanges")).toBe(false)
    await toggle.click()
    const draft = view.locator("#scene-write-end")
    const theirs = view.locator("#scene-write-radio")
    await draft.fill("Local lanterns.")
    await draft.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(3, 9, "backward"))
    const rowTop = await draft.evaluate((el) => el.getBoundingClientRect().top)
    const line = writer(peer).locator("#scene-write-radio")
    await line.fill("Does the light still work?")
    await line.press("Control+s")
    await expect(theirs).toHaveValue("Does the light still work?")
    await expect(view.locator(".sw-follow-status")).toContainText("#2 · Alex Martin")
    expect(Math.abs((await draft.evaluate((el) => el.getBoundingClientRect().top)) - rowTop)).toBeLessThan(1)
    await expect(draft).toBeFocused()
    expect(
      await draft.evaluate((el: HTMLTextAreaElement) => [
        el.selectionStart,
        el.selectionEnd,
        el.selectionDirection,
      ]),
    ).toEqual([3, 9, "backward"])
    await draft.press("Control+z")
    await expect(draft).toHaveValue("A voice answers through the static.")
    await expect(theirs).toHaveValue("Does the light still work?")
    await draft.press("Control+Shift+z")
    await expect(draft).toHaveValue("Local lanterns.")
    const polls = calls.filter((row) => row.action === "scriptSceneChanges")
    expect(polls.length).toBeGreaterThan(0)
    for (const poll of polls)
      expect(Object.keys(poll.payload).sort()).toEqual(["id", "position", "revision", "sceneId"])
    expect(calls.some((row) => row.action === "sceneActivity" && row.payload.update)).toBe(false)
    expect(JSON.stringify(calls)).not.toContain("Local lanterns.")
    if (process.env.PLOTEMA_PAGE_SHOTS)
      await page.screenshot({
        path: process.env.PLOTEMA_PAGE_SHOTS + "/following.png",
        animations: "disabled",
      })
    await button(view.locator(".sw-follow-status"), "Changes").click()
    const diff = page.locator(".sw-saved-diff")
    await expect(diff).toContainText("Is anyone still out there?")
    await expect(diff).toContainText("Does the light still work?")
    await page.keyboard.press("Escape")
    await expect(diff).toHaveCount(0)
    await button(view, "Save").click()
    await expect(view.getByText("Revision 3", { exact: true })).toBeVisible()
    const { scene } = await read(page, 3)
    expect(scene.blocks[1].text).toBe("Does the light still work?")
    expect(scene.blocks[1].meta.voice).toBe("pickup")
    expect(scene.blocks[2].text).toBe("Local lanterns.")
  } finally {
    await peer.close()
  }
})

test("following a scene holds same-line changes and compares the newest revision before saving", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const view = writer(page)
  await button(view, "Follow saved changes").click()
  const line = view.locator("#scene-write-radio")
  await line.fill("Local question")
  const change = (revision: number, text: string) =>
    api(page, "saveParagraph", { ...location, revision, lineId: "radio", text })
  await change(1, "Someone else replies.")
  const review = button(view, "Review changes")
  await expect(review).toBeVisible()
  await expect(line).toBeFocused()
  await expect(line).toHaveValue("Local question")
  await change(2, "A newer reply.")
  await page.setViewportSize({ width: 390, height: 812 })
  await expect(review).toBeInViewport({ ratio: 1 })
  expect(
    await view.locator(".sw-head").evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({ path: process.env.PLOTEMA_PAGE_SHOTS + "/held.png", animations: "disabled" })
  await review.click()
  const comparison = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(comparison).toContainText("A newer reply.")
  await expect(comparison).not.toContainText("Someone else replies.")
  await expect(button(comparison, "Keep editing")).toBeDisabled()
  await button(comparison, "Cancel").click()
  await expect(line).toHaveValue("Local question")
  await line.press("Control+s")
  await expect(comparison).toBeVisible()
  await button(comparison, "Keep mine").click()
  await button(comparison, "Keep editing").click()
  await expect(review).toHaveCount(0)
  await button(view, "Save").click()
  await expect(view.locator(".sw-state")).toContainText("Saved")
  expect((await read(page, 4)).scene.blocks[1].text).toBe("Local question")
})

test("a delayed scene follow response cannot replace typing or outlive a stopped subscription", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const view = writer(page)
  const toggle = button(view, "Follow saved changes")
  const draft = view.locator("#scene-write-end")
  let unblock!: () => void
  const waiting = new Promise<void>((resolve) => {
    unblock = resolve
  })
  let seen!: () => void
  const requested = new Promise<void>((resolve) => {
    seen = resolve
  })
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "scriptSceneChanges") return route.continue()
    const response = await route.fetch()
    seen()
    await waiting
    await route.fulfill({ response })
  })
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "end", text: "A distant ship." })
  await toggle.click()
  await requested
  await draft.fill("The harbour falls silent.")
  await toggle.click()
  const finished = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/call") &&
      response.request().postDataJSON().action === "scriptSceneChanges",
  )
  unblock()
  await finished
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  await expect(view.getByText("Revision 1", { exact: true })).toBeVisible()
  await expect(draft).toHaveValue("The harbour falls silent.")
  await toggle.click()
  await expect(button(view, "Review changes")).toBeVisible()
  await expect(draft).toHaveValue("The harbour falls silent.")
})

test("following a scene detects revoked access and recovers only the author's unsaved fields", async ({
  page,
  browser,
  signIn,
}) => {
  await signIn(page, "admin")
  await grant(page, "editor")
  const peer = await browser.newPage()
  try {
    await signIn(peer, "editor")
    await open(peer)
    const view = writer(peer)
    await button(view, "Follow saved changes").click()
    const draft = view.locator("#scene-write-end")
    await draft.fill("My private ending.")
    await api(page, "saveParagraph", {
      ...location,
      revision: 1,
      lineId: "radio",
      text: "Revised by another writer.",
    })
    await expect(view.locator("#scene-write-radio")).toHaveValue("Revised by another writer.")
    await grant(page, "editor", false)
    const backup = button(peer, "Download draft")
    await expect(backup).toBeVisible()
    await expect(view).toHaveCount(0)
    const file = peer.waitForEvent("download")
    await backup.click()
    const raw = await readFile(await (await file).path(), "utf8")
    expect(JSON.parse(raw)).toMatchObject({
      revision: 2,
      sceneId: "quay",
      changes: [{ id: "end", line: 3, text: "My private ending." }],
    })
    expect(raw).not.toContain("Revised by another writer.")
    expect(raw).not.toContain("Keep the radio off camera.")
    expect((await read(page, 2)).scene.blocks[2].text).toBe("A voice answers through the static.")
  } finally {
    await peer.close()
  }
})

test("following a scene recovers after a failed read and protects a focused clean paragraph", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const view = writer(page)
  let offline = true
  await page.route("**/api/call", (route) =>
    offline && route.request().postDataJSON().action === "scriptSceneChanges"
      ? route.abort()
      : route.continue(),
  )
  await button(view, "Follow saved changes").click()
  await expect(view.locator(".sw-follow-status")).toContainText("Retrying")
  const line = view.locator("#scene-write-radio")
  await line.focus()
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "Reconnected." })
  offline = false
  await page.evaluate(() => window.dispatchEvent(new Event("online")))
  await expect(button(view, "Review changes")).toBeVisible()
  await expect(line).toHaveValue("Is anyone still out there?")
  await expect(line).toBeFocused()
  await button(view, "Review changes").click()
  const comparison = page.getByRole("dialog", { name: "Merge changes", exact: true })
  await expect(comparison.locator(".sw-saved-diff")).toContainText("Reconnected.")
  await button(comparison, "Keep editing").click()
  await expect(line).toHaveValue("Reconnected.")
  await expect(button(view, "Save")).toBeDisabled()
  await button(view, "Read script").click()
  await expect(page.locator(".read-chapter")).toContainText("Reconnected.")
})

test("following a scene holds the writing position through reflow and flags a changed branch", async ({
  page,
  signIn,
}) => {
  await page.setViewportSize({ width: 960, height: 480 })
  await signIn(page, "admin")
  await open(page)
  const view = writer(page)
  await button(view, "Follow saved changes").click()
  const draft = view.locator("#scene-write-end")
  await draft.fill("The lamps flicker.")
  await expect(draft).toBeInViewport()
  const top = await draft.evaluate((el) => el.getBoundingClientRect().top)
  const text = "A small boat passes through the fog. ".repeat(35).trim()
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "start", text })
  await expect(view.locator("#scene-write-start")).toHaveValue(text)
  await expect(draft).toBeFocused()
  await expect(draft).toBeInViewport({ ratio: 1 })
  expect(Math.abs((await draft.evaluate((el) => el.getBoundingClientRect().top)) - top)).toBeLessThan(2)
  await api(page, "saveScriptChoice", {
    ...location,
    revision: 2,
    change: {
      kind: "update",
      id: "board",
      index: 0,
      fields: { label: "Leave by boat", target: "deck", condition: "", effect: "" },
    },
  })
  await button(view, "Review changes").click()
  const diff = page.locator(".sw-saved-diff")
  await expect(diff).toContainText("Take the ferry")
  await expect(diff).toContainText("Leave by boat")
  await expect(draft).toHaveValue("The lamps flicker.")
})

test("following a scene keeps translated conflict actions inside the comparison on narrow screens", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await page.evaluate(() =>
    localStorage.setItem("preferences", JSON.stringify({ language: "fr", theme: "light" })),
  )
  await page.reload()
  await button(page, "Salt Line").click()
  await button(page, "Modifier la scène").click()
  await button(page, "Suivre les modifications enregistrées").click()
  const line = page.locator("#scene-write-radio")
  await line.fill("Are we clear?")
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "A low voice." })
  await page.setViewportSize({ width: 390, height: 812 })
  await page.locator(".sw-follow-status button").click()
  const dialog = page.locator(".sw-compare")
  await expect(dialog.locator(".sw-original")).toContainText("Is anyone still out there?")
  await expect(dialog.getByText(/A low voice\./)).toHaveCount(1)
  for (const width of [390, 320]) {
    await page.setViewportSize({ width, height: 680 })
    await page.evaluate(() => document.fonts.ready)
    const overflow = await dialog.evaluate((panel) => {
      const body = panel.querySelector(".modal__body")!
      const actions = Array.from(panel.querySelectorAll("section button"))
      return Math.max(
        body.scrollWidth - body.clientWidth,
        ...actions.map((action) => {
          const card = action.parentElement!.getBoundingClientRect()
          const rect = action.getBoundingClientRect()
          return Math.max(card.left - rect.left, rect.right - card.right)
        }),
      )
    })
    expect(overflow).toBeLessThanOrEqual(1)
  }
  await button(dialog, "Garder la dernière version").click()
  await button(dialog, "Continuer à modifier").click()
  await expect(line).toHaveValue("A low voice.")
})

test("following a missing scene stops checking and leaves the draft available for export", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  await open(page)
  const view = writer(page)
  const line = view.locator("#scene-write-radio")
  await line.fill("Do you copy?")
  await page.route("**/api/call", (route) =>
    route.request().postDataJSON().action === "scriptSceneChanges"
      ? route.fulfill({ status: 404, json: { code: "not_found" } })
      : route.continue(),
  )
  const toggle = button(view, "Follow saved changes")
  await toggle.click()
  await expect(view.getByRole("alert")).toContainText("Project or revision not found.")
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  await expect(view.locator(".sw-follow-status")).toHaveCount(0)
  await expect(line).toHaveValue("Do you copy?")
  const file = page.waitForEvent("download")
  await button(view.getByRole("alert"), "Export").click()
  expect(await readFile(await (await file).path(), "utf8")).toContain("Do you copy?")
})

for (const stage of ["save", "receipt"] as const) {
  test("a forbidden scene " + stage + " immediately protects changes in both writing panes", async ({
    page, browser, signIn,
  }) => {
    await signIn(page, "admin")
    await grant(page, "editor")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      await open(peer)
      const view = writer(peer)
      const line = view.locator("#scene-write-radio")
      await line.fill("I can hear you.")
      await line.press("Control+Backslash")
      const chooser = peer.getByRole("dialog", { name: "Add a reference" })
      await chooser.getByRole("searchbox").fill("On deck")
      await chooser.locator(".sw-ref-results button").filter({ hasText: "On deck" }).first().click()
      const heading = view.locator(".sw-reference .rsheet-heading textarea")
      await heading.fill("EXT. FERRY - DAWN")
      await heading.press("Control+Backslash")
      await expect(heading).toHaveCount(0)
      if (stage === "receipt") {
        await peer.route("**/api/call", (route) =>
          route.request().postDataJSON().action === "saveScriptScene" ? route.abort() : route.continue(),
        )
      }
      const action = stage === "save" ? "saveScriptScene" : "checkScriptSceneSave"
      const rejected = peer.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === action,
      )
      await grant(page, "editor", false)
      await line.press("Control+s")
      expect((await rejected).status()).toBe(403)
      await expect(view).toHaveCount(0)
      const download = peer.waitForEvent("download")
      await button(peer, "Download draft").click()
      const patch = JSON.parse(await readFile(await (await download).path(), "utf8"))
      expect(patch).toEqual({
        ...location, revision: 1, fields: {}, removed: [],
        changes: [{ id: "radio", line: 2, text: "I can hear you." }],
        companion: {
          id: "salt", sceneId: "deck", position: 1, revision: 1,
          fields: { heading: "EXT. FERRY - DAWN" }, changes: [], removed: [],
        },
      })
      expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
      const { version } = await api(page, "projectAccess", { id: "salt" })
      await api(page, "updateProjectAccess", {
        id: "salt", owner: users.admin.username, version,
        members: [{ username: users.editor.username, access: "reviewer" }],
      })
      await button(peer, "Edit scene").click()
      await expect(peer.getByRole("alert")).toContainText("You no longer have permission")
      await expect(view).toHaveCount(0)
      await grant(page, "editor")
      await peer.unroute("**/api/call")
      await button(peer, "Edit scene").click()
      await expect(line).toHaveValue("I can hear you.")
      await expect(heading).toHaveValue("EXT. FERRY - DAWN")
      if (stage === "receipt") {
        await expect(view.locator(".sw-state")).toHaveText("Unconfirmed")
        await button(view, "Check save").click()
      }
      await expect(view.locator(".sw-state")).toHaveText("Unsaved changes")
      expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
      await line.press("Control+s")
      await expect(view.locator(".sw-state")).toHaveText("Saved")
      expect((await read(page, 2)).scene.blocks[1].text).toBe("I can hear you.")
      const deck = await api(page, "scriptScene", { id: "salt", sceneId: "deck", position: 1, revision: 2 })
      expect(deck.scene.heading).toBe("EXT. FERRY - DAWN")
    } finally {
      await peer.close()
    }
  })
}

test("the recovery title wraps clear of the close button", async ({ page, browser, signIn }) => {
  await signIn(page, "admin")
  await setEditorAccess(page, true)
  const peer = await browser.newPage()
  try {
    await signIn(peer, "editor")
    await open(peer)
    const input = writer(peer).locator("#scene-write-radio")
    await input.fill("Seaward.")
    await setEditorAccess(page, false)
    await input.press("Control+s")
    await expect(button(peer, "Download draft")).toBeVisible()
    const dialog = peer.getByRole("dialog")
    for (const width of [320, 360, 375, 390, 412, 480, 640]) {
      await peer.setViewportSize({ width, height: 800 })
      // Overflow checks miss a line wrapping beneath the absolute close button.
      const clear = await dialog.evaluate((node) => {
        const close = node.querySelector('button[aria-label="Close"]')!.getBoundingClientRect()
        const text = document.createRange()
        text.selectNodeContents(node.querySelector(".modal__heading")!)
        const lines = Array.from(text.getClientRects())
        return lines.length > 0 && lines.every((line) =>
          line.top >= close.bottom || line.bottom <= close.top || line.right + 4 <= close.left)
      })
      expect(clear, "Close overlaps the heading at width " + width).toBe(true)
    }
  } finally {
    await peer.close()
  }
})

test("Escape returns from a toolbar tooltip to the selected passage", async ({ page, signIn }) => {
  await signIn(page, "admin")
  await open(page)
  const dialog = writer(page)
  const input = dialog.getByLabel("Action 1", { exact: true })
  const toolbar = dialog.getByRole("toolbar", { name: "Script toolbar" })
  await input.focus()
  await input.evaluate((field: HTMLTextAreaElement) => field.setSelectionRange(3, 10, "backward"))
  await input.press("Alt+F10")
  await expect(button(toolbar, "Paragraph type · Action")).toBeFocused()
  await page.keyboard.press("End")
  await expect(toolbar.getByRole("button").last()).toBeFocused()
  await expect(page.getByRole("tooltip")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(input).toBeFocused()
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  expect(await input.evaluate((field: HTMLTextAreaElement) =>
    [field.selectionStart, field.selectionEnd, field.selectionDirection])).toEqual([3, 10, "backward"])
})

for (const mode of ["reader", "scene", "paragraph"] as const) {
  test("revocation recovers unsent replies separately from edits in the " + mode, async ({
    page, browser, signIn,
  }) => {
    const actor = mode === "reader" ? "reviewer" : "editor"
    await signIn(page, "admin")
    await grant(page, actor)
    await api(page, "reviewCreate", {
      id: "salt",
      requestId: crypto.randomUUID(),
      body: "A private question about the radio.",
      priority: "normal",
      author: "Kit",
      anchor: { revision: 1, position: 0, sceneId: "quay", targetId: "radio", kind: "block" },
    })
    const reader = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    try {
      await signIn(reader, actor)
      await button(reader, "Salt Line").click()
      await button(reader, "Comments").click()
      const notes = reader.locator(".review-panel")
      await notes.locator(".note-card").filter({ hasText: "private question" }).click()
      const mine = "Let the actor take an extra breath."
      await notes.getByRole("textbox", { name: "Reply", exact: true }).fill(mine)
      await button(reader, "Read script").click()
      await expect(reader.locator(".script-browser")).toBeVisible()
      const wording = "Hold until the street is clear."
      if (mode === "scene") {
        await button(reader, "Edit scene").click()
        await writer(reader).getByLabel("Dialogue 2", { exact: true }).fill(wording)
      } else if (mode === "paragraph") {
        await button(reader.locator(".read-chapter"), "Edit paragraph · 2").click()
        await reader.getByRole("dialog", { name: "Edit paragraph", exact: true }).getByRole("textbox").fill(wording)
      }
      await grant(page, actor, false)
      await reader.bringToFront()
      await reader.evaluate(() => document.dispatchEvent(new Event("visibilitychange")))
      const file = async (label: string) => {
        await expect(button(reader, label)).toBeVisible()
        const download = reader.waitForEvent("download")
        await button(reader, label).click()
        return readFile(await (await download).path(), "utf8")
      }
      expect(await file("Download unsent comments")).toBe("Reply #1\n" + mine)
      if (mode !== "reader") {
        const edits = await file("Download draft")
        expect(JSON.parse(edits).changes).toEqual([
          { id: "radio", text: wording, ...(mode === "scene" ? { line: 2 } : {}) },
        ])
        expect(edits).not.toMatch(/Is anyone|private question|extra breath/)
        if (mode === "scene") {
          await grant(page, actor)
          await button(reader, "Edit scene").click()
          await expect(writer(reader).getByLabel("Dialogue 2", { exact: true })).toHaveValue(wording)
        }
      }
      if (mode !== "scene") {
        await expect(reader.locator(".script-browser")).toHaveCount(0)
        await expect(button(reader, "Salt Line")).toHaveCount(0)
      }
      expect((await api(page, "reviewList", { id: "salt" })).threads[0].events).toHaveLength(1)
      expect((await read(page, 1)).scene.blocks[1].text).toBe("Is anyone still out there?")
    } finally {
      await reader.close()
    }
  })
}

test.describe("paged group map", () => {
  const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
  const levels = Array.from({ length: 64 }, (_, n) => ({
    ...deck,
    id: "mooring" + n,
    title: "Mooring " + (n + 1),
  }))
  const long = "Stay on the pier. ".repeat(20)
  quay.choices = Array.from({ length: 20 }, (_, n) => ({
    ...quay.choices[0],
    id: "route" + n,
    label: n === 19 ? long : "Route " + (n + 1),
  }))
  levels.at(-1)!.choices = [{ ...quay.choices[0], id: "crossing", target: quay.id, label: "Go back" }]
  header.sceneCount = levels.length + 2
  header.project.outline = [
    {
      type: "group",
      id: "arrival",
      kind: "act",
      title: "Arrival",
      summary: "",
      children: [{ type: "scene", id: quay.id }],
    },
    {
      type: "group",
      id: "ship",
      kind: "act",
      title: "Boarding",
      summary: "",
      children: [{ type: "scene", id: deck.id }],
    },
    { type: "group", id: "empty", kind: "chapter", title: "Interlude", summary: "", children: [] },
    ...levels.map((s) => ({ type: "scene", id: s.id })),
  ]
  test.use({ pagedScript: [header, quay, deck, ...levels].map((row) => JSON.stringify(row)).join("\n") })

  test("jump between outline pages, follow a crossing and find the current scene on the group map", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await page.setViewportSize({ width: 320, height: 760 })
    const requests: string[] = []
    page.on("request", (req) => {
      if (req.url().endsWith("/api/call")) requests.push(req.postDataJSON().action)
    })
    await button(map, "Group view").press("Enter")
    const scope = map.locator(".script-map-scope")
    await expect(scope).toContainText("1–32 / 67")
    for (const selector of ["header", ".script-map-scope", ".graph-tools"]) {
      expect(
        await map.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth),
      ).toBeLessThanOrEqual(1)
    }
    await button(map, "Map scope · 1–32 / 67").click()
    const list = page.getByRole("dialog", { name: "Map scope", exact: true })
    await list.locator(".graph-option").filter({ hasText: "Interlude" }).click()
    await expect(scope).toContainText("Interlude")
    await expect(map.locator(".graph-empty")).toBeVisible()
    await button(map, "Back").click()
    await button(map, "Map scope · 1–32 / 67").click()
    const jump = list.getByRole("textbox", { name: "Page" })
    await jump.fill("3")
    await jump.press("Enter")
    await expect(scope).toContainText("65–67 / 67")
    await button(map, "Cross-group links Incoming 0 Outgoing 1").click()
    const route = page.locator(".graph-link-option")
    await expect(route).toContainText("Mooring 64")
    await expect(route).toContainText("A borrowed signal")
    await route.locator(".graph-option").click()
    await expect(scope).toContainText("66 Mooring 64")
    await button(map, "Group view").click()
    await expect(scope).toContainText("65–67 / 67")
    await expect(map.locator(".graph-node.current")).toHaveAttribute("data-scene", "mooring63")
    const card = map.locator(".graph-node.current")
    await expect(card.locator(".graph-end")).toHaveCount(0)
    await expect(card.locator(".graph-more small")).toHaveText("1")
    await card.locator(".graph-more").click()
    await expect(route).toHaveCount(1)
    await expect(route).toContainText("Go back")
    await page.keyboard.press("Escape")
    await expect(route).toHaveCount(0)
    await button(map, "Previous page").click()
    await expect(scope).toContainText("33–64 / 67")
    await button(map, "Back").press("Enter")
    await expect(scope).toContainText("65–67 / 67")
    expect(requests).toContain("scriptMapScope")
    expect(requests).not.toContain("scriptScene")
    expect(requests).not.toContain("get")
    await button(map, "Close").click()
    expect((await read(page, 1)).scene.choices).toEqual(quay.choices)
  })

  test("keep a traced incoming route and open its source alongside the draft", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await button(map, "Group view").click()
    await button(map, "Connections · Arrival → Boarding · 20").click()
    const list = page.getByRole("dialog", { name: "Connections", exact: true })
    const field = list.getByRole("textbox", { name: "Page" })
    await field.fill("2")
    await field.press("Enter")
    await button(list.locator(".graph-link-option").filter({ hasText: "Route 19" }), "Open · 02 On deck").click()
    await button(map, "Edit · On deck").click()
    const editor = writer(page)
    const rail = editor.locator(".sw-routes")
    await expect(rail).toContainText("17–20 / 20")
    const marked = rail.locator('[aria-current="true"]')
    await expect(marked).toContainText("Incoming")
    await expect(marked).toContainText("Route 19")
    await expect(marked).toBeInViewport({ ratio: 0.96 })
    const notes = editor.getByLabel("Notes", { exact: true })
    await notes.fill("Hold until the ship clears the channel.")
    await marked.press("Enter")
    const other = editor.getByRole("complementary", { name: "References" })
    await expect(other.locator(".ref-heading h2")).toHaveText("A borrowed signal")
    const action = other.locator(".rsheet-line textarea").first()
    await action.fill("A shadow crosses the wharf.")
    await action.press("Control+s")
    await expect(editor.getByText("Revision 2", { exact: true })).toBeVisible()
    await button(editor, "Back · Story map").click()
    await expect(map.locator(".graph-trace")).toContainText("Route 19")
    await expect(map.locator(".script-map-scope")).toContainText("17–20 / 20")
    await expect(map.locator(".graph-node.current")).toHaveAttribute("data-scene", "deck")
    const source = (await read(page, 2)).scene
    expect(source.blocks[0].text).toBe("A shadow crosses the wharf.")
    expect(source.choices).toEqual(quay.choices)
    const peer = await api(page, "scriptScene", { id: "salt", position: 1, sceneId: "deck", revision: 2 })
    expect(peer.scene.notes).toBe("Hold until the ship clears the channel.")
  })

  test("a slow route change never takes focus away from a newer edit", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await open(page)
    const editor = writer(page)
    await button(editor, "Direct connections").click()
    const rail = editor.locator(".sw-routes")
    await expect(rail).toContainText("1–16 / 21")
    const release = Promise.withResolvers<void>()
    const loading = Promise.withResolvers<void>()
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action === "scriptMap" && payload.offset === 16) {
        loading.resolve()
        await release.promise
      }
      await route.continue()
    })
    const line = editor.getByLabel("Dialogue 2", { exact: true })
    try {
      await button(rail, "Next page").click()
      await loading.promise
      await line.click()
      await line.press("End")
      await page.keyboard.type(" One more call.")
    } finally {
      release.resolve()
    }
    await expect(rail).toContainText("17–21 / 21")
    await expect(line).toBeFocused()
    await expect(line).toHaveValue("Is anyone still out there? One more call.")
  })

  test("browse direct connections during a draft, including a narrow writer and local choice changes", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await open(page)
    const editor = writer(page)
    const routes = button(editor, "Direct connections")
    await routes.click()
    const rail = editor.locator(".sw-routes")
    await expect(rail).toContainText("1–16 / 21")
    const requests: string[] = []
    page.on("request", (req) => {
      if (req.url().endsWith("/api/call")) requests.push(req.postDataJSON().action)
    })
    const prompt = editor.locator("#scene-choice-route0")
    await prompt.fill("Stay here tonight.")
    await expect(rail.locator(".sw-route-list button").first()).toContainText("Stay here tonight.")
    expect(requests).not.toContain("scriptMap")
    await button(rail, "Next page").press("Enter")
    await expect(rail).toContainText("17–21 / 21")
    const first = rail.locator(".sw-route-open").first()
    await expect(first).toBeFocused()
    const clearance = await first.evaluate((button) => {
      const clip = button.closest(".sw-route-list")!.getBoundingClientRect()
      return button.getBoundingClientRect().top - clip.top
    })
    expect(clearance).toBeGreaterThanOrEqual(4)
    await expect(rail).toContainText("Go back")
    await button(rail, "Edit choice · Route 19").press("Enter")
    await expect(editor.locator("#scene-choice-route18")).toBeFocused()
    await editor.locator("#scene-choice-route18").fill("Take the night shift.")
    await expect(rail).toContainText("Take the night shift.")
    await button(rail, "Previous page").click()
    await button(rail, "Edit choice · Stay here tonight.").click()
    await expect(prompt).toBeFocused()
    await button(rail, "Next page").click()
    await expect(rail).toContainText("Take the night shift.")
    await page.setViewportSize({ width: 320, height: 760 })
    await expect(rail).toHaveCount(0)
    await expect(prompt).toHaveValue("Stay here tonight.")
    await routes.click()
    const popup = page.getByRole("dialog", { name: "Direct connections", exact: true })
    await expect(popup).toContainText("17–21 / 21")
    await expect(popup).toContainText("Take the night shift.")
    expect(await popup.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1)
    await button(popup, "Previous page").click()
    await expect(popup).toContainText("Stay here tonight.")
    await expect(popup.locator(".sw-route-open").first()).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(popup).toHaveCount(0)
    await expect(routes).toBeFocused()
    await expect(prompt).toHaveValue("Stay here tonight.")
    expect((await read(page, 1)).scene.choices).toEqual(quay.choices)
  })

  test("trace the same parallel choice on later pages at both endpoints through edits and deletion", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    const scope = map.locator(".script-map-scope")
    const trace = map.locator(".graph-trace")
    const list = page.getByRole("dialog", { name: "Connections", exact: true })
    await button(map, "Group view").click()
    await button(map, "Connections · Arrival → Boarding · 20").click()
    const field = list.getByRole("textbox", { name: "Page" })
    await field.fill("2")
    await field.press("Enter")
    const link = list.locator(".graph-link-option").filter({ hasText: "Route 19" })
    await button(link, "Open · 02 On deck").press("Enter")
    await expect(scope).toContainText("17–20 / 20")
    await expect(trace).toContainText("Route 19")
    const marked = map.locator('.graph-choice[aria-current="true"]')
    await expect(marked).toHaveText("Route 19")
    await expect(marked).toBeInViewport({ ratio: 0.99 })
    await expect(map.locator("g.traced")).toHaveCount(1)
    await button(trace, "Source scene · 01 · A borrowed signal").press("Enter")
    await expect(scope).toContainText("17–21 / 21")
    await button(trace, "Edit choice · Route 19").click()
    const edit = page.locator(".pc-dialog")
    await edit.getByLabel("Choice text").fill("Arrive early")
    await button(edit, "Save").click()
    await expect(trace).toContainText("Arrive early")
    await button(trace, "Destination scene · 02 · On deck").click()
    await expect(scope).toContainText("17–20 / 20")
    const calls: string[] = []
    page.on("request", (req) => {
      if (req.url().endsWith("/api/call")) calls.push(req.postDataJSON().action)
    })
    await button(trace, "Clear connection highlight").press("Enter")
    await expect(trace).toHaveCount(0)
    await expect(scope).toContainText("17–20 / 20")
    await expect(button(map, "02 On deck")).toBeFocused()
    expect(calls).not.toContain("scriptMap")
    await button(map, "Back").click()
    await expect(scope).toContainText("17–21 / 21")
    await button(trace, "Edit choice · Arrive early").click()
    await button(edit, "Delete").click()
    await button(page.getByRole("dialog", { name: "Delete", exact: true }), "Delete").click()
    await expect(scope).toContainText("17–20 / 20")
    await expect(trace).toHaveCount(0)
    await button(map, "Back").click()
    await expect(scope).toContainText("02 On deck")
    await expect(scope).toContainText("1–16 / 19")
    await expect(trace).toHaveCount(0)
    await button(map, "Back").click()
    await expect(scope).toContainText("1–32 / 67")
    await button(map, "Close").click()
    expect((await read(page, 3)).scene.choices).toEqual(quay.choices.filter((_: unknown, n: number) => n !== 18))
  })

  test("a stale overview cannot inspect choices saved under a newer revision", async ({ page, signIn }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await button(map, "Group view").click()
    const connection = map.locator(".graph-choice").first()
    await expect(connection).toBeVisible()
    await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "Still there?" })
    await connection.click()
    await expect(map.getByRole("alert")).toContainText("The script changed")
    await expect(page.locator(".graph-link-option")).toHaveCount(0)
    await button(map, "Load latest").click()
    await expect(page.locator(".read-chapter")).toContainText("Still there?")
    expect((await read(page, 2)).scene.choices).toEqual(quay.choices)
  })

  test("page a group connection and edit the full original choice instead of its preview", async ({
    page,
    signIn,
  }) => {
    await signIn(page, "admin")
    await button(page, "Salt Line").click()
    await button(page, "Story map").click()
    const map = page.locator(".script-map")
    await button(map, "Group view").click()
    const pair = button(map, "Connections · Arrival → Boarding · 20")
    await pair.click()
    const list = page.getByRole("dialog", { name: "Connections", exact: true })
    await expect(list.locator(".graph-link-option")).toHaveCount(16)
    const field = list.getByRole("textbox", { name: "Page" })
    await field.fill("2")
    await field.press("Enter")
    await expect(list.locator(".graph-link-option")).toHaveCount(4)
    await list.getByRole("button", { name: /^Edit choice · Stay/ }).click()
    const edit = page.locator(".pc-dialog")
    await expect(edit.getByLabel("Choice text")).toHaveValue(long)
    await edit.getByLabel("Choice text").fill(long + "Go now.")
    await button(edit, "Save").click()
    await expect(edit).toHaveCount(0)
    await expect(pair).toBeVisible()
    await button(map, "Close").click()
    const result = await read(page, 2)
    expect(result.scene.choices[19]).toEqual({ ...quay.choices[19], label: long + "Go now." })
    expect(result.scene.choices.slice(0, 19)).toEqual(quay.choices.slice(0, 19))
  })
})

const sceneTiming = (page: Page) => page.getByRole("dialog", { name: "Scene timing", exact: true })
async function timeRadio(page: Page) {
  await button(page, "Salt Line").click()
  await button(page, "Scene timing").click()
  const modal = sceneTiming(page)
  await button(modal, "Cue 2 · Daniel").click()
  const duration = modal.getByRole("textbox", { name: "Duration (ms)", exact: true })
  await duration.fill("4150")
  await duration.press("Tab")
  await expect(button(modal, "Save")).toBeEnabled()
  return { modal, duration }
}

test("paged timing revises one cue, exports subtitles and keeps another writer's separate scene", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  const before = await read(page, 1)
  const actions: string[] = []
  const changes: unknown[] = []
  page.on("request", (req) => {
    if (!req.url().endsWith("/api/call")) return
    const { action, payload } = req.postDataJSON()
    actions.push(action)
    if (action === "saveScriptTiming") changes.push(payload)
  })
  const { modal, duration } = await timeRadio(page)
  await button(modal, "Subtitle language · Original text").click()
  await page.getByRole("menuitem", { name: "de", exact: true }).click()
  await expect(modal.locator(".tc-monitor")).toContainText("Ist da noch jemand?")
  await button(modal, "Subtitle language · de").click()
  await page.getByRole("menuitem", { name: "Original text", exact: true }).click()
  await expect(modal.locator(".tc-monitor")).toContainText("Is anyone still out there?")
  await button(modal, "Undo").click()
  await expect(button(modal, "Save")).toBeDisabled()
  await button(modal, "Redo").click()
  await expect(duration).toHaveValue("4150")
  await button(modal, "Export subtitles").click()
  const subtitles = page.getByRole("dialog", { name: "Export subtitles", exact: true })
  const output = page.waitForEvent("download")
  await button(subtitles, "Export").click()
  const data = await readFile(await (await output).path(), "utf8")
  expect(data).toContain("Is anyone still out there?")
  expect(data).not.toContain("A voice answers")
  await editDeck(page, 1, "Save the last seat")
  await button(modal, "Save").click()
  await expect(modal).toHaveCount(0)
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  const after = await read(page, 3)
  before.scene.blocks[1].timing = { durationMs: 4150 }
  expect(after.scene).toEqual(before.scene)
  expect(changes).toEqual([{ ...location, revision: 1, reconcile: true,
    attempt: { editor: expect.stringMatching(/^[0-9a-f-]{36}$/), number: 1 },
    changes: [{ lineId: "radio", timing: { durationMs: 4150 } }],
  }])
  await expect(page.locator(".pg-list")).toContainText("Save the last seat")
  await button(page, "Scene timing").click()
  await expect(button(modal, "Cue 2 · Daniel")).toHaveAttribute("aria-current", "true")
  await expect(duration).toHaveValue("4150")
  expect(actions).toContain("scriptTiming")
  expect(actions.filter((a) => ["get", "save", "compactScript", "copyScript", "scriptMediaPage"].includes(a))).toEqual([])
})

test("paged timing retains a conflicting edit for recovery and guards discarding it", async ({
  page,
  signIn,
}) => {
  await signIn(page, "admin")
  const { modal, duration } = await timeRadio(page)
  await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "Can you still hear us?" })
  await button(modal, "Audio language · Original audio").click()
  await page.getByRole("menuitem", { name: "de", exact: true }).click()
  await expect(modal.getByRole("alert")).toContainText("The script changed")
  const play = button(modal.locator(".tc-play"), "Play")
  await expect(play).toBeDisabled()
  await expect(duration).toHaveValue("4150")
  await button(modal, "Audio language · de").click()
  await page.getByRole("menuitem", { name: "Original audio", exact: true }).click()
  await expect(modal.getByRole("alert")).toHaveCount(0)
  await expect(play).toBeEnabled()
  await button(modal, "Save").click()
  await expect(modal.getByRole("alert")).toContainText("The script changed")
  await expect(button(modal, "Copy changes")).toBeVisible()
  await expect(duration).toHaveValue("4150")
  await expect(button(modal, "Save")).toBeDisabled()
  await button(modal, "Close").click()
  await button(page, "Keep editing").click()
  await expect(duration).toHaveValue("4150")
  await button(modal, "Close").click()
  await button(page, "Discard").click()
  await expect(modal).toHaveCount(0)
  const result = await read(page, 2)
  expect(result.scene.blocks[1].text).toBe("Can you still hear us?")
  expect(result.scene.blocks[1].timing).toBeUndefined()
})

test("paged timing confirms a lost reply once without repeating the write", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const { modal, duration } = await timeRadio(page)
  let attempts = 0
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "saveScriptTiming") return route.continue()
    attempts++
    const response = await route.fetch()
    expect(response.status()).toBe(200)
    await route.abort()
  })
  await duration.fill("5500")
  await expect(duration).toHaveValue("5500")
  await duration.press("Control+s")
  await expect(modal).toHaveCount(0)
  await expect(page.locator(".pg-head")).toContainText("Revision 2")
  expect((await read(page, 2)).scene.blocks[1].timing).toEqual({ durationMs: 5500 })
  expect(attempts).toBe(1)
})

test("paged timing checks a reconciled save again after a second outage and only undoes its own revision", async ({
  page, signIn, browserName,
}) => {
  await signIn(page, "admin")
  const { modal, duration } = await timeRadio(page)
  await editDeck(page, 1, "The other writer's scene")
  const checks: object[] = []
  const saves: { attempt: object }[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action === "saveScriptTiming") {
      saves.push(payload)
      expect((await route.fetch()).ok()).toBe(true)
      return route.abort("failed")
    }
    if (action === "checkScriptSceneSave") {
      checks.push(payload)
      if (checks.length === 1) return route.abort("failed")
    }
    await route.continue()
  })
  await button(modal, "Save").click()
  await expect(button(modal, "Check save")).toBeEnabled()
  await expect(button(modal, "Save")).toBeDisabled()
  await expect(duration).toHaveValue("4150")
  await expect(button(modal, "Copy changes")).toBeEnabled()
  if (process.env.PLOTEMA_PAGE_SHOTS)
    await page.screenshot({path: process.env.PLOTEMA_PAGE_SHOTS + "/" + browserName + "-check.png", animations:"disabled"})
  await button(modal, "Check save").click()
  await expect(modal).toHaveCount(0)
  expect(saves).toHaveLength(1)
  expect(checks).toEqual(Array(2).fill({ ...location, revision: 1, attempt: saves[0].attempt }))
  const bar = page.locator(".pg-wording")
  await expect(bar).toContainText("Scene timing")
  await expect(bar).toContainText("Revision 3")
  await button(bar, "Undo").click()
  await expect(button(bar, "Redo")).toBeEnabled()
  expect((await read(page, 4)).scene.blocks[1].timing).toBeUndefined()
  await expect(page.locator(".pg-list")).toContainText("The other writer's scene")
  await button(bar, "Redo").click()
  await expect(button(bar, "Undo")).toBeEnabled()
  expect((await read(page, 5)).scene.blocks[1].timing).toEqual({ durationMs: 4150 })
  expect(saves).toHaveLength(1)
})

test("paged timing never claims a matching edit committed by another editor instance", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const { modal, duration } = await timeRadio(page)
  const saves: { editor: string; number: number }[] = []
  await page.route("**/api/call", async (route) => {
    const { action, payload } = route.request().postDataJSON()
    if (action !== "saveScriptTiming") return route.continue()
    saves.push(payload.attempt)
    if (saves.length === 1) {
      // The original request never arrived. A separate editor saved exactly
      // the same duration in the same scene under a distinct attempt.
      await api(page, action, { ...payload, attempt: { editor: "05ba3931-0e91-469d-a67f-039e50b64228", number: 1 } })
      return route.abort("failed")
    }
    await route.continue()
  })
  await button(modal, "Save").click()
  await expect(modal.getByRole("alert")).toContainText("didn’t reach the project")
  await expect(duration).toHaveValue("4150")
  await expect(page.locator(".pg-wording")).toHaveCount(0)
  await duration.fill("4250")
  await duration.press("Tab")
  await button(modal, "Save").click()
  await expect(modal.getByRole("alert")).toContainText("The script changed")
  expect(saves).toEqual([{ editor: expect.any(String), number: 1 }, { editor: saves[0].editor, number: 2 }])
  await expect(duration).toHaveValue("4250")
  expect((await read(page, 2)).scene.blocks[1].timing).toEqual({ durationMs: 4150 })
})

test("paged timing suppresses undo for a recovered save superseded by a colleague", async ({ page, signIn }) => {
  await signIn(page, "admin")
  const { modal } = await timeRadio(page)
  await page.route("**/api/call", async (route) => {
    if (route.request().postDataJSON().action !== "saveScriptTiming") return route.continue()
    expect((await route.fetch()).ok()).toBe(true)
    await api(page, "saveParagraph", { ...location, revision: 2, lineId: "radio", text: "One last transmission." })
    await route.abort()
  })
  await button(modal, "Save").click()
  await expect(modal).toHaveCount(0)
  await expect(page.locator(".pg-head")).toContainText("Revision 3")
  await expect(page.locator(".pg-scroll")).toContainText("One last transmission.")
  await expect(page.locator(".pg-wording")).toHaveCount(0)
})

test.describe("paged timing audio language", () => {
  test.use({ pagedScript: "" })

  test("play the selected dub across pages without falling back to source dialogue or rewriting either take", async ({
    page, signIn, browserName,
  }) => {
    await page.addInitScript(() => {
      class MutedClip extends Audio {
        constructor() {
          super()
          this.muted = true
          this.addEventListener("playing", () => {
            if (!sessionStorage.getItem("first-play")) sessionStorage.setItem("first-play", String(this.currentTime))
          })
        }
      }
      Object.defineProperty(window, "Audio", { value: MutedClip })
    })
    await signIn(page, "admin")
    const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
    const french = Buffer.from(wave(), "base64")
    french.writeInt16LE(324, 44)
    const clip = async (id: string, base64: string) => ({
      ...(await api(page, "putAsset", { base64, mime: "audio/wav" })), id, name: id + ".wav", description: "",
    })
    const source = await clip("source", wave())
    const dub = await clip("french", french.toString("base64"))
    const radio = quay.blocks[1]
    radio.timing = { audioId: source.id, offsetMs: 1300, durationMs: 2200 }
    radio.meta.translations.fr = { text: "Il y a quelqu’un ?", status: "final" }
    radio.meta.voiceTracks = { fr: { audioId: dub.id, voice: "recorded" } }
    const empty = Array.from({ length: 82 }, (_, i) => ({ ...deck, id: "gap" + i, title: "Berth " + i }))
    deck.blocks = [{
      ...radio, id: "sail", text: "All ashore.", meta: { voice: "recorded" },
      timing: { audioId: source.id, durationMs: 1100 },
    }]
    await api(page, "createPagedScript", {
      project: { ...header.project, scenes: [quay, ...empty, deck], assets: [source, dub] },
    })
    const before = await read(page, 1)
    const support = await probeWave(page, wave())
    const playback: string[] = []
    const requests: string[] = []
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/call")) return
      const { action, payload } = req.postDataJSON()
      requests.push(action)
      // The inspector reads the authored source waveform independently of the mix.
      if (action === "getAsset" && !payload.waveform) playback.push(payload.hash)
    })
    await button(page, "Refresh projects").click()
    await button(page, "Salt Line").click()
    await button(page, "Scene timing").click()
    const modal = sceneTiming(page)
    const language = modal.getByRole("button", { name: /^Audio language/ })
    const choose = async (name: string) => {
      await language.click()
      await page.getByRole("menuitem", { name, exact: true }).click()
    }
    const frenchAudio = modal.getByRole("button", { name: /^Audio language · fr/ })
    await expect(language).toHaveAccessibleName(/^Audio language · Original audio/)
    const response = page.waitForResponse((res) => res.url().endsWith("/api/call")
      && res.request().postDataJSON().action === "scriptTiming" && res.request().postDataJSON().payload.dubLocale === "fr")
    await choose("fr")
    expect(await (await response).json()).toEqual({ dubs: { radio: dub.hash }, spoken: 1 })
    await expect(frenchAudio).toBeVisible()
    await expect(button(modal, "Subtitle language · Original text")).toBeVisible()
    await button(modal, "Storyboard").click()
    await expect(frenchAudio).toBeVisible()
    await button(modal, "Timing").click()
    const line = button(modal, "Cue 2 · Daniel")
    await expect(line).toHaveAccessibleDescription(/\bAudio\b/)
    await line.click()
    expect(playback).toEqual([])
    const play = button(modal.locator(".tc-play"), "Play")
    const pause = button(modal.locator(".tc-play"), "Pause")
    await play.click()
    if (browserName === "webkit" && support === 4) {
      await expect(modal.locator(".tc-controls")).toContainText("Could not play an audio clip")
    } else {
      expect(support).toBe(0)
      const started = () => page.evaluate(() => sessionStorage.getItem("first-play"))
      await expect.poll(started).not.toBeNull()
      expect(Number(await started())).toBeLessThan(1.3)
    }
    await pause.click()
    expect(playback).toEqual([dub.hash])
    await button(modal, "Next scene").click()
    const missing = button(modal, "Cue 1 · Daniel")
    await expect(missing).toBeVisible()
    await expect(frenchAudio).toBeVisible()
    await expect(missing).not.toHaveAccessibleDescription(/\bAudio\b/)
    await play.click()
    await expect(pause).toBeVisible()
    await expect(play).toBeVisible()
    expect(playback).toEqual([dub.hash])
    await choose("Original audio")
    await expect(missing).toHaveAccessibleDescription(/\bAudio\b/)
    await button(modal, "Previous scene").click()
    await expect(line).toBeVisible()
    await choose("fr")
    await line.click()
    const inspector = modal.locator(".tc-inspector")
    const duration = inspector.getByRole("textbox", { name: "Duration (ms)", exact: true })
    const offset = inspector.getByRole("textbox", { name: "Start offset (ms)", exact: true })
    const fit = button(inspector, "Fit cue to dub 00:03.000")
    await expect(duration).toHaveValue("2200")
    const waveform = page.waitForRequest((req) => {
      if (!req.url().endsWith("/api/call")) return false
      const { action, payload } = req.postDataJSON()
      return action === "getAsset" && payload.waveform && payload.hash === dub.hash
    })
    await button(inspector, "Check dub").click()
    await waveform
    await expect(inspector.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
    await expect(offset).toHaveCount(0)
    await expect(inspector.getByRole("button", { name: /^Fit to audio/ })).toHaveCount(0)
    await expect(inspector).toContainText("Cut off at cue end")
    await expect(inspector).toContainText("00:00.800")
    await expect(button(modal, "Save")).toBeDisabled()
    await fit.click()
    await expect(duration).toHaveValue("3000")
    await expect(inspector).not.toContainText("Cut off at cue end")
    await button(modal, "Undo").click()
    await expect(duration).toHaveValue("2200")
    await expect(button(modal, "Save")).toBeDisabled()
    await button(modal, "Redo").click()
    await expect(duration).toHaveValue("3000")
    await button(inspector, "Original audio").click()
    await expect(offset).toHaveValue("1300")
    await expect(button(inspector, "Fit to audio 00:01.700")).toBeEnabled()
    await button(modal, "Cue 1 · Action").click()
    await duration.fill("4150")
    await duration.press("Tab")
    await line.click()
    await button(modal, "Save").click()
    await expect(modal).toHaveCount(0)
    await expect(page.locator(".pg-head")).toContainText("Revision 2")
    const updated = (await read(page, 2)).scene
    expect(updated.blocks[1].timing).toEqual({ audioId: source.id, offsetMs: 1300, durationMs: 3000 })
    expect(updated.blocks[1].meta.voiceTracks.fr).toEqual({ audioId: dub.id, voice: "recorded" })
    before.scene.blocks[0].timing = { durationMs: 4150 }
    before.scene.blocks[1].timing.durationMs = 3000
    expect(updated).toEqual(before.scene)
    await button(page, "Scene timing").click()
    await expect(line).toHaveAttribute("aria-current", "true")
    await expect(duration).toHaveValue("3000")
    await expect(offset).toHaveValue("1300")
    await choose("fr")
    await button(inspector, "Check dub").click()
    await expect(offset).toHaveCount(0)
    await expect(inspector.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
    await expect(inspector).not.toContainText("Cut off at cue end")
    await expect(button(modal, "Save")).toBeDisabled()
    await button(modal, "Close").click()
    expect(requests.filter((a) => ["get", "save", "compactScript", "copyScript", "scriptMediaPage"].includes(a))).toEqual([])
  })

  for (const stage of ["selection", "waveform"]) {
    test("losing access during dub " + stage + " preserves only the pending timing change", async ({
      page, browser, signIn,
    }) => {
      await signIn(page, "admin")
      const [header, quay, deck] = script.split("\n").map((row) => JSON.parse(row))
      const sound = await api(page, "putAsset", { base64: wave(), mime: "audio/wav" })
      const dub = { ...sound, id: "german", name: "Dub.wav", description: "" }
      quay.blocks[1].meta.voiceTracks = { de: { voice: "recorded", audioId: dub.id } }
      await api(page, "createPagedScript", { project: { ...header.project, scenes: [quay, deck], assets: [dub] } })
      await grant(page, "editor")
      const before = await read(page, 1)
      const peer = await browser.newPage()
      try {
        await signIn(peer, "editor")
        const { modal } = await timeRadio(peer)
        await button(modal, "Audio language · Original audio").click()
        const select = peer.getByRole("menuitem", { name: "de", exact: true })
        const check = button(modal, "Check dub")
        if (stage === "waveform") {
          await select.click()
          await expect(check).toBeVisible()
        }
        await grant(page, "editor", false)
        const result = (action: string) => peer.waitForResponse((response) =>
          response.url().endsWith("/api/call") && response.request().postDataJSON().action === action)
        const denied = result(stage === "waveform" ? "scriptAssets" : "scriptTiming")
        const masked = stage === "waveform" && result("getAsset")
        await (stage === "waveform" ? check : select).click()
        if (masked) expect((await masked).status()).toBe(404)
        expect((await denied).status()).toBe(403)
        await expect(modal).toHaveCount(0)
        const draft = peer.waitForEvent("download")
        await button(peer, "Download draft").click()
        expect(JSON.parse(await readFile(await (await draft).path(), "utf8"))).toEqual({
          ...location, revision: 1, reconcile: true,
          changes: [{ lineId: "radio", timing: { durationMs: 4150 } }],
        })
        expect((await read(page, 1)).scene).toEqual(before.scene)
      } finally {
        await peer.close()
      }
    })
  }
})

test.describe("paged timing navigation", () => {
  const [header, first, deck] = script.split("\n").map((row) => JSON.parse(row))
  const pages = Array.from({ length: 82 }, (_, i) => ({
    ...deck, id: "gap" + i, title: "Berth " + i,
    ...(i % 2 ? {
      omitted: true, productionNumber: String(i + 2),
      blocks: [{ ...first.blocks[0], id: "omit" + i, text: "Unused take" }],
    } : {}),
  }))
  const destination = {
    ...deck, heading: "EXT. SUNRISE", blocks: [
      { ...first.blocks[0], id: "arrive", text: "The ferry reaches the far shore." },
      { ...first.blocks[1], id: "sail", text: "All ashore." },
    ],
  }
  const last = { ...deck, id: "pier", title: "Pier", blocks: [{ ...first.blocks[0], id: "shore", text: "Daybreak." }] }
  const scenes = [first, ...pages, destination, last]
  test.use({ pagedScript: [{ ...header, sceneCount: scenes.length }, ...scenes].map((r) => JSON.stringify(r)).join("\n") })
  const selectScene = (page: Page) => sceneTiming(page).getByRole("button", { name: /^Choose a scene · / })
  const timeDeck = (page: Page, revision: number) => api(page, "scriptScene", {
    id: "salt", sceneId: "deck", position: 83, revision,
  })

  test("save and continue across empty pages, then return to the same timed cue", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const reads: string[] = []
    const saves: string[] = []
    page.on("request", (req) => {
      if (!req.url().endsWith("/api/call")) return
      const { action, payload } = req.postDataJSON()
      if (action === "scriptTiming") reads.push(payload.sceneId)
      if (action === "saveScriptTiming") saves.push(payload.sceneId)
    })
    const { modal, duration } = await timeRadio(page)
    await expect(button(modal, "Previous scene")).toBeDisabled()
    await button(modal, "Next scene").click()
    const decision = page.getByRole("dialog", { name: "Unsaved changes", exact: true })
    await expect(decision.locator("dt")).toHaveText(["Current scene", "Destination scene"])
    await expect(decision.locator("dd")).toHaveText(["1 · A borrowed signal", "84 · On deck"])
    await button(page, "Keep editing").click()
    await expect(duration).toHaveValue("4150")
    await button(modal, "Next scene").click()
    await button(page, "Save and continue").click()
    await expect(selectScene(page)).toContainText("On deck")
    await expect(modal.locator(".tc-monitor")).toContainText("The ferry reaches the far shore.")
    await expect(button(modal, "Undo")).toBeDisabled()
    await expect(button(modal, "Save")).toBeDisabled()
    await expect(selectScene(page)).toBeFocused()
    await button(modal, "Previous scene").click()
    await expect(button(modal, "Cue 2 · Daniel")).toHaveAttribute("aria-current", "true")
    await expect(duration).toHaveValue("4150")
    await selectScene(page).click()
    const lookup = page.getByRole("dialog", { name: "Choose a scene", exact: true })
    await expect(lookup.getByRole("option", { name: /Berth 0 / })).toBeDisabled()
    await expect(lookup.getByRole("option", { name: /Berth 1 / })).toBeDisabled()
    await lookup.getByRole("searchbox").fill("SUNRISE")
    await lookup.getByRole("option", { name: /On deck/ }).click()
    await expect(selectScene(page)).toContainText("On deck")
    await button(modal, "Cue 2 · Daniel").click()
    await duration.fill("6200")
    await expect(duration).toHaveValue("6200")
    await duration.press("Control+s")
    await expect(modal).toHaveCount(0)
    await expect(page.locator(".pg-tools")).toContainText("On deck")
    expect(saves).toEqual(["quay", "deck"])
    expect(reads).toEqual(["quay", "deck", "quay", "deck"])
    expect((await read(page, 3)).scene.blocks[1].timing).toEqual({ durationMs: 4150 })
    expect((await timeDeck(page, 3)).scene.blocks[1].timing).toEqual({ durationMs: 6200 })
    await button(page, "Scene timing").click()
    await expect(button(modal, "Cue 2 · Daniel")).toHaveAttribute("aria-current", "true")
    await expect(duration).toHaveValue("6200")
    await button(modal, "Next scene").click()
    await expect(selectScene(page)).toContainText("Pier")
    await expect(button(modal, "Next scene")).toBeDisabled()
    await button(modal, "Close").click()
    await expect(page.locator(".pg-tools")).toContainText("Pier")
  })

  test("cancel a slow switch, keep the draft, then discard it only after the next scene loads", async ({
    page, signIn,
  }) => {
    await signIn(page, "admin")
    const { modal, duration } = await timeRadio(page)
    let release!: () => void
    const blocked = new Promise<void>((done) => { release = done })
    let requests = 0
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action !== "scriptTiming" || payload.sceneId !== "deck") return route.continue()
      if (++requests === 1) {
        const response = await route.fetch()
        await blocked
        return route.fulfill({ response })
      }
      if (requests === 2) return route.abort()
      return route.continue()
    })
    const discard = async () => {
      await button(modal, "Next scene").click()
      await button(page, "Discard").click()
    }
    try {
      await discard()
      await expect.poll(() => requests).toBe(1)
      await button(modal, "Cancel").click()
      await expect(duration).toHaveValue("4150")
      await discard()
      await expect(modal.getByRole("alert")).toBeVisible()
      await expect(duration).toHaveValue("4150")
      await expect(button(modal, "Save")).toBeEnabled()
      await button(modal, "Try again").click()
      await expect(selectScene(page)).toContainText("On deck")
      await expect(button(modal, "Save")).toBeDisabled()
      await button(modal, "Next scene").click()
      await expect(selectScene(page)).toContainText("Pier")
    } finally {
      release()
    }
    await button(modal, "Previous scene").click()
    await expect(selectScene(page)).toContainText("On deck")
    await expect(modal.locator(".tc-monitor")).toContainText("The ferry reaches the far shore.")
    expect((await read(page, 1)).scene.blocks[1].timing).toBeUndefined()
  })

  test("save and continue resolves a moved scene by ID after a different author reorders the script", async ({
    page, signIn,
  }) => {
    await signIn(page, "admin")
    const { modal } = await timeRadio(page)
    await button(modal, "Next scene").click()
    await api(page, "placeScriptScene", {
      id: "salt", revision: 1, anchorId: "quay", before: true, change: { move: "deck" },
    })
    await button(page, "Save and continue").click()
    await expect(selectScene(page)).toHaveAccessibleName("Choose a scene · 1 · On deck")
    await expect(button(modal, "Previous scene")).toBeDisabled()
    await expect(modal.locator(".tc-monitor")).toContainText("The ferry reaches the far shore.")
    await button(modal, "Next scene").click()
    await expect(selectScene(page)).toHaveAccessibleName("Choose a scene · 2 · A borrowed signal")
    await expect(modal.getByRole("textbox", { name: "Duration (ms)", exact: true })).toHaveValue("4150")
    await button(modal, "Close").click()
    await expect(page.locator(".pg-head")).toContainText("Revision 3")
    const result = await api(page, "scriptScene", { ...location, position: 1, revision: 3 })
    expect(result.scene.blocks[1].timing).toEqual({ durationMs: 4150 })
  })

  test("a failed destination after a lost save response never resubmits an acknowledged change", async ({
    page, signIn,
  }) => {
    await signIn(page, "admin")
    const { modal, duration } = await timeRadio(page)
    let writes = 0
    let reads = 0
    await page.route("**/api/call", async (route) => {
      const { action, payload } = route.request().postDataJSON()
      if (action === "saveScriptTiming") {
        writes++
        expect((await route.fetch()).ok()).toBe(true)
        return route.abort()
      }
      if (action === "scriptTiming" && payload.sceneId === "deck" && ++reads === 1) return route.abort()
      return route.continue()
    })
    await button(modal, "Next scene").click()
    await button(page, "Save and continue").click()
    await expect(modal.getByRole("alert")).toBeVisible()
    await expect(duration).toHaveValue("4150")
    await expect(button(modal, "Save")).toBeDisabled()
    await expect(button(modal, "Undo")).toBeDisabled()
    await button(modal, "Try again").click()
    await expect(selectScene(page)).toContainText("On deck")
    await button(modal, "Cue 2 · Daniel").click()
    await duration.fill("2300")
    await duration.press("Tab")
    await button(modal, "Save").click()
    await expect(modal).toHaveCount(0)
    await expect(page.locator(".pg-tools")).toContainText("On deck")
    expect((await read(page, 3)).scene.blocks[1].timing).toEqual({ durationMs: 4150 })
    expect((await timeDeck(page, 3)).scene.blocks[1].timing).toEqual({ durationMs: 2300 })
    expect(writes).toBe(2)
    expect(reads).toBe(2)
  })

  test("losing edit access at Save and continue protects only the active scene's local timing", async ({
    page, browser, signIn,
  }) => {
    await signIn(page, "admin")
    await grant(page, "editor")
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      await button(peer, "Salt Line").click()
      await button(peer, "Scene timing").click()
      const modal = sceneTiming(peer)
      await button(modal, "Next scene").click()
      await expect(selectScene(peer)).toContainText("On deck")
      await button(modal, "Cue 2 · Daniel").click()
      const duration = modal.getByRole("textbox", { name: "Duration (ms)", exact: true })
      await duration.fill("2750")
      await duration.press("Tab")
      await button(modal, "Next scene").click()
      const save = button(peer, "Save and continue")
      await expect(save).toBeVisible()
      await grant(page, "editor", false)
      const denial = peer.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === "saveScriptTiming",
      )
      await save.click()
      expect((await denial).status()).toBe(403)
      await expect(modal).toHaveCount(0)
      const file = peer.waitForEvent("download")
      await button(peer, "Download draft").click()
      expect(JSON.parse(await readFile(await (await file).path(), "utf8"))).toEqual({
        id: "salt", sceneId: "deck", position: 83, revision: 1, reconcile: true,
        changes: [{ lineId: "sail", timing: { durationMs: 2750 } }],
      })
      expect((await timeDeck(page, 1)).scene).toEqual(destination)
    } finally {
      await peer.close()
    }
  })

  test("a conflicting save cannot switch scenes or silently discard timing", async ({ page, signIn }) => {
    await signIn(page, "admin")
    const { modal, duration } = await timeRadio(page)
    await button(modal, "Next scene").click()
    await api(page, "saveParagraph", { ...location, revision: 1, lineId: "radio", text: "New take." })
    await button(page, "Save and continue").click()
    await expect(modal.getByRole("alert")).toContainText("The script changed")
    await expect(selectScene(page)).toContainText("A borrowed signal")
    await expect(duration).toHaveValue("4150")
    await expect(button(modal, "Copy changes")).toBeVisible()
    expect((await read(page, 2)).scene.blocks[1].text).toBe("New take.")
    expect((await timeDeck(page, 2)).scene).toEqual(destination)
  })
})

for (const action of ["scriptAssets", "getAsset"]) {
  test("paged timing preserves unsaved edits if access is lost on " + action, async ({
    page, browser, signIn,
  }) => {
    await signIn(page, "admin")
    const file = await api(page, "putAsset", { base64: wave(), mime: "audio/wav" })
    await api(page, "addScriptAssets", {
      id: "salt", revision: 1, assets: [{ ...file, id: "radio-test", name: "Radio.wav", description: "" }],
    })
    await grant(page, "editor")
    const before = await read(page, 2)
    const peer = await browser.newPage()
    try {
      await signIn(peer, "editor")
      const { modal } = await timeRadio(peer)
      const picker = peer.getByRole("dialog", { name: "Audio clip", exact: true })
      const open = button(modal, "Audio clip")
      const preview = button(picker, "Preview audio · Radio.wav")
      if (action === "getAsset") {
        await open.click()
        await expect(preview).toBeVisible()
      }
      await grant(page, "editor", false)
      const denial = peer.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === action,
      )
      const access = action === "getAsset" ? peer.waitForResponse((response) =>
        response.url().endsWith("/api/call") && response.request().postDataJSON().action === "scriptAssets",
      ) : denial
      await (action === "getAsset" ? preview : open).click()
      // The media response must not reveal that the recording exists.
      if (action === "getAsset") expect((await denial).status()).toBe(404)
      expect((await access).status()).toBe(403)
      await expect(picker).toHaveCount(0)
      await expect(modal).toHaveCount(0)
      const file = peer.waitForEvent("download")
      await button(peer, "Download draft").click()
      expect(JSON.parse(await readFile(await (await file).path(), "utf8"))).toEqual({
        ...location, revision: 2, reconcile: true,
        changes: [{ lineId: "radio", timing: { durationMs: 4150 } }],
      })
      expect((await read(page, 2)).scene).toEqual(before.scene)
    } finally {
      await peer.close()
    }
  })
}

test("paged timing keeps the working cue and retries a missing clip while access is valid", async ({
  page, signIn,
}) => {
  await signIn(page, "admin")
  const file = await api(page, "putAsset", { base64: wave(), mime: "audio/wav" })
  await api(page, "addScriptAssets", {
    id: "salt", revision: 1, assets: [{ ...file, id: "radio-test", name: "Radio.wav", description: "" }],
  })
  const { modal, duration } = await timeRadio(page)
  let attempts = 0
  await page.route("**/api/call", (route) => {
    const { action } = route.request().postDataJSON()
    if (action === "getAsset" && !attempts++) return route.fulfill({ status: 404, json: { code: "not_found" } })
    return route.continue()
  })
  await button(modal, "Audio clip").click()
  const picker = page.getByRole("dialog", { name: "Audio clip", exact: true })
  await button(picker, "Preview audio · Radio.wav").click()
  await expect(picker.getByRole("alert")).toHaveText("Media unavailable")
  await button(picker, "Try again").click()
  await expect(picker.locator(".tim-audio-wave path").last()).toHaveAttribute("d", /.{256}/)
  expect(attempts).toBe(2)
  await expect(picker.locator(".tim-clip-preview")).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(picker).toHaveCount(0)
  await expect(duration).toHaveValue("4150")
  await expect(button(modal, "Audio clip")).toBeVisible()
  await button(modal, "Undo").click()
  await expect(button(modal, "Save")).toBeDisabled()
})

test("paged storyboard respects a scene reservation and retains the review, assignment and access", async ({
  page, browser, signIn,
}) => {
  await signIn(page, "admin")
  await grant(page, "editor")
  const access = await api(page, "projectAccess", { id: "salt" })
  await api(page, "assignScenes", {
    id: "salt", revision: 1,
    edit: { scenes: [{ id: "quay", version: 0 }], writer: "@alex", brief: "Hold the shot on Daniel." },
  })
  const brief = (revision: number) => api(page, "sceneBrief", { id: "salt", sceneId: "quay", revision })
  const { assignment } = await brief(1)
  await api(page, "reviewCreate", {
    id: "salt", author: "Kit", body: "How far away is the ship?", requestId: crypto.randomUUID(),
    priority: "normal", anchor: { position: 0, sceneId: "quay", revision: 1, targetId: "radio", kind: "block" },
  })
  const review = () => api(page, "reviewList", { id: "salt" })
  const before = await review()
  const original = await read(page, 1)
  const reserve = (edit: object) => api(page, "updateSceneReservation", { id: "salt", sceneId: "quay", edit })
  const peer = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  try {
    await signIn(peer, "editor")
    await button(peer, "Salt Line").click()
    await button(peer, "Scene timing").click()
    const modal = sceneTiming(peer)
    await button(modal, "Storyboard").click()
    await button(modal, "Draft from cues").click()
    await button(peer, "Append shots · 3").click()
    const { current } = await reserve({ kind: "reserve", revision: 1 })
    await button(modal, "Save").click()
    await expect(modal.getByRole("alert")).toContainText("Another writer has reserved")
    expect((await read(page, 1)).scene).toEqual(original.scene)
    await reserve({ kind: "release", token: current.token })
    await button(modal, "Save").click()
    await expect(modal).toHaveCount(0)
    const result = await read(page, 2)
    expect(result.scene.shots.map((s: { panels: [{ lineId: string }] }) => s.panels[0].lineId))
      .toEqual(["start", "radio", "end"])
    const { shots, ...kept } = result.scene
    expect(shots).toHaveLength(3)
    expect(kept).toEqual(original.scene)
    expect((await review()).threads).toEqual(before.threads)
    expect((await brief(2)).assignment).toEqual(assignment)
    expect(await api(page, "projectAccess", { id: "salt" })).toEqual(access)
    await button(peer, "Scene timing").click()
    await button(modal, "Storyboard").click()
    await button(modal, "Edit shot and panel").click()
    const editor = peer.locator(".se-editor")
    await editor.getByRole("textbox", { name: "Panel action" }).fill("The pier goes dark.")
    await button(editor, "Save").click()
    await expect(button(modal, "Save")).toBeEnabled()
    await grant(page, "editor", false)
    const refusal = peer.waitForResponse((response) =>
      response.url().endsWith("/api/call") && response.request().postDataJSON().action === "saveScriptTiming",
    )
    await button(modal, "Save").click()
    expect((await refusal).status()).toBe(403)
    await expect(modal).toHaveCount(0)
    const file = peer.waitForEvent("download")
    await button(peer, "Download draft").click()
    const patch = JSON.parse(await readFile(await (await file).path(), "utf8"))
    const first = structuredClone(shots[0])
    first.panels[0].action = "The pier goes dark."
    expect(patch).toEqual({
      ...location, revision: 2, reconcile: true, changes: [], storyboard: { shots: [first] },
    })
    expect((await read(page, 2)).scene).toEqual(result.scene)
  } finally {
    await peer.close()
  }
})
